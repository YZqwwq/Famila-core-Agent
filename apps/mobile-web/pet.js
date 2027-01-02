;(() => {
  const byId = id => document.getElementById(id)
  const invoke = (cmd, args) => window.__TAURI__?.core?.invoke ? window.__TAURI__.core.invoke(cmd, args) : Promise.resolve(null)

  const root = byId('pet-root')
  const body = byId('pet-body')
  const pixelStage = byId('pet-pixel-stage')
  const spriteEl = byId('pet-pixel-sprite')
  const emoteEl = byId('pet-emote')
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

  // Sprite rows (4 cols x 6 rows, 128x128 displayed) & Emote indices (0..4, 32x32 displayed)
  const ROW = { idle: 0, walk: 1, sit: 2, think: 3, work: 4, sleep: 5 }
  const FRAME_MS = { idle: 640, walk: 165, sit: 800, think: 420, work: 260, sleep: 860 }
  const EMOTE = { heart: 0, music: 1, alert: 2, drowsy: 3, spark: 4 }

  // Work / Music foreground app classification
  const WORK_APP_RE = /(clipstudiopaint|csp|photoshop|illustrator|afterfx|premiere|blender|maya|zbrush|substance|figma|aseprite|krita|sai2?|medibang|code|cursor|codex|devenv|idea64|pycharm|webstorm|goland|clion|rider|androidstudio|sublime_text|notepad\+\+|antigravity|winword|excel|powerpnt|wps|notion|obsidian|typora|windowsterminal|powershell|cmd|wt|unity|unrealeditor)/i
  const WORK_TITLE_RE = /(优动漫|clip studio|photoshop|blender|visual studio|codex|figma|obsidian|notion|word|excel)/i
  const MUSIC_APP_RE = /(cloudmusic|qqmusic|spotify|foobar2000|applemusic|kugou|kuwo|yesplaymusic|lx-music)/i
  const MUSIC_TITLE_RE = /(网易云音乐|qq音乐|spotify)/i

  let userContext = 'chill' // 'work' | 'music' | 'chill'
  let runtimeOverride = null // null | 'think' | 'work'
  let instantThinkUntil = 0
  let autoState = 'idle' // 'idle' | 'walk' | 'sit' | 'sleep'
  let drowsyPendingSleep = false
  let facingLeft = false
  let frameIdx = 0
  let lastFrameAt = performance.now()
  let blinkUntil = 0
  let nextBlinkAt = performance.now() + 3800 + Math.random() * 3200
  let doubleBlinkQueued = false
  let stateUntil = performance.now() + 4500
  let lastInteractAt = performance.now()
  let lastMusicNoteAt = performance.now()
  let isDragging = false
  let isHovered = false
  let lastHoverMoveAt = 0
  let perchedCustom = false
  let bubbleTimer = null
  let emoteTimer = null
  let hopTimer = null
  let pettedTimer = null
  let lastCursor = Number(root?.dataset.cursor || 0)

  // Taskbar bounds & destination-driven smooth stroll
  let bounds = null
  let curX = 0
  let curY = 0
  let walkTargetX = null
  let walkStartX = 0
  let lastMoveSendAt = 0

  const syncMenuLabels = () => {
    if (body) body.dataset.form = petForm
    if (menuStroll) {
      const ctxTag = userContext === 'work' ? '（工作中静坐）' : ''
      menuStroll.textContent = strollEnabled ? `✓ 沿任务栏散步${ctxTag}` : '○ 定点呆着'
    }
    if (menuForm) menuForm.textContent = `形态：${FORM_NAMES[petForm] || '像素小人'} ›`
  }
  syncMenuLabels()

  const triggerEmote = (name) => {
    if (!emoteEl || petForm !== 'pixel') return
    const idx = EMOTE[name]
    if (typeof idx !== 'number') return
    emoteEl.style.backgroundPosition = `${-idx * 32}px 0px`
    emoteEl.hidden = false
    emoteEl.classList.remove('is-show')
    void emoteEl.offsetWidth
    emoteEl.classList.add('is-show')
    if (emoteTimer) clearTimeout(emoteTimer)
    emoteTimer = setTimeout(() => {
      emoteEl.hidden = true
      emoteEl.classList.remove('is-show')
    }, 1800)
  }

  const triggerHop = () => {
    if (!body) return
    body.classList.remove('is-hop')
    void body.offsetWidth
    body.classList.add('is-hop')
    if (hopTimer) clearTimeout(hopTimer)
    hopTimer = setTimeout(() => body.classList.remove('is-hop'), 450)
  }

  const triggerLand = () => {
    if (!body) return
    body.classList.remove('is-landing')
    void body.offsetWidth
    body.classList.add('is-landing')
    setTimeout(() => body.classList.remove('is-landing'), 380)
  }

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
        perchedCustom = Math.abs(curY - taskbarY) > 90
      }
    } catch {}
  }

  const activeAnimState = () => {
    if (runtimeOverride) return runtimeOverride
    if (performance.now() < instantThinkUntil) return 'think'
    return autoState
  }

  const OPEN_COLS = {
    idle: [0],
    walk: [0, 1, 2, 3],
    sit: [0],
    think: [0, 1, 0, 3],
    work: [0, 1, 2],
    sleep: [0, 1, 2, 3],
  }
  const BLINK_COL = { idle: 2, sit: 2, think: 2, work: 3 }

  const renderSpriteFrame = (now = performance.now()) => {
    if (!spriteEl) return
    const st = activeAnimState()
    const row = ROW[st] ?? 0
    const blinkCol = BLINK_COL[st]
    const isBlinking = typeof blinkCol === 'number' && now < blinkUntil
    let col = 0
    if (isBlinking) {
      col = blinkCol
    } else {
      const seq = OPEN_COLS[st] || [0]
      col = seq[frameIdx % seq.length]
    }
    spriteEl.style.backgroundPosition = `${-col * 128}px ${-row * 128}px`
    if (body) body.dataset.state = st
    pixelStage?.classList.toggle('is-left', facingLeft && (st === 'walk' || st === 'idle'))
    body?.classList.toggle('is-busy', Boolean(runtimeOverride) || now < instantThinkUntil)
  }

  const setAutoState = (next, durationMs) => {
    autoState = next
    stateUntil = performance.now() + durationMs
    frameIdx = 0
    if (next !== 'walk') walkTargetX = null
    renderSpriteFrame()
  }

  const startDestinationWalk = (targetX) => {
    if (!bounds) {
      setAutoState('idle', 4000)
      return
    }
    const minX = bounds.workX + 18
    const maxX = bounds.workX + bounds.workWidth - bounds.winWidth - 18
    const clamped = Math.max(minX, Math.min(maxX, targetX))
    if (Math.abs(clamped - curX) < 36) {
      setAutoState('sit', 10000)
      return
    }
    walkStartX = curX
    walkTargetX = clamped
    facingLeft = walkTargetX < curX
    autoState = 'walk'
    stateUntil = performance.now() + 14000 // safety timeout; normally finishes on arrival
    frameIdx = 0
    renderSpriteFrame()
  }

  // Causal Markov state transition (purposeful, natural rhythms instead of blind dice!)
  const advanceCausalState = (now) => {
    const idleMs = now - lastInteractAt
    const hour = new Date().getHours()
    const isLateNight = hour >= 23 || hour < 6

    // Step 1: If we just showed the drowsy (...) emote while sitting -> gently curl into SLEEP!
    if (drowsyPendingSleep) {
      drowsyPendingSleep = false
      setAutoState('sleep', 28000)
      return
    }

    // Step 2: Focus / Work Mode -> Quietly sit or peacefully nap beside you, NEVER wander!
    if (userContext === 'work') {
      if (autoState === 'sleep') {
        setAutoState('sleep', 30000)
        return
      }
      if (autoState === 'sit') {
        if (idleMs >= 65000) {
          drowsyPendingSleep = true
          triggerEmote('drowsy')
          stateUntil = now + 3200
          return
        }
        setAutoState('sit', 14000 + Math.random() * 10000)
        return
      }
      // If standing or walking when work starts -> smoothly settle into SIT
      setAutoState('sit', 16000 + Math.random() * 10000)
      return
    }

    // Step 3: Sleep readiness check (always transitions through SIT -> drowsy(...) -> SLEEP!)
    const sleepThreshold = isLateNight ? 55000 : 180000
    if (idleMs >= sleepThreshold) {
      if (autoState === 'sleep') {
        setAutoState('sleep', 26000)
        return
      }
      if (autoState === 'sit') {
        drowsyPendingSleep = true
        triggerEmote('drowsy')
        stateUntil = now + 3200
        return
      }
      // Always sit down first before getting sleepy!
      setAutoState('sit', 6000)
      return
    }

    // Step 4: Causal transition chain in Chill / Music mode
    if (autoState === 'walk') {
      // Just arrived at destination -> always pause briefly & look around before sitting
      setAutoState('idle', 2400 + Math.random() * 1800)
      return
    }
    if (autoState === 'idle') {
      // After standing/looking -> either sit down to rest (60%) or stroll to a new spot (40%)
      if (strollEnabled && !perchedCustom && bounds && Math.random() < 0.45) {
        const minX = bounds.workX + 24
        const maxX = bounds.workX + bounds.workWidth - bounds.winWidth - 24
        const span = Math.max(120, maxX - minX)
        // Pick a purposeful spot 140–360px away (biased away from edges)
        const dir = curX <= minX + 140 ? 1 : curX >= maxX - 140 ? -1 : (Math.random() < 0.5 ? -1 : 1)
        const dist = Math.min(span * 0.45, 140 + Math.random() * 220)
        startDestinationWalk(curX + dir * dist)
      } else {
        setAutoState('sit', 9500 + Math.random() * 9000)
      }
      return
    }
    if (autoState === 'sit') {
      // After resting -> either keep cozying (45%) or stand up to stretch/stroll (55%)
      if (Math.random() < 0.45) {
        setAutoState('sit', 9000 + Math.random() * 8000)
      } else {
        facingLeft = Math.random() < 0.4
        setAutoState('idle', 3200 + Math.random() * 2400)
      }
      return
    }
    // Waking naturally from sleep if idle timer reset
    setAutoState('sit', 8000)
  }

  // Main animation + eased destination-stroll loop
  let lastTick = performance.now()
  const tick = (now) => {
    const dt = Math.min(100, Math.max(0, now - lastTick))
    lastTick = now

    if (instantThinkUntil && now >= instantThinkUntil) {
      instantThinkUntil = 0
      renderSpriteFrame()
    }

    const st = activeAnimState()
    const busyNow = Boolean(runtimeOverride) || now < instantThinkUntil

    // Occasional pixel ♪ note when user is listening to music!
    if (!isDragging && !busyNow && userContext === 'music' && st !== 'sleep' && now - lastMusicNoteAt > 24000) {
      lastMusicNoteAt = now + Math.random() * 10000
      triggerEmote('music')
    }

    if (isHovered && now - lastHoverMoveAt > 3200) {
      isHovered = false
    }

    if (!isDragging && !busyNow && !isHovered && now >= stateUntil) {
      advanceCausalState(now)
    }

    const curSt = activeAnimState()
    let needRender = false

    // Natural independent blink scheduler (every 4.0–7.5s, crisp 140ms blink, occasional cute double-blink)
    if (typeof BLINK_COL[curSt] === 'number') {
      if (blinkUntil > 0 && now >= blinkUntil) {
        blinkUntil = 0
        needRender = true
        if (doubleBlinkQueued) {
          doubleBlinkQueued = false
          nextBlinkAt = now + 150
        } else {
          nextBlinkAt = now + 4000 + Math.random() * 3600
        }
      } else if (blinkUntil === 0 && now >= nextBlinkAt) {
        blinkUntil = now + 140
        if (!doubleBlinkQueued && Math.random() < 0.18) doubleBlinkQueued = true
        needRender = true
      }
    } else if (blinkUntil > 0) {
      blinkUntil = 0
      doubleBlinkQueued = false
      needRender = true
    }

    const stepMs = FRAME_MS[curSt] || 550
    if (now - lastFrameAt >= stepMs) {
      frameIdx = (frameIdx + 1) % 4
      lastFrameAt = now
      needRender = true
    }
    if (needRender) renderSpriteFrame(now)

    // Destination-driven eased stroll along Windows taskbar
    if (
      !isDragging &&
      !busyNow &&
      !isHovered &&
      curSt === 'walk' &&
      walkTargetX !== null &&
      strollEnabled &&
      !perchedCustom &&
      bounds &&
      petForm === 'pixel'
    ) {
      const rem = walkTargetX - curX
      const absRem = Math.abs(rem)
      if (absRem <= 3) {
        curX = walkTargetX
        walkTargetX = null
        // Arrived smoothly -> transition straight to IDLE breath pause!
        setAutoState('idle', 2400 + Math.random() * 1800)
      } else {
        const traveled = Math.abs(curX - walkStartX)
        // Smooth ease-in (first 24px) & ease-out (last 36px) so footsteps feel natural
        const rampIn = Math.min(1, 0.45 + traveled / 24)
        const rampOut = Math.min(1, 0.38 + absRem / 36)
        const speed = 38 * Math.min(rampIn, rampOut)
        const dir = rem > 0 ? 1 : -1
        facingLeft = dir < 0
        curX += dir * speed * (dt / 1000)
        const targetY = bounds.workY + bounds.workHeight - bounds.winHeight + 8
        if (now - lastMoveSendAt >= 33) {
          lastMoveSendAt = now
          void invoke('set_pet_position', { x: Math.round(curX), y: Math.round(targetY) })
        }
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
  const wakeUp = (toState = 'idle') => {
    lastInteractAt = performance.now()
    drowsyPendingSleep = false
    if (autoState === 'sleep') {
      setAutoState(toState, 7500)
    }
  }

  // Head-pat gesture detection (smooth left-right strokes over upper half of pet!)
  let patLastX = null
  let patLastDir = 0
  let patReversals = 0
  let patWindowStart = 0
  let lastPatAt = 0

  const handleHeadPat = (localX, localY) => {
    if (isDragging || petForm !== 'pixel') return
    const headLimitY = autoState === 'sleep' ? 105 : autoState === 'sit' || autoState === 'work' ? 88 : 74
    if (localY > headLimitY) {
      patLastX = null
      patReversals = 0
      return
    }
    const now = performance.now()
    if (now - lastPatAt < 1400) return
    if (patLastX === null) {
      patLastX = localX
      patWindowStart = now
      return
    }
    const dx = localX - patLastX
    if (Math.abs(dx) < 6) return
    const dir = dx > 0 ? 1 : -1
    if (now - patWindowStart > 950) {
      patReversals = 0
      patWindowStart = now
    }
    if (patLastDir !== 0 && dir !== patLastDir) {
      patReversals++
    }
    patLastDir = dir
    patLastX = localX

    if (patReversals >= 3) {
      patReversals = 0
      lastPatAt = now
      lastInteractAt = now
      drowsyPendingSleep = false
      if (autoState === 'sleep') setAutoState('sit', 10000)
      else if (autoState === 'walk') setAutoState('idle', 4500)
      triggerHop()
      triggerEmote(userContext === 'music' ? 'music' : 'heart')
      body?.classList.add('is-petted')
      if (pettedTimer) clearTimeout(pettedTimer)
      pettedTimer = setTimeout(() => body?.classList.remove('is-petted'), 1500)
    }
  }

  // Click / Drag / Double-click / Right-click / Hover gaze / Head-pat on pet body
  let dragWatchTimer = null
  const endDrag = (withLand = true) => {
    if (!isDragging && !body?.classList.contains('is-dragging')) return
    isDragging = false
    if (dragWatchTimer) { clearTimeout(dragWatchTimer); dragWatchTimer = null }
    body?.classList.remove('is-dragging')
    if (withLand) triggerLand()
    void refreshBounds(false)
  }

  window.addEventListener('pointerup', () => endDrag(true))
  window.addEventListener('mouseup', () => endDrag(true))
  window.addEventListener('pointercancel', () => endDrag(false))
  window.addEventListener('blur', () => { isHovered = false; endDrag(false) })
  document.addEventListener('pointerleave', () => { isHovered = false })
  document.addEventListener('pointermove', ev => {
    if (isDragging && (ev.buttons & 1) === 0) endDrag(true)
  })

  if (body) {
    let downX = 0, downY = 0, moved = false, clickTimer = null
    body.addEventListener('pointerenter', () => {
      isHovered = true
      lastHoverMoveAt = performance.now()
      patLastX = null
      patReversals = 0
      if (autoState === 'walk' && !isDragging) {
        // Pause walking politely to look at you!
        setAutoState('idle', 3500)
      }
    })
    body.addEventListener('pointerleave', () => {
      isHovered = false
      patLastX = null
      patReversals = 0
    })
    body.addEventListener('pointerdown', ev => {
      closeMenu()
      if (ev.button !== 0) return
      downX = ev.screenX
      downY = ev.screenY
      moved = false
      wakeUp()
    })
    body.addEventListener('pointermove', ev => {
      lastHoverMoveAt = performance.now()
      if ((ev.buttons & 1) === 1) {
        if (!moved && Math.hypot(ev.screenX - downX, ev.screenY - downY) >= 5) {
          moved = true
          isDragging = true
          walkTargetX = null
          body.classList.add('is-dragging')
          if (dragWatchTimer) clearTimeout(dragWatchTimer)
          dragWatchTimer = setTimeout(() => endDrag(true), 2500)
          void invoke('start_pet_drag').finally(() => {
            setTimeout(() => endDrag(true), 120)
          })
        }
        return
      }
      if (isDragging) {
        endDrag(true)
        return
      }
      // Passive hover: gentle gaze turn + head-pat detection
      const rect = body.getBoundingClientRect()
      const lx = ev.clientX - rect.left
      const ly = ev.clientY - rect.top
      if (autoState === 'idle' && !runtimeOverride) {
        const wantLeft = lx < rect.width * 0.44
        const wantRight = lx > rect.width * 0.56
        if (wantLeft && !facingLeft) { facingLeft = true; renderSpriteFrame() }
        else if (wantRight && facingLeft) { facingLeft = false; renderSpriteFrame() }
      }
      handleHeadPat(lx, ly)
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
      if (bubble) bubble.hidden = true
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
    else if (autoState === 'walk') setAutoState('idle', 5000)
    showBubble(strollEnabled ? '开始沿任务栏散步（工作时自动静坐）' : '已切换为定点陪伴', 2400)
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

  // Instant cross-window reaction when user opens Quick Bar or sends a message!
  window.addEventListener('storage', ev => {
    if (ev.key !== 'famila_pet_ping' || !ev.newValue) return
    try {
      const ping = JSON.parse(ev.newValue)
      if (ping?.type === 'sending') {
        wakeUp('idle')
        instantThinkUntil = performance.now() + 9000
        walkTargetX = null
        facingLeft = false
        renderSpriteFrame()
      } else if (ping?.type === 'focus') {
        wakeUp('idle')
        if (autoState === 'walk') setAutoState('idle', 5000)
      }
    } catch {}
  })

  // Live SSE replies -> wake pet + happy hop + pixel ! emote + speech bubble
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
          wakeUp('idle')
          runtimeOverride = null
          instantThinkUntil = 0
          setAutoState(userContext === 'work' ? 'sit' : 'idle', 8000)
          triggerHop()
          triggerEmote('alert')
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

  // Live runtime status + foreground work/music context polling
  const pollContextAndStatus = async () => {
    // 1. Check user's active desktop app for work/music awareness
    try {
      const aw = await invoke('get_active_window')
      const appName = String(aw?.appName || '')
      const title = String(aw?.windowTitle || '')
      const nextCtx =
        (WORK_APP_RE.test(appName) || WORK_TITLE_RE.test(title)) ? 'work'
        : (MUSIC_APP_RE.test(appName) || MUSIC_TITLE_RE.test(title)) ? 'music'
        : 'chill'
      if (nextCtx !== userContext) {
        userContext = nextCtx
        syncMenuLabels()
        if (userContext === 'work' && autoState === 'walk') {
          // Immediately settle quietly into SIT when user focuses a work app
          setAutoState('sit', 18000)
        } else if (userContext === 'music' && autoState !== 'sleep') {
          lastMusicNoteAt = performance.now() - 21000
        }
      }
    } catch {}

    // 2. Check Famila runtime state (THINK / WORK)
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
        wakeUp('idle')
        instantThinkUntil = 0
        frameIdx = 0
        renderSpriteFrame()
        if (runtimeOverride === 'work') triggerEmote('spark')
      } else if (!runtimeOverride && prev) {
        setAutoState(userContext === 'work' ? 'sit' : 'idle', 7000)
      }
    } catch {}
  }
  void pollContextAndStatus()
  setInterval(pollContextAndStatus, 4000)

  renderSpriteFrame()
  void refreshBounds(true)
  setInterval(() => {
    if (!isDragging && activeAnimState() !== 'walk') void refreshBounds(false)
  }, 60000)
  requestAnimationFrame(tick)
})()
