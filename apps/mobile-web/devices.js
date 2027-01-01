/* global byId, formatClock, formatDayKey */
window.mountDevices = async function mountDevices(root, headers = {}) {
  if (!root) return
  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    )

  const tauriInvoke = window.__TAURI__?.core?.invoke || null
  const tauriListen = window.__TAURI__?.event?.listen || null
  const isDesktopApp = Boolean(tauriInvoke)

  const ICONS = {
    monitor:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2.5"/><path d="M8 21h8M12 17v4"/></svg>',
    laptop:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>',
    eye:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    cursor:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m4 4 7.07 17 2.51-7.39L21 11.07Z"/></svg>',
    code:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    shield:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>',
    refresh:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    more:
      '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
    spark:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    chevron:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
    clock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
    lock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    play:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2.5"/><path d="M8 21h8M12 17v4"/><polygon points="10 7.5 15 10 10 12.5" fill="currentColor" stroke="none"/></svg>'
  }

  const api = async (path, init = {}) => {
    const res = await fetch(path, {
      ...init,
      headers: {
        ...headers,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers || {})
      }
    })
    if (res.status === 401) {
      location.reload()
      throw new Error('登录状态已失效')
    }
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {}
    if (!res.ok) throw new Error(data?.error || `请求失败（HTTP ${res.status}）`)
    return data
  }

  const state = {
    loading: true,
    busy: false,
    error: '',
    notice: '',
    devices: [],
    privacy: { enabled: true, apps: [], titleKeywords: [] },
    logs: [],
    codexJobs: [],
    localRemote: null,
    localCodex: null,
    menuDeviceId: null,
    editingDeviceId: null,
    renameDraft: '',
    privacyExpanded: false,
    logsExpanded: false,
    live: null
  }

  let livePollTimer = null
  let liveModalEl = null
  let lastWheelAt = 0

  const fmtPlatform = (p) =>
    p === 'macos' ? 'Mac' : p === 'windows' ? 'Windows' : p === 'linux' ? 'Linux' : '桌面端'

  const fmtSeen = (ms) => {
    if (!ms || !Number.isFinite(ms)) return '尚未连接'
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
    if (diffSec < 45) return '刚刚在线'
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
    return `${formatDayKey(ms).slice(5)} ${formatClock(ms)}`
  }

  const fmtHumanLog = (l) => {
    const dev = l.deviceName || '电脑'
    const app = l.activeApp && l.activeApp !== '隐私保护中' ? ` · ${l.activeApp}` : ''
    switch (l.status) {
      case 'ok':
        return { title: `查看了「${dev}」屏幕${app}`, badge: '已查看', tone: 'ok' }
      case 'control_ok':
        return { title: `在「${dev}」执行了桌面操作${app}`, badge: '已操作', tone: 'ok' }
      case 'live_start':
        return { title: `打开了「${dev}」实时画面`, badge: '实时画面', tone: 'ok' }
      case 'blocked_blacklist':
      case 'control_blocked_blacklist':
        return { title: '自动隐私保护：跳过了敏感窗口', badge: '已保护', tone: 'warn' }
      case 'codex_queued':
        return { title: `在「${dev}」启动了编程助手任务`, badge: '已派发', tone: 'muted' }
      case 'codex_completed':
        return { title: `「${dev}」编程助手已完成任务`, badge: '已完成', tone: 'ok' }
      case 'codex_cancelled':
        return { title: `已停止「${dev}」编程助手任务`, badge: '已停止', tone: 'muted' }
      case 'codex_failed':
        return { title: `「${dev}」编程助手未能完成`, badge: '未完成', tone: 'err' }
      case 'disabled':
      case 'control_disabled':
        return { title: `「${dev}」开关未开启，已安全拦截`, badge: '未开启', tone: 'muted' }
      case 'offline':
        return { title: `「${dev}」当前离线`, badge: '离线', tone: 'muted' }
      default:
        return { title: l.reason || `「${dev}」设备记录`, badge: '记录', tone: 'muted' }
    }
  }

  const fmtJobStatus = (st) => {
    switch (st) {
      case 'queued':
        return { label: '准备中', tone: 'muted', active: true }
      case 'running':
        return { label: '进行中', tone: 'warn', active: true }
      case 'completed':
        return { label: '已完成', tone: 'ok', active: false }
      case 'cancelled':
        return { label: '已停止', tone: 'muted', active: false }
      default:
        return { label: '未完成', tone: 'err', active: false }
    }
  }

  async function refreshLocalTauri() {
    if (!tauriInvoke) return
    try {
      const [rs, lc] = await Promise.all([
        tauriInvoke('get_remote_screen_status').catch(() => null),
        tauriInvoke('get_local_codex_status').catch(() => null)
      ])
      if (rs) state.localRemote = rs
      if (lc) state.localCodex = lc
    } catch {}
  }

  async function load(silent = false) {
    if (!silent) {
      state.loading = true
      render()
    }
    try {
      const [data] = await Promise.all([api('/api/devices'), refreshLocalTauri()])
      state.devices = Array.isArray(data?.devices) ? data.devices : []
      state.privacy = data?.privacy || { enabled: true, apps: [], titleKeywords: [] }
      state.logs = Array.isArray(data?.logs) ? data.logs : []
      state.codexJobs = Array.isArray(data?.codexJobs) ? data.codexJobs : []
      state.error = ''
    } catch (err) {
      state.error = err?.message || '读取设备状态失败'
    } finally {
      state.loading = false
      render()
    }
  }

  function renderSwitchRow({ icon, title, desc, checked, act, disabled = false, extra = '' }) {
    return `<div class="dv-switch-row">
      <div class="dv-switch-left">
        <span class="dv-mini-ico${checked ? ' is-on' : ''}">${icon}</span>
        <div class="dv-switch-copy">
          <div class="dv-switch-title">${esc(title)}</div>
          <p class="dv-switch-desc">${esc(desc)}</p>
          ${extra}
        </div>
      </div>
      <button type="button" role="switch" aria-checked="${checked ? 'true' : 'false'}" class="dv-toggle${checked ? ' is-on' : ''}" data-dev-act="${esc(act)}" data-next="${checked ? '0' : '1'}"${disabled ? ' disabled' : ''}>
        <span class="dv-toggle-knob"></span>
      </button>
    </div>`
  }

  function renderThisComputerSection() {
    if (!isDesktopApp || !state.localRemote) return ''
    const lr = state.localRemote
    const lc = state.localCodex || { enabled: false, writeAllowed: false, codexAvailable: false, workspaces: [], runningJobId: '' }
    const screenOn = Boolean(lr.allowRemoteView)
    const controlOn = Boolean(lr.allowRemoteView && lr.allowRemoteControl)
    const codexOn = Boolean(lc.enabled)
    const writeOn = Boolean(lc.writeAllowed)
    const ws = Array.isArray(lc.workspaces) ? lc.workspaces : []

    const wsHtml = ws.length
      ? `<div class="dv-chip-list">${ws
          .map(
            (w) =>
              `<span class="dv-folder-chip" title="${esc(w.path || '')}"><span class="dv-ico-xs">${ICONS.folder}</span><span>${esc(w.alias)}</span><button type="button" class="dv-chip-x" data-dev-act="local-ws-del" data-alias="${esc(w.alias)}" aria-label="移除 ${esc(w.alias)}">×</button></span>`
          )
          .join('')}</div>`
      : '<p class="dv-empty-tip">暂未添加文件夹，点右侧「选择文件夹」即可授权</p>'

    const codexSub = codexOn
      ? `<div class="dv-codex-box">
          <div class="dv-sub-row">
            <span class="dv-sub-label">修改权限</span>
            <div class="dv-seg">
              <button type="button" class="dv-seg-btn${!writeOn ? ' is-active' : ''}" data-dev-act="local-codex-mode" data-write="0"${state.busy ? ' disabled' : ''}>仅查看分析</button>
              <button type="button" class="dv-seg-btn${writeOn ? ' is-active' : ''}" data-dev-act="local-codex-mode" data-write="1"${state.busy ? ' disabled' : ''}>允许改文件</button>
            </div>
          </div>
          <div class="dv-sub-block">
            <div class="dv-sub-row">
              <span class="dv-sub-label">已授权文件夹</span>
              <button type="button" class="dv-btn dv-btn-sm dv-btn-primary" data-dev-act="local-ws-add"${state.busy ? ' disabled' : ''}>＋ 选择文件夹</button>
            </div>
            ${wsHtml}
          </div>
          ${
            lc.runningJobId
              ? `<div class="dv-running-bar"><span>● 编程助手正在运行中…</span><button type="button" class="dv-btn dv-btn-sm dv-btn-danger" data-dev-act="local-codex-stop">停止</button></div>`
              : ''
          }
        </div>`
      : ''

    return `
      <div class="dv-sec-head">
        <span class="dv-sec-title">这台电脑</span>
        <span class="dv-live-badge"><span class="dv-pulse"></span>${lr.paired ? '已连云端' : '连接中'}</span>
      </div>
      <section class="dv-card dv-card-self">
        <div class="dv-self-head">
          <div class="dv-dev-ico is-self">${lr.platform === 'macos' ? ICONS.laptop : ICONS.monitor}</div>
          <div class="dv-self-meta">
            <div class="dv-dev-name">${esc(lr.deviceName || '当前电脑')} <span class="dv-badge dv-badge-accent">本机</span></div>
            <div class="dv-dev-sub">v${esc(lr.version || '')} · 页面内直接开关，无需翻找系统托盘</div>
          </div>
        </div>
        <div class="dv-switch-list">
          ${renderSwitchRow({
            icon: ICONS.eye,
            title: '允许看屏幕',
            desc: '手机端或 Famila 可按需查看画面，阅后即焚不留图',
            checked: screenOn,
            act: 'local-screen-toggle',
            disabled: state.busy
          })}
          ${renderSwitchRow({
            icon: ICONS.cursor,
            title: '允许操作电脑',
            desc: '允许手机直接点按屏幕，或让 Famila 替你点击/打字',
            checked: controlOn,
            act: 'local-control-toggle',
            disabled: state.busy,
            extra: controlOn ? '<p class="dv-safe-note">随时按 <code>Ctrl+Alt+Shift+Esc</code> 一秒急停</p>' : ''
          })}
          ${renderSwitchRow({
            icon: ICONS.code,
            title: '本地编程助手（Codex）',
            desc: lc.codexAvailable ? '让 Famila 在授权文件夹内帮你查代码或改代码' : '本机未检测到 Codex 程序',
            checked: codexOn,
            act: 'local-codex-toggle',
            disabled: state.busy || !lc.codexAvailable,
            extra: codexSub
          })}
        </div>
      </section>
    `
  }

  function renderDeviceCard(d) {
    const isSelf = Boolean(state.localRemote?.deviceId && state.localRemote.deviceId === d.id)
    const isRenaming = state.editingDeviceId === d.id
    const menuOpen = state.menuDeviceId === d.id
    const devIcon = d.platform === 'macos' ? ICONS.laptop : ICONS.monitor

    const moreDrawer = menuOpen
      ? `<div class="dv-more-drawer">
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="rename-open" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>改名</button>
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="toggle" data-id="${esc(d.id)}" data-next="${d.allowRemoteView ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowRemoteView ? '暂停看屏' : '恢复看屏'}</button>
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="toggle-control" data-id="${esc(d.id)}" data-next="${d.allowRemoteControl ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowRemoteControl ? '暂停操控' : '允许操控'}</button>
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="toggle-codex" data-id="${esc(d.id)}" data-next="${d.allowLocalCodex ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowLocalCodex ? '暂停编程助手' : '恢复编程助手'}</button>
          <button type="button" class="dv-btn dv-btn-sm dv-btn-danger" data-dev-act="revoke" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>移除设备</button>
        </div>`
      : ''

    const renameRow = isRenaming
      ? `<div class="dv-rename-row">
          <input type="text" maxlength="40" class="dv-input" data-id="${esc(d.id)}" value="${esc(state.renameDraft)}" aria-label="设备名称">
          <button type="button" class="dv-btn dv-btn-sm dv-btn-primary" data-dev-act="rename-save" data-id="${esc(d.id)}">保存</button>
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="rename-cancel">取消</button>
        </div>`
      : ''

    // Compact card for offline devices (no giant useless disabled button!)
    if (!d.online) {
      return `<section class="dv-card dv-card-offline">
        <div class="dv-card-head">
          <div class="dv-dev-ico is-off">${devIcon}</div>
          <div class="dv-card-meta">
            <div class="dv-dev-name">${esc(d.name)}${isSelf ? ' <span class="dv-badge dv-badge-accent">本机</span>' : ''}</div>
            <div class="dv-dev-sub">${esc(fmtPlatform(d.platform))}${d.appVersion ? ` · v${esc(d.appVersion)}` : ''} · 离线 · ${esc(fmtSeen(d.lastSeenAt))}</div>
          </div>
          <button type="button" class="dv-icon-btn" data-dev-act="menu-toggle" data-id="${esc(d.id)}" aria-label="更多操作">${ICONS.more}</button>
        </div>
        ${renameRow}
        ${moreDrawer}
      </section>`
    }

    // Online Hero Device Card with 3-tile capability grid
    const viewState = d.effectiveViewEnabled
      ? { text: '已开启', cls: 'is-ok' }
      : { text: '已暂停', cls: 'is-off' }
    const ctrlState = d.effectiveControlEnabled
      ? { text: '已开启', cls: 'is-ok' }
      : !d.allowRemoteControl
        ? { text: '云端暂停', cls: 'is-off' }
        : { text: '需电脑开启', cls: 'is-warn' }
    const wsNames = Array.isArray(d.codexWorkspaces) && d.codexWorkspaces.length
      ? d.codexWorkspaces.map((w) => w.alias).join('、')
      : ''
    const codexState = !d.codexAvailable
      ? { text: '未安装', cls: 'is-off' }
      : d.effectiveCodexEnabled
        ? { text: d.localCodexMode === 'workspace-write' ? '可改文件' : '仅查看', cls: 'is-accent' }
        : { text: '未开启', cls: 'is-off' }

    const lockTip =
      !d.effectiveControlEnabled && !isSelf
        ? `<div class="dv-lock-tip"><span class="dv-ico-xs">${ICONS.lock}</span><span>如需远程操作，请先在电脑的 Famila → 远端设备里打开「允许操作电脑」</span></div>`
        : ''

    return `<section class="dv-card dv-card-online">
      <div class="dv-card-head">
        <div class="dv-dev-ico is-on">${devIcon}</div>
        <div class="dv-card-meta">
          <div class="dv-dev-name">
            <span>${esc(d.name)}</span>
            ${isSelf ? '<span class="dv-badge dv-badge-accent">本机</span>' : ''}
            <span class="dv-online-pill"><span class="dv-pulse"></span>在线</span>
          </div>
          <div class="dv-dev-sub">${esc(fmtPlatform(d.platform))}${d.appVersion ? ` · v${esc(d.appVersion)}` : ''}${d.activeApp ? ` · 正在使用 ${esc(d.activeApp)}` : ''}</div>
        </div>
        <button type="button" class="dv-icon-btn" data-dev-act="menu-toggle" data-id="${esc(d.id)}" aria-label="更多操作">${ICONS.more}</button>
      </div>
      ${renameRow}
      <div class="dv-cap-grid">
        <div class="dv-cap-tile ${viewState.cls}">
          <span class="dv-cap-ico">${ICONS.eye}</span>
          <span class="dv-cap-label">看屏幕</span>
          <span class="dv-cap-val">${esc(viewState.text)}</span>
        </div>
        <div class="dv-cap-tile ${ctrlState.cls}">
          <span class="dv-cap-ico">${ICONS.cursor}</span>
          <span class="dv-cap-label">操作电脑</span>
          <span class="dv-cap-val">${esc(ctrlState.text)}</span>
        </div>
        <div class="dv-cap-tile ${codexState.cls}">
          <span class="dv-cap-ico">${ICONS.code}</span>
          <span class="dv-cap-label">编程助手</span>
          <span class="dv-cap-val">${esc(codexState.text)}</span>
        </div>
      </div>
      ${wsNames ? `<div class="dv-ws-line"><span class="dv-ico-xs">${ICONS.folder}</span><span>已授权项目：<strong>${esc(wsNames)}</strong></span></div>` : ''}
      ${lockTip}
      ${
        d.effectiveViewEnabled
          ? `<button type="button" class="dv-cta-primary" data-dev-act="live-open" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>
              <span class="dv-cta-ico">${ICONS.play}</span>
              <span>${d.effectiveControlEnabled ? '进入实时画面并控制电脑' : '进入实时画面（仅观看）'}</span>
            </button>`
          : `<div class="dv-lock-tip">当前已暂停看屏，可在右上角「···」中恢复。</div>`
      }
      ${moreDrawer}
    </section>`
  }

  function renderPrivacySection() {
    const apps = state.privacy.apps || []
    const keywords = state.privacy.titleKeywords || []
    if (!state.privacyExpanded) {
      return `<section class="dv-card dv-card-compact">
        <div class="dv-card-head">
          <div class="dv-dev-ico ${state.privacy.enabled ? 'is-on' : 'is-off'}">${ICONS.shield}</div>
          <div class="dv-card-meta">
            <div class="dv-dev-name">自动隐私保护${state.privacy.enabled ? '已开启' : '已关闭'}</div>
            <div class="dv-dev-sub">切到微信、支付宝、密码、网银等 ${apps.length} 个敏感应用时自动遮蔽</div>
          </div>
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="privacy-open">管理</button>
        </div>
      </section>`
    }

    const appChips = apps
      .map(
        (a) =>
          `<span class="dv-tag-chip"><span>${esc(a)}</span><button type="button" class="dv-chip-x" data-dev-act="privacy-del-app" data-val="${esc(a)}" aria-label="移除 ${esc(a)}">×</button></span>`
      )
      .join('')
    const kwChips = keywords
      .map(
        (k) =>
          `<span class="dv-tag-chip"><span>${esc(k)}</span><button type="button" class="dv-chip-x" data-dev-act="privacy-del-kw" data-val="${esc(k)}" aria-label="移除 ${esc(k)}">×</button></span>`
      )
      .join('')

    return `<section class="dv-card">
      ${renderSwitchRow({
        icon: ICONS.shield,
        title: '自动隐私保护',
        desc: '切到下方应用或敏感窗口时自动遮蔽画面并拒绝键鼠操作',
        checked: Boolean(state.privacy.enabled),
        act: 'privacy-toggle',
        disabled: state.busy
      })}
      <div class="dv-privacy-group">
        <div class="dv-sub-label">受保护的应用（点 × 可移除）</div>
        <div class="dv-chip-list">${appChips || '<span class="dv-dev-sub">暂无</span>'}</div>
        <div class="dv-add-row">
          <input type="text" id="dev-add-app-input" class="dv-input" placeholder="添加应用名，例如：钉钉、Steam" maxlength="40">
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="privacy-add-app"${state.busy ? ' disabled' : ''}>添加</button>
        </div>
      </div>
      <div class="dv-privacy-group">
        <div class="dv-sub-label">受保护的窗口标题词</div>
        <div class="dv-chip-list">${kwChips || '<span class="dv-dev-sub">暂无</span>'}</div>
        <div class="dv-add-row">
          <input type="text" id="dev-add-kw-input" class="dv-input" placeholder="添加关键词，例如：工资、银行" maxlength="40">
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="privacy-add-kw"${state.busy ? ' disabled' : ''}>添加</button>
        </div>
      </div>
      <div class="dv-privacy-foot">
        <button type="button" class="dv-btn dv-btn-sm" data-dev-act="privacy-reset"${state.busy ? ' disabled' : ''}>恢复默认名单</button>
        <button type="button" class="dv-btn dv-btn-sm dv-btn-primary" data-dev-act="privacy-close">完成</button>
      </div>
    </section>`
  }

  function render() {
    if (state.loading) {
      root.innerHTML = '<div class="dv-loading">正在读取设备状态…</div>'
      return
    }
    const onlineCount = state.devices.filter((d) => d.online).length
    const banner = state.error
      ? `<div class="dv-banner is-err">${esc(state.error)}</div>`
      : state.notice
        ? `<div class="dv-banner is-ok">${esc(state.notice)}</div>`
        : ''

    // Sort online devices first
    const sortedDevices = [...state.devices].sort((a, b) => Number(b.online) - Number(a.online) || (b.lastSeenAt || 0) - (a.lastSeenAt || 0))
    const deviceCards = sortedDevices.length
      ? sortedDevices.map(renderDeviceCard).join('')
      : `<section class="dv-card dv-card-compact"><p class="dv-dev-sub">还没有绑定电脑。在 Windows 或 Mac 上打开 Famila 桌面端登录账号即可自动接入。</p></section>`

    const activeJobs = (state.codexJobs || []).slice(0, 5)
    const jobsSection = activeJobs.length
      ? `<div class="dv-sec-head"><span class="dv-sec-title">近期编程助手任务</span></div>
         <section class="dv-card dv-list-card">${activeJobs
           .map((j) => {
             const st = fmtJobStatus(j.status)
             const timeText = j.updatedAt ? `${formatDayKey(j.updatedAt).slice(5)} ${formatClock(j.updatedAt)}` : ''
             const detail = j.resultSummary || j.progress || j.prompt || ''
             return `<div class="dv-list-row">
               <div class="dv-list-main">
                 <div class="dv-list-title">${esc(j.deviceName || '电脑')}${j.workspaceAlias ? ` · ${esc(j.workspaceAlias)}` : ''}</div>
                 <div class="dv-dev-sub">${esc(timeText)}${detail ? ` · ${esc(detail.slice(0, 90))}` : ''}</div>
               </div>
               <div class="dv-list-right">
                 <span class="dv-tone-${st.tone}">${esc(st.label)}</span>
                 ${st.active ? `<button type="button" class="dv-btn dv-btn-sm dv-btn-danger" data-dev-act="job-cancel" data-job-id="${esc(j.id)}">停止</button>` : ''}
               </div>
             </div>`
           })
           .join('')}</section>`
      : ''

    const logsBody = state.logsExpanded
      ? `<div class="dv-logs-list">${
          state.logs.length
            ? state.logs
                .slice(0, 18)
                .map((l) => {
                  const h = fmtHumanLog(l)
                  const timeText = l.createdAt ? `${formatDayKey(l.createdAt).slice(5)} ${formatClock(l.createdAt)}` : ''
                  return `<div class="dv-list-row">
                    <div class="dv-list-main">
                      <div class="dv-list-title">${esc(h.title)}</div>
                      <div class="dv-dev-sub">${esc(timeText)}</div>
                    </div>
                    <span class="dv-tone-${h.tone}">${esc(h.badge)}</span>
                  </div>`
                })
                .join('')
            : '<div class="dv-list-row"><span class="dv-dev-sub">暂无操作记录</span></div>'
        }</div>`
      : ''

    const tryPrompts = [
      '帮我看看电脑现在在干嘛',
      '帮我看看电脑上接了哪些项目和最近会话',
      '帮我总结一下电脑屏幕上现在打开的内容'
    ]

    root.innerHTML = `<div class="dv-wrap">
      ${banner}
      ${renderThisComputerSection()}
      <div class="dv-sec-head">
        <span class="dv-sec-title">我的设备（${onlineCount} / ${state.devices.length} 在线）</span>
        <button type="button" class="dv-btn dv-btn-sm dv-refresh-btn" data-dev-act="refresh"${state.busy ? ' disabled' : ''}>
          <span class="dv-ico-xs">${ICONS.refresh}</span><span>刷新</span>
        </button>
      </div>
      <div class="dv-stack">${deviceCards}</div>

      <div class="dv-sec-head"><span class="dv-sec-title">快捷指令 · 点一下发给 Famila</span></div>
      <section class="dv-card dv-list-card">
        ${tryPrompts
          .map(
            (p) => `<button type="button" class="dv-prompt-row" data-dev-act="try-prompt" data-prompt="${esc(p)}">
              <span class="dv-prompt-ico">${ICONS.spark}</span>
              <span class="dv-prompt-text">${esc(p)}</span>
              <span class="dv-prompt-arrow">${ICONS.chevron}</span>
            </button>`
          )
          .join('')}
      </section>

      ${jobsSection}

      <div class="dv-sec-head"><span class="dv-sec-title">隐私与安全</span></div>
      ${renderPrivacySection()}

      <section class="dv-card dv-card-compact dv-logs-card">
        <div class="dv-card-head">
          <div class="dv-dev-ico is-off">${ICONS.clock}</div>
          <div class="dv-card-meta">
            <div class="dv-dev-name">近期操作记录</div>
            <div class="dv-dev-sub">共 ${state.logs.length} 条记录，全部透明可查</div>
          </div>
          <button type="button" class="dv-btn dv-btn-sm" data-dev-act="logs-toggle">${state.logsExpanded ? '收起' : '查看'}</button>
        </div>
        ${logsBody}
      </section>
    </div>`
  }

  async function savePrivacyLists(nextApps, nextKeywords, msg) {
    state.busy = true
    render()
    try {
      await api('/api/devices/privacy', {
        method: 'POST',
        body: JSON.stringify({ apps: nextApps, titleKeywords: nextKeywords })
      })
      state.notice = msg
      await load(true)
    } catch (err) {
      state.error = err?.message || '保存失败'
    } finally {
      state.busy = false
      render()
    }
  }

  root.onclick = async (event) => {
    const btn = event.target.closest('[data-dev-act]')
    if (!btn || state.busy) return
    const act = btn.dataset.devAct
    state.notice = ''
    state.error = ''

    if (act === 'local-screen-toggle' && tauriInvoke) {
      const enabled = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        state.localRemote = await tauriInvoke('set_remote_screen_enabled', { enabled })
        state.notice = enabled ? '已开启「允许看屏幕」' : '已关闭「允许看屏幕」'
        setTimeout(() => void load(true), 450)
      } catch (err) {
        state.error = String(err || '切换失败')
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'local-control-toggle' && tauriInvoke) {
      const enabled = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        state.localRemote = await tauriInvoke('set_remote_control_enabled', { enabled })
        state.notice = enabled ? '已开启「允许操作电脑」' : '已关闭「允许操作电脑」'
        setTimeout(() => void load(true), 450)
      } catch (err) {
        state.error = String(err || '切换失败')
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'local-codex-toggle' && tauriInvoke) {
      const enabled = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        state.localCodex = await tauriInvoke('set_local_codex_enabled', { enabled })
        state.notice = enabled ? '已开启本地编程助手' : '已关闭本地编程助手'
        setTimeout(() => void load(true), 500)
      } catch (err) {
        state.error = String(err || '切换失败')
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'local-codex-mode' && tauriInvoke) {
      const allowed = btn.dataset.write === '1'
      state.busy = true
      render()
      try {
        state.localCodex = await tauriInvoke('set_local_codex_write_allowed', { allowed })
        state.notice = allowed ? '已切换为「允许改文件」' : '已切换为「仅查看分析」'
        setTimeout(() => void load(true), 500)
      } catch (err) {
        state.error = String(err || '切换失败')
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'local-ws-add' && tauriInvoke) {
      state.busy = true
      render()
      try {
        state.localCodex = await tauriInvoke('pick_local_codex_workspace')
        state.notice = '工作文件夹已更新并同步'
        setTimeout(() => void load(true), 600)
      } catch (err) {
        state.error = String(err || '添加文件夹失败')
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'local-ws-del' && tauriInvoke) {
      const alias = btn.dataset.alias || ''
      state.busy = true
      render()
      try {
        state.localCodex = await tauriInvoke('remove_local_codex_workspace', { alias })
        state.notice = `已移除文件夹「${alias}」`
        setTimeout(() => void load(true), 500)
      } catch (err) {
        state.error = String(err || '移除失败')
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'local-codex-stop' && tauriInvoke) {
      state.busy = true
      render()
      try {
        state.localCodex = await tauriInvoke('cancel_local_codex_job')
        state.notice = '已向本机编程助手发送停止信号'
        setTimeout(() => void load(true), 600)
      } catch (err) {
        state.error = String(err || '停止失败')
      } finally {
        state.busy = false
        render()
      }
      return
    }

    if (act === 'try-prompt') {
      const prompt = btn.dataset.prompt || ''
      if (!prompt) return
      window.dispatchEvent(new CustomEvent('famila-fill-prompt', { detail: { text: prompt } }))
      const navChat = document.querySelector('[data-nav="chat"], a[href="/"]')
      if (navChat) {
        try {
          sessionStorage.setItem('famila_pending_prompt', prompt)
        } catch {}
        navChat.click()
      } else {
        try {
          await navigator.clipboard?.writeText(prompt)
          state.notice = `已复制「${prompt}」，切回聊天粘贴即可发送`
        } catch {
          state.notice = `可以直接对 Famila 说：「${prompt}」`
        }
        render()
      }
      return
    }

    if (act === 'refresh') {
      await load()
      return
    }
    if (act === 'logs-toggle') {
      state.logsExpanded = !state.logsExpanded
      render()
      return
    }
    if (act === 'menu-toggle') {
      const id = btn.dataset.id
      state.menuDeviceId = state.menuDeviceId === id ? null : id
      render()
      return
    }
    if (act === 'live-open') {
      await openLiveModal(btn.dataset.id, btn.dataset.name || '电脑')
      return
    }
    if (act === 'job-cancel') {
      const jobId = btn.dataset.jobId || ''
      state.busy = true
      render()
      try {
        await api('/api/devices/codex-jobs/' + encodeURIComponent(jobId) + '/cancel', { method: 'POST', body: '{}' })
        state.notice = '已发出停止指令'
        await load(true)
      } catch (err) {
        state.error = err?.message || '停止任务失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'rename-open') {
      state.editingDeviceId = btn.dataset.id
      state.renameDraft = btn.dataset.name || ''
      state.menuDeviceId = null
      render()
      root.querySelector('.dv-rename-row .dv-input')?.focus()
      return
    }
    if (act === 'rename-cancel') {
      state.editingDeviceId = null
      render()
      return
    }
    if (act === 'rename-save') {
      const id = btn.dataset.id
      const nextName = String(root.querySelector('.dv-rename-row .dv-input')?.value || '').trim()
      if (!nextName) {
        state.error = '设备名称不能为空'
        render()
        return
      }
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify({ name: nextName }) })
        state.editingDeviceId = null
        state.notice = '设备名称已更新'
        await load(true)
      } catch (err) {
        state.error = err?.message || '改名失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'toggle') {
      const id = btn.dataset.id
      const allowRemoteView = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify({ allowRemoteView }) })
        state.notice = allowRemoteView ? '已恢复看屏权限' : '已暂停看屏权限'
        await load(true)
      } catch (err) {
        state.error = err?.message || '更新失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'toggle-control') {
      const id = btn.dataset.id
      const allowRemoteControl = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify({ allowRemoteControl }) })
        state.notice = allowRemoteControl ? '已允许云端操控' : '已暂停云端操控'
        await load(true)
      } catch (err) {
        state.error = err?.message || '更新失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'toggle-codex') {
      const id = btn.dataset.id
      const allowLocalCodex = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify({ allowLocalCodex }) })
        state.notice = allowLocalCodex ? '已恢复编程助手权限' : '已暂停编程助手权限'
        await load(true)
      } catch (err) {
        state.error = err?.message || '更新失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'revoke') {
      const id = btn.dataset.id
      const name = btn.dataset.name || '该设备'
      if (!confirm(`确认移除「${name}」并立即吊销连接吗？`)) return
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), { method: 'DELETE' })
        state.menuDeviceId = null
        state.notice = `已移除「${name}」`
        await load(true)
      } catch (err) {
        state.error = err?.message || '移除失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'privacy-open') {
      state.privacyExpanded = true
      render()
      return
    }
    if (act === 'privacy-close') {
      state.privacyExpanded = false
      render()
      return
    }
    if (act === 'privacy-toggle') {
      state.busy = true
      render()
      try {
        await api('/api/devices/privacy', { method: 'POST', body: JSON.stringify({ enabled: !state.privacy.enabled }) })
        state.notice = state.privacy.enabled ? '已关闭自动隐私保护' : '已开启自动隐私保护'
        await load(true)
      } catch (err) {
        state.error = err?.message || '保存失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'privacy-add-app') {
      const val = String(byId('dev-add-app-input')?.value || '').trim()
      if (!val) return
      const nextApps = Array.from(new Set([...(state.privacy.apps || []), val]))
      await savePrivacyLists(nextApps, state.privacy.titleKeywords || [], `已保护「${val}」`)
      return
    }
    if (act === 'privacy-del-app') {
      const val = btn.dataset.val || ''
      const nextApps = (state.privacy.apps || []).filter((x) => x !== val)
      await savePrivacyLists(nextApps, state.privacy.titleKeywords || [], `已移除「${val}」`)
      return
    }
    if (act === 'privacy-add-kw') {
      const val = String(byId('dev-add-kw-input')?.value || '').trim()
      if (!val) return
      const nextKw = Array.from(new Set([...(state.privacy.titleKeywords || []), val]))
      await savePrivacyLists(state.privacy.apps || [], nextKw, `已添加关键词「${val}」`)
      return
    }
    if (act === 'privacy-del-kw') {
      const val = btn.dataset.val || ''
      const nextKw = (state.privacy.titleKeywords || []).filter((x) => x !== val)
      await savePrivacyLists(state.privacy.apps || [], nextKw, `已移除关键词「${val}」`)
      return
    }
    if (act === 'privacy-reset') {
      state.busy = true
      render()
      try {
        await api('/api/devices/privacy', { method: 'POST', body: JSON.stringify({ resetDefaults: true, enabled: true }) })
        state.notice = '已恢复默认隐私保护名单'
        await load(true)
      } catch (err) {
        state.error = err?.message || '恢复默认失败'
      } finally {
        state.busy = false
        render()
      }
    }
  }

  async function closeLiveModal() {
    if (livePollTimer) {
      clearInterval(livePollTimer)
      livePollTimer = null
    }
    const cur = state.live
    state.live = null
    if (liveModalEl) {
      const img = liveModalEl.querySelector('.dev-live-img')
      if (img) img.src = ''
      liveModalEl.remove()
      liveModalEl = null
    }
    if (cur?.deviceId && cur?.sessionId) {
      try {
        await api('/api/devices/' + encodeURIComponent(cur.deviceId) + '/live/stop', {
          method: 'POST',
          body: JSON.stringify({ sessionId: cur.sessionId })
        })
      } catch {}
    }
  }

  function spawnRipple(stageEl, clientX, clientY, isRight = false) {
    if (!stageEl) return
    const rect = stageEl.getBoundingClientRect()
    const dot = document.createElement('span')
    dot.className = 'dev-live-ripple' + (isRight ? ' is-right' : '')
    dot.style.left = `${clientX - rect.left + stageEl.scrollLeft}px`
    dot.style.top = `${clientY - rect.top + stageEl.scrollTop}px`
    stageEl.appendChild(dot)
    setTimeout(() => dot.remove(), 520)
  }

  async function sendLiveControl(actions, reason = '远程点击操作') {
    const cur = state.live
    if (!cur || !cur.controlMode) return
    const hintEl = liveModalEl?.querySelector('.dev-live-hint')
    try {
      const r = await api('/api/devices/' + encodeURIComponent(cur.deviceId) + '/control', {
        method: 'POST',
        body: JSON.stringify({ actions, reason, captureAfter: false })
      })
      if (!r?.ok && hintEl) {
        hintEl.textContent = r?.message || '操作未能执行'
      }
    } catch (err) {
      if (hintEl) hintEl.textContent = err?.message || '网络波动，请重试'
    }
  }

  async function openLiveModal(deviceId, deviceName, qualityPreset = 'smooth') {
    await closeLiveModal()
    const presetCfg =
      qualityPreset === 'crisp'
        ? { fps: 3, maxDim: 1600, quality: 80 }
        : { fps: 6, maxDim: 1152, quality: 62 }

    state.busy = true
    state.error = ''
    render()
    try {
      const info = await api('/api/devices/' + encodeURIComponent(deviceId) + '/live/start', {
        method: 'POST',
        body: JSON.stringify(presetCfg)
      })
      state.live = {
        deviceId,
        deviceName: info.deviceName || deviceName,
        sessionId: info.sessionId,
        qualityPreset,
        effectiveControlEnabled: Boolean(info.effectiveControlEnabled),
        controlMode: Boolean(info.effectiveControlEnabled),
        rightClickNext: false,
        zoomed: false,
        openPanel: '',
        blocked: false
      }
    } catch (err) {
      state.error = err?.message || '暂时连不上这台电脑的画面'
      state.busy = false
      render()
      return
    } finally {
      state.busy = false
      render()
    }

    const cur = state.live
    const modal = document.createElement('div')
    modal.className = 'dev-live-modal'
    const streamUrl = `/api/devices/${encodeURIComponent(cur.deviceId)}/live/stream?sessionId=${encodeURIComponent(cur.sessionId)}`
    modal.innerHTML = `
      <div class="dev-live-bar">
        <div class="dev-live-title">
          <span class="dev-live-dot">●</span>
          <strong>${esc(cur.deviceName)}</strong>
          <span class="dev-live-app">正在连接画面…</span>
        </div>
        <div class="dev-live-bar-acts">
          <button type="button" class="dev-live-btn" data-live-act="quality">${qualityPreset === 'crisp' ? '清晰画质' : '流畅画质'}</button>
          <button type="button" class="dev-live-btn dev-live-close" data-live-act="close">关闭</button>
        </div>
      </div>
      <div class="dev-live-stage">
        <img class="dev-live-img" src="${esc(streamUrl)}" alt="远端实时画面" draggable="false">
        <div class="dev-live-mask" hidden>
          <div class="dev-live-mask-card">
            <div class="dev-live-mask-ico">${ICONS.shield}</div>
            <strong>已自动开启隐私遮蔽</strong>
            <p>电脑当前打开了受保护的应用（如微信、支付宝或密码窗口），切走后画面会自动恢复。</p>
          </div>
        </div>
      </div>
      <div class="dev-live-dock">
        <div class="dev-live-hint">${cur.effectiveControlEnabled ? '轻点画面即可控制电脑 · 手机长按 0.5 秒等于右键' : '当前为仅观看模式 · 如需操控请在电脑上打开「允许操作电脑」'}</div>
        <div class="dev-live-drawer" data-drawer="type" hidden>
          <form class="dev-live-type-form">
            <input type="text" class="dev-live-input" placeholder="输入想打在电脑上的文字（支持中英文）…" autocomplete="off">
            <button type="submit" class="dev-live-btn is-accent">发送</button>
            <button type="button" class="dev-live-btn" data-live-keys="enter">回车</button>
          </form>
        </div>
        <div class="dev-live-drawer" data-drawer="actions" hidden>
          <div class="dev-live-keys">
            <button type="button" class="dev-live-chip" data-live-keys="win,d">回到桌面</button>
            <button type="button" class="dev-live-chip" data-live-keys="alt,tab">切换窗口</button>
            <button type="button" class="dev-live-chip" data-live-keys="ctrl,z">撤销</button>
            <button type="button" class="dev-live-chip" data-live-keys="ctrl,c">复制</button>
            <button type="button" class="dev-live-chip" data-live-keys="ctrl,v">粘贴</button>
            <button type="button" class="dev-live-chip" data-live-keys="enter">确认回车</button>
            <button type="button" class="dev-live-chip" data-live-keys="backspace">删除退格</button>
            <button type="button" class="dev-live-chip" data-live-keys="esc">返回 / Esc</button>
            <button type="button" class="dev-live-chip" data-live-scroll="-3">↑ 向上滚屏</button>
            <button type="button" class="dev-live-chip" data-live-scroll="3">↓ 向下滚屏</button>
            <button type="button" class="dev-live-chip" data-live-act="right-mode">下一次点击用右键</button>
            <button type="button" class="dev-live-chip" data-live-act="reconnect">重新连接画面</button>
          </div>
        </div>
        <div class="dev-live-nav">
          <button type="button" class="dev-live-tab${cur.controlMode ? ' is-on' : ''}" data-live-act="toggle-mode">${cur.controlMode ? '控制中' : '仅观看'}</button>
          <button type="button" class="dev-live-tab" data-live-act="panel-type">打字输入</button>
          <button type="button" class="dev-live-tab" data-live-act="panel-actions">常用操作</button>
          <button type="button" class="dev-live-tab" data-live-act="zoom">放大 2×</button>
        </div>
      </div>
    `
    document.body.appendChild(modal)
    liveModalEl = modal

    const stage = modal.querySelector('.dev-live-stage')
    const img = modal.querySelector('.dev-live-img')
    const maskEl = modal.querySelector('.dev-live-mask')
    const appEl = modal.querySelector('.dev-live-app')
    const hintEl = modal.querySelector('.dev-live-hint')
    const modeBtn = modal.querySelector('[data-live-act="toggle-mode"]')
    const zoomBtn = modal.querySelector('[data-live-act="zoom"]')
    const typeDrawer = modal.querySelector('[data-drawer="type"]')
    const actionsDrawer = modal.querySelector('[data-drawer="actions"]')
    const typeForm = modal.querySelector('.dev-live-type-form')
    const typeInput = modal.querySelector('.dev-live-input')

    const normPos = (clientX, clientY) => {
      const rect = img.getBoundingClientRect()
      if (!rect.width || !rect.height) return null
      const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
      return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) }
    }

    let pressTimer = null
    let pressStart = null
    let suppressNextClick = false
    img.addEventListener(
      'touchstart',
      (ev) => {
        if (!state.live?.controlMode || ev.touches.length !== 1) return
        const t = ev.touches[0]
        pressStart = { x: t.clientX, y: t.clientY }
        pressTimer = setTimeout(() => {
          const pos = normPos(t.clientX, t.clientY)
          if (!pos) return
          suppressNextClick = true
          spawnRipple(stage, t.clientX, t.clientY, true)
          hintEl.textContent = '已发送右键点击'
          void sendLiveControl([{ type: 'right_click', x: pos.x, y: pos.y }], '长按右键')
        }, 500)
      },
      { passive: true }
    )
    img.addEventListener(
      'touchmove',
      (ev) => {
        if (!pressTimer || !pressStart || ev.touches.length !== 1) return
        const t = ev.touches[0]
        if (Math.hypot(t.clientX - pressStart.x, t.clientY - pressStart.y) > 12) {
          clearTimeout(pressTimer)
          pressTimer = null
        }
      },
      { passive: true }
    )
    img.addEventListener(
      'touchend',
      () => {
        if (pressTimer) {
          clearTimeout(pressTimer)
          pressTimer = null
        }
      },
      { passive: true }
    )

    img.addEventListener('click', (ev) => {
      if (suppressNextClick) {
        suppressNextClick = false
        return
      }
      if (!state.live?.controlMode) {
        hintEl.textContent = state.live?.effectiveControlEnabled ? '请先点左下角切换为「控制中」' : '当前仅观看：请先在电脑的 Famila → 远端设备里打开「允许操作电脑」'
        return
      }
      const pos = normPos(ev.clientX, ev.clientY)
      if (!pos) return
      if (state.live.rightClickNext) {
        state.live.rightClickNext = false
        spawnRipple(stage, ev.clientX, ev.clientY, true)
        hintEl.textContent = '已发送右键点击'
        void sendLiveControl([{ type: 'right_click', x: pos.x, y: pos.y }])
      } else {
        spawnRipple(stage, ev.clientX, ev.clientY, false)
        void sendLiveControl([{ type: 'click', x: pos.x, y: pos.y, button: 'left' }])
      }
    })
    img.addEventListener('dblclick', (ev) => {
      if (!state.live?.controlMode) return
      const pos = normPos(ev.clientX, ev.clientY)
      if (!pos) return
      spawnRipple(stage, ev.clientX, ev.clientY, false)
      void sendLiveControl([{ type: 'double_click', x: pos.x, y: pos.y }])
    })
    img.addEventListener('contextmenu', (ev) => {
      ev.preventDefault()
      if (!state.live?.controlMode) return
      const pos = normPos(ev.clientX, ev.clientY)
      if (!pos) return
      spawnRipple(stage, ev.clientX, ev.clientY, true)
      void sendLiveControl([{ type: 'right_click', x: pos.x, y: pos.y }])
    })
    img.addEventListener(
      'wheel',
      (ev) => {
        if (!state.live?.controlMode) return
        ev.preventDefault()
        const now = Date.now()
        if (now - lastWheelAt < 120) return
        lastWheelAt = now
        const pos = normPos(ev.clientX, ev.clientY)
        const dy = ev.deltaY > 0 ? 3 : -3
        void sendLiveControl([{ type: 'scroll', ...(pos || {}), deltaY: dy }])
      },
      { passive: false }
    )

    typeForm.onsubmit = async (ev) => {
      ev.preventDefault()
      const txt = String(typeInput.value || '')
      if (!txt) return
      if (!state.live?.controlMode) {
        hintEl.textContent = '请先点左下角切换为「控制中」'
        return
      }
      typeInput.value = ''
      hintEl.textContent = `已发送文字「${txt.slice(0, 16)}${txt.length > 16 ? '…' : ''}」`
      await sendLiveControl([{ type: 'type_text', text: txt }], '发送文字')
    }

    const syncDrawers = () => {
      typeDrawer.hidden = state.live?.openPanel !== 'type'
      actionsDrawer.hidden = state.live?.openPanel !== 'actions'
      modal.querySelector('[data-live-act="panel-type"]')?.classList.toggle('is-on', state.live?.openPanel === 'type')
      modal.querySelector('[data-live-act="panel-actions"]')?.classList.toggle('is-on', state.live?.openPanel === 'actions')
    }

    modal.onclick = (ev) => {
      const actBtn = ev.target.closest('[data-live-act]')
      if (actBtn) {
        const act = actBtn.dataset.liveAct
        if (act === 'close') {
          void closeLiveModal()
        } else if (act === 'quality') {
          const nextQ = state.live.qualityPreset === 'crisp' ? 'smooth' : 'crisp'
          void openLiveModal(state.live.deviceId, state.live.deviceName, nextQ)
        } else if (act === 'reconnect') {
          void openLiveModal(state.live.deviceId, state.live.deviceName, state.live.qualityPreset)
        } else if (act === 'toggle-mode') {
          if (!state.live.effectiveControlEnabled && !state.live.controlMode) {
            hintEl.textContent = '请先在电脑的 Famila → 远端设备里打开「允许操作电脑」'
            return
          }
          state.live.controlMode = !state.live.controlMode
          modeBtn.textContent = state.live.controlMode ? '控制中' : '仅观看'
          modeBtn.classList.toggle('is-on', state.live.controlMode)
          hintEl.textContent = state.live.controlMode ? '已进入控制模式：直接点击画面、打字或用下方常用操作' : '已切回仅观看模式'
        } else if (act === 'panel-type') {
          state.live.openPanel = state.live.openPanel === 'type' ? '' : 'type'
          syncDrawers()
          if (state.live.openPanel === 'type') typeInput.focus()
        } else if (act === 'panel-actions') {
          state.live.openPanel = state.live.openPanel === 'actions' ? '' : 'actions'
          syncDrawers()
        } else if (act === 'zoom') {
          state.live.zoomed = !state.live.zoomed
          stage.classList.toggle('is-zoomed', state.live.zoomed)
          zoomBtn.classList.toggle('is-on', state.live.zoomed)
          zoomBtn.textContent = state.live.zoomed ? '还原视图' : '放大 2×'
          hintEl.textContent = state.live.zoomed ? '已放大 2×：可拖动画面看清细节后再点击' : '已还原适应屏幕'
        } else if (act === 'right-mode') {
          state.live.rightClickNext = true
          state.live.openPanel = ''
          syncDrawers()
          hintEl.textContent = '已就绪：下一次轻点画面将发送鼠标右键'
        }
        return
      }
      const keyBtn = ev.target.closest('[data-live-keys]')
      if (keyBtn) {
        if (!state.live?.controlMode) {
          hintEl.textContent = '请先点左下角切换为「控制中」'
          return
        }
        const keys = String(keyBtn.dataset.liveKeys || '').split(',').filter(Boolean)
        hintEl.textContent = `已执行「${keyBtn.textContent.trim()}」`
        void sendLiveControl([{ type: 'hotkey', keys }], keyBtn.textContent.trim())
        return
      }
      const scrollBtn = ev.target.closest('[data-live-scroll]')
      if (scrollBtn) {
        if (!state.live?.controlMode) return
        const dy = Number(scrollBtn.dataset.liveScroll || 0)
        if (dy) void sendLiveControl([{ type: 'scroll', deltaY: dy }], '滚屏')
      }
    }

    livePollTimer = setInterval(async () => {
      if (!state.live) return
      try {
        const st = await api(
          `/api/devices/${encodeURIComponent(state.live.deviceId)}/live/status?sessionId=${encodeURIComponent(state.live.sessionId)}`
        )
        if (!st?.active) {
          appEl.textContent = '已断开'
          hintEl.textContent = '实时画面已断开（电脑离线或已主动停止）'
          clearInterval(livePollTimer)
          livePollTimer = null
          return
        }
        state.live.effectiveControlEnabled = Boolean(st.effectiveControlEnabled)
        if (!state.live.effectiveControlEnabled && state.live.controlMode) {
          state.live.controlMode = false
          modeBtn.textContent = '仅观看'
          modeBtn.classList.remove('is-on')
        }
        appEl.textContent = st.activeApp ? `正在显示：${st.activeApp}` : '实时连接中'
        maskEl.hidden = !st.blocked
      } catch {}
    }, 2500)
  }

  if (tauriListen) {
    for (const evName of ['famila-remote-screen-changed', 'famila-remote-control-changed', 'famila-local-codex-changed']) {
      void tauriListen(evName, () => {
        void refreshLocalTauri().then(() => render())
      })
    }
  }

  window.addEventListener('beforeunload', () => {
    if (state.live?.deviceId && state.live?.sessionId) {
      navigator.sendBeacon?.(
        `/api/devices/${encodeURIComponent(state.live.deviceId)}/live/stop`,
        new Blob([JSON.stringify({ sessionId: state.live.sessionId })], { type: 'application/json' })
      )
    }
  })

  await load()
}
