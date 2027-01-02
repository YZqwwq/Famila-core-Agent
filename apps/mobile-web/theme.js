;(() => {
  const KEY = 'famila-theme'
  const VALID = new Set(['auto', 'light', 'dark'])
  const LABELS = { auto: '跟随系统', light: '浅色模式', dark: '深色模式' }
  const SHORT_LABELS = { auto: '自动', light: '浅色', dark: '深色' }
  const mq = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null

  function readStored() {
    try {
      const direct = localStorage.getItem(KEY)
      if (direct && VALID.has(direct)) return direct
      // Migrate any legacy per-user dashboard theme choice seamlessly.
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k && k.startsWith('famila-dashboard-theme:')) {
          const val = localStorage.getItem(k)
          if (val && VALID.has(val)) {
            localStorage.setItem(KEY, val)
            return val
          }
        }
      }
    } catch {}
    return 'auto'
  }

  let mode = readStored()
  const listeners = new Set()

  function resolveMode(m) {
    if (m === 'light' || m === 'dark') return m
    return mq && mq.matches ? 'dark' : 'light'
  }

  function apply(nextMode) {
    mode = VALID.has(nextMode) ? nextMode : 'auto'
    const resolved = resolveMode(mode)
    const root = document.documentElement
    root.dataset.theme = mode
    root.dataset.resolvedTheme = resolved
    root.style.colorScheme = resolved
    const bg = resolved === 'dark' ? '#0b0d12' : '#fbfcfd'
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      meta.content = bg
    }
    for (const fn of listeners) {
      try { fn(mode, resolved) } catch {}
    }
  }

  function set(nextMode) {
    const clean = VALID.has(nextMode) ? nextMode : 'auto'
    try {
      localStorage.setItem(KEY, clean)
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k && k.startsWith('famila-dashboard-theme:')) localStorage.setItem(k, clean)
      }
    } catch {}
    apply(clean)
    return clean
  }

  function cycle() {
    const resolved = resolveMode(mode)
    // Intuitive toggle: if currently light -> dark; if currently dark -> light (auto can be chosen in Settings)
    return set(resolved === 'dark' ? 'light' : 'dark')
  }

  apply(mode)

  if (mq) {
    const onMq = () => { if (mode === 'auto') apply('auto') }
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq)
    else if (typeof mq.addListener === 'function') mq.addListener(onMq)
  }

  window.addEventListener('storage', (ev) => {
    if (ev.key === KEY || (ev.key && ev.key.startsWith('famila-dashboard-theme:'))) {
      const next = ev.newValue && VALID.has(ev.newValue) ? ev.newValue : readStored()
      if (next !== mode) apply(next)
    }
  })

  window.familaTheme = {
    get: () => mode,
    resolved: () => resolveMode(mode),
    set,
    cycle,
    label: (m = mode) => LABELS[m] || LABELS.auto,
    shortLabel: (m = mode) => SHORT_LABELS[m] || SHORT_LABELS.auto,
    subscribe: (fn) => {
      if (typeof fn !== 'function') return () => {}
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
  }
})()
