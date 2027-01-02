;(() => {
  const byId = id => document.getElementById(id)
  const invoke = (cmd, args) => window.__TAURI__?.core?.invoke ? window.__TAURI__.core.invoke(cmd, args) : Promise.resolve(null)
  const root = byId('pet-root')
  const body = byId('pet-body')
  const bubble = byId('pet-bubble')
  const bubbleText = byId('pet-bubble-text')
  const bubbleMeta = byId('pet-bubble-meta')
  const drawer = byId('pet-drawer')
  const drawerFeed = byId('pet-drawer-feed')
  const drawerDot = byId('pet-drawer-dot')
  const drawerState = byId('pet-drawer-state')
  const statusLabel = byId('pet-status-label')
  const formEl = byId('pet-form')
  const input = byId('pet-input')
  const voiceTool = byId('pet-tool-voice')
  const voiceDrawerBtn = byId('pet-voice-btn')
  const chatTool = byId('pet-tool-chat')
  const shotTool = byId('pet-tool-shot')
  const morphTool = byId('pet-tool-morph')
  const openMainTool = byId('pet-tool-main')
  const drawerMainBtn = byId('pet-open-main')
  const drawerCloseBtn = byId('pet-close-drawer')
  const portraitImg = byId('pet-portrait-img')

  const FORM_KEY = 'famila_pet_form'
  let petForm = 'portrait' // 'portrait' | 'geo'
  try {
    const saved = localStorage.getItem(FORM_KEY)
    if (saved === 'geo' || saved === 'portrait') petForm = saved
  } catch {}

  const applyForm = () => {
    if (body) body.dataset.form = petForm
    if (morphTool) morphTool.title = petForm === 'portrait' ? '切换极简几何形态' : '切换立绘形态'
  }
  applyForm()

  if (portraitImg) {
    portraitImg.onerror = () => {
      portraitImg.style.display = 'none'
      const fallback = byId('pet-portrait-fallback')
      if (fallback) fallback.hidden = false
    }
  }

  let drawerOpen = false
  let bubbleTimer = null
  let isBusy = false
  let isOffline = false
  let lastCursor = Number(root?.dataset.cursor || 0)
  let pendingAttachment = null

  const setExpanded = async (open, forceFocus = false) => {
    const focusInput = () => {
      if (!input) return
      requestAnimationFrame(() => input.focus())
      setTimeout(() => input.focus(), 75)
    }
    if (drawerOpen === open) {
      if (open && forceFocus) focusInput()
      return
    }
    drawerOpen = open
    if (drawer) drawer.hidden = !open
    root?.classList.toggle('is-open', open)
    if (open && bubble) bubble.hidden = true
    try { await invoke('set_pet_window_size', { expanded: open }) } catch {}
    if (open) {
      focusInput()
      if (drawerFeed) drawerFeed.scrollTop = drawerFeed.scrollHeight
    } else {
      input?.blur()
    }
  }

  const showBubble = (text, meta = 'Famila · 点此回复', durationMs = 9000) => {
    if (!bubble || !bubbleText || drawerOpen) return
    bubbleText.textContent = String(text || '').trim()
    if (bubbleMeta) bubbleMeta.textContent = meta
    bubble.hidden = false
    if (bubbleTimer) clearTimeout(bubbleTimer)
    if (durationMs > 0) {
      bubbleTimer = setTimeout(() => { bubble.hidden = true }, durationMs)
    }
  }

  const appendMiniMsg = (role, text) => {
    if (!drawerFeed || !text) return
    const div = document.createElement('div')
    div.className = 'pet-msg ' + (role === 'user' ? 'is-me' : 'is-ai')
    div.textContent = text
    drawerFeed.append(div)
    while (drawerFeed.children.length > 8) drawerFeed.firstElementChild?.remove()
    drawerFeed.scrollTop = drawerFeed.scrollHeight
  }

  const syncVisualState = (labelText) => {
    body?.classList.toggle('is-busy', isBusy)
    body?.classList.toggle('is-offline', isOffline)
    drawerDot?.classList.toggle('is-busy', isBusy)
    if (statusLabel) statusLabel.textContent = labelText || (isOffline ? '离线' : isBusy ? '思考中…' : '在线')
    if (drawerState) drawerState.textContent = labelText || (isOffline ? '离线' : isBusy ? '正在思考…' : '在线')
  }

  // Native smooth dragging on pet body + click vs double-click handling
  if (body) {
    let downX = 0, downY = 0, dragging = false
    body.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return
      downX = ev.screenX
      downY = ev.screenY
      dragging = false
    })
    body.addEventListener('pointermove', ev => {
      if (ev.buttons !== 1 || dragging) return
      if (Math.hypot(ev.screenX - downX, ev.screenY - downY) >= 5) {
        dragging = true
        void invoke('start_pet_drag')
      }
    })
    body.addEventListener('click', () => {
      if (dragging) { dragging = false; return }
      void setExpanded(!drawerOpen)
    })
    body.addEventListener('dblclick', ev => {
      ev.preventDefault()
      void invoke('show_main_window')
    })
    body.addEventListener('contextmenu', ev => {
      ev.preventDefault()
      void setExpanded(!drawerOpen)
    })
  }

  bubble?.addEventListener('click', () => {
    bubble.hidden = true
    void setExpanded(true)
  })
  chatTool?.addEventListener('click', () => void setExpanded(!drawerOpen))
  drawerCloseBtn?.addEventListener('click', () => void setExpanded(false))
  openMainTool?.addEventListener('click', () => void invoke('show_main_window'))
  drawerMainBtn?.addEventListener('click', () => void invoke('show_main_window'))
  morphTool?.addEventListener('click', () => {
    petForm = petForm === 'portrait' ? 'geo' : 'portrait'
    try { localStorage.setItem(FORM_KEY, petForm) } catch {}
    applyForm()
    showBubble(petForm === 'geo' ? '已切换为极简几何形态' : '已切换为角色立绘形态', '外观', 2200)
  })

  // Quick screenshot -> upload -> open mini chat ready to ask
  shotTool?.addEventListener('click', async () => {
    try {
      const res = await invoke('capture_screenshot', { mode: 'full' })
      if (!res || res.cancelled || !res.base64) return
      const bin = atob(res.base64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const r = await fetch('/api/media/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: bytes
      })
      if (!r.ok) throw new Error('上传截图失败')
      pendingAttachment = await r.json()
      await setExpanded(true)
      const app = res.activeWindow?.appName ? `（${res.activeWindow.appName}）` : ''
      if (input) {
        input.placeholder = `已附带当前截屏${app}，输入想问的…`
        input.focus()
      }
      showBubble(`已捕捉当前屏幕${app}`, '截屏就绪', 2400)
    } catch {
      showBubble('截屏失败，请稍后重试', '提示', 2400)
    }
  })

  // Send message directly from mini quick-chat drawer
  formEl?.addEventListener('submit', async ev => {
    ev.preventDefault()
    const raw = (input?.value || '').trim()
    if (!raw && !pendingAttachment) return
    const text = raw || '请帮我看看这张截图'
    const attachments = pendingAttachment ? [pendingAttachment] : undefined
    pendingAttachment = null
    if (input) {
      input.value = ''
      input.placeholder = '说点什么…'
      input.disabled = true
    }
    appendMiniMsg('user', text)
    isBusy = true
    syncVisualState('正在思考…')
    try {
      const r = await fetch('/say', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: crypto.randomUUID(), text, ...(attachments ? { attachments } : {}) })
      })
      if (!r.ok) throw new Error('发送失败')
    } catch {
      isBusy = false
      syncVisualState('发送失败')
      appendMiniMsg('ai', '消息未发出，请检查网络。')
    } finally {
      if (input) {
        input.disabled = false
        input.focus()
      }
    }
  })

  // Voice-to-text directly on the desktop pet!
  let voiceRecording = false
  let mediaStream = null
  let recorder = null
  let voiceChunks = []
  let voiceMime = 'audio/webm'

  const setVoiceState = (rec, busyLabel = '') => {
    voiceRecording = rec
    root?.classList.toggle('is-recording', rec)
    body?.classList.toggle('is-recording', rec)
    voiceTool?.classList.toggle('is-recording', rec)
    voiceDrawerBtn?.classList.toggle('is-recording', rec)
    if (rec) syncVisualState('正在聆听…')
    else if (busyLabel) syncVisualState(busyLabel)
    else syncVisualState()
  }

  const stopTracks = () => {
    if (mediaStream) {
      try { for (const t of mediaStream.getTracks()) t.stop() } catch {}
      mediaStream = null
    }
  }

  const togglePetVoice = async () => {
    if (voiceRecording) {
      const rec = recorder
      recorder = null
      if (rec && rec.state !== 'inactive') rec.stop()
      else { stopTracks(); setVoiceState(false) }
      return
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showBubble('当前环境不支持麦克风录音', '提示', 2400)
      return
    }
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch {
      showBubble('未获得麦克风权限', '提示', 2600)
      return
    }
    voiceChunks = []
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported?.(m)) || ''
    recorder = mime ? new MediaRecorder(mediaStream, { mimeType: mime }) : new MediaRecorder(mediaStream)
    voiceMime = recorder.mimeType || mime || 'audio/webm'
    recorder.ondataavailable = e => { if (e.data && e.data.size > 0) voiceChunks.push(e.data) }
    recorder.onstop = async () => {
      const blob = new Blob(voiceChunks, { type: voiceMime })
      voiceChunks = []
      stopTracks()
      if (blob.size < 256) {
        setVoiceState(false)
        showBubble('录音太短，请再试一次', '提示', 2200)
        return
      }
      setVoiceState(false, '正在转写…')
      try {
        const r = await fetch('/api/voice/transcribe', {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream', 'x-audio-mime': voiceMime },
          body: blob
        })
        const data = await r.json().catch(() => ({}))
        const txt = String(data?.text || '').trim()
        setVoiceState(false)
        if (!r.ok || !txt) {
          showBubble(data?.error || '未识别到清晰语音', '提示', 2400)
          return
        }
        await setExpanded(true)
        if (input) {
          input.value = (input.value ? input.value + ' ' : '') + txt
          input.focus()
        }
      } catch {
        setVoiceState(false)
        showBubble('语音转写失败，请重试', '提示', 2400)
      }
    }
    recorder.start(250)
    setVoiceState(true)
  }

  voiceTool?.addEventListener('click', () => void togglePetVoice())
  voiceDrawerBtn?.addEventListener('click', () => void togglePetVoice())

  // Live SSE feed subscription + lightweight status polling
  let sse = null
  const connectFeed = () => {
    try { sse?.close() } catch {}
    sse = new EventSource('/feed?after=' + lastCursor)
    sse.onmessage = ev => {
      try {
        const payload = JSON.parse(ev.data)
        if (Number(payload?.cursor) > lastCursor) lastCursor = Number(payload.cursor)
        const msg = payload?.message || payload
        if (msg?.role === 'assistant' && msg?.content) {
          isBusy = false
          syncVisualState()
          appendMiniMsg('ai', msg.content)
          showBubble(msg.content, 'Famila · 点此回复', 10000)
        }
      } catch {}
    }
    sse.onerror = () => {
      try { sse?.close() } catch {}
      setTimeout(connectFeed, 4000)
    }
  }
  connectFeed()

  const pollStatus = async () => {
    try {
      const r = await fetch('/api/status', { cache: 'no-store' })
      if (!r.ok) return
      const st = await r.json()
      isOffline = st.agentOnline === false
      const phase = st.runtime?.phase
      const activeTasks = Array.isArray(st.tasks) ? st.tasks.filter(t => t.status === 'running' || t.status === 'queued').length : 0
      isBusy = !isOffline && (phase === 'processing' || phase === 'collecting' || activeTasks > 0)
      if (!voiceRecording) {
        syncVisualState(isOffline ? '离线' : activeTasks > 0 ? `任务中 (${activeTasks})` : phase === 'processing' ? '思考中…' : '在线')
      }
    } catch {}
  }
  void pollStatus()
  setInterval(pollStatus, 5000)

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && drawerOpen) void setExpanded(false)
  })

  // Global hotkey (Alt + `) quick-chat trigger & cold-start auto-open
  const listenTauri = window.__TAURI__?.event?.listen
  if (typeof listenTauri === 'function') {
    void listenTauri('famila-pet-quick-chat', ev => {
      const action = ev?.payload
      if (action === 'close') void setExpanded(false)
      else if (action === 'open') void setExpanded(true, true)
      else void setExpanded(!drawerOpen, true)
    })
  }
  void invoke('consume_pet_pending_input').then(shouldOpen => {
    if (shouldOpen) void setExpanded(true, true)
  }).catch(() => {})
})()
