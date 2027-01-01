/* global fetch */
;(() => {
  const ICONS = {
    monitor:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="13" rx="2.5"/><path d="M8 21h8M12 17v4"/></svg>',
    laptop:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/></svg>',
    grid:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.8"/></svg>',
    shield:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6.2v5.4c0 4.9 3.2 8.7 7.5 9.9 4.3-1.2 7.5-5 7.5-9.9V6.2L12 3Z"/><path d="m9.2 12.2 2 2 3.8-4.2"/></svg>',
    clock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
    chat:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.1A8.5 8.5 0 1 1 21 12Z"/></svg>',
    more:
      '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="6" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="18" cy="12" r="1.75"/></svg>',
    chevron:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4.2l2 2.4H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>',
    eye:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>',
    cursor:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m5 4 6.5 16 2.6-6.1L20 11.2 5 4Z"/></svg>',
    code:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    spark:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/></svg>',
    lock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/></svg>',
    play:
      '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.6v12.8c0 1 1.1 1.6 1.9 1.1l10-6.4c.8-.5.8-1.7 0-2.2l-10-6.4C9.1 4 8 4.6 8 5.6Z"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    trash:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    search:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>',
    list:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/></svg>',
    refresh:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>',
    sliders:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="7" x2="20" y2="7"/><circle cx="9" cy="7" r="2.2" fill="currentColor"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="15" cy="17" r="2.2" fill="currentColor"/></svg>',
    back:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
    signal:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.2 19.1 19.1"/></svg>',
    bolt:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>'
  }

  // Crisp inline SVG OS artwork mimicking Screens 5's iconic connection tiles
  function osArtworkSvg(platform) {
    const p = String(platform || '').toLowerCase()
    if (p.includes('win')) {
      return `
        <svg class="dv-s5-art" viewBox="0 0 320 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <linearGradient id="winBg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#e3f1ff"/>
              <stop offset="52%" stop-color="#c3dfff"/>
              <stop offset="100%" stop-color="#96c4ff"/>
            </linearGradient>
            <linearGradient id="winPetal1" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#4ea1ff"/>
              <stop offset="55%" stop-color="#1966f5"/>
              <stop offset="100%" stop-color="#0b3ab5"/>
            </linearGradient>
            <linearGradient id="winPetal2" x1="1" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#76c4ff"/>
              <stop offset="60%" stop-color="#2576ff"/>
              <stop offset="100%" stop-color="#1247cf"/>
            </linearGradient>
            <linearGradient id="winPetal3" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stop-color="#103aa6"/>
              <stop offset="60%" stop-color="#2a7fff"/>
              <stop offset="100%" stop-color="#79c8ff"/>
            </linearGradient>
          </defs>
          <rect width="320" height="240" fill="url(#winBg)"/>
          <path d="M168 38 C236 22, 278 72, 250 132 C226 184, 152 192, 118 148 C96 118, 112 52, 168 38 Z" fill="url(#winPetal1)" opacity="0.92"/>
          <path d="M138 66 C198 34, 260 66, 242 128 C226 182, 164 210, 108 182 C62 158, 76 100, 138 66 Z" fill="url(#winPetal2)" opacity="0.88"/>
          <path d="M174 88 C228 74, 268 118, 236 168 C206 214, 132 216, 98 176 C70 144, 120 102, 174 88 Z" fill="url(#winPetal3)" opacity="0.9"/>
          <path d="M148 116 C188 94, 224 126, 200 162 C176 196, 122 192, 114 156 C108 132, 124 128, 148 116 Z" fill="#6cc0ff" opacity="0.62"/>
        </svg>
      `
    }
    if (p.includes('mac') || p.includes('darwin')) {
      return `
        <svg class="dv-s5-art" viewBox="0 0 320 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <linearGradient id="macSky" x1="0" y1="0" x2="0.8" y2="1">
              <stop offset="0%" stop-color="#87d7ff"/>
              <stop offset="50%" stop-color="#3094f7"/>
              <stop offset="100%" stop-color="#0b3fa8"/>
            </linearGradient>
            <linearGradient id="macWave1" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#a8ecff" stop-opacity="0.92"/>
              <stop offset="55%" stop-color="#38a2ff" stop-opacity="0.9"/>
              <stop offset="100%" stop-color="#1152cc" stop-opacity="0.96"/>
            </linearGradient>
            <linearGradient id="macWave2" x1="1" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#1e6ce6"/>
              <stop offset="65%" stop-color="#0e3c9c"/>
              <stop offset="100%" stop-color="#082468"/>
            </linearGradient>
          </defs>
          <rect width="320" height="240" fill="url(#macSky)"/>
          <path d="M-20 130 C52 72, 138 158, 224 92 C272 56, 304 68, 340 94 L340 250 L-20 250 Z" fill="url(#macWave1)"/>
          <path d="M-20 166 C66 118, 152 198, 246 132 C288 102, 314 114, 340 134 L340 250 L-20 250 Z" fill="url(#macWave2)" opacity="0.88"/>
        </svg>
      `
    }
    return `
      <svg class="dv-s5-art" viewBox="0 0 320 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="linBg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#9d174d"/>
            <stop offset="55%" stop-color="#5b21b6"/>
            <stop offset="100%" stop-color="#1e1b4b"/>
          </linearGradient>
        </defs>
        <rect width="320" height="240" fill="url(#linBg)"/>
        <circle cx="220" cy="80" r="95" fill="#ec4899" opacity="0.32"/>
        <circle cx="95" cy="175" r="85" fill="#6366f1" opacity="0.36"/>
      </svg>
    `
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
  }

  function formatStamp(ms) {
    if (!ms) return '尚未连接'
    const d = new Date(ms)
    const pad = (n) => String(n).padStart(2, '0')
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  function formatAgo(ms) {
    if (!ms) return '尚未连接'
    const diff = Date.now() - Number(ms)
    if (diff < 60000) return '刚刚在线'
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
    return formatStamp(ms)
  }

  function platformLabel(platform) {
    const p = String(platform || '').toLowerCase()
    if (p.includes('mac') || p.includes('darwin')) return 'Mac'
    if (p.includes('win')) return 'Windows'
    return platform || '电脑'
  }

  function humanAppName(app) {
    const raw = String(app || '').trim()
    if (!raw) return '桌面'
    return raw.replace(/\.exe$/i, '')
  }

  function statusLabel(status) {
    switch (status) {
      case 'captured': return { text: '已看屏', tone: 'ok' }
      case 'live_start': return { text: '实时画面', tone: 'ok' }
      case 'live_blocked': return { text: '隐私遮蔽', tone: 'warn' }
      case 'control_ok': return { text: '远程操控', tone: 'ok' }
      case 'control_denied': return { text: '已拦截', tone: 'warn' }
      case 'control_blocked': return { text: '隐私拦截', tone: 'warn' }
      case 'control_failed': return { text: '操作失败', tone: 'err' }
      case 'blocked_privacy': return { text: '隐私保护', tone: 'warn' }
      case 'denied': return { text: '未授权', tone: 'warn' }
      case 'timeout': return { text: '超时', tone: 'err' }
      case 'failed': return { text: '失败', tone: 'err' }
      default: return { text: status || '记录', tone: 'muted' }
    }
  }

  function tauriInvoke(cmd, args) {
    const core = window.__TAURI__?.core
    if (!core || typeof core.invoke !== 'function') return null
    return core.invoke(cmd, args)
  }

  function isDesktopShell() {
    return Boolean(window.__TAURI__?.core && typeof window.__TAURI__.core.invoke === 'function')
  }

  function jumpToChatWithPrompt(promptText) {
    const text = String(promptText || '').trim()
    if (text) {
      try {
        sessionStorage.setItem('famila_pending_prompt', text)
      } catch {}
    }
    const chatNav = document.querySelector('[data-nav="chat"], a[href="/"]')
    if (chatNav) {
      chatNav.click()
      if (text) {
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('famila-fill-prompt', { detail: { text } }))
        }, 120)
      }
    } else {
      window.location.href = '/'
    }
  }

  window.mountDevices = async function mountDevices(container, headers = {}) {
    if (!container) return

    if (typeof container.__dvCleanup === 'function') {
      try { container.__dvCleanup() } catch {}
    }

    let cachedSelfId = ''
    let cachedSelfName = ''
    let cachedSelfPlatform = ''
    if (isDesktopShell()) {
      try {
        cachedSelfId = localStorage.getItem('famila_self_device_id') || ''
        cachedSelfName = localStorage.getItem('famila_self_device_name') || ''
        cachedSelfPlatform = localStorage.getItem('famila_self_platform') || ''
      } catch {}
    }

    const desktopMq = window.matchMedia('(min-width: 900px)')

    let state = {
      loading: true,
      error: '',
      notice: '',
      devices: [],
      privacy: null,
      logs: [],
      codexWorkspaces: [],
      codexJobs: [],
      localStatus: null,
      localDeviceId: cachedSelfId,
      localError: '',
      deskSection: 'all', // 'all' | 'online' | 'local' | 'privacy' | 'logs'
      deskView: 'grid', // 'grid' | 'list'
      deskQuery: ''
    }

    let activeSheetEl = null
    let destroyed = false

    const api = async (path, method = 'GET', body) => {
      const r = await fetch(path, {
        method,
        headers: body !== undefined ? { ...headers, 'content-type': 'application/json' } : headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        signal: AbortSignal.timeout(12000)
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(data?.error || `请求失败 (${r.status})`)
      return data
    }

    const showToast = (msg, isErr = false) => {
      state.notice = isErr ? '' : msg
      state.error = isErr ? msg : ''
      renderToast()
      if (msg) {
        clearTimeout(showToast._t)
        showToast._t = setTimeout(() => {
          state.notice = ''
          state.error = ''
          renderToast()
        }, 3200)
      }
    }

    const renderToast = () => {
      const slot = container.querySelector('.dv-toast-slot')
      if (!slot) return
      if (state.error) {
        slot.innerHTML = `<div class="dv-toast is-err">${escapeHtml(state.error)}</div>`
      } else if (state.notice) {
        slot.innerHTML = `<div class="dv-toast is-ok">${escapeHtml(state.notice)}</div>`
      } else {
        slot.innerHTML = ''
      }
    }

    const loadLocal = async () => {
      if (!isDesktopShell()) return
      try {
        const [stRes, cxRes] = await Promise.allSettled([
          tauriInvoke('get_remote_screen_status'),
          tauriInvoke('get_local_codex_status')
        ])
        const st = stRes.status === 'fulfilled' ? stRes.value : null
        const cx = cxRes.status === 'fulfilled' ? cxRes.value : null
        if (st && typeof st === 'object') {
          state.localDeviceId = String(st.deviceId || state.localDeviceId || '')
          state.localError = ''
          if (state.localDeviceId) {
            try {
              localStorage.setItem('famila_self_device_id', state.localDeviceId)
              if (st.deviceName) localStorage.setItem('famila_self_device_name', String(st.deviceName))
              if (st.platform) localStorage.setItem('famila_self_platform', String(st.platform))
            } catch {}
          }
          state.localStatus = {
            ...st,
            allowLocalCodex: Boolean(cx?.enabled),
            codexMode: cx?.writeAllowed ? 'read_write' : 'read_only',
            codexWorkspaces: Array.isArray(cx?.workspaces) ? cx.workspaces : [],
            codexAvailable: cx?.codexAvailable !== false
          }
        } else if (stRes.status === 'rejected') {
          state.localError = String(stRes.reason?.message || stRes.reason || '本机桌面权限服务暂不可用')
        }
      } catch (e) {
        state.localError = String(e?.message || e || '')
      }
    }

    const load = async (silent = false) => {
      if (!silent) {
        state.loading = true
        render()
      }
      const navRefresh = document.getElementById('dv-nav-refresh')
      if (navRefresh) navRefresh.classList.add('is-spinning')
      try {
        const [data] = await Promise.all([api('/api/devices'), loadLocal()])
        state.devices = Array.isArray(data.devices) ? data.devices : []
        state.devices.sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)))
        state.privacy = data.privacy || null
        state.logs = Array.isArray(data.logs) ? data.logs : []
        state.codexWorkspaces = Array.isArray(data.codexWorkspaces) ? data.codexWorkspaces : []
        state.codexJobs = Array.isArray(data.codexJobs) ? data.codexJobs : []
        state.error = ''
      } catch (e) {
        state.error = e?.message || '无法加载远端设备信息'
      } finally {
        state.loading = false
        if (navRefresh) setTimeout(() => navRefresh.classList.remove('is-spinning'), 320)
        if (!destroyed) render()
      }
    }

    const closeSheet = () => {
      if (!activeSheetEl) return
      const el = activeSheetEl
      activeSheetEl = null
      el.classList.remove('is-open')
      setTimeout(() => el.remove(), 220)
    }

    const openSheet = ({ title, subtitle = '', bodyHtml, onBind }) => {
      closeSheet()
      const wrap = document.createElement('div')
      wrap.className = 'dv-sheet-backdrop'
      wrap.innerHTML = `
        <div class="dv-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
          <div class="dv-sheet-grab"><span></span></div>
          <div class="dv-sheet-head">
            <div class="dv-sheet-titles">
              <h3>${escapeHtml(title)}</h3>
              ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
            </div>
            <button type="button" class="dv-sheet-close" aria-label="关闭">${ICONS.close}</button>
          </div>
          <div class="dv-sheet-body">${bodyHtml}</div>
        </div>
      `
      document.body.appendChild(wrap)
      activeSheetEl = wrap
      requestAnimationFrame(() => wrap.classList.add('is-open'))
      wrap.addEventListener('click', (e) => {
        if (e.target === wrap) closeSheet()
      })
      wrap.querySelector('.dv-sheet-close')?.addEventListener('click', closeSheet)
      if (typeof onBind === 'function') onBind(wrap.querySelector('.dv-sheet'), closeSheet)
    }

    const isSelfDevice = (dev) => {
      if (!dev) return false
      if (state.localDeviceId && dev.id === state.localDeviceId) return true
      if (isDesktopShell()) {
        const selfName = state.localStatus?.deviceName || cachedSelfName
        const selfPlat = state.localStatus?.platform || cachedSelfPlatform
        if (
          selfName &&
          dev.name === selfName &&
          (!selfPlat || String(dev.platform || '').toLowerCase() === String(selfPlat).toLowerCase())
        ) {
          return true
        }
      }
      return false
    }

    // ─── Screens 5 Style Manual-Connect Screen Session View (WebCodecs H.264 + Adaptive Buffer) ───
    // IMPORTANT: Never auto-connects on open; stream starts ONLY when user taps 「开始连接」!
    const openScreenStage = (dev) => {
      if (!dev) return
      if (isSelfDevice(dev)) {
        openDeviceMenuSheet(dev)
        return
      }
      const existing = document.querySelector('.dev-live-modal')
      if (existing) existing.remove()

      const online = Boolean(dev.online)
      const viewOn = Boolean(dev.effectiveViewEnabled)
      const ctrlAllowed = Boolean(dev.effectiveControlEnabled)
      const codexOn = Boolean(dev.effectiveCodexEnabled)
      const devWs = state.codexWorkspaces.filter((w) => w.deviceId === dev.id)
      const canConnect = online && viewOn
      const supportsWebCodecs = typeof window.VideoDecoder === 'function' && typeof window.EncodedVideoChunk === 'function'

      const QUALITY_PRESETS = {
        smooth: { label: '流畅', desc: '720p', fps: 30, maxDim: 1280, bitrateKbps: 1800, mjpegFps: 7, mjpegDim: 1120, mjpegQ: 62 },
        hd: { label: '高清', desc: '1080p', fps: 25, maxDim: 1920, bitrateKbps: 3200, mjpegFps: 5, mjpegDim: 1440, mjpegQ: 76 },
        native: { label: '原画', desc: '2K', fps: 20, maxDim: 2560, bitrateKbps: 4800, mjpegFps: 4, mjpegDim: 1600, mjpegQ: 82 }
      }
      const QUALITY_ORDER = ['hd', 'native', 'smooth']
      let qualityTier = 'hd'
      let smoothBufferMode = true // true = 220ms smooth cushion, false = 80ms low-latency control
      let monitors = []
      let monitorIndex = 0
      let zoomed = false
      let drawerMode = ''
      let sessionId = ''
      let connected = false
      let connecting = false
      let closed = false
      let statusTimer = null
      let pingTimer = null
      let fallbackTimer = null
      let ws = null
      let decoder = null
      let decoderConfigured = false
      let decoderW = 0
      let decoderH = 0
      let waitingForKey = true
      let gotFirstH264 = false
      let usingMjpegFallback = false
      let lastTapAt = 0
      let pressTimer = null
      let longPressFired = false
      let interactionBoostUntil = 0

      // Adaptive Jitter Buffer state
      const decodedQueue = []
      let rafId = 0
      let clockOffsetMs = null
      let renderedFrames = 0
      let fpsWindowCount = 0
      let fpsWindowStart = performance.now()
      let currentFps = 0
      let currentAppName = humanAppName(dev.activeApp)

      const overlay = document.createElement('div')
      overlay.className = 'dev-live-modal dv-s5-session is-preconnect'
      overlay.innerHTML = `
        <div class="dev-live-bar">
          <div class="dev-live-title">
            <span class="dev-live-dot ${online ? 'is-ready' : 'is-off'}">●</span>
            <strong>${escapeHtml(dev.name)}</strong>
            <span class="dev-live-app">${online ? '未连接' : '离线'}</span>
          </div>
          <div class="dev-live-bar-acts">
            <button type="button" class="dev-live-btn" data-live="monitor" hidden>屏 1/2</button>
            <button type="button" class="dev-live-btn" data-live="bufmode" hidden>流畅缓冲</button>
            <button type="button" class="dev-live-btn" data-live="zoom" hidden>2×</button>
            <button type="button" class="dev-live-btn is-accent" data-live="quality" title="当前：高清 (1080p) · 点击切换 高清/原画/流畅">高清</button>
            <button type="button" class="dev-live-btn dev-live-close" data-live="close">关闭</button>
          </div>
        </div>

        <div class="dev-live-stage">
          <canvas class="dev-live-canvas" hidden></canvas>
          <img class="dev-live-img" alt="实时电脑画面" draggable="false" hidden />

          <!-- Manual Connect Gate (Default view until user clicks 开始连接!) -->
          <div class="dv-s5-connect-gate">
            <div class="dv-s5-gate-preview">
              ${osArtworkSvg(dev.platform)}
              <div class="dv-s5-gate-scrim"></div>
              <div class="dv-s5-gate-badge">
                <span class="${online ? 'dv-dot-live' : 'dv-dot-off'}"></span>
                <span>${online ? (dev.activeApp ? humanAppName(dev.activeApp) : '在线就绪') : '设备离线'}</span>
              </div>
              <div class="dv-s5-gate-label">
                <strong>${escapeHtml(dev.name)}</strong>
                <span>${escapeHtml(platformLabel(dev.platform))} · v${escapeHtml(dev.appVersion || '—')}</span>
              </div>
            </div>

            <div class="dv-s5-gate-panel">
              <div class="dv-s5-gate-head-pc">
                <strong>${escapeHtml(dev.name)}</strong>
                <span>${escapeHtml(platformLabel(dev.platform))} · v${escapeHtml(dev.appVersion || '—')}</span>
              </div>

              <div class="dv-s5-gate-caps">
                <span class="dv-s5-cap ${viewOn ? 'is-ok' : ''}">${viewOn ? '看屏已开' : '看屏未开'}</span>
                <span class="dv-s5-cap ${ctrlAllowed ? 'is-ok' : 'is-warn'}">${ctrlAllowed ? '可远程操控' : '仅观看（操控需电脑开启）'}</span>
                ${codexOn ? `<span class="dv-s5-cap is-purple">编程${dev.codexMode === 'read_write' ? '可写' : '只读'}${devWs.length ? ` · ${escapeHtml(devWs[0].alias)}` : ''}</span>` : ''}
              </div>

              ${canConnect ? `
                <div class="dv-s5-mode-pick" role="group" aria-label="画面流畅模式">
                  <button type="button" class="dv-s5-mode-btn is-active" data-gate-mode="smooth">
                    <strong>流畅优先</strong>
                    <span>220ms 缓冲 · 30fps 直播感</span>
                  </button>
                  <button type="button" class="dv-s5-mode-btn" data-gate-mode="lowlat">
                    <strong>低延迟操控</strong>
                    <span>80ms 缓冲 · 点击跟手</span>
                  </button>
                </div>
                <button type="button" class="dv-s5-connect-btn" data-live="connect">
                  <span class="dv-s5-btn-ico">${ICONS.play}</span>
                  <span>开始连接</span>
                </button>
                <p class="dv-s5-gate-tip">仅在你点击「开始连接」后才会传输画面（H.264 视频流），退出即断开。</p>
              ` : `
                <button type="button" class="dv-s5-connect-btn is-disabled" disabled>
                  <span>${!online ? '设备当前离线，无法连接' : '需先在电脑端打开「允许看屏」'}</span>
                </button>
                <p class="dv-s5-gate-tip">${!online ? `上次在线：${escapeHtml(formatStamp(dev.lastSeenAt))}。请在电脑上打开 Famila 桌面端。` : '请在电脑的 Famila → 远端设备里打开「允许看屏」。'}</p>
              `}
            </div>
          </div>

          <div class="dev-live-mask" hidden>
            <div class="dev-live-mask-card">
              <div class="dev-live-mask-ico">${ICONS.shield}</div>
              <strong>已自动遮蔽敏感画面</strong>
              <p class="dev-live-mask-reason">当前处于隐私保护窗口</p>
            </div>
          </div>
        </div>

        <div class="dev-live-dock" hidden>
          <div class="dev-live-hint">${ctrlAllowed ? '轻点画面=左键 · 长按=右键 · 双击=打开' : '当前为只读观看 · 如需操控请在电脑上打开「允许远程操控」'}</div>
          ${ctrlAllowed ? `
          <div class="dev-live-drawer" data-drawer="type" hidden>
            <form class="dev-live-type-form">
              <input type="text" class="dev-live-input" placeholder="输入中文、英文或命令发送给电脑…" />
              <button type="submit" class="dev-live-btn is-accent">发送</button>
            </form>
          </div>
          <div class="dev-live-drawer" data-drawer="keys" hidden>
            <div class="dev-live-keys">
              <button type="button" class="dev-live-chip" data-hotkey="enter">回车</button>
              <button type="button" class="dev-live-chip" data-hotkey="escape">Esc</button>
              <button type="button" class="dev-live-chip" data-hotkey="backspace">退格</button>
              <button type="button" class="dev-live-chip" data-hotkey="ctrl+c">复制</button>
              <button type="button" class="dev-live-chip" data-hotkey="ctrl+v">粘贴</button>
              <button type="button" class="dev-live-chip" data-hotkey="ctrl+z">撤销</button>
              <button type="button" class="dev-live-chip" data-hotkey="alt+tab">切窗口</button>
              <button type="button" class="dev-live-chip" data-hotkey="win+d">回桌面</button>
              <button type="button" class="dev-live-chip" data-scroll="up">上滚</button>
              <button type="button" class="dev-live-chip" data-scroll="down">下滚</button>
            </div>
          </div>
          <div class="dev-live-nav">
            <button type="button" class="dev-live-tab" data-tab="type">打字输入</button>
            <button type="button" class="dev-live-tab" data-tab="keys">常用按键</button>
            <button type="button" class="dev-live-tab" data-scroll="up">上滚</button>
            <button type="button" class="dev-live-tab" data-scroll="down">下滚</button>
          </div>` : ''}
        </div>
      `
      document.body.appendChild(overlay)

      const stage = overlay.querySelector('.dev-live-stage')
      const canvas = overlay.querySelector('.dev-live-canvas')
      const ctx = canvas?.getContext('2d', { alpha: false, desynchronized: true })
      const img = overlay.querySelector('.dev-live-img')
      const gate = overlay.querySelector('.dv-s5-connect-gate')
      const dock = overlay.querySelector('.dev-live-dock')
      const appLabel = overlay.querySelector('.dev-live-app')
      const liveDot = overlay.querySelector('.dev-live-dot')
      const mask = overlay.querySelector('.dev-live-mask')
      const maskReason = overlay.querySelector('.dev-live-mask-reason')
      const hint = overlay.querySelector('.dev-live-hint')
      const qualityBtn = overlay.querySelector('[data-live="quality"]')
      const monBtn = overlay.querySelector('[data-live="monitor"]')
      const bufBtn = overlay.querySelector('[data-live="bufmode"]')
      const zoomBtn = overlay.querySelector('[data-live="zoom"]')

      let monitorSwitchLockUntil = 0
      const syncMonitorBtn = () => {
        if (!monBtn) return
        const shouldShow = monitors.length > 1 && connected && !usingMjpegFallback
        if (monBtn.hidden !== !shouldShow) monBtn.hidden = !shouldShow
        if (shouldShow) {
          const cur = monitors[monitorIndex]
          const nextText = cur ? `屏 ${monitorIndex + 1}/${monitors.length}` : `屏 ${monitorIndex + 1}`
          const nextTitle = cur ? `${cur.name} (${cur.width}×${cur.height}) · 点此切换屏幕` : '切换显示器'
          if (monBtn.textContent !== nextText) monBtn.textContent = nextText
          if (monBtn.title !== nextTitle) monBtn.title = nextTitle
        }
      }
      const connectBtn = overlay.querySelector('[data-live="connect"]')
      const closeBtn = overlay.querySelector('[data-live="close"]')

      const fitCanvasToStage = () => {
        if (!canvas || !stage || canvas.hidden || !canvas.width || !canvas.height) return
        if (zoomed) {
          canvas.style.width = ''
          canvas.style.height = ''
          return
        }
        const availW = Math.max(120, stage.clientWidth - 20)
        const availH = Math.max(120, stage.clientHeight - 20)
        const scale = Math.min(availW / canvas.width, availH / canvas.height)
        canvas.style.width = `${Math.max(1, Math.floor(canvas.width * scale))}px`
        canvas.style.height = `${Math.max(1, Math.floor(canvas.height * scale))}px`
      }

      const activeSurface = () => (canvas && !canvas.hidden ? canvas : img)

      const updateHeaderStatus = () => {
        if (!appLabel || !connected) return
        let nextText = currentAppName || 'H.264 已连接'
        if (usingMjpegFallback) {
          nextText = `${currentAppName} · 兼容模式`
        } else if (currentFps > 0) {
          nextText = `${currentAppName} · ${currentFps}fps`
        }
        if (appLabel.textContent !== nextText) appLabel.textContent = nextText
      }

      const flushDecodedQueue = () => {
        while (decodedQueue.length) {
          const item = decodedQueue.shift()
          try { item?.frame?.close() } catch {}
        }
        clockOffsetMs = null
      }

      const parseSpsCodec = (bytes) => {
        for (let i = 0; i + 7 < bytes.length; i++) {
          let nalStart = -1
          if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
            nalStart = i + 3
          } else if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 1) {
            nalStart = i + 4
          }
          if (nalStart > 0 && nalStart + 3 < bytes.length) {
            if ((bytes[nalStart] & 0x1f) === 7) {
              const hex = (n) => n.toString(16).padStart(2, '0')
              return `avc1.${hex(bytes[nalStart + 1])}${hex(bytes[nalStart + 2])}${hex(bytes[nalStart + 3])}`
            }
          }
        }
        return 'avc1.42e01f'
      }

      const renderLoop = () => {
        if (closed) return
        rafId = requestAnimationFrame(renderLoop)
        if (!decodedQueue.length || !ctx || !canvas) return

        const now = performance.now()
        const inBoost = now < interactionBoostUntil
        const targetBufMs = smoothBufferMode ? (inBoost ? 105 : 220) : 75

        // Render very first frame immediately so there is zero startup wait
        if (renderedFrames === 0) {
          const first = decodedQueue.shift()
          if (first) {
            if (canvas.width !== first.frame.displayWidth || canvas.height !== first.frame.displayHeight) {
              canvas.width = first.frame.displayWidth
              canvas.height = first.frame.displayHeight
              fitCanvasToStage()
            }
            ctx.drawImage(first.frame, 0, 0)
            first.frame.close()
            renderedFrames += 1
            clockOffsetMs = (now + targetBufMs) - (first.tsUs / 1000)
          }
          return
        }

        // Prevent runaway buffer lag after backgrounding or transient stalls
        while (decodedQueue.length > 20) {
          const stale = decodedQueue.shift()
          try { stale?.frame?.close() } catch {}
          clockOffsetMs = null
        }

        if (clockOffsetMs === null) {
          const head = decodedQueue[0]
          clockOffsetMs = (now + targetBufMs) - (head.tsUs / 1000)
        } else {
          // Gently track arrival clock so targetBufMs cushion absorbs all cross-region jitter
          const tail = decodedQueue[decodedQueue.length - 1]
          const idealOffset = (now + targetBufMs) - (tail.tsUs / 1000)
          clockOffsetMs += (idealOffset - clockOffsetMs) * 0.04
        }

        const playheadMs = now - clockOffsetMs
        let toDraw = null
        while (decodedQueue.length && (decodedQueue[0].tsUs / 1000) <= playheadMs) {
          if (toDraw) {
            try { toDraw.frame.close() } catch {}
          }
          toDraw = decodedQueue.shift()
        }

        if (toDraw) {
          if (canvas.width !== toDraw.frame.displayWidth || canvas.height !== toDraw.frame.displayHeight) {
            canvas.width = toDraw.frame.displayWidth
            canvas.height = toDraw.frame.displayHeight
            fitCanvasToStage()
          }
          ctx.drawImage(toDraw.frame, 0, 0)
          toDraw.frame.close()
          renderedFrames += 1
          fpsWindowCount += 1
          if (now - fpsWindowStart >= 1000) {
            currentFps = Math.round((fpsWindowCount * 1000) / (now - fpsWindowStart))
            fpsWindowCount = 0
            fpsWindowStart = now
            updateHeaderStatus()
          }
        }
      }

      const ensureDecoder = (w, h, annexBBytes) => {
        if (!supportsWebCodecs) return false
        if (decoder && decoderConfigured && decoder.state === 'configured' && decoderW === w && decoderH === h) {
          return true
        }
        try {
          if (decoder) {
            try { decoder.close() } catch {}
          }
          flushDecodedQueue()
          const codec = parseSpsCodec(annexBBytes)
          decoder = new window.VideoDecoder({
            output: (frame) => {
              if (closed) {
                try { frame.close() } catch {}
                return
              }
              decodedQueue.push({ frame, recvAt: performance.now(), tsUs: frame.timestamp })
            },
            error: () => {
              decoderConfigured = false
              waitingForKey = true
              try { ws?.send(JSON.stringify({ type: 'idr' })) } catch {}
            }
          })
          decoder.configure({
            codec,
            codedWidth: w,
            codedHeight: h,
            hardwareAcceleration: 'prefer-hardware',
            optimizeForLatency: true
          })
          decoderConfigured = true
          decoderW = w
          decoderH = h
          return true
        } catch {
          decoderConfigured = false
          return false
        }
      }

      const switchToMjpegFallback = () => {
        if (closed || usingMjpegFallback || !sessionId) return
        usingMjpegFallback = true
        if (ws) { try { ws.close() } catch {}; ws = null }
        if (canvas) canvas.hidden = true
        if (img) {
          img.hidden = false
          img.src = `/api/devices/${encodeURIComponent(dev.id)}/live/stream?sessionId=${encodeURIComponent(sessionId)}&_t=${Date.now()}`
        }
        if (bufBtn) bufBtn.hidden = true
        updateHeaderStatus()
        if (statusTimer) clearInterval(statusTimer)
        statusTimer = setInterval(async () => {
          if (closed || !sessionId) return
          try {
            const st = await api(`/api/devices/${encodeURIComponent(dev.id)}/live/status?sessionId=${encodeURIComponent(sessionId)}`)
            if (!st.active) {
              if (appLabel) appLabel.textContent = '画面已断开'
              return
            }
            currentAppName = humanAppName(st.activeApp)
            updateHeaderStatus()
            if (mask) {
              mask.hidden = !st.blocked
              if (st.blocked && maskReason) maskReason.textContent = st.blockedReason || '当前处于隐私保护窗口'
            }
          } catch {}
        }, 1600)
      }

      const spawnRipple = (clientX, clientY, isRight = false) => {
        const sr = stage.getBoundingClientRect()
        const dot = document.createElement('span')
        dot.className = 'dev-live-ripple' + (isRight ? ' is-right' : '')
        dot.style.left = `${clientX - sr.left + stage.scrollLeft}px`
        dot.style.top = `${clientY - sr.top + stage.scrollTop}px`
        stage.appendChild(dot)
        setTimeout(() => dot.remove(), 520)
      }

      const sendActions = async (actions, note) => {
        if (!ctrlAllowed || !connected) return
        interactionBoostUntil = performance.now() + 2500
        if (hint && note) hint.textContent = note
        try {
          await api(`/api/devices/${encodeURIComponent(dev.id)}/control`, 'POST', {
            actions,
            reason: '实时画面远程接管',
            captureAfter: false,
            monitorIndex
          })
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'idr' }))
          }
          if (hint && note) hint.textContent = `${note} · 已完成`
        } catch (err) {
          if (hint) hint.textContent = `未执行：${err?.message || '请求失败'}`
        }
      }

      const sendStreamConfig = () => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return
        const p = QUALITY_PRESETS[qualityTier] || QUALITY_PRESETS.hd
        const cfg = { type: 'config', fps: p.fps, maxDim: p.maxDim, bitrateKbps: p.bitrateKbps, monitorIndex }
        try { ws.send(JSON.stringify(cfg)) } catch {}
      }

      const startStream = async () => {
        if (closed || connecting) return
        connecting = true
        if (connectBtn) {
          connectBtn.disabled = true
          connectBtn.innerHTML = '<span>正在建立 H.264 视频通道…</span>'
        }
        if (appLabel) appLabel.textContent = '连接中…'

        const useH264 = supportsWebCodecs
        const p = QUALITY_PRESETS[qualityTier] || QUALITY_PRESETS.hd
        const opts = useH264
          ? { codec: 'h264', fps: p.fps, maxDim: p.maxDim, bitrateKbps: p.bitrateKbps, quality: p.mjpegQ, monitorIndex }
          : { codec: 'mjpeg', fps: p.mjpegFps, maxDim: p.mjpegDim, quality: p.mjpegQ, monitorIndex }

        try {
          const info = await api(`/api/devices/${encodeURIComponent(dev.id)}/live/start`, 'POST', opts)
          if (closed) {
            await fetch(`/api/devices/${encodeURIComponent(dev.id)}/live/stop`, {
              method: 'POST',
              headers: { ...headers, 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId: info.sessionId })
            }).catch(() => {})
            return
          }
          sessionId = info.sessionId
          connected = true
          connecting = false
          overlay.classList.remove('is-preconnect')
          overlay.classList.add('is-streaming')
          if (gate) gate.hidden = true
          if (dock) dock.hidden = false
          if (zoomBtn) zoomBtn.hidden = false
          if (closeBtn) closeBtn.textContent = '断开'
          if (liveDot) liveDot.classList.add('is-live')
          currentAppName = humanAppName(dev.activeApp)

          if (!useH264) {
            switchToMjpegFallback()
            return
          }

          if (bufBtn) {
            bufBtn.hidden = false
            bufBtn.textContent = smoothBufferMode ? '流畅缓冲' : '低延迟'
            bufBtn.classList.toggle('is-accent', smoothBufferMode)
          }
          if (canvas) canvas.hidden = false
          if (img) img.hidden = true
          if (!rafId) rafId = requestAnimationFrame(renderLoop)

          const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:'
          const wsUrl = `${wsProto}//${location.host}/api/devices/${encodeURIComponent(dev.id)}/live/ws?sessionId=${encodeURIComponent(sessionId)}`
          ws = new WebSocket(wsUrl)
          ws.binaryType = 'arraybuffer'

          // If remote desktop is older (< v0.2.2) and sends no H.264 frames within 9.5s, auto-fallback to MJPEG
          clearTimeout(fallbackTimer)
          fallbackTimer = setTimeout(() => {
            if (!closed && !gotFirstH264 && !usingMjpegFallback) {
              switchToMjpegFallback()
            }
          }, 9500)

          ws.onopen = () => {
            if (closed) return
            try { ws.send(JSON.stringify({ type: 'idr' })) } catch {}
            pingTimer = setInterval(() => {
              if (ws && ws.readyState === WebSocket.OPEN) {
                try { ws.send(JSON.stringify({ type: 'ping' })) } catch {}
              }
            }, 8000)
          }

          ws.onmessage = (ev) => {
            if (closed) return
            if (typeof ev.data === 'string') {
              try {
                const msg = JSON.parse(ev.data)
                if (msg.type === 'meta') {
                  currentAppName = humanAppName(msg.activeApp)
                  if (Array.isArray(msg.monitors) && msg.monitors.length) {
                    monitors = msg.monitors
                    if (Number.isFinite(msg.monitorIndex) && performance.now() >= monitorSwitchLockUntil) {
                      monitorIndex = Math.max(0, Math.min(monitors.length - 1, Number(msg.monitorIndex)))
                    }
                    syncMonitorBtn()
                  }
                  updateHeaderStatus()
                  if (mask) {
                    const nextHidden = !msg.blocked
                    if (mask.hidden !== nextHidden) mask.hidden = nextHidden
                    if (msg.blocked && maskReason) {
                      const nextReason = msg.blockedReason || '当前处于隐私保护窗口'
                      if (maskReason.textContent !== nextReason) maskReason.textContent = nextReason
                    }
                  }
                } else if (msg.type === 'ended') {
                  if (appLabel) appLabel.textContent = '画面已断开'
                }
              } catch {}
              return
            }
            const buf = new Uint8Array(ev.data)
            if (buf.byteLength <= 14 || buf[0] !== 0x01) return
            const isKey = (buf[1] & 0x01) !== 0
            const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
            const w = dv.getUint16(2, false)
            const h = dv.getUint16(4, false)
            const tsHi = dv.getUint32(6, false)
            const tsLo = dv.getUint32(10, false)
            const tsUs = tsHi * 4294967296 + tsLo
            const payload = buf.subarray(14)

            if (!gotFirstH264) {
              gotFirstH264 = true
              clearTimeout(fallbackTimer)
              updateHeaderStatus()
            }
            if (waitingForKey && !isKey) return
            if (isKey) {
              if (!ensureDecoder(w, h, payload)) {
                switchToMjpegFallback()
                return
              }
              waitingForKey = false
            }
            if (!decoder || decoder.state !== 'configured') return
            try {
              decoder.decode(new window.EncodedVideoChunk({
                type: isKey ? 'key' : 'delta',
                timestamp: tsUs,
                data: payload
              }))
            } catch {
              waitingForKey = true
              try { ws?.send(JSON.stringify({ type: 'idr' })) } catch {}
            }
          }

          ws.onclose = () => {
            if (!closed && !usingMjpegFallback && appLabel) {
              appLabel.textContent = '连接已断开'
            }
          }
          ws.onerror = () => {
            if (!closed && !gotFirstH264) switchToMjpegFallback()
          }
        } catch (err) {
          connecting = false
          if (connectBtn) {
            connectBtn.disabled = false
            connectBtn.innerHTML = `<span class="dv-s5-btn-ico">${ICONS.play}</span><span>重试连接</span>`
          }
          if (appLabel) appLabel.textContent = err?.message || '连接失败'
        }
      }

      const cleanup = async () => {
        if (closed) return
        closed = true
        if (rafId) cancelAnimationFrame(rafId)
        if (statusTimer) clearInterval(statusTimer)
        if (pingTimer) clearInterval(pingTimer)
        clearTimeout(fallbackTimer)
        if (ws) { try { ws.close() } catch {}; ws = null }
        flushDecodedQueue()
        if (decoder) { try { decoder.close() } catch {}; decoder = null }
        if (img) img.src = ''
        overlay.remove()
        if (sessionId) {
          await fetch(`/api/devices/${encodeURIComponent(dev.id)}/live/stop`, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId })
          }).catch(() => {})
        }
        window.removeEventListener('keydown', onEsc)
        window.removeEventListener('resize', fitCanvasToStage)
      }
      const onEsc = (e) => {
        if (e.key === 'Escape' && document.activeElement?.tagName !== 'INPUT') void cleanup()
      }
      window.addEventListener('keydown', onEsc)
      window.addEventListener('resize', fitCanvasToStage)

      const surfaceNorm = (clientX, clientY) => {
        const el = activeSurface()
        if (!el) return null
        const rect = el.getBoundingClientRect()
        if (!rect.width || !rect.height) return null
        return {
          x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
          y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
        }
      }

      const bindPointer = (el) => {
        if (!el) return
        el.addEventListener('pointerdown', (e) => {
          if (!ctrlAllowed || !connected || e.button === 2) return
          longPressFired = false
          clearTimeout(pressTimer)
          const cx = e.clientX
          const cy = e.clientY
          pressTimer = setTimeout(() => {
            longPressFired = true
            const p = surfaceNorm(cx, cy)
            if (!p) return
            spawnRipple(cx, cy, true)
            void sendActions([{ type: 'click', x: p.x, y: p.y, button: 'right' }], '右键点击')
          }, 520)
        })
        const cancelPress = () => clearTimeout(pressTimer)
        el.addEventListener('pointermove', cancelPress)
        el.addEventListener('pointercancel', cancelPress)
        el.addEventListener('pointerup', (e) => {
          clearTimeout(pressTimer)
          if (!ctrlAllowed || !connected || e.button === 2 || longPressFired) return
          const p = surfaceNorm(e.clientX, e.clientY)
          if (!p) return
          const now = Date.now()
          const isDouble = now - lastTapAt < 340
          lastTapAt = isDouble ? 0 : now
          spawnRipple(e.clientX, e.clientY, false)
          void sendActions(
            [{ type: isDouble ? 'double_click' : 'click', x: p.x, y: p.y, button: 'left' }],
            isDouble ? '双击画面' : '点击画面'
          )
        })
        el.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          if (!ctrlAllowed || !connected) return
          const p = surfaceNorm(e.clientX, e.clientY)
          if (!p) return
          spawnRipple(e.clientX, e.clientY, true)
          void sendActions([{ type: 'click', x: p.x, y: p.y, button: 'right' }], '右键点击')
        })
      }
      bindPointer(canvas)
      bindPointer(img)

      overlay.querySelectorAll('[data-gate-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          smoothBufferMode = btn.dataset.gateMode === 'smooth'
          overlay.querySelectorAll('[data-gate-mode]').forEach((b) => {
            b.classList.toggle('is-active', b === btn)
          })
        })
      })

      monBtn?.addEventListener('click', () => {
        if (monitors.length < 2) return
        monitorIndex = (monitorIndex + 1) % monitors.length
        monitorSwitchLockUntil = performance.now() + 900
        syncMonitorBtn()
        clockOffsetMs = null
        sendStreamConfig()
        if (hint) {
          const cur = monitors[monitorIndex]
          hint.textContent = cur ? `已切换到 ${cur.name}（${cur.width}×${cur.height}）` : `已切换到屏幕 ${monitorIndex + 1}`
        }
      })

      bufBtn?.addEventListener('click', () => {
        smoothBufferMode = !smoothBufferMode
        bufBtn.textContent = smoothBufferMode ? '流畅缓冲' : '低延迟'
        bufBtn.classList.toggle('is-accent', smoothBufferMode)
        clockOffsetMs = null
      })

      connectBtn?.addEventListener('click', () => void startStream())
      closeBtn?.addEventListener('click', () => void cleanup())
      zoomBtn?.addEventListener('click', () => {
        zoomed = !zoomed
        stage.classList.toggle('is-zoomed', zoomed)
        zoomBtn.textContent = zoomed ? '1×' : '2×'
        zoomBtn.classList.toggle('is-accent', zoomed)
        fitCanvasToStage()
      })
      qualityBtn?.addEventListener('click', () => {
        const idx = QUALITY_ORDER.indexOf(qualityTier)
        qualityTier = QUALITY_ORDER[(idx + 1) % QUALITY_ORDER.length]
        const p = QUALITY_PRESETS[qualityTier] || QUALITY_PRESETS.hd
        qualityBtn.textContent = p.label
        qualityBtn.title = `当前：${p.label} (${p.desc}) · 点击切换 高清/原画/流畅`
        qualityBtn.classList.toggle('is-accent', qualityTier !== 'smooth')
        if (hint) hint.textContent = `已切换至 ${p.label}（${p.desc}）`
        if (connected) {
          if (ws && ws.readyState === WebSocket.OPEN && !usingMjpegFallback) {
            clockOffsetMs = null
            sendStreamConfig()
          } else {
            void startStream()
          }
        }
      })

      const typeForm = overlay.querySelector('.dev-live-type-form')
      if (typeForm) {
        typeForm.addEventListener('submit', (e) => {
          e.preventDefault()
          const input = typeForm.querySelector('.dev-live-input')
          const val = String(input?.value || '')
          if (!val) return
          input.value = ''
          void sendActions([{ type: 'type_text', text: val }], `输入「${val.slice(0, 12)}」`)
        })
      }

      overlay.querySelectorAll('[data-tab]').forEach((tab) => {
        tab.addEventListener('click', () => {
          const target = tab.dataset.tab
          drawerMode = drawerMode === target ? '' : target
          overlay.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('is-on', b.dataset.tab === drawerMode))
          overlay.querySelectorAll('[data-drawer]').forEach((d) => {
            d.hidden = d.dataset.drawer !== drawerMode
          })
          if (drawerMode === 'type') overlay.querySelector('.dev-live-input')?.focus()
        })
      })
      overlay.querySelectorAll('[data-hotkey]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const keys = String(btn.dataset.hotkey || '').split('+').filter(Boolean)
          if (keys.length) void sendActions([{ type: 'hotkey', keys }], `按键 ${btn.textContent}`)
        })
      })
      overlay.querySelectorAll('[data-scroll]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const dir = btn.dataset.scroll === 'up' ? 4 : -4
          void sendActions([{ type: 'scroll', x: 0.5, y: 0.5, deltaY: dir }], dir > 0 ? '向上滚动' : '向下滚动')
        })
      })
    }

    // ─── Device Details & Actions Bottom Sheet ───
    const openDeviceMenuSheet = (dev) => {
      let confirmDelete = false
      const isSelf = isSelfDevice(dev)
      const devWs = state.codexWorkspaces.filter((w) => w.deviceId === dev.id)
      const viewOn = Boolean(dev.effectiveViewEnabled)
      const ctrlOn = Boolean(dev.effectiveControlEnabled)
      const codexOn = Boolean(dev.effectiveCodexEnabled)
      openSheet({
        title: isSelf ? `${dev.name}（本机）` : dev.name,
        subtitle: `${platformLabel(dev.platform)} · v${dev.appVersion || '—'} · ${dev.online ? formatAgo(dev.lastSeenAt) : '离线 · ' + formatStamp(dev.lastSeenAt)}`,
        bodyHtml: `
          <div class="dv-sheet-caps-grid">
            <div class="dv-sheet-cap-box">
              <span>实时看屏</span>
              <strong class="${viewOn ? 'is-ok' : ''}">${viewOn ? '已开启' : '未开启'}</strong>
            </div>
            <div class="dv-sheet-cap-box">
              <span>远程操控</span>
              <strong class="${ctrlOn ? 'is-ok' : 'is-warn'}">${ctrlOn ? '已开启' : '需电脑开启'}</strong>
            </div>
            <div class="dv-sheet-cap-box">
              <span>编程助手</span>
              <strong class="${codexOn ? 'is-purple' : ''}">${!codexOn ? '未开启' : dev.codexMode === 'read_write' ? '可改文件' : '仅只读'}</strong>
            </div>
          </div>
          ${devWs.length ? `
            <div class="dv-sheet-group">
              <div class="dv-sheet-label">已授权项目文件夹</div>
              <div class="dv-chip-list">
                ${devWs.map((w) => `<span class="dv-tag-chip">${ICONS.folder}<span>${escapeHtml(w.alias)}</span></span>`).join('')}
              </div>
            </div>
          ` : ''}
          ${isSelf ? `
            <div class="dv-sheet-tip">当前正使用这台设备，已自动排除本机远程连接；可在页面下方「本机权限开关」直接管理看屏、操控与编程助手权限。</div>
          ` : (!ctrlOn && dev.online ? `
            <div class="dv-sheet-tip">如需远程点击或打字，请在电脑端 Famila → 远端设备里打开「允许远程操控」（随时可按 <code>Ctrl+Alt+Shift+Esc</code> 急停）。</div>
          ` : '')}
          <div class="dv-sheet-group">
            <label class="dv-sheet-label" for="dv-sheet-rename-input">设备名称</label>
            <div class="dv-sheet-input-row">
              <input id="dv-sheet-rename-input" type="text" class="dv-sheet-input" maxlength="48" value="${escapeHtml(dev.name)}" placeholder="输入易记的设备名称" />
              <button type="button" class="dv-sheet-btn-primary" data-sheet="save-rename">保存</button>
            </div>
          </div>
          <div class="dv-sheet-actions">
            ${!isSelf && dev.online && viewOn ? `
              <button type="button" class="dv-sheet-row" data-sheet="open-stage">
                <span class="dv-sheet-row-ico is-purple">${ICONS.play}</span>
                <span class="dv-sheet-row-text">进入连接画面</span>
                <span class="dv-sheet-chev">${ICONS.chevron}</span>
              </button>
            ` : ''}
            <button type="button" class="dv-sheet-row is-danger" data-sheet="delete-dev">
              <span class="dv-sheet-row-ico is-danger">${ICONS.trash}</span>
              <span class="dv-sheet-row-text" data-del-label>移除此设备绑定</span>
            </button>
          </div>
        `,
        onBind: (sheet, close) => {
          const input = sheet.querySelector('#dv-sheet-rename-input')
          sheet.querySelector('[data-sheet="save-rename"]')?.addEventListener('click', async () => {
            const name = String(input?.value || '').trim()
            if (!name || name === dev.name) { close(); return }
            try {
              await api(`/api/devices/${encodeURIComponent(dev.id)}`, 'POST', { name })
              close()
              showToast('已更新设备名称')
              await load(true)
            } catch (err) {
              showToast(err?.message || '重命名失败', true)
            }
          })
          sheet.querySelector('[data-sheet="open-stage"]')?.addEventListener('click', () => {
            close()
            openScreenStage(dev)
          })
          const delBtn = sheet.querySelector('[data-sheet="delete-dev"]')
          const delLabel = sheet.querySelector('[data-del-label]')
          delBtn?.addEventListener('click', async () => {
            if (!confirmDelete) {
              confirmDelete = true
              if (delLabel) delLabel.textContent = '再点一次确认移除（需在电脑重新绑定）'
              delBtn.classList.add('is-armed')
              return
            }
            try {
              await api(`/api/devices/${encodeURIComponent(dev.id)}`, 'DELETE')
              close()
              showToast('已移除设备')
              await load(true)
            } catch (err) {
              showToast(err?.message || '移除失败', true)
            }
          })
        }
      })
    }

    const openPrivacySheet = () => {
      const renderPrivacyBody = () => {
        const p = state.privacy || { enabled: true, apps: [] }
        const apps = Array.isArray(p.apps) ? p.apps : []
        return `
          <div class="dv-sheet-switch-row">
            <div>
              <strong>自动隐私遮蔽</strong>
              <p>切到下方敏感软件时自动黑屏防窥</p>
            </div>
            <button type="button" class="dv-toggle ${p.enabled ? 'is-on' : ''}" data-ps="toggle" aria-pressed="${p.enabled ? 'true' : 'false'}">
              <span class="dv-toggle-knob"></span>
            </button>
          </div>
          <div class="dv-sheet-group">
            <div class="dv-sheet-label">受保护的应用 (${apps.length})</div>
            <div class="dv-chip-list">
              ${apps.map((a) => `
                <span class="dv-tag-chip">${escapeHtml(a)}<button type="button" class="dv-chip-x" data-ps-del="${escapeHtml(a)}" aria-label="移除 ${escapeHtml(a)}">×</button></span>
              `).join('')}
            </div>
            <div class="dv-sheet-input-row">
              <input type="text" class="dv-sheet-input" data-ps="input" placeholder="输入应用名，如 微信 / Telegram / 1Password" />
              <button type="button" class="dv-sheet-btn-primary" data-ps="add">添加</button>
            </div>
          </div>
          <div class="dv-sheet-foot">
            <button type="button" class="dv-sheet-link" data-ps="reset">恢复默认保护清单</button>
          </div>
        `
      }

      const bindPrivacySheet = (sheet) => {
        const body = sheet.querySelector('.dv-sheet-body')
        if (!body) return
        body.innerHTML = renderPrivacyBody()
        body.querySelector('[data-ps="toggle"]')?.addEventListener('click', async () => {
          const cur = state.privacy?.enabled !== false
          try {
            state.privacy = await api('/api/devices/privacy', 'POST', { enabled: !cur })
            bindPrivacySheet(sheet)
            render()
          } catch (err) {
            showToast(err?.message || '保存失败', true)
          }
        })
        body.querySelectorAll('[data-ps-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const target = btn.dataset.psDel
            const next = (state.privacy?.apps || []).filter((a) => a !== target)
            try {
              state.privacy = await api('/api/devices/privacy', 'POST', { apps: next })
              bindPrivacySheet(sheet)
              render()
            } catch (err) {
              showToast(err?.message || '删除失败', true)
            }
          })
        })
        const addFn = async () => {
          const inp = body.querySelector('[data-ps="input"]')
          const val = String(inp?.value || '').trim()
          if (!val) return
          const cur = Array.isArray(state.privacy?.apps) ? state.privacy.apps : []
          if (cur.some((a) => a.toLowerCase() === val.toLowerCase())) {
            inp.value = ''
            return
          }
          try {
            state.privacy = await api('/api/devices/privacy', 'POST', { apps: [...cur, val] })
            bindPrivacySheet(sheet)
            render()
          } catch (err) {
            showToast(err?.message || '添加失败', true)
          }
        }
        body.querySelector('[data-ps="add"]')?.addEventListener('click', addFn)
        body.querySelector('[data-ps="input"]')?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); void addFn() }
        })
        body.querySelector('[data-ps="reset"]')?.addEventListener('click', async () => {
          try {
            state.privacy = await api('/api/devices/privacy', 'POST', { resetDefaults: true })
            bindPrivacySheet(sheet)
            render()
            showToast('已恢复默认保护清单')
          } catch (err) {
            showToast(err?.message || '恢复失败', true)
          }
        })
      }

      openSheet({
        title: '隐私防窥保护',
        subtitle: '检测到敏感应用时自动遮蔽实时画面并拒绝截屏',
        bodyHtml: '',
        onBind: (sheet) => bindPrivacySheet(sheet)
      })
    }

    const openLogsSheet = () => {
      const logs = state.logs.slice(0, 20)
      const bodyHtml = logs.length
        ? `<div class="dv-timeline">
            ${logs.map((l) => {
              const st = statusLabel(l.status)
              const detail = [l.activeApp ? humanAppName(l.activeApp) : '', l.reason || l.message || ''].filter(Boolean).join(' · ')
              return `
                <div class="dv-tl-item">
                  <span class="dv-tl-dot is-${st.tone}"></span>
                  <div class="dv-tl-main">
                    <div class="dv-tl-top">
                      <strong>${escapeHtml(l.deviceName || '电脑')}</strong>
                      <span class="dv-tl-tag is-${st.tone}">${escapeHtml(st.text)}</span>
                    </div>
                    <div class="dv-tl-sub">${escapeHtml(detail || '常规记录')}</div>
                    <div class="dv-tl-time">${escapeHtml(formatStamp(l.createdAt))}</div>
                  </div>
                </div>
              `
            }).join('')}
          </div>`
        : '<p class="dv-sheet-empty">还没有远程看屏或操控记录。</p>'

      openSheet({
        title: '透明操作记录',
        subtitle: `最近 ${logs.length} 条记录，每次看屏与操作均有留痕`,
        bodyHtml
      })
    }

    const renderSelfCard = () => {
      const ls = state.localStatus
      if (!isDesktopShell() || !ls) return ''
      const selfDev = state.devices.find(isSelfDevice)
      const selfName = selfDev?.name || ls.deviceName || '当前电脑'
      const viewOn = Boolean(ls.allowRemoteView)
      const ctrlOn = Boolean(ls.allowRemoteControl)
      const codexOn = Boolean(ls.allowLocalCodex)
      const codexMode = ls.codexMode === 'read_write' ? 'read_write' : 'read_only'
      const folders = Array.isArray(ls.codexWorkspaces) ? ls.codexWorkspaces : []
      return `
        <div class="dv-s5-sec-row">
          <div class="dv-s5-sec">本机权限开关 · ${escapeHtml(selfName)}</div>
          ${selfDev ? `<button type="button" class="dv-s5-sec-act" data-more-dev="${escapeHtml(selfDev.id)}">管理</button>` : ''}
        </div>
        <section class="dv-s5-group">
          <div class="dv-sw-row">
            <div class="dv-sw-copy">
              <strong>允许看屏</strong>
              <span>手机进入设备画面后点击连接即可观看</span>
            </div>
            <button type="button" class="dv-toggle ${viewOn ? 'is-on' : ''}" data-local="toggle-view" aria-pressed="${viewOn ? 'true' : 'false'}">
              <span class="dv-toggle-knob"></span>
            </button>
          </div>
          <div class="dv-sw-row">
            <div class="dv-sw-copy">
              <strong>允许远程操控</strong>
              <span>允许手机点击打字或让 Famila 代点（<code>Ctrl+Alt+Shift+Esc</code> 急停）</span>
            </div>
            <button type="button" class="dv-toggle ${ctrlOn ? 'is-on' : ''}" data-local="toggle-control" ${!viewOn ? 'disabled' : ''} aria-pressed="${ctrlOn ? 'true' : 'false'}">
              <span class="dv-toggle-knob"></span>
            </button>
          </div>
          <div class="dv-sw-row">
            <div class="dv-sw-copy">
              <strong>本地编程助手</strong>
              <span>让 Famila 查看或协助推进本机 Codex 项目</span>
            </div>
            <button type="button" class="dv-toggle ${codexOn ? 'is-on' : ''}" data-local="toggle-codex" aria-pressed="${codexOn ? 'true' : 'false'}">
              <span class="dv-toggle-knob"></span>
            </button>
          </div>
          ${codexOn ? `
          <div class="dv-codex-panel">
            <div class="dv-codex-mode-row">
              <span>操作模式</span>
              <div class="dv-seg">
                <button type="button" class="dv-seg-btn ${codexMode === 'read_only' ? 'is-active' : ''}" data-local="codex-mode" data-mode="read_only">仅查看</button>
                <button type="button" class="dv-seg-btn ${codexMode === 'read_write' ? 'is-active' : ''}" data-local="codex-mode" data-mode="read_write">允许改文件</button>
              </div>
            </div>
            <div class="dv-codex-folders">
              <div class="dv-chip-list">
                ${folders.length
                  ? folders.map((f) => `<span class="dv-tag-chip">${ICONS.folder}<span>${escapeHtml(f.alias || f.path)}</span><button type="button" class="dv-chip-x" data-local="remove-folder" data-alias="${escapeHtml(f.alias || '')}">×</button></span>`).join('')
                  : '<span class="dv-empty-inline">尚未授权项目文件夹</span>'}
              </div>
              <button type="button" class="dv-add-folder-btn" data-local="add-folder">＋ 选择项目文件夹</button>
            </div>
          </div>` : ''}
        </section>
      `
    }

    const renderRunningJobBanner = () => {
      const running = state.codexJobs.filter((j) => j.status === 'queued' || j.status === 'running')
      if (!running.length) return ''
      return running.map((j) => `
        <div class="dv-job-pill">
          <span class="dv-dot-amber"></span>
          <span class="dv-job-text">编程助手正在「${escapeHtml(j.workspaceAlias || j.deviceName || '电脑')}」运行…</span>
          <button type="button" class="dv-job-stop" data-action="cancel-job" data-job="${escapeHtml(j.id)}">停止</button>
        </div>
      `).join('')
    }

    // ─── Screens 5 Signature 2-Column Visual OS Connection Tile ───
    const renderConnectionTile = (dev) => {
      const online = Boolean(dev.online)
      const ctrlOn = Boolean(dev.effectiveControlEnabled)
      const isSelf = Boolean(state.localDeviceId && dev.id === state.localDeviceId)
      const subText = online
        ? (isSelf ? '本机 · 在线' : (dev.activeApp ? humanAppName(dev.activeApp) : '在线'))
        : `离线 · ${formatStamp(dev.lastSeenAt)}`

      return `
        <article class="dv-s5-tile ${online ? 'is-online' : 'is-offline'}" data-open-dev="${escapeHtml(dev.id)}" role="button" tabindex="0" aria-label="打开 ${escapeHtml(dev.name)}">
          ${osArtworkSvg(dev.platform)}
          <div class="dv-s5-tile-scrim"></div>
          <div class="dv-s5-tile-top">
            <span class="dv-s5-state ${online ? 'is-on' : 'is-off'}">
              <i class="dv-s5-dot"></i>${online ? (ctrlOn ? '可操控' : '在线') : '离线'}
            </span>
            <button type="button" class="dv-s5-tile-more" data-more-dev="${escapeHtml(dev.id)}" aria-label="管理 ${escapeHtml(dev.name)}">${ICONS.more}</button>
          </div>
          <div class="dv-s5-tile-foot">
            <strong class="dv-s5-tile-name">${escapeHtml(dev.name)}</strong>
            <span class="dv-s5-tile-sub">${escapeHtml(subText)}</span>
          </div>
        </article>
      `
    }

    // ─── Screens 5 for Mac (Light Mode) Native PC Desktop View (≥ 900px) ───
    const renderDesktopCard = (dev) => {
      const online = Boolean(dev.online)
      const ctrlOn = Boolean(dev.effectiveControlEnabled)
      const subText = online
        ? (dev.activeApp ? humanAppName(dev.activeApp) : `${platformLabel(dev.platform)} · 在线`)
        : `离线 · ${formatStamp(dev.lastSeenAt)}`

      return `
        <article class="dv-mac-card ${online ? 'is-online' : 'is-offline'}" data-open-dev="${escapeHtml(dev.id)}" role="button" tabindex="0" aria-label="打开 ${escapeHtml(dev.name)}">
          ${osArtworkSvg(dev.platform)}
          <div class="dv-mac-card-scrim"></div>
          <div class="dv-mac-card-top">
            <span class="dv-mac-orb ${online ? 'is-on' : 'is-off'}" title="${online ? '在线' : '离线'}"></span>
            <span class="dv-mac-tag">${online ? (ctrlOn ? '可操控' : '仅观看') : '离线'}</span>
            <button type="button" class="dv-mac-more" data-more-dev="${escapeHtml(dev.id)}" aria-label="管理 ${escapeHtml(dev.name)}">${ICONS.more}</button>
          </div>
          <div class="dv-mac-card-foot">
            <strong class="dv-mac-card-name">${escapeHtml(dev.name)}</strong>
            <span class="dv-mac-card-sub">${escapeHtml(subText)}</span>
          </div>
        </article>
      `
    }

    const renderDesktopListRow = (dev) => {
      const online = Boolean(dev.online)
      const ctrlOn = Boolean(dev.effectiveControlEnabled)
      const viewOn = Boolean(dev.effectiveViewEnabled)
      const sub = online
        ? (dev.activeApp ? `前台：${humanAppName(dev.activeApp)}` : '在线就绪')
        : `上次在线 · ${formatStamp(dev.lastSeenAt)}`
      return `
        <div class="dv-mac-row ${online ? 'is-online' : 'is-offline'}" data-open-dev="${escapeHtml(dev.id)}" role="button" tabindex="0">
          <div class="dv-mac-row-thumb">
            ${osArtworkSvg(dev.platform)}
            <span class="dv-mac-orb ${online ? 'is-on' : 'is-off'}"></span>
          </div>
          <div class="dv-mac-row-info">
            <strong>${escapeHtml(dev.name)}</strong>
            <span>${escapeHtml(platformLabel(dev.platform))} · v${escapeHtml(dev.appVersion || '—')} · ${escapeHtml(sub)}</span>
          </div>
          <div class="dv-mac-row-caps">
            <span class="dv-mac-pill ${online ? 'is-on' : ''}">${online ? (ctrlOn ? '可操控' : viewOn ? '仅观看' : '看屏关闭') : '离线'}</span>
          </div>
          <div class="dv-mac-row-acts">
            <button type="button" class="dv-mac-btn-primary" ${online && viewOn ? '' : 'disabled'} data-open-dev="${escapeHtml(dev.id)}">连接</button>
            <button type="button" class="dv-mac-btn-ghost" data-more-dev="${escapeHtml(dev.id)}" aria-label="管理">${ICONS.more}</button>
          </div>
        </div>
      `
    }

    const renderDesktopLocalPane = () => {
      const ls = state.localStatus
      const selfDev = state.devices.find(isSelfDevice)
      const selfName = selfDev?.name || ls?.deviceName || cachedSelfName || '当前电脑'
      if (!ls) {
        return `
          <div class="dv-mac-pane">
            <div class="dv-mac-empty">
              <div class="dv-mac-empty-ico">${ICONS.sliders}</div>
              <strong>${state.localError ? '读取本机权限失败' : '正在连接本机桌面服务…'}</strong>
              <p>${escapeHtml(state.localError || '请确认你正在 Famila 桌面端内打开此页面，并尝试点击右上角刷新。')}</p>
            </div>
          </div>
        `
      }
      const viewOn = Boolean(ls.allowRemoteView)
      const ctrlOn = Boolean(ls.allowRemoteControl)
      const codexOn = Boolean(ls.allowLocalCodex)
      const codexMode = ls.codexMode === 'read_write' ? 'read_write' : 'read_only'
      const folders = Array.isArray(ls.codexWorkspaces) ? ls.codexWorkspaces : []
      return `
        <div class="dv-mac-pane">
          <div class="dv-mac-id-card">
            <div class="dv-mac-id-thumb">
              ${osArtworkSvg(ls.platform || selfDev?.platform || 'windows')}
              <span class="dv-mac-orb is-on"></span>
            </div>
            <div class="dv-mac-id-meta">
              <div class="dv-mac-id-title">
                <strong>${escapeHtml(selfName)}</strong>
                <span class="dv-mac-self-pill">本机 · 已排除自连</span>
              </div>
              <p>${escapeHtml(platformLabel(ls.platform || 'windows'))} · v${escapeHtml(ls.version || selfDev?.appVersion || '—')} · 手机或其他电脑打开 Famila 即可查看或操控本机</p>
            </div>
            ${selfDev ? `<button type="button" class="dv-mac-btn-ghost" data-more-dev="${escapeHtml(selfDev.id)}">重命名 / 解绑</button>` : ''}
          </div>

          <div class="dv-mac-panel">
            <div class="dv-sw-row">
              <div class="dv-sw-copy">
                <strong>允许远程看屏</strong>
                <span>授权手机或其他设备进入画面并点击「开始连接」后观看本机屏幕</span>
              </div>
              <button type="button" class="dv-toggle ${viewOn ? 'is-on' : ''}" data-local="toggle-view" aria-pressed="${viewOn ? 'true' : 'false'}">
                <span class="dv-toggle-knob"></span>
              </button>
            </div>
            <div class="dv-sw-row">
              <div class="dv-sw-copy">
                <strong>允许远程操控</strong>
                <span>允许手机点击、打字或让 Famila 代点（随时按 <code>Ctrl+Alt+Shift+Esc</code> 立即急停）</span>
              </div>
              <button type="button" class="dv-toggle ${ctrlOn ? 'is-on' : ''}" data-local="toggle-control" ${!viewOn ? 'disabled' : ''} aria-pressed="${ctrlOn ? 'true' : 'false'}">
                <span class="dv-toggle-knob"></span>
              </button>
            </div>
            <div class="dv-sw-row">
              <div class="dv-sw-copy">
                <strong>本地编程助手（Codex）</strong>
                <span>允许 Famila 查看本机白名单项目或远程推进本地 Codex 会话</span>
              </div>
              <button type="button" class="dv-toggle ${codexOn ? 'is-on' : ''}" data-local="toggle-codex" aria-pressed="${codexOn ? 'true' : 'false'}">
                <span class="dv-toggle-knob"></span>
              </button>
            </div>
            ${codexOn ? `
            <div class="dv-codex-panel">
              <div class="dv-codex-mode-row">
                <span>操作模式</span>
                <div class="dv-seg">
                  <button type="button" class="dv-seg-btn ${codexMode === 'read_only' ? 'is-active' : ''}" data-local="codex-mode" data-mode="read_only">仅查看</button>
                  <button type="button" class="dv-seg-btn ${codexMode === 'read_write' ? 'is-active' : ''}" data-local="codex-mode" data-mode="read_write">允许改文件</button>
                </div>
              </div>
              <div class="dv-codex-folders">
                <div class="dv-chip-list">
                  ${folders.length
                    ? folders.map((f) => `<span class="dv-tag-chip">${ICONS.folder}<span>${escapeHtml(f.alias || f.path)}</span><button type="button" class="dv-chip-x" data-local="remove-folder" data-alias="${escapeHtml(f.alias || '')}">×</button></span>`).join('')
                    : '<span class="dv-empty-inline">尚未授权项目文件夹</span>'}
                </div>
                <button type="button" class="dv-add-folder-btn" data-local="add-folder">＋ 选择项目文件夹</button>
              </div>
            </div>` : ''}
          </div>
        </div>
      `
    }

    const renderDesktopPrivacyPane = () => {
      const p = state.privacy || { enabled: true, apps: [] }
      const apps = Array.isArray(p.apps) ? p.apps : []
      return `
        <div class="dv-mac-pane">
          <div class="dv-mac-panel">
            <div class="dv-sw-row">
              <div class="dv-sw-copy">
                <strong>自动隐私防窥遮蔽</strong>
                <span>检测到下方敏感应用切到前台时，自动黑屏防窥并拒绝截屏</span>
              </div>
              <button type="button" class="dv-toggle ${p.enabled ? 'is-on' : ''}" data-ps="toggle" aria-pressed="${p.enabled ? 'true' : 'false'}">
                <span class="dv-toggle-knob"></span>
              </button>
            </div>
            <div class="dv-mac-privacy-body">
              <div class="dv-sheet-label">受保护的应用（${apps.length} 个）</div>
              <div class="dv-chip-list">
                ${apps.map((a) => `
                  <span class="dv-tag-chip">${escapeHtml(a)}<button type="button" class="dv-chip-x" data-ps-del="${escapeHtml(a)}" aria-label="移除 ${escapeHtml(a)}">×</button></span>
                `).join('')}
              </div>
              <div class="dv-sheet-input-row">
                <input type="text" class="dv-sheet-input" data-ps="input" placeholder="输入应用名或关键词，如 微信 / Telegram / 1Password" />
                <button type="button" class="dv-sheet-btn-primary" data-ps="add">添加</button>
                <button type="button" class="dv-mac-btn-ghost" data-ps="reset">恢复默认</button>
              </div>
            </div>
          </div>
        </div>
      `
    }

    const renderDesktopLogsPane = () => {
      const logs = state.logs.slice(0, 30)
      if (!logs.length) {
        return `
          <div class="dv-mac-pane">
            <div class="dv-mac-empty">
              <div class="dv-mac-empty-ico">${ICONS.clock}</div>
              <strong>暂无远程操作记录</strong>
              <p>每次远程看屏、操控或隐私拦截都会自动留痕并展示在这里。</p>
            </div>
          </div>
        `
      }
      return `
        <div class="dv-mac-pane dv-mac-pane-wide">
          <div class="dv-mac-panel dv-mac-logs-panel">
            <div class="dv-timeline">
              ${logs.map((l) => {
                const st = statusLabel(l.status)
                const detail = [l.activeApp ? humanAppName(l.activeApp) : '', l.reason || l.message || ''].filter(Boolean).join(' · ')
                return `
                  <div class="dv-tl-item">
                    <span class="dv-tl-dot is-${st.tone}"></span>
                    <div class="dv-tl-main">
                      <div class="dv-tl-top">
                        <strong>${escapeHtml(l.deviceName || '电脑')}</strong>
                        <span class="dv-tl-tag is-${st.tone}">${escapeHtml(st.text)}</span>
                        <span class="dv-tl-time-inline">${escapeHtml(formatStamp(l.createdAt))}</span>
                      </div>
                      <div class="dv-tl-sub">${escapeHtml(detail || '常规记录')}</div>
                    </div>
                  </div>
                `
              }).join('')}
            </div>
          </div>
        </div>
      `
    }

    const renderDesktop = () => {
      const inDesktopShell = isDesktopShell()
      if (!inDesktopShell && state.deskSection === 'local') state.deskSection = 'all'

      const privacyOn = state.privacy?.enabled !== false
      const privacyCount = Array.isArray(state.privacy?.apps) ? state.privacy.apps.length : 0
      const remoteAll = state.devices.filter((d) => !isSelfDevice(d))
      const remoteOnline = remoteAll.filter((d) => Boolean(d.online))
      const selfDev = state.devices.find(isSelfDevice)
      const selfName = selfDev?.name || state.localStatus?.deviceName || cachedSelfName || '当前电脑'
      const selfVer = state.localStatus?.version || selfDev?.appVersion || ''

      const q = state.deskQuery.trim().toLowerCase()
      const baseList = state.deskSection === 'online' ? remoteOnline : remoteAll
      const shownDevices = q
        ? baseList.filter((d) =>
            String(d.name || '').toLowerCase().includes(q) ||
            String(d.platform || '').toLowerCase().includes(q) ||
            String(d.activeApp || '').toLowerCase().includes(q)
          )
        : baseList

      const sectionMeta = {
        all: { title: inDesktopShell ? '所有远端设备' : '所有设备', sub: `${remoteOnline.length} 台在线 · 共 ${remoteAll.length} 台` },
        online: { title: '在线设备', sub: `${remoteOnline.length} 台可随时连接` },
        local: { title: '本机权限与助手', sub: `${selfName} · 已排除本机自连` },
        privacy: { title: '隐私防窥保护', sub: privacyOn ? `已开启 · 保护 ${privacyCount} 个敏感应用` : '已暂停' },
        logs: { title: '透明操作记录', sub: `最近 ${state.logs.length} 条看屏与操控审计` }
      }
      const curMeta = sectionMeta[state.deskSection] || sectionMeta.all
      const isConnView = state.deskSection === 'all' || state.deskSection === 'online'

      let mainContent = ''
      if (state.loading) {
        mainContent = `
          <div class="dv-mac-grid">
            <div class="dv-mac-skel"></div>
            <div class="dv-mac-skel"></div>
            <div class="dv-mac-skel"></div>
          </div>
        `
      } else if (state.deskSection === 'local') {
        mainContent = renderDesktopLocalPane()
      } else if (state.deskSection === 'privacy') {
        mainContent = renderDesktopPrivacyPane()
      } else if (state.deskSection === 'logs') {
        mainContent = renderDesktopLogsPane()
      } else if (shownDevices.length) {
        mainContent = state.deskView === 'list'
          ? `<div class="dv-mac-list">${shownDevices.map(renderDesktopListRow).join('')}</div>`
          : `<div class="dv-mac-grid">${shownDevices.map(renderDesktopCard).join('')}</div>`
      } else {
        mainContent = `
          <div class="dv-mac-empty">
            <div class="dv-mac-empty-ico">${ICONS.monitor}</div>
            <strong>${q ? '没有匹配的设备' : (state.deskSection === 'online' ? '当前没有在线的其他电脑' : (inDesktopShell ? '暂无其他远端电脑' : '还没有已绑定的电脑'))}</strong>
            <p>${q
              ? '换个关键词试试，或清空搜索框查看全部设备。'
              : (inDesktopShell
                  ? '本机已自动排除远程连接（避免自连误操作）；在另一台 Mac / Windows 上登录 Famila 桌面端即可显示在这里，手机端随时可连本机。'
                  : '在 Windows 或 Mac 上安装并登录 Famila 桌面端，电脑卡片会自动出现在这里。')}</p>
          </div>
        `
      }

      container.innerHTML = `
        <div class="dv-mac">
          <aside class="dv-mac-side" aria-label="设备导航">
            <div class="dv-mac-side-top">
              <button type="button" class="dv-mac-back" data-dock="chat">
                <span class="dv-mac-back-ico">${ICONS.back}</span>
                <span>返回对话</span>
              </button>
              <a href="#home" class="dv-mac-overview-link">概览</a>
            </div>

            <div class="dv-mac-side-scroll">
              <div class="dv-mac-sec-lbl">远端连接</div>
              <button type="button" class="dv-mac-nav-item ${state.deskSection === 'all' ? 'is-active' : ''}" data-desk-sec="all">
                <span class="dv-mac-nav-ico is-purple">${ICONS.signal}</span>
                <span class="dv-mac-nav-text">${inDesktopShell ? '所有远端设备' : '所有设备'}</span>
                ${remoteOnline.length ? '<span class="dv-mac-nav-dot"></span>' : ''}
                <span class="dv-mac-nav-cnt">${remoteAll.length}</span>
              </button>
              <button type="button" class="dv-mac-nav-item ${state.deskSection === 'online' ? 'is-active' : ''}" data-desk-sec="online">
                <span class="dv-mac-nav-ico is-indigo">${ICONS.bolt}</span>
                <span class="dv-mac-nav-text">在线设备</span>
                <span class="dv-mac-nav-cnt">${remoteOnline.length}</span>
              </button>

              <div class="dv-mac-sec-lbl">本机与安全</div>
              ${inDesktopShell ? `
              <button type="button" class="dv-mac-nav-item ${state.deskSection === 'local' ? 'is-active' : ''}" data-desk-sec="local">
                <span class="dv-mac-nav-ico is-sky">${ICONS.sliders}</span>
                <span class="dv-mac-nav-text">本机权限</span>
                <span class="dv-mac-nav-dot ${state.localStatus?.allowRemoteView ? '' : 'is-off'}"></span>
              </button>` : ''}
              <button type="button" class="dv-mac-nav-item ${state.deskSection === 'privacy' ? 'is-active' : ''}" data-desk-sec="privacy">
                <span class="dv-mac-nav-ico is-emerald">${ICONS.shield}</span>
                <span class="dv-mac-nav-text">隐私防窥</span>
                <span class="dv-mac-nav-cnt">${privacyCount}</span>
              </button>
              <button type="button" class="dv-mac-nav-item ${state.deskSection === 'logs' ? 'is-active' : ''}" data-desk-sec="logs">
                <span class="dv-mac-nav-ico is-amber">${ICONS.clock}</span>
                <span class="dv-mac-nav-text">操作记录</span>
                <span class="dv-mac-nav-cnt">${state.logs.length}</span>
              </button>

              <div class="dv-mac-sec-lbl">让 Famila 帮忙</div>
              <button type="button" class="dv-mac-nav-item is-subtle" data-prompt="帮我看看电脑现在在干嘛">
                <span class="dv-mac-nav-ico is-muted">${ICONS.eye}</span>
                <span class="dv-mac-nav-text">看看电脑在干嘛</span>
              </button>
              <button type="button" class="dv-mac-nav-item is-subtle" data-prompt="帮我看看电脑上接了哪些项目和最近会话">
                <span class="dv-mac-nav-ico is-muted">${ICONS.code}</span>
                <span class="dv-mac-nav-text">查本地编程项目</span>
              </button>
              <button type="button" class="dv-mac-nav-item is-subtle" data-prompt="帮我总结一下电脑屏幕上现在打开的内容">
                <span class="dv-mac-nav-ico is-muted">${ICONS.spark}</span>
                <span class="dv-mac-nav-text">总结屏幕打开内容</span>
              </button>
            </div>

            ${inDesktopShell ? `
            <button type="button" class="dv-mac-self-foot ${state.deskSection === 'local' ? 'is-active' : ''}" data-desk-sec="local">
              <span class="dv-mac-orb is-on"></span>
              <span class="dv-mac-self-foot-copy">
                <strong>${escapeHtml(selfName)}</strong>
                <span>本机${selfVer ? ` · v${escapeHtml(selfVer)}` : ''} · 点击管理权限</span>
              </span>
            </button>` : ''}
          </aside>

          <section class="dv-mac-main">
            <header class="dv-mac-toolbar">
              <div class="dv-mac-tb-left">
                <h1>${escapeHtml(curMeta.title)}</h1>
                <span>${escapeHtml(curMeta.sub)}</span>
              </div>
              <div class="dv-mac-tb-right">
                ${isConnView ? `
                <label class="dv-mac-search">
                  <span class="dv-mac-search-ico">${ICONS.search}</span>
                  <input type="search" data-desk-search value="${escapeHtml(state.deskQuery)}" placeholder="搜索设备…" />
                </label>
                <div class="dv-mac-view-seg" role="group" aria-label="切换视图">
                  <button type="button" class="${state.deskView === 'grid' ? 'is-active' : ''}" data-desk-view="grid" aria-label="网格视图">${ICONS.grid}</button>
                  <button type="button" class="${state.deskView === 'list' ? 'is-active' : ''}" data-desk-view="list" aria-label="列表视图">${ICONS.list}</button>
                </div>` : ''}
                <button type="button" class="dv-mac-tb-btn" data-desk-refresh aria-label="刷新设备">${ICONS.refresh}</button>
              </div>
            </header>

            <div class="dv-mac-body">
              <div class="dv-toast-slot"></div>
              ${renderRunningJobBanner()}
              ${mainContent}
            </div>
          </section>
        </div>
      `

      renderToast()
      bind()
      bindDesktopExtras()
    }

    const bindDesktopExtras = () => {
      container.querySelectorAll('[data-desk-sec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sec = btn.dataset.deskSec
          if (!sec || sec === state.deskSection) return
          state.deskSection = sec
          render()
        })
      })
      container.querySelectorAll('[data-desk-view]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const v = btn.dataset.deskView
          if (!v || v === state.deskView) return
          state.deskView = v
          render()
        })
      })
      const searchEl = container.querySelector('[data-desk-search]')
      searchEl?.addEventListener('input', (e) => {
        const val = e.target.value
        const pos = e.target.selectionStart
        state.deskQuery = val
        render()
        const nextInp = container.querySelector('[data-desk-search]')
        if (nextInp) {
          nextInp.focus()
          if (typeof pos === 'number') nextInp.setSelectionRange(pos, pos)
        }
      })
      container.querySelector('[data-desk-refresh]')?.addEventListener('click', (e) => {
        const btn = e.currentTarget
        btn.classList.add('is-spinning')
        void load(true).finally(() => setTimeout(() => btn.classList.remove('is-spinning'), 320))
      })

      // Inline Privacy pane bindings on PC
      if (state.deskSection === 'privacy') {
        container.querySelector('[data-ps="toggle"]')?.addEventListener('click', async () => {
          const cur = state.privacy?.enabled !== false
          try {
            state.privacy = await api('/api/devices/privacy', 'POST', { enabled: !cur })
            showToast(!cur ? '已开启隐私防窥保护' : '已暂停隐私防窥保护')
            render()
          } catch (err) {
            showToast(err?.message || '保存失败', true)
          }
        })
        container.querySelectorAll('[data-ps-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const target = btn.dataset.psDel
            const next = (state.privacy?.apps || []).filter((a) => a !== target)
            try {
              state.privacy = await api('/api/devices/privacy', 'POST', { apps: next })
              render()
            } catch (err) {
              showToast(err?.message || '删除失败', true)
            }
          })
        })
        const addFn = async () => {
          const inp = container.querySelector('[data-ps="input"]')
          const val = String(inp?.value || '').trim()
          if (!val) return
          const cur = Array.isArray(state.privacy?.apps) ? state.privacy.apps : []
          if (cur.some((a) => a.toLowerCase() === val.toLowerCase())) {
            inp.value = ''
            return
          }
          try {
            state.privacy = await api('/api/devices/privacy', 'POST', { apps: [...cur, val] })
            showToast(`已添加「${val}」到防窥保护`)
            render()
          } catch (err) {
            showToast(err?.message || '添加失败', true)
          }
        }
        container.querySelector('[data-ps="add"]')?.addEventListener('click', addFn)
        container.querySelector('[data-ps="input"]')?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); void addFn() }
        })
        container.querySelector('[data-ps="reset"]')?.addEventListener('click', async () => {
          try {
            state.privacy = await api('/api/devices/privacy', 'POST', { resetDefaults: true })
            showToast('已恢复默认保护清单')
            render()
          } catch (err) {
            showToast(err?.message || '恢复失败', true)
          }
        })
      }
    }

    const render = () => {
      if (desktopMq.matches) {
        renderDesktop()
        return
      }
      if (state.loading) {
        container.innerHTML = `
          <div class="dv-s5">
            <h1 class="dv-s5-title">所有设备</h1>
            <div class="dv-s5-grid">
              <div class="dv-s5-skel"></div>
              <div class="dv-s5-skel"></div>
            </div>
          </div>
        `
        return
      }

      const privacyOn = state.privacy?.enabled !== false
      const privacyCount = Array.isArray(state.privacy?.apps) ? state.privacy.apps.length : 0
      const remoteDevices = state.devices.filter((d) => !isSelfDevice(d))
      const hasSelfOnly = Boolean(isDesktopShell() && state.localDeviceId && remoteDevices.length === 0)

      container.innerHTML = `
        <div class="dv-s5">
          <div class="dv-toast-slot"></div>
          <h1 class="dv-s5-title">${isDesktopShell() ? '其他设备' : '所有设备'}</h1>
          ${renderRunningJobBanner()}

          ${remoteDevices.length ? `
            <section class="dv-s5-grid" aria-label="可连接的远端设备">
              ${remoteDevices.map(renderConnectionTile).join('')}
            </section>
          ` : `
            <section class="dv-s5-empty">
              <div class="dv-s5-empty-ico">${ICONS.monitor}</div>
              <strong>${hasSelfOnly ? '暂无其他远端电脑' : '还没有已连接的电脑'}</strong>
              <p>${hasSelfOnly ? '本机已自动排除远程连接；手机或其他电脑打开 Famila 即可查看或操控这台电脑。' : '在 Windows 或 Mac 上安装并登录 Famila 桌面端，电脑卡片会自动出现在这里。'}</p>
            </section>
          `}

          ${renderSelfCard()}

          <div class="dv-s5-sec">让 Famila 帮忙</div>
          <section class="dv-s5-group dv-s5-prompts">
            <button type="button" class="dv-s5-row" data-prompt="帮我看看电脑现在在干嘛">
              <span class="dv-s5-row-ico is-sky">${ICONS.eye}</span>
              <span class="dv-s5-row-label">帮我看看电脑现在在干嘛</span>
              <span class="dv-s5-chev">${ICONS.chevron}</span>
            </button>
            <button type="button" class="dv-s5-row" data-prompt="帮我看看电脑上接了哪些项目和最近会话">
              <span class="dv-s5-row-ico is-purple">${ICONS.code}</span>
              <span class="dv-s5-row-label">查本地编程项目与最近会话</span>
              <span class="dv-s5-chev">${ICONS.chevron}</span>
            </button>
            <button type="button" class="dv-s5-row" data-prompt="帮我总结一下电脑屏幕上现在打开的内容">
              <span class="dv-s5-row-ico is-amber">${ICONS.spark}</span>
              <span class="dv-s5-row-label">总结一下屏幕上打开的内容</span>
              <span class="dv-s5-chev">${ICONS.chevron}</span>
            </button>
          </section>

          <!-- Screens 5 Signature Floating Bottom Pill + Detached Chat Orb -->
          <div class="dv-s5-dock-wrap" aria-label="底部导航">
            <nav class="dv-s5-pill-bar">
              <button type="button" class="dv-s5-tab is-active" data-dock="devices">
                <span class="dv-s5-tab-ico">${ICONS.grid}</span>
                <span>设备</span>
              </button>
              <button type="button" class="dv-s5-tab" data-dock="privacy">
                <span class="dv-s5-tab-ico">${ICONS.shield}${privacyOn ? `<em class="dv-s5-badge">${privacyCount}</em>` : ''}</span>
                <span>防窥</span>
              </button>
              <button type="button" class="dv-s5-tab" data-dock="logs">
                <span class="dv-s5-tab-ico">${ICONS.clock}</span>
                <span>记录</span>
              </button>
            </nav>
            <button type="button" class="dv-s5-chat-orb" data-dock="chat" aria-label="返回 Famila 对话">
              ${ICONS.chat}
            </button>
          </div>
        </div>
      `

      renderToast()
      bind()
    }

    const bind = () => {
      container.querySelectorAll('[data-open-dev]').forEach((card) => {
        const openIt = (e) => {
          if (e.target.closest('[data-more-dev]')) return
          const dev = state.devices.find((d) => d.id === card.dataset.openDev)
          if (dev) openScreenStage(dev)
        }
        card.addEventListener('click', openIt)
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openIt(e) }
        })
      })

      container.querySelectorAll('[data-more-dev]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation()
          const dev = state.devices.find((d) => d.id === btn.dataset.moreDev)
          if (dev) openDeviceMenuSheet(dev)
        })
      })

      container.querySelectorAll('[data-prompt]').forEach((btn) => {
        btn.addEventListener('click', () => jumpToChatWithPrompt(btn.dataset.prompt))
      })

      container.querySelector('[data-dock="devices"]')?.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' })
        document.body.scrollTo?.({ top: 0, behavior: 'smooth' })
      })
      container.querySelector('[data-dock="privacy"]')?.addEventListener('click', openPrivacySheet)
      container.querySelector('[data-dock="logs"]')?.addEventListener('click', openLogsSheet)
      container.querySelector('[data-dock="chat"]')?.addEventListener('click', () => jumpToChatWithPrompt(''))

      container.querySelectorAll('[data-action="cancel-job"]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const jobId = btn.dataset.job
          if (!jobId) return
          btn.disabled = true
          try {
            await api(`/api/devices/codex-jobs/${encodeURIComponent(jobId)}/cancel`, 'POST', {})
            showToast('已发送停止指令')
            await load(true)
          } catch (err) {
            showToast(err?.message || '停止失败', true)
            btn.disabled = false
          }
        })
      })

      // Desktop self controls
      container.querySelector('[data-local="toggle-view"]')?.addEventListener('click', async () => {
        const next = !state.localStatus?.allowRemoteView
        try {
          await tauriInvoke('set_remote_screen_enabled', { enabled: next })
          showToast(next ? '已开启本机看屏' : '已关闭本机看屏')
          await load(true)
        } catch (err) {
          showToast(err?.message || String(err), true)
        }
      })

      container.querySelector('[data-local="toggle-control"]')?.addEventListener('click', async () => {
        const next = !state.localStatus?.allowRemoteControl
        try {
          await tauriInvoke('set_remote_control_enabled', { enabled: next })
          showToast(next ? '已开启本机远程操控' : '已关闭本机远程操控')
          await load(true)
        } catch (err) {
          showToast(err?.message || String(err), true)
        }
      })

      container.querySelector('[data-local="toggle-codex"]')?.addEventListener('click', async () => {
        const next = !state.localStatus?.allowLocalCodex
        try {
          await tauriInvoke('set_local_codex_enabled', { enabled: next })
          showToast(next ? '已开启本地编程助手' : '已关闭本地编程助手')
          await load(true)
        } catch (err) {
          showToast(err?.message || String(err), true)
        }
      })

      container.querySelectorAll('[data-local="codex-mode"]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const mode = btn.dataset.mode
          try {
            await tauriInvoke('set_local_codex_write_allowed', { allowed: mode === 'read_write' })
            showToast(mode === 'read_write' ? '已切换为允许改文件' : '已切换为仅查看')
            await load(true)
          } catch (err) {
            showToast(err?.message || String(err), true)
          }
        })
      })

      container.querySelector('[data-local="add-folder"]')?.addEventListener('click', async () => {
        try {
          await tauriInvoke('pick_local_codex_workspace')
          showToast('已更新授权文件夹')
          await load(true)
        } catch (err) {
          showToast(err?.message || String(err), true)
        }
      })

      container.querySelectorAll('[data-local="remove-folder"]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const alias = btn.dataset.alias
          if (!alias) return
          try {
            await tauriInvoke('remove_local_codex_workspace', { alias })
            showToast('已移除授权文件夹')
            await load(true)
          } catch (err) {
            showToast(err?.message || String(err), true)
          }
        })
      })
    }

    const navRefresh = document.getElementById('dv-nav-refresh')
    const navPrivacy = document.getElementById('dv-nav-privacy')
    const onNavRefresh = () => void load(true)
    const onNavPrivacy = () => openPrivacySheet()
    navRefresh?.addEventListener('click', onNavRefresh)
    navPrivacy?.addEventListener('click', onNavPrivacy)

    const onHashChange = () => {
      if (location.hash !== '#devices') cleanupAll()
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && activeSheetEl) closeSheet()
    }
    const onMqChange = () => {
      if (!destroyed) render()
    }
    window.addEventListener('hashchange', onHashChange)
    window.addEventListener('keydown', onKeyDown)
    desktopMq.addEventListener?.('change', onMqChange)

    const cleanupAll = () => {
      if (destroyed) return
      destroyed = true
      closeSheet()
      navRefresh?.removeEventListener('click', onNavRefresh)
      navPrivacy?.removeEventListener('click', onNavPrivacy)
      window.removeEventListener('hashchange', onHashChange)
      window.removeEventListener('keydown', onKeyDown)
      desktopMq.removeEventListener?.('change', onMqChange)
    }
    container.__dvCleanup = cleanupAll

    await load(false)
  }
})()
