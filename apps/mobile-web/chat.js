const byId = id => document.getElementById(id)
const statusText = text => { const el = byId('status'); if (el) el.textContent = text }
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? '{}' : JSON.stringify(body) })

const CHECK_SVG = '<svg class="tick-icon" viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M2.2 8.7 5.3 11.8 11.4 4.8M7.5 11.8 13.8 4.8"/></svg>'
const COPY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
const COPIED_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>'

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
// Suppress native Android WebView text selection & system context menu on touch devices,
// while keeping natural mouse text selection on desktop browsers and Famila Desktop.
const isDesktopShell = typeof window !== 'undefined' && Boolean(window.__TAURI__?.core?.invoke)
if (isDesktopShell) {
  window.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey) return
    const key = String(event.key || '').toLowerCase()
    const isReload = ((event.metaKey || event.ctrlKey) && key === 'r') || key === 'f5'
    if (!isReload) return
    event.preventDefault()
    window.__TAURI__.core.invoke('reload_window', { hard: Boolean(event.shiftKey) }).catch(() => {
      window.location.reload()
    })
  }, true)
}
const isFinePointer = typeof window !== 'undefined' && Boolean(window.matchMedia && window.matchMedia('(pointer: fine)').matches)
const allowNativeSelection = isDesktopShell || (isFinePointer && !/FamilaAndroid\//.test(navigator.userAgent || ''))
const isSelectableTarget = target => Boolean(target && target.closest && target.closest('input, textarea, .selectable-text'))
document.addEventListener('contextmenu', event => {
  if (!allowNativeSelection && !isSelectableTarget(event.target)) event.preventDefault()
})
document.addEventListener('selectstart', event => {
  if (!allowNativeSelection && !isSelectableTarget(event.target)) event.preventDefault()
})

function formatClock(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))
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

function cleanTaskTitle(instruction, fallbackId) {
  const raw = String(instruction || fallbackId || '')
    .replace(/\s*【管家交付约定】[\s\S]*$/u, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!raw) return String(fallbackId || '后台任务')
  return raw.length > 46 ? raw.slice(0, 46) + '…' : raw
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
let dialogToastTimer = null
function showToast(message, durationMs = 1800) {
  const openDialog = document.querySelector('dialog.photo-lightbox[open], dialog.document-reader[open]')
  if (openDialog) {
    let tip = openDialog.querySelector('.dialog-toast')
    if (!tip) {
      tip = document.createElement('div')
      tip.className = 'dialog-toast'
      tip.setAttribute('role', 'status')
      openDialog.append(tip)
    }
    tip.textContent = message
    tip.hidden = false
    if (dialogToastTimer) clearTimeout(dialogToastTimer)
    dialogToastTimer = setTimeout(() => { if (tip.isConnected) tip.hidden = true }, durationMs)
    return
  }
  const el = byId('toast')
  if (!el) return
  el.textContent = message
  el.hidden = false
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el.hidden = true }, durationMs)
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
    if (response.ok) {
      try { localStorage.setItem('famila-session-change',String(Date.now())) } catch {}
      return location.reload()
    }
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

const isAndroidShell = typeof navigator !== 'undefined' && /FamilaAndroid\//.test(navigator.userAgent || '')
let browserDialogDepth = 0
let closingFromPopstate = false
if (typeof window !== 'undefined' && !isAndroidShell) {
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

async function openDocument(card, headers = {}) {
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
    const response = await fetch(url, {headers, signal:controller.signal})
    if (!response.ok) throw Error('HTTP ' + response.status)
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

if (byId('compose')) (() => {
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

  const appendToList = (el) => {
    if (thinkingBar && thinkingBar.parentNode === list) list.insertBefore(el, thinkingBar)
    else list.append(el)
  }

  const setThinking = (visible, text) => {
    if (!thinkingBar) return
    const wasHidden = thinkingBar.hidden
    const shouldStick = visible && nearBottom()
    if (visible && thinkingBar.parentNode === list) list.append(thinkingBar)
    thinkingBar.hidden = !visible
    if (visible && thinkingText && text) thinkingText.textContent = text
    if (shouldStick && (wasHidden || visible)) scrollToBottom(false)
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
    else appendToList(divider)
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
      if(item.dataset.meta){
        const parsed = JSON.parse(item.dataset.meta)
        renderSticker(item,parsed.sticker)
        renderGeneratedImages(item,parsed.images)
      }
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
    if(extra.meta?.images)renderGeneratedImages(node,extra.meta.images)
    appendToList(node)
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
  const attachedFiles = []
  let desktopBridge = null
  const syncSendButton = () => {
    const hasAttachment = picked.length > 0 || attachedFiles.length > 0
    input.required = !hasAttachment
    button.classList.toggle('empty', !input.value.trim() && !hasAttachment)
  }
  const autoResize = () => {
    input.style.height = '36px'
    input.style.height = Math.max(36, Math.min(input.scrollHeight, 140)) + 'px'
    syncSendButton()
  }
  let composing = false
  let compositionEndedAt = 0
  input.addEventListener('compositionstart', () => { composing = true })
  input.addEventListener('compositionend', () => {
    composing = false
    compositionEndedAt = Date.now()
  })
  input.addEventListener('input', autoResize)
  input.addEventListener('keydown', event => {
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches
    const inIme = event.isComposing || composing || event.keyCode === 229 || (Date.now() - compositionEndedAt < 100)
    if (!coarse && event.key === 'Enter' && !event.shiftKey && !inIme) {
      event.preventDefault()
      const form = byId('compose')
      if (typeof form.requestSubmit === 'function') form.requestSubmit()
      else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    }
  })
  syncSendButton()

  // Quick '+' menu
  let closeStickerDrawer = () => {}
  let reloadOwnerStickers = () => {}
  const closeQuickMenu = () => {
    if (!quickMenu || !quickBtn) return
    quickMenu.hidden = true
    quickBtn.setAttribute('aria-expanded', 'false')
  }
  if (quickBtn && quickMenu) {
    quickBtn.onclick = e => {
      e.stopPropagation()
      closeStickerDrawer()
      const nextHidden = !quickMenu.hidden
      quickMenu.hidden = nextHidden
      quickBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true')
    }
    document.addEventListener('click', e => {
      if (!quickMenu.hidden && !quickMenu.contains(e.target) && e.target !== quickBtn) closeQuickMenu()
    })
  }

  const DEFAULT_AVATAR_SVG = '<svg class="famila-mark" viewBox="0 0 64 64" aria-hidden="true"><path fill="#fff" d="M10 33 12 14q1-3 4-1l11 7q6-1 11 0l10-7q3-2 4 1l2 19C59 59 5 59 10 33Z"/><path fill="#cecaff" d="m16 19 7 4-8 5zm32 0-7 4 8 5z"/><g fill="#303568"><ellipse cx="23" cy="34" rx="2.3" ry="3.5"/><ellipse cx="41" cy="34" rx="2.3" ry="3.5"/></g><path d="M28 39q4 5 8 0" stroke="#303568" fill="none" stroke-width="2" stroke-linecap="round"/><path d="m33 6 2 6 5 2-5 2-2 6-2-6-5-2 5-2Z" fill="#ffe295"/></svg>'
  let currentAvatarVersion = Number(list.dataset.avatarV) || 0
  const applyAvatarToSlot = (slot, version) => {
    if (!slot) return
    const dot = slot.querySelector('.presence-dot')
    slot.querySelector('.famila-mark')?.remove()
    slot.querySelector('.famila-avatar-img')?.remove()
    if (version > 0) {
      slot.classList.add('has-custom-avatar')
      const img = new Image()
      img.className = 'famila-avatar-img'
      img.alt = 'Famila'
      img.src = '/api/avatar?v=' + version
      img.onerror = () => applyAvatarToSlot(slot, 0)
      if (dot) slot.insertBefore(img, dot)
      else slot.prepend(img)
    } else {
      slot.classList.remove('has-custom-avatar')
      const holder = document.createElement('span')
      holder.innerHTML = DEFAULT_AVATAR_SVG
      const svg = holder.firstElementChild
      if (svg) {
        if (dot) slot.insertBefore(svg, dot)
        else slot.prepend(svg)
      }
    }
  }
  const syncFamilaAvatar = nextVersion => {
    const v = Number(nextVersion)
    if (!Number.isFinite(v) || v < 0 || v === currentAvatarVersion) return
    currentAvatarVersion = v
    list.dataset.avatarV = String(v)
    for (const slot of document.querySelectorAll('.sidebar-brand .avatar, .chat-header .avatar, .empty-orb')) {
      applyAvatarToSlot(slot, v)
    }
  }
  // Attach graceful fallback on initial server-rendered avatar images
  for (const img of document.querySelectorAll('.famila-avatar-img')) {
    img.addEventListener('error', () => applyAvatarToSlot(img.parentElement, 0), { once: true })
  }

  const syncMissed = async () => {
    try {
      const response = await fetch(list.dataset.legacy === 'true' ? '/recent' : '/chat/sync')
      if (response.status === 401) return location.reload()
      if (!response.ok) return
      const notice = byId('offline-notice')
      if (notice) notice.remove()
      const data = await response.json()
      if (typeof data.avatarUpdatedAt === 'number') syncFamilaAvatar(data.avatarUpdatedAt)
      if (Number.isSafeInteger(data.cursor) && data.cursor > latestCursor) {
        latestCursor = data.cursor
        list.dataset.cursor = String(latestCursor)
      }
      for (const m of data.messages || []) {
        append(m.role === 'user' ? 'me' : 'famila', String(m.id), m.content, Number(m.created) || 0, false, { status: m.status, meta: m.meta })
        if(m.meta?.sticker)renderSticker(itemsByKey.get((m.role==='user'?'me':'famila')+'/'+m.id),m.meta.sticker)
        if(m.meta?.images)renderGeneratedImages(itemsByKey.get((m.role==='user'?'me':'famila')+'/'+m.id),m.meta.images)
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
      if (typeof bubble.avatarUpdatedAt === 'number') syncFamilaAvatar(bubble.avatarUpdatedAt)
      const cursor = Number(bubble.cursor)
      if (Number.isSafeInteger(cursor) && cursor > latestCursor) {
        latestCursor = cursor
        list.dataset.cursor = String(latestCursor)
      }
      append('famila', String(bubble.cursor), bubble.content, Number(bubble.created) || Date.now(), false, { meta: bubble.meta })
      if (desktopBridge && (!document.hasFocus() || document.hidden)) {
        desktopBridge.notifyReply(bubble)
      }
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
  const sidebarToggle = byId('sidebar-toggle')
  const sidebarPresenceDot = byId('sidebar-presence-dot')
  const sidebarActivityEl = byId('sidebar-activity')
  const sidebarTaskBody = byId('sidebar-task-body')
  const sidebarFoot = byId('sidebar-foot')
  if (sidebarToggle) {
    const sbKey = 'famila-sidebar-collapsed'
    const applySidebar = collapsed => {
      document.body.classList.toggle('sidebar-collapsed', collapsed)
      sidebarToggle.setAttribute('aria-expanded', String(!collapsed))
    }
    try { applySidebar(localStorage.getItem(sbKey) === '1') } catch {}
    sidebarToggle.onclick = () => {
      const next = !document.body.classList.contains('sidebar-collapsed')
      applySidebar(next)
      try { localStorage.setItem(sbKey, next ? '1' : '0') } catch {}
    }
  }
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

  for (const link of document.querySelectorAll('.sidebar-link')) {
    link.addEventListener('click', () => {
      for (const other of document.querySelectorAll('.sidebar-link')) other.classList.remove('is-active')
      link.classList.add('is-active')
      if (link.getAttribute('href') !== '/') statusText('正在切换…')
    })
  }
  let lastTasksSignature = ''
  function renderTaskDrawer(agentOnline, allTasks) {
    if (!taskDrawerTitle || !taskDrawerBody) return
    const sig = JSON.stringify([Boolean(agentOnline), Array.isArray(allTasks) ? allTasks.slice(0, 12).map(t => [t.id, t.status, t.updatedAt, t.summary]) : null])
    if (sig === lastTasksSignature) return
    lastTasksSignature = sig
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

    if (sidebarTaskBody) {
      sidebarTaskBody.replaceChildren()
      const preview = active.length ? active.slice(0, 3) : recent.slice(0, 2)
      if (!agentOnline) {
        const p = document.createElement('p')
        p.className = 'sidebar-task-empty'
        p.textContent = '服务暂不可用'
        sidebarTaskBody.append(p)
      } else if (!preview.length) {
        const p = document.createElement('p')
        p.className = 'sidebar-task-empty'
        p.textContent = '当前没有进行中的任务'
        sidebarTaskBody.append(p)
      } else {
        for (const task of preview) {
          const item = document.createElement('a')
          item.className = 'sidebar-task-card task-' + task.status
          item.href = '/dashboard#tasks'
          const title = document.createElement('span')
          title.className = 'sidebar-task-title'
          title.textContent = cleanTaskTitle(task.instruction, task.id)
          const meta = document.createElement('span')
          meta.className = 'sidebar-task-meta'
          const label = TASK_STATUS_LABELS[task.status] || task.status
          const clock = task.updatedAt ? ' · ' + formatClock(task.updatedAt) : ''
          meta.textContent = label + clock
          item.append(title, meta)
          sidebarTaskBody.append(item)
        }
      }
    }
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
        if (sidebarPresenceDot) sidebarPresenceDot.className = 'presence-dot ' + stateKind
        if (activityEl) {
          activityEl.textContent = subtitle
          activityEl.className = 'activity ' + (stateKind === 'online' ? '' : stateKind)
        }
        if (sidebarActivityEl) {
          sidebarActivityEl.textContent = subtitle
          sidebarActivityEl.className = 'activity ' + (stateKind === 'online' ? '' : stateKind)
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
  if (location.hash === '#retry') {
    history.replaceState(null, '', location.pathname + location.search)
    requestAnimationFrame(() => {
      const last = Array.from(list.querySelectorAll('.me')).at(-1)
      if (isActionableFailed(last)) {
        last.scrollIntoView({ block: 'center' })
        openFailedActionMenu(last, last)
      }
    })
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
    if (!response.ok) throw Error('HTTP ' + response.status)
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
      let compressed=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',0.88))
      // Safari / macOS WKWebView ignores image/webp encoding and falls back to huge PNG; use JPEG instead.
      if (!compressed || compressed.type === 'image/png') {
        compressed = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
      }
      return compressed && (compressed.size < file.size || scale < 1) ? compressed : file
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
    const previewOpts = { canSaveSticker: false, downloadName: 'famila-preview.png' }
    preview.onclick = () => openPhoto(p.url, previewOpts)
    preview.oncontextmenu = e => openImageContextMenu(e, p.url, previewOpts)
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
  const IMG_MENU_ICONS = {
    view: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/><path d="M11 8v6M8 11h6"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>',
    sticker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1 1.4 2.2 2 3.5 2s2.5-.6 3.5-2"/><circle cx="9.2" cy="10" r=".9" fill="currentColor" stroke="none"/><circle cx="14.8" cy="10" r=".9" fill="currentColor" stroke="none"/></svg>',
  }

  async function fetchImageAsPngBlob(url) {
    const response = await fetch(url, { credentials: 'same-origin' })
    if (!response.ok) throw Error('图片读取失败')
    const blob = await response.blob()
    if (blob.type === 'image/png') return blob
    const objectUrl = URL.createObjectURL(blob)
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = () => reject(Error('图片解码失败'))
        el.src = objectUrl
      })
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth || img.width || 1
      canvas.height = img.naturalHeight || img.height || 1
      const ctx = canvas.getContext('2d')
      if (!ctx) throw Error('无法创建画布')
      ctx.drawImage(img, 0, 0)
      const pngBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!pngBlob) throw Error('PNG 转换失败')
      return pngBlob
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }

  async function copyImageToClipboard(url) {
    if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem !== 'function') {
      showToast('当前环境暂不支持直接复制图片，请改用下载')
      return false
    }
    const pngPromise = fetchImageAsPngBlob(url)
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngPromise })])
      showToast('已复制图片')
      return true
    } catch {
      try {
        const pngBlob = await pngPromise
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
        showToast('已复制图片')
        return true
      } catch {
        showToast('复制图片失败，可改用下载 PNG')
        return false
      }
    }
  }

  async function downloadImageAsPng(url, opts = {}) {
    const filename = opts.downloadName || 'famila-image.png'
    try {
      if (opts.downloadUrl) {
        const a = document.createElement('a')
        a.href = opts.downloadUrl
        a.download = filename
        a.rel = 'noopener'
        document.body.append(a)
        a.click()
        a.remove()
        showToast('已开始下载 PNG')
        return
      }
      const pngBlob = await fetchImageAsPngBlob(url)
      const objUrl = URL.createObjectURL(pngBlob)
      const a = document.createElement('a')
      a.href = objUrl
      a.download = filename
      document.body.append(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(objUrl), 4000)
      showToast('已开始下载 PNG')
    } catch {
      showToast('下载图片失败，请重试')
    }
  }

  async function saveImageAsOwnerSticker(url) {
    if (!isOwner) return
    try {
      const response = await fetch(url, { credentials: 'same-origin' })
      if (!response.ok) throw Error('图片读取失败')
      const blob = await response.blob()
      const upload = await fetch('/api/stickers/owner', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: blob,
      })
      if (!upload.ok) {
        const err = await upload.json().catch(() => ({}))
        throw Error(err.message || '收藏失败')
      }
      showToast('已收藏到我的表情包')
      reloadOwnerStickers()
    } catch (e) {
      showToast(e?.message || '收藏表情包失败')
    }
  }

  let activeImgMenu = null
  let activeImgMenuCleanup = null
  function closeImageContextMenu() {
    if (activeImgMenuCleanup) {
      activeImgMenuCleanup()
      activeImgMenuCleanup = null
    }
    if (activeImgMenu) {
      activeImgMenu.remove()
      activeImgMenu = null
    }
  }

  function openImageContextMenu(event, url, opts = {}) {
    event.preventDefault()
    event.stopPropagation()
    closeImageContextMenu()
    closeStickerDrawer()
    closeQuickMenu()
    if (msgMenu && !msgMenu.hidden) closeMsgMenu()

    const menu = document.createElement('div')
    menu.className = 'img-context-menu'
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', '图片操作')

    const addAction = (icon, label, handler) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'img-context-item'
      btn.setAttribute('role', 'menuitem')
      btn.innerHTML = icon + '<span></span>'
      btn.querySelector('span').textContent = label
      btn.onclick = e => {
        e.stopPropagation()
        closeImageContextMenu()
        handler()
      }
      menu.append(btn)
    }

    if (!opts.inLightbox) {
      addAction(IMG_MENU_ICONS.view, '查看大图', () => openPhoto(url, opts))
    }
    addAction(IMG_MENU_ICONS.copy, '复制图片', () => { copyImageToClipboard(url) })
    addAction(IMG_MENU_ICONS.download, '下载 PNG', () => { downloadImageAsPng(url, opts) })
    if (isOwner && opts.canSaveSticker !== false && !opts.isOwnerSticker) {
      const sep = document.createElement('div')
      sep.className = 'img-context-sep'
      menu.append(sep)
      addAction(IMG_MENU_ICONS.sticker, '存为我的表情包', () => { saveImageAsOwnerSticker(url) })
    }

    menu.addEventListener('contextmenu', e => e.preventDefault())
    const mountHost = opts.hostDialog && opts.hostDialog.isConnected ? opts.hostDialog : document.body
    mountHost.append(menu)
    activeImgMenu = menu

    const rect = menu.getBoundingClientRect()
    const pad = 10
    const x = Math.max(pad, Math.min(event.clientX, window.innerWidth - rect.width - pad))
    const y = Math.max(pad, Math.min(event.clientY, window.innerHeight - rect.height - pad))
    menu.style.left = x + 'px'
    menu.style.top = y + 'px'
    requestAnimationFrame(() => menu.classList.add('open'))

    const onPointerDown = e => {
      if (!menu.contains(e.target)) closeImageContextMenu()
    }
    const onKeyDown = e => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeImageContextMenu()
      }
    }
    const onDismiss = () => closeImageContextMenu()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    list?.addEventListener('scroll', onDismiss, { passive: true })
    activeImgMenuCleanup = () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
      list?.removeEventListener('scroll', onDismiss)
    }
  }

  function openPhoto(url, opts = {}) {
    closeImageContextMenu()
    closeStickerDrawer()
    closeQuickMenu()
    const dialog = document.createElement('dialog')
    dialog.className = 'photo-lightbox' + (opts.checkerboard ? ' has-alpha' : '')
    dialog.setAttribute('aria-label', '图片预览')

    const stage = document.createElement('div')
    stage.className = 'photo-stage'

    const full = new Image()
    full.alt = opts.alt || '图片预览'
    full.className = 'photo-stage-img'
    full.draggable = false
    full.src = url

    let scale = 1
    let tx = 0
    let ty = 0
    let dragging = false
    let dragged = false
    let startX = 0
    let startY = 0
    let originTx = 0
    let originTy = 0

    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'photo-close-btn'
    closeBtn.setAttribute('aria-label', '关闭预览')
    closeBtn.textContent = '×'
    closeBtn.onclick = e => { e.stopPropagation(); dialog.close() }

    const toolbar = document.createElement('div')
    toolbar.className = 'photo-toolbar'
    toolbar.onclick = e => e.stopPropagation()

    const zoomOutBtn = document.createElement('button')
    zoomOutBtn.type = 'button'
    zoomOutBtn.className = 'photo-tool-btn icon-only'
    zoomOutBtn.setAttribute('aria-label', '缩小')
    zoomOutBtn.title = '缩小 (-)'
    zoomOutBtn.textContent = '−'

    const zoomResetBtn = document.createElement('button')
    zoomResetBtn.type = 'button'
    zoomResetBtn.className = 'photo-tool-btn zoom-readout'
    zoomResetBtn.title = '恢复原尺寸 (0)'
    zoomResetBtn.textContent = '100%'

    const zoomInBtn = document.createElement('button')
    zoomInBtn.type = 'button'
    zoomInBtn.className = 'photo-tool-btn icon-only'
    zoomInBtn.setAttribute('aria-label', '放大')
    zoomInBtn.title = '放大 (+)'
    zoomInBtn.textContent = '+'

    const applyTransform = (animate = false) => {
      if (scale <= 1.001) {
        tx = 0
        ty = 0
      } else {
        const maxX = Math.max(120, (window.innerWidth * (scale - 1)) / 2 + 120)
        const maxY = Math.max(120, (window.innerHeight * (scale - 1)) / 2 + 120)
        tx = Math.max(-maxX, Math.min(maxX, tx))
        ty = Math.max(-maxY, Math.min(maxY, ty))
      }
      full.classList.toggle('animate-zoom', animate)
      full.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`
      full.classList.toggle('is-zoomed', scale > 1.001)
      zoomResetBtn.textContent = Math.round(scale * 100) + '%'
    }

    const setScale = (next, animate = true) => {
      scale = Math.max(0.5, Math.min(4, Math.round(next * 100) / 100))
      if (Math.abs(scale - 1) < 0.04) scale = 1
      applyTransform(animate)
    }

    zoomOutBtn.onclick = () => setScale(scale - 0.25)
    zoomInBtn.onclick = () => setScale(scale + 0.25)
    zoomResetBtn.onclick = () => { tx = 0; ty = 0; setScale(1) }

    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'photo-tool-btn'
    copyBtn.textContent = '复制图片'
    copyBtn.onclick = () => { copyImageToClipboard(url) }

    const dlBtn = document.createElement('button')
    dlBtn.type = 'button'
    dlBtn.className = 'photo-tool-btn primary'
    dlBtn.textContent = '下载 PNG'
    dlBtn.onclick = () => { downloadImageAsPng(url, opts) }

    const div1 = document.createElement('span')
    div1.className = 'photo-tool-sep'
    toolbar.append(zoomOutBtn, zoomResetBtn, zoomInBtn, div1, copyBtn, dlBtn)

    if (isOwner && opts.canSaveSticker !== false && !opts.isOwnerSticker) {
      const stkBtn = document.createElement('button')
      stkBtn.type = 'button'
      stkBtn.className = 'photo-tool-btn'
      stkBtn.textContent = '存表情'
      stkBtn.onclick = () => { saveImageAsOwnerSticker(url) }
      toolbar.append(stkBtn)
    }

    full.addEventListener('dblclick', e => {
      e.stopPropagation()
      if (scale > 1.05) { tx = 0; ty = 0; setScale(1) }
      else setScale(2)
    })
    full.addEventListener('click', e => e.stopPropagation())
    full.addEventListener('contextmenu', e => openImageContextMenu(e, url, { ...opts, inLightbox: true, hostDialog: dialog }))
    full.addEventListener('pointerdown', e => {
      if (e.button !== 0 || scale <= 1.001) return
      dragging = true
      dragged = false
      startX = e.clientX
      startY = e.clientY
      originTx = tx
      originTy = ty
      full.classList.add('dragging')
      full.classList.remove('animate-zoom')
      try { full.setPointerCapture(e.pointerId) } catch {}
    })
    full.addEventListener('pointermove', e => {
      if (!dragging) return
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragged = true
      tx = originTx + dx
      ty = originTy + dy
      applyTransform(false)
    })
    const stopDrag = () => {
      if (!dragging) return
      dragging = false
      full.classList.remove('dragging')
    }
    full.addEventListener('pointerup', stopDrag)
    full.addEventListener('pointercancel', stopDrag)

    stage.addEventListener('wheel', e => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.15 : 0.87
      setScale(scale * factor, false)
    }, { passive: false })
    stage.addEventListener('click', e => {
      if (dragged) { dragged = false; return }
      if (e.target === stage) dialog.close()
    })
    dialog.addEventListener('contextmenu', e => {
      if (e.target !== full && !activeImgMenu?.contains(e.target)) e.preventDefault()
    })

    const onDialogKeyDown = e => {
      if (e.key === '+' || e.key === '=') { e.preventDefault(); setScale(scale + 0.25) }
      else if (e.key === '-') { e.preventDefault(); setScale(scale - 0.25) }
      else if (e.key === '0') { e.preventDefault(); tx = 0; ty = 0; setScale(1) }
    }
    dialog.addEventListener('keydown', onDialogKeyDown)

    stage.append(full)
    dialog.append(closeBtn, stage, toolbar)
    document.body.append(dialog)
    dialog.addEventListener('close', () => {
      closeImageContextMenu()
      dialog.remove()
    }, { once: true })
    trackDialogHistory(dialog)
    dialog.showModal()
  }

  window.__familaHandleBack = () => {
    if (activeImgMenu) { closeImageContextMenu(); return true }
    const photoDialog = document.querySelector('dialog.photo-lightbox[open]')
    if (photoDialog) { photoDialog.close(); return true }
    const docDialog = document.querySelector('dialog.document-reader[open]')
    if (docDialog) { docDialog.close(); return true }
    if (selectModal && !selectModal.hidden) { closeSelectModal(); return true }
    if (msgMenu && !msgMenu.hidden) { closeMsgMenu(); return true }
    const stickerDrawer = byId('sticker-drawer')
    if (stickerDrawer && !stickerDrawer.hidden) {
      closeStickerDrawer()
      return true
    }
    if (typeof window.__familaCancelVoice === 'function' && window.__familaCancelVoice()) return true
    if (quickMenu && !quickMenu.hidden) { closeQuickMenu(); return true }
    if (taskDrawer && !taskDrawer.hidden) {
      taskDrawer.hidden = true
      taskPill?.setAttribute('aria-expanded', 'false')
      return true
    }
    return false
  }

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    if (activeImgMenu) { closeImageContextMenu(); return }
    if (typeof window.__familaCancelVoice === 'function' && window.__familaCancelVoice()) return
    const stickerDrawer = byId('sticker-drawer')
    if (stickerDrawer && !stickerDrawer.hidden) { closeStickerDrawer(); return }
    if (quickMenu && !quickMenu.hidden) { closeQuickMenu(); return }
    if (taskDrawer && !taskDrawer.hidden) {
      taskDrawer.hidden = true
      taskPill?.setAttribute('aria-expanded', 'false')
    }
  })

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
    const photoOpts = {
      checkerboard: true,
      downloadName: 'famila-sticker-' + sticker.id.slice(0, 14) + '.png',
      isOwnerSticker: owner,
      canSaveSticker: isOwner && !owner,
      alt: '表情包',
    }
    const button=document.createElement('button')
    button.type='button';button.className='sticker-preview';button.append(img)
    button.onclick=()=>openPhoto(url, photoOpts)
    button.oncontextmenu=e=>openImageContextMenu(e, url, photoOpts)
    img.onerror=()=>{button.textContent='表情包已删除';button.disabled=true}
    item.querySelector('.bubble')?.append(button)
  }

  if(isOwner && byId('sticker-open')){
    const drawer=byId('sticker-drawer'), toggle=byId('sticker-open'), file=byId('sticker-file')
    let managing=false
    const manageBtn = byId('sticker-manage')
    const positionDrawer = () => {
      const host = drawer.offsetParent
      if (!host) return
      const hostRect = host.getBoundingClientRect()
      const bar = byId('desktop-bar')
      const composeEl = byId('compose')
      const anchorEl = (bar && !bar.hidden && bar.getBoundingClientRect().height > 0) ? bar : composeEl
      if (!anchorEl) return
      const anchorRect = anchorEl.getBoundingClientRect()
      const bottomPx = Math.max(72, Math.round(hostRect.bottom - anchorRect.top + 8))
      drawer.style.bottom = bottomPx + 'px'
    }
    const hideDrawer = () => {
      if (drawer.hidden) return
      drawer.hidden = true
      toggle.setAttribute('aria-expanded', 'false')
      if (managing) {
        managing = false
        if (manageBtn) manageBtn.textContent = '管理'
      }
    }
    closeStickerDrawer = hideDrawer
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
          try{if(await sendPayload({id:crypto.randomUUID(),text:'[表情包]',stickerId:item.id})){hideDrawer()}}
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
    reloadOwnerStickers = () => { if (!drawer.hidden) load().catch(() => {}) }
    toggle.onclick=e=>{
      e.stopPropagation()
      closeQuickMenu()
      closeImageContextMenu()
      if (!drawer.hidden) { hideDrawer(); return }
      drawer.hidden = false
      toggle.setAttribute('aria-expanded', 'true')
      positionDrawer()
      load().catch(()=>showToast('表情包加载失败'))
    }
    document.addEventListener('pointerdown', e => {
      if (!drawer.hidden && !drawer.contains(e.target) && !toggle.contains(e.target)) hideDrawer()
    })
    input.addEventListener('focus', hideDrawer)
    window.addEventListener('resize', () => { if (!drawer.hidden) positionDrawer() })
    manageBtn.onclick=e=>{managing=!managing;e.currentTarget.textContent=managing?'完成':'管理';load().catch(()=>showToast('加载失败'))}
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
      const photoOpts = {
        downloadName: 'famila-photo-' + String(a.mediaId || 'image').slice(0, 14) + '.png',
        canSaveSticker: isOwner,
        alt: '聊天图片',
      }
      image.onclick = () => openPhoto(url, photoOpts)
      image.oncontextmenu = e => openImageContextMenu(e, url, photoOpts)
      grid.append(image)
    }
    item.querySelector('.bubble')?.append(grid)
  }
  function renderGeneratedImages(item, images) {
    if (!item || !Array.isArray(images) || !images.length) return
    const valid = images.filter(img => img && /^genimg_[0-9a-f]{32}$/.test(img.id))
    if (!valid.length) return
    const signature = JSON.stringify(valid.map(i => i.id))
    if (item.dataset.genImages === signature) return
    item.dataset.genImages = signature
    item.querySelector('.chat-gen-pictures')?.remove()
    const grid = document.createElement('div')
    grid.className = 'chat-pictures chat-gen-pictures'
    for (const img of valid) {
      const url = '/api/generated/' + encodeURIComponent(img.id)
      const el = new Image()
      el.alt = img.note || 'Famila 绘制的图片'
      el.onerror = () => {
        const retry = document.createElement('button')
        retry.type = 'button'
        retry.className = 'photo-placeholder'
        retry.textContent = '图片加载失败，点击重试'
        retry.onclick = () => { retry.replaceWith(el); el.src = url + '?thumb=1' }
        el.replaceWith(retry)
      }
      el.src = url + '?thumb=1'
      const photoOpts = {
        checkerboard: img.format === 'png',
        downloadUrl: url + '?format=png&download=1',
        downloadName: `famila-${img.id.slice(0, 14)}.png`,
        canSaveSticker: isOwner,
        alt: img.note || 'Famila 绘制的图片',
      }
      el.onclick = () => openPhoto(url, photoOpts)
      el.oncontextmenu = e => openImageContextMenu(e, url, photoOpts)
      grid.append(el)
    }
    item.querySelector('.bubble')?.append(grid)
  }
  function formatAttachedFilesBlock(maxChars) {
    if (!attachedFiles.length || maxChars <= 120) return ''
    const parts = []
    let remaining = maxChars
    for (const f of attachedFiles) {
      if (remaining < 120) break
      const header = `[附带本地文件：${f.name}${f.truncated ? '（原文件较长，已截断）' : ''}]\n\`\`\`\n`
      const footer = '\n```'
      const budget = remaining - header.length - footer.length - 4
      if (budget <= 40) break
      let body = String(f.text || '')
      if (body.length > budget) {
        body = body.slice(0, Math.max(0, budget - 16)) + '\n...(已截断)'
      }
      const block = header + body + footer
      parts.push(block)
      remaining -= block.length + 2
    }
    return parts.join('\n\n')
  }
  function buildPayload(extraPrefix = '') {
    const raw = input.value.trim()
    let head = ''
    if (quotedText) head += `「${quotedText}」\n`
    if (extraPrefix) head += `${extraPrefix}\n`
    let base = raw
    if (!base && !attachedFiles.length) base = '[发来 ' + picked.length + ' 张图片]'
    else if (!base && attachedFiles.length) base = '请看我发来的本地文件：' + attachedFiles.map(f => f.name).join('、')
    const mainText = (head + base).trim()
    const fileBlock = formatAttachedFilesBlock(15800 - mainText.length - 2)
    const text = (fileBlock ? `${mainText}\n\n${fileBlock}` : mainText).slice(0, 15950)
    const attachments = picked.map(p => p.attachment)
    const same = pending?.text === text && (pending.attachments?.length || 0) === picked.length &&
      attachments.every((a, i) => a.mediaId === pending.attachments[i].mediaId)
    return { id: same ? pending.id : crypto.randomUUID(), text, ...(attachments.length ? { attachments } : {}) }
  }

  // Universal clipboard image paste support (desktop browsers + Tauri desktop shell)
  input.addEventListener('paste', event => {
    const items = event.clipboardData?.items
    if (!items || button.disabled) return
    const limit = Number(picker.dataset.limit) || 4
    const maxBytes = Number(picker.dataset.bytes) || 10485760
    let added = 0
    for (const item of items) {
      if (item.kind !== 'file' || !/^image\/(jpeg|png|webp|gif)$/.test(item.type)) continue
      const file = item.getAsFile()
      if (!file) continue
      if (picked.length >= limit || file.size > maxBytes) {
        showToast('已超过图片数量或大小限制')
        break
      }
      addPhoto({ file, url: URL.createObjectURL(file) })
      added++
    }
    if (added > 0) {
      syncSendButton()
      showToast(added > 1 ? `已粘贴 ${added} 张图片` : '已粘贴图片')
    }
  })

  // Tauri 2 Desktop Companion Bridge (only activates inside Famila Desktop)
  if (isDesktopShell) {
    const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args)
    const listen = (name, cb) => window.__TAURI__?.event?.listen ? window.__TAURI__.event.listen(name, cb) : null
    const base64ToFile = (b64, mime, filename) => {
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return new File([bytes], filename, { type: mime || 'image/png' })
    }

    const composeForm = byId('compose')
    const fileTray = document.createElement('div')
    fileTray.id = 'file-tray'
    fileTray.className = 'file-tray'
    composeForm.parentNode.insertBefore(fileTray, composeForm)

    const bar = document.createElement('div')
    bar.id = 'desktop-bar'
    bar.className = 'desktop-bar'
    bar.setAttribute('aria-label', '桌面端快捷能力')

    const DESKTOP_ICONS = {
      shot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/></svg>',
      file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-8.49 8.49a5.5 5.5 0 0 1-7.78-7.78l8.49-8.49a3.5 3.5 0 0 1 4.95 4.95l-8.49 8.49a1.5 1.5 0 0 1-2.12-2.12l7.78-7.78"/></svg>',
      screen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
      pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 17 0 5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>',
      pet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 3 20 12 12 21 4 12 12 3"/><circle cx="12" cy="12" r="2.6"/></svg>',
      update: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5m0 0-5 5m5-5 5 5"/></svg>',
    }
    const makeIconBtn = (id, svg, label, title) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.id = id
      btn.className = 'desktop-icon-btn'
      btn.setAttribute('aria-label', label)
      btn.title = title
      btn.innerHTML = svg
      return btn
    }

    const shotBtn = makeIconBtn('desktop-shot', DESKTOP_ICONS.shot, '截屏', '截屏发给 Famila')
    const fileBtn = makeIconBtn('desktop-file', DESKTOP_ICONS.file, '附文件', '附带本地文件或图片')
    const screenBtn = makeIconBtn('desktop-screen', DESKTOP_ICONS.screen, '屏幕感知', '屏幕感知：关闭（点击开启）')
    const pinBtn = makeIconBtn('desktop-pin', DESKTOP_ICONS.pin, '窗口置顶', '窗口置顶')
    const petBtn = makeIconBtn('desktop-pet', DESKTOP_ICONS.pet, '桌宠模式', '开启 / 关闭桌宠模式')
    bar.append(shotBtn, fileBtn, screenBtn, pinBtn, petBtn)
    composeForm.prepend(bar)

    // Unobtrusive update entry: completely hidden unless a newer desktop version exists,
    // placed quietly at the bottom of the left sidebar instead of the chat composer.
    const updateBtn = document.createElement('button')
    updateBtn.type = 'button'
    updateBtn.id = 'desktop-update'
    updateBtn.className = 'sidebar-update-btn'
    updateBtn.hidden = true
    if (sidebarFoot && sidebarFoot.parentNode) {
      sidebarFoot.parentNode.insertBefore(updateBtn, sidebarFoot)
    } else {
      bar.append(updateBtn)
    }

    let pendingUpdateVersion = ''
    let lastNotifiedUpdateVersion = ''
    const showUpdateOffer = (info, fromPush = false) => {
      if (!info || !info.available || !info.version) {
        pendingUpdateVersion = ''
        updateBtn.hidden = true
        return
      }
      pendingUpdateVersion = info.version
      updateBtn.disabled = false
      updateBtn.innerHTML = DESKTOP_ICONS.update + `<span>发现新版本 v${info.version} · 点击更新</span>`
      updateBtn.title = info.notes || `下载并安装 v${info.version} 后自动重启`
      updateBtn.hidden = false
      if (fromPush && lastNotifiedUpdateVersion !== info.version) {
        lastNotifiedUpdateVersion = info.version
        showToast(`发现 Famila 新版本 v${info.version}，点左下角即可一键更新`, 4500)
      }
    }
    updateBtn.onclick = async () => {
      if (!pendingUpdateVersion) {
        updateBtn.hidden = true
        return
      }
      updateBtn.disabled = true
      updateBtn.textContent = '正在后台下载更新…'
      try {
        await invoke('install_desktop_update')
        updateBtn.textContent = '更新完成，即将重启…'
      } catch (err) {
        const msg = typeof err === 'string' ? err : '更新失败，请稍后再试'
        if (msg.includes('已是最新')) {
          pendingUpdateVersion = ''
          updateBtn.hidden = true
          return
        }
        updateBtn.disabled = false
        updateBtn.innerHTML = DESKTOP_ICONS.update + `<span>v${pendingUpdateVersion} · 重试更新</span>`
        showToast(msg, 4500)
      }
    }

    let screenAware = false
    try { screenAware = sessionStorage.getItem('famila_screen_aware') === '1' } catch {}
    let pinned = false
    let petOn = false
    const syncDesktopUi = () => {
      screenBtn.classList.toggle('active', screenAware)
      screenBtn.setAttribute('aria-pressed', String(screenAware))
      screenBtn.title = screenAware ? '屏幕感知：已开启（发送时自动附带屏幕）' : '屏幕感知：已关闭（点击开启）'
      pinBtn.classList.toggle('active', pinned)
      pinBtn.setAttribute('aria-pressed', String(pinned))
      pinBtn.title = pinned ? '已置顶（点击取消）' : '窗口置顶'
      petBtn.classList.toggle('active', petOn)
      petBtn.setAttribute('aria-pressed', String(petOn))
      petBtn.title = petOn ? '桌宠模式：已开启（点击关闭）' : '开启桌宠模式'
    }
    syncDesktopUi()

    const renderFileTray = () => {
      fileTray.replaceChildren()
      for (const f of attachedFiles) {
        const chip = document.createElement('span')
        chip.className = 'file-chip'
        const label = document.createElement('span')
        label.className = 'file-chip-name'
        const kb = Math.max(1, Math.round((f.bytes || f.text.length) / 1024))
        label.textContent = `${f.name} (${kb}KB${f.truncated ? '·已截断' : ''})`
        const rm = document.createElement('button')
        rm.type = 'button'
        rm.className = 'file-chip-remove'
        rm.setAttribute('aria-label', '移除文件')
        rm.textContent = '×'
        rm.onclick = () => {
          if (button.disabled) return
          const idx = attachedFiles.indexOf(f)
          if (idx >= 0) attachedFiles.splice(idx, 1)
          renderFileTray()
          syncSendButton()
        }
        chip.append(label, rm)
        fileTray.append(chip)
      }
    }

    const triggerQuickScreenshot = async () => {
      if (button.disabled) return
      const limit = Number(picker.dataset.limit) || 4
      if (picked.length >= limit) {
        showToast('图片数量已达上限')
        return
      }
      shotBtn.disabled = true
      try {
        const res = await invoke('capture_screenshot', { mode: 'area' })
        if (!res || res.cancelled || !res.base64) return
        const file = base64ToFile(res.base64, res.mime || 'image/png', `screenshot-${Date.now()}.png`)
        addPhoto({ file, url: URL.createObjectURL(file) })
        syncSendButton()
        input.focus()
        const winLabel = res.activeWindow?.appName ? `（${res.activeWindow.appName}）` : ''
        showToast('截屏已就绪' + winLabel)
      } catch (err) {
        showToast(typeof err === 'string' ? err : '截屏失败，请确认系统录屏权限')
      } finally {
        shotBtn.disabled = false
      }
    }

    shotBtn.onclick = () => void triggerQuickScreenshot()

    fileBtn.onclick = async () => {
      if (button.disabled) return
      fileBtn.disabled = true
      try {
        const items = await invoke('pick_local_files')
        if (!Array.isArray(items) || !items.length) return
        const limit = Number(picker.dataset.limit) || 4
        let addedCount = 0
        for (const item of items) {
          if (item.kind === 'error') {
            showToast(`${item.name}: ${item.error || '无法读取'}`)
            continue
          }
          if (item.kind === 'image' && item.base64) {
            if (picked.length >= limit) {
              showToast('图片数量已达上限')
              continue
            }
            const file = base64ToFile(item.base64, item.mime || 'image/png', item.name || 'image.png')
            addPhoto({ file, url: URL.createObjectURL(file) })
            addedCount++
          } else if (item.kind === 'text') {
            if (attachedFiles.length >= 4) {
              showToast('单条消息最多附带 4 个本地文件')
              break
            }
            attachedFiles.push({
              name: item.name || 'file.txt',
              text: item.text || '',
              bytes: item.bytes || 0,
              truncated: Boolean(item.truncated),
            })
            addedCount++
          }
        }
        renderFileTray()
        syncSendButton()
        if (addedCount > 0) {
          input.focus()
          showToast(`已附带 ${addedCount} 个文件`)
        }
      } catch (err) {
        showToast(typeof err === 'string' ? err : '读取文件失败')
      } finally {
        fileBtn.disabled = false
      }
    }

    screenBtn.onclick = () => {
      screenAware = !screenAware
      try { sessionStorage.setItem('famila_screen_aware', screenAware ? '1' : '0') } catch {}
      syncDesktopUi()
      showToast(screenAware ? '已开启屏幕感知：发送消息时自动附带屏幕画面' : '已关闭屏幕感知')
    }

    pinBtn.onclick = async () => {
      try {
        pinned = Boolean(await invoke('set_always_on_top', { enabled: !pinned }))
        syncDesktopUi()
        showToast(pinned ? '窗口已置顶' : '已取消置顶')
      } catch {}
    }

    petBtn.onclick = async () => {
      try {
        const res = await invoke('toggle_pet_mode')
        petOn = Boolean(res?.enabled)
        syncDesktopUi()
        showToast(petOn ? '像素桌宠已开启（沿任务栏散步 · 单击唤起中央输入 · 右键菜单）' : '像素桌宠已关闭', 2800)
      } catch {
        showToast('请更新桌面端到最新版本后开启桌宠模式', 3000)
      }
    }

    invoke('get_pet_status').then(st => {
      if (st && typeof st.enabled === 'boolean') {
        petOn = st.enabled
        syncDesktopUi()
      }
    }).catch(() => {})
    void listen('famila-pet-changed', event => {
      petOn = Boolean(event?.payload?.enabled)
      syncDesktopUi()
    })

    invoke('get_desktop_info').then(info => {
      if (!info) return
      pinned = Boolean(info.alwaysOnTop)
      syncDesktopUi()
      const isMac = info.platform === 'macos'
      shotBtn.title = isMac ? '截屏发给 Famila (⌘⇧S)' : '截屏发给 Famila (Ctrl+Shift+S)'
      if (sidebarFoot) sidebarFoot.textContent = isMac ? '⌥Space 主窗 · ⌥` 快捷输入 · ⌘⇧S 截屏' : 'Alt+Space 主窗 · Alt+· 快捷输入 · Ctrl+Shift+S 截屏'
    }).catch(() => {})

    void listen('famila-quick-screenshot', () => void triggerQuickScreenshot())
    void listen('famila-pin-changed', event => {
      pinned = Boolean(event?.payload)
      syncDesktopUi()
    })
    void listen('famila-update-available', event => {
      showUpdateOffer(event?.payload, true)
    })
    void listen('famila-update-status', event => {
      const msg = typeof event?.payload === 'string' ? event.payload : ''
      if (msg) showToast(msg, 3500)
    })
    // Auto-pair this desktop device for owner-only remote read-only screen perception.
    if (list.dataset.role === 'owner') {
      const cacheSelfDevice = (id, name, platform) => {
        if (!id) return
        try {
          localStorage.setItem('famila_self_device_id', String(id))
          if (name) localStorage.setItem('famila_self_device_name', String(name))
          if (platform) localStorage.setItem('famila_self_platform', String(platform))
        } catch {}
      }
      const pairDesktopDevice = async () => {
        try {
          const st = await invoke('get_remote_screen_status')
          if (!st) return
          if (st.deviceId) cacheSelfDevice(st.deviceId, st.deviceName, st.platform)
          if (st.paired || !st.deviceKey) return
          const r = await post('/api/devices/register', {
            deviceKey: st.deviceKey,
            name: st.deviceName,
            platform: st.platform,
            appVersion: st.version,
            localViewEnabled: st.allowRemoteView
          })
          if (!r.ok) return
          const data = await r.json()
          if (data?.device?.id && data?.deviceToken) {
            cacheSelfDevice(data.device.id, data.device.name, st.platform)
            await invoke('configure_remote_screen', {
              deviceId: data.device.id,
              deviceToken: data.deviceToken,
              deviceName: data.device.name
            })
          }
        } catch {}
      }
      setTimeout(() => { void pairDesktopDevice() }, 1200)
      void listen('famila-remote-screen-changed', event => {
        const on = Boolean(event?.payload?.allowRemoteView)
        showToast(on ? '远端只读看屏：已开启' : '远端只读看屏：已暂停', 2600)
      })
      void listen('famila-remote-control-changed', event => {
        const on = Boolean(event?.payload?.allowRemoteControl)
        showToast(on ? '远端桌面操控：已开启（Ctrl+Alt+Shift+Esc 急停）' : '远端桌面操控：已暂停', 3000)
      })
      void listen('famila-local-codex-changed', event => {
        const p = event?.payload || {}
        const modeText = p.writeAllowed ? '允许改代码' : '仅只读'
        showToast(p.enabled ? `本地 Codex：已开启（${modeText}）` : '本地 Codex：已暂停', 2600)
      })
      void listen('famila-remote-screen-revoked', () => {
        showToast('该设备的远端看屏授权已移除', 3500)
      })
    }
    // Quietly check for a newer desktop shell once on app startup, and again if resumed after 30+ min.
    let lastUpdateCheckAt = Date.now()
    const runQuietUpdateCheck = () => {
      lastUpdateCheckAt = Date.now()
      invoke('check_desktop_update').then(info => showUpdateOffer(info, false)).catch(() => {})
    }
    setTimeout(runQuietUpdateCheck, 2800)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - lastUpdateCheckAt > 30 * 60 * 1000) {
        runQuietUpdateCheck()
      }
    })

    desktopBridge = {
      isScreenAware: () => screenAware,
      clearFiles: () => {
        attachedFiles.length = 0
        renderFileTray()
      },
      captureScreenContext: async () => {
        if (!screenAware) return ''
        let prefix = ''
        const limit = Number(picker.dataset.limit) || 4
        if (!picked.some(p => p.autoScreen) && picked.length < limit) {
          statusText('正在捕捉当前屏幕…')
          try {
            const res = await Promise.race([
              invoke('capture_screenshot', { mode: 'full' }),
              new Promise((_, reject) => setTimeout(() => reject(new Error('屏幕捕捉超时')), 6000)),
            ])
            if (res && !res.cancelled && res.base64) {
              const file = base64ToFile(res.base64, res.mime || 'image/png', `screen-${Date.now()}.png`)
              addPhoto({ file, url: URL.createObjectURL(file), autoScreen: true })
              const appName = res.activeWindow?.appName || ''
              const winTitle = res.activeWindow?.windowTitle || ''
              if (appName) {
                prefix = winTitle ? `[当前屏幕：${appName} — ${winTitle}]` : `[当前屏幕：${appName}]`
              }
            }
          } catch {}
        } else {
          try {
            const win = await invoke('get_active_window')
            if (win?.appName) {
              prefix = win.windowTitle ? `[当前窗口：${win.appName} — ${win.windowTitle}]` : `[当前窗口：${win.appName}]`
            }
          } catch {}
        }
        return prefix
      },
      notifyReply: bubble => {
        const text = String(bubble?.content || '').trim()
        const body = text || (bubble?.meta?.images?.length ? '给你发来了一张新图片' : bubble?.meta?.sticker ? '给你发来了一张表情包' : '发来了新消息')
        invoke('notify_message', { title: 'Famila', body }).catch(() => {})
      },
    }
  }

  byId('compose').onsubmit = async event => {
    event.preventDefault()
    if ((!input.value.trim() && !picked.length && !attachedFiles.length) || button.disabled) return
    if (picked.some(p => p.restoring)) {
      showToast('请等待图片恢复，或移除无法预览的图片')
      return
    }
    button.disabled = input.disabled = true
    try {
      let screenPrefix = ''
      if (desktopBridge && desktopBridge.isScreenAware()) {
        screenPrefix = await desktopBridge.captureScreenContext()
      }
      if (picked.length) statusText('正在上传图片…')
      for (let i = picked.length - 1; i >= 0; i--) {
        const p = picked[i]
        if (p.attachment) continue
        const compressed = await compressPhoto(p.file)
        const r = await fetch('/api/media/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: compressed })
        if (!r.ok) {
          if (p.autoScreen && input.value.trim()) {
            // Never let an auto screen-aware capture failure block sending the user's text message.
            if (p.file) URL.revokeObjectURL(p.url)
            picked.splice(i, 1)
            byId('image-tray').children[i]?.remove()
            showToast('屏幕截图上传失败（HTTP ' + r.status + '），已改为纯文字发送', 4500)
            continue
          }
          throw Error('图片上传失败（HTTP ' + r.status + '）')
        }
        p.attachment = await r.json()
      }
      statusText('发送中…')
      pending = buildPayload(screenPrefix)
      draft.write(pending)
      const ok = await sendPayload(pending)
      if (!ok) return
      for (const p of picked) if (p.file) URL.revokeObjectURL(p.url)
      picked.length=0;byId('image-tray').replaceChildren()
      if (desktopBridge) desktopBridge.clearFiles()
      else attachedFiles.length = 0
      input.required=true
      void syncMissed()
      draft.clear()
      clearQuote()
      pending = null
      input.value = ''
      autoResize()
    } catch (err) {
      statusText('未发出')
      const detail = err && err.message ? `（${err.message}）` : ''
      showToast('发送失败' + detail + '，请检查网络或刷新重试', 4500)
    }
    finally { button.disabled = input.disabled = false }
  }

  // Listen for "Try-It" prompt chips from the Remote Devices page
  const fillPromptText = raw => {
    const text = String(raw || '').trim()
    if (!text) return
    input.value = text
    autoResize()
    syncSendButton()
    input.focus()
  }
  window.addEventListener('famila-fill-prompt', ev => fillPromptText(ev?.detail?.text))
  try {
    const queuedPrompt = sessionStorage.getItem('famila_pending_prompt')
    if (queuedPrompt) {
      sessionStorage.removeItem('famila_pending_prompt')
      setTimeout(() => fillPromptText(queuedPrompt), 120)
    }
  } catch {}

  // Cross-page Light / Dark theme toggle (Desktop sidebar + Mobile quick menu)
  const themeApi = window.familaTheme
  if (themeApi) {
    const SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/></svg>'
    const MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
    const sideBtn = byId('theme-toggle-btn')
    const sideLabel = byId('theme-toggle-label')
    const quickThemeBtn = byId('quick-theme-btn')
    const quickThemeLabel = byId('quick-theme-label')
    const syncThemeUi = () => {
      const resolved = themeApi.resolved()
      const isDark = resolved === 'dark'
      const mode = themeApi.get()
      if (sideBtn) {
        const iconSlot = sideBtn.querySelector('.theme-btn-icon')
        if (iconSlot) iconSlot.innerHTML = isDark ? SUN_SVG : MOON_SVG
        if (sideLabel) sideLabel.textContent = isDark ? '切换浅色' : '切换深色'
        sideBtn.title = `当前：${themeApi.label(mode)}（点击切换）`
      }
      if (quickThemeBtn) {
        const svg = quickThemeBtn.querySelector('svg')
        if (svg) svg.outerHTML = isDark ? SUN_SVG : MOON_SVG
        if (quickThemeLabel) quickThemeLabel.textContent = isDark ? '浅色外观' : '深色外观'
      }
    }
    syncThemeUi()
    themeApi.subscribe(syncThemeUi)
    if (sideBtn) {
      sideBtn.onclick = () => {
        const next = themeApi.cycle()
        showToast(next === 'dark' ? '已切换至深色模式' : '已切换至浅色模式', 1600)
      }
    }
    if (quickThemeBtn) {
      quickThemeBtn.onclick = () => {
        closeQuickMenu()
        const next = themeApi.cycle()
        showToast(next === 'dark' ? '已切换至深色模式' : '已切换至浅色模式', 1600)
      }
    }
  }

  // Speech-to-text voice input (PC click / Alt+V + Mobile tap-to-record -> insert into composer)
  const voiceBtn = byId('voice-btn')
  const voiceBar = byId('voice-bar')
  const voiceStatus = byId('voice-status')
  const voiceWaves = byId('voice-waves')
  const voiceTimer = byId('voice-timer')
  const voiceCancel = byId('voice-cancel')
  const voiceDone = byId('voice-done')
  if (voiceBtn && voiceBar) {
    const MAX_RECORD_MS = 120000
    let voiceState = 'idle' // 'idle' | 'recording' | 'transcribing'
    let mediaStream = null
    let recorder = null
    let chunks = []
    let recordMime = 'audio/webm'
    let startedAt = 0
    let timerHandle = null
    let audioCtx = null
    let analyser = null
    let rafHandle = null
    let discardNextStop = false

    const pickVoiceMime = () => {
      if (typeof MediaRecorder === 'undefined') return ''
      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg']
      for (const m of candidates) {
        try {
          if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m)) return m
        } catch {}
      }
      return ''
    }

    const formatElapsed = ms => {
      const s = Math.max(0, Math.floor(ms / 1000))
      return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
    }

    const stopAudioAnalysis = () => {
      if (rafHandle) { cancelAnimationFrame(rafHandle); rafHandle = null }
      if (timerHandle) { clearInterval(timerHandle); timerHandle = null }
      if (audioCtx) {
        try { void audioCtx.close() } catch {}
        audioCtx = null
        analyser = null
      }
      if (mediaStream) {
        try { for (const track of mediaStream.getTracks()) track.stop() } catch {}
        mediaStream = null
      }
      if (voiceWaves) {
        for (const bar of voiceWaves.children) bar.style.transform = ''
      }
    }

    const setVoiceUi = next => {
      voiceState = next
      voiceBtn.classList.toggle('is-recording', next === 'recording')
      voiceBtn.classList.toggle('is-busy', next === 'transcribing')
      voiceBtn.setAttribute('aria-pressed', String(next === 'recording'))
      voiceBtn.title = next === 'recording' ? '点击停止并转写 (Alt+V)' : next === 'transcribing' ? '正在转写…' : '语音输入 (Alt+V)'
      voiceBar.hidden = next === 'idle'
      voiceBar.classList.toggle('is-transcribing', next === 'transcribing')
      if (voiceStatus) voiceStatus.textContent = next === 'transcribing' ? '正在转写…' : '正在聆听'
      if (voiceDone) voiceDone.disabled = next !== 'recording'
      if (voiceCancel) voiceCancel.disabled = next === 'transcribing'
    }

    const insertTranscribedText = text => {
      const clean = String(text || '').trim()
      if (!clean) {
        showToast('未识别到清晰语音，请再试一次', 2400)
        return
      }
      const prev = input.value
      const start = typeof input.selectionStart === 'number' ? input.selectionStart : prev.length
      const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : prev.length
      const before = prev.slice(0, start)
      const after = prev.slice(end)
      const needSpace = before && !/[\s\n，。！？、；：,.!?;:]$/.test(before) ? ' ' : ''
      input.value = before + needSpace + clean + after
      const cursor = before.length + needSpace.length + clean.length
      try { input.setSelectionRange(cursor, cursor) } catch {}
      autoResize()
      syncSendButton()
      input.focus()
      showToast('语音已转为文字', 1600)
    }

    const uploadAndTranscribe = async (blob, mime) => {
      if (!blob || blob.size < 256) {
        setVoiceUi('idle')
        showToast('录音时间太短，请再试一次', 2200)
        return
      }
      setVoiceUi('transcribing')
      try {
        const res = await fetch('/api/voice/transcribe', {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            'x-audio-mime': mime || blob.type || 'audio/webm'
          },
          body: blob,
          signal: AbortSignal.timeout(48000)
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || data.ok === false) {
          throw new Error(data?.error || `转写失败 (${res.status})`)
        }
        insertTranscribedText(data.text || '')
      } catch (err) {
        showToast(err?.message || '语音转写失败，请重试', 3200)
      } finally {
        setVoiceUi('idle')
      }
    }

    const finishRecording = (cancel = false) => {
      if (voiceState !== 'recording') return false
      discardNextStop = cancel
      const rec = recorder
      recorder = null
      if (rec && rec.state !== 'inactive') {
        try { rec.stop() } catch {
          stopAudioAnalysis()
          setVoiceUi('idle')
        }
      } else {
        stopAudioAnalysis()
        setVoiceUi('idle')
      }
      if (cancel) showToast('已取消录音', 1400)
      return true
    }

    const startRecording = async () => {
      if (voiceState !== 'idle' || button.disabled) return
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function' || typeof MediaRecorder === 'undefined') {
        showToast('当前环境暂不支持麦克风录音', 2800)
        return
      }
      closeQuickMenu()
      const isAndroidShell = /FamilaAndroid\//.test(navigator.userAgent || '')
      const nativeBridge = window.FamilaNative
      if (isAndroidShell && nativeBridge) {
        if (typeof nativeBridge.requestMicrophonePermission === 'function') {
          let hasMic = false
          try { hasMic = Boolean(nativeBridge.hasMicrophonePermission && nativeBridge.hasMicrophonePermission()) } catch {}
          if (!hasMic) {
            window.__familaOnMicPermission = granted => {
              window.__familaOnMicPermission = null
              if (granted) void startRecording()
              else showToast('未获得麦克风权限，再次点击可一键打开应用权限页', 3200)
            }
            try {
              nativeBridge.requestMicrophonePermission()
              return
            } catch {
              window.__familaOnMicPermission = null
            }
          }
        } else {
          showToast('当前手机 App 为旧版安装包，请先更新到新版 App 后再使用语音输入', 3800)
          return
        }
      }
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        })
      } catch (err) {
        const name = err?.name || ''
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          if (isAndroidShell && nativeBridge && typeof nativeBridge.openAppSettings === 'function') {
            showToast('请在弹出的权限页中允许「麦克风」访问', 3000)
            try { nativeBridge.openAppSettings() } catch {}
          } else {
            showToast('未获得麦克风权限，请在浏览器或系统提示中允许访问麦克风', 3600)
          }
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          showToast('未检测到可用麦克风设备', 3000)
        } else {
          showToast('无法启动麦克风，请重试', 2800)
        }
        return
      }

      chunks = []
      discardNextStop = false
      const preferredMime = pickVoiceMime()
      try {
        recorder = preferredMime ? new MediaRecorder(mediaStream, { mimeType: preferredMime }) : new MediaRecorder(mediaStream)
      } catch {
        recorder = new MediaRecorder(mediaStream)
      }
      recordMime = recorder.mimeType || preferredMime || 'audio/webm'
      recorder.ondataavailable = ev => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data)
      }
      recorder.onstop = () => {
        const cancelled = discardNextStop
        const finalMime = recordMime
        const blob = new Blob(chunks, { type: finalMime })
        chunks = []
        stopAudioAnalysis()
        if (cancelled) {
          setVoiceUi('idle')
          return
        }
        void uploadAndTranscribe(blob, finalMime)
      }
      recorder.onerror = () => {
        stopAudioAnalysis()
        setVoiceUi('idle')
        showToast('录音过程出现异常，请重试', 2600)
      }

      startedAt = Date.now()
      if (voiceTimer) voiceTimer.textContent = '0:00'
      setVoiceUi('recording')

      // Live audio level visualization across the 8 waveform bars
      try {
        const AudioCtor = window.AudioContext || window.webkitAudioContext
        if (AudioCtor && voiceWaves) {
          audioCtx = new AudioCtor()
          const source = audioCtx.createMediaStreamSource(mediaStream)
          analyser = audioCtx.createAnalyser()
          analyser.fftSize = 64
          source.connect(analyser)
          const bins = new Uint8Array(analyser.frequencyBinCount)
          const bars = Array.from(voiceWaves.children)
          const tickWave = () => {
            if (voiceState !== 'recording' || !analyser) return
            analyser.getByteFrequencyData(bins)
            for (let i = 0; i < bars.length; i++) {
              const v = bins[i + 1] || 0
              const ratio = Math.max(0.22, Math.min(1, v / 185))
              bars[i].style.transform = `scaleY(${ratio.toFixed(2)})`
            }
            rafHandle = requestAnimationFrame(tickWave)
          }
          rafHandle = requestAnimationFrame(tickWave)
        }
      } catch {}

      timerHandle = setInterval(() => {
        if (voiceState !== 'recording') return
        const elapsed = Date.now() - startedAt
        if (voiceTimer) voiceTimer.textContent = formatElapsed(elapsed)
        if (elapsed >= MAX_RECORD_MS) {
          showToast('已达单次 2 分钟上限，自动开始转写', 2200)
          finishRecording(false)
        }
      }, 250)

      recorder.start(250)
    }

    voiceBtn.onclick = () => {
      if (voiceState === 'idle') void startRecording()
      else if (voiceState === 'recording') finishRecording(false)
    }
    if (voiceCancel) voiceCancel.onclick = () => finishRecording(true)
    if (voiceDone) voiceDone.onclick = () => finishRecording(false)

    window.addEventListener('keydown', ev => {
      if (ev.isComposing || !ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return
      if (String(ev.key || '').toLowerCase() !== 'v') return
      ev.preventDefault()
      if (voiceState === 'idle') void startRecording()
      else if (voiceState === 'recording') finishRecording(false)
    })

    window.addEventListener('pagehide', () => {
      if (voiceState === 'recording') finishRecording(true)
      else stopAudioAnalysis()
    })

    window.__familaCancelVoice = () => {
      if (voiceState === 'recording') return finishRecording(true)
      return false
    }
  }

  // Owner-only subtle live status bar when a Local Codex job is actively running
  if (list.dataset.role === 'owner') {
    const liveBar = document.createElement('div')
    liveBar.className = 'remote-live-banner'
    liveBar.hidden = true
    const msgList = byId('messages')
    msgList?.parentNode?.insertBefore(liveBar, msgList)

    let activeJobId = ''
    const renderRemoteBanner = job => {
      if (!job) {
        activeJobId = ''
        liveBar.hidden = true
        return
      }
      activeJobId = job.id
      const target = [job.deviceName || '电脑', job.workspaceAlias || ''].filter(Boolean).join(' · ')
      const prog = job.progress ? `：${String(job.progress).slice(0, 44)}` : '…'
      liveBar.innerHTML = ''
      const left = document.createElement('span')
      left.className = 'remote-live-text'
      left.textContent = `● 本地编程助手正在「${target}」执行${prog}`
      const acts = document.createElement('span')
      acts.className = 'remote-live-acts'
      const viewBtn = document.createElement('button')
      viewBtn.type = 'button'
      viewBtn.className = 'remote-live-btn'
      viewBtn.textContent = '查看设备'
      viewBtn.onclick = () => {
        const nav = document.querySelector('[data-nav="devices"]')
        if (nav) nav.click()
        else location.href = '/dashboard#devices'
      }
      const stopBtn = document.createElement('button')
      stopBtn.type = 'button'
      stopBtn.className = 'remote-live-btn is-stop'
      stopBtn.textContent = '停止'
      stopBtn.onclick = async () => {
        if (!activeJobId) return
        stopBtn.disabled = true
        stopBtn.textContent = '停止中…'
        try {
          await post('/api/devices/codex-jobs/' + encodeURIComponent(activeJobId) + '/cancel', {})
          showToast('已发送停止指令', 2400)
          setTimeout(() => void pollRemoteActivity(), 800)
        } catch {
          showToast('停止请求失败，请重试', 2600)
          stopBtn.disabled = false
          stopBtn.textContent = '停止'
        }
      }
      acts.append(viewBtn, stopBtn)
      liveBar.append(left, acts)
      liveBar.hidden = false
    }

    const pollRemoteActivity = async () => {
      if (document.hidden) return
      try {
        const r = await fetch('/api/devices', { cache: 'no-store' })
        if (!r.ok) return
        const data = await r.json()
        const running = (data?.codexJobs || []).find(j => j.status === 'queued' || j.status === 'running')
        renderRemoteBanner(running || null)
      } catch {}
    }
    setTimeout(() => void pollRemoteActivity(), 2500)
    setInterval(() => void pollRemoteActivity(), 6000)
  }
})()
