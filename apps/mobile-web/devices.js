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
    p === 'macos' ? 'Mac 电脑' : p === 'windows' ? 'Windows 电脑' : p === 'linux' ? 'Linux 电脑' : '桌面电脑'

  const fmtSeen = (ms) => {
    if (!ms || !Number.isFinite(ms)) return '尚未连接'
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
    if (diffSec < 45) return '刚刚在线'
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前在线`
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前在线`
    return `${formatDayKey(ms).slice(5)} ${formatClock(ms)}`
  }

  const fmtHumanLog = (l) => {
    const dev = l.deviceName || '电脑'
    const app = l.activeApp && l.activeApp !== '隐私保护中' ? `（${l.activeApp}）` : ''
    switch (l.status) {
      case 'ok':
        return { title: `查看了「${dev}」屏幕${app}`, badge: '已查看', cls: 'fm-green' }
      case 'control_ok':
        return { title: `帮你在「${dev}」执行了桌面操作${app}`, badge: '已操作', cls: 'fm-green' }
      case 'live_start':
        return { title: `打开了「${dev}」实时画面`, badge: '实时画面', cls: 'fm-green' }
      case 'blocked_blacklist':
      case 'control_blocked_blacklist':
        return { title: `自动隐私保护：跳过了敏感窗口`, badge: '已保护', cls: 'fm-amber' }
      case 'codex_queued':
        return { title: `在「${dev}」启动了本地编程助手任务`, badge: '已派发', cls: 'fm-sub' }
      case 'codex_completed':
        return { title: `「${dev}」的本地编程助手已完成任务`, badge: '已完成', cls: 'fm-green' }
      case 'codex_cancelled':
        return { title: `已停止「${dev}」的本地编程助手任务`, badge: '已停止', cls: 'fm-sub' }
      case 'codex_failed':
        return { title: `「${dev}」的本地编程助手未能完成`, badge: '未完成', cls: 'fm-red' }
      case 'disabled':
      case 'control_disabled':
        return { title: `「${dev}」开关未开启，已安全拦截`, badge: '未开启', cls: 'fm-sub' }
      case 'offline':
        return { title: `「${dev}」当前离线`, badge: '离线', cls: 'fm-sub' }
      default:
        return { title: l.reason || `「${dev}」设备记录`, badge: '记录', cls: 'fm-sub' }
    }
  }

  const fmtJobStatus = (st) => {
    switch (st) {
      case 'queued':
        return { label: '准备中', cls: 'fm-sub', active: true }
      case 'running':
        return { label: '进行中', cls: 'fm-amber', active: true }
      case 'completed':
        return { label: '已完成', cls: 'fm-green', active: false }
      case 'cancelled':
        return { label: '已停止', cls: 'fm-sub', active: false }
      default:
        return { label: '未完成', cls: 'fm-red', active: false }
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

  function renderSwitchRow({ title, desc, checked, act, disabled = false, extra = '' }) {
    return `<div class="fm-rule dev-switch-row">
      <div class="dev-switch-copy">
        <div class="dev-switch-title">${esc(title)}</div>
        <p class="fm-sub">${esc(desc)}</p>
        ${extra}
      </div>
      <button type="button" role="switch" aria-checked="${checked ? 'true' : 'false'}" class="dev-toggle${checked ? ' is-on' : ''}" data-dev-act="${esc(act)}" data-next="${checked ? '0' : '1'}"${disabled ? ' disabled' : ''}>
        <span class="dev-toggle-knob"></span>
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
      ? `<div class="dev-chip-list">${ws
          .map(
            (w) =>
              `<span class="dev-folder-chip" title="${esc(w.path || '')}"><span>📁 ${esc(w.alias)}</span><button type="button" class="dev-chip-x" data-dev-act="local-ws-del" data-alias="${esc(w.alias)}" aria-label="移除文件夹 ${esc(w.alias)}">×</button></span>`
          )
          .join('')}</div>`
      : '<p class="fm-sub dev-empty-tip">还没有添加文件夹，点下方按钮选一个即可让 Famila 帮你看代码</p>'

    const codexSub = codexOn
      ? `<div class="dev-codex-box">
          <div class="dev-sub-row">
            <span class="dev-sub-label">操作权限</span>
            <div class="dev-seg">
              <button type="button" class="dev-seg-btn${!writeOn ? ' is-active' : ''}" data-dev-act="local-codex-mode" data-write="0"${state.busy ? ' disabled' : ''}>仅查看分析（安全）</button>
              <button type="button" class="dev-seg-btn${writeOn ? ' is-active' : ''}" data-dev-act="local-codex-mode" data-write="1"${state.busy ? ' disabled' : ''}>允许修改文件</button>
            </div>
          </div>
          <div class="dev-sub-block">
            <div class="dev-sub-row">
              <span class="dev-sub-label">授权的工作文件夹</span>
              <button type="button" class="fm-btn fm-primary-btn" data-dev-act="local-ws-add"${state.busy ? ' disabled' : ''}>＋ 选择文件夹</button>
            </div>
            ${wsHtml}
          </div>
          ${
            lc.runningJobId
              ? `<div class="dev-running-bar"><span>● 本机编程助手正在执行任务…</span><button type="button" class="fm-btn fm-danger-btn" data-dev-act="local-codex-stop">立刻停止</button></div>`
              : ''
          }
        </div>`
      : ''

    const codexDesc = lc.codexAvailable
      ? '打开后，Famila 可以在你选定的文件夹里帮你查代码或改代码'
      : '暂未在这台电脑检测到 Codex 程序（安装后将自动识别）'

    return `
      <h2 class="fm-group">这台电脑的权限设置（无需翻找托盘）</h2>
      <div class="fm-sect dev-hero-card">
        <div class="fm-rule fm-pair">
          <div>
            <strong>${esc(lr.deviceName || '当前电脑')}</strong>
            <span class="dev-tag-pill">本机 · v${esc(lr.version || '')}</span>
          </div>
          <span class="fm-green">● ${lr.paired ? '已连接云端' : '正在连接…'}</span>
        </div>
        ${renderSwitchRow({
          title: '允许看屏幕',
          desc: '手机端或 Famila 可按需查看这台电脑画面，阅后即焚不留存截图',
          checked: screenOn,
          act: 'local-screen-toggle',
          disabled: state.busy
        })}
        ${renderSwitchRow({
          title: '允许操作电脑（鼠标 / 键盘）',
          desc: '打开后，可用手机直接点电脑，或让 Famila 替你操作窗口',
          checked: controlOn,
          act: 'local-control-toggle',
          disabled: state.busy,
          extra: controlOn ? '<p class="dev-safe-note">🛡 随时按 <code>Ctrl+Alt+Shift+Esc</code> 可一秒紧急停止并断开</p>' : ''
        })}
        ${renderSwitchRow({
          title: '允许操作本地编程助手（Codex）',
          desc: codexDesc,
          checked: codexOn,
          act: 'local-codex-toggle',
          disabled: state.busy || !lc.codexAvailable,
          extra: codexSub
        })}
      </div>
    `
  }

  function renderDeviceCard(d) {
    const isSelf = Boolean(state.localRemote?.deviceId && state.localRemote.deviceId === d.id)
    const dotCls = d.online ? 'fm-green' : 'fm-sub'
    const isRenaming = state.editingDeviceId === d.id
    const menuOpen = state.menuDeviceId === d.id

    const pills = []
    if (d.online) {
      pills.push(d.effectiveViewEnabled ? '<span class="dev-pill is-ok">👁 可看屏</span>' : '<span class="dev-pill">看屏已关</span>')
      pills.push(d.effectiveControlEnabled ? '<span class="dev-pill is-ok">🖱 可操作</span>' : '<span class="dev-pill">仅观看</span>')
      if (d.codexAvailable) {
        pills.push(
          d.effectiveCodexEnabled
            ? `<span class="dev-pill is-ok">💻 编程助手（${d.localCodexMode === 'workspace-write' ? '可改文件' : '仅查看'}）</span>`
            : '<span class="dev-pill">编程助手未开</span>'
        )
      }
    }

    const guidance =
      d.online && !d.effectiveControlEnabled && !isSelf
        ? '<p class="dev-guide-tip">提示：为保护隐私，如需操控或让 Famila 代操作，请先在电脑上的 Famila → 远端设备里打开「允许操作电脑」。</p>'
        : !d.online
          ? '<p class="fm-sub">电脑未开机、休眠中，或尚未打开 Famila 桌面端。</p>'
          : ''

    const wsSummary =
      d.codexAvailable && Array.isArray(d.codexWorkspaces) && d.codexWorkspaces.length
        ? `<p class="fm-sub">已授权文件夹：${esc(d.codexWorkspaces.map((w) => w.alias).join('、'))}</p>`
        : ''

    const header = isRenaming
      ? `<div class="fm-pair"><input type="text" maxlength="40" class="dev-rename-input" data-id="${esc(d.id)}" value="${esc(state.renameDraft)}" aria-label="设备名称"><button type="button" class="fm-btn fm-primary-btn" data-dev-act="rename-save" data-id="${esc(d.id)}">保存</button><button type="button" class="fm-btn" data-dev-act="rename-cancel">取消</button></div>`
      : `<div class="fm-pair">
          <div class="dev-card-title">
            <strong>${esc(d.name)}</strong>
            ${isSelf ? '<span class="dev-tag-pill">本机</span>' : ''}
            <span class="${dotCls}">● ${d.online ? '在线' : '离线'}</span>
          </div>
          <button type="button" class="dev-more-btn" data-dev-act="menu-toggle" data-id="${esc(d.id)}" aria-label="更多操作">···</button>
        </div>`

    const moreDrawer = menuOpen
      ? `<div class="dev-more-drawer">
          <button type="button" class="fm-btn" data-dev-act="rename-open" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>修改名称</button>
          <button type="button" class="fm-btn" data-dev-act="toggle" data-id="${esc(d.id)}" data-next="${d.allowRemoteView ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowRemoteView ? '云端暂停看屏' : '云端恢复看屏'}</button>
          <button type="button" class="fm-btn" data-dev-act="toggle-control" data-id="${esc(d.id)}" data-next="${d.allowRemoteControl ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowRemoteControl ? '云端暂停操控' : '云端允许操控'}</button>
          <button type="button" class="fm-btn" data-dev-act="toggle-codex" data-id="${esc(d.id)}" data-next="${d.allowLocalCodex ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowLocalCodex ? '云端暂停编程助手' : '云端恢复编程助手'}</button>
          <button type="button" class="fm-btn fm-danger-btn" data-dev-act="revoke" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>移除这台设备</button>
        </div>`
      : ''

    return `<div class="fm-rule dev-card">
      ${header}
      <p class="fm-sub">${esc(fmtPlatform(d.platform))}${d.appVersion ? ` · v${esc(d.appVersion)}` : ''} · ${esc(fmtSeen(d.lastSeenAt))}${d.online && d.activeApp ? ` · 前台：${esc(d.activeApp)}` : ''}</p>
      ${pills.length ? `<div class="dev-pills">${pills.join('')}</div>` : ''}
      ${wsSummary}
      ${guidance}
      <div class="dev-card-cta">
        <button type="button" class="fm-btn fm-primary-btn dev-big-cta" data-dev-act="live-open" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy || !d.online || !d.effectiveViewEnabled ? ' disabled' : ''}>${d.effectiveControlEnabled ? '查看 / 控制电脑' : '查看实时画面'}</button>
      </div>
      ${moreDrawer}
    </div>`
  }

  function renderPrivacySection() {
    const apps = state.privacy.apps || []
    const keywords = state.privacy.titleKeywords || []
    if (!state.privacyExpanded) {
      return `<div class="fm-sect">
        <div class="fm-rule fm-pair">
          <div class="dev-switch-copy">
            <div class="dev-switch-title">🛡 自动隐私保护${state.privacy.enabled ? '已开启' : '已关闭'}</div>
            <p class="fm-sub">切到微信、支付宝、密码管理器、网银等 ${apps.length} 个应用或敏感窗口时自动遮蔽防窥</p>
          </div>
          <button type="button" class="fm-btn" data-dev-act="privacy-open">管理</button>
        </div>
      </div>`
    }

    const appChips = apps
      .map(
        (a) =>
          `<span class="dev-tag-chip">${esc(a)}<button type="button" class="dev-chip-x" data-dev-act="privacy-del-app" data-val="${esc(a)}" aria-label="移除 ${esc(a)}">×</button></span>`
      )
      .join('')
    const kwChips = keywords
      .map(
        (k) =>
          `<span class="dev-tag-chip">${esc(k)}<button type="button" class="dev-chip-x" data-dev-act="privacy-del-kw" data-val="${esc(k)}" aria-label="移除 ${esc(k)}">×</button></span>`
      )
      .join('')

    return `<div class="fm-sect">
      ${renderSwitchRow({
        title: '自动隐私保护',
        desc: '打开后，切到下列应用或敏感标题窗口时，电脑会在本地直接遮蔽，绝不上传画面、也拒绝键鼠操作',
        checked: Boolean(state.privacy.enabled),
        act: 'privacy-toggle',
        disabled: state.busy
      })}
      <div class="fm-rule">
        <div class="dev-sub-label">不想被看到的应用（点击 × 可删除）</div>
        <div class="dev-chip-list">${appChips || '<span class="fm-sub">暂无</span>'}</div>
        <div class="dev-add-row">
          <input type="text" id="dev-add-app-input" class="dev-rename-input" placeholder="输入应用名，例如：钉钉、Steam" maxlength="40">
          <button type="button" class="fm-btn" data-dev-act="privacy-add-app"${state.busy ? ' disabled' : ''}>＋ 添加</button>
        </div>
      </div>
      <div class="fm-rule">
        <div class="dev-sub-label">不想被看到的窗口标题词</div>
        <div class="dev-chip-list">${kwChips || '<span class="fm-sub">暂无</span>'}</div>
        <div class="dev-add-row">
          <input type="text" id="dev-add-kw-input" class="dev-rename-input" placeholder="输入关键词，例如：工资、银行" maxlength="40">
          <button type="button" class="fm-btn" data-dev-act="privacy-add-kw"${state.busy ? ' disabled' : ''}>＋ 添加</button>
        </div>
      </div>
      <div class="fm-rule fm-pair">
        <button type="button" class="fm-btn" data-dev-act="privacy-reset"${state.busy ? ' disabled' : ''}>恢复默认保护名单</button>
        <button type="button" class="fm-btn fm-primary-btn" data-dev-act="privacy-close">完成</button>
      </div>
    </div>`
  }

  function render() {
    if (state.loading) {
      root.innerHTML = '<p class="fm-sub">正在连接设备列表…</p>'
      return
    }
    const onlineCount = state.devices.filter((d) => d.online).length
    const banner = state.error
      ? `<div class="fm-sect"><p class="fm-red">${esc(state.error)}</p></div>`
      : state.notice
        ? `<div class="fm-sect"><p class="fm-green">${esc(state.notice)}</p></div>`
        : ''

    const deviceCards = state.devices.length
      ? state.devices.map(renderDeviceCard).join('')
      : `<div class="fm-rule"><p class="fm-sub">还没有绑定电脑。在 Windows 或 Mac 上打开 Famila 桌面端登录你的账号，就会自动出现在这里。</p></div>`

    const activeJobs = (state.codexJobs || []).slice(0, 6)
    const jobsSection = activeJobs.length
      ? `<h2 class="fm-group">近期编程助手任务</h2>
         <div class="fm-sect">${activeJobs
           .map((j) => {
             const st = fmtJobStatus(j.status)
             const timeText = j.updatedAt ? `${formatDayKey(j.updatedAt).slice(5)} ${formatClock(j.updatedAt)}` : ''
             const detail = j.resultSummary || j.progress || j.prompt || ''
             return `<div class="fm-rule">
               <div class="fm-pair">
                 <span>${esc(j.deviceName || '电脑')}${j.workspaceAlias ? ` · ${esc(j.workspaceAlias)}` : ''}</span>
                 <div class="dev-job-right">
                   <span class="${st.cls}">${esc(st.label)}</span>
                   ${st.active ? `<button type="button" class="fm-btn fm-danger-btn dev-mini-btn" data-dev-act="job-cancel" data-job-id="${esc(j.id)}">停止</button>` : ''}
                 </div>
               </div>
               <p class="fm-sub">${esc(timeText)}${detail ? ` · ${esc(detail.slice(0, 120))}` : ''}</p>
             </div>`
           })
           .join('')}</div>`
      : ''

    const logsHtml = state.logsExpanded
      ? (state.logs.length
          ? state.logs
              .slice(0, 20)
              .map((l) => {
                const h = fmtHumanLog(l)
                const timeText = l.createdAt ? `${formatDayKey(l.createdAt).slice(5)} ${formatClock(l.createdAt)}` : ''
                return `<div class="fm-rule">
                  <div class="fm-pair"><span>${esc(h.title)}</span><span class="${h.cls}">${esc(h.badge)}</span></div>
                  <p class="fm-sub">${esc(timeText)}</p>
                </div>`
              })
              .join('')
          : '<div class="fm-rule"><p class="fm-sub">暂无操作记录</p></div>')
      : ''

    const tryPrompts = [
      '帮我看看电脑现在在干嘛',
      '帮我看看电脑上接了哪些项目和最近会话',
      '帮我总结一下电脑屏幕上现在打开的内容'
    ]

    root.innerHTML = `
      ${banner}
      ${renderThisComputerSection()}
      <h2 class="fm-group">我的设备（在线 ${onlineCount} / ${state.devices.length}）</h2>
      <div class="fm-sect">
        <div class="fm-rule fm-pair">
          <span class="fm-sub">打开对应权限后，直接和 Famila 说话就能帮你看屏或操作电脑；需要时也能点下面直接接管。</span>
          <button type="button" class="fm-btn" data-dev-act="refresh"${state.busy ? ' disabled' : ''}>刷新</button>
        </div>
        ${deviceCards}
      </div>
      <h2 class="fm-group">试试这样对 Famila 说</h2>
      <div class="fm-sect">
        <div class="fm-rule dev-try-list">
          ${tryPrompts
            .map((p) => `<button type="button" class="dev-try-chip" data-dev-act="try-prompt" data-prompt="${esc(p)}">💬 ${esc(p)}</button>`)
            .join('')}
        </div>
      </div>
      ${jobsSection}
      <h2 class="fm-group">隐私与安全</h2>
      ${renderPrivacySection()}
      <div class="fm-sect dev-logs-toggle-sect">
        <div class="fm-rule fm-pair">
          <span>近期操作记录（${state.logs.length} 条）</span>
          <button type="button" class="fm-btn" data-dev-act="logs-toggle">${state.logsExpanded ? '收起' : '展开查看'}</button>
        </div>
        ${logsHtml}
      </div>
    `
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

    // Local Tauri controls (no tray hunting!)
    if (act === 'local-screen-toggle' && tauriInvoke) {
      const enabled = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        state.localRemote = await tauriInvoke('set_remote_screen_enabled', { enabled })
        state.notice = enabled ? '已开启「允许看屏幕」' : '已关闭「允许看屏幕」（同时暂停了操控）'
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
        state.notice = enabled ? '已开启「允许操作电脑」（按 Ctrl+Alt+Shift+Esc 可随时急停）' : '已关闭「允许操作电脑」'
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
        state.notice = enabled ? '已开启本地编程助手（Codex）' : '已关闭本地编程助手（Codex）'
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
        state.notice = allowed ? '已切换为「允许修改文件」模式' : '已切换为「仅查看分析（安全）」模式'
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
        state.notice = '工作文件夹列表已更新并同步给 Famila'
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

    // Try-it prompt chip
    if (act === 'try-prompt') {
      const prompt = btn.dataset.prompt || ''
      if (!prompt) return
      window.dispatchEvent(new CustomEvent('famila-fill-prompt', { detail: { text: prompt } }))
      const navChat = document.querySelector('[data-nav="chat"]')
      if (navChat) {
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
        state.notice = '已发出停止指令，任务正在退出'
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
      root.querySelector('.dev-rename-input')?.focus()
      return
    }
    if (act === 'rename-cancel') {
      state.editingDeviceId = null
      render()
      return
    }
    if (act === 'rename-save') {
      const id = btn.dataset.id
      const nextName = String(root.querySelector('.dev-rename-input')?.value || '').trim()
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
        state.notice = allowRemoteView ? '已恢复该设备的看屏权限' : '已暂停该设备的看屏权限'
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
        state.notice = allowRemoteControl ? '已允许云端操控该设备' : '已暂停云端操控该设备'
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
        state.notice = allowLocalCodex ? '已恢复该设备的编程助手权限' : '已暂停该设备的编程助手权限'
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
      await savePrivacyLists(nextApps, state.privacy.titleKeywords || [], `已将「${val}」加入隐私保护`)
      return
    }
    if (act === 'privacy-del-app') {
      const val = btn.dataset.val || ''
      const nextApps = (state.privacy.apps || []).filter((x) => x !== val)
      await savePrivacyLists(nextApps, state.privacy.titleKeywords || [], `已从隐私保护移除「${val}」`)
      return
    }
    if (act === 'privacy-add-kw') {
      const val = String(byId('dev-add-kw-input')?.value || '').trim()
      if (!val) return
      const nextKw = Array.from(new Set([...(state.privacy.titleKeywords || []), val]))
      await savePrivacyLists(state.privacy.apps || [], nextKw, `已添加隐私关键词「${val}」`)
      return
    }
    if (act === 'privacy-del-kw') {
      const val = btn.dataset.val || ''
      const nextKw = (state.privacy.titleKeywords || []).filter((x) => x !== val)
      await savePrivacyLists(state.privacy.apps || [], nextKw, `已移除隐私关键词「${val}」`)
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
            <div class="dev-live-mask-ico">🛡</div>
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
          <button type="button" class="dev-live-tab${cur.controlMode ? ' is-on' : ''}" data-live-act="toggle-mode">${cur.controlMode ? '🖱 控制中' : '👁 仅观看'}</button>
          <button type="button" class="dev-live-tab" data-live-act="panel-type">⌨ 打字</button>
          <button type="button" class="dev-live-tab" data-live-act="panel-actions">⚡ 常用操作</button>
          <button type="button" class="dev-live-tab" data-live-act="zoom">🔍 放大</button>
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

    // Mobile long-press -> right click (0.5s hold without moving)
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
          modeBtn.textContent = state.live.controlMode ? '🖱 控制中' : '👁 仅观看'
          modeBtn.classList.toggle('is-on', state.live.controlMode)
          hintEl.textContent = state.live.controlMode ? '已进入控制模式：直接点击画面、打字或用下方常用操作' : '已切回仅观看模式（不会误触电脑）'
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
          zoomBtn.textContent = state.live.zoomed ? '🔍 还原' : '🔍 放大'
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
          modeBtn.textContent = '👁 仅观看'
          modeBtn.classList.remove('is-on')
        }
        appEl.textContent = st.activeApp ? `正在显示：${st.activeApp}` : '实时连接中'
        maskEl.hidden = !st.blocked
      } catch {}
    }, 2500)
  }

  // Live-sync in-page switches if user toggles via tray or emergency hotkey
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
