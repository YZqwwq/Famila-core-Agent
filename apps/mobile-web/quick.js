;(() => {
  const byId = id => document.getElementById(id)
  const invoke = (cmd, args) => window.__TAURI__?.core?.invoke ? window.__TAURI__.core.invoke(cmd, args) : Promise.resolve(null)
  const listen = window.__TAURI__?.event?.listen

  const root = byId('quick-root')
  const card = byId('quick-card')
  const avatarWrap = byId('quick-avatar-wrap')
  const avatarImg = byId('quick-avatar-img')
  const avatarFallback = byId('quick-avatar-fallback')
  const dot = byId('quick-dot')
  const form = byId('quick-form')
  const input = byId('quick-input')
  const shotBtn = byId('quick-shot-btn')
  const voiceBtn = byId('quick-voice-btn')
  const pinBtn = byId('quick-pin-btn')
  const mainBtn = byId('quick-main-btn')
  const sendBtn = byId('quick-send-btn')
  const attachBar = byId('quick-attach-bar')
  const bodySec = byId('quick-body')
  const feed = byId('quick-feed')
  const thinking = byId('quick-thinking')
  const footHint = byId('quick-foot-hint')
  const clearBtn = byId('quick-clear-btn')
  const toastEl = byId('quick-toast')

  let lastCursor = Number(root?.dataset.cursor || 0)
  let pinned = false
  let isBusy = false
  let isOffline = false
  let pendingAttachment = null // { meta, previewUrl, label }
  let hasMessages = false
  let toastTimer = null

  if (avatarImg) {
    avatarImg.onerror = () => {
      avatarImg.hidden = true
      if (avatarFallback) avatarFallback.hidden = false
    }
  }

  const showToast = (msg, ms = 2000) => {
    if (!toastEl || !msg) return
    toastEl.textContent = msg
    toastEl.hidden = false
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toastEl.hidden = true }, ms)
  }

  const syncWindowHeight = () => {
    if (!card) return
    requestAnimationFrame(() => {
      const h = Math.ceil(card.getBoundingClientRect().height) + 34
      const clamped = Math.max(106, Math.min(480, h))
      void invoke('set_quick_window_height', { height: clamped })
    })
  }

  const autoResizeInput = () => {
    if (!input) return
    input.style.height = 'auto'
    input.style.height = Math.min(112, Math.max(28, input.scrollHeight)) + 'px'
    if (sendBtn) sendBtn.disabled = !input.value.trim() && !pendingAttachment
    syncWindowHeight()
  }

  const renderAttachment = () => {
    if (!attachBar) return
    attachBar.innerHTML = ''
    if (!pendingAttachment) {
      attachBar.hidden = true
      syncWindowHeight()
      return
    }
    const chip = document.createElement('span')
    chip.className = 'quick-attach-chip'
    if (pendingAttachment.previewUrl) {
      const img = document.createElement('img')
      img.src = pendingAttachment.previewUrl
      img.alt = '附件预览'
      chip.append(img)
    }
    const label = document.createElement('span')
    label.textContent = pendingAttachment.label || '已附带图片'
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'quick-attach-del'
    del.textContent = '×'
    del.setAttribute('aria-label', '移除附件')
    del.onclick = () => {
      if (pendingAttachment?.previewUrl) URL.revokeObjectURL(pendingAttachment.previewUrl)
      pendingAttachment = null
      renderAttachment()
      autoResizeInput()
    }
    chip.append(label, del)
    attachBar.append(chip)
    attachBar.hidden = false
    if (sendBtn) sendBtn.disabled = false
    syncWindowHeight()
  }

  const syncStatusUi = () => {
    dot?.classList.toggle('is-busy', isBusy)
    dot?.classList.toggle('is-offline', isOffline)
    if (thinking) thinking.hidden = !isBusy
    if (bodySec) bodySec.hidden = !hasMessages && !isBusy
    if (clearBtn) clearBtn.hidden = !hasMessages
    syncWindowHeight()
  }

  const syncPinUi = () => {
    pinBtn?.classList.toggle('is-active', pinned)
    if (pinBtn) pinBtn.title = pinned ? '已图钉锁定（点击外部不自动收起）' : '图钉锁定（避免点击外部自动收起）'
    if (footHint) {
      footHint.textContent = pinned
        ? '已锁定浮窗 · Esc 或 Alt+· 收起'
        : 'Alt+· 呼出/收起 · Esc 或点击外部收起 · 点图钉可锁定'
    }
  }
  syncPinUi()

  const appendMsg = (role, text) => {
    if (!feed || !text) return
    hasMessages = true
    const item = document.createElement('div')
    item.className = 'q-msg ' + (role === 'user' ? 'is-user' : 'is-ai')
    const txt = document.createElement('div')
    txt.textContent = text
    item.append(txt)
    if (role === 'assistant') {
      const foot = document.createElement('div')
      foot.className = 'q-msg-foot'
      const copyBtn = document.createElement('button')
      copyBtn.type = 'button'
      copyBtn.className = 'q-copy-btn'
      copyBtn.textContent = '复制'
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(text)
          showToast('已复制', 1400)
        } catch {}
      }
      foot.append(copyBtn)
      item.append(foot)
    }
    feed.insertBefore(item, thinking || null)
    while (feed.querySelectorAll('.q-msg').length > 8) {
      feed.querySelector('.q-msg')?.remove()
    }
    syncStatusUi()
    feed.scrollTop = feed.scrollHeight
  }

  const pingPet = type => {
    try { localStorage.setItem('famila_pet_ping', JSON.stringify({ type, ts: Date.now() })) } catch {}
  }

  const focusInput = () => {
    if (!input) return
    pingPet('focus')
    requestAnimationFrame(() => input.focus())
    setTimeout(() => input.focus(), 60)
  }

  // Dragging via avatar area allows gently repositioning the bar if needed
  avatarWrap?.addEventListener('pointerdown', ev => {
    if (ev.button === 0) void invoke('start_pet_drag')
  })

  pinBtn?.addEventListener('click', async () => {
    pinned = !pinned
    syncPinUi()
    try { await invoke('set_quick_pinned', { pinned }) } catch {}
    showToast(pinned ? '已锁定，点击外部不会收起' : '已取消锁定', 1800)
    focusInput()
  })

  mainBtn?.addEventListener('click', async () => {
    await invoke('hide_quick_bar')
    await invoke('show_main_window')
  })

  clearBtn?.addEventListener('click', () => {
    if (!feed) return
    for (const el of Array.from(feed.querySelectorAll('.q-msg'))) el.remove()
    hasMessages = false
    syncStatusUi()
    focusInput()
  })

  // Upload helper for pasted images or screenshot
  const uploadImageBlob = async (blob, label = '已附带图片') => {
    const r = await fetch('/api/media/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: blob
    })
    if (!r.ok) throw new Error('图片上传失败')
    const meta = await r.json()
    if (pendingAttachment?.previewUrl) URL.revokeObjectURL(pendingAttachment.previewUrl)
    pendingAttachment = { meta, previewUrl: URL.createObjectURL(blob), label }
    renderAttachment()
    focusInput()
  }

  // Paste image directly with Ctrl+V
  input?.addEventListener('paste', async ev => {
    const items = ev.clipboardData?.items
    if (!items) return
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        ev.preventDefault()
        const file = item.getAsFile()
        if (!file) return
        showToast('正在上传图片…', 1500)
        try {
          await uploadImageBlob(file, '剪贴板图片')
          showToast('图片已就绪', 1400)
        } catch {
          showToast('图片上传失败', 2200)
        }
        return
      }
    }
  })

  // Screenshot button
  shotBtn?.addEventListener('click', async () => {
    shotBtn.disabled = true
    try {
      const res = await invoke('capture_screenshot', { mode: 'full' })
      if (!res || res.cancelled || !res.base64) return
      const bin = atob(res.base64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const blob = new Blob([bytes], { type: res.mime || 'image/jpeg' })
      const appName = res.activeWindow?.appName ? `截屏 · ${res.activeWindow.appName}` : '当前截屏'
      await uploadImageBlob(blob, appName)
      showToast('已捕捉当前屏幕', 1600)
    } catch {
      showToast('截屏失败，请重试', 2200)
    } finally {
      shotBtn.disabled = false
    }
  })

  // Voice-to-text inside Quick Bar
  let voiceRecording = false
  let mediaStream = null
  let recorder = null
  let voiceChunks = []
  let voiceMime = 'audio/webm'

  const stopTracks = () => {
    if (mediaStream) {
      try { for (const t of mediaStream.getTracks()) t.stop() } catch {}
      mediaStream = null
    }
  }

  const toggleVoice = async () => {
    if (voiceRecording) {
      const rec = recorder
      recorder = null
      if (rec && rec.state !== 'inactive') rec.stop()
      else { stopTracks(); voiceRecording = false; voiceBtn?.classList.remove('is-recording') }
      return
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast('当前环境不支持麦克风录音', 2200)
      return
    }
    try {
      await invoke('set_quick_busy', { busy: true })
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch {
      void invoke('set_quick_busy', { busy: false })
      showToast('未获得麦克风权限', 2400)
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
      voiceRecording = false
      voiceBtn?.classList.remove('is-recording')
      void invoke('set_quick_busy', { busy: false })
      if (blob.size < 256) { showToast('录音太短', 1600); return }
      showToast('正在转写语音…', 3000)
      try {
        const r = await fetch('/api/voice/transcribe', {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream', 'x-audio-mime': voiceMime },
          body: blob
        })
        const data = await r.json().catch(() => ({}))
        const txt = String(data?.text || '').trim()
        if (!r.ok || !txt) { showToast(data?.error || '未识别到清晰语音', 2200); return }
        if (input) {
          input.value = (input.value ? input.value + ' ' : '') + txt
          autoResizeInput()
          focusInput()
        }
        showToast('已转为文字', 1400)
      } catch {
        showToast('转写失败，请重试', 2200)
      }
    }
    recorder.start(250)
    voiceRecording = true
    voiceBtn?.classList.add('is-recording')
    showToast('正在聆听… 再点麦克风结束', 2400)
  }
  voiceBtn?.addEventListener('click', () => void toggleVoice())

  // Send message
  const submitMessage = async () => {
    const raw = (input?.value || '').trim()
    if (!raw && !pendingAttachment) return
    const text = raw || '请帮我看看这张图'
    const attachments = pendingAttachment?.meta ? [pendingAttachment.meta] : undefined
    if (pendingAttachment?.previewUrl) URL.revokeObjectURL(pendingAttachment.previewUrl)
    pendingAttachment = null
    renderAttachment()
    if (input) {
      input.value = ''
      input.disabled = true
      autoResizeInput()
    }
    appendMsg('user', text)
    pingPet('sending')
    isBusy = true
    syncStatusUi()
    try {
      const r = await fetch('/say', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: crypto.randomUUID(), text, ...(attachments ? { attachments } : {}) })
      })
      if (!r.ok) throw new Error('发送失败')
    } catch {
      isBusy = false
      syncStatusUi()
      appendMsg('assistant', '消息未发出，请检查网络连接。')
    } finally {
      if (input) {
        input.disabled = false
        autoResizeInput()
        focusInput()
      }
    }
  }

  form?.addEventListener('submit', ev => {
    ev.preventDefault()
    void submitMessage()
  })

  input?.addEventListener('input', autoResizeInput)
  input?.addEventListener('keydown', ev => {
    if (ev.isComposing) return
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      void submitMessage()
    }
  })

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      void invoke('hide_quick_bar')
    }
  })

  // Live SSE stream for replies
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
          appendMsg('assistant', msg.content)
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
      isBusy = !isOffline && (phase === 'processing' || phase === 'collecting')
      syncStatusUi()
    } catch {}
  }
  void pollStatus()
  setInterval(pollStatus, 6000)

  if (typeof listen === 'function') {
    void listen('famila-quick-focus', () => {
      focusInput()
      syncWindowHeight()
    })
  }
  void invoke('get_quick_state').then(st => {
    if (st && typeof st.pinned === 'boolean') {
      pinned = st.pinned
      syncPinUi()
    }
  }).catch(() => {})

  autoResizeInput()
  focusInput()
})()
