/* global byId, formatClock, formatDayKey, formatDuration, mountAttendance, mountDevices, mountMemory, mountPersona, openDocument, pendingMessageStore */
;(() => {
  const board = byId('dashboard')
  const screen = byId('board-screen')
  const details = byId('board-details')
  const userId = board.dataset.userId
  const headers = { 'x-dashboard-user': userId }
  let state = JSON.parse(board.dataset.state)
  const owner = state.identity.role === 'owner'
  const metricNames = { talk: '对话轮次', latency: '回复耗时', ...(owner ? { cost: '模型费用' } : {}) }
  const titles = {
    ...metricNames,
    tasks: '任务与交付',
    memory: '关键记忆',
    ...(owner ? { attendance: '工时与加班', persona: '人物设定卡', devices: '远端设备' } : {}),
    system: owner ? '运行与异常' : '运行状态',
    ...(owner ? { scene: '近期动态' } : {}),
    settings: '设置'
  }
  const day = 86400000
  const arrow = '<i class="fm-ar" aria-hidden="true"></i>'
  const escape = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
    )
  const btn = (action, body, cls = '', extra = '') =>
    `<button type="button" class="${cls}" data-do="${action}" ${extra}>${body}</button>`
  const link = (key, tail = '') =>
    `<a href="#${key}" class="fm-pair fm-li"><span>${titles[key]}</span><span class="fm-tail">${tail}${arrow}</span></a>`
  const row = (name, value) => `<div class="fm-rule fm-pair"><span>${name}</span><span>${value}</span></div>`
  const section = (name, body) =>
    (name ? `<h2 class="fm-group">${name}</h2>` : '') + `<div class="fm-sect">${body}</div>`
  const sum = (list) => list.reduce((a, b) => a + b, 0)
  const shortDate = (ms) => {
    const [, month, day] = formatDayKey(ms).split('-')
    return Number(month) + '月' + Number(day) + '日'
  }
  const stamp = (ms) =>
    ms ? (formatDayKey(ms) === formatDayKey(state.checkedAt) ? '' : shortDate(ms) + ' ') + formatClock(ms) : ''
  const money = (micro, precise = false) =>
    '¥' +
    (micro / 1e6)
      .toFixed(micro && (micro < 10000 || (precise && micro % 10000)) ? 6 : 2)
      .replace(/(\.\d{2}\d*?)0+$/, '$1')
  const amount = (k, v) => {
    if (v == null) return '—'
    if (k === 'cost') return '<span class="fm-currency">¥</span>' + (v && v < 10000 ? '&lt;0.01' : money(v).slice(1))
    return (
      (k === 'latency' ? (v / 1000).toFixed(1) : v) +
      '<span class="fm-unit">' +
      (k === 'latency' ? '秒' : '轮') +
      '</span>'
    )
  }
  let page,
    metrics,
    refreshing,
    reading,
    stale = false,
    metricsError = false,
    acting = false,
    budgetEditing = false,
    budgetDraft = '',
    budgetNote = '',
    budgetError = false
  let week = false
  const current = () => (week ? metrics?.week : metrics?.today)
  const total = (k) => (!current() ? null : k === 'latency' ? current().medianMs : sum(current()[k]))
  const themeKey = 'famila-dashboard-theme:' + userId
  const themeApi = window.familaTheme
  let theme = themeApi ? themeApi.get() : 'auto'
  if (!themeApi) {
    try {
      theme = localStorage.getItem(themeKey) || theme
    } catch {}
  }
  const applyTheme = () => {
    if (themeApi) {
      theme = themeApi.get()
      return
    }
    document.documentElement.dataset.theme = theme
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      meta.content = getComputedStyle(document.documentElement).getPropertyValue('--base').trim()
    }
  }
  applyTheme()
  if (themeApi) {
    themeApi.subscribe((next) => {
      theme = next
      if (page === 'settings') render(true)
      else syncSidebarThemeBtn()
    })
  } else {
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme)
  }

  const SIDE_ICONS = {
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
    memory: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 2.7 1.5 5 3.8 6.2L9 20h6l.2-4.8A7 7 0 0 0 12 2z"/><path d="M9.5 22h5"/></svg>',
    persona: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
    devices: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    attendance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    radar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="m7 14 4-4 3 3 6-7"/></svg>',
    tasks: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 7 2 2 4-4M13 7h7M4 17l2 2 4-4M13 17h7"/></svg>',
    scene: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
    system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>'
  }

  function resolvedDark() {
    if (themeApi) return themeApi.resolved() === 'dark'
    return theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches)
  }

  function syncSidebarThemeBtn() {
    const btnEl = screen.querySelector('[data-do="theme-cycle"]')
    if (!btnEl) return
    const dark = resolvedDark()
    btnEl.innerHTML = `<span class="fm-side-ico">${dark ? SIDE_ICONS.sun : SIDE_ICONS.moon}</span><span>${dark ? '切换浅色' : '切换深色'}</span>`
  }

  function renderDesktopSidebar() {
    const statusDot = stale ? 'amber' : !state.agentOnline ? 'red' : state.onBackup ? 'amber' : 'green'
    const statusLabel = stale ? '状态未知' : !state.agentOnline ? '暂不可用' : state.onBackup ? '备用通道' : '在线'
    const isHomeActive = page === 'home' || Object.hasOwn(metricNames, page)
    const navItem = (href, icon, label, active, key = '') =>
      `<a class="fm-side-link${active ? ' is-active' : ''}" href="${href}"${key ? ` data-nav="${key}"` : ''}><span class="fm-side-ico">${SIDE_ICONS[icon]}</span><span>${label}</span></a>`
    const dark = resolvedDark()
    const fallbackSvg = '<svg class="famila-mark" viewBox="0 0 64 64" aria-hidden="true"><path fill="#fff" d="M10 33 12 14q1-3 4-1l11 7q6-1 11 0l10-7q3-2 4 1l2 19C59 59 5 59 10 33Z"/><path fill="#cecaff" d="m16 19 7 4-8 5zm32 0-7 4 8 5z"/><g fill="#303568"><ellipse cx="23" cy="34" rx="2.3" ry="3.5"/><ellipse cx="41" cy="34" rx="2.3" ry="3.5"/></g><path d="M28 39q4 5 8 0" stroke="#303568" fill="none" stroke-width="2" stroke-linecap="round"/><path d="m33 6 2 6 5 2-5 2-2 6-2-6-5-2 5-2Z" fill="#ffe295"/></svg>'
    const dotClass = statusDot === 'green' ? 'online' : 'offline'
    return `<aside class="fm-sidebar" aria-label="工作区导航">
      <div class="fm-side-head">
        <a class="fm-side-brand" href="/">
          <span class="avatar avatar-sm fm-side-avatar" aria-hidden="true">${fallbackSvg}<img class="famila-avatar-img fm-side-av-img" src="/api/avatar" alt=""><span class="presence-dot ${dotClass}"></span></span>
          <span class="fm-side-brand-text">
            <strong>Famila</strong>
            <span class="fm-side-state fm-${statusDot}">${statusLabel}</span>
          </span>
        </a>
      </div>
      <nav class="fm-side-nav" aria-label="主要视图">
        ${navItem('/', 'chat', '对话', false, 'chat')}
        ${navItem('#home', 'home', '仪表盘', isHomeActive, 'home')}
        ${navItem('#memory', 'memory', '关键记忆', page === 'memory', 'memory')}
        ${owner ? navItem('#persona', 'persona', '人物设定卡', page === 'persona', 'persona') : ''}
        ${owner ? navItem('#devices', 'devices', '远端设备', page === 'devices', 'devices') : ''}
        ${owner ? navItem('#attendance', 'attendance', '工时与加班', page === 'attendance', 'attendance') : ''}
        ${owner ? navItem('/radar', 'radar', 'A股雷达', false, 'radar') : ''}
        ${navItem('#tasks', 'tasks', '任务与交付', page === 'tasks', 'tasks')}
        ${navItem('#settings', 'settings', '设置', page === 'settings', 'settings')}
        <div class="fm-side-sep" aria-hidden="true"></div>
        ${owner ? navItem('#scene', 'scene', '近期动态', page === 'scene', 'scene') : ''}
        ${navItem('#system', 'system', owner ? '运行与异常' : '运行状态', page === 'system', 'system')}
      </nav>
      <div class="fm-side-bottom">
        <button type="button" class="fm-side-theme" data-do="theme-cycle" aria-label="切换浅色或深色外观">
          <span class="fm-side-ico">${dark ? SIDE_ICONS.sun : SIDE_ICONS.moon}</span>
          <span>${dark ? '切换浅色' : '切换深色'}</span>
        </button>
        <div class="fm-side-user">${escape(state.identity.label)}</div>
      </div>
    </aside>`
  }

  function period() {
    const end = metrics?.today.start ?? state.checkedAt
    const date = week
      ? shortDate(end - 6 * day) + ' – ' + shortDate(end)
      : shortDate(end) +
        '　' +
        new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', weekday: 'short' }).format(end)
    return `<div class="fm-period fm-pair"><span>${date}</span><div class="fm-switch" role="group" aria-label="统计范围">
      ${btn('day', '今天', '', `aria-pressed="${!week}"`)}${btn('week', '近 7 天', '', `aria-pressed="${week}"`)}</div></div>`
  }

  // Missing reply times are gaps. Never turn empty days into instantaneous replies.
  function wave(k, large = false) {
    const values = current()?.[k] ?? []
    const numeric = values.filter(Number.isFinite)
    if (!numeric.length) return '<span></span>'
    const top = Math.max(...numeric)
    const bottom = k === 'latency' ? Math.min(...numeric) : 0
    const w = large ? 346 : 115,
      h = large ? 130 : 34,
      pad = large ? 7 : 4
    const points = values.map((v, i) => {
      if (v == null) return null
      const x = values.length === 1 ? w / 2 : (i / (values.length - 1)) * (w - 2 * pad) + pad
      const y = top === bottom ? h / 2 : h - pad - ((v - bottom) / (top - bottom)) * (h - 2 * pad)
      return x.toFixed(2) + ',' + y.toFixed(2)
    })
    const gradient = 'area-' + k
    const runs = points
      .join(' ')
      .trim()
      .split(/  +/)
      .map((run) => run.split(' '))
    const paths = runs
      .map((run) => {
        const x0 = run[0].split(',')[0],
          x1 = run.at(-1).split(',')[0]
        if (run.length === 1) return `<circle cx="${x0}" cy="${run[0].split(',')[1]}" r="2" fill="currentColor"/>`
        const d = 'M' + run.join(' L')
        return `<path fill="url(#${gradient})" d="${d} L${x1},${h} L${x0},${h} Z"/>
        <path d="${d}" stroke="currentColor" stroke-width="${large ? 2 : 1.6}" fill="none" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`
      })
      .join('')
    const [x, y] = runs.at(-1).at(-1).split(',')
    return `<svg class="${large ? 'fm-bigchart' : 'fm-wave'}" role="img" aria-label="${metricNames[k]}趋势" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <defs><linearGradient id="${gradient}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".18"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
      ${paths}<circle class="cursor" cx="${x}" cy="${y}" r="${large ? 3.8 : 2.4}" fill="currentColor"/></svg>`
  }
  function taskSummary() {
    const t = state.tasks
    if (!t) return '暂不可用'
    if (t.waiting) return `<strong class="fm-amber">${t.waiting} 项待确认</strong>`
    if (t.running) return t.running + ' 项进行中'
    if (t.latest)
      return { completed: '最近完成 ', failed: '最近失败 ', cancelled: '已取消 ' }[t.status] + stamp(t.latest)
    return metrics?.documents.length ? '最近交付 ' + stamp(metrics.documents[0].created) : '暂无任务'
  }
  function runtimeSummary() {
    if (stale) return '更新失败'
    if (!state.agentOnline) return '暂不可用'
    const inc = state.incidents
    if (inc?.persistenceError) return '<strong class="fm-red">异常记录写入失败</strong>'
    if (inc?.failed) return `<strong class="fm-red">${inc.failed} 项未解决</strong>`
    if (inc?.retrying) return `<strong class="fm-amber">${inc.retrying} 项待重试</strong>`
    if (inc?.alert) return '<strong class="fm-amber">持续异常</strong>'
    if (inc?.unread) return inc.unread + ' 次已恢复'
    return { idle: '空闲', processing: '处理中', collecting: '接收中' }[state.phase] || '在线'
  }
  function failure() {
    return metrics?.failedAt
      ? `<a href="/#retry" class="fm-fault fm-pair"><span>${stamp(metrics.failedAt)}　上一条消息未回复</span><span>去重试</span></a>`
      : ''
  }
  function home() {
    const memory = current()?.memory
    const summary = memory
      ? memory.added || memory.updated
        ? `新增 ${memory.added}　更新 ${memory.updated}`
        : '无变动'
      : '—'
    const [tone, label] = stale
      ? ['amber', '状态未知']
      : !state.agentOnline
        ? ['red', '暂不可用']
        : state.onBackup
          ? ['amber', '备用通道']
          : ['green', '在线']
    const model = state.model === 'gemini-4-hydrogen' ? 'Gemini 4 Hydrogen' : state.model
    const stocks = Object.keys(metricNames)
      .map(
        (k) =>
          `<a href="#${k}" class="fm-stock"><span class="fm-stock-head"><span>${metricNames[k]}</span></span>${wave(k)}<span class="fm-value">${amount(k, total(k))}</span></a>`
      )
      .join('')
    return `<div class="fm-home-wrap">
      <div class="fm-home-hero-bar">
        <a href="#system" class="fm-hero fm-pair"><span><span class="fm-brand">Famila</span>
          <span class="fm-model">${escape(state.message || model || '')}</span></span>
          <span class="fm-stat fm-${tone}"><i class="fm-status"></i>${label}</span></a>
        ${failure()}${period()}
      </div>
      <div class="fm-stocks">${stocks}</div>
      <div class="fm-home-grid">
        <div class="fm-home-col-main">
          <div class="fm-bento-head"><span>工作区</span></div>
          <div class="fm-navlist">${link('tasks', taskSummary())}${link('memory', summary)}
          ${owner ? link('persona', '设定与视觉参考') : ''}${owner ? link('devices', '实时看屏与桌面操控') : ''}</div>
        </div>
        <div class="fm-home-col-side">
          <div class="fm-bento-head"><span>系统与日常</span></div>
          <div class="fm-navlist">${owner ? link('attendance', '打卡与加班') : ''}${owner ? link('scene', stamp(state.lastScene) || '—') : ''}${link('system', runtimeSummary())}${link('settings', '外观与账号')}</div>
          <div class="fm-fine">${btn('refresh', stale ? '状态更新失败 · 重试' : metricsError ? '统计更新失败 · 重试' : formatClock(state.checkedAt) + ' 更新', '', 'aria-label="刷新仪表盘"')}</div>
        </div>
      </div>
    </div>`
  }

  function tick(k, index, short = false) {
    if (week) {
      const when = current().start + day * index
      return short ? formatDayKey(when).slice(5).replace('-', '/') : shortDate(when)
    }
    return k === 'latency' ? '第 ' + (index + 1) + ' 轮' : String(index).padStart(2, '0') + ':00'
  }
  function chartText(k, i) {
    const v = current()[k][i]
    return (
      tick(k, i) +
      '　' +
      (v == null ? '无回复' : k === 'cost' ? money(v, true) : k === 'talk' ? v + ' 轮' : formatDuration(v))
    )
  }
  function chart(k) {
    const values = current()[k]
    if (!values.some(Number.isFinite)) return '<p class="fm-sub">暂无回复记录</p>'
    const end = values.length - 1
    let index = end
    while (values[index] == null) index--
    const ticks = week ? values.map((_, i) => i) : [...new Set([0, Math.round(end / 2), end])]
    const slice = week ? '按天' : k === 'latency' ? '按轮次' : '按小时'
    const control = end
      ? `<input aria-label="查看${titles[k]}数据点" aria-valuetext="${chartText(k, index)}" type="range" min="0" max="${end}" value="${index}" step="1">`
      : ''
    return `<div class="fm-pair"><span class="fm-sub">${slice}</span><span class="fm-datum">${chartText(k, index)}</span></div>
      <div class="fm-chartwrap">${wave(k, true)}${control}</div>
      <div class="fm-scale">${ticks.map((i) => '<span>' + tick(k, i, true) + '</span>').join('')}</div>`
  }
  screen.addEventListener('input', (event) => {
    const control = event.target
    if (!control.matches('.fm-chartwrap input')) return
    const point = screen.querySelector('.cursor')
    const index = control.valueAsNumber
    const series = current()[page]
    const numeric = series.filter(Number.isFinite)
    const high = Math.max(...numeric),
      low = page === 'latency' ? Math.min(...numeric) : 0
    point.setAttribute('cx', 7 + (332 * index) / (series.length - 1))
    point.setAttribute('cy', high === low ? 65 : 123 - (116 * (series[index] - low)) / (high - low))
    point.setAttribute('visibility', series[index] == null ? 'hidden' : 'visible')
    const text = chartText(page, index)
    screen.querySelector('.fm-datum').textContent = text
    control.setAttribute('aria-valuetext', text)
  })
  function breakdown(k) {
    const p = current()
    if (k === 'talk') {
      const peak = Math.max(...p.talk)
      const index = p.talk.indexOf(peak)
      return (
        (week ? row('日均对话', (sum(p.talk) / 7).toFixed(1) + ' 轮') : '') +
        row('上次回复', stamp(p.lastReply) || '—') +
        (peak
          ? row(
              week ? '对话最多' : '最活跃时段',
              tick(k, index) + (week ? '' : ' – ' + String(index + 1).padStart(2, '0') + ':00') + ' · ' + peak + ' 轮'
            )
          : '')
      )
    }
    if (k === 'latency') {
      const samples = p.latency.filter(Number.isFinite)
      if (!samples.length) return ''
      return (
        row(week ? '今天的中位数' : '最近一次', formatDuration(week ? metrics.today.medianMs : samples.at(-1))) +
        row(week ? '最低日中位数' : '最快', formatDuration(Math.min(...samples))) +
        row(week ? '最高日中位数' : '最慢', formatDuration(Math.max(...samples)))
      )
    }
    const scopes = {
      dialogue: '对话',
      engine: '内部处理',
      embeddings: '向量检索',
      memory: '记忆整理',
      document: '文档阅读',
      awakening: '自主唤醒',
      exploration: '自主探索',
      lookup: '联网查询',
      image_gen: '生图',
      portrait: '画像整理',
      idle_portrait: '后台画像整理'
    }
    const items = Object.entries(p.scopes)
      .sort((a, b) => b[1] - a[1])
      .map(([key, v]) => row(scopes[key] || escape(key), money(v, true)))
      .join('')
    const left = metrics.budgetMicro - sum(metrics.today.cost)
    const currentYuan = Number((metrics.budgetMicro / 1e6).toFixed(2))
    const budgetControl = !owner
      ? ''
      : budgetEditing
        ? `<div class="fm-budget-box" aria-label="调整日预算">
            <div class="fm-budget-presets">${[10, 30, 50, 100]
              .map((n) => btn('budget-preset', n + ' 元', 'fm-chip', `data-yuan="${n}"`))
              .join('')}</div>
            <div class="fm-budget-row">
              <label class="fm-budget-field"><span>¥</span><input id="budget-input" type="number" inputmode="decimal" min="0" max="100000" step="1" aria-label="每日预算（元）" value="${escape(budgetDraft || String(currentYuan))}"></label>
              ${btn('budget-save', '保存', 'fm-budget-save')}
              ${btn('budget-cancel', '取消', 'fm-budget-cancel')}
            </div>
            ${budgetNote ? `<p class="fm-budget-note${budgetError ? ' is-error' : ''}" role="status">${escape(budgetNote)}</p>` : ''}
          </div>`
        : `<div class="fm-budget-actions">${btn('budget-open', '调整日预算', 'fm-budget-trigger')}${budgetNote ? `<span class="fm-budget-note${budgetError ? ' is-error' : ''}" role="status">${escape(budgetNote)}</span>` : ''}</div>`
    return (
      (week ? row('日均费用', money(Math.round(sum(p.cost) / 7))) : '') +
      items +
      row('今日预算', money(metrics.budgetMicro)) +
      row(left < 0 ? '今日超出预算' : '今日剩余额度', money(Math.abs(left))) +
      budgetControl
    )
  }
  function stats(k) {
    if (!metrics)
      return metricsError ? btn('refresh', '统计暂不可用 · 重试', 'fm-link') : '<p class="fm-sub">正在读取…</p>'
    const caption = k === 'latency' ? '回复中位数' : week ? '7 天合计' : '今日合计'
    const side =
      k === 'talk' && owner
        ? link('scene', stamp(state.lastScene))
        : k === 'latency'
          ? link('system', runtimeSummary())
          : ''
    return (
      period() +
      `<div class="fm-pair fm-numhead"><div class="fm-detail-value">${amount(k, total(k))}</div><span class="fm-sub">${caption}</span></div>` +
      chart(k) +
      section('', breakdown(k)) +
      side
    )
  }
  function settings() {
    const options = [
      ['auto', '跟随系统'],
      ['light', '浅色'],
      ['dark', '深色']
    ]
    return (
      section('当前身份', row('账号', escape(state.identity.label)) + row('角色', owner ? '主人' : '测试用户')) +
      section(
        '外观',
        options
          .map(([id, name]) =>
            btn(
              'theme-' + id,
              `<span>${name}</span>` + (theme === id ? '<span class="fm-accent">已选</span>' : ''),
              'fm-li fm-pair',
              `aria-pressed="${theme === id}"`
            )
          )
          .join('')
      ) +
      section(
        '客户端',
        row('Android 最新构建', state.androidBuild !== null ? 'Build ' + state.androidBuild : '—') +
          byId('board-update').innerHTML
      ) +
      btn('logout', '切换身份 / 退出', 'fm-link', 'id="logout-btn"')
    )
  }
  function card(id) {
    return details.content.getElementById(id + '-card')?.outerHTML || ''
  }
  function tasks() {
    const docs = metrics?.documents || []
    return (
      card('tasks') +
      (docs.length
        ? section(
            '最近交付',
            docs
              .map((doc, i) =>
                btn(
                  'document',
                  `<span>${escape(doc.title)}</span><span class="fm-tail">${stamp(doc.created)}${arrow}</span>`,
                  'fm-li fm-pair document-link',
                  `data-index="${i}"`
                )
              )
              .join('')
          )
        : '')
    )
  }
  function system() {
    return (
      failure() +
      section(
        '',
        row('移动服务', stale ? '连接中断' : '在线') +
          row('Agent', stale ? '状态未知' : state.agentOnline ? '在线' : '暂不可用')
      ) +
      card('runtime') +
      card('latency') +
      (owner ? card('incidents') : '')
    )
  }
  function render(reset = false) {
    if (!reset && (page === 'memory' || page === 'attendance' || page === 'persona' || page === 'devices' || acting || budgetEditing || document.querySelector('dialog[open]'))) return
    const homePage = page === 'home'
    const devicesPage = page === 'devices'
    board.dataset.page = page
    document.body.dataset.page = page
    const scenes = Array.from(screen.querySelectorAll('[data-scene-id]')).map((el) => [el.dataset.sceneId, el.open])
    const focused = screen.contains(document.activeElement) ? document.activeElement : null
    const scroll = document.body.scrollTop
    const nav = devicesPage
      ? `<nav class="fm-nav dv-s5-nav" aria-label="页面导航"><a href="#home" class="dv-s5-back" aria-label="返回概览">${arrow}</a><div class="dv-s5-nav-acts"><button type="button" id="dv-nav-refresh" class="dv-s5-nav-btn" aria-label="刷新设备"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg></button><button type="button" id="dv-nav-privacy" class="dv-s5-nav-btn" aria-label="隐私防窥设置"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6.2v5.4c0 4.9 3.2 8.7 7.5 9.9 4.3-1.2 7.5-5 7.5-9.9V6.2L12 3Z"/><path d="m9.2 12.2 2 2 3.8-4.2"/></svg></button></div></nav>`
      : `<nav class="fm-nav" aria-label="页面导航"><a href="${homePage ? '/' : '#home'}">${arrow}${homePage ? '对话' : '概览'}</a><b>${homePage ? '仪表盘' : ''}</b>${homePage ? '<a href="#settings">设置</a>' : '<span></span>'}</nav>`
    const pages = {
      home,
      tasks,
      system,
      settings,
      memory: () => '<div id="memory-page"></div>',
      attendance: () => '<div id="attendance-page"></div>',
      persona: () => '<div id="persona-page"></div>',
      devices: () => '<div id="devices-page"></div>',
      scene: () => card('scenes')
    }
    const body = Object.hasOwn(metricNames, page) ? stats(page) : pages[page]()
    const isMetric = Object.hasOwn(metricNames, page)
    const deskTitle = homePage ? '仪表盘' : titles[page]
    const deskTopbar = devicesPage
      ? ''
      : `<header class="fm-desk-bar"><div class="fm-desk-bar-left">${isMetric ? `<a href="#home" class="fm-desk-back">${arrow}<span>仪表盘</span></a><span class="fm-desk-crumb-sep">/</span>` : ''}<h1>${escape(deskTitle)}</h1></div><div class="fm-desk-bar-right">${btn('refresh', `${SIDE_ICONS.refresh}<span>刷新</span>`, 'fm-desk-btn', 'aria-label="刷新数据"')}</div></header>`
    screen.innerHTML = `<div class="fm-shell">${renderDesktopSidebar()}<div class="fm-workspace">${nav}${deskTopbar}<div class="fm-panel">${homePage || devicesPage ? '' : `<h1 class="fm-head">${titles[page]}</h1>`}${body}</div></div></div>`
    const sideAvImg = screen.querySelector('.fm-side-av-img')
    if (sideAvImg) {
      sideAvImg.onload = () => { sideAvImg.closest('.fm-side-avatar')?.classList.add('has-custom-avatar') }
      sideAvImg.onerror = () => { sideAvImg.remove() }
    }
    if (page === 'memory') void mountMemory(byId('memory-page'), headers, true)
    if (page === 'attendance' && owner) void mountAttendance(byId('attendance-page'), headers)
    if (page === 'persona' && owner) void mountPersona(byId('persona-page'), headers)
    if (page === 'devices' && owner) void mountDevices(byId('devices-page'), headers)
    if (page === 'scene') {
      const states = new Map(scenes)
      for (const el of screen.querySelectorAll('[data-scene-id]'))
        if (states.has(el.dataset.sceneId)) el.open = states.get(el.dataset.sceneId)
    }
    if (page === 'system') {
      const latency = byId('latency-card')
      const [work, total, settle] = JSON.parse(latency?.dataset.times || '[]')
      if ([work, total, settle].every((n) => Number.isFinite(n) && n >= 0) && total > 0 && work + settle <= total) {
        const list = latency.querySelector('dl')
        const bar = document.createElement('div')
        bar.className = 'latency-bar'
        for (const ms of [work, total - work - settle, settle]) {
          const part = document.createElement('span')
          part.style.flexGrow = String(ms)
          bar.append(part)
        }
        list.before(bar)
        list.lastElementChild.insertAdjacentHTML(
          'beforebegin',
          `<div><dt>传递与等待</dt><dd>${formatDuration(total - work - settle)}</dd></div>`
        )
        list.classList.add('latency-legend')
      }
    }
    if (!reset && focused) {
      const match = [...screen.querySelectorAll('a,button,input,summary')].find((el) => el.isEqualNode(focused))
      match?.focus({ preventScroll: true })
    }
    document.body.scrollTop = reset ? 0 : scroll
  }

  async function request(path, write = false, payload) {
    const response = await fetch(path, {
      headers: write ? { ...headers, 'content-type': 'application/json' } : headers,
      method: write ? 'POST' : 'GET',
      body: write ? JSON.stringify(payload === undefined ? {} : payload) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(12000)
    })
    if (response.status === 401) {
      board.hidden = true
      location.replace('/dashboard')
    }
    if (!response.ok) {
      const problem = await response.json().catch(() => null)
      throw Error(problem?.error || 'Dashboard unavailable')
    }
    return response
  }
  async function readMetrics() {
    if (reading || document.hidden) return
    reading = true
    try {
      metrics = await (await request('/api/dashboard/metrics')).json()
      metricsError = false
    } catch {
      metricsError = true
    } finally {
      reading = false
    }
    if (page !== 'scene' && page !== 'settings') render()
  }
  async function refresh(force = false) {
    if (refreshing || document.hidden || acting) return
    refreshing = true
    try {
      const result = await (await request('/api/dashboard')).json()
      if (result.state.identity.userId !== userId || result.state.identity.role !== state.identity.role)
        return location.reload()
      state = result.state
      details.innerHTML = result.details
      stale = false
    } catch {
      stale = true
    } finally {
      refreshing = false
    }
    if (!Object.hasOwn(metricNames, page)) render()
    if (force || !metrics || state.checkedAt - metrics.at > 30000) void readMetrics()
  }
  screen.addEventListener('click', async (event) => {
    const button = event.target.closest('button')
    const destination = event.target.closest('a[href^="#"]')?.hash.slice(1)
    if (destination && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault()
      if (destination === 'home') return overview()
      const fromHome = page === 'home' || history.state?.fromHome
      history[page === 'home' ? 'pushState' : 'replaceState']({ fromHome }, '', '#' + destination)
      return navigate()
    }
    if (!button || acting) return
    const action = button.dataset.do
    if (action === 'day' || action === 'week') {
      week = action === 'week'
      return render()
    }
    if (action === 'refresh') return refresh(true)
    if (action === 'theme-cycle') {
      if (themeApi) {
        theme = themeApi.cycle()
      } else {
        theme = resolvedDark() ? 'light' : 'dark'
        try { localStorage.setItem(themeKey, theme) } catch {}
        applyTheme()
      }
      if (page === 'settings') render(true)
      else syncSidebarThemeBtn()
      return
    }
    if (action?.startsWith('theme-')) {
      theme = action.slice(6)
      if (themeApi) {
        themeApi.set(theme)
      } else {
        try {
          localStorage.setItem(themeKey, theme)
        } catch {}
        applyTheme()
      }
      return render(true)
    }
    if (action === 'document') return openDocument(metrics.documents[button.dataset.index], headers)
    if (action === 'budget-open' && owner && metrics) {
      budgetEditing = true
      budgetDraft = String(Number((metrics.budgetMicro / 1e6).toFixed(2)))
      budgetNote = ''
      budgetError = false
      render(true)
      byId('budget-input')?.focus()
      return
    }
    if (action === 'budget-cancel') {
      budgetEditing = false
      budgetDraft = ''
      budgetNote = ''
      budgetError = false
      return render(true)
    }
    if (action === 'budget-preset' && owner) {
      const input = byId('budget-input')
      budgetDraft = button.dataset.yuan || ''
      if (input) {
        input.value = budgetDraft
        input.focus()
      }
      return
    }
    if (action === 'budget-save' && owner) {
      const input = byId('budget-input')
      const raw = (input ? input.value : budgetDraft).trim()
      const value = Number(raw)
      if (!raw || !Number.isFinite(value) || value < 0 || value > 100000) {
        budgetDraft = raw
        budgetError = true
        budgetNote = '请输入 0 到 100000 之间的数字'
        return render(true)
      }
      acting = true
      button.disabled = true
      try {
        const res = await (await request('/api/dashboard/budget', true, { dailyCny: value })).json()
        if (metrics && Number.isFinite(res?.budgetMicro)) metrics.budgetMicro = res.budgetMicro
        budgetEditing = false
        budgetDraft = ''
        budgetError = false
        budgetNote = '已调整为 ¥' + Number(res.dailyCny).toFixed(2).replace(/\.00$/, '')
      } catch (e) {
        budgetDraft = raw
        budgetError = true
        budgetNote = e?.message || '保存失败，请重试'
      } finally {
        button.disabled = false
        acting = false
      }
      render(true)
      void readMetrics()
      return
    }
    const task = button.dataset.reannounceTask
    const ack = button.id === 'ack-incidents-btn'
    if (!ack && !task && action !== 'logout') return
    acting = true
    button.disabled = true
    try {
      if (action === 'logout') {
        await request('/logout', true)
        try {
          pendingMessageStore(userId).clear()
        } catch {}
        try {
          localStorage.setItem('famila-session-change', String(Date.now()))
        } catch {}
        board.hidden = true
        return location.replace('/')
      }
      if (ack) await request('/api/incidents/ack', true)
      else {
        await request('/api/tasks/' + encodeURIComponent(task) + '/reannounce', true)
        button.textContent = '已交给 Famila'
      }
    } catch {
      button.textContent = '操作失败，重试'
      return
    } finally {
      button.disabled = false
      acting = false
    }
    if (ack) void refresh()
  })
  screen.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target?.id === 'budget-input') {
      event.preventDefault()
      screen.querySelector('[data-do="budget-save"]')?.click()
    }
  })
  function navigate() {
    const key = location.hash.slice(1)
    page = Object.hasOwn(titles, key) ? key : 'home'
    if (page !== 'cost') {
      budgetEditing = false
      budgetNote = ''
      budgetError = false
    }
    document.title = page === 'home' ? 'Famila · 仪表盘' : titles[page] + ' · Famila'
    render(true)
    if (metrics && Date.now() - metrics.at > 30000 && !['settings', 'memory', 'scene'].includes(page))
      void readMetrics()
  }
  function overview() {
    if (history.state?.fromHome) return history.back()
    history.replaceState(null, '', location.pathname)
    navigate()
  }
  window.__familaHandleBack = () => {
    const dialog = document.querySelector('dialog[open]')
    if (dialog) {
      dialog.close()
      return true
    }
    if (page === 'home') return false
    overview()
    return true
  }
  window.addEventListener('hashchange', navigate)
  window.addEventListener('storage', (event) => {
    if (event.key === 'famila-session-change') {
      document.body.hidden = true
      location.replace('/dashboard')
    }
  })
  window.addEventListener('pagehide', () => {
    board.hidden = true
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) location.reload()
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh(true)
  })
  setInterval(() => {
    if (['home', 'tasks', 'system', 'scene'].includes(page)) void refresh()
  }, 5000)
  navigate()
  void readMetrics()
})()
