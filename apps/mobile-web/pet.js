;(() => {
  const byId = id => document.getElementById(id)
  const invoke = (cmd, args) => window.__TAURI__?.core?.invoke ? window.__TAURI__.core.invoke(cmd, args) : Promise.resolve(null)

  const root = byId('pet-root')
  const body = byId('pet-body')
  const pixelStage = byId('pet-pixel-stage')
  const spriteEl = byId('pet-pixel-sprite')
  const portraitImg = byId('pet-portrait-img')
  const bubble = byId('pet-bubble')
  const bubbleText = byId('pet-bubble-text')
  const menu = byId('pet-menu')
  const menuStroll = byId('pet-menu-stroll')
  const menuForm = byId('pet-menu-form')
  const menuQuick = byId('pet-menu-quick')
  const menuMain = byId('pet-menu-main')
  const menuClose = byId('pet-menu-close')

  const FORM_KEY = 'famila_pet_form_v2'
  const STROLL_KEY = 'famila_pet_stroll'
  const FORMS = ['pixel', 'portrait', 'geo']
  const FORM_NAMES = { pixel: '像素小人', portrait: '角色立绘', geo: '几何核心' }

  let petForm = 'pixel'
  let strollEnabled = true
  try {
    const sf = localStorage.getItem(FORM_KEY)
    if (FORMS.includes(sf)) petForm = sf
    const ss = localStorage.getItem(STROLL_KEY)
    if (ss === '0') strollEnabled = false
  } catch {}

  if (portraitImg) {
    portraitImg.onerror = () => {
      portraitImg.hidden = true
      const fb = byId('pet-portrait-fallback')
      if (fb) fb.hidden = false
    }
  }

  const syncMenuLabels = () => {
    if (body) body.dataset.form = petForm
    if (menuStroll) menuStroll.textContent = strollEnabled ? '✓ 沿任务栏散步' : '○ 定点呆着'
    if (menuForm) menuForm.textContent = `形态：${FORM_NAMES[petForm] || '像素小人'} ›`
  }
  syncMenuLabels()

  // Sprite row indices in pet-sprites.png (4 cols x 6 rows, 128x128 per displayed frame)
  const ROW = { idle: 0, walk: 1, sit: 2, think: 3, work: 4, sleep: 5 }
  const FRAME_MS = { idle: 620, walk: 170, sit: 760, think: 420, work: 260, sleep: 820 }

  let runtimeOverride = null // null | 'think' | 'work'
  let autoState = 'idle' // 'idle' | 'walk' | 'sit' | 'sleep'
  let facingLeft = false
  let frameIdx = 0
  let lastFrameAt = performance.now()
  let stateUntil = performance.now() + 5500
  let lastInteractAt = performance.now()
  let isDragging = false
  let perchedCustom = false
  let bubbleTimer = null
  let lastCursor = Number(root?.dataset.cursor || 0)

  // Monitor bounds & live pet position (logical coordinates)
  let bounds = null
  let curX = 0
  let curY = 0
  let walkDir = -1 // -1 left, +1 right
  let lastMoveSendAt = 0

  const refreshBounds = async (snapToTaskbar = false) => {
    try {
      const b = await invoke('get_pet_screen_bounds')
      if (!b || !Number.isFinite(b.workWidth)) return
      bounds = b
      curX = Number(b.winX) || 0
      curY = Number(b.winY) || 0
      const taskbarY = b.workY + b.workHeight - b.winHeight + 8
      if (snapToTaskbar) {
        curY = taskbarY
        perchedCustom = false
        await invoke('set_pet_position', { x: curX, y: curY })
      } else {
        // If user dragged pet up into mid-screen, respect perched custom position
        perchedCustom = Math.abs(curY - taskbarY) > 90
      }
    } catch {}
  }

  const activeAnimState = () => runtimeOverride || autoState

  const renderSpriteFrame = () => {
    if (!spriteEl) return
    const st = activeAnimState()
    const row = ROW[st] ?? 0
    const col = frameIdx % 4
    spriteEl.style.backgroundPosition = `${-col * 128}px ${-row * 128}px`
    if (body) body.dataset.state = st
    pixelStage?.classList.toggle('is-left', facingLeft && (st === 'walk' || st === 'idle'))
    body?.classList.toggle('is-busy', Boolean(runtimeOverride))
  }

  const pickNextAutoState = (now) => {
    const idleMs = now - lastInteractAt
    const hour = new Date().getHours()
    const isLateNight = hour >= 23 || hour < 6
    const sleepThreshold = isLateNight ? 45000 : 180000
    if (idleMs >= sleepThreshold) {
      autoState = 'sleep'
      stateUntil = now + 22000
      return
    }
    const r = Math.random()
    if (strollEnabled && !perchedCustom && bounds && r < 0.42) {
      autoState = 'walk'
      // Pick direction away from edges
      const minX = bounds.workX + 12
      const maxX = bounds.workX + bounds.workWidth - bounds.winWidth - 12
      if (curX <= minX + 120) walkDir = 1
      else if (curX >= maxX - 120) walkDir = -1
      else walkDir = Math.random() < 0.5 ? -1 : 1
      facingLeft = walkDir < 0
      stateUntil = now + 2600 + Math.random() * 3400
    } else if (r < 0.72) {
      autoState = 'sit'
      stateUntil = now + 7000 + Math.random() * 8000
    } else {
      autoState = 'idle'
      facingLeft = Math.random() < 0.35
      stateUntil = now + 4500 + Math.random() * 5500
    }
  }

  // Main animation + strolling loop (~24 fps when walking, ultra-light when idle)
  let lastTick = performance.now()
  const tick = (now) => {
    const dt = Math.min(100, Math.max(0, now - lastTick))
    lastTick = now

    if (!isDragging && !runtimeOverride && now >= stateUntil) {
      pickNextAutoState(now)
      frameIdx = 0
      lastFrameAt = now
    }

    const st = activeAnimState()
    const stepMs = FRAME_MS[st] || 500
    if (now - lastFrameAt >= stepMs) {
      frameIdx = (frameIdx + 1) % 4
      lastFrameAt = now
      renderSpriteFrame()
    }

    // Smooth stroll along Windows taskbar when in 'walk' state
    if (!isDragging && !runtimeOverride && st === 'walk' && strollEnabled && !perchedCustom && bounds && petForm === 'pixel') {
      const speedPxPerSec = 38
      curX += walkDir * speedPxPerSec * (dt / 1000)
      const minX = bounds.workX + 12
      const maxX = bounds.workX + bounds.workWidth - bounds.winWidth - 12
      if (curX <= minX) { curX = minX; walkDir = 1; facingLeft = false }
      else if (curX >= maxX) { curX = maxX; walkDir = -1; facingLeft = true }
      const targetY = bounds.workY + bounds.workHeight - bounds.winHeight + 8
      if (now - lastMoveSendAt >= 33) {
        lastMoveSendAt = now
        void invoke('set_pet_position', { x: Math.round(curX), y: Math.round(targetY) })
      }
    }

    requestAnimationFrame(tick)
  }

  const showBubble = (text, ms = 8000) => {
    if (!bubble || !bubbleText || !text) return
    bubbleText.textContent = String(text).trim()
    bubble.hidden = false
    if (bubbleTimer) clearTimeout(bubbleTimer)
    if (ms > 0) bubbleTimer = setTimeout(() => { bubble.hidden = true }, ms)
  }

  const closeMenu = () => { if (menu) menu.hidden = true }
  const wakeUp = () => {
    lastInteractAt = performance.now()
    if (autoState === 'sleep') {
      autoState = 'idle'
      stateUntil = performance.now() + 6000
      frameIdx = 0
      renderSpriteFrame()
    }
  }

  // Click / Drag / Double-click / Right-click on the pet figure
  if (body) {
    let downX = 0, downY = 0, moved = false, clickTimer = null
    body.addEventListener('pointerdown', ev => {
      closeMenu()
      if (ev.button !== 0) return
      downX = ev.screenX
      downY = ev.screenY
      moved = false
      wakeUp()
    })
    body.addEventListener('pointermove', ev => {
      if (ev.buttons !== 1 || moved) return
      if (Math.hypot(ev.screenX - downX, ev.screenY - downY) >= 5) {
        moved = true
        isDragging = true
        void invoke('start_pet_drag').finally(() => {
          setTimeout(() => {
            isDragging = false
            void refreshBounds(false)
          }, 180)
        })
      }
    })
    body.addEventListener('click', () => {
      if (moved) { moved = false; return }
      wakeUp()
      if (clickTimer) {
        clearTimeout(clickTimer)
        clickTimer = null
        void invoke('show_main_window')
        return
      }
      clickTimer = setTimeout(() => {
        clickTimer = null
        void invoke('open_quick_bar')
      }, 220)
    })
    body.addEventListener('contextmenu', ev => {
      ev.preventDefault()
      wakeUp()
      if (menu) menu.hidden = !menu.hidden
    })
  }

  document.addEventListener('pointerdown', ev => {
    if (menu && !menu.hidden && !menu.contains(ev.target)) closeMenu()
  })

  bubble?.addEventListener('click', () => {
    bubble.hidden = true
    wakeUp()
    void invoke('open_quick_bar')
  })

  menuStroll?.addEventListener('click', () => {
    strollEnabled = !strollEnabled
    try { localStorage.setItem(STROLL_KEY, strollEnabled ? '1' : '0') } catch {}
    syncMenuLabels()
    closeMenu()
    if (strollEnabled) void refreshBounds(true)
    else if (autoState === 'walk') { autoState = 'idle'; renderSpriteFrame() }
    showBubble(strollEnabled ? '开始沿任务栏自由散步' : '已切换为定点陪伴', 2200)
  })

  menuForm?.addEventListener('click', () => {
    const idx = (FORMS.indexOf(petForm) + 1) % FORMS.length
    petForm = FORMS[idx]
    try { localStorage.setItem(FORM_KEY, petForm) } catch {}
    syncMenuLabels()
    closeMenu()
    showBubble(`已切换：${FORM_NAMES[petForm]}`, 2000)
  })

  menuQuick?.addEventListener('click', () => {
    closeMenu()
    void invoke('open_quick_bar')
  })

  menuMain?.addEventListener('click', () => {
    closeMenu()
    void invoke('show_main_window')
  })

  menuClose?.addEventListener('click', () => {
    closeMenu()
    void invoke('set_pet_mode', { enabled: false })
  })

  // Live SSE replies -> wake pet + lightweight speech bubble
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
          wakeUp()
          runtimeOverride = null
          autoState = 'idle'
          stateUntil = performance.now() + 7000
          renderSpriteFrame()
          showBubble(msg.content, 8500)
        }
      } catch {}
    }
    sse.onerror = () => {
      try { sse?.close() } catch {}
      setTimeout(connectFeed, 4000)
    }
  }
  connectFeed()

  // Live runtime status polling -> bind THINK / WORK animations
  const pollStatus = async () => {
    try {
      const r = await fetch('/api/status', { cache: 'no-store' })
      if (!r.ok) return
      const st = await r.json()
      const offline = st.agentOnline === false
      const phase = st.runtime?.phase
      const activeTasks = Array.isArray(st.tasks)
        ? st.tasks.filter(t => t.status === 'running' || t.status === 'queued').length
        : 0
      const prev = runtimeOverride
      if (!offline && activeTasks > 0) runtimeOverride = 'work'
      else if (!offline && (phase === 'processing' || phase === 'collecting')) runtimeOverride = 'think'
      else runtimeOverride = null
      if (runtimeOverride && runtimeOverride !== prev) {
        wakeUp()
        frameIdx = 0
        renderSpriteFrame()
      } else if (!runtimeOverride && prev) {
        autoState = 'idle'
        stateUntil = performance.now() + 5000
        renderSpriteFrame()
      }
    } catch {}
  }
  void pollStatus()
  setInterval(pollStatus, 4000)

  renderSpriteFrame()
  void refreshBounds(true)
  requestAnimationFrame(tick)
})()
