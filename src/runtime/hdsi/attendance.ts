import { randomUUID } from 'node:crypto'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import { mediaError } from './mediaStore'

export type AttendanceDayType = 'workday' | 'overtime_day'
export type AttendancePresenceState = 'none' | 'at_office' | 'leaving' | 'left'
export type AttendanceEventKind = 'enter' | 'leave' | 'nfc' | 'manual_in' | 'manual_out'

export interface AttendanceConfig {
  enabled: boolean
  overtimeStartMinute: number // minutes from 00:00 Beijing, default 1065 (17:45)
  leaveDebounceMinutes: number // default 40
  dayCutoffHour: number // default 4 (04:00 Beijing)
  weekendDeductMinutes: number // default 0
  officeWifiSsids: string[]
  officeLat: number | null
  officeLng: number | null
  officeRadiusMeters: number
  walletPackages: string[]
  nfcCardUids: string[]
  shareWithFamila: boolean
}

export interface AttendanceDayRecord {
  dayKey: string
  dayType: AttendanceDayType
  dayTypeOverride: AttendanceDayType | null
  effectiveDayType: AttendanceDayType
  clockIn: number | null
  clockOut: number | null
  clockInSource: string
  clockOutSource: string
  presenceState: AttendancePresenceState
  pendingLeaveAt: number | null
  pendingLeaveSource: string
  workMinutes: number
  overtimeMinutes: number
  liveWorkMinutes: number
  liveOvertimeMinutes: number
  manualIn: number | null
  manualOut: number | null
  note: string
  updatedAt: number
}

export interface AttendanceEventInput {
  id?: string
  kind: AttendanceEventKind
  source?: string
  eventAt?: number
  rawAt?: number
  calibratedAt?: number | null
  meta?: Record<string, unknown>
}

export interface AttendanceOverview {
  now: number
  todayKey: string
  config: AttendanceConfig
  today: AttendanceDayRecord
  weekOvertimeMinutes: number
  monthOvertimeMinutes: number
  weekWorkDays: number
  monthOvertimeDays: number
  days: AttendanceDayRecord[]
}

export const DEFAULT_WALLET_PACKAGES = [
  'com.finshell.wallet',
  'com.coloros.wallet',
  'com.heytap.wallet',
  'com.oplus.wallet',
  'com.miui.tsmclient',
  'com.mipay.wallet',
  'com.huawei.wallet',
  'com.hihonor.wallet',
  'com.vivo.wallet',
  'com.samsung.android.spay'
]

export const DEFAULT_ATTENDANCE_CONFIG: AttendanceConfig = {
  enabled: false,
  overtimeStartMinute: 17 * 60 + 45, // 17:45
  leaveDebounceMinutes: 40,
  dayCutoffHour: 4,
  weekendDeductMinutes: 0,
  officeWifiSsids: [],
  officeLat: null,
  officeLng: null,
  officeRadiusMeters: 200,
  walletPackages: [...DEFAULT_WALLET_PACKAGES],
  nfcCardUids: [],
  shareWithFamila: true
}

const BJ_OFFSET_MS = 8 * 3600 * 1000
const DAY_MS = 24 * 3600 * 1000
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

/** Compute Beijing attendance day key using a day cutoff hour (default 04:00). */
export function attendanceDayKey(tsMs: number, cutoffHour = 4): string {
  const shifted = tsMs + BJ_OFFSET_MS - cutoffHour * 3600 * 1000
  return new Date(shifted).toISOString().slice(0, 10)
}

/** Midnight 00:00:00+08:00 timestamp in UTC ms for a given YYYY-MM-DD key. */
export function beijingMidnightMs(dayKey: string): number {
  const [y, m, d] = dayKey.split('-').map(Number)
  return Date.UTC(y, m - 1, d, 0, 0, 0, 0) - BJ_OFFSET_MS
}

/** Default day type based on Beijing calendar weekday: Mon-Fri workday, Sat-Sun overtime_day. */
export function defaultDayTypeForKey(dayKey: string): AttendanceDayType {
  const [y, m, d] = dayKey.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return dow === 0 || dow === 6 ? 'overtime_day' : 'workday'
}

/** Monday YYYY-MM-DD of the Beijing ISO week containing dayKey. */
export function beijingWeekStartKey(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const dow = dt.getUTCDay()
  const back = dow === 0 ? 6 : dow - 1
  return new Date(dt.getTime() - back * DAY_MS).toISOString().slice(0, 10)
}

export function computeDurations(
  dayKey: string,
  effectiveDayType: AttendanceDayType,
  inMs: number | null,
  outMs: number | null,
  config: Pick<AttendanceConfig, 'overtimeStartMinute' | 'weekendDeductMinutes'>
): { workMinutes: number; overtimeMinutes: number } {
  if (!inMs || !outMs || outMs <= inMs) return { workMinutes: 0, overtimeMinutes: 0 }
  const workMinutes = Math.max(0, Math.round((outMs - inMs) / 60000))
  if (effectiveDayType === 'overtime_day') {
    const deduct = Math.max(0, Math.min(240, Math.floor(config.weekendDeductMinutes || 0)))
    return { workMinutes, overtimeMinutes: Math.max(0, workMinutes - deduct) }
  }
  const thresholdMs = beijingMidnightMs(dayKey) + config.overtimeStartMinute * 60000
  if (outMs <= thresholdMs) return { workMinutes, overtimeMinutes: 0 }
  const overtimeStart = Math.max(inMs, thresholdMs)
  return { workMinutes, overtimeMinutes: Math.max(0, Math.round((outMs - overtimeStart) / 60000)) }
}

function formatBeijingClock(ms: number): string {
  const d = new Date(ms + BJ_OFFSET_MS)
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0')
}

export function formatMinutesCn(minutes: number): string {
  const clean = Math.max(0, Math.round(minutes))
  if (clean < 60) return `${clean} 分钟`
  const h = Math.floor(clean / 60)
  const m = clean % 60
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
}

function sanitizeStringList(value: unknown, maxItems: number, maxLen: number, upper = false): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().slice(0, maxLen)
    if (!trimmed) continue
    const normalized = upper ? trimmed.toUpperCase() : trimmed
    if (seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
    if (out.length >= maxItems) break
  }
  return out
}

function mergeConfig(stored: Partial<AttendanceConfig> | null | undefined): AttendanceConfig {
  const raw = stored && typeof stored === 'object' ? stored : {}
  const overtimeStartMinute =
    typeof raw.overtimeStartMinute === 'number' &&
    Number.isInteger(raw.overtimeStartMinute) &&
    raw.overtimeStartMinute >= 0 &&
    raw.overtimeStartMinute <= 1439
      ? raw.overtimeStartMinute
      : DEFAULT_ATTENDANCE_CONFIG.overtimeStartMinute
  const leaveDebounceMinutes =
    typeof raw.leaveDebounceMinutes === 'number' &&
    Number.isInteger(raw.leaveDebounceMinutes) &&
    raw.leaveDebounceMinutes >= 5 &&
    raw.leaveDebounceMinutes <= 180
      ? raw.leaveDebounceMinutes
      : DEFAULT_ATTENDANCE_CONFIG.leaveDebounceMinutes
  const dayCutoffHour =
    typeof raw.dayCutoffHour === 'number' &&
    Number.isInteger(raw.dayCutoffHour) &&
    raw.dayCutoffHour >= 0 &&
    raw.dayCutoffHour <= 8
      ? raw.dayCutoffHour
      : DEFAULT_ATTENDANCE_CONFIG.dayCutoffHour
  const weekendDeductMinutes =
    typeof raw.weekendDeductMinutes === 'number' &&
    Number.isInteger(raw.weekendDeductMinutes) &&
    raw.weekendDeductMinutes >= 0 &&
    raw.weekendDeductMinutes <= 240
      ? raw.weekendDeductMinutes
      : DEFAULT_ATTENDANCE_CONFIG.weekendDeductMinutes
  const officeLat =
    typeof raw.officeLat === 'number' && Number.isFinite(raw.officeLat) && raw.officeLat >= -90 && raw.officeLat <= 90
      ? raw.officeLat
      : null
  const officeLng =
    typeof raw.officeLng === 'number' && Number.isFinite(raw.officeLng) && raw.officeLng >= -180 && raw.officeLng <= 180
      ? raw.officeLng
      : null
  const officeRadiusMeters =
    typeof raw.officeRadiusMeters === 'number' &&
    Number.isFinite(raw.officeRadiusMeters) &&
    raw.officeRadiusMeters >= 50 &&
    raw.officeRadiusMeters <= 2000
      ? Math.round(raw.officeRadiusMeters)
      : DEFAULT_ATTENDANCE_CONFIG.officeRadiusMeters

  return {
    enabled: raw.enabled === true,
    overtimeStartMinute,
    leaveDebounceMinutes,
    dayCutoffHour,
    weekendDeductMinutes,
    officeWifiSsids: Array.isArray(raw.officeWifiSsids)
      ? sanitizeStringList(raw.officeWifiSsids, 8, 64)
      : [],
    officeLat,
    officeLng,
    officeRadiusMeters,
    walletPackages: Array.isArray(raw.walletPackages)
      ? sanitizeStringList(raw.walletPackages, 20, 128)
      : [...DEFAULT_WALLET_PACKAGES],
    nfcCardUids: Array.isArray(raw.nfcCardUids)
      ? sanitizeStringList(raw.nfcCardUids, 8, 64, true)
      : [],
    shareWithFamila: raw.shareWithFamila !== false
  }
}

function normalizeRow(row: any, config: AttendanceConfig, now: number): AttendanceDayRecord {
  const dayKey = String(row.day_key)
  const dayType: AttendanceDayType = row.day_type === 'overtime_day' ? 'overtime_day' : 'workday'
  const dayTypeOverride: AttendanceDayType | null =
    row.day_type_override === 'workday' || row.day_type_override === 'overtime_day'
      ? row.day_type_override
      : null
  const effectiveDayType = dayTypeOverride ?? dayType
  const manualIn = row.manual_in != null ? Number(row.manual_in) : null
  const manualOut = row.manual_out != null ? Number(row.manual_out) : null
  const autoIn = row.clock_in != null ? Number(row.clock_in) : null
  const autoOut = row.clock_out != null ? Number(row.clock_out) : null
  const clockIn = manualIn ?? autoIn
  const clockOut = manualOut ?? autoOut
  const presenceState: AttendancePresenceState =
    row.presence_state === 'at_office' || row.presence_state === 'leaving' || row.presence_state === 'left'
      ? row.presence_state
      : 'none'
  const pendingLeaveAt = row.pending_leave_at != null ? Number(row.pending_leave_at) : null
  const settled = computeDurations(dayKey, effectiveDayType, clockIn, clockOut, config)
  const liveOut =
    clockOut != null
      ? clockOut
      : presenceState === 'leaving' && pendingLeaveAt != null
        ? pendingLeaveAt
        : presenceState === 'at_office' && clockIn != null && now > clockIn
          ? now
          : null
  const live = computeDurations(dayKey, effectiveDayType, clockIn, liveOut, config)
  return {
    dayKey,
    dayType,
    dayTypeOverride,
    effectiveDayType,
    clockIn,
    clockOut,
    clockInSource: manualIn != null ? 'manual' : String(row.clock_in_source || ''),
    clockOutSource: manualOut != null ? 'manual' : String(row.clock_out_source || ''),
    presenceState,
    pendingLeaveAt,
    pendingLeaveSource: String(row.pending_leave_source || ''),
    workMinutes: settled.workMinutes,
    overtimeMinutes: settled.overtimeMinutes,
    liveWorkMinutes: live.workMinutes,
    liveOvertimeMinutes: live.overtimeMinutes,
    manualIn,
    manualOut,
    note: String(row.note || ''),
    updatedAt: Number(row.updated_at || 0)
  }
}

export class AttendanceStore {
  private config: AttendanceConfig = { ...DEFAULT_ATTENDANCE_CONFIG }

  constructor(
    private readonly db: HdsiDatabase,
    readonly owner: boolean,
    private readonly now = Date.now
  ) {}

  async initialize() {
    if (!this.owner) return
    await this.db.transaction(async (q) => {
      await q(`CREATE TABLE IF NOT EXISTS famila_attendance_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        settings_json TEXT NOT NULL,
        updated_at DOUBLE PRECISION NOT NULL
      )`)
      await q(`CREATE TABLE IF NOT EXISTS famila_attendance_events (
        id TEXT PRIMARY KEY,
        day_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        source TEXT NOT NULL,
        event_at DOUBLE PRECISION NOT NULL,
        calibrated_at DOUBLE PRECISION,
        raw_at DOUBLE PRECISION NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at DOUBLE PRECISION NOT NULL
      )`)
      await q('CREATE INDEX IF NOT EXISTS famila_attendance_events_day ON famila_attendance_events(day_key, event_at)')
      await q(`CREATE TABLE IF NOT EXISTS famila_attendance_days (
        day_key TEXT PRIMARY KEY,
        day_type TEXT NOT NULL,
        day_type_override TEXT,
        clock_in DOUBLE PRECISION,
        clock_out DOUBLE PRECISION,
        clock_in_source TEXT NOT NULL DEFAULT '',
        clock_out_source TEXT NOT NULL DEFAULT '',
        presence_state TEXT NOT NULL DEFAULT 'none',
        pending_leave_at DOUBLE PRECISION,
        pending_leave_source TEXT NOT NULL DEFAULT '',
        work_minutes INTEGER NOT NULL DEFAULT 0,
        overtime_minutes INTEGER NOT NULL DEFAULT 0,
        manual_in DOUBLE PRECISION,
        manual_out DOUBLE PRECISION,
        note TEXT NOT NULL DEFAULT '',
        updated_at DOUBLE PRECISION NOT NULL
      )`)
      const row = (await q('SELECT settings_json FROM famila_attendance_config WHERE id=1')).rows[0]
      if (row) {
        try {
          this.config = mergeConfig(JSON.parse(String(row.settings_json)))
        } catch {
          this.config = { ...DEFAULT_ATTENDANCE_CONFIG }
        }
      }
    })
  }

  private assertOwner() {
    if (!this.owner) throw mediaError(403, '仅主人可使用考勤统计')
  }

  getConfig(): AttendanceConfig {
    return {
      ...this.config,
      officeWifiSsids: [...this.config.officeWifiSsids],
      walletPackages: [...this.config.walletPackages],
      nfcCardUids: [...this.config.nfcCardUids]
    }
  }

  async updateConfig(patch: Partial<AttendanceConfig>): Promise<AttendanceConfig> {
    this.assertOwner()
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw mediaError(400, '配置格式无效')
    }
    const next = mergeConfig({ ...this.config, ...patch })
    const ts = this.now()
    await this.db.transaction(async (q) => {
      await q(
        `INSERT INTO famila_attendance_config (id, settings_json, updated_at) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=excluded.updated_at`,
        JSON.stringify(next),
        ts
      )
      // Recompute recent 62 days so changed overtime threshold/deduction applies immediately.
      const rows = (
        await q('SELECT * FROM famila_attendance_days ORDER BY day_key DESC LIMIT 62')
      ).rows
      for (const r of rows) {
        await this.recomputeRow(q, r, next, ts)
      }
    })
    this.config = next
    return this.getConfig()
  }

  private async recomputeRow(q: Query, row: any, cfg: AttendanceConfig, ts: number) {
    const dayKey = String(row.day_key)
    const dayType: AttendanceDayType = row.day_type === 'overtime_day' ? 'overtime_day' : 'workday'
    const effectiveDayType: AttendanceDayType =
      row.day_type_override === 'workday' || row.day_type_override === 'overtime_day'
        ? row.day_type_override
        : dayType
    const inMs = row.manual_in != null ? Number(row.manual_in) : row.clock_in != null ? Number(row.clock_in) : null
    const outMs = row.manual_out != null ? Number(row.manual_out) : row.clock_out != null ? Number(row.clock_out) : null
    const { workMinutes, overtimeMinutes } = computeDurations(dayKey, effectiveDayType, inMs, outMs, cfg)
    await q(
      'UPDATE famila_attendance_days SET work_minutes=?, overtime_minutes=?, updated_at=? WHERE day_key=?',
      workMinutes,
      overtimeMinutes,
      ts,
      dayKey
    )
  }

  /** Settle any pending leave older than leaveDebounceMinutes (default 40m). */
  async settlePendingLeaves(nowMs = this.now()) {
    this.assertOwner()
    const debounceMs = this.config.leaveDebounceMinutes * 60000
    await this.db.transaction(async (q) => {
      const pending = (
        await q("SELECT * FROM famila_attendance_days WHERE presence_state='leaving' AND pending_leave_at IS NOT NULL")
      ).rows
      for (const row of pending) {
        const leaveAt = Number(row.pending_leave_at)
        if (!Number.isFinite(leaveAt) || nowMs - leaveAt < debounceMs) continue
        const prevOut = row.clock_out != null ? Number(row.clock_out) : null
        const nextOut = prevOut != null ? Math.max(prevOut, leaveAt) : leaveAt
        const outSource = nextOut === leaveAt ? String(row.pending_leave_source || 'auto') : String(row.clock_out_source || '')
        const effectiveIn = row.manual_in != null ? Number(row.manual_in) : row.clock_in != null ? Number(row.clock_in) : null
        const effectiveOut = row.manual_out != null ? Number(row.manual_out) : nextOut
        const effectiveType: AttendanceDayType =
          row.day_type_override === 'workday' || row.day_type_override === 'overtime_day'
            ? row.day_type_override
            : row.day_type === 'overtime_day'
              ? 'overtime_day'
              : 'workday'
        const { workMinutes, overtimeMinutes } = computeDurations(
          String(row.day_key),
          effectiveType,
          effectiveIn,
          effectiveOut,
          this.config
        )
        await q(
          `UPDATE famila_attendance_days
           SET clock_out=?, clock_out_source=?, presence_state='left', pending_leave_at=NULL, pending_leave_source='',
               work_minutes=?, overtime_minutes=?, updated_at=?
           WHERE day_key=?`,
          nextOut,
          outSource,
          workMinutes,
          overtimeMinutes,
          nowMs,
          String(row.day_key)
        )
      }
    })
  }

  async recordEvent(input: AttendanceEventInput, nowMs = this.now()): Promise<{ accepted: boolean; duplicate: boolean; day: AttendanceDayRecord }> {
    this.assertOwner()
    const validKinds: AttendanceEventKind[] = ['enter', 'leave', 'nfc', 'manual_in', 'manual_out']
    if (!input || !validKinds.includes(input.kind)) throw mediaError(400, '无效的考勤事件类型')
    const rawAt = typeof input.rawAt === 'number' && Number.isFinite(input.rawAt) ? input.rawAt : nowMs
    const calibratedAt =
      typeof input.calibratedAt === 'number' && Number.isFinite(input.calibratedAt) ? input.calibratedAt : null
    const eventAt =
      typeof input.eventAt === 'number' && Number.isFinite(input.eventAt)
        ? input.eventAt
        : calibratedAt ?? rawAt
    if (eventAt < Date.UTC(2020, 0, 1) || eventAt > nowMs + 10 * 60000) {
      throw mediaError(400, '打卡时间超出合理范围')
    }
    const rawId = typeof input.id === 'string' ? input.id : typeof (input as any).eventId === 'string' ? (input as any).eventId : ''
    const id =
      /^[a-zA-Z0-9_-]{8,80}$/.test(rawId.trim())
        ? rawId.trim()
        : 'att_' + randomUUID().replaceAll('-', '')
    const source = typeof input.source === 'string' && input.source.trim()
      ? input.source.trim().slice(0, 40)
      : input.kind.startsWith('manual')
        ? 'manual'
        : input.kind === 'nfc'
          ? 'nfc'
          : 'auto'
    const metaJson = JSON.stringify(input.meta && typeof input.meta === 'object' ? input.meta : {}).slice(0, 1000)
    const dayKey = attendanceDayKey(eventAt, this.config.dayCutoffHour)
    const defaultType = defaultDayTypeForKey(dayKey)
    const debounceMs = this.config.leaveDebounceMinutes * 60000

    let duplicate = false
    let updatedRow: any

    await this.db.transaction(async (q) => {
      const existingEvent = (await q('SELECT id FROM famila_attendance_events WHERE id=?', id)).rows
      if (existingEvent.length) {
        duplicate = true
        updatedRow = (await q('SELECT * FROM famila_attendance_days WHERE day_key=?', dayKey)).rows[0]
        return
      }
      await q(
        `INSERT INTO famila_attendance_events (id, day_key, kind, source, event_at, calibrated_at, raw_at, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        dayKey,
        input.kind,
        source,
        eventAt,
        calibratedAt,
        rawAt,
        metaJson,
        nowMs
      )

      let row = (await q('SELECT * FROM famila_attendance_days WHERE day_key=?', dayKey)).rows[0]
      if (!row) {
        await q(
          `INSERT INTO famila_attendance_days
           (day_key, day_type, day_type_override, clock_in, clock_out, clock_in_source, clock_out_source,
            presence_state, pending_leave_at, pending_leave_source, work_minutes, overtime_minutes, manual_in, manual_out, note, updated_at)
           VALUES (?, ?, NULL, NULL, NULL, '', '', 'none', NULL, '', 0, 0, NULL, NULL, '', ?)`,
          dayKey,
          defaultType,
          nowMs
        )
        row = (await q('SELECT * FROM famila_attendance_days WHERE day_key=?', dayKey)).rows[0]
      }

      let clockIn = row.clock_in != null ? Number(row.clock_in) : null
      let clockOut = row.clock_out != null ? Number(row.clock_out) : null
      let clockInSource = String(row.clock_in_source || '')
      let clockOutSource = String(row.clock_out_source || '')
      let manualIn = row.manual_in != null ? Number(row.manual_in) : null
      let manualOut = row.manual_out != null ? Number(row.manual_out) : null
      let presenceState: AttendancePresenceState =
        row.presence_state === 'at_office' || row.presence_state === 'leaving' || row.presence_state === 'left'
          ? row.presence_state
          : 'none'
      let pendingLeaveAt = row.pending_leave_at != null ? Number(row.pending_leave_at) : null
      let pendingLeaveSource = String(row.pending_leave_source || '')

      if (input.kind === 'enter') {
        // Keep earliest valid arrival of the day; if wallet-calibrated within 10m of existing non-wallet arrival, prefer earlier calibrated time.
        if (clockIn == null || eventAt < clockIn) {
          clockIn = eventAt
          clockInSource = source
        }
        presenceState = 'at_office'
        pendingLeaveAt = null
        pendingLeaveSource = ''
      } else if (input.kind === 'leave') {
        if (clockIn != null || manualIn != null) {
          const effectiveIn = manualIn ?? clockIn!
          if (eventAt > effectiveIn) {
            if (nowMs - eventAt >= debounceMs) {
              if (clockOut == null || eventAt >= clockOut) {
                clockOut = eventAt
                clockOutSource = source
              }
              presenceState = 'left'
              pendingLeaveAt = null
              pendingLeaveSource = ''
            } else {
              presenceState = 'leaving'
              pendingLeaveAt = eventAt
              pendingLeaveSource = source
            }
          }
        }
      } else if (input.kind === 'nfc') {
        const effectiveIn = manualIn ?? clockIn
        if (effectiveIn == null) {
          clockIn = eventAt
          clockInSource = source
          presenceState = 'at_office'
          pendingLeaveAt = null
          pendingLeaveSource = ''
        } else if (eventAt < effectiveIn) {
          clockIn = eventAt
          clockInSource = source
        } else if (eventAt - effectiveIn >= 5 * 60000) {
          clockOut = clockOut != null ? Math.max(clockOut, eventAt) : eventAt
          clockOutSource = source
          presenceState = 'left'
          pendingLeaveAt = null
          pendingLeaveSource = ''
        }
      } else if (input.kind === 'manual_in') {
        manualIn = eventAt
        if (clockIn == null) {
          clockIn = eventAt
          clockInSource = 'manual'
        }
        if (manualOut == null && clockOut == null) {
          presenceState = 'at_office'
          pendingLeaveAt = null
          pendingLeaveSource = ''
        }
      } else if (input.kind === 'manual_out') {
        manualOut = eventAt
        clockOut = eventAt
        clockOutSource = 'manual'
        presenceState = 'left'
        pendingLeaveAt = null
        pendingLeaveSource = ''
      }

      const effectiveType: AttendanceDayType =
        row.day_type_override === 'workday' || row.day_type_override === 'overtime_day'
          ? row.day_type_override
          : row.day_type === 'overtime_day'
            ? 'overtime_day'
            : 'workday'
      const effectiveIn = manualIn ?? clockIn
      const effectiveOut = manualOut ?? clockOut
      const { workMinutes, overtimeMinutes } = computeDurations(dayKey, effectiveType, effectiveIn, effectiveOut, this.config)

      await q(
        `UPDATE famila_attendance_days
         SET clock_in=?, clock_out=?, clock_in_source=?, clock_out_source=?,
             presence_state=?, pending_leave_at=?, pending_leave_source=?,
             work_minutes=?, overtime_minutes=?, manual_in=?, manual_out=?, updated_at=?
         WHERE day_key=?`,
        clockIn,
        clockOut,
        clockInSource,
        clockOutSource,
        presenceState,
        pendingLeaveAt,
        pendingLeaveSource,
        workMinutes,
        overtimeMinutes,
        manualIn,
        manualOut,
        nowMs,
        dayKey
      )
      updatedRow = (await q('SELECT * FROM famila_attendance_days WHERE day_key=?', dayKey)).rows[0]
    })

    const day = updatedRow
      ? normalizeRow(updatedRow, this.config, nowMs)
      : this.emptyDay(dayKey, nowMs)
    return { accepted: true, duplicate, day }
  }

  async updateDay(
    dayKey: string,
    patch: {
      clockIn?: number | null
      clockOut?: number | null
      dayTypeOverride?: AttendanceDayType | null
      note?: string
    },
    nowMs = this.now()
  ): Promise<AttendanceDayRecord> {
    this.assertOwner()
    if (!DAY_KEY_RE.test(dayKey)) throw mediaError(400, '日期格式无效')
    const defaultType = defaultDayTypeForKey(dayKey)
    let savedRow: any

    await this.db.transaction(async (q) => {
      let row = (await q('SELECT * FROM famila_attendance_days WHERE day_key=?', dayKey)).rows[0]
      if (!row) {
        await q(
          `INSERT INTO famila_attendance_days
           (day_key, day_type, day_type_override, clock_in, clock_out, clock_in_source, clock_out_source,
            presence_state, pending_leave_at, pending_leave_source, work_minutes, overtime_minutes, manual_in, manual_out, note, updated_at)
           VALUES (?, ?, NULL, NULL, NULL, '', '', 'none', NULL, '', 0, 0, NULL, NULL, '', ?)`,
          dayKey,
          defaultType,
          nowMs
        )
        row = (await q('SELECT * FROM famila_attendance_days WHERE day_key=?', dayKey)).rows[0]
      }

      let manualIn = row.manual_in != null ? Number(row.manual_in) : null
      let manualOut = row.manual_out != null ? Number(row.manual_out) : null
      let clockIn = row.clock_in != null ? Number(row.clock_in) : null
      let clockOut = row.clock_out != null ? Number(row.clock_out) : null
      let presenceState: AttendancePresenceState =
        row.presence_state === 'at_office' || row.presence_state === 'leaving' || row.presence_state === 'left'
          ? row.presence_state
          : 'none'
      let pendingLeaveAt = row.pending_leave_at != null ? Number(row.pending_leave_at) : null
      let pendingLeaveSource = String(row.pending_leave_source || '')
      let dayTypeOverride: AttendanceDayType | null =
        row.day_type_override === 'workday' || row.day_type_override === 'overtime_day'
          ? row.day_type_override
          : null
      let note = String(row.note || '')

      if ('clockIn' in patch) {
        if (patch.clockIn === null) {
          manualIn = null
          clockIn = null
        } else if (typeof patch.clockIn === 'number' && Number.isFinite(patch.clockIn)) {
          manualIn = patch.clockIn
        } else {
          throw mediaError(400, '上班时间格式无效')
        }
      }
      if ('clockOut' in patch) {
        if (patch.clockOut === null) {
          manualOut = null
          clockOut = null
          pendingLeaveAt = null
          pendingLeaveSource = ''
          if ((manualIn ?? clockIn) != null) presenceState = 'at_office'
          else presenceState = 'none'
        } else if (typeof patch.clockOut === 'number' && Number.isFinite(patch.clockOut)) {
          manualOut = patch.clockOut
          presenceState = 'left'
          pendingLeaveAt = null
          pendingLeaveSource = ''
        } else {
          throw mediaError(400, '下班时间格式无效')
        }
      }
      if ('dayTypeOverride' in patch) {
        if (patch.dayTypeOverride === null || patch.dayTypeOverride === 'workday' || patch.dayTypeOverride === 'overtime_day') {
          dayTypeOverride = patch.dayTypeOverride
        } else {
          throw mediaError(400, '日期类型无效')
        }
      }
      if (typeof patch.note === 'string') {
        note = patch.note.trim().slice(0, 120)
      }

      const effectiveIn = manualIn ?? clockIn
      const effectiveOut = manualOut ?? clockOut
      if (effectiveIn != null && effectiveOut != null && effectiveOut < effectiveIn) {
        throw mediaError(400, '下班时间不能早于上班时间')
      }
      if (effectiveIn == null && effectiveOut == null) {
        presenceState = 'none'
      } else if (effectiveIn != null && effectiveOut == null && presenceState === 'none') {
        presenceState = 'at_office'
      }

      const effectiveType = dayTypeOverride ?? (row.day_type === 'overtime_day' ? 'overtime_day' : 'workday')
      const { workMinutes, overtimeMinutes } = computeDurations(dayKey, effectiveType, effectiveIn, effectiveOut, this.config)

      await q(
        `UPDATE famila_attendance_days
         SET day_type_override=?, clock_in=?, clock_out=?, presence_state=?, pending_leave_at=?, pending_leave_source=?,
             work_minutes=?, overtime_minutes=?, manual_in=?, manual_out=?, note=?, updated_at=?
         WHERE day_key=?`,
        dayTypeOverride,
        clockIn,
        clockOut,
        presenceState,
        pendingLeaveAt,
        pendingLeaveSource,
        workMinutes,
        overtimeMinutes,
        manualIn,
        manualOut,
        note,
        nowMs,
        dayKey
      )
      savedRow = (await q('SELECT * FROM famila_attendance_days WHERE day_key=?', dayKey)).rows[0]
    })

    return normalizeRow(savedRow, this.config, nowMs)
  }

  private emptyDay(dayKey: string, nowMs: number): AttendanceDayRecord {
    const dayType = defaultDayTypeForKey(dayKey)
    return {
      dayKey,
      dayType,
      dayTypeOverride: null,
      effectiveDayType: dayType,
      clockIn: null,
      clockOut: null,
      clockInSource: '',
      clockOutSource: '',
      presenceState: 'none',
      pendingLeaveAt: null,
      pendingLeaveSource: '',
      workMinutes: 0,
      overtimeMinutes: 0,
      liveWorkMinutes: 0,
      liveOvertimeMinutes: 0,
      manualIn: null,
      manualOut: null,
      note: '',
      updatedAt: nowMs
    }
  }

  async overview(limitDays = 31, nowMs = this.now()): Promise<AttendanceOverview> {
    this.assertOwner()
    await this.settlePendingLeaves(nowMs)
    const safeLimit = Math.max(1, Math.min(90, Math.floor(limitDays || 31)))
    const todayKey = attendanceDayKey(nowMs, this.config.dayCutoffHour)
    const weekStart = beijingWeekStartKey(todayKey)
    const monthPrefix = todayKey.slice(0, 7)

    const allRecent = await this.db.all(
      'SELECT * FROM famila_attendance_days ORDER BY day_key DESC LIMIT ?',
      Math.max(safeLimit, 62)
    )

    const normalized = (allRecent as any[]).map((r) => normalizeRow(r, this.config, nowMs))
    const today = normalized.find((d) => d.dayKey === todayKey) ?? this.emptyDay(todayKey, nowMs)

    let weekOvertimeMinutes = 0
    let monthOvertimeMinutes = 0
    let weekWorkDays = 0
    let monthOvertimeDays = 0

    for (const d of normalized) {
      const ot = d.dayKey === todayKey ? d.liveOvertimeMinutes : d.overtimeMinutes
      if (d.dayKey >= weekStart && d.dayKey <= todayKey) {
        weekOvertimeMinutes += ot
        if (d.clockIn != null) weekWorkDays++
      }
      if (d.dayKey.startsWith(monthPrefix) && d.dayKey <= todayKey) {
        monthOvertimeMinutes += ot
        if (ot > 0) monthOvertimeDays++
      }
    }

    return {
      now: nowMs,
      todayKey,
      config: this.getConfig(),
      today,
      weekOvertimeMinutes,
      monthOvertimeMinutes,
      weekWorkDays,
      monthOvertimeDays,
      days: normalized.slice(0, safeLimit)
    }
  }

  /** Ultra-light factual context line for Famila's awareness (owner only, opt-in). */
  async contextLine(nowMs = this.now()): Promise<string | undefined> {
    if (!this.owner || !this.config.shareWithFamila) return undefined
    try {
      const ov = await this.overview(14, nowMs)
      const t = ov.today
      if (t.clockIn == null) return undefined
      const inStr = formatBeijingClock(t.clockIn)
      const weekStr = ov.weekOvertimeMinutes > 0 ? `，本周累计加班 ${formatMinutesCn(ov.weekOvertimeMinutes)}` : ''
      if (t.clockOut != null) {
        const outStr = formatBeijingClock(t.clockOut)
        const otStr = t.overtimeMinutes > 0 ? `（今日加班 ${formatMinutesCn(t.overtimeMinutes)}）` : ''
        return `YZ 今日 ${inStr} 到公司，${outStr} 已下班${otStr}${weekStr}。`
      }
      if (t.presenceState === 'leaving' && t.pendingLeaveAt != null) {
        const leaveStr = formatBeijingClock(t.pendingLeaveAt)
        return `YZ 今日 ${inStr} 到公司，${leaveStr} 暂时离开公司（确认下班中）${weekStr}。`
      }
      const liveOt = t.liveOvertimeMinutes > 0 ? `，今日已加班 ${formatMinutesCn(t.liveOvertimeMinutes)}` : ''
      const dayLabel = t.effectiveDayType === 'overtime_day' ? '（休息日加班）' : ''
      return `YZ 今日 ${inStr} 到公司${dayLabel}，目前仍在公司${liveOt}${weekStr}。`
    } catch {
      return undefined
    }
  }
}
