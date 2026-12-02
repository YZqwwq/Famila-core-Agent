const byId = id => document.getElementById(id)
const statusText = text => { const el = byId('status'); if (el) el.textContent = text }
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? '{}' : JSON.stringify(body) })

const PHASE_LABELS = { idle: '空闲', collecting: '正在收集消息', processing: '处理中' }
const STAGE_LABELS = {
  dispatching: '派发批次中',
  preparing: '准备场景上下文',
  scene_received: '进入情景网关',
  model_request: '请求模型中',
  model_wait: '等待模型思考',
  model_headers: '模型开始响应',
  model_body_complete: '接收模型响应',
  action_start: '执行外部动作中',
  action_end: '外部动作已完成',
  scene_complete: '场景剧本完成',
  processing: '整理回复中',
  checking_commit: '核验提交状态',
  settling: '落库结算中',
}
const ACTIVITY_LABELS = {
  dispatching: '准备回复中…',
  preparing: '准备回复中…',
  scene_received: '正在思考…',
  model_request: '正在思考…',
  model_wait: '正在思考…',
  model_headers: '正在组织回复…',
  model_body_complete: '正在整理回复…',
  action_start: '正在执行动作…',
  action_end: '正在整理结果…',
  scene_complete: '正在整理回复…',
  processing: '正在整理回复…',
  checking_commit: '正在确认送达…',
  settling: '即将送达…',
}
const TASK_STATUS_LABELS = {
  queued: '排队中',
  running: '执行中',
  waiting_confirmation: '等待确认',
  completed: '已完成',
  failed: '已失败',
  cancelled: '已取消',
}

function formatClock(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))
}

function formatClockFull(ms) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(ms))
}

function formatDayKey(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
}

function formatDayLabel(dayKey) {
  const today = formatDayKey(Date.now())
  if (dayKey === today) return '今天'
  const yesterday = formatDayKey(Date.now() - 86400000)
  if (dayKey === yesterday) return '昨天'
  const [y, m, d] = dayKey.split('-')
  return y === today.slice(0, 4) ? `${Number(m)}月${Number(d)}日` : `${y}年${Number(m)}月${Number(d)}日`
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return Math.round(ms) + ' 毫秒'
  return (ms / 1000).toFixed(ms >= 10000 ? 1 : 2) + ' 秒'
}

function summarizeTask(summary) {
  if (!summary) return ''
  const text = String(summary).trim()
  if (!text) return ''
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && typeof parsed.summary === 'string' && parsed.summary.trim()) {
      const count = Array.isArray(parsed.sources) ? parsed.sources.length : 0
      return parsed.summary.trim().slice(0, 160) + (count ? `（${count} 条来源）` : '')
    }
  } catch {}
  return text.slice(0, 160)
}

function appendInlineFormatted(container, text) {
  const tokenRe = /`([^`\n]+)`|(https?:\/\/[^\s<>"']+)/g
  let last = 0
  for (let match; (match = tokenRe.exec(text)) !== null;) {
    if (match.index > last) container.append(document.createTextNode(text.slice(last, match.index)))
    if (match[1] !== undefined) {
      const code = document.createElement('code')
      code.textContent = match[1]
      container.append(code)
    } else {
      let url = match[2]
      let trailing = ''
      while (/[.,!?;:)\]}。，、！？；：）》”’]$/.test(url)) {
        trailing = url.slice(-1) + trailing
        url = url.slice(0, -1)
      }
      if (url.length > 8) {
        const link = document.createElement('a')
        link.href = url
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.textContent = url
        container.append(link)
      } else {
        container.append(document.createTextNode(url))
      }
      if (trailing) container.append(document.createTextNode(trailing))
    }
    last = tokenRe.lastIndex
  }
  if (last < text.length) container.append(document.createTextNode(text.slice(last)))
}

function renderRichText(container, rawText) {
  container.textContent = ''
  const text = String(rawText || '')
  const fenceRe = /```(?:[a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g
  let last = 0
  for (let match; (match = fenceRe.exec(text)) !== null;) {
    if (match.index > last) appendInlineFormatted(container, text.slice(last, match.index))
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.textContent = match[1].replace(/\n$/, '')
    pre.append(code)
    container.append(pre)
    last = fenceRe.lastIndex
  }
  if (last < text.length) appendInlineFormatted(container, text.slice(last))
}

async function copyText(text, btn) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.append(area)
      area.select()
      document.execCommand('copy')
      area.remove()
    }
    if (btn) {
      const prev = btn.textContent
      btn.textContent = '已复制'
      setTimeout(() => { btn.textContent = prev }, 1400)
    }
  } catch {}
}

if (byId('login')) byId('login').onsubmit = async event => {
  event.preventDefault()
  try {
    const response = await post('/session', { password: byId('password').value })
    if (response.ok) return location.reload()
    statusText(response.status === 429 ? '尝试次数过多，请稍后再试。' : '口令验证失败。')
  } catch { statusText('网络未连接，请重试。') }
}

if (byId('logout-btn')) {
  byId('logout-btn').onclick = async () => {
    try { await post('/logout') } catch {}
    location.reload()
  }
}

if (byId('dashboard')) {
  const board = byId('dashboard')
  const authenticated = board.dataset.auth === '1'
  const refreshLink = byId('refresh-status')

  const makeRow = (label, value, cls) => {
    const div = document.createElement('div')
    const dt = document.createElement('dt')
    dt.textContent = label
    const dd = document.createElement('dd')
    dd.textContent = value
    if (cls) dd.className = cls
    div.append(dt, dd)
    return div
  }

  const renderDetails = data => {
    const agentEl = byId('agent-state')
    if (agentEl) {
      agentEl.textContent = data.agentOnline ? '在线' : '暂不可用'
      agentEl.className = data.agentOnline ? 'online' : 'offline'
    }
    const buildEl = byId('android-build')
    if (buildEl) buildEl.textContent = data.androidBuild !== null ? String(data.androidBuild) : '暂无版本信息'
    const timeEl = byId('checked-time')
    if (timeEl) timeEl.textContent = `北京时间 ${formatClockFull(data.checkedAt || Date.now())} 更新`

    const container = byId('dashboard-details')
    if (!container || !data.authenticated) return
    container.textContent = ''

    const rt = data.runtime
    const phaseText = rt?.phase ? (PHASE_LABELS[rt.phase] || rt.phase) : (data.agentOnline ? '在线' : '离线')
    const stageText = rt?.progress?.stage ? (STAGE_LABELS[rt.progress.stage] || rt.progress.stage) : '无进行中阶段'
    const stageElapsed = rt?.progress?.stageStartedAt ? formatDuration(Math.max(0, (data.checkedAt || Date.now()) - rt.progress.stageStartedAt)) : ''

    const rtSection = document.createElement('section')
    const rtTitle = document.createElement('h3')
    rtTitle.textContent = '运行状态'
    const rtDl = document.createElement('dl')
    rtDl.append(
      makeRow('当前工作态', phaseText),
      makeRow('排队消息', `${Number(rt?.pendingRequests) || 0} 条`),
      makeRow('当前阶段', stageText + (stageElapsed ? ' · ' + stageElapsed : ''))
    )
    rtSection.append(rtTitle, rtDl)
    container.append(rtSection)

    const latSection = document.createElement('section')
    const latTitle = document.createElement('h3')
    latTitle.textContent = '最近一次回复耗时'
    latSection.append(latTitle)
    const receipt = rt?.lastReceipt
    if (receipt) {
      const totalMs = receipt.settledAt && receipt.dispatchedAt ? receipt.settledAt - receipt.dispatchedAt : null
      const workMs = receipt.sentAt && receipt.dispatchedAt ? receipt.sentAt - receipt.dispatchedAt : null
      const settleMs = receipt.settledAt && receipt.handlingAt ? receipt.settledAt - receipt.handlingAt : null
      const latDl = document.createElement('dl')
      latDl.append(
        makeRow('总耗时', formatDuration(totalMs)),
        makeRow('思考与处理', formatDuration(workMs)),
        makeRow('落库结算', formatDuration(settleMs))
      )
      latSection.append(latDl)
    } else {
      const empty = document.createElement('p')
      empty.className = 'empty'
      empty.textContent = '当前进程尚无已结算的回复记录。'
      latSection.append(empty)
    }
    container.append(latSection)

    const taskSection = document.createElement('section')
    const taskTitle = document.createElement('h3')
    taskTitle.textContent = '后台任务'
    taskSection.append(taskTitle)
    if (!Array.isArray(data.tasks)) {
      const empty = document.createElement('p')
      empty.className = 'empty'
      empty.textContent = '当前线上 Agent 为兼容模式，升级内核后将自动展示后台任务。'
      taskSection.append(empty)
    } else if (!data.tasks.length) {
      const empty = document.createElement('p')
      empty.className = 'empty'
      empty.textContent = '当前暂无后台任务。'
      taskSection.append(empty)
    } else {
      const ul = document.createElement('ul')
      ul.className = 'task-list'
      for (const task of data.tasks.slice(0, 12)) {
        const li = document.createElement('li')
        li.className = `task-item task-${task.status}`
        const head = document.createElement('div')
        head.className = 'task-head'
        const title = document.createElement('span')
        title.className = 'task-title'
        title.textContent = task.instruction || task.id
        const badge = document.createElement('span')
        badge.className = `badge badge-${task.status}`
        badge.textContent = TASK_STATUS_LABELS[task.status] || task.status
        head.append(title, badge)
        li.append(head)
        const summary = summarizeTask(task.summary)
        if (summary) {
          const p = document.createElement('p')
          p.className = 'task-summary'
          p.textContent = summary
          li.append(p)
        }
        const meta = document.createElement('div')
        meta.className = 'task-meta'
        const ver = document.createElement('span')
        ver.textContent = `版本 v${Number(task.revision) || 0}`
        meta.append(ver)
        if (task.updatedAt) {
          const t = document.createElement('span')
          t.textContent = formatClock(task.updatedAt)
          meta.append(t)
        }
        li.append(meta)
        ul.append(li)
      }
      taskSection.append(ul)
    }
    container.append(taskSection)
  }

  const refreshStatus = async (manual = false) => {
    if (!authenticated || (document.hidden && !manual)) return
    if (manual && refreshLink) refreshLink.textContent = '刷新中…'
    try {
      const response = await fetch('/api/status')
      if (response.status === 401) return location.reload()
      if (response.ok) renderDetails(await response.json())
    } catch {}
    finally { if (manual && refreshLink) refreshLink.textContent = '刷新' }
  }

  if (authenticated && refreshLink) {
    refreshLink.onclick = event => {
      event.preventDefault()
      refreshStatus(true)
    }
    setInterval(() => refreshStatus(false), 5000)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshStatus(false) })
  }
}

if (byId('compose')) {
  const list = byId('messages'), input = byId('text'), button = byId('compose').querySelector('button')
  const jumpBtn = byId('jump-bottom'), activityEl = byId('activity')
  const seen = new Set()
  const rawContents = new WeakMap()
  let lastDayKey = ''
  let latestCursor = Number(list.dataset.cursor) || 0
  let feed = null
  let fastPollUntil = 0

  const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 88
  const scrollToBottom = (smooth = false) => {
    list.scrollTo({ top: list.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    if (jumpBtn) jumpBtn.hidden = true
  }

  const maybeInsertDayDivider = (created, beforeNode) => {
    const key = formatDayKey(created)
    if (!key || key === lastDayKey) return
    lastDayKey = key
    const divider = document.createElement('li')
    divider.className = 'day-divider'
    divider.textContent = formatDayLabel(key)
    if (beforeNode) list.insertBefore(divider, beforeNode)
    else list.append(divider)
  }

  const hydrateExisting = () => {
    const items = Array.from(list.children)
    for (const item of items) {
      if (!item.dataset.id) continue
      seen.add(item.className + '/' + item.dataset.id)
      const created = Number(item.dataset.created) || 0
      maybeInsertDayDivider(created, item)
      const textEl = item.querySelector('.msg-text')
      if (textEl) {
        const raw = textEl.textContent || ''
        rawContents.set(item, raw)
        renderRichText(textEl, raw)
      }
      const copyBtn = item.querySelector('.copy-btn')
      if (copyBtn) copyBtn.onclick = () => copyText(rawContents.get(item) || '', copyBtn)
    }
  }

  const append = (role, id, content, created = Date.now(), forceScroll = false) => {
    const key = role + '/' + id
    if (seen.has(key)) return false
    seen.add(key)
    const shouldStick = forceScroll || nearBottom()
    maybeInsertDayDivider(created)
    const node = document.createElement('li')
    node.className = role
    node.dataset.id = id
    node.dataset.created = String(created || 0)
    rawContents.set(node, content)
    const textEl = document.createElement('div')
    textEl.className = 'msg-text'
    renderRichText(textEl, content)
    node.append(textEl)
    const meta = document.createElement('div')
    meta.className = 'msg-meta'
    const clock = formatClock(created)
    if (clock) {
      const time = document.createElement('time')
      time.textContent = clock
      meta.append(time)
    }
    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'copy-btn'
    copyBtn.setAttribute('aria-label', '复制')
    copyBtn.textContent = '复制'
    copyBtn.onclick = () => copyText(content, copyBtn)
    meta.append(copyBtn)
    node.append(meta)
    list.append(node)
    if (shouldStick) scrollToBottom(false)
    else if (jumpBtn && role === 'famila') jumpBtn.hidden = false
    return true
  }

  hydrateExisting()
  scrollToBottom(false)

  list.addEventListener('scroll', () => {
    if (jumpBtn && nearBottom()) jumpBtn.hidden = true
  }, { passive: true })
  if (jumpBtn) jumpBtn.onclick = () => scrollToBottom(true)

  const autoResize = () => {
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight, 128) + 'px'
  }
  input.addEventListener('input', autoResize)
  input.addEventListener('keydown', event => {
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches
    if (!coarse && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      byId('compose').requestSubmit()
    }
  })

  const syncMissed = async () => {
    try {
      const response = await fetch(list.dataset.legacy === 'true' ? '/recent' : '/chat/sync')
      if (response.status === 401) return location.reload()
      if (!response.ok) return
      const data = await response.json()
      if (Number.isSafeInteger(data.cursor) && data.cursor > latestCursor) {
        latestCursor = data.cursor
        list.dataset.cursor = String(latestCursor)
      }
      for (const m of data.messages || []) append(m.role === 'user' ? 'me' : 'famila', String(m.id), m.content, Number(m.created) || 0)
    } catch {}
  }

  const connectFeed = () => {
    if (list.dataset.legacy === 'true') return
    if (feed) { feed.close(); feed = null }
    feed = new EventSource('/feed?after=' + latestCursor)
    feed.onopen = () => statusText('')
    feed.onerror = () => {
      statusText('正在重新连接…')
      if (feed && feed.readyState === EventSource.CLOSED) {
        setTimeout(() => { if (!document.hidden) { syncMissed(); connectFeed() } }, 1500)
      }
    }
    feed.addEventListener('bubble', event => {
      const bubble = JSON.parse(event.data)
      const cursor = Number(bubble.cursor)
      if (Number.isSafeInteger(cursor) && cursor > latestCursor) {
        latestCursor = cursor
        list.dataset.cursor = String(latestCursor)
      }
      append('famila', String(bubble.cursor), bubble.content, Number(bubble.created) || Date.now())
      statusText('')
    })
  }

  if (list.dataset.legacy === 'true') {
    const poll = async () => {
      try {
        if (!document.hidden) await syncMissed()
      } catch { statusText('正在重新连接…') }
      finally { setTimeout(poll, 5000) }
    }
    setTimeout(poll, 1000)
  } else {
    connectFeed()
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      syncMissed()
      if (list.dataset.legacy !== 'true' && (!feed || feed.readyState !== EventSource.OPEN)) connectFeed()
      pollActivity()
    }
  })
  window.addEventListener('online', () => {
    statusText('')
    syncMissed()
    connectFeed()
  })

  let activityTimer = null
  async function pollActivity() {
    if (activityTimer) { clearTimeout(activityTimer); activityTimer = null }
    if (document.hidden) return
    let busy = Date.now() < fastPollUntil
    try {
      const response = await fetch('/api/status')
      if (response.status === 401) return location.reload()
      if (response.ok) {
        const data = await response.json()
        const parts = []
        const activeTasks = Array.isArray(data.tasks) ? data.tasks.filter(t => ['queued', 'running', 'waiting_confirmation'].includes(t.status)) : []
        if (!data.agentOnline) {
          parts.push('Agent 暂不可用')
        } else {
          const rt = data.runtime
          if (rt?.phase === 'processing' || rt?.progress?.stage) {
            parts.push(ACTIVITY_LABELS[rt?.progress?.stage] || '正在处理中…')
            busy = true
          } else if (rt?.phase === 'collecting' || (rt?.pendingRequests || 0) > 0) {
            parts.push('正在接收消息…')
            busy = true
          }
          if (activeTasks.length) {
            const waiting = activeTasks.filter(t => t.status === 'waiting_confirmation').length
            parts.push(waiting ? `${waiting} 个任务待确认` : `${activeTasks.length} 个后台任务进行中`)
            busy = true
          }
        }
        if (activityEl) {
          activityEl.textContent = parts.join(' · ')
          activityEl.classList.toggle('busy', busy)
        }
      }
    } catch {}
    finally {
      activityTimer = setTimeout(pollActivity, busy ? 2000 : 6000)
    }
  }
  pollActivity()

  let pending = JSON.parse(localStorage.getItem('pending-message') || 'null')
  if (pending && seen.has('me/' + pending.id)) { pending = null; localStorage.removeItem('pending-message') }
  if (pending) { input.value = pending.text; autoResize() }

  byId('compose').onsubmit = async event => {
    event.preventDefault()
    const text = input.value.trim()
    if (!text || button.disabled) return
    if (!pending || pending.text !== text) pending = { id: crypto.randomUUID(), text }
    localStorage.setItem('pending-message', JSON.stringify(pending))
    button.disabled = input.disabled = true
    try {
      const response = await post('/say', pending)
      if (response.status === 401) return location.reload()
      if (!response.ok) throw Error()
      append('me', pending.id, text, Date.now(), true)
      localStorage.removeItem('pending-message')
      pending = null
      input.value = ''
      autoResize()
      statusText('已送达')
      fastPollUntil = Date.now() + 20000
      pollActivity()
    } catch { statusText('尚未确认送达，可点发送重试。') }
    finally { button.disabled = input.disabled = false }
  }
}
