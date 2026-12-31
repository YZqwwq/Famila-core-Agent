import { randomUUID } from 'node:crypto'
import type { HdsiDatabase, Query } from './hdsiDatabase'

export type ActivityKind =
  | 'awakening'
  | 'tool_action'
  | 'persona_revision'
  | 'persona_rollback'
  | 'scene_commit'

export interface ActivityEntry {
  id: string
  createdAt: number
  createdAtLocal: string
  kind: ActivityKind
  summary: string
  detail: Record<string, unknown>
  requestId: string | null
  batchId: string | null
}

export interface ActivityInput {
  kind: ActivityKind
  summary: string
  detail?: Record<string, unknown>
  requestId?: string | null
  batchId?: string | null
  createdAt?: number
}

const bjTime = (ms: number) => new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })

export function redactText(text: string) {
  return text
    .replace(/(?:sk-[\w-]{12,}|famdev_[a-f0-9]{24,}|Bearer\s+[^\s"',}]+|AIza[\w-]{30,}|postgres(?:ql)?:\/\/[^\s"']+)/gi, '[redacted]')
    .replace(/(["']?(?:[\w.-]*_)?(?:api[-_]?key|password|passwd|secret|token|accessToken|refreshToken|clientSecret|authorization|密钥|密码)["']?\s*[:=：]\s*)(?:"(?:\\.|[^"\\])*"?|'[^']*'?|[^\s,;，}]+)/gi, '$1[redacted]')
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]'
  if (typeof value === 'string') {
    return redactText(value).slice(0, 1200)
  }
  if (Array.isArray(value)) return value.slice(0, 20).map(item => redactValue(item, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 25)) {
      out[k] = /^(?:key|密钥|密码)$|api[-_]?key|token|password|passwd|secret|authorization/i.test(k) ? '[redacted]' : redactValue(v, depth + 1)
    }
    return out
  }
  return value
}

/** Unified durable audit trail for all Famila actions, thoughts, self-awakenings, and persona revisions. */
export class ActivityLog {
  constructor(private readonly db: HdsiDatabase) {}

  async initialize() {
    await this.db.run(`CREATE TABLE IF NOT EXISTS famila_activity_logs (
      id TEXT PRIMARY KEY,
      created_at DOUBLE PRECISION NOT NULL,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL,
      detail TEXT NOT NULL,
      request_id TEXT,
      batch_id TEXT
    )`)
  }

  async record(input: ActivityInput, query: Query = this.db.run.bind(this.db)): Promise<ActivityEntry> {
    const id = 'act-' + randomUUID().slice(0, 16)
    const createdAt = input.createdAt ?? Date.now()
    const summary = redactText(String(input.summary ?? '')).trim().slice(0, 240)
    const safeDetail = redactValue(input.detail ?? {}) as Record<string, unknown>
    if (input.kind === 'scene_commit') {
      const { scriptContent, replies } = input.detail ?? {}
      if (typeof scriptContent === 'string') safeDetail.scriptContent = redactText(scriptContent)
      if (Array.isArray(replies)) safeDetail.replies = replies.map(reply => redactText(String(reply)))
    }
    const encoded = JSON.stringify(safeDetail)
    await query(
      'INSERT INTO famila_activity_logs (id, created_at, kind, summary, detail, request_id, batch_id) VALUES (?,?,?,?,?,?,?)',
      id,
      createdAt,
      input.kind,
      summary,
      encoded,
      input.requestId ?? null,
      input.batchId ?? null
    )
    return {
      id,
      createdAt,
      createdAtLocal: bjTime(createdAt),
      kind: input.kind,
      summary,
      detail: safeDetail,
      requestId: input.requestId ?? null,
      batchId: input.batchId ?? null
    }
  }

  async list(limit = 50, kind?: ActivityKind): Promise<ActivityEntry[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)))
    const rows = kind
      ? await this.db.all(
          'SELECT id, created_at, kind, summary, detail, request_id, batch_id FROM famila_activity_logs WHERE kind=? ORDER BY created_at DESC LIMIT ?',
          kind,
          safeLimit
        )
      : await this.db.all(
          'SELECT id, created_at, kind, summary, detail, request_id, batch_id FROM famila_activity_logs ORDER BY created_at DESC LIMIT ?',
          safeLimit
        )
    return rows.map((row: any) => {
      let detail: Record<string, unknown> = {}
      try { detail = JSON.parse(String(row.detail ?? '{}')) } catch {}
      const createdAt = Number(row.created_at)
      return {
        id: String(row.id),
        createdAt,
        createdAtLocal: bjTime(createdAt),
        kind: row.kind as ActivityKind,
        summary: String(row.summary ?? ''),
        detail,
        requestId: row.request_id ? String(row.request_id) : null,
        batchId: row.batch_id ? String(row.batch_id) : null
      }
    })
  }
}
