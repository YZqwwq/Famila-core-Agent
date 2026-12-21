import { randomUUID } from 'node:crypto'
import { estimateTextTokens } from './contextBudget'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import type { FastLookupFn } from '../tasks/backgroundWork'

export class ActivitySuspended extends Error {
  constructor() {
    super('Autonomous activity or network paused')
  }
}
export interface RuntimeControls {
  pausedExploration: boolean
  pausedNetwork: boolean
  pausedContact: boolean
  dailyCny: number
}
const dayOf = (now: number) => new Date(now + 28800000).toISOString().slice(0, 10)
const unit = 1000000
const numberSetting = (name: string, fallback: number, min = 0) => {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isFinite(value) || value < min) throw Error('Invalid ' + name)
  return value
}
const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
export function receipt(u: any, embedding = false) {
  const input = count(
    u?.prompt_tokens ??
      u?.input_tokens ??
      u?.promptTokenCount ??
      u?.total_input_tokens ??
      (embedding ? u?.total_tokens ?? u?.totalTokenCount : null)
  )
  const output = embedding
    ? 0
    : count(
        u?.completion_tokens ??
          u?.output_tokens ??
          (u?.candidatesTokenCount != null ? u.candidatesTokenCount + (u.thoughtsTokenCount ?? 0) : null) ??
          (u?.total_output_tokens != null ? u.total_output_tokens + (u.total_thought_tokens ?? 0) : null)
      )
  const hit = count(
    u?.prompt_tokens_details?.cached_tokens ??
      u?.input_tokens_details?.cached_tokens ??
      u?.cached_tokens ??
      u?.cachedContentTokenCount ??
      u?.total_cached_tokens
  )
  const cached = input !== null && hit !== null && hit <= input ? hit : null
  return { input, output, cached }
}
export const normalized = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, '')
export class RuntimeOperations {
  private config: RuntimeControls = {
    pausedExploration: false,
    pausedNetwork: false,
    pausedContact: false,
    dailyCny: numberSetting('FAMILA_DAILY_BUDGET_CNY', 5)
  }
  private readonly reserve = Math.ceil(numberSetting('FAMILA_UNMETERED_CNY', 0.25, 0.000001) * unit)
  private readonly fx = numberSetting('FAMILA_USD_CNY', 7.2, 0.01)
  private readonly rates: Record<string, number[]> = JSON.parse(process.env.FAMILA_MODEL_RATES_JSON || '{}')
  private day = ''
  private used = 0
  private fault = false
  constructor(
    private db: HdsiDatabase,
    private now = Date.now
  ) {
    if (
      !this.rates ||
      typeof this.rates !== 'object' ||
      Array.isArray(this.rates) ||
      Object.values(this.rates).some(
        (r) => !Array.isArray(r) || r.length !== 3 || r.some((x) => !Number.isFinite(x) || x < 0)
      )
    )
      throw Error('Invalid FAMILA_MODEL_RATES_JSON')
  }
  async initialize() {
    await this.db.transaction(async (q) => {
      await q('CREATE TABLE IF NOT EXISTS famila_controls (id INTEGER PRIMARY KEY, settings TEXT NOT NULL)')
      await q(
        `CREATE TABLE IF NOT EXISTS famila_usage (id TEXT PRIMARY KEY, day_key TEXT NOT NULL, created DOUBLE PRECISION NOT NULL, scope TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, state TEXT NOT NULL, input_tokens BIGINT, output_tokens BIGINT, cached_tokens BIGINT, estimate_micro BIGINT, charged_micro BIGINT NOT NULL, elapsed_ms BIGINT)`
      )
      await q('CREATE INDEX IF NOT EXISTS famila_usage_day ON famila_usage(day_key,created)')
      // Only the identity holding the runtime lease can enter here.
      await q("UPDATE famila_usage SET state='interrupted' WHERE state='pending'")
      const row = (await q('SELECT settings FROM famila_controls WHERE id=1')).rows[0]
      if (row) this.config = { ...this.config, ...JSON.parse(row.settings) }
      await this.sync(q, dayOf(this.now()))
    })
  }
  private async sync(q: Query, day: string) {
    const [r] = (await q('SELECT SUM(charged_micro) AS used FROM famila_usage WHERE day_key=?', day)).rows
    this.day = day
    this.used = Number(r.used)
  }
  get dailyCny() { return this.config.dailyCny }
  get exhausted() {
    return (dayOf(this.now()) === this.day ? this.used : 0) >= Math.round(this.config.dailyCny * unit)
  }
  get paused() {
    return this.fault || this.exhausted || this.config.pausedExploration
  }
  get networkPaused() {
    return this.config.pausedNetwork
  }
  get contactPaused() {
    return this.config.pausedContact
  }
  async update(patch: Partial<RuntimeControls>) {
    const result = await this.db.transaction(async (q) => {
      const current = JSON.parse((await q('SELECT settings FROM famila_controls WHERE id=1')).rows[0]?.settings ?? '{}')
      const settings = { ...current, ...patch }
      await q(
        'INSERT INTO famila_controls(id,settings) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings',
        JSON.stringify(settings)
      )
      return settings
    })
    this.config = { ...this.config, ...result }
    return { ...this.config }
  }
  private price(model: string, input: number, thinking: boolean) {
    if (Object.hasOwn(this.rates, model)) return this.rates[model]
    if (model === 'gemini-embedding-001') return [0.15 * this.fx, 0.15 * this.fx, 0]
    if (model === 'gemini-4-hydrogen') return [1.5, 0.075, 7.5].map((x) => x * this.fx)
    if (model === 'qwen3.8-max') return [12, 1.5, 36]
    if (model === 'qwen-plus' && input <= 128000) return [0.8, 0.16, thinking ? 8 : 2]
    if (model === 'qwen-plus' && input <= 256000) return [2.4, 0.48, thinking ? 24 : 20]
    if (model.startsWith('gpt-image-')) {
      const outUsd = /sunburst/i.test(model) ? 40 : 32
      return [5 * this.fx, 1.25 * this.fx, outUsd * this.fx]
    }
    if (model === 'gemini-nano-banana-3' || model === 'gemini-nano-banana-2.1') return [1.5 * this.fx, 1.5 * this.fx, 30 * this.fx]
    if (model === 'gemini-3.1-flash-lite-image') return [0.25 * this.fx, 0.25 * this.fx, 30 * this.fx]
    if (model === 'gemini-3.1-flash-image') return [0.5 * this.fx, 0.5 * this.fx, 60 * this.fx]
    if (model === 'gemini-3-pro-image') return [2 * this.fx, 2 * this.fx, 120 * this.fx]
    return undefined
  }
  async begin(model: string, provider: string, scope: string, texts?: readonly string[]) {
    const embedding = scope === 'embeddings'
    // Round each independent input. Never report estimates as provider token counts.
    const fallback = embedding && texts
      ? Math.max(1, texts.reduce((sum, text) => sum + estimateTextTokens(text), 0))
      : null
    const reserve = embedding
      ? 1000
      : scope === 'image_gen'
        ? Math.ceil((/sunburst|3-pro-image/i.test(model) ? 0.55 : /nano-banana-3/i.test(model) ? 0.40 : 0.30) * unit)
        : this.reserve // 0.001 CNY while awaiting the embedding receipt
    const id = randomUUID(),
      start = this.now(),
      day = dayOf(start)
    await this.db.transaction(async (q) => {
      if (
        (['awakening', 'exploration', 'idle_portrait'].includes(scope) && this.paused) ||
        (['lookup', 'exploration', 'image_gen'].includes(scope) && this.networkPaused)
      )
        throw new ActivitySuspended()
      await q(
        "INSERT INTO famila_usage(id,day_key,created,scope,provider,model,state,charged_micro) VALUES(?,?,?,?,?,?,'pending',?)",
        id,
        day,
        start,
        scope,
        provider,
        model,
        reserve
      )
      await this.sync(q, day)
    })
    return async (usage: unknown, ok: boolean) => {
      const { input, output, cached } = receipt(usage, embedding)
      const billable = input ?? fallback
      const rate =
        billable === null
          ? undefined
          : this.price(
              model,
              billable,
              !!(
                (usage as any)?.output_tokens_details?.reasoning_tokens ||
                (usage as any)?.completion_tokens_details?.reasoning_tokens
              )
            )
      const estimate =
        rate && billable !== null && output !== null
          ? Math.ceil((billable - (cached ?? 0)) * rate[0] + (cached ?? 0) * rate[1] + output * rate[2])
          : null
      try {
        await this.db.transaction(async (q) => {
          await q(
            'UPDATE famila_usage SET state=?,input_tokens=?,output_tokens=?,cached_tokens=?,estimate_micro=?,charged_micro=?,elapsed_ms=? WHERE id=?',
            ok ? 'ok' : 'error',
            input,
            output,
            cached,
            estimate,
            estimate ?? reserve,
            this.now() - start,
            id
          )
          await this.sync(q, dayOf(this.now()))
        })
      } catch {
        // Never retry an already completed provider call because a ledger update failed.
        this.fault = true
        console.warn('Usage ledger unavailable. Autonomous work suspended.')
      }
    }
  }
  lookup(fn: FastLookupFn | undefined, model: string | undefined, scope: string): FastLookupFn | undefined {
    if (!fn) return
    return async (query, signal) => {
      if (this.networkPaused || (scope === 'exploration' && this.paused)) throw new ActivitySuspended()
      const end = await this.begin(model?.trim() || 'qwen-plus', 'dashscope', scope)
      let result
      try {
        result = await fn(query, signal)
        return result
      } finally {
        await end(result?.usage, !!result?.ok)
      }
    }
  }
  async overview(tasks: boolean, research: boolean) {
    const day = dayOf(this.now()),
      start = Date.now()
    const [queue] = await this.db.all(
      `SELECT COUNT(*) AS total,MIN(created) AS oldest FROM inbox WHERE status IN ('queued','processing')`
    )
    const latency = Date.now() - start
    const active = async (table: string) =>
      Number(
        (
          await this.db.all(
            'SELECT COUNT(*) AS total FROM ' +
              table +
              " WHERE status IN ('queued','accepted','running','waiting_confirmation')"
          )
        )[0].total
      )
    const [r] = await this.db.all(
      `SELECT COUNT(*) AS calls,SUM(input_tokens) AS inputs,SUM(output_tokens) AS outputs,SUM(cached_tokens) AS cached,SUM(estimate_micro) AS estimate,SUM(charged_micro) AS charged,
    SUM(CASE WHEN state IN ('error','interrupted') THEN 1 ELSE 0 END) AS failures,
    SUM(CASE WHEN estimate_micro IS NULL THEN 1 ELSE 0 END) AS reserved FROM famila_usage WHERE day_key=?`,
      day
    )
    const recent = await this.db.all(
      'SELECT created,scope,model,provider,state,input_tokens,output_tokens,cached_tokens,estimate_micro,elapsed_ms FROM famila_usage WHERE day_key=? ORDER BY created DESC LIMIT 40',
      day
    )
    const [backlog] = tasks
      ? await this.db.all(
          `SELECT MIN(u.created) AS oldest FROM background_task_updates u JOIN background_tasks t ON t.id=u.task_id AND t.revision=u.revision WHERE t.status IN ('queued','running')`
        )
      : []
    return {
      day,
      taskAgeMs: backlog?.oldest ? this.now() - Number(backlog.oldest) : 0,
      controls: { ...this.config },
      paused: this.paused,
      exhausted: this.exhausted,
      ledgerError: this.fault,
      latency,
      inbox: Number(queue.total),
      oldestMs: queue.oldest ? this.now() - queue.oldest : 0,
      tasks: tasks ? await active('background_tasks') : 0,
      research: research ? await active('famila_exploration_jobs') : 0,
      calls: Number(r.calls),
      inputs: Number(r.inputs),
      outputs: Number(r.outputs),
      cached: Number(r.cached),
      failures: Number(r.failures),
      reserved: Number(r.reserved),
      estimate: Number(r.estimate) / unit,
      charged: Number(r.charged) / unit,
      recent
    }
  }
}
