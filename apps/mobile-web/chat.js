const byId = id => document.getElementById(id)
const statusText = text => { const el = byId('status'); if (el) el.textContent = text }
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? '{}' : JSON.stringify(body) })

const CHECK_SVG = '<svg class="tick-icon" viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M2.2 8.7 5.3 11.8 11.4 4.8M7.5 11.8 13.8 4.8"/></svg>'
const COPY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
const COPIED_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>'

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
  dispatching: '正在准备…',
  preparing: '正在准备…',
  scene_received: '正在思考…',
  model_request: '正在思考…',
  model_wait: '正在思考…',
  model_headers: '正在输入…',
  model_body_complete: '正在输入…',
  action_start: '正在执行动作…',
  action_end: '正在整理结果…',
  scene_complete: '正在输入…',
  processing: '正在输入…',
  checking_commit: '即将送达…',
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

function formatModelBadge(model) {
  if (!model) return ''
  const raw = String(model).replace(/^google-ai-studio\//, '').trim()
  if (/^gemini-4-hydrogen$/i.test(raw)) return 'Gemini 4 Hydrogen'
  if (/^gemini-4-carbon$/i.test(raw)) return 'Gemini 4 Carbon'
  if (/^gemini-4-neon$/i.test(raw)) return 'Gemini 4 Neon'
  if (/^gemini-/i.test(raw)) return raw
  return raw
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

let toastTimer = null
function showToast(message) {
  const el = byId('toast')
  if (!el) return
  el.textContent = message
  el.hidden = false
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el.hidden = true }, 1600)
}

async function copyText(text, toastMsg = '已复制') {
  if (!text) return false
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
    showToast(toastMsg)
    return true
  } catch {
    return false
  }
}

/* Safe DOM-built Markdown renderer (zero innerHTML on user/model content) */
function appendInlineMarkdown(container, text) {
  const re = /`([^`\n]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*|(https?:\/\/[^\s<>"']+)/g
  let last = 0
  for (let m; (m = re.exec(text)) !== null;) {
    if (m.index > last) container.append(document.createTextNode(text.slice(last, m.index)))
    if (m[1] !== undefined) {
      const code = document.createElement('code')
      code.textContent = m[1]
      container.append(code)
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const a = document.createElement('a')
      a.href = m[3]
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = m[2]
      container.append(a)
    } else if (m[4] !== undefined) {
      const strong = document.createElement('strong')
      appendInlineMarkdown(strong, m[4])
      container.append(strong)
    } else if (m[5] !== undefined) {
      const del = document.createElement('del')
      appendInlineMarkdown(del, m[5])
      container.append(del)
    } else if (m[6] !== undefined) {
      const em = document.createElement('em')
      appendInlineMarkdown(em, m[6])
      container.append(em)
    } else if (m[7] !== undefined) {
      let url = m[7]
      let trailing = ''
      while (/[.,!?;:)\]}。，、！？；：）》”’]$/.test(url)) {
        trailing = url.slice(-1) + trailing
        url = url.slice(0, -1)
      }
      if (url.length > 8) {
        const a = document.createElement('a')
        a.href = url
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        a.textContent = url
        container.append(a)
      } else {
        container.append(document.createTextNode(url))
      }
      if (trailing) container.append(document.createTextNode(trailing))
    }
    last = re.lastIndex
  }
  if (last < text.length) container.append(document.createTextNode(text.slice(last)))
}

function appendLinesWithBreaks(parent, lines) {
  lines.forEach((line, idx) => {
    if (idx > 0) parent.append(document.createElement('br'))
    appendInlineMarkdown(parent, line)
  })
}

function renderMarkdownBlocks(container, markdown) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }

    // Horizontal rule
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      container.append(document.createElement('hr'))
      i++
      continue
    }

    // Heading (# .. ####)
    const heading = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line)
    if (heading) {
      const tag = 'h' + Math.min(4, heading[1].length)
      const h = document.createElement(tag)
      appendInlineMarkdown(h, heading[2])
      container.append(h)
      i++
      continue
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quote = document.createElement('blockquote')
      const quoteLines = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      renderMarkdownBlocks(quote, quoteLines.join('\n'))
      container.append(quote)
      continue
    }

    // Markdown table (| a | b | + | --- | --- |)
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      const parseCells = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
      const headers = parseCells(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(parseCells(lines[i]))
        i++
      }
      const wrap = document.createElement('div')
      wrap.className = 'md-table-wrap'
      const table = document.createElement('table')
      table.className = 'md-table'
      const thead = document.createElement('thead')
      const hr = document.createElement('tr')
      for (const cell of headers) {
        const th = document.createElement('th')
        appendInlineMarkdown(th, cell)
        hr.append(th)
      }
      thead.append(hr)
      table.append(thead)
      const tbody = document.createElement('tbody')
      for (const r of rows) {
        const tr = document.createElement('tr')
        for (let c = 0; c < headers.length; c++) {
          const td = document.createElement('td')
          appendInlineMarkdown(td, r[c] || '')
          tr.append(td)
        }
        tbody.append(tr)
      }
      table.append(tbody)
      wrap.append(table)
      container.append(wrap)
      continue
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const ul = document.createElement('ul')
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const li = document.createElement('li')
        appendInlineMarkdown(li, lines[i].replace(/^\s*[-*•]\s+/, ''))
        ul.append(li)
        i++
      }
      container.append(ul)
      continue
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const ol = document.createElement('ol')
      const startMatch = /^\s*(\d+)[.)]\s+/.exec(line)
      if (startMatch && Number(startMatch[1]) > 1) ol.start = Number(startMatch[1])
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        const li = document.createElement('li')
        appendInlineMarkdown(li, lines[i].replace(/^\s*\d+[.)]\s+/, ''))
        ol.append(li)
        i++
      }
      container.append(ol)
      continue
    }

    // Paragraph (stop before blank line or next block construct)
    const paraLines = []
    while (
      i < lines.length
      && lines[i].trim()
      && !/^\s*(?:[-*_]\s*){3,}$/.test(lines[i])
      && !/^#{1,4}\s+/.test(lines[i])
      && !/^\s*>\s?/.test(lines[i])
      && !/^\s*[-*•]\s+/.test(lines[i])
      && !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    const p = document.createElement('p')
    appendLinesWithBreaks(p, paraLines)
    container.append(p)
  }
}

function renderRichText(container, rawText, isUser = false) {
  container.textContent = ''
  const text = String(rawText || '')
  if (isUser) {
    appendInlineMarkdown(container, text)
    return
  }
  const fenceRe = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g
  let last = 0
  for (let match; (match = fenceRe.exec(text)) !== null;) {
    if (match.index > last) renderMarkdownBlocks(container, text.slice(last, match.index))
    const lang = (match[1] || 'code').trim()
    const codeText = match[2].replace(/\n$/, '')
    const wrap = document.createElement('div')
    wrap.className = 'code-block'
    const head = document.createElement('div')
    head.className = 'code-head'
    const label = document.createElement('span')
    label.textContent = lang
    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'code-copy-btn'
    copyBtn.textContent = '复制代码'
    copyBtn.onclick = async e => {
      e.stopPropagation()
      if (await copyText(codeText, '已复制代码')) {
        copyBtn.textContent = '已复制'
        setTimeout(() => { copyBtn.textContent = '复制代码' }, 1500)
      }
    }
    head.append(label, copyBtn)
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.textContent = codeText
    pre.append(code)
    wrap.append(head, pre)
    container.append(wrap)
    last = fenceRe.lastIndex
  }
  if (last < text.length) renderMarkdownBlocks(container, text.slice(last))
}

if (byId('login')) byId('login').onsubmit = async event => {
  event.preventDefault()
  try {
    const response = await post('/session', { password: byId('password').value })
    if (response.ok) return location.reload()
    statusText(response.status === 429 ? '尝试次数过多，请稍后再试。' : '口令验证失败。')
  } catch { statusText('网络未连接，请重试。') }
}

function pendingMessageStore(userId) {
  localStorage.removeItem('pending-message')
  const key = 'pending-message:' + userId
  return {
    read: () => JSON.parse(localStorage.getItem(key) || 'null'),
    write: message => localStorage.setItem(key, JSON.stringify(message)),
    clear: () => localStorage.removeItem(key),
  }
}

if (byId('logout-btn')) {
  byId('logout-btn').onclick = async () => {
    pendingMessageStore(byId('dashboard').dataset.userId).clear()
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
      agentEl.textContent = ''
      const dot = document.createElement('span')
      dot.className = 'state-dot'
      agentEl.append(dot, document.createTextNode(data.agentOnline ? '在线' : '暂不可用'))
      agentEl.className = data.agentOnline ? 'online' : 'offline'
    }
    const bannerDot = byId('banner-dot')
    const bannerSub = byId('banner-sub')
    const activeTasks = Array.isArray(data.tasks) ? data.tasks.filter(t => ['queued', 'running', 'waiting_confirmation'].includes(t.status)) : []
    if (bannerDot) {
      bannerDot.className = 'presence-dot ' + (!data.agentOnline ? 'offline' : (data.runtime?.phase === 'processing' ? 'busy' : 'online'))
    }
    if (bannerSub) {
      const modelLabel = formatModelBadge(data.runtime?.activeModel)
      if (!data.agentOnline) bannerSub.textContent = data.message || '暂不可用'
      else if (data.runtime?.phase === 'processing') bannerSub.textContent = '正在处理消息…'
      else if (activeTasks.length) bannerSub.textContent = `${activeTasks.length} 个后台任务进行中`
      else bannerSub.textContent = modelLabel ? `在线 · ${modelLabel}` : '在线 · 随时可聊'
    }
    const buildEl = byId('android-build')
    if (buildEl) buildEl.textContent = data.androidBuild !== null ? String(data.androidBuild) : '暂无版本信息'
    const timeEl = byId('checked-time')
    if (timeEl) timeEl.textContent = `北京时间 ${formatClockFull(data.checkedAt || Date.now())} 更新`

    const container = byId('dashboard-details')
    if (!container || !data.authenticated) return
    container.textContent = ''

    if (data.identity) {
      const idSection = document.createElement('section')
      idSection.className = 'card'
      const idTitle = document.createElement('h3')
      idTitle.textContent = '当前设备身份'
      const idDl = document.createElement('dl')
      idDl.append(
        makeRow('身份标记', data.identity.label || data.identity.userId),
        makeRow('角色类型', data.identity.role === 'owner' ? '主人（独立主库）' : (data.message || '测试用户（完全隔离空间）'))
      )
      idSection.append(idTitle, idDl)
      container.append(idSection)
    }

    const rt = data.runtime
    const phaseText = rt?.phase ? (PHASE_LABELS[rt.phase] || rt.phase) : (data.agentOnline ? '在线' : '离线')
    const stageText = rt?.progress?.stage ? (STAGE_LABELS[rt.progress.stage] || rt.progress.stage) : '待命中'
    const stageElapsed = rt?.progress?.stageStartedAt ? formatDuration(Math.max(0, (data.checkedAt || Date.now()) - rt.progress.stageStartedAt)) : ''

    const rtSection = document.createElement('section')
    rtSection.className = 'card'
    const rtTitle = document.createElement('h3')
    rtTitle.textContent = '运行状态'
    const rtDl = document.createElement('dl')
    if (rt?.activeModel) {
      rtDl.append(makeRow('当前生效通道', `${rt.activeProviderLabel ? rt.activeProviderLabel + ' · ' : ''}${rt.activeModel}`))
    }
    rtDl.append(
      makeRow('当前工作态', phaseText),
      makeRow('排队消息', `${Number(rt?.pendingRequests) || 0} 条`),
      makeRow('当前阶段', stageText + (stageElapsed ? ' · ' + stageElapsed : ''))
    )
    rtSection.append(rtTitle, rtDl)
    container.append(rtSection)

    const latSection = document.createElement('section')
    latSection.className = 'card'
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
    taskSection.className = 'card'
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
    const label = refreshLink?.querySelector('span')
    if (manual && label) label.textContent = '刷新中…'
    try {
      const response = await fetch('/api/status')
      if (response.status === 401) return location.reload()
      if (response.ok) renderDetails(await response.json())
    } catch {}
    finally { if (manual && label) label.textContent = '刷新' }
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
  const list = byId('messages'), input = byId('text'), button = byId('compose').querySelector('button[type="submit"]')
  const jumpBtn = byId('jump-bottom'), jumpDot = byId('jump-dot'), activityEl = byId('activity'), presenceDot = byId('presence-dot')
  const thinkingBar = byId('thinking-indicator'), thinkingText = byId('thinking-text')
  const quickBtn = byId('quick-btn'), quickMenu = byId('quick-menu'), quickTasksBtn = byId('quick-tasks')
  const seen = new Set()
  const rawContents = new WeakMap()
  let lastDayKey = ''
  let lastRole = ''
  let lastCreated = 0
  let latestCursor = Number(list.dataset.cursor) || 0
  let feed = null
  let fastPollUntil = 0
  let awaitingReply = false

  // Time-aware warm greeting for empty state
  const greetingEl = byId('empty-greeting')
  if (greetingEl) {
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', hour: 'numeric', hour12: false }).format(new Date()))
    if (hour >= 5 && hour < 11) greetingEl.textContent = '早上好，想聊点什么？'
    else if (hour >= 11 && hour < 14) greetingEl.textContent = '中午好，忙完这阵了吗？'
    else if (hour >= 14 && hour < 18) greetingEl.textContent = '下午好，今天过得怎么样？'
    else if (hour >= 18 && hour < 23) greetingEl.textContent = '晚上好，想聊点什么？'
    else greetingEl.textContent = '夜深了，还在忙吗？'
  }

  const removeEmptyState = () => {
    const empty = byId('empty-state')
    if (empty) empty.remove()
  }

  const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 120
  const scrollToBottom = (smooth = false) => {
    list.scrollTo({ top: list.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    if (jumpBtn) jumpBtn.hidden = true
    if (jumpDot) jumpDot.hidden = true
  }

  const setThinking = (visible, text) => {
    if (!thinkingBar) return
    thinkingBar.hidden = !visible
    if (visible && thinkingText && text) thinkingText.textContent = text
  }

  const buildFamilaActions = (item, created) => {
    const bar = document.createElement('div')
    bar.className = 'msg-actions'
    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'msg-action-btn'
    copyBtn.setAttribute('aria-label', '复制回复')
    copyBtn.innerHTML = COPY_SVG + '<span>复制</span>'
    copyBtn.onclick = async e => {
      e.stopPropagation()
      const ok = await copyText(rawContents.get(item) || '', '已复制回复')
      if (ok) {
        copyBtn.innerHTML = COPIED_SVG + '<span>已复制</span>'
        setTimeout(() => { copyBtn.innerHTML = COPY_SVG + '<span>复制</span>' }, 1500)
      }
    }
    bar.append(copyBtn)
    const clock = formatClock(created)
    if (clock) {
      const tm = document.createElement('time')
      tm.className = 'msg-time-inline'
      tm.textContent = clock
      bar.append(tm)
    }
    return bar
  }

  const attachUserCopyHandler = (item, bubble) => {
    bubble.addEventListener('dblclick', event => {
      if (event.target.closest('a')) return
      copyText(rawContents.get(item) || '', '已复制消息')
    })
  }

  const maybeInsertDayDivider = (created, beforeNode) => {
    const key = formatDayKey(created)
    if (!key || key === lastDayKey) return false
    lastDayKey = key
    const divider = document.createElement('li')
    divider.className = 'day-divider'
    divider.textContent = formatDayLabel(key)
    if (beforeNode) list.insertBefore(divider, beforeNode)
    else list.append(divider)
    return true
  }

  const hydrateExisting = () => {
    const items = Array.from(list.children)
    for (const item of items) {
      if (!item.dataset.id) continue
      const role = item.classList.contains('me') ? 'me' : 'famila'
      seen.add(role + '/' + item.dataset.id)
      const created = Number(item.dataset.created) || 0
      const brokeDay = maybeInsertDayDivider(created, item)
      if (!brokeDay && lastRole === role && (!created || !lastCreated || Math.abs(created - lastCreated) < 300000)) {
        item.classList.add('grouped')
      }
      lastRole = role
      lastCreated = created
      const textEl = item.querySelector('.msg-text')
      if (textEl) {
        const raw = textEl.textContent || ''
        rawContents.set(item, raw)
        renderRichText(textEl, raw, role === 'me')
      }
      const bubble = item.querySelector('.bubble')
      if (role === 'famila') {
        const oldMeta = item.querySelector('.msg-meta')
        if (oldMeta) oldMeta.remove()
        item.append(buildFamilaActions(item, created))
      } else if (bubble) {
        attachUserCopyHandler(item, bubble)
      }
    }
  }

  const append = (role, id, content, created = Date.now(), forceScroll = false) => {
    const key = role + '/' + id
    if (seen.has(key)) return false
    seen.add(key)
    removeEmptyState()
    if (role === 'famila') {
      awaitingReply = false
      setThinking(false)
    }
    const shouldStick = forceScroll || nearBottom()
    const brokeDay = maybeInsertDayDivider(created)
    const node = document.createElement('li')
    node.className = `msg ${role} fresh`
    if (!brokeDay && lastRole === role && (!created || !lastCreated || Math.abs(created - lastCreated) < 300000)) {
      node.classList.add('grouped')
    }
    lastRole = role
    lastCreated = created
    node.dataset.id = id
    node.dataset.created = String(created || 0)
    rawContents.set(node, content)

    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    const textEl = document.createElement('div')
    textEl.className = 'msg-text'
    renderRichText(textEl, content, role === 'me')
    bubble.append(textEl)

    if (role === 'me') {
      const meta = document.createElement('span')
      meta.className = 'msg-meta'
      const clock = formatClock(created)
      if (clock) {
        const time = document.createElement('time')
        time.textContent = clock
        meta.append(time)
      }
      meta.insertAdjacentHTML('beforeend', CHECK_SVG)
      bubble.append(meta)
      attachUserCopyHandler(node, bubble)
      node.append(bubble)
    } else {
      node.append(bubble, buildFamilaActions(node, created))
    }

    list.append(node)
    if (shouldStick) scrollToBottom(false)
    else if (jumpBtn) {
      jumpBtn.hidden = false
      if (jumpDot && role === 'famila') jumpDot.hidden = false
    }
    return true
  }

  hydrateExisting()
  scrollToBottom(false)

  // Starter chips fill composer cleanly without forcing send
  for (const chip of document.querySelectorAll('.starter-chip')) {
    chip.onclick = () => {
      const prompt = chip.dataset.prompt || ''
      if (!prompt) return
      input.value = prompt
      autoResize()
      input.focus()
    }
  }

  list.addEventListener('scroll', () => {
    if (!jumpBtn) return
    if (nearBottom()) {
      jumpBtn.hidden = true
      if (jumpDot) jumpDot.hidden = true
    } else if (list.scrollHeight - list.clientHeight > 200) {
      jumpBtn.hidden = false
    }
  }, { passive: true })
  if (jumpBtn) jumpBtn.onclick = () => scrollToBottom(true)

  const syncSendButton = () => {
    button.classList.toggle('empty', !input.value.trim())
  }
  const autoResize = () => {
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight, 140) + 'px'
    syncSendButton()
  }
  input.addEventListener('input', autoResize)
  input.addEventListener('keydown', event => {
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches
    if (!coarse && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      byId('compose').requestSubmit()
    }
  })
  syncSendButton()

  // Quick '+' menu
  const closeQuickMenu = () => {
    if (!quickMenu || !quickBtn) return
    quickMenu.hidden = true
    quickBtn.setAttribute('aria-expanded', 'false')
  }
  if (quickBtn && quickMenu) {
    quickBtn.onclick = e => {
      e.stopPropagation()
      const nextHidden = !quickMenu.hidden
      quickMenu.hidden = nextHidden
      quickBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true')
    }
    document.addEventListener('click', e => {
      if (!quickMenu.hidden && !quickMenu.contains(e.target) && e.target !== quickBtn) closeQuickMenu()
    })
  }

  const syncMissed = async () => {
    try {
      const response = await fetch(list.dataset.legacy === 'true' ? '/recent' : '/chat/sync')
      if (response.status === 401) return location.reload()
      if (!response.ok) return
      const notice = byId('offline-notice')
      if (notice) notice.remove()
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
      statusText('重连中…')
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
      } catch { statusText('重连中…') }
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

  const taskPill = byId('task-pill')
  const taskPillText = byId('task-pill-text')
  const taskDrawer = byId('task-drawer')
  const taskDrawerTitle = byId('task-drawer-title')
  const taskDrawerBody = byId('task-drawer-body')
  const toggleTaskDrawer = forceOpen => {
    if (!taskPill || !taskDrawer) return
    const nextHidden = forceOpen === true ? false : !taskDrawer.hidden
    taskDrawer.hidden = nextHidden
    taskPill.setAttribute('aria-expanded', nextHidden ? 'false' : 'true')
    if (!nextHidden) pollActivity()
  }
  if (taskPill && taskDrawer) {
    taskPill.onclick = () => toggleTaskDrawer()
  }
  if (quickTasksBtn) {
    quickTasksBtn.onclick = () => {
      closeQuickMenu()
      toggleTaskDrawer(true)
    }
  }

  function renderTaskDrawer(agentOnline, allTasks) {
    if (!taskDrawerTitle || !taskDrawerBody) return
    taskDrawerBody.textContent = ''
    if (!agentOnline) {
      taskDrawerTitle.textContent = 'Agent 暂不可用'
      const p = document.createElement('p')
      p.className = 'task-drawer-empty'
      p.textContent = '当前无法读取后台任务状态。'
      taskDrawerBody.append(p)
      return
    }
    if (!Array.isArray(allTasks)) {
      taskDrawerTitle.textContent = '后台任务状态不可用'
      const p = document.createElement('p')
      p.className = 'task-drawer-empty'
      p.textContent = '当前 Agent 为兼容模式，暂未上报任务列表。'
      taskDrawerBody.append(p)
      return
    }
    const active = allTasks.filter(t => ['queued', 'running', 'waiting_confirmation'].includes(t.status))
    const recent = allTasks.filter(t => !['queued', 'running', 'waiting_confirmation'].includes(t.status)).slice(0, 3)
    taskDrawerTitle.textContent = active.length
      ? `当前有 ${active.length} 个后台任务挂起`
      : '当前后台空闲（0 个挂起任务）'

    const appendTaskItems = (items, heading) => {
      if (!items.length) return
      if (heading) {
        const h = document.createElement('div')
        h.className = 'task-drawer-group'
        h.textContent = heading
        taskDrawerBody.append(h)
      }
      const ul = document.createElement('ul')
      ul.className = 'task-list task-list-compact'
      for (const task of items) {
        const li = document.createElement('li')
        li.className = 'task-item task-' + task.status
        const head = document.createElement('div')
        head.className = 'task-head'
        const title = document.createElement('span')
        title.className = 'task-title'
        const laneTag = String(task.id || '').startsWith('codex-') ? '[Codex] ' : String(task.id || '').startsWith('fast-') ? '[快查] ' : ''
        title.textContent = laneTag + String(task.instruction || task.id || '').slice(0, 80)
        const badge = document.createElement('span')
        badge.className = 'badge badge-' + task.status
        badge.textContent = TASK_STATUS_LABELS[task.status] || task.status
        head.append(title, badge)
        li.append(head)
        const sum = summarizeTask(task.summary)
        if (sum) {
          const p = document.createElement('p')
          p.className = 'task-summary'
          p.textContent = sum
          li.append(p)
        }
        const meta = document.createElement('div')
        meta.className = 'task-meta'
        const rev = document.createElement('span')
        rev.textContent = `v${Number(task.revision) || 0}`
        const tm = document.createElement('span')
        tm.textContent = task.updatedAt ? formatClock(task.updatedAt) : ''
        meta.append(rev, tm)
        li.append(meta)
        ul.append(li)
      }
      taskDrawerBody.append(ul)
    }

    if (!active.length) {
      const p = document.createElement('p')
      p.className = 'task-drawer-empty'
      p.textContent = '当前没有挂起或执行中的任务，后台处于空闲状态。'
      taskDrawerBody.append(p)
    } else {
      appendTaskItems(active, '')
    }
    if (recent.length) appendTaskItems(recent, '最近结束')
  }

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
        const activeTasks = Array.isArray(data.tasks) ? data.tasks.filter(t => ['queued', 'running', 'waiting_confirmation'].includes(t.status)) : []
        let stateKind = 'online'
        let subtitle = ''
        let processingNow = false
        let stageLabel = ''
        if (!data.agentOnline) {
          subtitle = '暂不可用'
          stateKind = 'offline'
        } else {
          const rt = data.runtime
          if (rt?.phase === 'processing' || rt?.progress?.stage) {
            stageLabel = ACTIVITY_LABELS[rt?.progress?.stage] || '正在输入…'
            subtitle = stageLabel
            busy = true
            processingNow = true
            stateKind = 'busy'
          } else if (rt?.phase === 'collecting' || (rt?.pendingRequests || 0) > 0) {
            stageLabel = '正在接收消息…'
            subtitle = stageLabel
            busy = true
            processingNow = true
            stateKind = 'busy'
          } else {
            const modelBadge = formatModelBadge(rt?.activeModel)
            subtitle = modelBadge || '在线'
          }
          if (activeTasks.length && stateKind === 'online') stateKind = 'busy'
        }
        if (presenceDot) presenceDot.className = 'presence-dot ' + stateKind
        if (activityEl) {
          activityEl.textContent = subtitle
          activityEl.className = 'activity ' + (stateKind === 'online' ? '' : stateKind)
        }
        if (processingNow) {
          setThinking(true, '法弥拉' + (stageLabel || '正在思考…'))
        } else if (!awaitingReply) {
          setThinking(false)
        } else if (Date.now() > fastPollUntil) {
          awaitingReply = false
          setThinking(false)
        }
        if (taskPill && taskPillText) {
          if (!data.agentOnline) {
            taskPill.className = 'task-pill offline'
            taskPillText.textContent = '离线'
          } else if (activeTasks.length) {
            const waiting = activeTasks.filter(t => t.status === 'waiting_confirmation').length
            taskPill.className = 'task-pill ' + (waiting ? 'warn' : 'busy')
            taskPillText.textContent = waiting ? `待确认 ${waiting}` : `挂起 ${activeTasks.length} 项`
          } else {
            taskPill.className = 'task-pill idle'
            taskPillText.textContent = '后台空闲'
          }
        }
        renderTaskDrawer(data.agentOnline, data.tasks)
      }
    } catch {}
    finally {
      activityTimer = setTimeout(pollActivity, busy ? 1800 : 6000)
    }
  }
  pollActivity()

  const draft = pendingMessageStore(list.dataset.userId)
  let pending = draft.read()
  if (pending && seen.has('me/' + pending.id)) { pending = null; draft.clear() }
  if (pending) { input.value = pending.text; autoResize() }

  byId('compose').onsubmit = async event => {
    event.preventDefault()
    const text = input.value.trim()
    if (!text || button.disabled) return
    if (!pending || pending.text !== text) pending = { id: crypto.randomUUID(), text }
    draft.write(pending)
    button.disabled = input.disabled = true
    try {
      const response = await post('/say', pending)
      if (response.status === 401) return location.reload()
      if (response.status === 429) {
        let msg = '今日测试额度已满，明天再来吧'
        try { const j = await response.json(); if (j?.error) msg = j.error } catch {}
        showToast(msg)
        statusText(msg)
        return
      }
      if (!response.ok) throw Error()
      append('me', pending.id, text, Date.now(), true)
      draft.clear()
      pending = null
      input.value = ''
      autoResize()
      statusText('')
      awaitingReply = true
      setThinking(true, '法弥拉正在思考…')
      fastPollUntil = Date.now() + 25000
      pollActivity()
    } catch { statusText('发送失败，可重试') }
    finally { button.disabled = input.disabled = false }
  }
}
