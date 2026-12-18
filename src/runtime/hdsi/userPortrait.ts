import type { HdsiDatabase } from './hdsiDatabase'
import type { ModelProviderPool } from './modelPool'

export type UserPortraitProfile = {
  summary: string
  chatPreferences: string[]
  livingHabits: string[]
  interestsAndFocus: string[]
  boundariesAndTaboos: string[]
}

export type UserPortraitRecord = {
  userKey: string
  profile: UserPortraitProfile
  lastInboxRowId: number
  lastReflectedAt: number | null
  reflectionCount: number
  updatedAt: number | null
  lastError: string | null
}

export type UserPortraitStatus = {
  userKey: string
  profile: UserPortraitProfile
  hasContent: boolean
  meta: {
    totalUserTurns: number
    newTurnsSinceReflection: number
    minTurnsRequired: number
    minIntervalHours: number
    idleGraceSeconds: number
    lastReflectedAt: number | null
    nextEligibleAt: number | null
    reflectionCount: number
    reflecting: boolean
    eligibleNow: boolean
    lastError: string | null
  }
}

export type UserPortraitOptions = {
  operations?:import('./runtimeOperations').RuntimeOperations
  minTurns?: number
  minIntervalMs?: number
  idleGraceMs?: number
  checkIntervalMs?: number
  failureBackoffMs?: number
  maxTranscriptTurns?: number
  now?: () => number
  isIdle?: () => boolean
  hasPoolColumns?: boolean
  onError?: (errorMessage: string) => void
  onSuccess?: () => void
}

export const DEFAULT_PORTRAIT_MIN_TURNS = 50
export const DEFAULT_PORTRAIT_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000 // 1 day
export const DEFAULT_PORTRAIT_IDLE_GRACE_MS = 2 * 60 * 1000 // 2 minutes idle
export const DEFAULT_PORTRAIT_CHECK_INTERVAL_MS = 5 * 60 * 1000 // 5 minutes
export const DEFAULT_PORTRAIT_FAILURE_BACKOFF_MS = 30 * 60 * 1000 // 30 minutes
export const DEFAULT_USER_KEY = 'default'

export function emptyPortraitProfile(): UserPortraitProfile {
  return {
    summary: '',
    chatPreferences: [],
    livingHabits: [],
    interestsAndFocus: [],
    boundariesAndTaboos: []
  }
}

function normalizeList(input: unknown, maxItems: number, maxLen = 80): string[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of input) {
    const clean = typeof item === 'string' ? item.replace(/\s+/g, ' ').trim().slice(0, maxLen) : ''
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= maxItems) break
  }
  return out
}

export function normalizePortraitProfile(input: unknown): UserPortraitProfile {
  const raw = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const summary = typeof raw.summary === 'string' ? raw.summary.replace(/\s+/g, ' ').trim().slice(0, 220) : ''
  return {
    summary,
    chatPreferences: normalizeList(raw.chatPreferences, 6, 80),
    livingHabits: normalizeList(raw.livingHabits, 6, 80),
    interestsAndFocus: normalizeList(raw.interestsAndFocus, 6, 80),
    boundariesAndTaboos: normalizeList(raw.boundariesAndTaboos, 4, 80)
  }
}

export function portraitHasContent(profile: UserPortraitProfile): boolean {
  return Boolean(
    profile.summary
    || profile.chatPreferences.length
    || profile.livingHabits.length
    || profile.interestsAndFocus.length
    || profile.boundariesAndTaboos.length
  )
}

export function formatPortraitPrompt(profile: UserPortraitProfile): string | undefined {
  if (!portraitHasContent(profile)) return undefined
  const lines: string[] = [
    '【你对对方的长期了解（由过往相处在空闲时整理，仅作自然默契参考，不要刻意念出来或显得像在读用户档案；以当下对话事实优先）】'
  ]
  if (profile.summary) lines.push(`整体印象：${profile.summary}`)
  if (profile.chatPreferences.length) lines.push(`聊天偏好：${profile.chatPreferences.join('；')}`)
  if (profile.livingHabits.length) lines.push(`生活习惯与作息：${profile.livingHabits.join('；')}`)
  if (profile.interestsAndFocus.length) lines.push(`常聊与关注方向：${profile.interestsAndFocus.join('；')}`)
  if (profile.boundariesAndTaboos.length) lines.push(`在意与避讳：${profile.boundariesAndTaboos.join('；')}`)
  return lines.join('\n')
}

function formatHourStamp(ms: number): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(5, 16)
  }
}

function parseJsonObject(text: string): any {
  const cleaned = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
  try {
    return JSON.parse(cleaned)
  } catch {
    for (let pos = cleaned.indexOf('{'); pos >= 0; pos = cleaned.indexOf('{', pos + 1)) {
      try {
        const candidate = JSON.parse(cleaned.slice(pos))
        if (candidate && typeof candidate === 'object') return candidate
      } catch {}
    }
    throw new Error('Portrait reflection did not return valid JSON.')
  }
}

function envPositiveInt(key: string, fallback: number, min: number, max: number): number {
  const raw = process.env[key]?.trim()
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < min || n > max) return fallback
  return Math.floor(n)
}

/**
 * Durable per-user portrait memory focused on chat preferences & living habits.
 * Automatically reflects during idle periods once a user accumulates >= 50 new turns
 * AND >= 1 day has elapsed since the previous reflection.
 */
export class UserPortraitManager {
  readonly minTurns: number
  readonly minIntervalMs: number
  readonly idleGraceMs: number
  readonly checkIntervalMs: number
  readonly failureBackoffMs: number
  readonly maxTranscriptTurns: number
  private readonly now: () => number
  private readonly isIdleCheck: () => boolean
  private readonly hasPoolColumns: boolean
  private readonly onError?: (errorMessage: string) => void
  private readonly onSuccess?: () => void
  private readonly cache = new Map<string, UserPortraitRecord>()
  private timer?: ReturnType<typeof setInterval>
  private inFlight?: Promise<UserPortraitStatus>
  private abortController?: AbortController
  private lastUserActivityAt: number
  private retryAfterAt = 0
  private closing = false

  constructor(
    private readonly db: HdsiDatabase,
    private readonly pool?: ModelProviderPool,
    private readonly options: UserPortraitOptions = {}
  ) {
    this.minTurns = options.minTurns ?? envPositiveInt('FAMILA_USER_PORTRAIT_MIN_TURNS', DEFAULT_PORTRAIT_MIN_TURNS, 1, 1000)
    const envHours = envPositiveInt('FAMILA_USER_PORTRAIT_MIN_INTERVAL_HOURS', 24, 1, 720)
    this.minIntervalMs = options.minIntervalMs ?? (process.env.FAMILA_USER_PORTRAIT_MIN_INTERVAL_HOURS ? envHours * 3600 * 1000 : DEFAULT_PORTRAIT_MIN_INTERVAL_MS)
    this.idleGraceMs = options.idleGraceMs ?? envPositiveInt('FAMILA_USER_PORTRAIT_IDLE_GRACE_MS', DEFAULT_PORTRAIT_IDLE_GRACE_MS, 0, 3600_000)
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_PORTRAIT_CHECK_INTERVAL_MS
    this.failureBackoffMs = options.failureBackoffMs ?? DEFAULT_PORTRAIT_FAILURE_BACKOFF_MS
    this.maxTranscriptTurns = options.maxTranscriptTurns ?? 80
    this.now = options.now ?? (() => Date.now())
    this.isIdleCheck = options.isIdle ?? (() => true)
    this.hasPoolColumns = options.hasPoolColumns ?? true
    this.onError = options.onError
    this.onSuccess = options.onSuccess
    this.lastUserActivityAt = this.now()
  }

  async initialize(): Promise<void> {
    await this.db.run(`CREATE TABLE IF NOT EXISTS user_portraits (
      user_key TEXT PRIMARY KEY,
      profile_json TEXT NOT NULL,
      last_inbox_rowid INTEGER NOT NULL DEFAULT 0,
      last_reflected_at DOUBLE PRECISION,
      reflection_count INTEGER NOT NULL DEFAULT 0,
      updated_at DOUBLE PRECISION NOT NULL,
      last_error TEXT
    )`)
    const rows = await this.db.all('SELECT * FROM user_portraits')
    for (const row of rows) {
      this.cache.set(String(row.user_key), this.rowToRecord(row))
    }
  }

  private rowToRecord(row: any): UserPortraitRecord {
    let parsed: unknown = {}
    try { parsed = JSON.parse(String(row.profile_json ?? '{}')) } catch {}
    return {
      userKey: String(row.user_key),
      profile: normalizePortraitProfile(parsed),
      lastInboxRowId: Number(row.last_inbox_rowid ?? 0),
      lastReflectedAt: row.last_reflected_at == null ? null : Number(row.last_reflected_at),
      reflectionCount: Number(row.reflection_count ?? 0),
      updatedAt: row.updated_at == null ? null : Number(row.updated_at),
      lastError: typeof row.last_error === 'string' && row.last_error ? row.last_error : null
    }
  }

  private getRecord(userKey = DEFAULT_USER_KEY): UserPortraitRecord {
    return this.cache.get(userKey) ?? {
      userKey,
      profile: emptyPortraitProfile(),
      lastInboxRowId: 0,
      lastReflectedAt: null,
      reflectionCount: 0,
      updatedAt: null,
      lastError: null
    }
  }

  private async saveRecord(record: UserPortraitRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO user_portraits (user_key, profile_json, last_inbox_rowid, last_reflected_at, reflection_count, updated_at, last_error)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(user_key) DO UPDATE SET
         profile_json=excluded.profile_json,
         last_inbox_rowid=excluded.last_inbox_rowid,
         last_reflected_at=excluded.last_reflected_at,
         reflection_count=excluded.reflection_count,
         updated_at=excluded.updated_at,
         last_error=excluded.last_error`,
      record.userKey,
      JSON.stringify(record.profile),
      record.lastInboxRowId,
      record.lastReflectedAt,
      record.reflectionCount,
      record.updatedAt ?? this.now(),
      record.lastError
    )
    this.cache.set(record.userKey, record)
  }

  noteUserActivity(): void {
    this.lastUserActivityAt = this.now()
  }

  promptSection(userKey = DEFAULT_USER_KEY): string | undefined {
    return formatPortraitPrompt(this.getRecord(userKey).profile)
  }

  private userFilterSql(): string {
    return this.hasPoolColumns ? "kind='user_message'" : '1=1'
  }

  private async countUserTurns(afterRowId: number): Promise<{ total: number; sinceLast: number; maxRowId: number }> {
    const filter = this.userFilterSql()
    const [totals] = await this.db.all(`SELECT count(*) AS total, coalesce(max(rowid), 0) AS max_rowid FROM inbox WHERE ${filter}`)
    const [since] = await this.db.all(`SELECT count(*) AS n FROM inbox WHERE ${filter} AND rowid > ?`, afterRowId)
    return {
      total: Number(totals?.total ?? 0),
      sinceLast: Number(since?.n ?? 0),
      maxRowId: Number(totals?.max_rowid ?? 0)
    }
  }

  async getStatus(userKey = DEFAULT_USER_KEY): Promise<UserPortraitStatus> {
    const record = this.getRecord(userKey)
    const counts = await this.countUserTurns(record.lastInboxRowId)
    const now = this.now()
    const timeOk = record.lastReflectedAt === null || (now - record.lastReflectedAt >= this.minIntervalMs)
    const turnsOk = counts.sinceLast >= this.minTurns
    const nextEligibleAt = record.lastReflectedAt === null
      ? null
      : record.lastReflectedAt + this.minIntervalMs
    return {
      userKey,
      profile: record.profile,
      hasContent: portraitHasContent(record.profile),
      meta: {
        totalUserTurns: counts.total,
        newTurnsSinceReflection: counts.sinceLast,
        minTurnsRequired: this.minTurns,
        minIntervalHours: Math.round((this.minIntervalMs / 3600_000) * 10) / 10,
        idleGraceSeconds: Math.round(this.idleGraceMs / 1000),
        lastReflectedAt: record.lastReflectedAt,
        nextEligibleAt,
        reflectionCount: record.reflectionCount,
        reflecting: Boolean(this.inFlight),
        eligibleNow: turnsOk && timeOk,
        lastError: record.lastError
      }
    }
  }

  /** Manual user edit or clear from Workbench; preserves turn/time reflection counters. */
  async updatePortrait(patch: Partial<UserPortraitProfile>, userKey = DEFAULT_USER_KEY): Promise<UserPortraitStatus> {
    const existing = this.getRecord(userKey)
    const merged = normalizePortraitProfile({
      ...existing.profile,
      ...patch
    })
    const updated: UserPortraitRecord = {
      ...existing,
      profile: merged,
      updatedAt: this.now(),
      lastError: null
    }
    await this.saveRecord(updated)
    return this.getStatus(userKey)
  }

  start(): void {
    if (this.timer || this.closing) return
    this.timer = setInterval(() => {
      void this.maybeReflectOnIdle().catch(() => {})
    }, this.checkIntervalMs)
    this.timer.unref()
  }

  /** Check trigger conditions and run reflection quietly if the runtime is truly idle. */
  async maybeReflectOnIdle(userKey = DEFAULT_USER_KEY): Promise<boolean> {
    if (this.options.operations?.paused || this.closing || this.inFlight || !this.pool) return false
    const now = this.now()
    if (now < this.retryAfterAt) return false
    if (!this.isIdleCheck()) return false
    if (now - this.lastUserActivityAt < this.idleGraceMs) return false
    const status = await this.getStatus(userKey)
    if (!status.meta.eligibleNow) return false
    await this.reflectNow({ userKey, force: false })
    return true
  }

  /** Trigger portrait reflection (automatic when eligible, or forced manually from Workbench). */
  async reflectNow(options: { userKey?: string; force?: boolean } = {}): Promise<UserPortraitStatus> {
    const userKey = options.userKey ?? DEFAULT_USER_KEY
    if (this.inFlight) return this.inFlight
    if (!this.pool) throw new Error('Model pool unavailable for user portrait reflection.')

    const task = (async (): Promise<UserPortraitStatus> => {
      const existing = this.getRecord(userKey)
      const counts = await this.countUserTurns(existing.lastInboxRowId)
      const now = this.now()
      const timeOk = existing.lastReflectedAt === null || (now - existing.lastReflectedAt >= this.minIntervalMs)
      if (!options.force && (counts.sinceLast < this.minTurns || !timeOk)) {
        return this.getStatus(userKey)
      }
      if (counts.total === 0) {
        return this.getStatus(userKey)
      }

      const transcript = await this.loadTranscript(existing.lastInboxRowId, options.force ? true : false)
      if (!transcript.lines.length) {
        return this.getStatus(userKey)
      }

      const controller = new AbortController()
      this.abortController = controller
      const deadline = setTimeout(() => controller.abort(new Error('Portrait reflection timed out')), 90_000)
      try {
        const systemPrompt = [
          '你是法弥拉的后台记忆整理模块。请根据「已有用户画像」与「近期真实对话记录」，提炼并更新一份克制、客观、极简的「用户聊天偏好与生活习惯画像」。',
          '严格规则：',
          '1. 只记录对话中有明确依据的长期模式（说话偏好、沟通节奏、常聊话题、作息与生活习惯、明确表达过的喜恶/雷区）。',
          '2. 严禁臆测未提及的年龄、职业、性格标签或鸡汤式总结；没有充分证据的维度请保持空数组 []。',
          '3. 保留已有画像中仍然成立的条目，如新对话推翻了旧认知则更新或删除。',
          '4. 每条保持简短自然（不超过 35 个中文字），整体保持轻盈。',
          '5. 只输出一个合法 JSON 对象，不要包含任何多余说明或 Markdown 标记，格式如下：',
          '{"summary":"一两句自然概括（可为空字符串）","chatPreferences":["..."],"livingHabits":["..."],"interestsAndFocus":["..."],"boundariesAndTaboos":["..."]}'
        ].join('\n')

        const userPrompt = [
          `【已有用户画像】\n${JSON.stringify(existing.profile, null, 2)}`,
          `【近期对话记录（共 ${transcript.userTurnCount} 轮用户输入，时间戳为北京时间）】\n${transcript.lines.join('\n')}`
        ].join('\n\n')

        const response = await this.pool!.request({
          model: this.pool!.primaryProvider().model,
          temperature: 0.2,
          max_tokens: 1024,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        }, { signal: controller.signal, operations:this.options.operations, scope:options.force?'portrait':'idle_portrait',
          beforeAttempt:async()=>{if(!options.force&&this.options.operations?.paused) throw Error('Idle reflection suspended')} })

        const rawText = response.payload?.choices?.[0]?.message?.content
        if (typeof rawText !== 'string' || !rawText.trim()) {
          throw new Error('Portrait reflection returned empty content.')
        }
        const parsed = parseJsonObject(rawText)
        const nextProfile = normalizePortraitProfile(parsed)
        const finishedAt = this.now()
        await this.saveRecord({
          userKey,
          profile: nextProfile,
          lastInboxRowId: Math.max(existing.lastInboxRowId, transcript.maxRowId),
          lastReflectedAt: finishedAt,
          reflectionCount: existing.reflectionCount + 1,
          updatedAt: finishedAt,
          lastError: null
        })
        this.retryAfterAt = 0
        try { this.onSuccess?.() } catch {}
        return this.getStatus(userKey)
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 160)
        this.retryAfterAt = this.now() + this.failureBackoffMs
        try { this.onError?.(message) } catch {}
        await this.saveRecord({
          ...existing,
          updatedAt: this.now(),
          lastError: message
        })
        if (options.force) throw error
        return this.getStatus(userKey)
      } finally {
        clearTimeout(deadline)
        if (this.abortController === controller) this.abortController = undefined
      }
    })()

    this.inFlight = task
    try {
      return await task
    } finally {
      if (this.inFlight === task) this.inFlight = undefined
    }
  }

  private async loadTranscript(afterRowId: number, fallbackRecent: boolean): Promise<{ lines: string[]; maxRowId: number; userTurnCount: number }> {
    const filter = this.userFilterSql()
    let userRows = await this.db.all(
      `SELECT id, rowid, text, created, ${this.hasPoolColumns ? 'batch_id' : 'NULL AS batch_id'}
       FROM inbox WHERE ${filter} AND rowid > ? ORDER BY rowid DESC LIMIT ?`,
      afterRowId,
      this.maxTranscriptTurns
    )
    if (!userRows.length && fallbackRecent) {
      userRows = await this.db.all(
        `SELECT id, rowid, text, created, ${this.hasPoolColumns ? 'batch_id' : 'NULL AS batch_id'}
         FROM inbox WHERE ${filter} ORDER BY rowid DESC LIMIT ?`,
        this.maxTranscriptTurns
      )
    }
    if (!userRows.length) return { lines: [], maxRowId: afterRowId, userTurnCount: 0 }
    userRows.reverse()

    const minCreated = Number(userRows[0].created ?? 0)
    const replyRows = await this.db.all(
      `SELECT inbox_id, ${this.hasPoolColumns ? 'batch_id,' : 'NULL AS batch_id,'} content, created
       FROM outbox WHERE created >= ? ORDER BY created, rowid LIMIT ?`,
      minCreated - 1000,
      this.maxTranscriptTurns * 3
    )

    const repliesByInbox = new Map<string, string[]>()
    const repliesByBatch = new Map<string, string[]>()
    for (const r of replyRows) {
      const content = String(r.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 160)
      if (!content) continue
      if (r.inbox_id) {
        const arr = repliesByInbox.get(String(r.inbox_id)) ?? []
        arr.push(content)
        repliesByInbox.set(String(r.inbox_id), arr)
      }
      if (r.batch_id) {
        const arr = repliesByBatch.get(String(r.batch_id)) ?? []
        arr.push(content)
        repliesByBatch.set(String(r.batch_id), arr)
      }
    }

    const lines: string[] = []
    let maxRowId = afterRowId
    for (const row of userRows) {
      const rowId = Number(row.rowid ?? 0)
      if (rowId > maxRowId) maxRowId = rowId
      const stamp = formatHourStamp(Number(row.created ?? this.now()))
      const userText = String(row.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 260)
      lines.push(`[${stamp}] 用户：${userText}`)
      const linked = repliesByInbox.get(String(row.id))
        ?? (row.batch_id ? repliesByBatch.get(String(row.batch_id)) : undefined)
      if (linked?.length) {
        lines.push(`[${stamp}] 法弥拉：${linked.slice(0, 2).join(' / ').slice(0, 220)}`)
      }
    }
    return { lines, maxRowId, userTurnCount: userRows.length }
  }

  async close(): Promise<void> {
    this.closing = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.abortController?.abort(new Error('Runtime closing'))
    if (this.inFlight) {
      await this.inFlight.catch(() => {})
    }
  }
}
