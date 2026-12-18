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
const INCIDENT_CATEGORY_LABELS = {
  model_failover: '容灾切换',
  mind_failure: '主心智失败',
  subagent_failure: '子代理失败',
  subagent_receipt_retry: '回执重试',
  background_task: '后台维护',
}

// Suppress native Android WebView text selection & system context menu everywhere
// except inside explicit editable inputs and the opt-in partial-selection sheet.
const isSelectableTarget = target => Boolean(target && target.closest && target.closest('input, textarea, .selectable-text'))
document.addEventListener('contextmenu', event => {
  if (!isSelectableTarget(event.target)) event.preventDefault()
})
document.addEventListener('selectstart', event => {
  if (!isSelectableTarget(event.target)) event.preventDefault()
})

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

function formatSceneTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))
}

function cleanTaskTitle(instruction, fallbackId) {
  const raw = String(instruction || fallbackId || '')
    .replace(/\s*【管家交付约定】[\s\S]*$/u, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!raw) return String(fallbackId || '后台任务')
  return raw.length > 46 ? raw.slice(0, 46) + '…' : raw
}

function summarizeTaskKey(task) {
  const text = String(task?.summary || '').trim()
  if (!text) return ''
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.documents) && parsed.documents.length) {
        const docs = parsed.documents.filter(d => d && typeof d.title === 'string' && d.title.trim())
        if (docs.length) {
          return `产物：《${docs[0].title.trim().slice(0, 32)}》${docs.length > 1 ? ` 等 ${docs.length} 份` : ''}`
        }
      }
      if (task.status !== 'completed' && typeof parsed.summary === 'string' && parsed.summary.trim()) {
        return parsed.summary.trim().slice(0, 64)
      }
      return ''
    }
  } catch {}
  if (task.status === 'completed') return ''
  return text.replace(/\s+/g, ' ').slice(0, 64)
}

function pickDashboardTasks(tasks) {
  if (!Array.isArray(tasks)) return []
  const active = tasks.filter(t => ['queued', 'running', 'waiting_confirmation'].includes(t.status))
  const done = tasks.filter(t => !['queued', 'running', 'waiting_confirmation'].includes(t.status))
  return [...active, ...done.slice(0, Math.max(1, 4 - active.length))].slice(0, 5)
}

function summarizeTask(summary) {
  if (!summary) return ''
  const text = String(summary).trim()
  if (!text) return ''
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.documents) && parsed.documents.length) {
        const docs = parsed.documents.filter(d => d && typeof d.title === 'string')
        if (docs.length) {
          const first = docs[0]
          const more = docs.length > 1 ? ` 等 ${docs.length} 份文档` : ''
          const detail = typeof first.summary === 'string' && first.summary.trim() ? ` · ${first.summary.trim()}` : ''
          return `《${first.title.trim()}》${more}${detail}`.slice(0, 160)
        }
      }
      if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
        const count = Array.isArray(parsed.sources) ? parsed.sources.length : 0
        return parsed.summary.trim().slice(0, 160) + (count ? `（${count} 条来源）` : '')
      }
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
    read: () => {
      try { return JSON.parse(localStorage.getItem(key) || 'null') }
      catch { return null }
    },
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
      if (!data.agentOnline) bannerSub.textContent = data.message || '暂不可用'
      else if (data.runtime?.phase === 'processing') bannerSub.textContent = '正在处理消息…'
      else if (activeTasks.length) bannerSub.textContent = `${activeTasks.length} 个后台任务进行中`
      else bannerSub.textContent = '在线 · 随时可聊'
    }
    const buildEl = byId('android-build')
    if (buildEl) buildEl.textContent = data.androidBuild !== null ? String(data.androidBuild) : '暂无版本信息'
    const timeEl = byId('checked-time')
    if (timeEl) timeEl.textContent = `北京时间 ${formatClockFull(data.checkedAt || Date.now())} 更新`

    const container = byId('dashboard-details')
    if (!container || !data.authenticated) return
    const opened = new Set([...container.querySelectorAll('.dash-group[open]')].map(node => node.id))
    const existingScenes = [...container.querySelectorAll('details.scene-item[data-scene-id]')]
    const openSceneIds = existingScenes.length
      ? new Set(existingScenes.filter(el => el.open).map(el => el.dataset.sceneId))
      : null
    container.textContent = ''

    if (data.identity) {
      const idSection = document.createElement('section')
      idSection.className = 'card'
      idSection.id = 'identity-card'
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
    rtSection.id = 'runtime-card'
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

    if (data.identity?.role === 'owner' && Array.isArray(data.scenes)) {
      const scSection = document.createElement('section')
      scSection.className = 'card'
      scSection.id = 'scenes-card'
      const scTitle = document.createElement('h3')
      scTitle.textContent = '近三幕剧幕'
      scSection.append(scTitle)
      if (!data.scenes.length) {
        const empty = document.createElement('p')
        empty.className = 'empty'
        empty.textContent = '暂无已落库的剧幕记录。'
        scSection.append(empty)
      } else {
        const wrap = document.createElement('div')
        wrap.className = 'scene-list'
        const labels = ['最新一幕', '上一幕', '更早一幕']
        data.scenes.slice(0, 3).forEach((scene, idx) => {
          const details = document.createElement('details')
          details.className = 'scene-item'
          const sid = String(scene.id ?? idx)
          details.dataset.sceneId = sid
          if (openSceneIds ? openSceneIds.has(sid) : idx === 0) details.open = true
          const sum = document.createElement('summary')
          sum.className = 'scene-summary'
          const lbl = document.createElement('span')
          lbl.className = 'scene-label'
          lbl.textContent = labels[idx] || `第 ${idx + 1} 幕`
          sum.append(lbl)
          if (scene.occurredAt) {
            const tm = document.createElement('time')
            tm.className = 'scene-time'
            tm.textContent = formatSceneTime(scene.occurredAt)
            sum.append(tm)
          }
          const bodyText = String(scene.content || '').trim()
          const prev = document.createElement('span')
          prev.className = 'scene-preview'
          const compact = bodyText.replace(/\s+/g, ' ')
          prev.textContent = compact.slice(0, 52) + (compact.length > 52 ? '…' : '')
          sum.append(prev)
          const body = document.createElement('div')
          body.className = 'scene-body'
          body.textContent = bodyText
          details.append(sum, body)
          wrap.append(details)
        })
        scSection.append(wrap)
      }
      container.append(scSection)
    }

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
    } else {
      const shown = pickDashboardTasks(data.tasks)
      if (!shown.length) {
        const empty = document.createElement('p')
        empty.className = 'empty'
        empty.textContent = '当前暂无后台任务。'
        taskSection.append(empty)
      } else {
        const ul = document.createElement('ul')
        ul.className = 'task-list compact-task-list'
        let showedDoneReannounce = false
        for (const task of shown) {
          const li = document.createElement('li')
          li.className = `task-item compact task-${task.status}`
          const head = document.createElement('div')
          head.className = 'task-head'
          const title = document.createElement('span')
          title.className = 'task-title'
          title.textContent = cleanTaskTitle(task.instruction, task.id)
          const badge = document.createElement('span')
          badge.className = `badge badge-${task.status}`
          badge.textContent = TASK_STATUS_LABELS[task.status] || task.status
          head.append(title, badge)
          li.append(head)
          const detail = summarizeTaskKey(task)
          if (detail) {
            const p = document.createElement('p')
            p.className = 'task-summary'
            p.textContent = detail
            li.append(p)
          }
          const meta = document.createElement('div')
          meta.className = 'task-meta'
          if (task.updatedAt) {
            const t = document.createElement('span')
            t.textContent = formatClock(task.updatedAt)
            meta.append(t)
          }
          if (task.status === 'waiting_confirmation') {
            const reply = document.createElement('a')
            reply.className = 'mini-link-btn'
            reply.href = '/#tasks'
            reply.textContent = '去对话回复'
            meta.append(reply)
          }
          const isTerminal = ['completed', 'failed', 'cancelled'].includes(task.status)
          const canReannounce = isTerminal && (task.status !== 'completed' || !showedDoneReannounce)
          if (task.status === 'completed' && canReannounce) showedDoneReannounce = true
          if (canReannounce) {
            const reBtn = document.createElement('button')
            reBtn.type = 'button'
            reBtn.className = 'mini-link-btn'
            reBtn.textContent = '重新汇报'
            reBtn.dataset.reannounceTask = task.id
            meta.append(reBtn)
          }
          if (meta.childNodes.length) li.append(meta)
          ul.append(li)
        }
        taskSection.append(ul)
      }
    }
    container.append(taskSection)

    if (data.identity?.role === 'owner' && data.incidents) {
      const inc = data.incidents
      const incSection = document.createElement('section')
      incSection.className = 'card'
      const headRow = document.createElement('div')
      headRow.className = 'card-head-row'
      const incTitle = document.createElement('h3')
      incTitle.textContent = `最近异常与容灾切换${inc.unreadCount > 0 ? `（${inc.unreadCount} 条未读）` : ''}`
      headRow.append(incTitle)
      if (inc.unreadCount > 0) {
        const ackBtn = document.createElement('button')
        ackBtn.type = 'button'
        ackBtn.className = 'mini-btn'
        ackBtn.textContent = '全部已阅'
        ackBtn.id = 'ack-incidents-btn'
        headRow.append(ackBtn)
      }
      incSection.append(headRow)
      if (inc.persistenceError) {
        const warn = document.createElement('p')
        warn.className = 'task-summary'
        warn.style.color = 'var(--danger)'
        warn.textContent = inc.persistenceError
        incSection.append(warn)
      }
      const list = Array.isArray(inc.recent) ? inc.recent : []
      if (!list.length) {
        const empty = document.createElement('p')
        empty.className = 'empty'
        empty.textContent = '近期没有模型切换或异常记录，系统运行稳定。'
        incSection.append(empty)
      } else {
        const ul = document.createElement('ul')
        ul.className = 'incident-list'
        for (const item of list.slice(0, 12)) {
          const li = document.createElement('li')
          li.className = `incident-item ${item.acknowledged ? 'acked' : 'unread'} severity-${item.severity || 'warn'}`
          const head = document.createElement('div')
          head.className = 'task-head'
          const title = document.createElement('span')
          title.className = 'task-title'
          title.textContent = `[${INCIDENT_CATEGORY_LABELS[item.category] || item.category}] ${item.title}`
          const outcome = item.outcome || (item.recovered ? 'recovered' : 'failed')
          const badge = document.createElement('span')
          badge.className = `badge ${outcome === 'recovered' ? 'badge-completed' : (outcome === 'retrying' ? 'badge-waiting_confirmation' : 'badge-failed')}`
          badge.textContent = outcome === 'recovered' ? '已恢复' : (outcome === 'retrying' ? '待重试' : '最终失败')
          head.append(title, badge)
          li.append(head)
          const p = document.createElement('p')
          p.className = 'task-summary'
          p.textContent = item.detail || ''
          li.append(p)
          const meta = document.createElement('div')
          meta.className = 'task-meta'
          if (item.modelFrom && item.modelTo) {
            const route = document.createElement('span')
            route.textContent = `${item.modelFrom} → ${item.modelTo}`
            meta.append(route)
          } else if (item.modelFrom) {
            const route = document.createElement('span')
            route.textContent = item.modelFrom
            meta.append(route)
          }
          if (item.created) {
            const t = document.createElement('span')
            t.textContent = formatClockFull(item.created)
            meta.append(t)
          }
          li.append(meta)
          ul.append(li)
        }
        incSection.append(ul)
      }
      container.append(incSection)
    }

    const latSection = document.createElement('section')
    latSection.className = 'card'
    latSection.id = 'latency-card'
    const latTitle = document.createElement('h3')
    latTitle.textContent = '最近一次回复耗时'
    latSection.append(latTitle)
    const receipt = rt?.lastReceipt
    if (receipt) {
      const totalMs = receipt.settledAt && receipt.dispatchedAt ? receipt.settledAt - receipt.dispatchedAt : null
      const workMs = receipt.sentAt && receipt.dispatchedAt ? receipt.sentAt - receipt.dispatchedAt : null
      const settleMs = receipt.settledAt && receipt.handlingAt ? receipt.settledAt - receipt.handlingAt : null
      latSection.dataset.times = JSON.stringify([workMs, totalMs, settleMs])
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
    organizeDashboard(container, opened)
  }

  // Use the same grouping for the first server render and subsequent status snapshots.
  function organizeDashboard(container, opened = new Set()) {
    const latency = container.querySelector('#latency-card')
    const [work, total, settlement] = JSON.parse(latency?.dataset.times || '[]')
    if ([work, total, settlement].every(n => Number.isFinite(n) && n >= 0) &&
        total > 0 && work + settlement <= total) {
      const bar = document.createElement('div')
      bar.className = 'latency-bar'
      bar.setAttribute('aria-hidden', 'true')
      for (const ms of [work, total - work - settlement, settlement]) {
        const part = document.createElement('span')
        part.style.flexGrow = String(ms)
        bar.append(part)
      }
      const list = latency.querySelector('dl')
      list.before(bar)
      list.lastElementChild.before(makeRow('传递与等待', formatDuration(total - work - settlement)))
      list.classList.add('latency-legend')
    }
    const incidents = container.querySelector('.incident-list')
    if (incidents && incidents.children.length > 1) {
      const more = document.createElement('details')
      more.id = 'group-history'
      more.className = 'dash-group'
      more.open = opened.has(more.id)
      const heading = document.createElement('summary')
      heading.textContent = '更早的异常记录（' + (incidents.children.length - 1) + '）'
      const history = document.createElement('ul')
      history.className = 'incident-list'
      history.append(...Array.from(incidents.children).slice(1))
      more.append(heading, history)
      incidents.after(more)
    }
    for (const id of ['runtime-card', 'scenes-card', 'identity-card']) {
      const section = container.querySelector('#' + id)
      if (!section) continue
      const group = document.createElement('details')
      group.className = 'card dash-group'
      group.id = 'group-' + id
      group.open = opened.has(group.id)
      const summary = document.createElement('summary')
      summary.textContent = section.querySelector('h3').textContent
      group.append(summary)
      section.className = 'group-body'
      container.append(group)
      group.append(section)
    }
  }
  if (authenticated) organizeDashboard(byId('dashboard-details'))

  const refreshStatus = async (manual = false) => {
    if (!authenticated || (document.hidden && !manual)) return
    const label = refreshLink?.querySelector('span')
    if (manual && label) label.textContent = '刷新中…'
    try {
      const response = await fetch('/api/status')
      if (response.status === 401) return location.reload()
      if (!response.ok) throw Error()
      renderDetails(await response.json())
    } catch {
      const time = byId('checked-time')
      if (time) time.textContent = '更新失败，当前显示上次的状态'
      if (manual && byId('banner-sub')) byId('banner-sub').textContent = '刷新失败，请稍后重试'
    }
    finally { if (manual && label) label.textContent = '刷新' }
  }

  if (authenticated && refreshLink) {
    refreshLink.onclick = event => {
      event.preventDefault()
      refreshStatus(true)
    }
    const dashContainer = byId('dashboard-details')
    if (dashContainer) {
      dashContainer.addEventListener('click', async event => {
        const ackBtn = event.target.closest && event.target.closest('#ack-incidents-btn')
        if (ackBtn) {
          ackBtn.disabled = true
          try {
            const r = await post('/api/incidents/ack', {})
            if (r.ok) refreshStatus(true)
            else ackBtn.textContent = '写入失败，重试'
          } catch { ackBtn.textContent = '写入失败，重试' }
          finally { ackBtn.disabled = false }
          return
        }
        const reBtn = event.target.closest && event.target.closest('[data-reannounce-task]')
        if (reBtn) {
          const taskId = reBtn.dataset.reannounceTask
          if (!taskId) return
          reBtn.disabled = true
          reBtn.textContent = '已触发…'
          try {
            const r = await post('/api/tasks/' + encodeURIComponent(taskId) + '/reannounce', {})
            reBtn.textContent = r.ok ? '已交给 Famila' : '触发失败'
          } catch { reBtn.textContent = '触发失败' }
        }
      })
    }
    setInterval(() => refreshStatus(false), 5000)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshStatus(false) })
  }
}

if (byId('compose')) {
  const list = byId('messages'), input = byId('text'), button = byId('compose').querySelector('button[type="submit"]')
  const isOwner = list.dataset.role === 'owner'
  const jumpBtn = byId('jump-bottom'), jumpDot = byId('jump-dot'), activityEl = byId('activity'), presenceDot = byId('presence-dot')
  const thinkingBar = byId('thinking-indicator'), thinkingText = byId('thinking-text')
  const quickBtn = byId('quick-btn'), quickMenu = byId('quick-menu'), quickTasksBtn = byId('quick-tasks')
  const ownerAlert = byId('owner-alert'), ownerAlertText = byId('owner-alert-text'), ownerAlertClose = byId('owner-alert-close')
  const msgMenuBackdrop = byId('msg-menu-backdrop'), msgMenu = byId('msg-menu')
  const selectModal = byId('select-modal'), selectBody = byId('select-body'), selectClose = byId('select-close')
  const quoteBar = byId('quote-bar'), quoteTextEl = byId('quote-text'), quoteClear = byId('quote-clear')
  const seen = new Set()
  const itemsByKey = new Map()
  const rawContents = new WeakMap()
  let lastDayKey = ''
  let lastRole = ''
  let lastCreated = 0
  let latestCursor = Number(list.dataset.cursor) || 0
  let feed = null
  let fastPollUntil = 0
  let awaitingReply = false
  let wasProcessing = false
  let dismissedAlertMessage = ''
  let quotedText = ''

  if (ownerAlertClose && ownerAlert) {
    ownerAlertClose.onclick = () => {
      dismissedAlertMessage = ownerAlertText?.textContent || ''
      ownerAlert.hidden = true
    }
  }

  const clearQuote = () => {
    quotedText = ''
    if (quoteBar) quoteBar.hidden = true
    if (quoteTextEl) quoteTextEl.textContent = ''
  }
  const setQuote = text => {
    const clean = String(text || '').replace(/\s+/g, ' ').trim()
    if (!clean) return
    quotedText = clean.slice(0, 120)
    if (quoteTextEl) quoteTextEl.textContent = '引用：' + quotedText
    if (quoteBar) quoteBar.hidden = false
    input.focus()
  }
  if (quoteClear) quoteClear.onclick = clearQuote

  const closeSelectModal = () => {
    if (selectModal) selectModal.hidden = true
  }
  const openSelectModal = text => {
    if (!selectModal || !selectBody) return
    selectBody.textContent = text || ''
    selectModal.hidden = false
  }
  if (selectClose) selectClose.onclick = closeSelectModal
  if (selectModal) {
    selectModal.addEventListener('click', e => {
      if (e.target === selectModal) closeSelectModal()
    })
  }

  let activeMenuItem = null
  const closeMsgMenu = () => {
    if (activeMenuItem) {
      activeMenuItem.classList.remove('pressing')
      activeMenuItem = null
    }
    if (msgMenu) {
      msgMenu.hidden = true
      msgMenu.textContent = ''
    }
    if (msgMenuBackdrop) msgMenuBackdrop.hidden = true
  }
  if (msgMenuBackdrop) msgMenuBackdrop.onclick = closeMsgMenu

  let resendText = null
  let dismissFailedItem = null
  const isActionableFailed = item => Boolean(item?.classList.contains('me') && item.dataset.status === 'failed')

  const positionMsgMenu = anchor => {
    const rect = anchor.getBoundingClientRect()
    const menuRect = msgMenu.getBoundingClientRect()
    const left = Math.max(12, Math.min(window.innerWidth - menuRect.width - 12, rect.left + (rect.width - menuRect.width) / 2))
    const above = rect.top - menuRect.height - 10
    const top = above >= 64 ? above : Math.min(window.innerHeight - menuRect.height - 84, rect.bottom + 10)
    msgMenu.style.left = left + 'px'
    msgMenu.style.top = Math.max(64, top) + 'px'
  }

  const openFailedActionMenu = (item, anchor) => {
    if (!msgMenu || !msgMenuBackdrop || !isActionableFailed(item)) return
    closeMsgMenu()
    activeMenuItem = item
    item.classList.add('pressing')
    const raw = rawContents.get(item) || ''
    const addBtn = (label, onClick, extraClass = '') => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'msg-menu-btn' + (extraClass ? ' ' + extraClass : '')
      btn.textContent = label
      btn.onclick = async e => {
        e.stopPropagation()
        closeMsgMenu()
        await onClick()
      }
      msgMenu.append(btn)
    }
    addBtn('重新发送', () => { if (resendText) void resendText(raw, item) })
    addBtn('删除', () => { if (dismissFailedItem) void dismissFailedItem(item) }, 'danger')
    msgMenuBackdrop.hidden = false
    msgMenu.hidden = false
    positionMsgMenu(anchor)
  }

  const openMsgMenu = (item, bubble, role) => {
    if (!msgMenu || !msgMenuBackdrop) return
    closeMsgMenu()
    activeMenuItem = item
    item.classList.add('pressing')
    const raw = rawContents.get(item) || ''
    const addBtn = (label, onClick, extraClass = '') => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'msg-menu-btn' + (extraClass ? ' ' + extraClass : '')
      btn.textContent = label
      btn.onclick = async e => {
        e.stopPropagation()
        closeMsgMenu()
        await onClick()
      }
      msgMenu.append(btn)
    }
    addBtn('复制', () => copyText(raw, role === 'me' ? '已复制消息' : '已复制回复'))
    addBtn('引用', () => setQuote(raw))
    addBtn('自由选词', () => openSelectModal(raw))
    if (role === 'me' && isActionableFailed(item)) {
      addBtn('重新发送', () => { if (resendText) void resendText(raw, item) })
      addBtn('删除', () => { if (dismissFailedItem) void dismissFailedItem(item) }, 'danger')
    }
    msgMenuBackdrop.hidden = false
    msgMenu.hidden = false
    positionMsgMenu(bubble)
  }

  const attachLongPress = (item, bubble, role) => {
    let pressTimer = null
    let startX = 0
    let startY = 0
    const cancel = () => {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null }
      if (activeMenuItem !== item) item.classList.remove('pressing')
    }
    bubble.addEventListener('touchstart', event => {
      if (event.touches.length !== 1 || event.target.closest('a, button')) return
      startX = event.touches[0].clientX
      startY = event.touches[0].clientY
      item.classList.add('pressing')
      pressTimer = setTimeout(() => {
        pressTimer = null
        try { navigator.vibrate?.(12) } catch {}
        openMsgMenu(item, bubble, role)
      }, 420)
    }, { passive: true })
    bubble.addEventListener('touchmove', event => {
      if (!pressTimer || !event.touches.length) return
      const dx = Math.abs(event.touches[0].clientX - startX)
      const dy = Math.abs(event.touches[0].clientY - startY)
      if (dx > 10 || dy > 10) cancel()
    }, { passive: true })
    bubble.addEventListener('touchend', cancel, { passive: true })
    bubble.addEventListener('touchcancel', cancel, { passive: true })
    bubble.addEventListener('contextmenu', event => {
      if (event.target.closest('a, button')) return
      event.preventDefault()
      openMsgMenu(item, bubble, role)
    })
  }

  const syncUserFailureUi = (item, status) => {
    if (!item || !item.classList.contains('me')) return
    if (status) item.dataset.status = status
    const failed = item.dataset.status === 'failed'
    const actionable = failed
    item.classList.toggle('is-failed', failed)
    item.classList.toggle('is-failed-actionable', actionable)

    const bubble = item.querySelector('.bubble')
    const meta = item.querySelector('.msg-meta')
    if (meta) {
      const tick = meta.querySelector('.tick-icon')
      const unhandled = meta.querySelector('.msg-unhandled-tag')
      if (failed) {
        if (tick) tick.remove()
        if (!unhandled) {
          const span = document.createElement('span')
          span.className = 'msg-unhandled-tag'
          span.textContent = '未处理'
          meta.append(span)
        }
      } else {
        if (unhandled) unhandled.remove()
        if (!tick) meta.insertAdjacentHTML('beforeend', CHECK_SVG)
        const check = meta.querySelector('.tick-icon')
        const processing = ['queued', 'processing'].includes(item.dataset.status)
        check.classList.toggle('in-progress', processing)
        check.setAttribute('aria-label', processing ? '已接收，处理中' : '已接收')
        check.removeAttribute('aria-hidden')
        check.setAttribute('role', 'img')
      }
    }

    const oldRow = item.querySelector('.msg-me-row')
    const oldDot = item.querySelector('.msg-fail-dot')
    const oldHint = item.querySelector('.msg-fail-hint')

    if (actionable && bubble) {
      let row = oldRow
      if (!row) {
        row = document.createElement('div')
        row.className = 'msg-me-row'
        bubble.parentNode.insertBefore(row, bubble)
        row.append(bubble)
      }
      if (!oldDot) {
        const dot = document.createElement('button')
        dot.type = 'button'
        dot.className = 'msg-fail-dot'
        dot.setAttribute('aria-label', '处理失败，点击重试或删除')
        dot.textContent = '!'
        dot.onclick = e => {
          e.stopPropagation()
          openFailedActionMenu(item, dot)
        }
        row.insertBefore(dot, bubble)
      }
      if (!oldHint) {
        const hint = document.createElement('div')
        hint.className = 'msg-fail-hint'
        hint.textContent = '处理失败 · 点红色按钮重试或删除'
        item.append(hint)
      }
    } else {
      if (oldDot) oldDot.remove()
      if (oldHint) oldHint.remove()
      if (oldRow && bubble) {
        oldRow.parentNode.insertBefore(bubble, oldRow)
        oldRow.remove()
      }
    }
  }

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

  const isAndroidShell = /FamilaAndroid\//.test(navigator.userAgent || '')
  let browserDialogDepth = 0
  let closingFromPopstate = false
  if (!isAndroidShell) {
    window.addEventListener('popstate', () => {
      if (browserDialogDepth <= 0) return
      browserDialogDepth--
      const topDialog = document.querySelector('dialog.photo-lightbox[open]') || document.querySelector('dialog.document-reader[open]')
      if (topDialog) {
        closingFromPopstate = true
        try { topDialog.close() } finally { closingFromPopstate = false }
      }
    })
  }
  const trackDialogHistory = dialog => {
    if (isAndroidShell) return
    browserDialogDepth++
    history.pushState({ familaDialog: browserDialogDepth }, '')
    dialog.addEventListener('close', () => {
      if (!closingFromPopstate && browserDialogDepth > 0) {
        browserDialogDepth--
        history.back()
      }
    }, { once: true })
  }

  async function openDocument(card) {
    const dialog = document.createElement('dialog')
    dialog.className = 'document-reader'
    dialog.setAttribute('aria-label', card.title)
    const toolbar = document.createElement('header')
    const heading = document.createElement('span')
    heading.className = 'document-reader-title'
    heading.textContent = card.title || '文档'
    const actions = document.createElement('div')
    actions.className = 'document-reader-actions'
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'reader-btn'
    close.textContent = '关闭'
    close.onclick = () => dialog.close()
    actions.append(close)
    toolbar.append(heading, actions)
    const article = document.createElement('article')
    article.textContent = '正在打开…'
    dialog.append(toolbar, article)
    document.body.append(dialog)
    const controller = new AbortController()
    dialog.addEventListener('close', () => { controller.abort(); dialog.remove() }, { once: true })
    trackDialogHistory(dialog)
    dialog.showModal()
    try {
      const url = '/api/documents/' + encodeURIComponent(card.id)
      const response = await fetch(url, {signal:controller.signal})
      if (!response.ok) throw Error()
      const doc = await response.json()
      heading.textContent = doc.title || card.title || '文档'
      renderRichText(article, doc.markdown)
      const copy = document.createElement('button')
      copy.type = 'button'
      copy.className = 'reader-btn'
      copy.textContent = '复制全文'
      copy.onclick = () => copyText(doc.markdown, '已复制文档全文')
      const download = document.createElement('a')
      download.className = 'reader-btn primary'
      download.textContent = '下载 .md'
      download.href = url + '?download=1'
      download.download = doc.title + '.md'
      actions.prepend(copy, download)
    } catch { article.textContent = '文档暂时无法打开，请稍后重试。' }
  }

  const buildFamilaActions = (item, created, meta) => {
    const bar = document.createElement('div')
    bar.className = 'msg-actions'
    for (const card of meta?.documents || []) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'document-card'
      for (const [tag, value] of [['strong',card.title],['span',card.summary],['small','Markdown · '+card.charCount+' 字']]) {
        const line = document.createElement(tag)
        line.textContent = value
        button.append(line)
      }
      button.onclick = () => openDocument(card)
      bar.append(button)
    }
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
    if (isOwner && meta && meta.failover) {
      const tag = document.createElement('button')
      tag.type = 'button'
      tag.className = 'msg-failover-tag'
      tag.textContent = '已切换线路'
      tag.onclick = e => {
        e.stopPropagation()
        const from = meta.fromModel ? `主通道 ${meta.fromModel} 异常，` : ''
        const to = meta.model ? `已自动切至 ${meta.model}` : '已自动切换备用通道'
        const reason = meta.reason ? `（${meta.reason}）` : ''
        showToast(from + to + reason)
      }
      bar.append(tag)
    }
    return bar
  }

  const attachUserCopyHandler = (item, bubble) => {
    attachLongPress(item, bubble, 'me')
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
      const key = role + '/' + item.dataset.id
      seen.add(key)
      itemsByKey.set(key, item)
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
      if(item.dataset.meta)renderSticker(item,JSON.parse(item.dataset.meta).sticker)
      if(item.dataset.attachments) renderPictures(item,JSON.parse(item.dataset.attachments))
      if (role === 'famila') {
        const oldMeta = item.querySelector('.msg-meta')
        if (oldMeta) oldMeta.remove()
        let parsedMeta = null
        if (item.dataset.meta) {
          try { parsedMeta = JSON.parse(item.dataset.meta) } catch {}
        }
        if (bubble) attachLongPress(item, bubble, 'famila')
        item.append(buildFamilaActions(item, created, parsedMeta))
      } else if (bubble) {
        attachUserCopyHandler(item, bubble)
      }
    }
    for (const item of list.querySelectorAll('li.msg.me')) syncUserFailureUi(item)
  }

  const append = (role, id, content, created = Date.now(), forceScroll = false, extra = {}) => {
    const key = role + '/' + id
    if (seen.has(key)) {
      if (role === 'me' && extra.status) {
        syncUserFailureUi(itemsByKey.get(key), extra.status)
      }
      return false
    }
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
    if (extra.status) node.dataset.status = extra.status
    itemsByKey.set(key, node)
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
      syncUserFailureUi(node, extra.status)
    } else {
      attachLongPress(node, bubble, 'famila')
      node.append(bubble, buildFamilaActions(node, created, extra.meta))
    }

    if(extra.meta?.sticker)renderSticker(node,extra.meta.sticker)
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
      if (input.disabled) return
      if (input.value.trim()) {
        showToast('已保留草稿，清空后可使用快捷开场')
        input.focus()
        return
      }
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

  const picked = []
  const syncSendButton = () => {
    input.required = picked.length === 0
    button.classList.toggle('empty', !input.value.trim() && !picked.length)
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
      for (const m of data.messages || []) {
        append(m.role === 'user' ? 'me' : 'famila', String(m.id), m.content, Number(m.created) || 0, false, { status: m.status, meta: m.meta })
        if(m.meta?.sticker)renderSticker(itemsByKey.get((m.role==='user'?'me':'famila')+'/'+m.id),m.meta.sticker)
        if(m.attachments) renderPictures(itemsByKey.get('me/'+m.id),m.attachments)
      }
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
      append('famila', String(bubble.cursor), bubble.content, Number(bubble.created) || Date.now(), false, { meta: bubble.meta })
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
      ? `进行中的任务 · ${active.length}`
      : '后台任务'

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
        title.textContent = cleanTaskTitle(task.instruction, task.id)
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
        const tm = document.createElement('span')
        tm.textContent = task.updatedAt ? formatClock(task.updatedAt) : ''
        meta.append(tm)
        if (task.status === 'waiting_confirmation') {
          const reply = document.createElement('button')
          reply.type = 'button'
          reply.className = 'task-reply'
          reply.textContent = '去回复 ↗'
          reply.onclick = () => {
            if (input.disabled) return
            if (quotedText) return showToast('请先完成当前引用，或取消引用后再回复任务')
            toggleTaskDrawer()
            setQuote('任务：' + title.textContent.slice(0, 54) + (sum ? ' · ' + sum : ''))
            showToast('已引用任务，输入你的选择后发送')
          }
          meta.append(reply)
        }
        if (['completed', 'failed', 'cancelled'].includes(task.status)) {
          const reBtn = document.createElement('button')
          reBtn.type = 'button'
          reBtn.className = 'mini-link-btn'
          reBtn.textContent = '让 Famila 读取汇报'
          reBtn.onclick = async e => {
            e.stopPropagation()
            reBtn.disabled = true
            reBtn.textContent = '已触发…'
            try {
              const r = await post('/api/tasks/' + encodeURIComponent(task.id) + '/reannounce', {})
              if (r.ok) {
                reBtn.textContent = '已交给 Famila'
                showToast('已重新交给 Famila 读取汇报')
                fastPollUntil = Date.now() + 25000
                pollActivity()
              } else {
                reBtn.textContent = '触发失败'
              }
            } catch { reBtn.textContent = '触发失败' }
          }
          meta.append(reBtn)
        }
        li.append(meta)
        ul.append(li)
      }
      taskDrawerBody.append(ul)
    }

    if (!active.length) {
      const p = document.createElement('p')
      p.className = 'task-drawer-empty'
      p.textContent = '目前没有进行中的任务。'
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
            subtitle = activeTasks.some(t => t.status === 'waiting_confirmation')
              ? '等你回复' : (activeTasks.length ? '正在处理任务' : '在线')
            if (isOwner && rt?.onBackup) {
              subtitle = '已切换线路，可以继续聊'
              stateKind = 'degraded'
            }
          }
          if (activeTasks.length && stateKind === 'online') stateKind = 'busy'
          if (ownerAlert && ownerAlertText) {
            const alertMsg = isOwner && data.incidents?.alertActive ? data.incidents.alertMessage : ''
            if (alertMsg && alertMsg !== dismissedAlertMessage) {
              ownerAlertText.textContent = '服务有异常，部分回复可能延迟'
              ownerAlert.hidden = false
            } else {
              ownerAlert.hidden = true
            }
          }
        }
        if (presenceDot) presenceDot.className = 'presence-dot ' + stateKind
        if (activityEl) {
          activityEl.textContent = subtitle
          activityEl.className = 'activity ' + (stateKind === 'online' ? '' : stateKind)
        }
        if (processingNow) {
          wasProcessing = true
          setThinking(true, '法弥拉' + (stageLabel || '正在思考…'))
        } else {
          if (wasProcessing || awaitingReply) {
            wasProcessing = false
            // Refresh snapshot immediately when processing settles so failed user bubbles surface promptly.
            void syncMissed()
          }
          if (!awaitingReply) {
            setThinking(false)
          } else if (Date.now() > fastPollUntil) {
            awaitingReply = false
            setThinking(false)
          }
        }
        if (taskPill && taskPillText) {
          if (!data.agentOnline) {
            taskPill.className = 'task-pill offline'
            taskPillText.textContent = '离线'
          } else if (activeTasks.length) {
            const waiting = activeTasks.filter(t => t.status === 'waiting_confirmation').length
            taskPill.className = 'task-pill ' + (waiting ? 'warn' : 'busy')
            taskPillText.textContent = waiting ? `待回复 ${waiting}` : `进行中 ${activeTasks.length}`
          } else {
            taskPill.className = 'task-pill idle'
            taskPillText.textContent = '任务'
          }
        }
        renderTaskDrawer(data.agentOnline, data.tasks)
      }
    } catch {}
    finally {
      activityTimer = setTimeout(pollActivity, busy ? 1800 : 6000)
    }
  }
  if (location.hash === '#tasks') {
    history.replaceState(null, '', location.pathname + location.search)
    toggleTaskDrawer(true)
  } else pollActivity()

  const draft = pendingMessageStore(list.dataset.userId)
  let pending = draft.read()
  if (pending && seen.has('me/' + pending.id)) { pending = null; draft.clear() }
  if (pending) {
    const attachments = pending.attachments || []
    const generated = '[发来 ' + attachments.length + ' 张图片]'
    input.value = attachments.length && pending.text === generated ? '' : pending.text
    for (const attachment of attachments) {
      addPhoto({ url: '/api/media/' + encodeURIComponent(attachment.mediaId), attachment, restoring: true })
    }
    autoResize()
  }

  const removeUserItem = item => {
    if (!item) return
    const id = item.dataset.id
    if (id) itemsByKey.delete('me/' + id)
    item.remove()
  }

  const sendPayload = async (payload, failedSourceItem = null) => {
    const response = await post('/say', payload)
    if (response.status === 401) return location.reload()
    if (response.status === 429) {
      let msg = '今日测试额度已满，明天再来吧'
      try { const j = await response.json(); if (j?.error) msg = j.error } catch {}
      showToast(msg)
      statusText(msg)
      return false
    }
    if (!response.ok) throw Error()
    if (failedSourceItem) removeUserItem(failedSourceItem)
    append('me', payload.id, payload.text, Date.now(), true, { status: 'queued' })
    if(payload.stickerId)renderSticker(itemsByKey.get('me/'+payload.id),{id:payload.stickerId})
    renderPictures(itemsByKey.get('me/' + payload.id), payload.attachments)
    statusText('')
    awaitingReply = true
    wasProcessing = true
    setThinking(true, '法弥拉正在思考…')
    fastPollUntil = Date.now() + 25000
    pollActivity()
    return true
  }

  resendText = async (rawText, sourceItem) => {
    const clean = String(rawText || '').trim()
    if (!clean || button.disabled || !isActionableFailed(sourceItem)) return
    button.disabled = input.disabled = true
    try {
      const retryOf = sourceItem?.dataset?.id
      const attachments=[]
      for(const a of JSON.parse(sourceItem.dataset.attachments || '[]')){
        const image=await fetch('/api/media/'+encodeURIComponent(a.mediaId))
        if(!image.ok){showToast('原图已过期，无法重新发送');return}
        const restored=await fetch('/api/media/upload',{method:'POST',headers:{'content-type':'application/octet-stream'},body:await image.blob()})
        if(!restored.ok) throw Error('图片上传失败')
        attachments.push(await restored.json())
      }
      const ok = await sendPayload({id:crypto.randomUUID(),text:clean,...(sourceItem.dataset.stickerId?{stickerId:sourceItem.dataset.stickerId}:{}),...(attachments.length?{attachments}:{}),...(retryOf?{retryOf}:{})},sourceItem)
      if (ok) showToast('已重新发送')
    } catch {
      showToast('重试发送失败，请稍后再试')
    } finally {
      button.disabled = false
      input.disabled = false
    }
  }

  dismissFailedItem = async sourceItem => {
    const id = sourceItem?.dataset?.id
    if (!id || button.disabled || !isActionableFailed(sourceItem)) return
    button.disabled = true
    try {
      const r = await post('/api/messages/' + encodeURIComponent(id) + '/dismiss', {})
      if (r.status === 401) return location.reload()
      if (!r.ok) throw Error()
      removeUserItem(sourceItem)
      showToast('已删除失败消息')
    } catch {
      showToast('删除失败，请稍后再试')
    } finally {
      button.disabled = false
    }
  }

  const picker = byId('image-picker')
  byId('pick-image').onclick=()=>{
    if(button.disabled) return
    closeQuickMenu()
    picker.click()
  }
  async function compressPhoto(file) {
    if (!window.createImageBitmap || file.type==='image/gif') return file
    let bitmap
    try {
      bitmap=await createImageBitmap(file)
      const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height))
      const canvas=document.createElement('canvas')
      canvas.width=Math.max(1,Math.round(bitmap.width*scale))
      canvas.height=Math.max(1,Math.round(bitmap.height*scale))
      canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height)
      const compressed=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',0.9))
      return compressed && compressed.size<file.size ? compressed : file
    } catch { return file } finally { bitmap?.close() }
  }
  picker.onchange=async()=>{
    for(const file of picker.files){
      if(!['image/jpeg','image/png','image/webp','image/gif'].includes(file.type)){showToast('请选择 JPEG、PNG、WebP 或 GIF');continue}
      if(picked.length>=Number(picker.dataset.limit) || file.size>Number(picker.dataset.bytes)){showToast('已超过图片数量或大小限制');break}
      if (!button.disabled) addPhoto({ file, url: URL.createObjectURL(file) })
    }
    syncSendButton()
    picker.value = ''
  }

  function addPhoto(p) {
    picked.push(p)
    const tile = document.createElement('div')
    tile.className = 'picked-photo'
    const preview = document.createElement('button')
    preview.type = 'button'
    preview.setAttribute('aria-label', '预览图片')
    const image = new Image()
    image.alt = '待发送图片'
    if (p.restoring) {
      preview.disabled = true
      image.onload = () => { p.restoring = false; preview.disabled = false }
      image.onerror = () => {
        preview.textContent = '预览失败，请移除后重选'
        preview.setAttribute('aria-label', preview.textContent)
      }
    }
    image.src = p.url + (p.restoring ? '?thumb=1' : '')
    preview.append(image)
    preview.onclick = () => openPhoto(p.url)
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'remove-photo'
    remove.setAttribute('aria-label', '移除图片')
    remove.textContent = '×'
    remove.onclick = () => {
      if (button.disabled) return
      picked.splice(picked.indexOf(p), 1)
      if (pending) {
        pending = null
        draft.clear()
        if (picked.length && picked.every(photo => photo.attachment)) {
          pending = buildPayload()
          draft.write(pending)
        }
      }
      if (p.file) URL.revokeObjectURL(p.url)
      tile.remove()
      syncSendButton()
    }
    tile.append(preview, remove)
    byId('image-tray').append(tile)
  }
  function openPhoto(url) {
    const dialog = document.createElement('dialog')
    dialog.className = 'photo-lightbox'
    const full = new Image()
    full.alt = '图片预览'
    full.src = url
    dialog.append(full)
    document.body.append(dialog)
    dialog.onclick = () => dialog.close()
    dialog.addEventListener('close', () => dialog.remove(), { once: true })
    trackDialogHistory(dialog)
    dialog.showModal()
  }

  window.__familaHandleBack = () => {
    const photoDialog = document.querySelector('dialog.photo-lightbox[open]')
    if (photoDialog) { photoDialog.close(); return true }
    const docDialog = document.querySelector('dialog.document-reader[open]')
    if (docDialog) { docDialog.close(); return true }
    if (selectModal && !selectModal.hidden) { closeSelectModal(); return true }
    if (msgMenu && !msgMenu.hidden) { closeMsgMenu(); return true }
    const stickerDrawer = byId('sticker-drawer')
    if (stickerDrawer && !stickerDrawer.hidden) {
      stickerDrawer.hidden = true
      byId('sticker-open')?.setAttribute('aria-expanded', 'false')
      return true
    }
    if (quickMenu && !quickMenu.hidden) { closeQuickMenu(); return true }
    if (taskDrawer && !taskDrawer.hidden) {
      taskDrawer.hidden = true
      taskPill?.setAttribute('aria-expanded', 'false')
      return true
    }
    return false
  }
  function renderSticker(item, sticker) {
    if(!isOwner || !item || !sticker || item.dataset.stickerId===sticker.id)return
    const owner=item.classList.contains('me')
    if(!(owner?/^ostk_[a-f0-9]{32}$/:/^mstk_[a-f0-9]{32}$/).test(sticker.id))return
    const url='/api/stickers/'+(owner?'owner':'mind')+'/'+sticker.id
    item.dataset.stickerId=sticker.id
    const img=new Image()
    img.alt='表情包'; img.className='chat-sticker'; img.src=url
    const caption=item.querySelector('.msg-text')
    if(caption && ['[表情包]','[发来一张表情包]'].includes(caption.textContent.trim())){caption.hidden=true;item.classList.add('sticker-only')}
    const button=document.createElement('button')
    button.type='button';button.className='sticker-preview';button.append(img);button.onclick=()=>openPhoto(url)
    img.onerror=()=>{button.textContent='表情包已删除';button.disabled=true}
    item.querySelector('.bubble')?.append(button)
  }

  if(isOwner && byId('sticker-open')){
    const drawer=byId('sticker-drawer'), toggle=byId('sticker-open'), file=byId('sticker-file')
    let managing=false
    const load=async()=>{
      const response=await fetch('/api/stickers/owner')
      if(!response.ok)throw Error('表情包加载失败')
      const {items,limit}=await response.json()
      byId('sticker-count').textContent='我的表情包 ('+items.length+' / '+limit+')'
      byId('sticker-upload').disabled=items.length>=limit
      byId('sticker-upload').title=items.length>=limit?'已满，请先删除旧图':'上传表情包'
      const grid=byId('sticker-grid');grid.replaceChildren()
      for(const item of items){
        const tile=document.createElement('div'),send=document.createElement('button'),img=new Image()
        const url='/api/stickers/owner/'+item.id
        img.src=url+'?thumb=1';img.alt='个人表情包'
        send.append(img);send.disabled=managing
        send.onclick=async()=>{
          send.disabled=true
          try{if(await sendPayload({id:crypto.randomUUID(),text:'[表情包]',stickerId:item.id})){drawer.hidden=true;toggle.setAttribute('aria-expanded','false')}}
          catch{showToast('发送失败，请重试')}finally{send.disabled=managing}
        }
        tile.append(send)
        if(managing){
          const remove=document.createElement('button');remove.className='sticker-remove';remove.textContent='×';remove.setAttribute('aria-label','删除这张表情包')
          remove.onclick=async()=>{try{if(!(await fetch(url,{method:'DELETE'})).ok)throw Error();await load()}catch{showToast('删除失败')}}
          tile.append(remove)
        }
        grid.append(tile)
      }
    }
    toggle.onclick=()=>{drawer.hidden=!drawer.hidden;toggle.setAttribute('aria-expanded',String(!drawer.hidden));if(!drawer.hidden)load().catch(()=>showToast('表情包加载失败'))}
    byId('sticker-manage').onclick=e=>{managing=!managing;e.currentTarget.textContent=managing?'完成':'管理';load().catch(()=>showToast('加载失败'))}
    byId('sticker-upload').onclick=()=>file.click()
    file.onchange=async()=>{const picked=file.files[0];if(!picked)return
      try{const r=await fetch('/api/stickers/owner',{method:'POST',headers:{'content-type':'application/octet-stream'},body:picked});if(!r.ok)throw Error((await r.json()).message||'上传失败');await load()}catch(e){showToast(e.message)}finally{file.value=''}
    }
  }

  function renderPictures(item,attachments){
    if(!item || !attachments?.length)return
    const signature=JSON.stringify(attachments.map(a=>[a.mediaId,a.status || 'active']))
    if(item.dataset.pictures===signature)return
    const caption = item.querySelector('.msg-text')
    if (caption && caption.textContent.trim() === '[发来 '+attachments.length+' 张图片]') caption.hidden = true
    item.dataset.pictures=signature
    item.dataset.attachments=JSON.stringify(attachments)
    item.querySelector('.chat-pictures')?.remove()
    const grid=document.createElement('div');grid.className='chat-pictures'
    for(const a of attachments){
      const url='/api/media/'+encodeURIComponent(a.mediaId)
      if (a.status === 'expired') {
        const card = document.createElement('span')
        card.className = 'photo-placeholder'
        card.textContent = '图片已过期'
        grid.append(card)
        continue
      }
      const image = new Image()
      image.alt = '聊天图片'
      image.onerror = () => {
        const retry = document.createElement('button')
        retry.type = 'button'
        retry.className = 'photo-placeholder'
        retry.textContent = '图片加载失败，点击重试'
        retry.onclick = () => { retry.replaceWith(image); image.src = url+'?thumb=1' }
        image.replaceWith(retry)
      }
      image.src = url+'?thumb=1'
      image.onclick = () => openPhoto(url)
      grid.append(image)
    }
    item.querySelector('.bubble')?.append(grid)
  }
  function buildPayload() {
    const raw = input.value.trim()
    const text = !raw ? '[发来 ' + picked.length + ' 张图片]' : quotedText ? `「${quotedText}」\n${raw}` : raw
    const attachments = picked.map(p => p.attachment)
    const same = pending?.text === text && (pending.attachments?.length || 0) === picked.length &&
      attachments.every((a, i) => a.mediaId === pending.attachments[i].mediaId)
    return { id: same ? pending.id : crypto.randomUUID(), text, ...(attachments.length ? { attachments } : {}) }
  }
  byId('compose').onsubmit = async event => {
    event.preventDefault()
    if ((!input.value.trim() && !picked.length) || button.disabled) return
    if (picked.some(p => p.restoring)) {
      showToast('请等待图片恢复，或移除无法预览的图片')
      return
    }
    button.disabled = input.disabled = true
    try {
      if (picked.length) statusText('正在上传图片…')
      for(const p of picked){
        if(p.attachment) continue
        const r=await fetch('/api/media/upload',{method:'POST',headers:{'content-type':'application/octet-stream'},body:await compressPhoto(p.file)})
        if(!r.ok) throw Error('图片上传失败')
        p.attachment=await r.json()
      }
      pending = buildPayload()
      draft.write(pending)
      const ok = await sendPayload(pending)
      if (!ok) return
      for (const p of picked) if (p.file) URL.revokeObjectURL(p.url)
      picked.length=0;byId('image-tray').replaceChildren();input.required=true
      void syncMissed()
      draft.clear()
      clearQuote()
      pending = null
      input.value = ''
      autoResize()
    } catch {
      statusText('未发出')
      showToast('发送失败，请检查网络后重新发送')
    }
    finally { button.disabled = input.disabled = false }
  }
}
