/* global fetch */
;(() => {
  const ICONS = {
    monitor:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="13" rx="2.5"/><path d="M8 21h8M12 17v4"/></svg>',
    laptop:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/></svg>',
    eye:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>',
    cursor:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m5 4 6.5 16 2.6-6.1L20 11.2 5 4Z"/></svg>',
    code:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    shield:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6.2v5.4c0 4.9 3.2 8.7 7.5 9.9 4.3-1.2 7.5-5 7.5-9.9V6.2L12 3Z"/><path d="m9.2 12.2 2 2 3.8-4.2"/></svg>',
    more:
      '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="6" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="18" cy="12" r="1.75"/></svg>',
    spark:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"/></svg>',
    chevron:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
    clock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4.2l2 2.4H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>',
    lock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/></svg>',
    play:
      '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.6v12.8c0 1 1.1 1.6 1.9 1.1l10-6.4c.8-.5.8-1.7 0-2.2l-10-6.4C9.1 4 8 4.6 8 5.6Z"/></svg>',
    expand:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
    pause:
      '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    refresh:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>',
    trash:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    chat:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.1A8.5 8.5 0 1 1 21 12Z"/></svg>'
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

  function deviceIcon(platform) {
    const p = String(platform || '').toLowerCase()
    return p.includes('mac') || p.includes('darwin') ? ICONS.laptop : ICONS.monitor
  }

  function shortDeviceName(name) {
    const raw = String(name || '电脑').trim()
    return raw.length > 18 ? raw.slice(0, 17) + '…' : raw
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

    let state = {
      loading: true,
      error: '',
      notice: '',
      devices: [],
      privacy: null,
      logs: [],
      codexWorkspaces: [],
      codexJobs: [],
      selectedDeviceId: '',
      previewPaused: false,
      localStatus: null,
      localDeviceId: ''
    }

    const preview = {
      deviceId: '',
      sessionId: '',
      active: false,
      loaded: false,
      blocked: false,
      blockedReason: '',
      activeApp: '',
      starting: false,
      statusTimer: null,
      streamUrl: ''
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

    const getSelectedDevice = () => {
      if (!state.devices.length) return null
      const found = state.devices.find((d) => d.id === state.selectedDeviceId)
      if (found) return found
      return state.devices.find((d) => d.online) || state.devices[0]
    }

    const syncTopNavPill = () => {
      const pill = document.getElementById('dv-nav-pill')
      if (!pill) return
      const dev = getSelectedDevice()
      if (!dev) {
        pill.innerHTML = '<span class="dv-dot-off"></span><span>远端设备</span>'
        return
      }
      if (!dev.online) {
        pill.innerHTML = '<span class="dv-dot-off"></span><span>设备离线</span>'
        return
      }
      const appName = humanAppName(preview.activeApp || dev.activeApp)
      const label = preview.active && preview.loaded
        ? `LIVE · ${appName}`
        : preview.starting
          ? '连接画面…'
          : `在线 · ${appName}`
      pill.innerHTML = `<span class="dv-dot-live"></span><span>${escapeHtml(label)}</span>`
    }

    const stopMiniPreview = async (silent = false) => {
      if (preview.statusTimer) {
        clearInterval(preview.statusTimer)
        preview.statusTimer = null
      }
      const prevDev = preview.deviceId
      const prevSid = preview.sessionId
      preview.deviceId = ''
      preview.sessionId = ''
      preview.active = false
      preview.loaded = false
      preview.blocked = false
      preview.blockedReason = ''
      preview.starting = false
      preview.streamUrl = ''
      const img = container.querySelector('.dv-bleed-img')
      if (img) {
        img.removeAttribute('src')
        img.classList.remove('is-ready')
      }
      if (prevDev && prevSid) {
        try {
          await fetch(`/api/devices/${encodeURIComponent(prevDev)}/live/stop`, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: prevSid }),
            keepalive: true
          })
        } catch {}
      }
      if (!silent && !destroyed) syncPreviewDom()
    }

    const syncPreviewDom = () => {
      syncTopNavPill()
      const stage = container.querySelector('.dv-bleed-stage')
      if (!stage) return
      const img = stage.querySelector('.dv-bleed-img')
      const mask = stage.querySelector('.dv-bleed-privacy')
      const toggleBtn = stage.querySelector('[data-action="toggle-preview"]')
      const dev = getSelectedDevice()
      if (!dev) return

      if (img && preview.active && preview.streamUrl && img.dataset.streamUrl !== preview.streamUrl) {
        img.dataset.streamUrl = preview.streamUrl
        img.classList.remove('is-ready')
        img.onload = () => {
          preview.loaded = true
          img.classList.add('is-ready')
          stage.classList.add('has-frame')
          syncTopNavPill()
        }
        img.src = preview.streamUrl
      } else if (img && !preview.active) {
        img.removeAttribute('src')
        delete img.dataset.streamUrl
        img.classList.remove('is-ready')
        stage.classList.remove('has-frame')
      }

      if (mask) {
        mask.hidden = !(preview.active && preview.blocked)
        const txt = mask.querySelector('span')
        if (txt) txt.textContent = preview.blockedReason || '检测到敏感应用，已自动隐私遮蔽'
      }

      if (toggleBtn) {
        toggleBtn.innerHTML = state.previewPaused ? ICONS.play : ICONS.pause
        toggleBtn.setAttribute('aria-label', state.previewPaused ? '开启缩略预览' : '暂停缩略预览')
      }
    }

    const maybeStartMiniPreview = async () => {
      if (destroyed || document.hidden || state.previewPaused) return
      const dev = getSelectedDevice()
      const isSelf = Boolean(state.localDeviceId && dev && dev.id === state.localDeviceId)
      if (!dev || !dev.online || !dev.effectiveViewEnabled || isSelf) {
        if (preview.active) await stopMiniPreview(true)
        syncPreviewDom()
        return
      }
      if (preview.active && preview.deviceId === dev.id) {
        syncPreviewDom()
        return
      }
      if (preview.starting) return
      await stopMiniPreview(true)
      preview.starting = true
      preview.deviceId = dev.id
      syncPreviewDom()
      try {
        const info = await api(`/api/devices/${encodeURIComponent(dev.id)}/live/start`, 'POST', {
          fps: 1,
          maxDim: 760,
          quality: 56
        })
        if (destroyed || state.previewPaused || getSelectedDevice()?.id !== dev.id) {
          preview.starting = false
          await fetch(`/api/devices/${encodeURIComponent(dev.id)}/live/stop`, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: info.sessionId })
          }).catch(() => {})
          return
        }
        preview.sessionId = info.sessionId
        preview.active = true
        preview.starting = false
        preview.streamUrl = `/api/devices/${encodeURIComponent(dev.id)}/live/stream?sessionId=${encodeURIComponent(info.sessionId)}&_t=${Date.now()}`
        syncPreviewDom()

        preview.statusTimer = setInterval(async () => {
          if (destroyed || !preview.active || !preview.sessionId) return
          try {
            const st = await api(`/api/devices/${encodeURIComponent(dev.id)}/live/status?sessionId=${encodeURIComponent(preview.sessionId)}`)
            if (!st.active) {
              await stopMiniPreview()
              return
            }
            preview.blocked = Boolean(st.blocked)
            preview.blockedReason = st.blockedReason || ''
            preview.activeApp = st.activeApp || ''
            syncPreviewDom()
          } catch {}
        }, 2500)
      } catch {
        preview.starting = false
        preview.active = false
        syncPreviewDom()
      }
    }

    const loadLocal = async () => {
      if (!isDesktopShell()) return
      try {
        const st = await tauriInvoke('remote_screen_status')
        if (st && typeof st === 'object') {
          state.localStatus = st
          state.localDeviceId = String(st.deviceId || '')
        }
      } catch {}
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
        if (!state.selectedDeviceId || !state.devices.some((d) => d.id === state.selectedDeviceId)) {
          state.selectedDeviceId = state.devices[0]?.id || ''
        }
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
        if (!destroyed) {
          render()
          void maybeStartMiniPreview()
        }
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

    // ─── Fullscreen Immersive Live Takeover Modal ───
    const openLiveModal = async (dev) => {
      if (!dev || !dev.online) return
      await stopMiniPreview(true)

      const existing = document.querySelector('.dev-live-modal')
      if (existing) existing.remove()

      let highQuality = false
      let zoomed = false
      let drawerMode = ''
      const overlay = document.createElement('div')
      overlay.className = 'dev-live-modal'
      const ctrlAllowed = Boolean(dev.effectiveControlEnabled)
      overlay.innerHTML = `
        <div class="dev-live-bar">
          <div class="dev-live-title">
            <span class="dev-live-dot">●</span>
            <strong>${escapeHtml(dev.name)}</strong>
            <span class="dev-live-app">连接中…</span>
          </div>
          <div class="dev-live-bar-acts">
            <button type="button" class="dev-live-btn" data-live="zoom">放大 2×</button>
            <button type="button" class="dev-live-btn" data-live="quality">流畅</button>
            <button type="button" class="dev-live-btn dev-live-close" data-live="close">退出</button>
          </div>
        </div>
        <div class="dev-live-stage">
          <img class="dev-live-img" alt="实时电脑画面" draggable="false" />
          <div class="dev-live-mask" hidden>
            <div class="dev-live-mask-card">
              <div class="dev-live-mask-ico">${ICONS.shield}</div>
              <strong>已自动遮蔽敏感画面</strong>
              <p class="dev-live-mask-reason">当前处于隐私保护窗口</p>
            </div>
          </div>
        </div>
        <div class="dev-live-dock">
          <div class="dev-live-hint">${ctrlAllowed ? '轻点画面=左键 · 长按=右键 · 双击=打开' : '当前为只读观看 · 如需操控请在电脑上打开「允许操作电脑」'}</div>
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
      const img = overlay.querySelector('.dev-live-img')
      const appLabel = overlay.querySelector('.dev-live-app')
      const mask = overlay.querySelector('.dev-live-mask')
      const maskReason = overlay.querySelector('.dev-live-mask-reason')
      const hint = overlay.querySelector('.dev-live-hint')
      const qualityBtn = overlay.querySelector('[data-live="quality"]')
      const zoomBtn = overlay.querySelector('[data-live="zoom"]')

      let sessionId = ''
      let closed = false
      let statusTimer = null
      let lastTapAt = 0
      let pressTimer = null
      let longPressFired = false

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
        if (!ctrlAllowed) return
        if (hint && note) hint.textContent = note
        try {
          await api(`/api/devices/${encodeURIComponent(dev.id)}/control`, 'POST', {
            actions,
            reason: '实时画面远程接管',
            captureAfter: false
          })
          if (hint && note) hint.textContent = `${note} · 已完成`
        } catch (err) {
          if (hint) hint.textContent = `未执行：${err?.message || '请求失败'}`
        }
      }

      const startStream = async () => {
        if (closed) return
        if (appLabel) appLabel.textContent = '正在建立实时画面…'
        const opts = highQuality ? { fps: 5, maxDim: 1440, quality: 78 } : { fps: 7, maxDim: 1120, quality: 62 }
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
          img.src = `/api/devices/${encodeURIComponent(dev.id)}/live/stream?sessionId=${encodeURIComponent(sessionId)}&_t=${Date.now()}`
          if (appLabel) appLabel.textContent = humanAppName(dev.activeApp)
          if (statusTimer) clearInterval(statusTimer)
          statusTimer = setInterval(async () => {
            if (closed || !sessionId) return
            try {
              const st = await api(`/api/devices/${encodeURIComponent(dev.id)}/live/status?sessionId=${encodeURIComponent(sessionId)}`)
              if (!st.active) {
                if (appLabel) appLabel.textContent = '画面已断开'
                return
              }
              if (appLabel) appLabel.textContent = humanAppName(st.activeApp)
              if (mask) {
                mask.hidden = !st.blocked
                if (st.blocked && maskReason) maskReason.textContent = st.blockedReason || '当前处于隐私保护窗口'
              }
            } catch {}
          }, 1600)
        } catch (err) {
          if (appLabel) appLabel.textContent = err?.message || '连接失败'
        }
      }

      const cleanup = async () => {
        if (closed) return
        closed = true
        if (statusTimer) clearInterval(statusTimer)
        img.src = ''
        overlay.remove()
        if (sessionId) {
          await fetch(`/api/devices/${encodeURIComponent(dev.id)}/live/stop`, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId })
          }).catch(() => {})
        }
        window.removeEventListener('keydown', onEsc)
        if (!destroyed) void maybeStartMiniPreview()
      }
      const onEsc = (e) => {
        if (e.key === 'Escape' && document.activeElement?.tagName !== 'INPUT') void cleanup()
      }
      window.addEventListener('keydown', onEsc)

      const imgNorm = (clientX, clientY) => {
        const rect = img.getBoundingClientRect()
        if (!rect.width || !rect.height) return null
        return {
          x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
          y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
        }
      }

      img.addEventListener('pointerdown', (e) => {
        if (!ctrlAllowed || e.button === 2) return
        longPressFired = false
        clearTimeout(pressTimer)
        const cx = e.clientX
        const cy = e.clientY
        pressTimer = setTimeout(() => {
          longPressFired = true
          const p = imgNorm(cx, cy)
          if (!p) return
          spawnRipple(cx, cy, true)
          void sendActions([{ type: 'click', x: p.x, y: p.y, button: 'right' }], '右键点击')
        }, 520)
      })
      const cancelPress = () => clearTimeout(pressTimer)
      img.addEventListener('pointermove', cancelPress)
      img.addEventListener('pointercancel', cancelPress)
      img.addEventListener('pointerup', (e) => {
        clearTimeout(pressTimer)
        if (!ctrlAllowed || e.button === 2 || longPressFired) return
        const p = imgNorm(e.clientX, e.clientY)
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
      img.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        if (!ctrlAllowed) return
        const p = imgNorm(e.clientX, e.clientY)
        if (!p) return
        spawnRipple(e.clientX, e.clientY, true)
        void sendActions([{ type: 'click', x: p.x, y: p.y, button: 'right' }], '右键点击')
      })

      overlay.querySelector('[data-live="close"]')?.addEventListener('click', () => void cleanup())
      zoomBtn?.addEventListener('click', () => {
        zoomed = !zoomed
        stage.classList.toggle('is-zoomed', zoomed)
        zoomBtn.textContent = zoomed ? '还原 1×' : '放大 2×'
        zoomBtn.classList.toggle('is-accent', zoomed)
      })
      qualityBtn?.addEventListener('click', () => {
        highQuality = !highQuality
        qualityBtn.textContent = highQuality ? '高清' : '流畅'
        qualityBtn.classList.toggle('is-accent', highQuality)
        void startStream()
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

      await startStream()
    }

    // ─── Light Crystal Bottom Sheets ───
    const openDeviceMenuSheet = (dev) => {
      let confirmDelete = false
      openSheet({
        title: dev.name,
        subtitle: `${platformLabel(dev.platform)} · v${dev.appVersion || '—'} · ${dev.online ? formatAgo(dev.lastSeenAt) : '上次在线 ' + formatStamp(dev.lastSeenAt)}`,
        bodyHtml: `
          <div class="dv-sheet-group">
            <label class="dv-sheet-label" for="dv-sheet-rename-input">设备名称</label>
            <div class="dv-sheet-input-row">
              <input id="dv-sheet-rename-input" type="text" class="dv-sheet-input" maxlength="48" value="${escapeHtml(dev.name)}" placeholder="输入易记的设备名称" />
              <button type="button" class="dv-sheet-btn-primary" data-sheet="save-rename">保存</button>
            </div>
          </div>
          <div class="dv-sheet-actions">
            ${dev.online && dev.effectiveViewEnabled ? `
              <button type="button" class="dv-sheet-row" data-sheet="open-live">
                <span class="dv-sheet-row-ico is-indigo">${ICONS.expand}</span>
                <span class="dv-sheet-row-text">进入全屏实时画面</span>
                <span class="dv-sheet-chev">${ICONS.chevron}</span>
              </button>
              <button type="button" class="dv-sheet-row" data-sheet="refresh-preview">
                <span class="dv-sheet-row-ico is-emerald">${ICONS.refresh}</span>
                <span class="dv-sheet-row-text">重新连接实时预览</span>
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
          sheet.querySelector('[data-sheet="open-live"]')?.addEventListener('click', () => {
            close()
            void openLiveModal(dev)
          })
          sheet.querySelector('[data-sheet="refresh-preview"]')?.addEventListener('click', async () => {
            close()
            state.previewPaused = false
            await stopMiniPreview(true)
            void maybeStartMiniPreview()
            showToast('已刷新实时画面')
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
              await stopMiniPreview(true)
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

    const openCapabilitySheet = (dev, kind) => {
      const devWs = state.codexWorkspaces.filter((w) => w.deviceId === dev.id)
      const isCtrl = kind === 'control'
      const isCodex = kind === 'codex'
      const title = isCtrl ? '远程操作电脑' : isCodex ? '本地编程助手' : '实时看屏权限'
      let bodyHtml = ''

      if (kind === 'view') {
        bodyHtml = `
          <div class="dv-sheet-note ${dev.effectiveViewEnabled ? 'is-ok' : 'is-warn'}">
            <strong>${dev.effectiveViewEnabled ? '已开启实时看屏' : '当前已暂停看屏'}</strong>
            <p>${dev.effectiveViewEnabled
              ? '你可以在手机上预览或全屏查看这台电脑，也可以直接问 Famila「帮我看看电脑现在在干嘛」。切到微信、网银等敏感窗口时会自动遮蔽。'
              : '为了保护隐私，看屏开关只能在电脑本机打开：在电脑的 Famila 左侧点「远端设备」→ 打开「允许看屏」。'}</p>
          </div>
        `
      } else if (isCtrl) {
        bodyHtml = `
          <div class="dv-sheet-note ${dev.effectiveControlEnabled ? 'is-ok' : 'is-warn'}">
            <strong>${dev.effectiveControlEnabled ? '已开启远程操控' : '默认锁定 · 需在电脑本机开启'}</strong>
            <p>${dev.effectiveControlEnabled
              ? '你可以通过全屏实时画面直接点击、打字、滚轮控制这台电脑，也可以让 Famila 帮你代点按钮或操作软件。'
              : '出于安全考虑，手机端不能远程强行解锁操控权限。请按下面两步在电脑上打开：'}</p>
          </div>
          ${!dev.effectiveControlEnabled ? `
          <ol class="dv-sheet-steps">
            <li><span>1</span><div>在电脑上打开 Famila 桌面端，点击左侧 <strong>「远端设备」</strong></div></li>
            <li><span>2</span><div>打开 <strong>「允许远程操控」</strong> 开关即可（随时可按 <code>Ctrl+Alt+Shift+Esc</code> 紧急停止）</div></li>
          </ol>` : `
          <div class="dv-sheet-tip">紧急停止快捷键：电脑端随时按 <code>Ctrl+Alt+Shift+Esc</code> 一键收回控制权</div>`}
        `
      } else {
        const modeTxt = !dev.effectiveCodexEnabled ? '未开启' : dev.codexMode === 'read_write' ? '可读取并修改授权项目' : '仅只读查看，不修改文件'
        bodyHtml = `
          <div class="dv-sheet-note ${dev.effectiveCodexEnabled ? 'is-indigo' : ''}">
            <strong>${modeTxt}</strong>
            <p>开启后，你可以直接在聊天里让 Famila 查看电脑本地 Codex 的项目会话、排查报错或继续跑任务。</p>
          </div>
          <div class="dv-sheet-group">
            <div class="dv-sheet-label">已授权项目文件夹 (${devWs.length})</div>
            <div class="dv-chip-list">
              ${devWs.length
                ? devWs.map((w) => `<span class="dv-tag-chip">${ICONS.folder}<span>${escapeHtml(w.alias)}</span></span>`).join('')
                : '<p class="dv-sheet-empty">尚未添加项目文件夹，可在电脑端 Famila → 远端设备里选择。</p>'}
            </div>
          </div>
        `
      }

      openSheet({ title, subtitle: dev.name, bodyHtml })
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
      const viewOn = Boolean(ls.allowRemoteView)
      const ctrlOn = Boolean(ls.allowRemoteControl)
      const codexOn = Boolean(ls.allowLocalCodex)
      const codexMode = ls.codexMode === 'read_write' ? 'read_write' : 'read_only'
      const folders = Array.isArray(ls.codexWorkspaces) ? ls.codexWorkspaces : []
      return `
        <div class="dv-sec-label">本机权限开关</div>
        <section class="dv-glass-card dv-self-card">
          <div class="dv-sw-row">
            <div class="dv-sw-copy">
              <strong>允许看屏</strong>
              <span>开启后手机和 Famila 可实时预览这台电脑</span>
            </div>
            <button type="button" class="dv-toggle ${viewOn ? 'is-on' : ''}" data-local="toggle-view" aria-pressed="${viewOn ? 'true' : 'false'}">
              <span class="dv-toggle-knob"></span>
            </button>
          </div>
          <div class="dv-sw-row">
            <div class="dv-sw-copy">
              <strong>允许远程操控</strong>
              <span>允许通过手机触控或让 Famila 代点屏幕（<code>Ctrl+Alt+Shift+Esc</code> 急停）</span>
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
                  ? folders.map((f) => `<span class="dv-tag-chip">${ICONS.folder}<span>${escapeHtml(f.alias || f.path)}</span><button type="button" class="dv-chip-x" data-local="remove-folder" data-path="${escapeHtml(f.path)}">×</button></span>`).join('')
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

    // ─── Flighty Top Full-Bleed Live Viewport ───
    const renderBleedStage = (dev) => {
      if (!dev) {
        return `
          <div class="dv-bleed-stage is-empty">
            <div class="dv-bleed-placeholder">
              <div class="dv-bleed-orb-ico">${ICONS.monitor}</div>
              <strong>尚未绑定任何电脑</strong>
              <span>在 Windows 或 Mac 登录 Famila 桌面端即可自动上线</span>
            </div>
          </div>
        `
      }

      const online = Boolean(dev.online)
      const viewOn = Boolean(dev.effectiveViewEnabled)
      const ctrlOn = Boolean(dev.effectiveControlEnabled)
      const isSelf = Boolean(state.localDeviceId && dev.id === state.localDeviceId)
      const canLive = online && viewOn

      const placeholderHtml = !online
        ? `<div class="dv-bleed-placeholder">
             <div class="dv-bleed-orb-ico">${deviceIcon(dev.platform)}</div>
             <strong>设备已休眠或离线</strong>
             <span>打开电脑端 Famila 后会自动连线 · 上次 ${escapeHtml(formatStamp(dev.lastSeenAt))}</span>
           </div>`
        : !viewOn
          ? `<div class="dv-bleed-placeholder">
               <div class="dv-bleed-orb-ico">${ICONS.lock}</div>
               <strong>电脑端已暂停看屏</strong>
               <span>在电脑的 Famila → 远端设备里打开「允许看屏」</span>
             </div>`
          : isSelf
            ? `<div class="dv-bleed-placeholder">
                 <div class="dv-bleed-orb-ico is-glow">${deviceIcon(dev.platform)}</div>
                 <strong>你正在使用这台电脑</strong>
                 <span>已就绪 · 随时可用手机实时观看${ctrlOn ? '与接管' : ''}</span>
               </div>`
            : `<div class="dv-bleed-placeholder">
                 <div class="dv-bleed-orb-ico is-glow">${ICONS.play}</div>
                 <strong>${state.previewPaused ? '缩略预览已暂停' : '正在连接实时桌面…'}</strong>
                 <span>${state.previewPaused ? '轻点此处或下方按钮进入全屏画面' : '1 秒轻量预览 · 保护流量与隐私'}</span>
               </div>`

      return `
        <div class="dv-bleed-stage ${canLive ? 'is-clickable' : ''}" ${canLive ? 'data-action="open-live"' : ''}>
          <img class="dv-bleed-img" alt="${escapeHtml(dev.name)} 实时桌面" draggable="false" />
          ${placeholderHtml}
          <div class="dv-bleed-fade"></div>
          ${canLive && !isSelf ? `
            <div class="dv-bleed-center-orb" aria-hidden="true">${ICONS.expand}</div>
            <div class="dv-bleed-hud-bottom">
              <span class="dv-glass-chip-xs">${ctrlOn ? '轻点画面 · 全屏接管' : '轻点画面 · 放大观看'}</span>
              <button type="button" class="dv-glass-orb-sm" data-action="toggle-preview" aria-label="${state.previewPaused ? '开启缩略预览' : '暂停缩略预览'}">${state.previewPaused ? ICONS.play : ICONS.pause}</button>
            </div>
          ` : ''}
          <div class="dv-bleed-privacy" hidden>
            <div class="dv-bleed-privacy-ico">${ICONS.shield}</div>
            <span>检测到敏感应用，已自动隐私遮蔽</span>
          </div>
        </div>
      `
    }

    const render = () => {
      if (state.loading) {
        container.innerHTML = `
          <div class="dv-flighty">
            <div class="dv-bleed-stage is-loading"></div>
            <div class="dv-pull-sheet">
              <div class="dv-pull-grab"><span></span></div>
              <div class="dv-skel-bar"></div>
              <div class="dv-skel-grid"><span></span><span></span></div>
            </div>
          </div>
        `
        return
      }

      const selected = getSelectedDevice()
      const online = Boolean(selected?.online)
      const viewOn = Boolean(selected?.effectiveViewEnabled)
      const ctrlOn = Boolean(selected?.effectiveControlEnabled)
      const codexOn = Boolean(selected?.effectiveCodexEnabled)
      const canLive = online && viewOn
      const devWs = selected ? state.codexWorkspaces.filter((w) => w.deviceId === selected.id) : []
      const privacyOn = state.privacy?.enabled !== false
      const privacyCount = Array.isArray(state.privacy?.apps) ? state.privacy.apps.length : 0

      const metaLine = selected
        ? [
            platformLabel(selected.platform),
            selected.appVersion ? `v${selected.appVersion}` : '',
            online ? formatAgo(selected.lastSeenAt) : `离线 · ${formatStamp(selected.lastSeenAt)}`,
            devWs.length ? `项目 ${devWs.map((w) => w.alias).slice(0, 2).join('·')}` : ''
          ].filter(Boolean).join(' · ')
        : ''

      container.innerHTML = `
        <div class="dv-flighty">
          <!-- Top Full-Bleed Live Viewport (Flighty #3) -->
          ${renderBleedStage(selected)}

          <!-- Pull-Up Light Luminous Glass Sheet (Flighty #3 + Opal Light Glass #2) -->
          <main class="dv-pull-sheet">
            <div class="dv-pull-grab" aria-hidden="true"><span></span></div>
            <div class="dv-toast-slot"></div>
            ${renderRunningJobBanner()}

            ${selected ? `
              <!-- Flighty Precision Title Header -->
              <header class="dv-sheet-hero-head">
                <div class="dv-sheet-hero-titles">
                  <h1>${escapeHtml(selected.name)}</h1>
                  <p>${escapeHtml(metaLine)}</p>
                </div>
                <button type="button" class="dv-glass-orb-soft" data-action="device-menu" aria-label="设备更多设置">${ICONS.more}</button>
              </header>

              <!-- Translucent Device Switcher Pills -->
              ${state.devices.length > 1 ? `
                <div class="dv-switcher" role="tablist" aria-label="切换设备">
                  ${state.devices.map((d) => {
                    const active = d.id === selected.id
                    return `
                      <button type="button" role="tab" aria-selected="${active ? 'true' : 'false'}"
                        class="dv-sw-pill ${active ? 'is-active' : ''} ${d.online ? 'is-online' : 'is-offline'}"
                        data-select-dev="${escapeHtml(d.id)}">
                        <span class="dv-sw-dot"></span>
                        <span>${escapeHtml(shortDeviceName(d.name))}</span>
                      </button>
                    `
                  }).join('')}
                </div>
              ` : ''}

              <!-- Flighty 3-Col Crystal Telemetry Spec Bar -->
              <section class="dv-glass-card dv-telemetry-bar" aria-label="设备能力状态">
                <button type="button" class="dv-tel-col" data-cap="view">
                  <span class="dv-tel-label">实时看屏</span>
                  <span class="dv-tel-val ${viewOn ? 'is-ok' : 'is-muted'}">
                    <i class="dv-tel-dot"></i>${viewOn ? '已开启' : '未开启'}
                  </span>
                </button>
                <button type="button" class="dv-tel-col" data-cap="control">
                  <span class="dv-tel-label">远程操控</span>
                  <span class="dv-tel-val ${ctrlOn ? 'is-ok' : (online ? 'is-warn' : 'is-muted')}">
                    <i class="dv-tel-dot"></i>${ctrlOn ? '已开启' : '需解锁'}
                  </span>
                </button>
                <button type="button" class="dv-tel-col" data-cap="codex">
                  <span class="dv-tel-label">编程助手</span>
                  <span class="dv-tel-val ${codexOn ? 'is-indigo' : 'is-muted'}">
                    <i class="dv-tel-dot"></i>${!codexOn ? '未开启' : selected.codexMode === 'read_write' ? '可改写' : '仅只读'}
                  </span>
                </button>
              </section>

              <!-- Radiant Light-Glass Primary CTA -->
              ${canLive ? `
                <button type="button" class="dv-crystal-cta ${ctrlOn ? 'is-control' : 'is-view'}" data-action="open-live">
                  <span class="dv-cta-svg">${ICONS.expand}</span>
                  <span>${ctrlOn ? '全屏接管并操控电脑' : '全屏观看实时画面'}</span>
                </button>
              ` : `
                <button type="button" class="dv-crystal-cta is-disabled" disabled>
                  <span>${!online ? '设备离线 · 打开电脑端后自动连线' : '需在电脑本机开启「允许看屏」'}</span>
                </button>
              `}
            ` : ''}

            ${renderSelfCard()}

            <!-- Frosted Glass Bento Quick Actions -->
            <div class="dv-sec-label">快捷让 Famila 帮我</div>
            <section class="dv-bento-grid">
              <button type="button" class="dv-glass-card dv-bento-tile" data-prompt="帮我看看电脑现在在干嘛">
                <span class="dv-gem is-sky">${ICONS.eye}</span>
                <strong>看看电脑在干嘛</strong>
                <span>实时截屏汇报当前画面</span>
              </button>
              <button type="button" class="dv-glass-card dv-bento-tile" data-prompt="帮我看看电脑上接了哪些项目和最近会话">
                <span class="dv-gem is-indigo">${ICONS.code}</span>
                <strong>查本地编程项目</strong>
                <span>列出项目与最近会话</span>
              </button>
              <button type="button" class="dv-glass-card dv-bento-wide" data-prompt="帮我总结一下电脑屏幕上现在打开的内容">
                <span class="dv-gem is-amber">${ICONS.spark}</span>
                <div class="dv-bento-wide-copy">
                  <strong>总结当前屏幕内容</strong>
                  <span>读取页面重点并给出建议</span>
                </div>
                <span class="dv-bento-chev">${ICONS.chevron}</span>
              </button>
            </section>

            <!-- Frosted Glass Utility Cards -->
            <div class="dv-sec-label">安全与透明</div>
            <section class="dv-util-grid">
              <button type="button" class="dv-glass-card dv-util-tile" data-action="open-privacy">
                <div class="dv-util-top">
                  <span class="dv-gem ${privacyOn ? 'is-emerald' : 'is-gray'}">${ICONS.shield}</span>
                  <span class="dv-util-pill ${privacyOn ? 'is-ok' : 'is-muted'}">${privacyOn ? '保护中' : '已关闭'}</span>
                </div>
                <strong>隐私防窥</strong>
                <span>${privacyCount} 个敏感应用自动遮蔽</span>
              </button>
              <button type="button" class="dv-glass-card dv-util-tile" data-action="open-logs">
                <div class="dv-util-top">
                  <span class="dv-gem is-indigo">${ICONS.clock}</span>
                  <span class="dv-util-pill is-indigo">${state.logs.length} 条</span>
                </div>
                <strong>操作记录</strong>
                <span>每次看屏与操作透明可查</span>
              </button>
            </section>
          </main>

          <!-- Floating Liquid Glass Native Bottom Dock -->
          <nav class="dv-float-dock" aria-label="快捷导航">
            <button type="button" class="dv-dock-item is-active" data-dock="devices">
              <span class="dv-dock-ico">${ICONS.monitor}</span>
              <span>设备</span>
            </button>
            <button type="button" class="dv-dock-item" data-dock="chat">
              <span class="dv-dock-ico">${ICONS.chat}</span>
              <span>对话</span>
            </button>
            <button type="button" class="dv-dock-item" data-dock="privacy">
              <span class="dv-dock-ico">${ICONS.shield}</span>
              <span>防窥</span>
            </button>
            <button type="button" class="dv-dock-item" data-dock="logs">
              <span class="dv-dock-ico">${ICONS.clock}</span>
              <span>记录</span>
            </button>
          </nav>
        </div>
      `

      renderToast()
      bind()
      syncPreviewDom()
    }

    const bind = () => {
      const selected = getSelectedDevice()

      container.querySelectorAll('[data-select-dev]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const nextId = btn.dataset.selectDev
          if (!nextId || nextId === state.selectedDeviceId) return
          state.selectedDeviceId = nextId
          await stopMiniPreview(true)
          render()
          void maybeStartMiniPreview()
        })
      })

      container.querySelectorAll('[data-action="open-live"]').forEach((el) => {
        el.addEventListener('click', (e) => {
          if (e.target.closest('[data-action="toggle-preview"]')) return
          if (selected) void openLiveModal(selected)
        })
      })

      container.querySelector('[data-action="toggle-preview"]')?.addEventListener('click', async (e) => {
        e.stopPropagation()
        state.previewPaused = !state.previewPaused
        if (state.previewPaused) {
          await stopMiniPreview()
          render()
        } else {
          render()
          void maybeStartMiniPreview()
        }
      })

      container.querySelector('[data-action="device-menu"]')?.addEventListener('click', () => {
        if (selected) openDeviceMenuSheet(selected)
      })

      container.querySelectorAll('[data-cap]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (selected) openCapabilitySheet(selected, btn.dataset.cap)
        })
      })

      container.querySelectorAll('[data-prompt]').forEach((btn) => {
        btn.addEventListener('click', () => jumpToChatWithPrompt(btn.dataset.prompt))
      })

      container.querySelector('[data-action="open-privacy"]')?.addEventListener('click', openPrivacySheet)
      container.querySelector('[data-action="open-logs"]')?.addEventListener('click', openLogsSheet)

      container.querySelector('[data-dock="devices"]')?.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' })
        document.body.scrollTo?.({ top: 0, behavior: 'smooth' })
      })
      container.querySelector('[data-dock="chat"]')?.addEventListener('click', () => jumpToChatWithPrompt(''))
      container.querySelector('[data-dock="privacy"]')?.addEventListener('click', openPrivacySheet)
      container.querySelector('[data-dock="logs"]')?.addEventListener('click', openLogsSheet)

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
          state.localStatus = await tauriInvoke('remote_screen_set_enabled', { enabled: next })
          showToast(next ? '已开启本机看屏' : '已关闭本机看屏')
          await load(true)
        } catch (err) {
          showToast(err?.message || String(err), true)
        }
      })

      container.querySelector('[data-local="toggle-control"]')?.addEventListener('click', async () => {
        const next = !state.localStatus?.allowRemoteControl
        try {
          state.localStatus = await tauriInvoke('remote_control_set_enabled', { enabled: next })
          showToast(next ? '已开启本机远程操控' : '已关闭本机远程操控')
          await load(true)
        } catch (err) {
          showToast(err?.message || String(err), true)
        }
      })

      container.querySelector('[data-local="toggle-codex"]')?.addEventListener('click', async () => {
        const next = !state.localStatus?.allowLocalCodex
        try {
          state.localStatus = await tauriInvoke('local_codex_set_enabled', { enabled: next })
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
            state.localStatus = await tauriInvoke('local_codex_set_mode', { mode })
            showToast(mode === 'read_write' ? '已切换为允许改文件' : '已切换为仅查看')
            await load(true)
          } catch (err) {
            showToast(err?.message || String(err), true)
          }
        })
      })

      container.querySelector('[data-local="add-folder"]')?.addEventListener('click', async () => {
        try {
          const picked = await tauriInvoke('local_codex_pick_workspace_folder')
          if (!picked) return
          state.localStatus = await tauriInvoke('local_codex_add_workspace', { path: picked })
          showToast('已添加授权文件夹')
          await load(true)
        } catch (err) {
          showToast(err?.message || String(err), true)
        }
      })

      container.querySelectorAll('[data-local="remove-folder"]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const path = btn.dataset.path
          if (!path) return
          try {
            state.localStatus = await tauriInvoke('local_codex_remove_workspace', { path })
            showToast('已移除授权文件夹')
            await load(true)
          } catch (err) {
            showToast(err?.message || String(err), true)
          }
        })
      })
    }

    const navRefresh = document.getElementById('dv-nav-refresh')
    const onNavRefresh = () => void load(true)
    navRefresh?.addEventListener('click', onNavRefresh)

    const onVisibility = () => {
      if (document.hidden) void stopMiniPreview(true)
      else if (!destroyed && !document.querySelector('.dev-live-modal')) void maybeStartMiniPreview()
    }
    const onPageHide = () => void stopMiniPreview(true)
    const onHashChange = () => {
      if (location.hash !== '#devices') cleanupAll()
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && activeSheetEl) closeSheet()
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('hashchange', onHashChange)
    window.addEventListener('keydown', onKeyDown)

    const cleanupAll = () => {
      if (destroyed) return
      destroyed = true
      closeSheet()
      void stopMiniPreview(true)
      navRefresh?.removeEventListener('click', onNavRefresh)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('hashchange', onHashChange)
      window.removeEventListener('keydown', onKeyDown)
    }
    container.__dvCleanup = cleanupAll

    await load(false)
  }
})()
