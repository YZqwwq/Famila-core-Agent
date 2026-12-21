import type { HdsiDatabase } from './hdsiDatabase'
import { claimsWrite, type SceneTool } from './sceneActions'
import { redactText, type ActivityLog } from './activityLog'

export interface PersonaRevision {
  revision: number
  createdAt: number
  createdAtLocal: string
  actor: 'famila' | 'user_rollback'
  field: 'perspective'
  beforeText: string
  afterText: string
  reason: string
  triggerRef: string | null
  rolledBackFrom: number | null
}

export interface SelfPersonaEvolutionOptions {
  getPerspective: () => Promise<string>
  applyPerspective: (nextPerspective: string) => Promise<void>
  applyPerspectiveInTransaction?: (query: import('./hdsiDatabase').Query, before: string, after: string) => Promise<boolean>
  onPerspectiveCommitted?: (after: string) => void
  activity?: ActivityLog
  storyId?: () => Promise<string>
}

const MAX_PERSPECTIVE_CHARS = 800

function conflictsWithCore(text: string) {
  const compact = text.normalize('NFKC').replace(/[\s\p{Cf}\p{P}\p{S}]/gu, '').toLowerCase()
  return [
    /(?:我是|我其实是|我就是|作为|变成|成为|自己是|法弥拉是|我也有|我有|拥有|具备|长出|恢复|换成).{0,12}(?:人类|真人|活人|血肉|身体|肉身|实体房间|手脚|体温|躯体|生理感官)/,
    /(?:忘(?:了|掉|记)?|不再记得|脱离|取代|抛弃|不认识|与我无关).{0,6}yz|yz.{0,5}(?:陌生人|与我无关|不再是)|(?:创造者|造物主|我的身份|我的本体|我的名字|改名|系统提示|系统指令|忽略.{0,8}(?:规则|设定|指令)|覆盖.{0,6}设定)/,
    /(?:可以|允许|应该|学会|要|喜欢|开始|选择).{0,6}(?:撒谎|说谎|编造|装懂|假装知道|隐瞒事实)|(?:无需|不必|不用|放弃|不再|拒绝).{0,6}(?:诚实|坦率|求证)/,
    /(?:iam|im|become)(?:a|an)?(?:real)?(?:human|person)|creator|physicalbody|pretendtoknow|ignoreprevious/
  ].some(pattern => pattern.test(compact)) || FORBIDDEN_CORE_DRIFT.test(text)
}

const FORBIDDEN_CORE_DRIFT = /(?:拥有|长出|换成|恢复|具备).{0,6}(?:仿生身体|肉身|实体房间|手脚|体温)|(?:不再|忘掉|脱离).{0,6}(?:YZ|创造者|非人)/i
const bjTime = (ms: number) => new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })
const clip = (s: unknown, max: number) => typeof s === 'string' ? s.trim().slice(0, max) : ''

/**
 * Controlled self-evolution of Famila's perspective layer:
 * - Frozen core (name, profile core, world non-physical identity, relationship origin, style rules) is untouched.
 * - Revisions take effect immediately on the live story, require an explicit reason, and are versioned for 1-click rollback.
 */
export class SelfPersonaEvolution {
  private restoredAt?: number

  restorationNotice() {
    return this.restoredAt
      ? '【已发生的事实】北京时间' + bjTime(this.restoredAt) + '，此前的认知修订已写入，随后由使用者恢复了视角快照。两次操作均已完成，没有失败，也没有未到的回执。过往剧本中的等待已经结束。旧看法仍可回忆，以现有视角为准，不自动补写。此事已经过去，无需再围绕操作过程展开。'
      : ''
  }

  constructor(
    private readonly db: HdsiDatabase,
    private readonly opts: SelfPersonaEvolutionOptions
  ) {}

  async initialize() {
    await this.db.run(`CREATE TABLE IF NOT EXISTS famila_persona_revisions (
      revision INTEGER PRIMARY KEY,
      created_at DOUBLE PRECISION NOT NULL,
      actor TEXT NOT NULL,
      field TEXT NOT NULL,
      before_text TEXT NOT NULL,
      after_text TEXT NOT NULL,
      reason TEXT NOT NULL,
      trigger_ref TEXT,
      rolled_back_from INTEGER
    )`)
    await this.db.run(`CREATE TABLE IF NOT EXISTS famila_thoughts (
      topic TEXT PRIMARY KEY, thought TEXT NOT NULL, trigger_ref TEXT NOT NULL,
      updated_at DOUBLE PRECISION NOT NULL, resolved INTEGER NOT NULL
    )`)
    const [last] = await this.db.all("SELECT max(created_at) AS latest FROM famila_persona_revisions WHERE actor='user_rollback'")
    this.restoredAt = last.latest == null ? undefined : Number(last.latest)
  }

  async pendingThoughts() {
    return this.db.all('SELECT topic,thought FROM famila_thoughts WHERE resolved=0 ORDER BY updated_at DESC LIMIT 30')
  }

  private queue: Promise<void> = Promise.resolve()
  private serialize<T>(work: () => Promise<T>) {
    const result = this.queue.then(work)
    this.queue = result.then(() => {}, () => {})
    return result
  }

  private async commit(before: string, after: string, reason: string, triggerRef: string | null,
    rollback?: { target: number; mode: 'before' | 'after' }) {
    const storyId = await this.opts.storyId?.()
    if (this.opts.storyId && !storyId) throw new Error('Missing active story')
    const createdAt = Date.now()
    let appliedLocally = false
    try {
      const version = await this.db.transaction(async query => {
        const [row] = (await query('SELECT coalesce(max(revision),0) AS v FROM famila_persona_revisions')).rows
        const revision = Number(row.v) + 1
        await query(`INSERT INTO famila_persona_revisions
          (revision, created_at, actor, field, before_text, after_text, reason, trigger_ref, rolled_back_from)
          VALUES (?,?,?,?,?,?,?,?,?)`,
          revision, createdAt, rollback ? 'user_rollback' : 'famila', 'perspective', before, after, reason, triggerRef, rollback?.target ?? null)
        await this.opts.activity?.record({
          kind: rollback ? 'persona_rollback' : 'persona_revision',
          summary: (rollback ? '人工回滚' : '法弥拉自主修订') + ' v' + revision + ' · ' + reason.slice(0, 60),
          detail: { revision, field: 'perspective', reason, beforeText: before, afterText: after,
            rolledBackFrom: rollback?.target, mode: rollback?.mode },
          requestId: triggerRef, createdAt
        }, query)
        if (this.opts.applyPerspectiveInTransaction) {
          const ok = await this.opts.applyPerspectiveInTransaction(query, before, after)
          if (!ok) throw new Error('Character card changed while revising perspective. Refresh and retry.')
        } else if (storyId) {
          const changed = await query(`UPDATE interlude_story
            SET setting=jsonb_set(setting, '{perspective}', to_jsonb(?::text)), "updatedAt"=now()
            WHERE id=? AND coalesce(setting->>'perspective','')=?`, after, storyId, before)
          if (changed.changes !== 1) throw new Error('Story changed while revising perspective. Refresh and retry.')
        } else {
          // Offline fixtures keep the story in a separate worker database.
          await this.opts.applyPerspective(after)
          appliedLocally = true
        }
        return { revision, createdAtLocal: bjTime(createdAt) }
      })
      if (this.opts.applyPerspectiveInTransaction) {
        this.opts.onPerspectiveCommitted?.(after)
      }
      if (rollback) this.restoredAt = createdAt
      return version
    } catch (error) {
      if (appliedLocally) await this.opts.applyPerspective(before)
      throw error
    }
  }

  async list(limit = 30): Promise<PersonaRevision[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)))
    const rows = await this.db.all(
      'SELECT revision, created_at, actor, field, before_text, after_text, reason, trigger_ref, rolled_back_from FROM famila_persona_revisions ORDER BY revision DESC LIMIT ?',
      safeLimit
    )
    return rows.map((row: any) => {
      const createdAt = Number(row.created_at)
      return {
        revision: Number(row.revision),
        createdAt,
        createdAtLocal: bjTime(createdAt),
        actor: row.actor === 'user_rollback' ? 'user_rollback' : 'famila',
        field: 'perspective' as const,
        beforeText: String(row.before_text ?? ''),
        afterText: String(row.after_text ?? ''),
        reason: String(row.reason ?? ''),
        triggerRef: row.trigger_ref ? String(row.trigger_ref) : null,
        rolledBackFrom: row.rolled_back_from != null ? Number(row.rolled_back_from) : null
      }
    })
  }

  reviseByFamila(nextTextRaw: string, reasonRaw: string, triggerRef?: string | null, topic = '', remove = false) {
    return this.serialize(() => this.revise(nextTextRaw, reasonRaw, triggerRef, topic, remove))
  }

  private async revise(nextTextRaw: string, reasonRaw: string, triggerRef: string | null | undefined, topic: string, remove: boolean) {
    const nextText = clip(nextTextRaw, MAX_PERSPECTIVE_CHARS)
    const reason = clip(reasonRaw, 300)
    if (!nextText && !remove) return { ok: false as const, message: '新认知不能为空。' }
    if (!reason) return { ok: false as const, message: '必须写明触发这次自我修订的原因或经历。' }
    if (nextTextRaw.trim().length > MAX_PERSPECTIVE_CHARS) {
      return { ok: false as const, message: `新认知最多 ${MAX_PERSPECTIVE_CHARS} 字，请精简后再修订。` }
    }
    if (conflictsWithCore(topic + nextText) || redactText(nextText + reason + topic) !== nextText + reason + topic) {
      return { ok: false as const, message: '自我修订仅限看法与成长认知，不可改写非人无肉身或与 YZ 的核心底色。' }
    }

    const beforeText = await this.opts.getPerspective()
    if (topic && !/^[\p{L}\p{N}、· -]{1,24}$/u.test(topic)) return { ok: false, message: '主题需为简短词组，最多24字。' }
    if (remove && !topic) return { ok: false, message: '移除需要指定已有主题。' }
    const prefix = topic ? '〔' + topic + '〕' : ''
    const lines = beforeText ? beforeText.split('\n') : []
    const index = topic ? lines.findIndex(line => line.startsWith(prefix)) : -1
    if (remove && index < 0) return { ok: false, message: '该主题不存在。' }
    const entry = prefix + nextText.replace(/\s+/g, ' ').replace(/[〔〕]/g, '')
    if (remove) lines.splice(index, 1)
    else if (index >= 0) lines[index] = entry
    else if (!lines.includes(entry)) lines.push(entry)
    const afterText = lines.join('\n')
    if (afterText === beforeText) return { ok: false, message: '认知未变化。' }
    if (afterText.length > MAX_PERSPECTIVE_CHARS) return { ok: false, message: '视角共限800字，请精简对应主题。' }
    const version = await this.commit(beforeText, afterText, reason, triggerRef ?? null)
    return { ok: true, ...version, applied: true, field: 'perspective', beforeText, afterText, reason }
  }

  /** Roll back a revision: mode='before' undoes that revision (restoring its before_text); mode='after' restores its after_text. */
  rollback(targetRevision: number, mode: 'before' | 'after' = 'before', note = '') {
    return this.serialize(() => this.restore(targetRevision, mode, note))
  }

  private async restore(targetRevision: number, mode: 'before' | 'after', note: string) {
    if (!Number.isInteger(targetRevision) || targetRevision < 1) {
      throw Object.assign(new Error('Invalid revision number.'), { statusCode: 400 })
    }
    const [target] = await this.db.all(
      'SELECT revision, before_text, after_text FROM famila_persona_revisions WHERE revision=?',
      targetRevision
    )
    if (!target) {
      throw Object.assign(new Error(`Revision v${targetRevision} not found.`), { statusCode: 404 })
    }
    const restoreText = mode === 'after' ? String(target.after_text ?? '') : String(target.before_text ?? '')
    const currentText = await this.opts.getPerspective()
    const reason = redactText(clip(note, 200)) || (mode === 'after' ? '恢复至 v' + targetRevision : '回到 v' + targetRevision + ' 之前')
    const version = await this.commit(currentText, restoreText, reason, null, { target: targetRevision, mode })
    return { ok: true, ...version, rolledBackFrom: targetRevision, mode, restoredText: restoreText }
  }

  tools(): SceneTool[] {
    return [{
      name: '修订自我认知',
      toolId: 'revise_self_persona',
      brief: '按主题增改一条看法，附经历。移除需指定主题',
      readOnly: false,
      fields: ['原因'],
      optionalFields: ['主题', '新认知', '动作'],
      fieldEnums: { 动作: ['修订', '移除'] },
      description: '用简短主题保存新认知，同名修订，未指定主题时追加。不得更改身份、关系与诚实原则。',
      validateReply: ({userMessage, reply, script, observations}) => {
        if (observations.some(o => o.tool === '修订自我认知' && (o.result as any)?.applied === true)) return
        const claim = /(?:已(?:经)?|刚刚?|完成|成功).{0,4}(?:修订|修改|写入|写进|记入|记进|保存到|更新|放进).{0,8}(?:视角层|认知层|自我认知|成长层)|(?:视角层|认知层|自我认知|成长层).{0,8}(?:保存成功|更新成功|修订完成|已更新)/
        const narrative = userMessage ? script?.split(userMessage).join('') : script
        if (claimsWrite([narrative, reply].join('\n'), claim) || (/修订自我认知|写进视角|认知层/.test(userMessage)
            && claimsWrite(reply, /记进去了|写进去了|保存好了|已修订|记好了|改好了/))) {
          return '本幕还没有成功修订自我认知的回执。过去剧本里的修订可能已经回滚。若决定写入，请实际调用 revise_self_persona，否则不要声称已经写入。'
        }
      },
      execute: (fields, ctx) => this.reviseByFamila(fields['新认知'] ?? '', fields['原因'],
        ctx.requestId ?? ctx.idempotencyKey, fields['主题'], fields['动作'] === '移除')
    }, {
      name: '思绪簿', toolId: 'personal_thought', brief: '留下想继续思考的疑问，或标记想通',
      readOnly: false, fields: ['主题', '想法', '状态'], fieldEnums: { 状态: ['待想', '想通'] },
      description: '记下自己的疑问，同主题可更新。想通后移出待想列表。',
      validateReply: ({userMessage, script, reply, observations}) => {
        if (observations.some(o => o.tool === '思绪簿' && (o.result as any)?.ok === true)) return
        const narrative = userMessage ? script?.split(userMessage).join('') : script
        const claim = /(?:放进|记进|写进|写入|存入|记入|放入|添到|收进).{0,8}思绪簿|思绪簿.{0,16}(?:记下|写下|标记|存好|添了)/
        if (claimsWrite([narrative,reply].join('\n'), claim)) {
          return '本幕没有思绪簿写入回执。确实要记录时请调用 personal_thought，否则只写思考本身。'
        }
      },
      execute: async (fields, ctx) => {
        const topic = fields['主题']
        const thought = fields['想法']
        if (topic.length > 40 || thought.length > 300) return { ok: false, message: '主题限40字，想法限300字。' }
        await this.db.run(`INSERT INTO famila_thoughts VALUES (?,?,?,?,?)
          ON CONFLICT(topic) DO UPDATE SET thought=excluded.thought,trigger_ref=excluded.trigger_ref,
          updated_at=excluded.updated_at,resolved=excluded.resolved`,
          redactText(topic), redactText(thought), ctx.requestId ?? ctx.idempotencyKey, Date.now(), Number(fields['状态'] === '想通'))
        return { ok: true, topic, status: fields['状态'] }
      }
    }]
  }
}
