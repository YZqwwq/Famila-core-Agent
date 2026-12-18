import { randomUUID } from 'node:crypto'
import type { HdsiDatabase } from './hdsiDatabase'

export type IncidentCategory =
  | 'model_failover'
  | 'mind_failure'
  | 'subagent_failure'
  | 'subagent_receipt_retry'
  | 'background_task'

export type IncidentOutcome = 'retrying' | 'recovered' | 'failed'
export type IncidentSeverity = 'warn' | 'error'
export type IncidentScope = 'primary_model' | 'subagent_receipt' | 'subagent_task' | 'user_portrait' | 'memory' | 'runtime'

export type RuntimeIncident = {
  id: string
  category: IncidentCategory
  scope: IncidentScope
  outcome: IncidentOutcome
  severity: IncidentSeverity
  source: string
  title: string
  detail: string
  providerFrom: string | null
  providerTo: string | null
  modelFrom: string | null
  modelTo: string | null
  /** True only when outcome === 'recovered' (kept for compatibility). */
  recovered: boolean
  acknowledged: boolean
  relatedId: string | null
  created: number
}

export type RecordIncidentInput = {
  category: IncidentCategory
  scope?: IncidentScope
  outcome?: IncidentOutcome
  severity?: IncidentSeverity
  source: string
  title: string
  detail: string
  providerFrom?: string | null
  providerTo?: string | null
  modelFrom?: string | null
  modelTo?: string | null
  /** Deprecated alias: prefer explicit `outcome`. */
  recovered?: boolean
  relatedId?: string | null
  created?: number
}

export type IncidentSummary = {
  unreadCount: number
  unresolvedCount: number
  retryingCount: number
  failoverUnreadCount: number
  consecutivePrimaryFailures: number
  consecutiveFailuresByScope: Record<string, number>
  alertActive: boolean
  alertMessage: string | null
  persistenceError: string | null
  lastIncident: RuntimeIncident | null
  recent: RuntimeIncident[]
}

function sanitizeText(raw: string, maxLen = 240): string {
  return String(raw ?? '')
    .replace(/bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/sk-[\w-]{10,}/g, 'sk-[redacted]')
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, 'AIza[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

function inferScope(category: IncidentCategory, source?: string): IncidentScope {
  if (category === 'model_failover' || category === 'mind_failure') return 'primary_model'
  if (category === 'subagent_receipt_retry') return 'subagent_receipt'
  if (category === 'subagent_failure') return source === 'event-batch' ? 'subagent_receipt' : 'subagent_task'
  if (source === 'user-portrait') return 'user_portrait'
  return 'runtime'
}

function normalizeOutcome(raw: unknown, recoveredFlag: unknown): IncidentOutcome {
  if (raw === 'retrying' || raw === 'recovered' || raw === 'failed') return raw
  return Number(recoveredFlag) === 1 ? 'recovered' : 'failed'
}

function fromRow(row: any): RuntimeIncident {
  const category = row.category as IncidentCategory
  const source = String(row.source)
  const outcome = normalizeOutcome(row.outcome, row.recovered)
  const scope: IncidentScope = (row.scope === 'primary_model' || row.scope === 'subagent_receipt'
    || row.scope === 'subagent_task' || row.scope === 'user_portrait' || row.scope === 'memory' || row.scope === 'runtime')
    ? row.scope
    : inferScope(category, source)
  return {
    id: String(row.id),
    category,
    scope,
    outcome,
    severity: row.severity === 'error' ? 'error' : 'warn',
    source,
    title: String(row.title),
    detail: String(row.detail),
    providerFrom: row.provider_from ?? null,
    providerTo: row.provider_to ?? null,
    modelFrom: row.model_from ?? null,
    modelTo: row.model_to ?? null,
    recovered: outcome === 'recovered',
    acknowledged: Number(row.acknowledged) === 1,
    relatedId: row.related_id ?? null,
    created: Number(row.created) || 0,
  }
}

/**
 * Durable per-tenant incident journal ("对话不中断，异常不隐身").
 * Distinguishes `retrying`, `recovered`, and `failed` outcomes, tracks consecutive failure
 * streaks per module scope, preserves ongoing streak truth across `acknowledgeAll()`, and
 * surfaces DB persistence errors instead of swallowing them.
 */
export class IncidentLog {
  private ready = false
  private isPostgres = false
  private recentCache: RuntimeIncident[] = []
  private readonly scopeStreaks = new Map<IncidentScope, number>()
  private readonly scopeAckWatermark = new Map<IncidentScope, number>()
  private persistenceError: string | null = null

  constructor(private readonly db: HdsiDatabase, private readonly maxStored = 200) {}

  async initialize(postgres = false): Promise<void> {
    this.isPostgres = postgres
    await this.db.run(
      `CREATE TABLE IF NOT EXISTS runtime_incidents (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        scope TEXT,
        outcome TEXT,
        severity TEXT NOT NULL,
        source TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        provider_from TEXT,
        provider_to TEXT,
        model_from TEXT,
        model_to TEXT,
        recovered INTEGER NOT NULL DEFAULT 0,
        acknowledged INTEGER NOT NULL DEFAULT 0,
        related_id TEXT,
        created DOUBLE PRECISION NOT NULL
      )`
    )
    const columns = postgres
      ? await this.db.all("SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='runtime_incidents'")
      : await this.db.all('PRAGMA table_info(runtime_incidents)')
    for (const [name, type] of Object.entries({ scope: 'TEXT', outcome: 'TEXT' })) {
      if (!columns.some((c: any) => c.name === name)) {
        await this.db.run(`ALTER TABLE runtime_incidents ADD COLUMN ${name} ${type}`)
      }
    }
    await this.db.run('CREATE INDEX IF NOT EXISTS runtime_incidents_created ON runtime_incidents(created DESC)')
    const rows = await this.db.all('SELECT * FROM runtime_incidents ORDER BY created DESC LIMIT 30')
    this.recentCache = rows.map(fromRow)
    this.ready = true
    this.persistenceError = null
  }

  /**
   * Call ONLY after a real validated success for the given scope (never on raw HTTP 200 before validation).
   */
  noteScopeSuccess(scope: IncidentScope): void {
    this.scopeStreaks.set(scope, 0)
    this.scopeAckWatermark.delete(scope)
  }

  notePrimarySuccess(): void {
    this.noteScopeSuccess('primary_model')
  }

  async markRecoveredByRelated(relatedId: string, scope?: IncidentScope): Promise<void> {
    if (!relatedId) return
    const key = sanitizeText(relatedId, 128)
    for (const item of this.recentCache) {
      if (item.relatedId === key && item.outcome === 'retrying') {
        item.outcome = 'recovered'
        item.recovered = true
      }
    }
    if (scope) this.noteScopeSuccess(scope)
    if (this.ready) {
      try {
        await this.db.run(
          "UPDATE runtime_incidents SET outcome='recovered', recovered=1 WHERE related_id=? AND (outcome='retrying' OR outcome IS NULL)",
          key
        )
        this.persistenceError = null
      } catch (error) {
        const msg = sanitizeText(error instanceof Error ? error.message : String(error), 160)
        this.persistenceError = `异常恢复状态写库失败：${msg}`
        console.error(JSON.stringify({ incidentLogError: this.persistenceError, at: Date.now() }))
      }
    }
  }

  async markRecoveredByScope(scope: IncidentScope, source?: string): Promise<void> {
    this.noteScopeSuccess(scope)
    for (const item of this.recentCache) {
      if (item.outcome === 'retrying' && item.scope === scope && (!source || item.source === source)) {
        item.outcome = 'recovered'
        item.recovered = true
      }
    }
    if (this.ready) {
      try {
        if (source) {
          await this.db.run(
            "UPDATE runtime_incidents SET outcome='recovered', recovered=1 WHERE source=? AND outcome='retrying'",
            source
          )
        } else {
          await this.db.run(
            "UPDATE runtime_incidents SET outcome='recovered', recovered=1 WHERE scope=? AND outcome='retrying'",
            scope
          )
        }
        this.persistenceError = null
      } catch (error) {
        const msg = sanitizeText(error instanceof Error ? error.message : String(error), 160)
        this.persistenceError = `异常恢复状态写库失败：${msg}`
        console.error(JSON.stringify({ incidentLogError: this.persistenceError, at: Date.now() }))
      }
    }
  }

  async record(input: RecordIncidentInput): Promise<RuntimeIncident> {
    const source = sanitizeText(input.source, 64) || 'runtime'
    const scope = input.scope ?? inferScope(input.category, source)
    const outcome: IncidentOutcome = input.outcome
      ?? (input.recovered === true ? 'recovered' : 'failed')
    const incident: RuntimeIncident = {
      id: 'inc-' + randomUUID().slice(0, 12),
      category: input.category,
      scope,
      outcome,
      severity: input.severity ?? (outcome === 'failed' ? 'error' : 'warn'),
      source,
      title: sanitizeText(input.title, 120) || '运行时异常',
      detail: sanitizeText(input.detail, 240) || '未提供详细原因',
      providerFrom: input.providerFrom ? sanitizeText(input.providerFrom, 64) : null,
      providerTo: input.providerTo ? sanitizeText(input.providerTo, 64) : null,
      modelFrom: input.modelFrom ? sanitizeText(input.modelFrom, 80) : null,
      modelTo: input.modelTo ? sanitizeText(input.modelTo, 80) : null,
      recovered: outcome === 'recovered',
      acknowledged: false,
      relatedId: input.relatedId ? sanitizeText(input.relatedId, 128) : null,
      created: input.created ?? Date.now(),
    }

    this.scopeStreaks.set(scope, (this.scopeStreaks.get(scope) ?? 0) + 1)
    this.recentCache = [incident, ...this.recentCache].slice(0, 30)

    if (this.ready) {
      try {
        await this.db.run(
          `INSERT INTO runtime_incidents
            (id, category, scope, outcome, severity, source, title, detail, provider_from, provider_to, model_from, model_to, recovered, acknowledged, related_id, created)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          incident.id,
          incident.category,
          incident.scope,
          incident.outcome,
          incident.severity,
          incident.source,
          incident.title,
          incident.detail,
          incident.providerFrom,
          incident.providerTo,
          incident.modelFrom,
          incident.modelTo,
          incident.recovered ? 1 : 0,
          0,
          incident.relatedId,
          incident.created
        )
        this.persistenceError = null
        if (Math.random() < 0.15) {
          await this.db.run(
            `DELETE FROM runtime_incidents WHERE id NOT IN (
               SELECT id FROM runtime_incidents ORDER BY created DESC LIMIT ?
             )`,
            this.maxStored
          )
        }
      } catch (error) {
        const msg = sanitizeText(error instanceof Error ? error.message : String(error), 160)
        this.persistenceError = `异常记录落盘失败（仅暂存内存）：${msg}`
        console.error(JSON.stringify({ incidentLogError: this.persistenceError, at: Date.now() }))
      }
    }

    return incident
  }

  /**
   * Acknowledge unread reminders WITHOUT resetting ongoing failure streaks.
   * Throws on DB failure so callers never show a fake "acknowledged" confirmation.
   */
  async acknowledgeAll(): Promise<{ acknowledged: number }> {
    let dbCount = 0
    if (this.ready) {
      try {
        const res = await this.db.run('UPDATE runtime_incidents SET acknowledged=1 WHERE acknowledged=0')
        if (typeof res?.changes === 'number') dbCount = res.changes
        this.persistenceError = null
      } catch (error) {
        const msg = sanitizeText(error instanceof Error ? error.message : String(error), 160)
        this.persistenceError = `标为已阅写入失败：${msg}`
        console.error(JSON.stringify({ incidentLogError: this.persistenceError, at: Date.now() }))
        throw Object.assign(new Error(this.persistenceError), { statusCode: 500 })
      }
    }
    let cacheCount = 0
    for (const item of this.recentCache) {
      if (!item.acknowledged) {
        item.acknowledged = true
        cacheCount++
      }
    }
    // Mute alert only for the already-observed streak level; ongoing fault truth stays intact.
    for (const [scope, streak] of this.scopeStreaks.entries()) {
      if (streak > 0) this.scopeAckWatermark.set(scope, streak)
    }
    return { acknowledged: Math.max(dbCount, cacheCount) }
  }

  async list(limit = 30): Promise<RuntimeIncident[]> {
    const cap = Math.max(1, Math.min(100, Math.floor(limit)))
    if (!this.ready) return this.recentCache.slice(0, cap)
    try {
      const rows = await this.db.all('SELECT * FROM runtime_incidents ORDER BY created DESC LIMIT ?', cap)
      const list = rows.map(fromRow)
      this.recentCache = list.slice(0, 30)
      return list
    } catch (error) {
      const msg = sanitizeText(error instanceof Error ? error.message : String(error), 160)
      this.persistenceError = `读取异常账本失败：${msg}`
      console.error(JSON.stringify({ incidentLogError: this.persistenceError, at: Date.now() }))
      return this.recentCache.slice(0, cap)
    }
  }

  getSummary(): IncidentSummary {
    const unread = this.recentCache.filter(item => !item.acknowledged)
    const unresolved = unread.filter(item => item.outcome === 'failed')
    const retrying = unread.filter(item => item.outcome === 'retrying')
    const failoverUnread = unread.filter(item => item.category === 'model_failover')
    const streaksObj: Record<string, number> = {}
    let primaryStreak = 0
    let unackedHighScope: { scope: IncidentScope; streak: number } | undefined

    for (const [scope, streak] of this.scopeStreaks.entries()) {
      if (streak > 0) streaksObj[scope] = streak
      if (scope === 'primary_model') primaryStreak = streak
      const ackedAt = this.scopeAckWatermark.get(scope) ?? 0
      if (streak >= 3 && streak > ackedAt) {
        if (!unackedHighScope || scope === 'primary_model') {
          unackedHighScope = { scope, streak }
        }
      }
    }

    const alertActive = Boolean(this.persistenceError) || Boolean(unackedHighScope) || unresolved.length >= 2
    let alertMessage: string | null = null
    if (this.persistenceError) {
      alertMessage = this.persistenceError
    } else if (unackedHighScope) {
      const scopeLabels: Record<IncidentScope, string> = {
        primary_model: '主模型通道',
        subagent_receipt: '后台任务回执消化',
        subagent_task: '后台子代理任务',
        user_portrait: '空闲用户画像整理',
        memory: '长期记忆整理',
        runtime: '运行时模块',
      }
      const latestForScope = unread.find(i => i.scope === unackedHighScope!.scope) ?? this.recentCache.find(i => i.scope === unackedHighScope!.scope)
      alertMessage = `${scopeLabels[unackedHighScope.scope]}已连续异常 ${unackedHighScope.streak} 次${latestForScope?.modelTo ? `（当前由 ${latestForScope.modelTo} 兜底）` : ''}，请检查。`
    } else if (unresolved.length >= 2) {
      alertMessage = `近期有 ${unresolved.length} 条最终失败异常未处理，点击查看详情。`
    }

    return {
      unreadCount: unread.length,
      unresolvedCount: unresolved.length,
      retryingCount: retrying.length,
      failoverUnreadCount: failoverUnread.length,
      consecutivePrimaryFailures: primaryStreak,
      consecutiveFailuresByScope: streaksObj,
      alertActive,
      alertMessage,
      persistenceError: this.persistenceError,
      lastIncident: this.recentCache[0] ?? null,
      recent: this.recentCache.slice(0, 15),
    }
  }
}
