import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { HdsiDatabase } from './hdsiDatabase'
import type { TaskCoordinator } from '../tasks/taskCoordinator'
import { redactText, type ActivityLog } from './activityLog'

export type DevicePlatform = 'macos' | 'windows' | 'linux' | 'android' | 'unknown'
export type LocalCodexMode = 'read-only' | 'workspace-write'
export type LocalCodexJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface LocalCodexWorkspaceInfo {
  alias: string
  name: string
}

export interface LocalCodexSessionInfo {
  id: string
  title: string
  updatedAt: string
}

export interface LocalCodexJobRecord {
  id: string
  deviceId: string
  deviceName: string
  workspaceAlias: string
  sessionId: string
  mode: LocalCodexMode
  prompt: string
  status: LocalCodexJobStatus
  progress: string
  resultSummary: string
  codexSessionId: string
  requestId: string
  taskId: string
  createdAt: number
  updatedAt: number
}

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
  allowRemoteControl: boolean
  localControlEnabled: boolean
  allowLocalCodex: boolean
  localCodexEnabled: boolean
  localCodexMode: LocalCodexMode
  codexAvailable: boolean
  codexWorkspaces: LocalCodexWorkspaceInfo[]
  codexSessions: LocalCodexSessionInfo[]
  codexRunningJobId: string
  activeApp: string
  activeWindowTitle: string
  lastSeenAt: number
  createdAt: number
  updatedAt: number
  online: boolean
  effectiveViewEnabled: boolean
  effectiveControlEnabled: boolean
  effectiveCodexEnabled: boolean
}

export interface DesktopMonitorInfo {
  index: number
  name: string
  left: number
  top: number
  width: number
  height: number
  primary: boolean
}

export interface DesktopWindowEntry {
  hwnd: number
  title: string
  app: string
  minimized: boolean
  active: boolean
  monitorIndex: number
}

export interface DesktopUiElementInfo {
  ref: number
  role: string
  name: string
  value?: string
  x: number
  y: number
  w: number
  h: number
  px?: number
  py?: number
  monitorIndex: number
}

export interface DesktopControlAction {
  type:
    | 'move'
    | 'click'
    | 'double_click'
    | 'triple_click'
    | 'right_click'
    | 'mouse_down'
    | 'mouse_up'
    | 'drag'
    | 'scroll'
    | 'click_ref'
    | 'double_click_ref'
    | 'right_click_ref'
    | 'hover_ref'
    | 'type_text'
    | 'paste_text'
    | 'hotkey'
    | 'key'
    | 'key_down'
    | 'key_up'
    | 'focus_window'
    | 'open_app'
    | 'open_url'
    | 'read_clipboard'
    | 'set_clipboard'
    | 'wait'
  x?: number
  y?: number
  toX?: number
  toY?: number
  button?: 'left' | 'right' | 'middle'
  double?: boolean
  count?: number
  intervalMs?: number
  ref?: number
  refId?: number
  deltaX?: number
  deltaY?: number
  text?: string
  keys?: string[]
  ms?: number
  windowTitle?: string
  appName?: string
  hwnd?: number
  target?: string
  restoreClipboard?: boolean
}

export interface DeviceControlSubmission {
  requestId: string
  ok: boolean
  status: string
  executed?: number
  mime?: string
  base64?: string
  monitors?: DesktopMonitorInfo[]
  openWindows?: DesktopWindowEntry[]
  uiElements?: DesktopUiElementInfo[]
  clipboardText?: string
  activeApp?: string
  activeWindowTitle?: string
  message?: string
}

export interface RemoteDesktopControlResult {
  ok: boolean
  status: string
  executed?: number
  deviceId?: string
  deviceName?: string
  platform?: DevicePlatform
  activeApp?: string
  activeWindowTitle?: string
  mime?: string
  buffer?: Buffer
  monitors?: DesktopMonitorInfo[]
  openWindows?: DesktopWindowEntry[]
  uiElements?: DesktopUiElementInfo[]
  clipboardText?: string
  message: string
}

export interface LiveSessionInfo {
  sessionId: string
  deviceId: string
  deviceName: string
  platform: DevicePlatform
  allowRemoteControl: boolean
  effectiveControlEnabled: boolean
  fps: number
  maxDim: number
  codec: 'h264' | 'mjpeg'
  bitrateKbps: number
}

export interface LiveFrameEvent {
  seq: number
  blocked: boolean
  buffer: Buffer | null
  width: number
  height: number
  activeApp: string
  activeWindowTitle: string
  updatedAt: number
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

export type DevicePollCommand =
  | {
      command: 'capture_screen'
      requestId: string
      reason: string
      monitorIndex?: number
      includeUiTree?: boolean
      inspectOnly?: boolean
      createdAt: number
    }
  | {
      command: 'codex_run'
      requestId: string
      jobId: string
      workspaceAlias: string
      sessionId: string
      mode: LocalCodexMode
      prompt: string
      createdAt: number
    }
  | {
      command: 'codex_cancel'
      requestId: string
      jobId: string
      createdAt: number
    }
  | {
      command: 'codex_read_session'
      requestId: string
      sessionId: string
      maxMessages: number
      createdAt: number
    }
  | {
      command: 'desktop_control'
      requestId: string
      reason: string
      actions: DesktopControlAction[]
      captureAfter: boolean
      includeUiTree?: boolean
      monitorIndex?: number
      createdAt: number
    }
  | {
      command: 'live_start'
      requestId: string
      sessionId: string
      fps: number
      maxDim: number
      quality: number
      codec?: 'h264' | 'mjpeg'
      bitrateKbps?: number
      monitorIndex?: number
      createdAt: number
    }
  | {
      command: 'live_stop'
      requestId: string
      sessionId: string
      createdAt: number
    }
  | {
      command: 'check_update'
      requestId: string
      version?: string
      notes?: string
      createdAt: number
    }

export interface DevicePollResponse {
  ok: true
  deviceId: string
  deviceName: string
  allowRemoteView: boolean
  allowRemoteControl: boolean
  allowLocalCodex: boolean
  privacy: PrivacyBlacklistConfig
  command: DevicePollCommand | null
}

export interface DeviceCodexSyncInput {
  codexAvailable?: boolean
  localCodexEnabled?: boolean
  localCodexMode?: string
  workspaces?: Array<{ alias?: string; name?: string }>
  sessions?: Array<{ id?: string; title?: string; updatedAt?: string }>
  runningJobId?: string
}

export interface DeviceCodexEventSubmission {
  jobId: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  progress?: string
  resultSummary?: string
  codexSessionId?: string
}

export interface DeviceCodexSessionSubmission {
  requestId: string
  ok: boolean
  sessionId?: string
  title?: string
  transcript?: string
  message?: string
}

export interface LocalCodexSessionReadResult {
  ok: boolean
  deviceId?: string
  deviceName?: string
  sessionId?: string
  title?: string
  transcript?: string
  message: string
}

export interface DeviceCaptureSubmission {
  requestId: string
  ok: boolean
  status?: string
  mime?: string
  base64?: string
  monitors?: DesktopMonitorInfo[]
  openWindows?: DesktopWindowEntry[]
  uiElements?: DesktopUiElementInfo[]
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
  monitors?: DesktopMonitorInfo[]
  openWindows?: DesktopWindowEntry[]
  uiElements?: DesktopUiElementInfo[]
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
const CODEX_JOB_ID_RE = /^lcodex_[a-f0-9]{16}$/
const CODEX_SESSION_ID_RE = /^[a-zA-Z0-9_-]{6,80}$/
const CODEX_ALIAS_RE = /^[a-zA-Z0-9._\u4e00-\u9fa5-]{1,40}$/
const ONLINE_WINDOW_MS = 45_000
const MAX_DEVICES = 12
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024
const CAPTURE_WAIT_TIMEOUT_MS = 18_000
const SESSION_READ_TIMEOUT_MS = 15_000
const POLL_HOLD_MAX_MS = 25_000

const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')
const clip = (s: unknown, max: number) => (typeof s === 'string' ? s.trim().slice(0, max) : '')

function normalizeCodexMode(raw: unknown): LocalCodexMode {
  const s = String(raw ?? '').trim().toLowerCase()
  return s === 'workspace-write' || s === 'write' ? 'workspace-write' : 'read-only'
}

function normalizeWorkspaces(raw: unknown): LocalCodexWorkspaceInfo[] {
  if (!Array.isArray(raw)) return []
  const out: LocalCodexWorkspaceInfo[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const alias = clip((item as any).alias, 40)
    const name = clip((item as any).name, 80) || alias
    if (!alias || !CODEX_ALIAS_RE.test(alias)) continue
    const k = alias.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ alias, name })
    if (out.length >= 24) break
  }
  return out
}

function normalizeSessions(raw: unknown): LocalCodexSessionInfo[] {
  if (!Array.isArray(raw)) return []
  const out: LocalCodexSessionInfo[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = clip((item as any).id, 80)
    const title = clip(redactText(String((item as any).title ?? '')), 120)
    const updatedAt = clip((item as any).updatedAt, 40)
    if (!id || !CODEX_SESSION_ID_RE.test(id) || seen.has(id)) continue
    seen.add(id)
    out.push({ id, title: title || id, updatedAt })
    if (out.length >= 15) break
  }
  return out
}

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
  inspectOnly?: boolean
  createdAt: number
  dispatched: boolean
  resolve: (result: RemoteScreenCaptureResult) => void
  timer: ReturnType<typeof setTimeout>
}

interface PendingSessionRead {
  requestId: string
  deviceId: string
  deviceName: string
  sessionId: string
  resolve: (result: LocalCodexSessionReadResult) => void
  timer: ReturnType<typeof setTimeout>
}

interface PendingControl {
  requestId: string
  deviceId: string
  deviceName: string
  platform: DevicePlatform
  reason: string
  resolve: (result: RemoteDesktopControlResult) => void
  timer: ReturnType<typeof setTimeout>
}

export interface LiveWsEndpoint {
  sendBinary: (buf: Buffer) => void
  sendText: (text: string) => void
  close: () => void
}

interface ActiveLiveSession {
  sessionId: string
  deviceId: string
  deviceName: string
  platform: DevicePlatform
  codec: 'h264' | 'mjpeg'
  bitrateKbps: number
  createdAt: number
  lastViewerAt: number
  lastFrame: LiveFrameEvent | null
  lastKeyframePacket: Buffer | null
  lastMetaJson: string | null
  seq: number
  subscribers: Set<(frame: LiveFrameEvent | null) => void>
  wsViewers: Set<LiveWsEndpoint>
  wsProducer: LiveWsEndpoint | null
  idleTimer?: ReturnType<typeof setTimeout>
}

interface PollWaiter {
  wake: (cmd: DevicePollCommand | null) => void
  timer: ReturnType<typeof setTimeout>
}

const LIVE_SESSION_IDLE_MS = 45_000
const LIVE_SESSION_MAX_MS = 10 * 60_000
const CONTROL_WAIT_TIMEOUT_MS = 18_000

function sanitizeMonitors(raw: unknown): DesktopMonitorInfo[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const out: DesktopMonitorInfo[] = []
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue
    const m = item as Record<string, unknown>
    out.push({
      index: Math.max(0, Math.round(Number(m.index ?? out.length))),
      name: clip(m.name, 40) || `屏幕 ${out.length + 1}`,
      left: Math.round(Number(m.left ?? 0)),
      top: Math.round(Number(m.top ?? 0)),
      width: Math.max(1, Math.round(Number(m.width ?? 0))),
      height: Math.max(1, Math.round(Number(m.height ?? 0))),
      primary: Boolean(m.primary)
    })
  }
  return out.length ? out : undefined
}

function sanitizeWindows(raw: unknown): DesktopWindowEntry[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const out: DesktopWindowEntry[] = []
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue
    const w = item as Record<string, unknown>
    out.push({
      hwnd: Math.max(0, Math.round(Number(w.hwnd ?? 0))),
      title: clip(redactText(String(w.title ?? '')), 90),
      app: clip(w.app, 48),
      minimized: Boolean(w.minimized),
      active: Boolean(w.active),
      monitorIndex: Math.max(0, Math.min(7, Math.round(Number(w.monitorIndex ?? 0))))
    })
  }
  return out.length ? out : undefined
}

function sanitizeUiElements(raw: unknown): DesktopUiElementInfo[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const out: DesktopUiElementInfo[] = []
  for (const item of raw.slice(0, 90)) {
    if (!item || typeof item !== 'object') continue
    const e = item as Record<string, unknown>
    const ref = Math.round(Number(e.ref ?? 0))
    if (ref <= 0) continue
    out.push({
      ref,
      role: clip(e.role, 24) || 'Control',
      name: clip(redactText(String(e.name ?? '')), 64),
      ...(typeof e.value === 'string' && e.value ? { value: clip(redactText(e.value), 64) } : {}),
      x: Number(Math.max(0, Math.min(1, Number(e.x ?? 0))).toFixed(3)),
      y: Number(Math.max(0, Math.min(1, Number(e.y ?? 0))).toFixed(3)),
      w: Number(Math.max(0, Math.min(1, Number(e.w ?? 0))).toFixed(3)),
      h: Number(Math.max(0, Math.min(1, Number(e.h ?? 0))).toFixed(3)),
      monitorIndex: Math.max(0, Math.min(7, Math.round(Number(e.monitorIndex ?? 0))))
    })
  }
  return out.length ? out : undefined
}

function sanitizeControlActions(raw: unknown): DesktopControlAction[] {
  if (!Array.isArray(raw)) return []
  const allowed = new Set([
    'move',
    'click',
    'double_click',
    'triple_click',
    'right_click',
    'mouse_down',
    'mouse_up',
    'drag',
    'scroll',
    'click_ref',
    'double_click_ref',
    'right_click_ref',
    'hover_ref',
    'type_text',
    'paste_text',
    'hotkey',
    'key',
    'key_down',
    'key_up',
    'focus_window',
    'open_app',
    'open_url',
    'read_clipboard',
    'set_clipboard',
    'wait'
  ])
  const out: DesktopControlAction[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    const type = String(a.type ?? '').trim().toLowerCase()
    if (!allowed.has(type)) continue
    const clean: DesktopControlAction = { type: type as DesktopControlAction['type'] }
    if (typeof a.x === 'number' && Number.isFinite(a.x)) clean.x = Math.max(0, Math.min(1, a.x))
    if (typeof a.y === 'number' && Number.isFinite(a.y)) clean.y = Math.max(0, Math.min(1, a.y))
    if (typeof a.toX === 'number' && Number.isFinite(a.toX)) clean.toX = Math.max(0, Math.min(1, a.toX))
    if (typeof a.toY === 'number' && Number.isFinite(a.toY)) clean.toY = Math.max(0, Math.min(1, a.toY))
    if (a.button === 'left' || a.button === 'right' || a.button === 'middle') clean.button = a.button
    if (typeof a.double === 'boolean') clean.double = a.double
    if (typeof a.count === 'number' && Number.isFinite(a.count)) clean.count = Math.max(1, Math.min(20, Math.round(a.count)))
    if (typeof a.intervalMs === 'number' && Number.isFinite(a.intervalMs)) clean.intervalMs = Math.max(15, Math.min(500, Math.round(a.intervalMs)))
    const rawRef = typeof a.ref === 'number' ? a.ref : typeof a.refId === 'number' ? a.refId : undefined
    if (typeof rawRef === 'number' && Number.isFinite(rawRef) && rawRef > 0) clean.refId = Math.round(rawRef)
    if (typeof a.deltaX === 'number' && Number.isFinite(a.deltaX)) clean.deltaX = Math.max(-15, Math.min(15, Math.round(a.deltaX)))
    if (typeof a.deltaY === 'number' && Number.isFinite(a.deltaY)) clean.deltaY = Math.max(-15, Math.min(15, Math.round(a.deltaY)))
    if (typeof a.text === 'string' && a.text.length > 0) clean.text = a.text.slice(0, 8000)
    if (Array.isArray(a.keys)) {
      const ks = a.keys.map((k) => clip(k, 24)).filter(Boolean).slice(0, 6)
      if (ks.length) clean.keys = ks
    }
    if (typeof a.ms === 'number' && Number.isFinite(a.ms)) clean.ms = Math.max(30, Math.min(5000, Math.round(a.ms)))
    if (typeof a.windowTitle === 'string' && a.windowTitle.trim()) clean.windowTitle = clip(a.windowTitle, 100)
    if (typeof a.appName === 'string' && a.appName.trim()) clean.appName = clip(a.appName, 64)
    if (typeof a.hwnd === 'number' && Number.isFinite(a.hwnd) && a.hwnd > 0) clean.hwnd = Math.round(a.hwnd)
    if (typeof a.target === 'string' && a.target.trim()) clean.target = clip(a.target, 500)
    if (typeof a.restoreClipboard === 'boolean') clean.restoreClipboard = a.restoreClipboard
    out.push(clean)
    if (out.length >= 20) break
  }
  return out
}

export class RemoteDeviceHub {
  readonly owner: boolean
  private readonly postgres: boolean
  private readonly tasks?: TaskCoordinator
  private readonly activity?: ActivityLog
  private readonly pendingByDevice = new Map<string, PendingCapture>()
  private readonly pendingByRequest = new Map<string, PendingCapture>()
  private readonly pendingSessionReads = new Map<string, PendingSessionRead>()
  private readonly pendingControls = new Map<string, PendingControl>()
  private readonly liveSessions = new Map<string, ActiveLiveSession>()
  private readonly liveSessionByDevice = new Map<string, string>()
  private readonly queuedCommands = new Map<string, DevicePollCommand[]>()
  private readonly pollWaiters = new Map<string, PollWaiter>()
  private readonly activePollIds = new Set<string>()
  private closed = false

  constructor(
    private readonly db: HdsiDatabase,
    options?: { owner?: boolean; postgres?: boolean; tasks?: TaskCoordinator; activity?: ActivityLog }
  ) {
    this.owner = options?.owner !== false
    this.postgres = options?.postgres ?? Boolean(db.isPostgres)
    this.tasks = options?.tasks
    this.activity = options?.activity
  }

  private enqueueCommand(deviceId: string, cmd: DevicePollCommand): boolean {
    const waiter = this.pollWaiters.get(deviceId)
    if (waiter) {
      clearTimeout(waiter.timer)
      this.pollWaiters.delete(deviceId)
      waiter.wake(cmd)
      return true
    }
    const queue = this.queuedCommands.get(deviceId) ?? []
    if (queue.length >= 16) queue.shift()
    queue.push(cmd)
    this.queuedCommands.set(deviceId, queue)
    return false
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
      allow_local_codex INTEGER NOT NULL DEFAULT 1,
      local_codex_enabled INTEGER NOT NULL DEFAULT 0,
      local_codex_mode TEXT NOT NULL DEFAULT 'read-only',
      codex_available INTEGER NOT NULL DEFAULT 0,
      codex_workspaces_json TEXT NOT NULL DEFAULT '[]',
      codex_sessions_json TEXT NOT NULL DEFAULT '[]',
      codex_running_job_id TEXT NOT NULL DEFAULT '',
      active_app TEXT NOT NULL DEFAULT '',
      active_window_title TEXT NOT NULL DEFAULT '',
      last_seen_at DOUBLE PRECISION NOT NULL DEFAULT 0,
      created_at DOUBLE PRECISION NOT NULL,
      updated_at DOUBLE PRECISION NOT NULL
    )`)
    const cols = await this.db.all(
      this.postgres
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='famila_remote_devices'"
        : 'PRAGMA table_info(famila_remote_devices)'
    )
    const colNames = new Set(cols.map((c: any) => String(c.name)))
    for (const [col, def] of Object.entries({
      allow_remote_control: 'INTEGER NOT NULL DEFAULT 1',
      local_control_enabled: 'INTEGER NOT NULL DEFAULT 0',
      allow_local_codex: 'INTEGER NOT NULL DEFAULT 1',
      local_codex_enabled: 'INTEGER NOT NULL DEFAULT 0',
      local_codex_mode: "TEXT NOT NULL DEFAULT 'read-only'",
      codex_available: 'INTEGER NOT NULL DEFAULT 0',
      codex_workspaces_json: "TEXT NOT NULL DEFAULT '[]'",
      codex_sessions_json: "TEXT NOT NULL DEFAULT '[]'",
      codex_running_job_id: "TEXT NOT NULL DEFAULT ''"
    })) {
      if (!colNames.has(col)) {
        await this.db.run(`ALTER TABLE famila_remote_devices ADD COLUMN ${col} ${def}`)
      }
    }
    await this.db.run(`CREATE TABLE IF NOT EXISTS famila_remote_codex_jobs (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      device_name TEXT NOT NULL,
      workspace_alias TEXT NOT NULL DEFAULT '',
      session_id TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      progress TEXT NOT NULL DEFAULT '',
      result_summary TEXT NOT NULL DEFAULT '',
      codex_session_id TEXT NOT NULL DEFAULT '',
      request_id TEXT NOT NULL DEFAULT '',
      task_id TEXT NOT NULL DEFAULT '',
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
    for (const pending of this.pendingSessionReads.values()) {
      clearTimeout(pending.timer)
      pending.resolve({
        ok: false,
        deviceId: pending.deviceId,
        deviceName: pending.deviceName,
        sessionId: pending.sessionId,
        message: '服务正在关闭，已取消读取本地 Codex 会话。'
      })
    }
    this.pendingSessionReads.clear()
    for (const pending of this.pendingControls.values()) {
      clearTimeout(pending.timer)
      pending.resolve({
        ok: false,
        status: 'offline',
        deviceId: pending.deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        message: '服务正在关闭，已取消远端桌面操作。'
      })
    }
    this.pendingControls.clear()
    for (const sess of this.liveSessions.values()) {
      if (sess.idleTimer) clearTimeout(sess.idleTimer)
      for (const sub of sess.subscribers) sub(null)
      sess.subscribers.clear()
    }
    this.liveSessions.clear()
    this.liveSessionByDevice.clear()
    this.queuedCommands.clear()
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
    const allowRemoteControl = Number(row.allow_remote_control ?? 1) !== 0
    const localControlEnabled = Number(row.local_control_enabled ?? 0) !== 0
    const allowLocalCodex = Number(row.allow_local_codex ?? 1) !== 0
    const localCodexEnabled = Number(row.local_codex_enabled ?? 0) !== 0
    const localCodexMode = normalizeCodexMode(row.local_codex_mode)
    const codexAvailable = Number(row.codex_available ?? 0) !== 0
    let codexWorkspaces: LocalCodexWorkspaceInfo[] = []
    let codexSessions: LocalCodexSessionInfo[] = []
    try {
      codexWorkspaces = normalizeWorkspaces(JSON.parse(String(row.codex_workspaces_json ?? '[]')))
    } catch {}
    try {
      codexSessions = normalizeSessions(JSON.parse(String(row.codex_sessions_json ?? '[]')))
    } catch {}
    const codexRunningJobId = clip(row.codex_running_job_id, 64)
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
      allowRemoteControl,
      localControlEnabled,
      allowLocalCodex,
      localCodexEnabled,
      localCodexMode,
      codexAvailable,
      codexWorkspaces,
      codexSessions,
      codexRunningJobId,
      activeApp: blocked ? '隐私保护中' : rawApp,
      activeWindowTitle: blocked ? '' : rawTitle,
      lastSeenAt: Number(row.last_seen_at ?? 0),
      createdAt: Number(row.created_at ?? 0),
      updatedAt: Number(row.updated_at ?? 0),
      online,
      effectiveViewEnabled: allowRemoteView && localViewEnabled,
      effectiveControlEnabled: allowRemoteView && localViewEnabled && allowRemoteControl && localControlEnabled,
      effectiveCodexEnabled: allowLocalCodex && localCodexEnabled && codexAvailable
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
    patch: { name?: string; allowRemoteView?: boolean; allowRemoteControl?: boolean; allowLocalCodex?: boolean }
  ): Promise<RemoteDeviceRecord> {
    if (!DEVICE_ID_RE.test(deviceId)) throw Object.assign(new Error('设备编号无效'), { statusCode: 400 })
    const [row] = await this.db.all('SELECT * FROM famila_remote_devices WHERE id=?', deviceId)
    if (!row) throw Object.assign(new Error('设备不存在'), { statusCode: 404 })
    const nextName = patch.name !== undefined ? clip(patch.name, 40) : String(row.name)
    if (!nextName) throw Object.assign(new Error('设备名称不能为空'), { statusCode: 400 })
    const nextAllow =
      typeof patch.allowRemoteView === 'boolean' ? (patch.allowRemoteView ? 1 : 0) : Number(row.allow_remote_view ?? 1)
    const nextAllowControl =
      typeof patch.allowRemoteControl === 'boolean' ? (patch.allowRemoteControl ? 1 : 0) : Number(row.allow_remote_control ?? 1)
    const nextAllowCodex =
      typeof patch.allowLocalCodex === 'boolean' ? (patch.allowLocalCodex ? 1 : 0) : Number(row.allow_local_codex ?? 1)
    const now = Date.now()
    await this.db.run(
      'UPDATE famila_remote_devices SET name=?, allow_remote_view=?, allow_remote_control=?, allow_local_codex=?, updated_at=? WHERE id=?',
      nextName,
      nextAllow,
      nextAllowControl,
      nextAllowCodex,
      now,
      deviceId
    )
    if (nextAllow === 0) {
      const activeLive = this.liveSessionByDevice.get(deviceId)
      if (activeLive) this.stopLiveSession(deviceId, activeLive)
    }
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
    const [devices, privacy, logs, codexJobs] = await Promise.all([
      this.listDevices(),
      this.getPrivacyConfig(),
      this.listViewLogs(20),
      this.listLocalCodexJobs(15)
    ])
    return { devices, privacy, logs, codexJobs }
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
      localControlEnabled?: boolean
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
    const localControl = meta.localControlEnabled !== undefined ? (meta.localControlEnabled ? 1 : 0) : Number(row.local_control_enabled ?? 0)
    const activeApp = meta.activeApp !== undefined ? clip(meta.activeApp, 80) : String(row.active_app ?? '')
    const activeTitle = meta.activeWindowTitle !== undefined ? clip(meta.activeWindowTitle, 120) : String(row.active_window_title ?? '')
    const appVer = meta.appVersion !== undefined ? clip(meta.appVersion, 24) : String(row.app_version ?? '')

    await this.db.run(
      'UPDATE famila_remote_devices SET local_view_enabled=?, local_control_enabled=?, active_app=?, active_window_title=?, app_version=?, last_seen_at=? WHERE id=?',
      localView,
      localControl,
      activeApp,
      activeTitle,
      appVer,
      now,
      deviceId
    )

    const privacy = await this.getPrivacyConfig()
    const allowRemoteView = Number(row.allow_remote_view ?? 1) !== 0
    const allowRemoteControl = Number(row.allow_remote_control ?? 1) !== 0
    const allowLocalCodex = Number(row.allow_local_codex ?? 1) !== 0

    // Immediately deliver any queued command.
    const queue = this.queuedCommands.get(deviceId)
    if (queue && queue.length > 0) {
      const nextCmd = queue.shift()!
      if (!queue.length) this.queuedCommands.delete(deviceId)
      if (nextCmd.command === 'capture_screen') {
        const pending = this.pendingByRequest.get(nextCmd.requestId)
        if (pending) pending.dispatched = true
      }
      return {
        ok: true,
        deviceId,
        deviceName: String(row.name),
        allowRemoteView,
        allowRemoteControl,
        allowLocalCodex,
        privacy,
        command: nextCmd
      }
    }

    const holdMs = Math.max(0, Math.min(POLL_HOLD_MAX_MS, Number(meta.waitMs ?? POLL_HOLD_MAX_MS)))
    if (holdMs <= 0 || this.closed || signal?.aborted) {
      return { ok: true, deviceId, deviceName: String(row.name), allowRemoteView, allowRemoteControl, allowLocalCodex, privacy, command: null }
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
    const [latestRow] = await this.db.all('SELECT name, allow_remote_view, allow_remote_control, allow_local_codex FROM famila_remote_devices WHERE id=?', deviceId)
    return {
      ok: true,
      deviceId,
      deviceName: String(latestRow?.name ?? row.name),
      allowRemoteView: latestRow ? Number(latestRow.allow_remote_view ?? 1) !== 0 : allowRemoteView,
      allowRemoteControl: latestRow ? Number(latestRow.allow_remote_control ?? 1) !== 0 : allowRemoteControl,
      allowLocalCodex: latestRow ? Number(latestRow.allow_local_codex ?? 1) !== 0 : allowLocalCodex,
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

    const monitors = sanitizeMonitors(submission.monitors)
    const openWindows = sanitizeWindows(submission.openWindows)
    const uiElements = sanitizeUiElements(submission.uiElements)

    if (pending.inspectOnly) {
      pending.resolve({
        ok: true,
        status: 'ok',
        deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        activeApp: rawApp,
        activeWindowTitle: rawTitle,
        monitors,
        openWindows,
        uiElements,
        message: '已扫描桌面窗口与前台可交互 UI 控件树。'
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
      monitors,
      openWindows,
      uiElements,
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
    signal?: AbortSignal,
    opts?: { monitorIndex?: number; includeUiTree?: boolean; inspectOnly?: boolean }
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
        inspectOnly: Boolean(opts?.inspectOnly),
        createdAt,
        dispatched: false,
        resolve: finish,
        timer
      }
      this.pendingByDevice.set(dev.id, pending)
      this.pendingByRequest.set(requestId, pending)
      signal?.addEventListener('abort', onAbort, { once: true })

      const monitorIndex = Number.isFinite(opts?.monitorIndex) ? Math.max(0, Math.min(7, Math.round(Number(opts?.monitorIndex)))) : 0
      const dispatched = this.enqueueCommand(dev.id, {
        command: 'capture_screen',
        requestId,
        reason: cleanReason,
        monitorIndex,
        includeUiTree: opts?.includeUiTree !== false,
        inspectOnly: Boolean(opts?.inspectOnly),
        createdAt
      })
      if (dispatched) pending.dispatched = true
    })
  }

  private toCodexJob(row: any): LocalCodexJobRecord {
    return {
      id: String(row.id),
      deviceId: String(row.device_id ?? ''),
      deviceName: String(row.device_name ?? ''),
      workspaceAlias: String(row.workspace_alias ?? ''),
      sessionId: String(row.session_id ?? ''),
      mode: normalizeCodexMode(row.mode),
      prompt: String(row.prompt ?? ''),
      status: String(row.status ?? 'queued') as LocalCodexJobStatus,
      progress: String(row.progress ?? ''),
      resultSummary: String(row.result_summary ?? ''),
      codexSessionId: String(row.codex_session_id ?? ''),
      requestId: String(row.request_id ?? ''),
      taskId: String(row.task_id ?? ''),
      createdAt: Number(row.created_at ?? 0),
      updatedAt: Number(row.updated_at ?? 0)
    }
  }

  async listLocalCodexJobs(limit = 15): Promise<LocalCodexJobRecord[]> {
    const n = Math.max(1, Math.min(50, Math.floor(limit)))
    const rows = await this.db.all('SELECT * FROM famila_remote_codex_jobs ORDER BY created_at DESC LIMIT ?', n)
    return rows.map((r: any) => this.toCodexJob(r))
  }

  async getLocalCodexJob(jobId: string): Promise<LocalCodexJobRecord | undefined> {
    if (!CODEX_JOB_ID_RE.test(jobId)) return undefined
    const [row] = await this.db.all('SELECT * FROM famila_remote_codex_jobs WHERE id=?', jobId)
    return row ? this.toCodexJob(row) : undefined
  }

  async submitCodexSync(authHeader: unknown, sync: DeviceCodexSyncInput): Promise<{ ok: true; allowLocalCodex: boolean }> {
    const row = await this.authenticateDeviceToken(authHeader)
    const deviceId = String(row.id)
    const now = Date.now()
    const codexAvailable = sync.codexAvailable !== undefined ? (sync.codexAvailable ? 1 : 0) : Number(row.codex_available ?? 0)
    const localCodexEnabled = sync.localCodexEnabled !== undefined ? (sync.localCodexEnabled ? 1 : 0) : Number(row.local_codex_enabled ?? 0)
    const localCodexMode = sync.localCodexMode !== undefined ? normalizeCodexMode(sync.localCodexMode) : normalizeCodexMode(row.local_codex_mode)
    const workspacesJson = sync.workspaces !== undefined ? JSON.stringify(normalizeWorkspaces(sync.workspaces)) : String(row.codex_workspaces_json ?? '[]')
    const sessionsJson = sync.sessions !== undefined ? JSON.stringify(normalizeSessions(sync.sessions)) : String(row.codex_sessions_json ?? '[]')
    const runningJobId = sync.runningJobId !== undefined ? clip(sync.runningJobId, 64) : String(row.codex_running_job_id ?? '')

    await this.db.run(
      `UPDATE famila_remote_devices
       SET codex_available=?, local_codex_enabled=?, local_codex_mode=?, codex_workspaces_json=?, codex_sessions_json=?, codex_running_job_id=?, last_seen_at=?, updated_at=?
       WHERE id=?`,
      codexAvailable,
      localCodexEnabled,
      localCodexMode,
      workspacesJson,
      sessionsJson,
      runningJobId,
      now,
      now,
      deviceId
    )
    return { ok: true, allowLocalCodex: Number(row.allow_local_codex ?? 1) !== 0 }
  }

  async startLocalCodexJob(input: {
    deviceQuery?: string
    workspaceAlias?: string
    sessionId?: string
    mode?: string
    prompt: string
    requestId?: string
  }): Promise<{ ok: true; job: LocalCodexJobRecord } | { ok: false; message: string }> {
    if (!this.owner) return { ok: false, message: '本地 Codex 远端控制仅对主人开放。' }
    const prompt = clip(input.prompt, 4000)
    if (!prompt) return { ok: false, message: '任务指令不能为空。' }

    const devices = await this.listDevices()
    const resolved = this.resolveTargetDevice(devices, input.deviceQuery)
    if ('error' in resolved) return { ok: false, message: resolved.error }
    const dev = resolved
    if (!dev.online) return { ok: false, message: `设备「${dev.name}」当前离线，无法派发本地 Codex 任务。` }
    if (!dev.allowLocalCodex) return { ok: false, message: `设备「${dev.name}」已在仪表盘中暂停本地 Codex 权限。` }
    if (!dev.localCodexEnabled) return { ok: false, message: `设备「${dev.name}」本机托盘尚未开启「远端本地 Codex」，请先在桌面端托盘打开。` }
    if (!dev.codexAvailable) return { ok: false, message: `设备「${dev.name}」未检测到本地 codex 可执行程序。` }
    if (dev.codexRunningJobId) {
      const active = await this.getLocalCodexJob(dev.codexRunningJobId)
      if (active && (active.status === 'queued' || active.status === 'running')) {
        return { ok: false, message: `设备「${dev.name}」正在执行本地 Codex 任务（${active.id}），请等待完成或先取消该任务。` }
      }
    }

    const sessionId = clip(input.sessionId, 80)
    if (sessionId && !CODEX_SESSION_ID_RE.test(sessionId)) {
      return { ok: false, message: '无效的本地 Codex 会话编号。' }
    }

    let workspaceAlias = clip(input.workspaceAlias, 40)
    if (workspaceAlias) {
      const matched = dev.codexWorkspaces.find(
        w => w.alias.toLowerCase() === workspaceAlias.toLowerCase() || w.name.toLowerCase() === workspaceAlias.toLowerCase()
      )
      if (!matched) {
        const list = dev.codexWorkspaces.map(w => w.alias).join('、') || '（暂无）'
        return { ok: false, message: `设备「${dev.name}」未登记名为“${workspaceAlias}”的白名单项目。当前可用项目：${list}` }
      }
      workspaceAlias = matched.alias
    } else if (!sessionId) {
      if (dev.codexWorkspaces.length === 1) {
        workspaceAlias = dev.codexWorkspaces[0].alias
      } else if (dev.codexWorkspaces.length === 0) {
        return { ok: false, message: `设备「${dev.name}」尚未添加白名单项目目录，请先在桌面端托盘「本地 Codex → 添加白名单项目目录」中选择项目文件夹。` }
      } else {
        const list = dev.codexWorkspaces.map(w => `${w.alias}（${w.name}）`).join('、')
        return { ok: false, message: `设备「${dev.name}」有多个白名单项目（${list}），请指明要在哪个项目里执行。` }
      }
    }

    const requestedMode: LocalCodexMode = input.mode ? normalizeCodexMode(input.mode) : dev.localCodexMode
    if (requestedMode === 'workspace-write' && dev.localCodexMode !== 'workspace-write') {
      return {
        ok: false,
        message: `设备「${dev.name}」本机托盘当前处于「仅只读分析（read-only）」模式，禁止改写代码。如需修改文件，请先在桌面端托盘切换为「允许改代码（workspace-write）」。`
      }
    }

    const jobId = `lcodex_${randomBytes(8).toString('hex')}`
    const requestId = clip(input.requestId, 80) || `req_${randomBytes(6).toString('hex')}`
    const taskId = `localcodex-${jobId.slice(7)}`
    const now = Date.now()
    const safePrompt = redactText(prompt).slice(0, 4000)

    await this.db.run(
      `INSERT INTO famila_remote_codex_jobs
        (id, device_id, device_name, workspace_alias, session_id, mode, prompt, status, progress, result_summary, codex_session_id, request_id, task_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', '已下发至桌面端，等待本地 Codex 启动…', '', ?, ?, ?, ?, ?)`,
      jobId,
      dev.id,
      dev.name,
      workspaceAlias,
      sessionId,
      requestedMode,
      safePrompt,
      sessionId,
      requestId,
      taskId,
      now,
      now
    )
    await this.db.run(
      'UPDATE famila_remote_devices SET codex_running_job_id=?, updated_at=? WHERE id=?',
      jobId,
      now,
      dev.id
    )

    if (this.tasks) {
      const targetLabel = workspaceAlias || `会话 ${sessionId.slice(0, 8)}`
      await this.tasks.create({
        id: taskId,
        requestId,
        instruction: `本地 Codex（${dev.name} / ${targetLabel} / ${requestedMode}）：${safePrompt.slice(0, 120)}`
      })
      await this.tasks.update(
        taskId,
        { revision: 0, status: 'running', summary: `正在设备「${dev.name}」执行本地 Codex 任务…` },
        undefined,
        { emitEvent: false }
      )
    }

    await this.logView({
      deviceId: dev.id,
      deviceName: dev.name,
      reason: `本地 Codex（${workspaceAlias || 'resume'} · ${requestedMode}）`,
      status: 'codex_queued',
      activeApp: 'Codex',
      message: safePrompt.slice(0, 140)
    })

    this.enqueueCommand(dev.id, {
      command: 'codex_run',
      requestId: `cmd_${randomBytes(8).toString('hex')}`,
      jobId,
      workspaceAlias,
      sessionId,
      mode: requestedMode,
      prompt,
      createdAt: now
    })

    const job = (await this.getLocalCodexJob(jobId))!
    return { ok: true, job }
  }

  async cancelLocalCodexJob(jobId: string): Promise<{ ok: boolean; message: string }> {
    if (!this.owner) return { ok: false, message: '本地 Codex 远端控制仅对主人开放。' }
    const job = await this.getLocalCodexJob(clip(jobId, 64))
    if (!job) return { ok: false, message: `未找到本地 Codex 任务「${jobId}」。` }
    if (!['queued', 'running'].includes(job.status)) {
      return { ok: false, message: `任务「${job.id}」已处于结束状态（${job.status}）。` }
    }
    const now = Date.now()
    await this.db.run(
      'UPDATE famila_remote_codex_jobs SET progress=?, updated_at=? WHERE id=?',
      '已发出停止指令，等待桌面端终止本地 Codex 进程…',
      now,
      job.id
    )
    this.enqueueCommand(job.deviceId, {
      command: 'codex_cancel',
      requestId: `cmd_${randomBytes(8).toString('hex')}`,
      jobId: job.id,
      createdAt: now
    })
    return { ok: true, message: `已向设备「${job.deviceName}」发送停止请求（${job.id}），等待桌面端确认退出。` }
  }

  async submitCodexEvent(authHeader: unknown, ev: DeviceCodexEventSubmission): Promise<{ ok: true; accepted: boolean }> {
    const row = await this.authenticateDeviceToken(authHeader)
    const deviceId = String(row.id)
    const jobId = clip(ev?.jobId, 64)
    const job = await this.getLocalCodexJob(jobId)
    if (!job || job.deviceId !== deviceId) return { ok: true, accepted: false }

    const status: LocalCodexJobStatus = ['running', 'completed', 'failed', 'cancelled'].includes(ev.status)
      ? ev.status
      : 'running'
    const progress = ev.progress !== undefined ? clip(redactText(ev.progress), 400) : job.progress
    const resultSummary = ev.resultSummary !== undefined ? clip(redactText(ev.resultSummary), 8000) : job.resultSummary
    const codexSessionId = ev.codexSessionId && CODEX_SESSION_ID_RE.test(ev.codexSessionId.trim())
      ? ev.codexSessionId.trim()
      : job.codexSessionId
    const now = Date.now()
    const terminal = status === 'completed' || status === 'failed' || status === 'cancelled'

    await this.db.run(
      `UPDATE famila_remote_codex_jobs
       SET status=?, progress=?, result_summary=?, codex_session_id=?, updated_at=?
       WHERE id=?`,
      status,
      progress,
      resultSummary,
      codexSessionId,
      now,
      jobId
    )
    await this.db.run(
      `UPDATE famila_remote_devices
       SET codex_running_job_id=?, last_seen_at=?, updated_at=?
       WHERE id=?`,
      terminal ? '' : jobId,
      now,
      now,
      deviceId
    )

    if (terminal) {
      await this.logView({
        deviceId,
        deviceName: job.deviceName,
        reason: `本地 Codex（${job.workspaceAlias || 'resume'} · ${job.mode}）`,
        status: `codex_${status}`,
        activeApp: 'Codex',
        message: (resultSummary || progress || status).slice(0, 180)
      })
      await this.activity?.record({
        kind: 'tool_action',
        summary: `本地 Codex 任务${status === 'completed' ? '完成' : status === 'cancelled' ? '已取消' : '失败'}（${job.deviceName} · ${job.workspaceAlias || 'resume'}）`,
        detail: {
          jobId,
          deviceId,
          workspaceAlias: job.workspaceAlias,
          mode: job.mode,
          status,
          codexSessionId,
          summary: resultSummary.slice(0, 400)
        },
        requestId: job.requestId || undefined
      }).catch(() => {})
    }

    if (this.tasks && job.taskId) {
      const existingTask = await this.tasks.get(job.taskId).catch(() => undefined)
      const currentRev = existingTask ? Number(existingTask.revision ?? 0) : 0
      if (terminal) {
        await this.tasks.update(job.taskId, {
          revision: currentRev,
          status,
          summary: JSON.stringify({
            localCodexJob: {
              jobId,
              deviceName: job.deviceName,
              workspaceAlias: job.workspaceAlias,
              mode: job.mode,
              status,
              codexSessionId,
              resultSummary: resultSummary.slice(0, 3000)
            },
            summary: `设备「${job.deviceName}」本地 Codex 任务（${job.workspaceAlias || 'resume'}）${status === 'completed' ? '已完成' : status === 'cancelled' ? '已取消' : '失败'}：${(resultSummary || progress).slice(0, 600)}`
          })
        }).catch(() => {})
      } else {
        await this.tasks.update(
          job.taskId,
          { revision: currentRev, status: 'running', summary: progress || '本地 Codex 正在执行…' },
          undefined,
          { emitEvent: false }
        ).catch(() => {})
      }
    }

    return { ok: true, accepted: true }
  }

  async requestCodexSessionRead(
    deviceQuery: string | undefined,
    sessionId: string,
    maxMessages = 12,
    signal?: AbortSignal
  ): Promise<LocalCodexSessionReadResult> {
    if (!this.owner) return { ok: false, message: '本地 Codex 远端控制仅对主人开放。' }
    const cleanSession = clip(sessionId, 80)
    if (!CODEX_SESSION_ID_RE.test(cleanSession)) {
      return { ok: false, message: '会话编号格式无效。' }
    }
    const devices = await this.listDevices()
    const resolved = this.resolveTargetDevice(devices, deviceQuery)
    if ('error' in resolved) return { ok: false, message: resolved.error }
    const dev = resolved
    if (!dev.online) return { ok: false, deviceId: dev.id, deviceName: dev.name, message: `设备「${dev.name}」当前离线。` }
    if (!dev.allowLocalCodex || !dev.localCodexEnabled) {
      return { ok: false, deviceId: dev.id, deviceName: dev.name, message: `设备「${dev.name}」未开启远端本地 Codex 访问。` }
    }

    const requestId = `cses_${randomBytes(10).toString('hex')}`
    const safeMax = Math.max(2, Math.min(30, Math.floor(maxMessages || 12)))

    return await new Promise<LocalCodexSessionReadResult>((resolve) => {
      let settled = false
      const finish = (res: LocalCodexSessionReadResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.pendingSessionReads.delete(requestId)
        resolve(res)
      }
      const onAbort = () => finish({ ok: false, deviceId: dev.id, deviceName: dev.name, sessionId: cleanSession, message: '读取会话已取消。' })
      const timer = setTimeout(
        () => finish({ ok: false, deviceId: dev.id, deviceName: dev.name, sessionId: cleanSession, message: `等待设备「${dev.name}」回传本地 Codex 会话超时。` }),
        SESSION_READ_TIMEOUT_MS
      )
      this.pendingSessionReads.set(requestId, {
        requestId,
        deviceId: dev.id,
        deviceName: dev.name,
        sessionId: cleanSession,
        resolve: finish,
        timer
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      this.enqueueCommand(dev.id, {
        command: 'codex_read_session',
        requestId,
        sessionId: cleanSession,
        maxMessages: safeMax,
        createdAt: Date.now()
      })
    })
  }

  async submitCodexSessionResult(authHeader: unknown, submission: DeviceCodexSessionSubmission): Promise<{ ok: true; accepted: boolean }> {
    const row = await this.authenticateDeviceToken(authHeader)
    const deviceId = String(row.id)
    const requestId = clip(submission?.requestId, 64)
    const pending = this.pendingSessionReads.get(requestId)
    if (!pending || pending.deviceId !== deviceId) return { ok: true, accepted: false }

    clearTimeout(pending.timer)
    this.pendingSessionReads.delete(requestId)
    if (!submission.ok) {
      pending.resolve({
        ok: false,
        deviceId,
        deviceName: pending.deviceName,
        sessionId: pending.sessionId,
        message: clip(redactText(submission.message ?? ''), 200) || '未能读取本地 Codex 会话记录。'
      })
      return { ok: true, accepted: true }
    }
    pending.resolve({
      ok: true,
      deviceId,
      deviceName: pending.deviceName,
      sessionId: pending.sessionId,
      title: clip(redactText(submission.title ?? ''), 120),
      transcript: clip(redactText(submission.transcript ?? ''), 8000),
      message: '已读取本地 Codex 会话摘要。'
    })
    return { ok: true, accepted: true }
  }

  async requestDesktopControl(
    deviceQuery: string | undefined,
    rawActions: unknown,
    options?: { reason?: string; captureAfter?: boolean; includeUiTree?: boolean; signal?: AbortSignal; auditLog?: boolean; monitorIndex?: number }
  ): Promise<RemoteDesktopControlResult> {
    if (!this.owner) {
      return { ok: false, status: 'disabled', message: '远端桌面操控仅对主人开放。' }
    }
    const actions = sanitizeControlActions(rawActions)
    if (!actions.length) {
      return { ok: false, status: 'invalid', message: '缺少有效的键鼠操作指令。' }
    }
    const devices = await this.listDevices()
    const resolved = this.resolveTargetDevice(devices, deviceQuery)
    if ('error' in resolved) {
      return { ok: false, status: 'offline', message: resolved.error }
    }
    const dev = resolved
    const cleanReason = clip(options?.reason ?? '远端桌面操作', 120) || '远端桌面操作'
    if (!dev.allowRemoteView || !dev.localViewEnabled) {
      return { ok: false, status: 'disabled', deviceId: dev.id, deviceName: dev.name, platform: dev.platform, message: `设备「${dev.name}」已暂停远端看屏，无法执行桌面操作。` }
    }
    if (!dev.allowRemoteControl) {
      return { ok: false, status: 'disabled', deviceId: dev.id, deviceName: dev.name, platform: dev.platform, message: `设备「${dev.name}」已在仪表盘中暂停远端桌面操控。` }
    }
    if (!dev.localControlEnabled) {
      return { ok: false, status: 'disabled', deviceId: dev.id, deviceName: dev.name, platform: dev.platform, message: `设备「${dev.name}」本机托盘尚未开启「远端桌面操控」，请先在桌面端托盘打开。` }
    }
    if (!dev.online) {
      return { ok: false, status: 'offline', deviceId: dev.id, deviceName: dev.name, platform: dev.platform, message: `设备「${dev.name}」当前离线，无法执行桌面操作。` }
    }

    const requestId = `ctl_${randomBytes(10).toString('hex')}`
    const captureAfter = options?.captureAfter !== false
    const auditLog = options?.auditLog !== false

    return await new Promise<RemoteDesktopControlResult>((resolve) => {
      let settled = false
      const finish = (result: RemoteDesktopControlResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options?.signal?.removeEventListener('abort', onAbort)
        this.pendingControls.delete(requestId)
        if (auditLog) {
          void this.logView({
            deviceId: dev.id,
            deviceName: dev.name,
            reason: `桌面操控：${cleanReason}`,
            status: result.ok ? 'control_ok' : `control_${result.status || 'error'}`,
            activeApp: result.activeApp || dev.activeApp || '',
            message: result.message
          })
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
          message: '本次远端桌面操控已取消。'
        })
      const timer = setTimeout(
        () =>
          finish({
            ok: false,
            status: 'timeout',
            deviceId: dev.id,
            deviceName: dev.name,
            platform: dev.platform,
            message: `等待设备「${dev.name}」确认桌面操控超时。`
          }),
        CONTROL_WAIT_TIMEOUT_MS
      )

      this.pendingControls.set(requestId, {
        requestId,
        deviceId: dev.id,
        deviceName: dev.name,
        platform: dev.platform,
        reason: cleanReason,
        resolve: finish,
        timer
      })
      options?.signal?.addEventListener('abort', onAbort, { once: true })

      const monitorIndex = Number.isFinite(options?.monitorIndex) ? Math.max(0, Math.min(7, Math.round(Number(options?.monitorIndex)))) : 0
      this.enqueueCommand(dev.id, {
        command: 'desktop_control',
        requestId,
        reason: cleanReason,
        actions,
        captureAfter,
        includeUiTree: options?.includeUiTree !== false,
        monitorIndex,
        createdAt: Date.now()
      })
    })
  }

  async submitControlResult(authHeader: unknown, submission: DeviceControlSubmission): Promise<{ ok: true; accepted: boolean }> {
    const row = await this.authenticateDeviceToken(authHeader)
    const deviceId = String(row.id)
    const requestId = clip(submission?.requestId, 64)
    const pending = this.pendingControls.get(requestId)
    if (!pending || pending.deviceId !== deviceId) return { ok: true, accepted: false }

    clearTimeout(pending.timer)
    this.pendingControls.delete(requestId)

    const privacy = await this.getPrivacyConfig()
    const rawApp = clip(submission.activeApp, 80)
    const rawTitle = clip(submission.activeWindowTitle, 120)
    const blocked = matchesBlacklist(rawApp, rawTitle, privacy)

    if (!submission.ok) {
      pending.resolve({
        ok: false,
        status: clip(submission.status, 40) || 'error',
        executed: Number(submission.executed ?? 0),
        deviceId,
        deviceName: pending.deviceName,
        platform: pending.platform,
        activeApp: blocked ? '隐私保护中' : rawApp,
        activeWindowTitle: blocked ? '' : rawTitle,
        message: clip(redactText(submission.message ?? ''), 240) || '桌面操控执行失败。'
      })
      return { ok: true, accepted: true }
    }

    let buffer: Buffer | undefined
    let mime: string | undefined
    if (!blocked && typeof submission.base64 === 'string' && submission.base64.length > 0 && submission.base64.length <= MAX_SCREENSHOT_BYTES * 2) {
      const candidate = Buffer.from(submission.base64, 'base64')
      const detected = detectImageMime(candidate)
      if (detected && candidate.length > 64 && candidate.length <= MAX_SCREENSHOT_BYTES) {
        buffer = candidate
        mime = detected
      }
    }

    const monitors = sanitizeMonitors(submission.monitors)
    const openWindows = sanitizeWindows(submission.openWindows)
    const uiElements = blocked ? undefined : sanitizeUiElements(submission.uiElements)
    const clipboardText =
      !blocked && typeof submission.clipboardText === 'string'
        ? clip(redactText(submission.clipboardText), 8000)
        : undefined

    pending.resolve({
      ok: true,
      status: 'ok',
      executed: Number(submission.executed ?? 0),
      deviceId,
      deviceName: pending.deviceName,
      platform: pending.platform,
      activeApp: blocked ? '隐私保护中' : rawApp,
      activeWindowTitle: blocked ? '' : rawTitle,
      mime,
      buffer,
      monitors,
      openWindows,
      uiElements,
      clipboardText,
      message: clip(redactText(submission.message ?? ''), 240) || '已完成桌面操控。'
    })
    return { ok: true, accepted: true }
  }

  private bumpLiveIdleTimer(sess: ActiveLiveSession) {
    if (sess.idleTimer) clearTimeout(sess.idleTimer)
    sess.lastViewerAt = Date.now()
    sess.idleTimer = setTimeout(() => {
      if (sess.subscribers.size === 0 || Date.now() - sess.createdAt >= LIVE_SESSION_MAX_MS) {
        this.stopLiveSession(sess.deviceId, sess.sessionId)
      } else {
        this.bumpLiveIdleTimer(sess)
      }
    }, LIVE_SESSION_IDLE_MS)
  }

  async notifyDesktopUpdate(opts?: {
    platform?: string
    version?: string
    notes?: string
  }): Promise<{ ok: true; notified: number; devices: string[] }> {
    if (!this.owner) throw Object.assign(new Error('仅主人可推送桌面更新通知'), { statusCode: 403 })
    const filterPlatform = String(opts?.platform || '').trim().toLowerCase()
    const version = clip(opts?.version ?? '', 32)
    const notes = clip(opts?.notes ?? '', 200)
    const devices = await this.listDevices()
    const notified: string[] = []
    for (const dev of devices) {
      if (!dev.online) continue
      if (filterPlatform && !String(dev.platform || '').toLowerCase().includes(filterPlatform)) continue
      if (version && dev.appVersion === version) continue
      this.enqueueCommand(dev.id, {
        command: 'check_update',
        requestId: `upd_${randomBytes(6).toString('hex')}`,
        version,
        notes,
        createdAt: Date.now()
      })
      notified.push(dev.id)
    }
    return { ok: true, notified: notified.length, devices: notified }
  }

  async startLiveSession(
    deviceId: string,
    opts?: { fps?: number; maxDim?: number; quality?: number; codec?: string; bitrateKbps?: number; monitorIndex?: number }
  ): Promise<LiveSessionInfo> {
    if (!this.owner) throw Object.assign(new Error('实时画面仅对主人开放'), { statusCode: 403 })
    if (!DEVICE_ID_RE.test(deviceId)) throw Object.assign(new Error('设备编号无效'), { statusCode: 400 })
    const devices = await this.listDevices()
    const dev = devices.find((d) => d.id === deviceId)
    if (!dev) throw Object.assign(new Error('设备不存在'), { statusCode: 404 })
    if (!dev.online) throw Object.assign(new Error(`设备「${dev.name}」当前离线`), { statusCode: 409 })
    if (!dev.effectiveViewEnabled) {
      throw Object.assign(new Error(`设备「${dev.name}」已暂停远端看屏，请先开启`), { statusCode: 403 })
    }

    const prevId = this.liveSessionByDevice.get(dev.id)
    if (prevId) this.stopLiveSession(dev.id, prevId)

    const codec: 'h264' | 'mjpeg' = String(opts?.codec || '').toLowerCase() === 'h264' ? 'h264' : 'mjpeg'
    const sessionId = `live_${randomBytes(10).toString('hex')}`
    const defaultFps = codec === 'h264' ? 24 : 6
    const fps = Math.max(1, Math.min(30, Math.round(Number(opts?.fps ?? defaultFps))))
    const maxDim = Math.max(640, Math.min(2560, Math.round(Number(opts?.maxDim ?? 1920))))
    const quality = Math.max(45, Math.min(82, Math.round(Number(opts?.quality ?? 66))))
    const bitrateKbps = Math.max(500, Math.min(8000, Math.round(Number(opts?.bitrateKbps ?? (maxDim >= 1900 ? 3200 : 1800)))))
    const now = Date.now()

    const sess: ActiveLiveSession = {
      sessionId,
      deviceId: dev.id,
      deviceName: dev.name,
      platform: dev.platform,
      codec,
      bitrateKbps,
      createdAt: now,
      lastViewerAt: now,
      lastFrame: null,
      lastKeyframePacket: null,
      lastMetaJson: null,
      seq: 0,
      subscribers: new Set(),
      wsViewers: new Set(),
      wsProducer: null
    }
    this.liveSessions.set(sessionId, sess)
    this.liveSessionByDevice.set(dev.id, sessionId)
    this.bumpLiveIdleTimer(sess)

    await this.logView({
      deviceId: dev.id,
      deviceName: dev.name,
      reason: '远端设备页实时画面',
      status: 'live_start',
      activeApp: dev.activeApp || '',
      message: `开启实时画面（${codec.toUpperCase()} · ${fps}fps · ${maxDim}px）`
    })

    this.enqueueCommand(dev.id, {
      command: 'live_start',
      requestId: `cmd_${randomBytes(8).toString('hex')}`,
      sessionId,
      fps,
      maxDim,
      quality,
      codec,
      bitrateKbps,
      monitorIndex: Number.isFinite(opts?.monitorIndex) ? Math.max(0, Math.min(7, Math.round(Number(opts?.monitorIndex)))) : 0,
      createdAt: now
    })

    return {
      sessionId,
      deviceId: dev.id,
      deviceName: dev.name,
      platform: dev.platform,
      allowRemoteControl: dev.allowRemoteControl,
      effectiveControlEnabled: dev.effectiveControlEnabled,
      fps,
      maxDim,
      codec,
      bitrateKbps
    }
  }

  stopLiveSession(deviceId: string, sessionId?: string): { ok: true; stopped: boolean } {
    const targetId = sessionId || this.liveSessionByDevice.get(deviceId)
    if (!targetId) return { ok: true, stopped: false }
    const sess = this.liveSessions.get(targetId)
    if (!sess || (deviceId && sess.deviceId !== deviceId)) return { ok: true, stopped: false }

    if (sess.idleTimer) clearTimeout(sess.idleTimer)
    this.liveSessions.delete(targetId)
    if (this.liveSessionByDevice.get(sess.deviceId) === targetId) {
      this.liveSessionByDevice.delete(sess.deviceId)
    }
    for (const sub of sess.subscribers) sub(null)
    sess.subscribers.clear()
    if (sess.wsProducer) {
      try { sess.wsProducer.sendText(JSON.stringify({ type: 'stop' })) } catch {}
      try { sess.wsProducer.close() } catch {}
      sess.wsProducer = null
    }
    for (const v of sess.wsViewers) {
      try { v.sendText(JSON.stringify({ type: 'ended' })) } catch {}
      try { v.close() } catch {}
    }
    sess.wsViewers.clear()

    this.enqueueCommand(sess.deviceId, {
      command: 'live_stop',
      requestId: `cmd_${randomBytes(8).toString('hex')}`,
      sessionId: targetId,
      createdAt: Date.now()
    })
    return { ok: true, stopped: true }
  }

  async attachLiveProducerWs(
    authHeader: unknown,
    sessionId: string,
    producer: LiveWsEndpoint
  ): Promise<{
    deviceId: string
    sessionId: string
    onBinary: (buf: Buffer) => void
    onText: (text: string) => void
    onClose: () => void
  }> {
    const row = await this.authenticateDeviceToken(authHeader)
    const deviceId = String(row.id)
    const sid = clip(sessionId, 64)
    const sess = this.liveSessions.get(sid)
    if (!sess || sess.deviceId !== deviceId) {
      throw Object.assign(new Error('Live session ended'), { statusCode: 410 })
    }
    if (Date.now() - sess.createdAt >= LIVE_SESSION_MAX_MS) {
      this.stopLiveSession(deviceId, sess.sessionId)
      throw Object.assign(new Error('Live session expired'), { statusCode: 410 })
    }
    if (sess.wsProducer && sess.wsProducer !== producer) {
      try { sess.wsProducer.close() } catch {}
    }
    sess.wsProducer = producer
    this.bumpLiveIdleTimer(sess)

    if (sess.wsViewers.size > 0) {
      try { producer.sendText(JSON.stringify({ type: 'idr' })) } catch {}
    }

    return {
      deviceId,
      sessionId: sid,
      onBinary: (buf: Buffer) => {
        if (!this.liveSessions.has(sid)) return
        if (Date.now() - sess.createdAt >= LIVE_SESSION_MAX_MS) {
          this.stopLiveSession(deviceId, sid)
          return
        }
        if (buf.length < 14 || buf.length > MAX_SCREENSHOT_BYTES) return
        sess.seq += 1
        this.bumpLiveIdleTimer(sess)
        const isKeyframe = buf[0] === 0x01 && (buf[1] & 0x01) !== 0
        if (isKeyframe) {
          sess.lastKeyframePacket = buf
        }
        for (const viewer of sess.wsViewers) {
          try { viewer.sendBinary(buf) } catch {}
        }
      },
      onText: (text: string) => {
        if (!this.liveSessions.has(sid)) return
        this.bumpLiveIdleTimer(sess)
        try {
          const msg = JSON.parse(text) as Record<string, unknown>
          if (msg && msg.type === 'meta') {
            const blocked = Boolean(msg.blocked)
            const activeApp = blocked ? '隐私保护中' : clip(msg.activeApp, 80)
            const activeWindowTitle = blocked ? '' : clip(msg.activeWindowTitle, 120)
            const blockedReason = blocked ? clip(msg.blockedReason, 120) : ''
            const width = Number(msg.width ?? 0) || 0
            const height = Number(msg.height ?? 0) || 0
            sess.lastFrame = {
              seq: sess.seq,
              blocked,
              buffer: null,
              width,
              height,
              activeApp,
              activeWindowTitle,
              updatedAt: Date.now()
            }
            const monitorIndex = Number.isFinite(msg.monitorIndex) ? Math.max(0, Math.min(7, Math.round(Number(msg.monitorIndex)))) : 0
            const monitors = Array.isArray(msg.monitors)
              ? msg.monitors.slice(0, 8).map((m: any, idx: number) => ({
                  index: Number.isFinite(m?.index) ? Number(m.index) : idx,
                  name: clip(m?.name ?? `屏 ${idx + 1}`, 24),
                  width: Number(m?.width ?? 0) || 0,
                  height: Number(m?.height ?? 0) || 0,
                  primary: Boolean(m?.primary)
                }))
              : []
            const cleanJson = JSON.stringify({
              type: 'meta',
              codec: sess.codec,
              blocked,
              blockedReason,
              activeApp,
              activeWindowTitle,
              width,
              height,
              monitorIndex,
              monitors
            })
            sess.lastMetaJson = cleanJson
            for (const viewer of sess.wsViewers) {
              try { viewer.sendText(cleanJson) } catch {}
            }
          }
        } catch {}
      },
      onClose: () => {
        if (sess.wsProducer === producer) {
          sess.wsProducer = null
        }
      }
    }
  }

  attachLiveViewerWs(
    deviceId: string,
    sessionId: string,
    viewer: LiveWsEndpoint
  ): {
    onText: (text: string) => void
    onClose: () => void
  } {
    if (!this.owner) throw Object.assign(new Error('实时画面仅对主人开放'), { statusCode: 403 })
    const sid = clip(sessionId, 64)
    const sess = this.liveSessions.get(sid)
    if (!sess || sess.deviceId !== deviceId) {
      throw Object.assign(new Error('实时画面会话已结束'), { statusCode: 404 })
    }
    sess.wsViewers.add(viewer)
    this.bumpLiveIdleTimer(sess)

    if (sess.lastMetaJson) {
      try { viewer.sendText(sess.lastMetaJson) } catch {}
    }
    if (sess.lastKeyframePacket) {
      try { viewer.sendBinary(sess.lastKeyframePacket) } catch {}
    }
    if (sess.wsProducer) {
      try { sess.wsProducer.sendText(JSON.stringify({ type: 'idr' })) } catch {}
    }

    return {
      onText: (text: string) => {
        if (!this.liveSessions.has(sid)) return
        this.bumpLiveIdleTimer(sess)
        try {
          const msg = JSON.parse(text) as Record<string, unknown>
          if (!msg || typeof msg !== 'object') return
          if (msg.type === 'ping') {
            viewer.sendText(JSON.stringify({ type: 'pong', ts: Date.now() }))
            return
          }
          if (msg.type === 'idr') {
            sess.wsProducer?.sendText(JSON.stringify({ type: 'idr' }))
            return
          }
          if (msg.type === 'config') {
            const fps = msg.fps !== undefined ? Math.max(5, Math.min(30, Math.round(Number(msg.fps)))) : undefined
            const maxDim = msg.maxDim !== undefined ? Math.max(640, Math.min(2560, Math.round(Number(msg.maxDim)))) : undefined
            const bitrateKbps = msg.bitrateKbps !== undefined ? Math.max(500, Math.min(8000, Math.round(Number(msg.bitrateKbps)))) : undefined
            const monitorIndex = msg.monitorIndex !== undefined ? Math.max(0, Math.min(7, Math.round(Number(msg.monitorIndex)))) : undefined
            sess.wsProducer?.sendText(JSON.stringify({ type: 'config', fps, maxDim, bitrateKbps, monitorIndex }))
          }
        } catch {}
      },
      onClose: () => {
        sess.wsViewers.delete(viewer)
        if (sess.wsViewers.size === 0 && sess.subscribers.size === 0) {
          setTimeout(() => {
            const cur = this.liveSessions.get(sid)
            if (cur && cur.wsViewers.size === 0 && cur.subscribers.size === 0 && Date.now() - cur.lastViewerAt >= 4000) {
              this.stopLiveSession(deviceId, sid)
            }
          }, 4500)
        }
      }
    }
  }

  async submitLiveFrame(
    authHeader: unknown,
    input: {
      sessionId: string
      buffer?: Buffer
      blocked?: boolean
      width?: number
      height?: number
      activeApp?: string
      activeWindowTitle?: string
    }
  ): Promise<{ ok: true; active: boolean }> {
    const row = await this.authenticateDeviceToken(authHeader)
    const deviceId = String(row.id)
    const sess = this.liveSessions.get(clip(input.sessionId, 64))
    if (!sess || sess.deviceId !== deviceId) {
      throw Object.assign(new Error('Live session ended'), { statusCode: 410 })
    }
    if (Date.now() - sess.createdAt >= LIVE_SESSION_MAX_MS) {
      this.stopLiveSession(deviceId, sess.sessionId)
      throw Object.assign(new Error('Live session expired'), { statusCode: 410 })
    }
    const privacy = await this.getPrivacyConfig()
    const rawApp = clip(input.activeApp, 80)
    const rawTitle = clip(input.activeWindowTitle, 120)
    const blocked = Boolean(input.blocked) || Boolean(matchesBlacklist(rawApp, rawTitle, privacy))

    let validBuf: Buffer | null = null
    if (!blocked && input.buffer && input.buffer.length > 64 && input.buffer.length <= MAX_SCREENSHOT_BYTES) {
      if (detectImageMime(input.buffer) === 'image/jpeg') {
        validBuf = input.buffer
      }
    }

    const frame: LiveFrameEvent = {
      seq: ++sess.seq,
      blocked,
      buffer: validBuf,
      width: Number(input.width ?? 0) || 0,
      height: Number(input.height ?? 0) || 0,
      activeApp: blocked ? '隐私保护中' : rawApp,
      activeWindowTitle: blocked ? '' : rawTitle,
      updatedAt: Date.now()
    }
    sess.lastFrame = frame
    for (const sub of sess.subscribers) sub(frame)
    return { ok: true, active: true }
  }

  async getLiveSessionStatus(deviceId: string, sessionId: string) {
    const sess = this.liveSessions.get(clip(sessionId, 64))
    if (!sess || sess.deviceId !== deviceId) {
      return { active: false, seq: 0, blocked: false, activeApp: '', activeWindowTitle: '', width: 0, height: 0 }
    }
    this.bumpLiveIdleTimer(sess)
    const devices = await this.listDevices()
    const dev = devices.find((d) => d.id === deviceId)
    return {
      active: true,
      seq: sess.seq,
      blocked: Boolean(sess.lastFrame?.blocked),
      activeApp: sess.lastFrame?.activeApp || dev?.activeApp || '',
      activeWindowTitle: sess.lastFrame?.activeWindowTitle || '',
      width: sess.lastFrame?.width || 0,
      height: sess.lastFrame?.height || 0,
      effectiveControlEnabled: Boolean(dev?.effectiveControlEnabled),
      localControlEnabled: Boolean(dev?.localControlEnabled),
      allowRemoteControl: Boolean(dev?.allowRemoteControl)
    }
  }

  async *subscribeLiveFrames(deviceId: string, sessionId: string, signal?: AbortSignal): AsyncGenerator<LiveFrameEvent> {
    const sess = this.liveSessions.get(clip(sessionId, 64))
    if (!sess || sess.deviceId !== deviceId) return
    this.bumpLiveIdleTimer(sess)
    if (sess.lastFrame && sess.lastFrame.buffer && !sess.lastFrame.blocked) {
      yield sess.lastFrame
    }
    let nextResolve: ((frame: LiveFrameEvent | null) => void) | null = null
    let latestQueued: LiveFrameEvent | null = null
    let ended = false

    const push = (frame: LiveFrameEvent | null) => {
      if (frame === null) {
        ended = true
        if (nextResolve) {
          const r = nextResolve
          nextResolve = null
          r(null)
        }
        return
      }
      if (nextResolve) {
        const r = nextResolve
        nextResolve = null
        r(frame)
      } else {
        latestQueued = frame
      }
    }
    const onAbort = () => push(null)
    sess.subscribers.add(push)
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      while (!ended && !signal?.aborted) {
        let frame: LiveFrameEvent | null
        if (latestQueued) {
          frame = latestQueued
          latestQueued = null
        } else {
          frame = await new Promise<LiveFrameEvent | null>((resolve) => {
            nextResolve = resolve
          })
        }
        if (!frame) break
        this.bumpLiveIdleTimer(sess)
        if (!frame.blocked && frame.buffer) {
          yield frame
        }
      }
    } finally {
      sess.subscribers.delete(push)
      signal?.removeEventListener('abort', onAbort)
      if (sess.subscribers.size === 0) {
        setTimeout(() => {
          const cur = this.liveSessions.get(sessionId)
          if (cur && cur.subscribers.size === 0 && Date.now() - cur.lastViewerAt >= 4000) {
            this.stopLiveSession(deviceId, sessionId)
          }
        }, 4500)
      }
    }
  }
}
