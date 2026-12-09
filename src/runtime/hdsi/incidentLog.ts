import { randomUUID } from 'node:crypto'
import type { HdsiDatabase } from './hdsiDatabase'

export type IncidentCategory =
  | 'model_failover'
  | 'mind_failure'
  | 'subagent_failure'
  | 'subagent_receipt_retry'
  | 'background_task'

export type IncidentSeverity = 'warn' | 'error'

export type RuntimeIncident = {
  id: string
  category: IncidentCategory
  severity: IncidentSeverity
  source: string
  title: string
  detail: string
  providerFrom: string | null
  providerTo: string | null
  modelFrom: string | null
  modelTo: string | null
  recovered: boolean
  acknowledged: boolean
  relatedId: string | null
  created: number
}

export type RecordIncidentInput = {
  category: IncidentCategory
  severity?: IncidentSeverity
  source: string
  title: string
  detail: string
  providerFrom?: string | null
  providerTo?: string | null
  modelFrom?: string | null
  modelTo?: string | null
  recovered?: boolean
  relatedId?: string | null
  created?: number
}

export type IncidentSummary = {
  unreadCount: number
  unresolvedCount: number
  failoverUnreadCount: number
  consecutivePrimaryFailures: number
  alertActive: boolean
  alertMessage: string | null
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

function fromRow(row: any): RuntimeIncident {
  return {
    id: String(row.id),
    category: row.category as IncidentCategory,
    severity: row.severity === 'error' ? 'error' : 'warn',
    source: String(row.source),
    title: String(row.title),
    detail: String(row.detail),
    providerFrom: row.provider_from ?? null,
    providerTo: row.provider_to ?? null,
    modelFrom: row.model_from ?? null,
    modelTo: row.model_to ?? null,
    recovered: Number(row.recovered) === 1,
    acknowledged: Number(row.acknowledged) === 1,
    relatedId: row.related_id ?? null,
    created: Number(row.created) || 0,
  }
}

/**
 * Durable per-tenant incident journal ("对话不中断，异常不隐身").
 * Records model failovers, main-mind failures, subagent failures, and background task errors
 * so the owner can observe silent degradations without inspecting server logs.
 */
export class IncidentLog {
  private ready = false
  private recentCache: RuntimeIncident[] = []
  private consecutivePrimaryFailures = 0

  constructor(private readonly db: HdsiDatabase, private readonly maxStored = 200) {}

  async initialize(): Promise<void> {
    await this.db.run(
      `CREATE TABLE IF NOT EXISTS runtime_incidents (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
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
    await this.db.run('CREATE INDEX IF NOT EXISTS runtime_incidents_created ON runtime_incidents(created DESC)')
    const rows = await this.db.all('SELECT * FROM runtime_incidents ORDER BY created DESC LIMIT 30')
    this.recentCache = rows.map(fromRow)
    this.ready = true
  }

  notePrimarySuccess(): void {
    this.consecutivePrimaryFailures = 0
  }

  async record(input: RecordIncidentInput): Promise<RuntimeIncident> {
    const incident: RuntimeIncident = {
      id: 'inc-' + randomUUID().slice(0, 12),
      category: input.category,
      severity: input.severity ?? (input.recovered ? 'warn' : 'error'),
      source: sanitizeText(input.source, 64) || 'runtime',
      title: sanitizeText(input.title, 120) || '运行时异常',
      detail: sanitizeText(input.detail, 240) || '未提供详细原因',
      providerFrom: input.providerFrom ? sanitizeText(input.providerFrom, 64) : null,
      providerTo: input.providerTo ? sanitizeText(input.providerTo, 64) : null,
      modelFrom: input.modelFrom ? sanitizeText(input.modelFrom, 80) : null,
      modelTo: input.modelTo ? sanitizeText(input.modelTo, 80) : null,
      recovered: Boolean(input.recovered),
      acknowledged: false,
      relatedId: input.relatedId ? sanitizeText(input.relatedId, 128) : null,
      created: input.created ?? Date.now(),
    }

    if (incident.category === 'model_failover' || incident.category === 'mind_failure') {
      this.consecutivePrimaryFailures++
    }

    this.recentCache = [incident, ...this.recentCache].slice(0, 30)

    if (this.ready) {
      try {
        await this.db.run(
          `INSERT INTO runtime_incidents
            (id, category, severity, source, title, detail, provider_from, provider_to, model_from, model_to, recovered, acknowledged, related_id, created)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          incident.id,
          incident.category,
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
        // Trim oldest entries beyond cap occasionally
        if (Math.random() < 0.15) {
          await this.db.run(
            `DELETE FROM runtime_incidents WHERE id NOT IN (
               SELECT id FROM runtime_incidents ORDER BY created DESC LIMIT ?
             )`,
            this.maxStored
          )
        }
      } catch {}
    }

    return incident
  }

  async acknowledgeAll(): Promise<{ acknowledged: number }> {
    let count = 0
    for (const item of this.recentCache) {
      if (!item.acknowledged) {
        item.acknowledged = true
        count++
      }
    }
    this.consecutivePrimaryFailures = 0
    if (this.ready) {
      try {
        const res = await this.db.run('UPDATE runtime_incidents SET acknowledged=1 WHERE acknowledged=0')
        if (typeof res?.changes === 'number' && res.changes > count) count = res.changes
      } catch {}
    }
    return { acknowledged: count }
  }

  async list(limit = 30): Promise<RuntimeIncident[]> {
    const cap = Math.max(1, Math.min(100, Math.floor(limit)))
    if (!this.ready) return this.recentCache.slice(0, cap)
    try {
      const rows = await this.db.all('SELECT * FROM runtime_incidents ORDER BY created DESC LIMIT ?', cap)
      const list = rows.map(fromRow)
      this.recentCache = list.slice(0, 30)
      return list
    } catch {
      return this.recentCache.slice(0, cap)
    }
  }

  getSummary(): IncidentSummary {
    const unread = this.recentCache.filter(item => !item.acknowledged)
    const unresolved = unread.filter(item => !item.recovered)
    const failoverUnread = unread.filter(item => item.category === 'model_failover')
    const alertActive = this.consecutivePrimaryFailures >= 3 || unresolved.length >= 2
    let alertMessage: string | null = null
    if (this.consecutivePrimaryFailures >= 3) {
      const latest = unread[0] ?? this.recentCache[0]
      alertMessage = `主模型已连续出现 ${this.consecutivePrimaryFailures} 次异常${latest?.modelTo ? `，当前由 ${latest.modelTo} 兜底` : ''}，请检查主通道状态。`
    } else if (unresolved.length >= 2) {
      alertMessage = `近期有 ${unresolved.length} 条未恢复异常，点击查看详情。`
    }
    return {
      unreadCount: unread.length,
      unresolvedCount: unresolved.length,
      failoverUnreadCount: failoverUnread.length,
      consecutivePrimaryFailures: this.consecutivePrimaryFailures,
      alertActive,
      alertMessage,
      lastIncident: this.recentCache[0] ?? null,
      recent: this.recentCache.slice(0, 15),
    }
  }
}
