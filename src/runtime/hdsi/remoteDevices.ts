import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { HdsiDatabase } from './hdsiDatabase'

export type DevicePlatform = 'macos' | 'windows' | 'linux' | 'android' | 'unknown'

export interface PrivacyBlacklistConfig {
  enabled: boolean
  apps: string[]
  titleKeywords: string[]
  updatedAt: number
}

export interface RemoteDeviceRecord {
  id: string
  deviceKey: string
  name: string
  platform: DevicePlatform
  appVersion: string
  allowRemoteView: boolean
  localViewEnabled: boolean
  activeApp: string
  activeWindowTitle: string
  lastSeenAt: number
  createdAt: number
  updatedAt: number
  online: boolean
  effectiveViewEnabled: boolean
}

export interface DeviceViewLogEntry {
  id: number
  deviceId: string
  deviceName: string
  reason: string
  status: string
  activeApp: string
  message: string
  createdAt: number
}

export interface DeviceRegisterInput {
  deviceKey?: string
  name?: string
  platform?: string
  appVersion?: string
  localViewEnabled?: boolean
}

export interface DevicePollCommand {
  command: 'capture_screen'
  requestId: string
  reason: string
  createdAt: number
}

export interface DevicePollResponse {
  ok: true
  deviceId: string
  deviceName: string
  allowRemoteView: boolean
  privacy: PrivacyBlacklistConfig
  command: DevicePollCommand | null
}

export interface DeviceCaptureSubmission {
  requestId: string
  ok: boolean
  status?: string
  mime?: string
  base64?: string
  activeApp?: string
  activeWindowTitle?: string
  message?: string
}

export interface RemoteScreenCaptureResult {
  ok: boolean
  status:
    | 'ok'
    | 'offline'
    | 'disabled'
    | 'blocked_blacklist'
    | 'permission_denied'
    | 'screen_locked'
    | 'timeout'
    | 'error'
  deviceId?: string
  deviceName?: string
  platform?: DevicePlatform
  activeApp?: string
  activeWindowTitle?: string
  mime?: string
  buffer?: Buffer
  message: string
}

export const DEFAULT_PRIVACY_APPS: readonly string[] = [
  '1Password',
  'Bitwarden',
  'KeePassXC',
  'Keychain Access',
  '钥匙串访问',
  'Passwords',
  '密码',
  'WeChat',
  '微信',
  'QQ',
  'DingTalk',
  '钉钉',
  'Lark',
  '飞书',
  'WeCom',
  '企业微信',
  'Alipay',
  '支付宝'
]

export const DEFAULT_PRIVACY_TITLE_KEYWORDS: readonly string[] = [
  '密码',
  'password',
  '付款',
  '支付',
  '转账',
  '网银',
  '银行',
  '验证码',
  '私密',
  '无痕',
  'incognito',
  'inprivate',
  'private browsing',
  '.env',
  'secret',
  'token',
  'keychain'
]

const DEVICE_ID_RE = /^dev_[a-f0-9]{16}$/
const DEVICE_KEY_RE = /^[a-zA-Z0-9._:-]{6,96}$/
const DEVICE_TOKEN_RE = /^famdev_[a-f0-9]{48}$/
const ONLINE_WINDOW_MS = 45_000
const MAX_DEVICES = 12
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024
const CAPTURE_WAIT_TIMEOUT_MS = 18_000
const POLL_HOLD_MAX_MS = 25_000

const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')
const clip = (s: unknown, max: number) => (typeof s === 'string' ? s.trim().slice(0, max) : '')

function normalizePlatform(raw: unknown): DevicePlatform {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'macos' || s === 'darwin' || s === 'mac') return 'macos'
  if (s === 'windows' || s === 'win32' || s === 'win') return 'windows'
  if (s === 'linux') return 'linux'
  if (s === 'android') return 'android'
  return 'unknown'
}

function normalizeStringList(raw: unknown, maxItems = 80, maxLen = 48): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const clean = clip(item, maxLen)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= maxItems) break
  }
  return out
}

function matchesBlacklist(appName: string, title: string, config: PrivacyBlacklistConfig): string | null {
  if (!config.enabled) return null
  const appLower = appName.trim().toLowerCase()
  const titleLower = title.trim().toLowerCase()
  if (appLower) {
    for (const rule of config.apps) {
      const r = rule.trim().toLowerCase()
      if (r && appLower.includes(r)) return `应用「${rule}」在隐私保护名单中`
    }
  }
  if (titleLower) {
    for (const kw of config.titleKeywords) {
      const k = kw.trim().toLowerCase()
      if (k && titleLower.includes(k)) return `窗口标题命中隐私关键词「${kw}」`
    }
  }
  return null
}

function detectImageMime(buf: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.length < 12) return null
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

interface PendingCapture {
  requestId: string
  deviceId: string
  deviceName: string
  platform: DevicePlatform
  reason: string
  createdAt: number
  dispatched: boolean
  resolve: (result: RemoteScreenCaptureResult) => void
  timer: ReturnType<typeof setTimeout>
}

interface PollWaiter {
  wake: (cmd: DevicePollCommand | null) => void
  timer: ReturnType<typeof setTimeout>
}

export class RemoteDeviceHub {
  readonly owner: boolean
  private readonly postgres: boolean
  private readonly pendingByDevice = new Map<string, PendingCapture>()
  private readonly pendingByRequest = new Map<string, PendingCapture>()
  private readonly pollWaiters = new Map<string, PollWaiter>()
  private readonly activePollIds = new Set<string>()
  private closed = false

  constructor(
    private readonly db: HdsiDatabase,
    options?: { owner?: boolean; postgres?: boolean }
  ) {
    this.owner = options?.owner !== false
    this.postgres = Boolean(options?.postgres)
  }

  async initialize() {
    await this.db.run(`CREATE TABLE IF NOT EXISTS famila_remote_devices (
      id TEXT PRIMARY KEY,
      device_key TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      app_version TEXT NOT NULL DEFAULT '',
      token_hash TEXT NOT NULL,
      allow_remote_view INTEGER NOT NULL DEFAULT 1,
      local_view_enabled INTEGER NOT NULL DEFAULT 1,
      active_app TEXT NOT NULL DEFAULT '',
      active_window_title TEXT NOT NULL DEFAULT '',
      last_seen_at DOUBLE PRECISION NOT NULL DEFAULT 0,
      created_at DOUBLE PRECISION NOT NULL,
      updated_at DOUBLE PRECISION NOT NULL
    )`)
    await this.db.run(`CREATE TABLE IF NOT EXISTS famila_remote_device_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      blacklist_enabled INTEGER NOT NULL DEFAULT 1,
      apps_json TEXT NOT NULL,
      keywords_json TEXT NOT NULL,
      updated_at DOUBLE PRECISION NOT NULL
    )`)
    await this.db.run(
      this.postgres
        ? `CREATE TABLE IF NOT EXISTS famila_remote_device_logs (
            id SERIAL PRIMARY KEY,
            device_id TEXT NOT NULL,
            device_name TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL,
            active_app TEXT NOT NULL DEFAULT '',
            message TEXT NOT NULL DEFAULT '',
            created_at DOUBLE PRECISION NOT NULL
          )`
        : `CREATE TABLE IF NOT EXISTS famila_remote_device_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id TEXT NOT NULL,
            device_name TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL,
            active_app TEXT NOT NULL DEFAULT '',
            message TEXT NOT NULL DEFAULT '',
            created_at DOUBLE PRECISION NOT NULL
          )`
    )
    const now = Date.now()
    const [existing] = await this.db.all('SELECT id FROM famila_remote_device_settings WHERE id=1')
    if (!existing) {
      await this.db.run(
        'INSERT INTO famila_remote_device_settings (id, blacklist_enabled, apps_json, keywords_json, updated_at) VALUES (1, 1, ?, ?, ?)',
        JSON.stringify([...DEFAULT_PRIVACY_APPS]),
        JSON.stringify([...DEFAULT_PRIVACY_TITLE_KEYWORDS]),
        now
      )
    }
  }

  close() {
    this.closed = true
    for (const waiter of this.pollWaiters.values()) {
      clearTimeout(waiter.timer)
      waiter.wake(null)
    }
    this.pollWaiters.clear()
    this.activePollIds.clear()
    for (const pending of this.pendingByRequest.values()) {
      clearTimeout(pending.timer)
      pending.resolve({
        ok: false,
        status: 'offline',
        deviceId: pending.deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        message: '服务正在关闭，已取消远端看屏请求。'
      })
    }
    this.pendingByRequest.clear()
    this.pendingByDevice.clear()
  }

  private isOnline(row: { id: string; last_seen_at: number }, now = Date.now()): boolean {
    if (this.activePollIds.has(row.id)) return true
    const last = Number(row.last_seen_at ?? 0)
    return Number.isFinite(last) && last > 0 && now - last <= ONLINE_WINDOW_MS
  }

  private toRecord(row: any, privacy: PrivacyBlacklistConfig, now = Date.now()): RemoteDeviceRecord {
    const online = this.isOnline(row, now)
    const allowRemoteView = Number(row.allow_remote_view ?? 1) !== 0
    const localViewEnabled = Number(row.local_view_enabled ?? 1) !== 0
    const rawApp = clip(row.active_app, 80)
    const rawTitle = clip(row.active_window_title, 120)
    const blocked = matchesBlacklist(rawApp, rawTitle, privacy)
    return {
      id: String(row.id),
      deviceKey: String(row.device_key),
      name: String(row.name),
      platform: normalizePlatform(row.platform),
      appVersion: String(row.app_version ?? ''),
      allowRemoteView,
      localViewEnabled,
      activeApp: blocked ? '隐私保护中' : rawApp,
      activeWindowTitle: blocked ? '' : rawTitle,
      lastSeenAt: Number(row.last_seen_at ?? 0),
      createdAt: Number(row.created_at ?? 0),
      updatedAt: Number(row.updated_at ?? 0),
      online,
      effectiveViewEnabled: allowRemoteView && localViewEnabled
    }
  }

  async getPrivacyConfig(): Promise<PrivacyBlacklistConfig> {
    const [row] = await this.db.all('SELECT * FROM famila_remote_device_settings WHERE id=1')
    if (!row) {
      return {
        enabled: true,
        apps: [...DEFAULT_PRIVACY_APPS],
        titleKeywords: [...DEFAULT_PRIVACY_TITLE_KEYWORDS],
        updatedAt: 0
      }
    }
    let apps: string[] = [...DEFAULT_PRIVACY_APPS]
    let titleKeywords: string[] = [...DEFAULT_PRIVACY_TITLE_KEYWORDS]
    try {
      const parsed = JSON.parse(String(row.apps_json || '[]'))
      if (Array.isArray(parsed)) apps = normalizeStringList(parsed)
    } catch {}
    try {
      const parsed = JSON.parse(String(row.keywords_json || '[]'))
      if (Array.isArray(parsed)) titleKeywords = normalizeStringList(parsed)
    } catch {}
    return {
      enabled: Number(row.blacklist_enabled ?? 1) !== 0,
      apps,
      titleKeywords,
      updatedAt: Number(row.updated_at ?? 0)
    }
  }

  async updatePrivacyConfig(input: {
    enabled?: boolean
    apps?: string[]
    titleKeywords?: string[]
    resetDefaults?: boolean
  }): Promise<PrivacyBlacklistConfig> {
    const cur = await this.getPrivacyConfig()
    const nextEnabled = typeof input.enabled === 'boolean' ? input.enabled : cur.enabled
    const nextApps = input.resetDefaults
      ? [...DEFAULT_PRIVACY_APPS]
      : Array.isArray(input.apps)
        ? normalizeStringList(input.apps)
        : cur.apps
    const nextKeywords = input.resetDefaults
      ? [...DEFAULT_PRIVACY_TITLE_KEYWORDS]
      : Array.isArray(input.titleKeywords)
        ? normalizeStringList(input.titleKeywords)
        : cur.titleKeywords
    const now = Date.now()
    await this.db.run(
      'UPDATE famila_remote_device_settings SET blacklist_enabled=?, apps_json=?, keywords_json=?, updated_at=? WHERE id=1',
      nextEnabled ? 1 : 0,
      JSON.stringify(nextApps),
      JSON.stringify(nextKeywords),
      now
    )
    // Wake waiting polls so devices immediately pick up updated blacklist rules.
    for (const [id, waiter] of [...this.pollWaiters.entries()]) {
      clearTimeout(waiter.timer)
      this.pollWaiters.delete(id)
      waiter.wake(null)
    }
    return {
      enabled: nextEnabled,
      apps: nextApps,
      titleKeywords: nextKeywords,
      updatedAt: now
    }
  }

  async registerOrUpdate(input: DeviceRegisterInput): Promise<{ device: RemoteDeviceRecord; deviceToken: string }> {
    const deviceKey = clip(input.deviceKey, 96)
    if (!DEVICE_KEY_RE.test(deviceKey)) {
      throw Object.assign(new Error('设备标识格式无效'), { statusCode: 400 })
    }
    const platform = normalizePlatform(input.platform)
    const defaultName =
      platform === 'macos' ? '我的 Mac' : platform === 'windows' ? '我的 Windows' : '我的设备'
    const name = clip(input.name, 40) || defaultName
    const appVersion = clip(input.appVersion, 24)
    const localViewEnabled = input.localViewEnabled !== false
    const now = Date.now()
    const rawToken = `famdev_${randomBytes(24).toString('hex')}`
    const tokenHash = hashToken(rawToken)

    const [existing] = await this.db.all('SELECT * FROM famila_remote_devices WHERE device_key=?', deviceKey)
    let id: string
    if (existing) {
      id = String(existing.id)
      await this.db.run(
        'UPDATE famila_remote_devices SET platform=?, app_version=?, token_hash=?, local_view_enabled=?, last_seen_at=?, updated_at=? WHERE id=?',
        platform,
        appVersion,
        tokenHash,
        localViewEnabled ? 1 : 0,
        now,
        now,
        id
      )
    } else {
      const countRows = await this.db.all('SELECT COUNT(*) AS n FROM famila_remote_devices')
      if (Number(countRows[0]?.n ?? 0) >= MAX_DEVICES) {
        throw Object.assign(new Error(`最多绑定 ${MAX_DEVICES} 台设备，请先移除闲置设备`), { statusCode: 400 })
      }
      id = `dev_${randomBytes(8).toString('hex')}`
      await this.db.run(
        `INSERT INTO famila_remote_devices
          (id, device_key, name, platform, app_version, token_hash, allow_remote_view, local_view_enabled, active_app, active_window_title, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, '', '', ?, ?, ?)`,
        id,
        deviceKey,
        name,
        platform,
        appVersion,
        tokenHash,
        localViewEnabled ? 1 : 0,
        now,
        now,
        now
      )
    }
    const privacy = await this.getPrivacyConfig()
    const [row] = await this.db.all('SELECT * FROM famila_remote_devices WHERE id=?', id)
    return { device: this.toRecord(row, privacy, now), deviceToken: rawToken }
  }

  async listDevices(): Promise<RemoteDeviceRecord[]> {
    const privacy = await this.getPrivacyConfig()
    const rows = await this.db.all('SELECT * FROM famila_remote_devices ORDER BY last_seen_at DESC, created_at DESC')
    const now = Date.now()
    return rows.map((r: any) => this.toRecord(r, privacy, now))
  }

  async hasRegisteredDevices(): Promise<boolean> {
    const rows = await this.db.all('SELECT 1 FROM famila_remote_devices LIMIT 1')
    return rows.length > 0
  }

  async updateDevice(
    deviceId: string,
    patch: { name?: string; allowRemoteView?: boolean }
  ): Promise<RemoteDeviceRecord> {
    if (!DEVICE_ID_RE.test(deviceId)) throw Object.assign(new Error('设备编号无效'), { statusCode: 400 })
    const [row] = await this.db.all('SELECT * FROM famila_remote_devices WHERE id=?', deviceId)
    if (!row) throw Object.assign(new Error('设备不存在'), { statusCode: 404 })
    const nextName = patch.name !== undefined ? clip(patch.name, 40) : String(row.name)
    if (!nextName) throw Object.assign(new Error('设备名称不能为空'), { statusCode: 400 })
    const nextAllow =
      typeof patch.allowRemoteView === 'boolean' ? (patch.allowRemoteView ? 1 : 0) : Number(row.allow_remote_view ?? 1)
    const now = Date.now()
    await this.db.run(
      'UPDATE famila_remote_devices SET name=?, allow_remote_view=?, updated_at=? WHERE id=?',
      nextName,
      nextAllow,
      now,
      deviceId
    )
    const waiter = this.pollWaiters.get(deviceId)
    if (waiter) {
      clearTimeout(waiter.timer)
      this.pollWaiters.delete(deviceId)
      waiter.wake(null)
    }
    const privacy = await this.getPrivacyConfig()
    const [updated] = await this.db.all('SELECT * FROM famila_remote_devices WHERE id=?', deviceId)
    return this.toRecord(updated, privacy, now)
  }

  async revokeDevice(deviceId: string): Promise<{ ok: true; deleted: boolean }> {
    if (!DEVICE_ID_RE.test(deviceId)) throw Object.assign(new Error('设备编号无效'), { statusCode: 400 })
    const [row] = await this.db.all('SELECT id FROM famila_remote_devices WHERE id=?', deviceId)
    if (!row) return { ok: true, deleted: false }
    await this.db.run('DELETE FROM famila_remote_devices WHERE id=?', deviceId)
    const waiter = this.pollWaiters.get(deviceId)
    if (waiter) {
      clearTimeout(waiter.timer)
      this.pollWaiters.delete(deviceId)
      waiter.wake(null)
    }
    const pending = this.pendingByDevice.get(deviceId)
    if (pending) {
      clearTimeout(pending.timer)
      this.pendingByDevice.delete(deviceId)
      this.pendingByRequest.delete(pending.requestId)
      pending.resolve({
        ok: false,
        status: 'disabled',
        deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        message: '该设备已被移除授权。'
      })
    }
    this.activePollIds.delete(deviceId)
    return { ok: true, deleted: true }
  }

  async listViewLogs(limit = 25): Promise<DeviceViewLogEntry[]> {
    const n = Math.max(1, Math.min(100, Math.floor(limit)))
    const rows = await this.db.all('SELECT * FROM famila_remote_device_logs ORDER BY id DESC LIMIT ?', n)
    return rows.map((r: any) => ({
      id: Number(r.id),
      deviceId: String(r.device_id ?? ''),
      deviceName: String(r.device_name ?? ''),
      reason: String(r.reason ?? ''),
      status: String(r.status ?? ''),
      activeApp: String(r.active_app ?? ''),
      message: String(r.message ?? ''),
      createdAt: Number(r.created_at ?? 0)
    }))
  }

  async overview() {
    const [devices, privacy, logs] = await Promise.all([
      this.listDevices(),
      this.getPrivacyConfig(),
      this.listViewLogs(20)
    ])
    return { devices, privacy, logs }
  }

  private async logView(entry: Omit<DeviceViewLogEntry, 'id' | 'createdAt'>) {
    try {
      await this.db.run(
        'INSERT INTO famila_remote_device_logs (device_id, device_name, reason, status, active_app, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        entry.deviceId,
        entry.deviceName,
        clip(entry.reason, 120),
        entry.status,
        clip(entry.activeApp, 80),
        clip(entry.message, 200),
        Date.now()
      )
    } catch {}
  }

  async authenticateDeviceToken(rawAuthHeader: unknown): Promise<any> {
    const header = typeof rawAuthHeader === 'string' ? rawAuthHeader.trim() : ''
    const m = /^Bearer\s+(famdev_[a-f0-9]{48})$/i.exec(header)
    if (!m || !DEVICE_TOKEN_RE.test(m[1])) {
      throw Object.assign(new Error('Invalid device token'), { statusCode: 401 })
    }
    const candidateHash = Buffer.from(hashToken(m[1]), 'hex')
    const rows = await this.db.all('SELECT * FROM famila_remote_devices')
    for (const row of rows) {
      const storedHex = String(row.token_hash ?? '')
      if (!/^[a-f0-9]{64}$/i.test(storedHex)) continue
      const storedBuf = Buffer.from(storedHex, 'hex')
      if (storedBuf.length === candidateHash.length && timingSafeEqual(storedBuf, candidateHash)) {
        return row
      }
    }
    throw Object.assign(new Error('Device token revoked or unknown'), { statusCode: 401 })
  }

  async pollNextCommand(
    authHeader: unknown,
    meta: {
      localViewEnabled?: boolean
      activeApp?: string
      activeWindowTitle?: string
      appVersion?: string
      waitMs?: number
    },
    signal?: AbortSignal
  ): Promise<DevicePollResponse> {
    const row = await this.authenticateDeviceToken(authHeader)
    const deviceId = String(row.id)
    const now = Date.now()
    const localView = meta.localViewEnabled !== undefined ? (meta.localViewEnabled ? 1 : 0) : Number(row.local_view_enabled ?? 1)
    const activeApp = meta.activeApp !== undefined ? clip(meta.activeApp, 80) : String(row.active_app ?? '')
    const activeTitle = meta.activeWindowTitle !== undefined ? clip(meta.activeWindowTitle, 120) : String(row.active_window_title ?? '')
    const appVer = meta.appVersion !== undefined ? clip(meta.appVersion, 24) : String(row.app_version ?? '')

    await this.db.run(
      'UPDATE famila_remote_devices SET local_view_enabled=?, active_app=?, active_window_title=?, app_version=?, last_seen_at=? WHERE id=?',
      localView,
      activeApp,
      activeTitle,
      appVer,
      now,
      deviceId
    )

    const privacy = await this.getPrivacyConfig()
    const allowRemoteView = Number(row.allow_remote_view ?? 1) !== 0

    // Immediately deliver any queued pending command for this device.
    const existingPending = this.pendingByDevice.get(deviceId)
    if (existingPending && !existingPending.dispatched) {
      existingPending.dispatched = true
      return {
        ok: true,
        deviceId,
        deviceName: String(row.name),
        allowRemoteView,
        privacy,
        command: {
          command: 'capture_screen',
          requestId: existingPending.requestId,
          reason: existingPending.reason,
          createdAt: existingPending.createdAt
        }
      }
    }

    const holdMs = Math.max(0, Math.min(POLL_HOLD_MAX_MS, Number(meta.waitMs ?? POLL_HOLD_MAX_MS)))
    if (holdMs <= 0 || this.closed || signal?.aborted) {
      return { ok: true, deviceId, deviceName: String(row.name), allowRemoteView, privacy, command: null }
    }

    // Replace any stale waiter for the same device.
    const prevWaiter = this.pollWaiters.get(deviceId)
    if (prevWaiter) {
      clearTimeout(prevWaiter.timer)
      this.pollWaiters.delete(deviceId)
      prevWaiter.wake(null)
    }

    this.activePollIds.add(deviceId)
    const cmd = await new Promise<DevicePollCommand | null>((resolve) => {
      let settled = false
      const finish = (value: DevicePollCommand | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (this.pollWaiters.get(deviceId)?.wake === finish) this.pollWaiters.delete(deviceId)
        signal?.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const onAbort = () => finish(null)
      const timer = setTimeout(() => finish(null), holdMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pollWaiters.set(deviceId, { wake: finish, timer })
    })

    if (!this.pollWaiters.has(deviceId)) {
      this.activePollIds.delete(deviceId)
    }
    await this.db.run('UPDATE famila_remote_devices SET last_seen_at=? WHERE id=?', Date.now(), deviceId).catch(() => {})
    const latestPrivacy = await this.getPrivacyConfig()
    const [latestRow] = await this.db.all('SELECT name, allow_remote_view FROM famila_remote_devices WHERE id=?', deviceId)
    return {
      ok: true,
      deviceId,
      deviceName: String(latestRow?.name ?? row.name),
      allowRemoteView: latestRow ? Number(latestRow.allow_remote_view ?? 1) !== 0 : allowRemoteView,
      privacy: latestPrivacy,
      command: cmd
    }
  }

  async submitCaptureResult(authHeader: unknown, submission: DeviceCaptureSubmission): Promise<{ ok: true; accepted: boolean }> {
    const row = await this.authenticateDeviceToken(authHeader)
    const deviceId = String(row.id)
    const requestId = clip(submission?.requestId, 64)
    const pending = this.pendingByRequest.get(requestId)
    if (!pending || pending.deviceId !== deviceId) {
      return { ok: true, accepted: false }
    }

    clearTimeout(pending.timer)
    this.pendingByRequest.delete(requestId)
    if (this.pendingByDevice.get(deviceId)?.requestId === requestId) {
      this.pendingByDevice.delete(deviceId)
    }

    const privacy = await this.getPrivacyConfig()
    const rawApp = clip(submission.activeApp, 80)
    const rawTitle = clip(submission.activeWindowTitle, 120)
    await this.db
      .run(
        'UPDATE famila_remote_devices SET active_app=?, active_window_title=?, last_seen_at=? WHERE id=?',
        rawApp,
        rawTitle,
        Date.now(),
        deviceId
      )
      .catch(() => {})

    if (!submission.ok) {
      const st = submission.status
      const mappedStatus: RemoteScreenCaptureResult['status'] =
        st === 'blocked_blacklist'
          ? 'blocked_blacklist'
          : st === 'disabled_by_user' || st === 'disabled'
            ? 'disabled'
            : st === 'permission_denied'
              ? 'permission_denied'
              : st === 'screen_locked'
                ? 'screen_locked'
                : 'error'
      const msg = clip(submission.message, 180) || '设备未返回屏幕画面。'
      await this.logView({
        deviceId,
        deviceName: pending.deviceName,
        reason: pending.reason,
        status: mappedStatus,
        activeApp: mappedStatus === 'blocked_blacklist' ? '隐私保护中' : rawApp,
        message: msg
      })
      pending.resolve({
        ok: false,
        status: mappedStatus,
        deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        activeApp: mappedStatus === 'blocked_blacklist' ? '隐私保护中' : rawApp,
        message: msg
      })
      return { ok: true, accepted: true }
    }

    // Defense-in-depth server-side blacklist verification even after local device check.
    const serverBlock = matchesBlacklist(rawApp, rawTitle, privacy)
    if (serverBlock) {
      const msg = `已触发隐私保护拦截（${serverBlock}），未读取屏幕画面。`
      await this.logView({
        deviceId,
        deviceName: pending.deviceName,
        reason: pending.reason,
        status: 'blocked_blacklist',
        activeApp: '隐私保护中',
        message: msg
      })
      pending.resolve({
        ok: false,
        status: 'blocked_blacklist',
        deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        activeApp: '隐私保护中',
        message: msg
      })
      return { ok: true, accepted: true }
    }

    const b64 = typeof submission.base64 === 'string' ? submission.base64.trim() : ''
    if (!b64 || b64.length > Math.ceil((MAX_SCREENSHOT_BYTES * 4) / 3) + 64) {
      const msg = '设备返回的截图数据无效或超过大小限制。'
      await this.logView({
        deviceId,
        deviceName: pending.deviceName,
        reason: pending.reason,
        status: 'error',
        activeApp: rawApp,
        message: msg
      })
      pending.resolve({
        ok: false,
        status: 'error',
        deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        message: msg
      })
      return { ok: true, accepted: true }
    }

    const buffer = Buffer.from(b64, 'base64')
    const detectedMime = detectImageMime(buffer)
    if (!detectedMime || buffer.length > MAX_SCREENSHOT_BYTES) {
      const msg = '设备返回的截图格式不受支持或体积超限。'
      await this.logView({
        deviceId,
        deviceName: pending.deviceName,
        reason: pending.reason,
        status: 'error',
        activeApp: rawApp,
        message: msg
      })
      pending.resolve({
        ok: false,
        status: 'error',
        deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        message: msg
      })
      return { ok: true, accepted: true }
    }

    await this.logView({
      deviceId,
      deviceName: pending.deviceName,
      reason: pending.reason,
      status: 'ok',
      activeApp: rawApp,
      message: `已只读查看（${Math.round(buffer.length / 1024)}KB，阅后即焚）`
    })
    pending.resolve({
      ok: true,
      status: 'ok',
      deviceId,
      deviceName: pending.deviceName,
      platform: pending.platform,
      activeApp: rawApp,
      activeWindowTitle: rawTitle,
      mime: detectedMime,
      buffer,
      message: '已取得当前屏幕画面（仅本轮临时查看，未落盘）。'
    })
    return { ok: true, accepted: true }
  }

  private resolveTargetDevice(devices: RemoteDeviceRecord[], query?: string): RemoteDeviceRecord | { error: string } {
    if (!devices.length) {
      return { error: '目前还没有已绑定的桌面设备。请先在 Mac 或 Windows 上打开 Famila 桌面端并登录主人账号。' }
    }
    const q = clip(query, 64).toLowerCase()
    if (!q) {
      const onlineReady = devices.filter((d) => d.online && d.effectiveViewEnabled)
      if (onlineReady.length === 1) return onlineReady[0]
      const onlineAny = devices.filter((d) => d.online)
      if (onlineAny.length === 1) return onlineAny[0]
      if (devices.length === 1) return devices[0]
      const names = devices.map((d) => `${d.name}（${d.online ? '在线' : '离线'}）`).join('、')
      return { error: `你有多台设备（${names}），请指明要查看哪一台设备的屏幕。` }
    }
    const exact = devices.find((d) => d.id.toLowerCase() === q || d.name.toLowerCase() === q)
    if (exact) return exact
    const matched = devices.filter((d) => {
      if (d.name.toLowerCase().includes(q)) return true
      if ((q.includes('mac') || q.includes('苹果')) && d.platform === 'macos') return true
      if ((q.includes('win') || q.includes('台式') || q.includes('家用')) && d.platform === 'windows') return true
      return false
    })
    if (matched.length === 1) return matched[0]
    if (matched.length > 1) {
      const onlineMatched = matched.filter((d) => d.online)
      if (onlineMatched.length === 1) return onlineMatched[0]
      return { error: `匹配到多台设备（${matched.map((d) => d.name).join('、')}），请说清具体设备名称。` }
    }
    return { error: `未找到名为“${query}”的设备。当前已绑定设备：${devices.map((d) => d.name).join('、')}。` }
  }

  async requestScreenCapture(
    deviceQuery?: string,
    reason = '主人请求查看当前屏幕',
    signal?: AbortSignal
  ): Promise<RemoteScreenCaptureResult> {
    if (!this.owner) {
      return { ok: false, status: 'disabled', message: '远端屏幕感知仅对主人开放。' }
    }
    const devices = await this.listDevices()
    const resolved = this.resolveTargetDevice(devices, deviceQuery)
    if ('error' in resolved) {
      return { ok: false, status: 'offline', message: resolved.error }
    }
    const dev = resolved
    const cleanReason = clip(reason, 120) || '主人请求查看当前屏幕'
    if (!dev.allowRemoteView) {
      const msg = `设备「${dev.name}」已在仪表盘中暂停远端看屏，如需查看请先在「远端设备」里重新开启。`
      await this.logView({ deviceId: dev.id, deviceName: dev.name, reason: cleanReason, status: 'disabled', activeApp: dev.activeApp, message: msg })
      return { ok: false, status: 'disabled', deviceId: dev.id, deviceName: dev.name, platform: dev.platform, message: msg }
    }
    if (!dev.localViewEnabled) {
      const msg = `设备「${dev.name}」本机托盘已暂停远端看屏，未执行截屏。`
      await this.logView({ deviceId: dev.id, deviceName: dev.name, reason: cleanReason, status: 'disabled', activeApp: dev.activeApp, message: msg })
      return { ok: false, status: 'disabled', deviceId: dev.id, deviceName: dev.name, platform: dev.platform, message: msg }
    }
    if (!dev.online) {
      const msg = `设备「${dev.name}」当前离线（可能已休眠、锁屏或未运行 Famila 桌面端），无法查看屏幕。`
      await this.logView({ deviceId: dev.id, deviceName: dev.name, reason: cleanReason, status: 'offline', activeApp: '', message: msg })
      return { ok: false, status: 'offline', deviceId: dev.id, deviceName: dev.name, platform: dev.platform, message: msg }
    }
    if (this.pendingByDevice.has(dev.id)) {
      return { ok: false, status: 'error', deviceId: dev.id, deviceName: dev.name, platform: dev.platform, message: `设备「${dev.name}」上一笔看屏请求尚未完成，请稍后再试。` }
    }

    const requestId = `scr_${randomBytes(10).toString('hex')}`
    const createdAt = Date.now()

    return await new Promise<RemoteScreenCaptureResult>((resolve) => {
      let settled = false
      const finish = (result: RemoteScreenCaptureResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.pendingByRequest.delete(requestId)
        if (this.pendingByDevice.get(dev.id)?.requestId === requestId) {
          this.pendingByDevice.delete(dev.id)
        }
        resolve(result)
      }
      const onAbort = () =>
        finish({
          ok: false,
          status: 'timeout',
          deviceId: dev.id,
          deviceName: dev.name,
          platform: dev.platform,
          message: '本次看屏请求已取消。'
        })
      const timer = setTimeout(() => {
        const msg = `等待设备「${dev.name}」回传屏幕超时（可能刚锁屏、休眠或网络中断）。`
        void this.logView({ deviceId: dev.id, deviceName: dev.name, reason: cleanReason, status: 'timeout', activeApp: dev.activeApp, message: msg })
        finish({
          ok: false,
          status: 'timeout',
          deviceId: dev.id,
          deviceName: dev.name,
          platform: dev.platform,
          message: msg
        })
      }, CAPTURE_WAIT_TIMEOUT_MS)

      const pending: PendingCapture = {
        requestId,
        deviceId: dev.id,
        deviceName: dev.name,
        platform: dev.platform,
        reason: cleanReason,
        createdAt,
        dispatched: false,
        resolve: finish,
        timer
      }
      this.pendingByDevice.set(dev.id, pending)
      this.pendingByRequest.set(requestId, pending)
      signal?.addEventListener('abort', onAbort, { once: true })

      const waiter = this.pollWaiters.get(dev.id)
      if (waiter) {
        pending.dispatched = true
        clearTimeout(waiter.timer)
        this.pollWaiters.delete(dev.id)
        waiter.wake({
          command: 'capture_screen',
          requestId,
          reason: cleanReason,
          createdAt
        })
      }
    })
  }
}
