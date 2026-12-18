import type { Tiktoken } from 'js-tiktoken'

type Encoding = 'cl100k_base' | 'o200k_base' | 'estimate'
const encoders = new Map<Encoding, Tiktoken>()
function encoding(model: string): Encoding {
  if (/^(gpt-4o|gpt-4\.1|gpt-5|o[134])(?:-|$)/i.test(model)) return 'o200k_base'
  if (/^(gpt-4|gpt-3\.5-turbo)(?:-|$)/i.test(model)) return 'cl100k_base'
  return 'estimate'
}
export function estimateTextTokens(text: string) {
  let quarters = 0
  for (const ch of text) quarters += ch.charCodeAt(0) < 128 ? 1 : 4
  return Math.ceil(quarters / 4)
}
function counter(unit: Encoding) {
  if (unit === 'estimate') return estimateTextTokens
  let encoder = encoders.get(unit)
  if (!encoder) {
    encoder = (require('js-tiktoken') as typeof import('js-tiktoken')).getEncoding(unit)
    encoders.set(unit, encoder)
  }
  return (text: string) => encoder.encode(text, [], []).length
}

type Report = {
  model: string; unit: Encoding; before: number; used: number; limit: number
  trimmed: string[]; blocked: boolean; at: number; recalled: number
}
type Body = Record<string, any>

/** Bound narrative memory on the outgoing copy. Never truncate the live event or tool protocol. */
export class ContextBudget {
  private last?: Report
  constructor(readonly limit = Number(process.env.FAMILA_MEMORY_BUDGET ?? 7000)) {
    if (!Number.isSafeInteger(limit) || limit < 512 || limit > 200000) throw Error('FAMILA_MEMORY_BUDGET must be 512..200000')
  }
  snapshot() { return { limit: this.limit, last: this.last } }

  prepare(body: Body, model: string): Body {
    if (!Array.isArray(body.messages)) return body
    const messages: Body[] = body.messages.map((m: Body) => ({ ...m }))
    const user = messages.find(m => m.role === 'user')
    if (!user) return body
    const part = Array.isArray(user.content) ? user.content.find((p: Body) => p.type === 'text') : undefined
    let context: Body
    try { context = JSON.parse(part ? part.text : user.content) } catch { return body }
    // Background compaction and other HDSI maintenance have different input contracts.
    if (!context?.authoringWindow || !context.incomingEvent) return body
    const unit = encoding(model)
    const count = counter(unit)
    const { event, ...incoming } = context.incomingEvent
    const episodes = context.relevantEstablishedEpisodes
    const threads = context.ongoingThreads
    const setting = context.storyIdentity?.setting
    // Include memory-bearing tool responses on every subsequent reasoning round.
    const extra = messages.filter(m => m.role === 'tool' ||
      (m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('【工具观察：')))
    const memoryTools = new Set(['save_cognition','recall_cognition','personal_thought','read_exploration','explore_public','revise_self_persona','personal_note','save_note','read_note'])
    let fixed = 0
    for (const m of messages) {
      if (m.role === 'system' && /^(【已发生的事实】|【续写与行动倾向：)/.test(m.content)) fixed += count(m.content)
      if (m.role !== 'assistant') continue
      for (const call of m.tool_calls ?? []) {
        if (memoryTools.has(call.function?.name)) fixed += count(String(call.function.arguments ?? ''))
      }
      if (typeof m.content === 'string' && /【工具调用：|"sceneActions"/.test(m.content)) fixed += count(m.content)
    }
    for (const e of event?.batch?.events ?? []) {
      if (e.source === 'self_awakening' && e.payload?.seedTopic) fixed += count(JSON.stringify(e.payload.seedTopic))
    }
    const extras = () => extra.reduce((n,m) => n + count(typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')), fixed)
    let other = extras()
    const measure = () => count(JSON.stringify({ ...context, incomingEvent: incoming })) + other
    const before = measure()
    // Keep the cognition slot until all other optional material has been trimmed.
    const trimmed = new Set<string>()
    if (Array.isArray(episodes?.cognition)) {
      const slot = Math.min(800, Math.floor(this.limit / 2))
      while (episodes.cognition.length && count(JSON.stringify(episodes.cognition)) > slot) {
        episodes.cognition.pop()
        trimmed.add('cognition')
      }
    }
    let used = measure()
    const drop = (obj: Body | undefined, key: string) => {
      if (used <= this.limit || !obj?.[key]) return
      const old = obj[key]
      const array = Array.isArray(old)
      if (array && !old.length) return
      obj[key] = array ? [] : typeof old === 'object' ? {} : ''
      trimmed.add(key)
      used = measure()
      if (!array || used >= this.limit) return
      // Keep whole records: newest passages, highest ranked retrievals.
      let lo = 0, hi = old.length
      const subset = (n: number) => key === 'recentScript' ? old.slice(old.length - n) : old.slice(0,n)
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2)
        obj[key] = subset(mid)
        if (measure() <= this.limit) lo = mid
        else hi = mid
      }
      obj[key] = subset(lo)
      used = measure()
    }
    if (used > this.limit) {
      const explorations=episodes?.explorations
      // Borrow any unused capacity, but give up older progress before losing current dialogue.
      if(Array.isArray(explorations) && explorations.length && count(JSON.stringify(explorations))>800) {
        trimmed.add('explorations')
        for(const item of explorations.slice().reverse()) {
          if(used<=this.limit || count(JSON.stringify(explorations))<=800) break
          if(Array.isArray(item?.近期)) item.近期=item.近期.slice(0,1)
          used=measure()
        }
        if(used>this.limit && explorations.length>1 && count(JSON.stringify(explorations))>800) {
          explorations.splice(1)
          used=measure()
        }
      }
      // Strip older observations before displacing this turn's context. Keep call ids paired.
      const omit = (msg: Body) => {
        msg.content = '{"omitted":"超出记忆预算，未保留结果，请勿据此推断成功"}'
        trimmed.add('observations')
        other = extras()
        used = measure()
      }
      for (const msg of extra.slice(0,-1)) {
        if (used <= this.limit) break
        if (JSON.stringify(msg.content ?? '').length > 200) omit(msg)
      }
      // An explicit lookup can return several long versions. Keep complete records when possible.
      const latest = extra.at(-1)
      if (latest?.role === 'tool' && messages.some(m=>m.role==='assistant' && m.tool_calls?.some(
        (call:Body)=>call.id===latest.tool_call_id && call.function?.name==='read_exploration'))) {
        let result:Body|undefined
        try { result=JSON.parse(latest.content) } catch {}
        if (Array.isArray(result?.steps) && other>this.limit/2) {
          result.steps=result.steps.slice(0,1)
          if(result.brief) result.brief.sources=result.brief.sources?.slice(0,1)
          latest.content=JSON.stringify({...result,truncated:true})
          trimmed.add('read_exploration')
          other=extras()
          used=measure()
        }
      }
      if (latest?.role === 'tool' && messages.some(m => m.role === 'assistant' && m.tool_calls?.some(
        (call: Body) => call.id === latest.tool_call_id && call.function?.name === 'recall_cognition'))) {
        let result: Body | undefined
        try { result = JSON.parse(latest.content) } catch {}
        if (result) {
          for (const key of ['relations','versions','entries']) {
            const rows = result[key]
            while (Array.isArray(rows) && rows.length > (key === 'relations' ? 0 : 1) && other > this.limit / 2) {
              rows.pop()
              latest.content = JSON.stringify({ ...result, truncated: true })
              trimmed.add('recall_cognition')
              other = extras()
              used = measure()
            }
          }
        }
      }
      if (latest && used > this.limit && count(String(latest.content)) > this.limit) omit(latest)
      for (const k of ['webContext','overlayEvolution','recalledScript','sceneContext','continuitySnapshot','recentExchange'])
        drop(episodes, k)
      drop(context, 'currentSceneEvidence')
      for (const k of ['participants','workingDetails','developmentTendencies','automaticDeliverySummaries','contactThreads'])
        drop(threads, k)
      for (const k of ['timelinePlan','timelineCarry','schedulePreplan','upcomingPlans']) drop(context.availableNearFuture, k)
      for (const k of ['memories','durableFacts']) drop(episodes, k)
      for (const k of ['perspectives','supplementaryFacts','supportingCast']) drop(setting, k)
      for (const k of ['relationshipNotes','openThreads','relationshipOverlay','profile']) drop(threads?.currentParticipant, k)
      for (const k of ['userPortrait','recentScript','explorations']) drop(episodes, k)
      if (used > this.limit && latest && count(String(latest.content)) > 80) omit(latest)
      drop(episodes, 'cognition')
    }
    this.last = { model, unit, before, used, limit: this.limit, trimmed: [...trimmed],
      blocked: used > this.limit, at: Date.now(), recalled: episodes?.cognition?.length ?? 0 }
    if (used > this.limit) throw Error('HDSI memory budget exceeded by protected context. Request not sent.')
    const text = JSON.stringify(context)
    if (!trimmed.size && text === (part ? part.text : user.content)) return body
    if (part) user.content = user.content.map((p: Body) => p === part ? { ...p, text } : p)
    else user.content = text
    return { ...body, messages }
  }
}
