const Fastify = require('fastify')
const { randomBytes, timingSafeEqual, createHash, createHmac } = require('node:crypto')
const { existsSync, readFileSync, statSync } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { Readable } = require('node:stream')
const { gzipSync } = require('node:zlib')
const { WebSocket, WebSocketServer } = require('ws')

const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const digest = value => createHash('sha256').update(value).digest()
const digestHex = value => createHash('sha256').update(value).digest('hex')
const USER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/

const { assertUniqueSchemas } = require('./tenant-schema.cjs')

function normalizeIdentityList(entries) {
  const list = []
  const byId = new Map()
  for (const raw of entries || []) {
    if (!raw || typeof raw !== 'object') continue
    const userId = String(raw.userId || '').trim().toLowerCase()
    const role = raw.role === 'owner' ? 'owner' : 'tester'
    const label = String(raw.label || (role === 'owner' ? 'YZ（主人）' : `测试用户 (${userId})`)).trim().slice(0, 48)
    let codeHash = ''
    if (typeof raw.codeHash === 'string' && /^[a-f0-9]{64}$/i.test(raw.codeHash.trim())) {
      codeHash = raw.codeHash.trim().toLowerCase()
    } else if (typeof raw.code === 'string' && raw.code.trim().length >= 8) {
      codeHash = digestHex(raw.code.trim())
    }
    if (!USER_ID_RE.test(userId) || !codeHash || byId.has(userId)) continue
    const item = { userId, role, label, codeHash, ver: codeHash.slice(0, 8) }
    list.push(item)
    byId.set(userId, item)
  }
  assertUniqueSchemas(list)
  return { list, byId }
}
const loadStaticAsset = (name, mime) => {
  const raw = readFileSync(join(__dirname, name))
  const gz = gzipSync(raw, { level: 6 })
  const version = createHash('sha256').update(raw).digest('hex').slice(0, 10)
  return { raw, gz, mime, version, etag: `"${version}"` }
}
const STATIC_ASSETS = {
  'theme.js': loadStaticAsset('theme.js', 'application/javascript; charset=utf-8'),
  'chat.css': loadStaticAsset('chat.css', 'text/css; charset=utf-8'),
  'chat.js': loadStaticAsset('chat.js', 'application/javascript; charset=utf-8'),
  'dashboard.css': loadStaticAsset('dashboard.css', 'text/css; charset=utf-8'),
  'dashboard.js': loadStaticAsset('dashboard.js', 'application/javascript; charset=utf-8'),
  'memory.js': loadStaticAsset('memory.js', 'application/javascript; charset=utf-8'),
  'attendance.js': loadStaticAsset('attendance.js', 'application/javascript; charset=utf-8'),
  'persona.js': loadStaticAsset('persona.js', 'application/javascript; charset=utf-8'),
  'devices.js': loadStaticAsset('devices.js', 'application/javascript; charset=utf-8'),
  'pet.css': loadStaticAsset('pet.css', 'text/css; charset=utf-8'),
  'pet.js': loadStaticAsset('pet.js', 'application/javascript; charset=utf-8'),
  'quick.css': loadStaticAsset('quick.css', 'text/css; charset=utf-8'),
  'quick.js': loadStaticAsset('quick.js', 'application/javascript; charset=utf-8'),
  'pet-sprites.png': loadStaticAsset('pet-sprites.png', 'image/png'),
  'pet-halo.png': loadStaticAsset('pet-halo.png', 'image/png'),
  'pet-emotes.png': loadStaticAsset('pet-emotes.png', 'image/png'),
}
const assetUrl = name => '/' + name + '?v=' + STATIC_ASSETS[name].version
const serveStaticAsset = (name, isPrivate = false) => (req, res) => {
  const item = STATIC_ASSETS[name]
  const matchedVersion = req.query?.v === item.version
  const cacheControl = isPrivate
    ? (matchedVersion ? 'private, max-age=31536000, immutable' : 'private, max-age=3600')
    : (matchedVersion ? 'public, max-age=31536000, immutable' : 'public, max-age=3600')
  res.header('Cache-Control', cacheControl).header('ETag', item.etag).header('Vary', 'Accept-Encoding')
  if (req.headers['if-none-match'] === item.etag) return res.code(304).send()
  const ae = String(req.headers['accept-encoding'] || '')
  if (!item.mime.startsWith('image/') && ae.includes('gzip')) {
    return res.header('Content-Encoding', 'gzip').type(item.mime).send(item.gz)
  }
  return res.type(item.mime).send(item.raw)
}
const sendHtml = (req, res, statusCode, html) => {
  const ae = String(req.headers['accept-encoding'] || '')
  if (ae.includes('gzip') && html.length >= 1024) {
    return res.code(statusCode).header('Content-Encoding', 'gzip').header('Vary', 'Accept-Encoding').type('text/html; charset=utf-8').send(gzipSync(Buffer.from(html, 'utf8'), { level: 5 }))
  }
  return res.code(statusCode).type('text/html; charset=utf-8').send(html)
}
const layout = (body, script = '', pageClass = '') => '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover"><meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#111318" media="(prefers-color-scheme: dark)"><title>Famila</title><script src="' + assetUrl('theme.js') + '"></script><link rel="stylesheet" href="' + assetUrl('chat.css') + '">' + (pageClass === 'page-overview' ? '<link rel="stylesheet" href="' + assetUrl('dashboard.css') + '">' : '') + '</head><body' + (pageClass ? ' class="' + pageClass + '"' : '') + '>' + body + script + '</body></html>'

// Shared inline marks keep WebView controls available without additional network requests.
const AVATAR = `<svg class="famila-mark" viewBox="0 0 64 64" aria-hidden="true">
  <path fill="#fff" d="M10 33 12 14q1-3 4-1l11 7q6-1 11 0l10-7q3-2 4 1l2 19C59 59 5 59 10 33Z"/>
  <path fill="#cecaff" d="m16 19 7 4-8 5zm32 0-7 4 8 5z"/>
  <g fill="#303568"><ellipse cx="23" cy="34" rx="2.3" ry="3.5"/><ellipse cx="41" cy="34" rx="2.3" ry="3.5"/></g>
  <path d="M28 39q4 5 8 0" stroke="#303568" fill="none" stroke-width="2" stroke-linecap="round"/>
  <path d="m33 6 2 6 5 2-5 2-2 6-2-6-5-2 5-2Z" fill="#ffe295"/>
</svg>`
const menuIcon = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`
const QUICK_MENU = `<div id="quick-menu" class="quick-menu" hidden>
  <button type="button" class="quick-menu-item" id="pick-image">${menuIcon('M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0')}选图 / 拍照</button>
  <button type="button" class="quick-menu-item" id="quick-tasks">${menuIcon('m3 7 2 2 4-5M12 7h9M3 16l2 2 4-5M12 16h9')}后台任务</button>
  <a class="quick-menu-item" href="/dashboard">${menuIcon('M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z')}仪表盘</a>
  <button type="button" class="quick-menu-item" id="quick-theme-btn">${menuIcon('M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z')}<span id="quick-theme-label">深色外观</span></button>
</div>`
const ICON_SEND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M12 19V5m0 0-6 6m6-6 6 6"/></svg>'
const ICON_MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" d="M12 3a3.2 3.2 0 0 0-3.2 3.2v5.6a3.2 3.2 0 0 0 6.4 0V6.2A3.2 3.2 0 0 0 12 3Z"/><path fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" d="M18.5 11.2a6.5 6.5 0 0 1-13 0M12 17.7V21M8.8 21h6.4"/></svg>'
const ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M12 5v14M5 12h14"/></svg>'
const ICON_DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M12 5v14m0 0-6-6m6 6 6-6"/></svg>'
const ICON_CHECK = '<svg class="tick-icon" viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M2.2 8.7 5.3 11.8 11.4 4.8M7.5 11.8 13.8 4.8"/></svg>'
const ICON_CHEVRON = '<svg class="chevron-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M9 18l6-6-6-6"/></svg>'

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
  return [...active, ...done.slice(0, 8)]
}

const INCIDENT_CATEGORY_LABELS = {
  model_failover: '容灾切换',
  mind_failure: '主心智失败',
  subagent_failure: '子代理失败',
  subagent_receipt_retry: '回执重试',
  background_task: '后台维护',
}

function dashboardState(status) {
  const { identity, checkedAt, agentOnline, runtime, androidBuild, tasks, incidents, scenes, message } = status
  const running = tasks?.filter(t => ['queued', 'running'].includes(t.status)).length
  const waiting = tasks?.filter(t => t.status === 'waiting_confirmation').length
  const last = tasks?.find(t => ['completed', 'failed', 'cancelled'].includes(t.status))
  return {
    identity, checkedAt, agentOnline, androidBuild, message,
    model: runtime?.activeModel, onBackup: runtime?.onBackup, phase: runtime?.phase,
    tasks: tasks && { running, waiting, latest: last?.updatedAt, status: last?.status },
    ...(identity.role === 'owner' ? {
      lastScene: scenes?.[0]?.occurredAt ?? null,
      incidents: incidents && { unread: incidents.unreadCount, failed: incidents.unresolvedCount,
        retrying: incidents.retryingCount, alert: incidents.alertActive, persistenceError: !!incidents.persistenceError }
    } : {})
  }
}

function renderDashboardDetails(status) {
  const rt = status.runtime
  const isOwner = status.identity?.role === 'owner'
  const phaseText = rt?.phase ? (PHASE_LABELS[rt.phase] || rt.phase) : (status.agentOnline ? '在线' : '离线')
  const stageText = rt?.progress?.stage ? (STAGE_LABELS[rt.progress.stage] || rt.progress.stage) : (status.agentOnline ? '待命中' : '—')
  const stageElapsed = rt?.progress?.stageStartedAt ? formatDuration(Math.max(0, status.checkedAt - rt.progress.stageStartedAt)) : ''
  const receipt = rt?.lastReceipt
  const totalMs = receipt?.settledAt && receipt?.dispatchedAt ? receipt.settledAt - receipt.dispatchedAt : null
  const workMs = receipt?.sentAt && receipt?.dispatchedAt ? receipt.sentAt - receipt.dispatchedAt : null
  const settleMs = receipt?.settledAt && receipt?.handlingAt ? receipt.settledAt - receipt.handlingAt : null

  const receiptSection = `<section class="card" aria-labelledby="latency" id="latency-card" data-times="${escape(JSON.stringify([workMs, totalMs, settleMs]))}"><h3 id="latency">最近一次回复耗时</h3>${
    receipt ? `<dl>
      <div><dt>总耗时</dt><dd>${escape(formatDuration(totalMs))}</dd></div>
      <div><dt>思考与处理</dt><dd>${escape(formatDuration(workMs))}</dd></div>
      <div><dt>落库结算</dt><dd>${escape(formatDuration(settleMs))}</dd></div>
    </dl>` : '<p class="empty">暂无耗时记录</p>'
  }</section>`

  let incidentsSection = ''
  if (isOwner && status.incidents) {
    const inc = status.incidents
    const list = Array.isArray(inc.recent) ? inc.recent : []
    const ackBtn = inc.unreadCount > 0 ? '<button type="button" class="mini-btn" id="ack-incidents-btn">全部已阅</button>' : ''
    const persistWarn = inc.persistenceError
      ? `<p class="task-summary">${escape(inc.persistenceError)}</p>`
      : ''
    const incBody = !list.length
      ? '<p class="empty">暂无异常</p>'
      : '<ul class="incident-list">' + list.slice(0, 12).map(item => {
          const cat = INCIDENT_CATEGORY_LABELS[item.category] || item.category
          const time = item.created ? formatSceneTime(item.created) : ''
          const outcome = item.outcome || (item.recovered ? 'recovered' : 'failed')
          const stateBadge = outcome === 'recovered'
            ? '<span class="badge badge-completed">已恢复</span>'
            : outcome === 'retrying'
              ? '<span class="badge badge-waiting_confirmation">待重试</span>'
              : '<span class="badge badge-failed">最终失败</span>'
          const routeInfo = item.modelFrom && item.modelTo ? `${item.modelFrom} → ${item.modelTo}` : (item.modelFrom || '')
          return `<li class="incident-item ${item.acknowledged ? 'acked' : 'unread'} severity-${escape(item.severity)}">
            <div class="task-head"><span class="task-title">[${escape(cat)}] ${escape(item.title)}</span>${stateBadge}</div>
            <p class="task-summary">${escape(item.detail)}</p>
            <div class="task-meta">${routeInfo ? `<span>${escape(routeInfo)}</span>` : ''}${time ? `<span>${escape(time)}</span>` : ''}</div>
          </li>`
        }).join('') + '</ul>'
    incidentsSection = `<section class="card" aria-labelledby="incidents" id="incidents-card"><div class="card-head-row"><h3 id="incidents">最近异常与切换${inc.unreadCount > 0 ? `（${inc.unreadCount} 条未读）` : ''}</h3>${ackBtn}</div>${persistWarn}${incBody}</section>`
  }

  let scenesSection = ''
  if (isOwner && Array.isArray(status.scenes)) {
    const labels = ['最新一幕', '上一幕', '更早一幕']
    const scenesHtml = !status.scenes.length
      ? '<p class="empty">暂无剧幕</p>'
      : '<div class="scene-list">' + status.scenes.slice(0, 3).map((scene, idx) => {
          const time = scene.occurredAt ? formatSceneTime(scene.occurredAt) : ''
          const preview = String(scene.content || '').replace(/\s+/g, ' ').trim().slice(0, 52)
          const body = String(scene.content || '').trim()
          return `<details class="scene-item" data-scene-id="${escape(String(scene.id ?? idx))}"${idx === 0 ? ' open' : ''}><summary class="scene-summary"><span class="scene-label">${escape(labels[idx] || `第 ${idx + 1} 幕`)}</span>${time ? `<time class="scene-time">${escape(time)}</time>` : ''}<span class="scene-preview">${escape(preview)}${body.length > 52 ? '…' : ''}</span></summary><div class="scene-body">${escape(body)}</div></details>`
        }).join('') + '</div>'
    scenesSection = `<section class="card" aria-labelledby="recent-scenes" id="scenes-card"><h3 id="recent-scenes">近三幕剧幕</h3>${scenesHtml}</section>`
  }

  if (isOwner && !scenesSection) scenesSection = '<section id="scenes-card" class="card"><p class="empty">剧幕暂不可用</p></section>'
  const tasks = status.tasks
  let tasksHtml = '<p class="empty">任务暂不可用</p>'
  if (Array.isArray(tasks)) {
    const shown = pickDashboardTasks(tasks)
    if (!shown.length) tasksHtml = '<p class="empty">暂无任务</p>'
    else {
      let showedDoneReannounce = false
      tasksHtml = '<ul class="task-list compact-task-list">' + shown.map(task => {
        const badge = TASK_STATUS_LABELS[task.status] || task.status
        const detail = summarizeTaskKey(task)
        const time = task.updatedAt ? formatSceneTime(task.updatedAt) : ''
        const isTerminal = ['completed', 'failed', 'cancelled'].includes(task.status)
        const canReannounce = isTerminal && (task.status !== 'completed' || !showedDoneReannounce)
        if (task.status === 'completed' && canReannounce) showedDoneReannounce = true
        return `<li class="task-item compact task-${escape(task.status)}">
          <div class="task-head"><span class="task-title">${escape(cleanTaskTitle(task.instruction, task.id))}</span><span class="badge badge-${escape(task.status)}">${escape(badge)}</span></div>
          ${detail ? `<p class="task-summary">${escape(detail)}</p>` : ''}
          <div class="task-meta">${time ? `<span>${escape(time)}</span>` : ''}${task.status === 'waiting_confirmation' ? '<a class="mini-link-btn" href="/#tasks">去对话回复</a>' : ''}${canReannounce ? `<button type="button" class="mini-link-btn" data-reannounce-task="${escape(task.id)}">重新汇报</button>` : ''}</div>
        </li>`
      }).join('') + '</ul>'
    }
  }

  return `<section class="card" aria-labelledby="tasks" id="tasks-card"><h3 id="tasks">后台任务</h3>${tasksHtml}</section>${incidentsSection}${receiptSection}
  <section class="card" aria-labelledby="runtime" id="runtime-card"><h3 id="runtime">运行状态</h3><dl>
    ${rt?.activeModel ? '<div><dt>当前通道</dt><dd>' + escape([rt.activeProviderLabel, rt.activeModel].filter(Boolean).join(' · ')) + '</dd></div>' : ''}
    <div><dt>工作状态</dt><dd>${escape(phaseText)}</dd></div>
    <div><dt>排队消息</dt><dd>${rt ? (Number(rt.pendingRequests) || 0) + ' 条' : '—'}</dd></div>
    <div><dt>当前阶段</dt><dd>${escape(stageText + (stageElapsed ? ' · ' + stageElapsed : ''))}</dd></div>
  </dl></section>${scenesSection}`
}

function mobileServer({ agentUrl, agentToken, passphrase, identities, identitiesFile, sessionSecret, origin, previousOrigin, legacy = false, tls, releaseDir = process.env.FAMILA_MOBILE_RELEASE_DIR || '/srv/famila/mobile-releases' }) {
  const hasFile = Boolean(identitiesFile && existsSync(identitiesFile))
  const hasStaticIdentities = Array.isArray(identities) && identities.length > 0
  if (!agentToken || !origin || !agentUrl) throw Error('Configure mobile origin, agent URL and agent token')
  if (!hasFile && !hasStaticIdentities && (!passphrase || passphrase.length < 16)) {
    throw Error('Configure identitiesFile, identities, or a mobile passphrase of at least 16 characters')
  }
  const app = Fastify({ https: tls, bodyLimit: 96 * 1024 })
  app.addContentTypeParser('image/jpeg', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
  app.addContentTypeParser(/^audio\//i, { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
  const allowedOrigins = new Set([origin])
  if (previousOrigin) allowedOrigins.add(previousOrigin)

  let loadedMtime = -1
  let registry = { list: [], byId: new Map() }
  let activeSecret = sessionSecret || passphrase || ''
  function loadRegistry() {
    if (identitiesFile && existsSync(identitiesFile)) {
      const mtime = statSync(identitiesFile).mtimeMs
      if (mtime !== loadedMtime) {
        const parsed = JSON.parse(readFileSync(identitiesFile, 'utf8'))
        registry = normalizeIdentityList(Array.isArray(parsed) ? parsed : parsed.users)
        if (!sessionSecret && typeof parsed.sessionSecret === 'string' && parsed.sessionSecret.length >= 16) {
          activeSecret = parsed.sessionSecret
        }
        loadedMtime = mtime
      }
      return registry
    }
    if (hasStaticIdentities) {
      if (!registry.list.length) registry = normalizeIdentityList(identities)
      return registry
    }
    if (!registry.list.length) {
      registry = normalizeIdentityList([{ userId: 'yz', role: 'owner', label: 'YZ（主人）', code: passphrase }])
    }
    return registry
  }
  loadRegistry()
  if (!registry.list.length) throw Error('No valid mobile access identities configured')
  const sessionKey = createHash('sha256').update('famila-mobile-session:v2:' + (activeSecret || registry.list.map(i => i.codeHash).join(':'))).digest()
  const revoked = new Map()
  const legacyTtl = 7 * 86400000
  const cookieMaxAgeSec = 400 * 86400 // 400 days (RFC 6265bis browser max), refreshed on page visits
  let failures = 0, resetAt = 0
  const upstream = (path, options = {}, identity) => {
    const headers = {
      authorization: 'Bearer ' + agentToken,
      ...(options.method==='DELETE'?{}:{'content-type':'application/json'}),
      ...(identity ? { 'x-famila-proxy': 'mobile-multiuser', 'x-famila-user': identity.userId, 'x-famila-role': identity.role } : {}),
      ...(options.headers || {}),
    }
    return fetch(new URL(path, agentUrl), { ...options, redirect: 'error', headers })
  }

  function signSession(payload) {
    return createHmac('sha256', sessionKey).update(payload).digest('hex')
  }

  function buildSessionCookie(entry, nonce = randomBytes(16).toString('hex')) {
    const payload = `v2.0.${nonce}.${entry.userId}.${entry.role}.${entry.ver}`
    const token = `${payload}.${signSession(payload)}`
    return 'famila_session=' + token + `; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${cookieMaxAgeSec}`
  }

  function parseSession(cookieHeader) {
    const empty = { expiry: 0, nonce: null, identity: null, entry: null }
    const match = /(?:^|; *)famila_session=v2\.(\d+)\.([a-f0-9]{32})\.([a-z0-9][a-z0-9_-]{0,31})\.(owner|tester)\.([a-f0-9]{8})\.([a-f0-9]{64})(?:;|$)/.exec(cookieHeader || '')
    if (!match) return empty
    const expiry = Number(match[1])
    const nonce = match[2]
    const userId = match[3]
    const role = match[4]
    const ver = match[5]
    const actual = match[6]
    const now = Date.now()
    const isPermanent = expiry === 0
    if (!isPermanent && (!Number.isSafeInteger(expiry) || expiry <= now || expiry > now + legacyTtl + 60000)) return empty
    const revokedUntil = revoked.get(nonce)
    if (revokedUntil) {
      if (revokedUntil > now) return empty
      revoked.delete(nonce)
    }
    const payload = `v2.${expiry}.${nonce}.${userId}.${role}.${ver}`
    const expected = signSession(payload)
    if (!timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))) return empty
    const reg = loadRegistry()
    const found = reg.byId.get(userId)
    if (!found || found.role !== role || found.ver !== ver) return empty
    return { expiry, nonce, entry: found, identity: { userId: found.userId, role: found.role, label: found.label } }
  }

  app.addHook('onRequest', async (req, res) => {
    res.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'self'; connect-src 'self' wss: ws: ipc: http://ipc.localhost https://ipc.localhost; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    const routeEarly = req.routeOptions.url
    const deviceBearer = typeof req.headers.authorization === 'string' && /^Bearer\s+famdev_[a-f0-9]{48}$/i.test(req.headers.authorization.trim())
    const isDeviceDaemon = deviceBearer && !req.headers.cookie && ((req.method === 'GET' && routeEarly === '/api/devices/poll') || (req.method === 'POST' && ['/api/devices/result', '/api/devices/control-result', '/api/devices/live-frame', '/api/devices/codex-sync', '/api/devices/codex-event', '/api/devices/codex-session-result'].includes(routeEarly)))
    if (!isDeviceDaemon && ['POST','DELETE'].includes(req.method) && !allowedOrigins.has(req.headers.origin)) {
      console.warn(`[mobile] rejected ${req.method} ${req.url} origin=${String(req.headers.origin || '(none)')}`)
      return res.code(403).send()
    }
    const session = parseSession(req.headers.cookie)
    req.sessionExpiry = session.expiry
    req.sessionNonce = session.nonce
    req.identity = session.identity
    const route = req.routeOptions.url
    // Upgrade legacy 7-day sessions to permanent and keep browser Max-Age perpetually fresh.
    if (session.identity && session.entry && req.method === 'GET' && (session.expiry !== 0 ? ['/', '/chat', '/dashboard', '/radar', '/chat/sync', '/api/status'].includes(route) : ['/', '/chat', '/dashboard', '/radar'].includes(route))) {
      res.header('Set-Cookie', buildSessionCookie(session.entry, session.nonce))
    }
    // A stale tab cannot perform dashboard actions using a newly switched session.
    const expected = req.headers['x-dashboard-user']
    if (expected && expected !== req.identity?.userId) return res.code(401).send()
    if ((route === '/radar' || route === '/radar/') && !req.identity) {
      return res.redirect('/')
    }
    if ((route === '/' || route === '/chat') && !req.identity) {
      const body = `<main class="login"><div class="login-card"><a class="avatar avatar-lg" href="/dashboard" aria-label="查看管理仪表盘">${AVATAR}</a><h1>Famila</h1><p class="login-hint">输入你的专属身份码或测试码，进入独立对话空间</p><form id="login"><label class="field"><span>访问口令 / 测试码</span><input type="password" required autocomplete="current-password" id="password" placeholder="请输入身份码或测试码"></label><button class="btn-primary">进入对话</button></form><p role="status" id="status"></p><a class="subtle-link" href="/dashboard">查看服务状态</a></div></main>`
      return sendHtml(req, res, 401, layout(body, '<script src="' + assetUrl('chat.js') + '" defer></script>', 'page-login'))
    }
    if (!isDeviceDaemon && !['/dashboard', '/session', '/theme.js', '/chat.js', '/chat.css', '/updates/desktop/latest.json', '/updates/desktop/:target/latest.json', '/updates/:platform', '/updates/packages/:name'].includes(route) && !req.identity) return res.code(401).send()
  })
  app.addHook('onResponse', async (req, res) => {
    if (['POST', 'DELETE'].includes(req.method) && res.statusCode >= 400) {
      console.warn(`[mobile] ${req.method} ${req.url} -> ${res.statusCode}`)
    }
  })

  require('./releases.cjs').releaseRoutes(app, releaseDir)
  app.get('/dashboard.css', serveStaticAsset('dashboard.css', true))
  app.get('/dashboard.js', serveStaticAsset('dashboard.js', true))
  app.get('/attendance.js', serveStaticAsset('attendance.js', true))
  app.get('/persona.js', serveStaticAsset('persona.js', true))
  app.get('/devices.js', serveStaticAsset('devices.js', true))
  app.get('/pet.css', serveStaticAsset('pet.css', true))
  app.get('/pet.js', serveStaticAsset('pet.js', true))
  app.get('/quick.css', serveStaticAsset('quick.css', true))
  app.get('/quick.js', serveStaticAsset('quick.js', true))
  app.get('/pet-sprites.png', serveStaticAsset('pet-sprites.png', true))
  app.get('/pet-halo.png', serveStaticAsset('pet-halo.png', true))
  app.get('/pet-emotes.png', serveStaticAsset('pet-emotes.png', true))
  app.get('/theme.js', serveStaticAsset('theme.js', false))
  app.get('/chat.css', serveStaticAsset('chat.css', false))
  app.get('/chat.js', serveStaticAsset('chat.js', false))

  app.post('/session', async (req, res) => {
    if (Date.now() >= resetAt) { failures = 0; resetAt = Date.now() + 60000 }
    if (failures >= 10) return res.code(429).send()
    const rawCode = typeof req.body?.password === 'string' ? req.body.password.trim() : ''
    let matched = null
    if (rawCode) {
      const candidate = digest(rawCode)
      const reg = loadRegistry()
      for (const entry of reg.list) {
        if (timingSafeEqual(candidate, Buffer.from(entry.codeHash, 'hex'))) {
          matched = entry
          break
        }
      }
    }
    if (!matched) {
      failures++
      return res.code(401).send()
    }
    const now = Date.now()
    for (const [nonce, expiry] of revoked) if (expiry <= now) revoked.delete(nonce)
    return res.header('Set-Cookie', buildSessionCookie(matched)).code(204).send()
  })

  app.post('/logout', async (req, res) => {
    if (req.sessionNonce) {
      revoked.set(req.sessionNonce, req.sessionExpiry > 0 ? req.sessionExpiry : Number.MAX_SAFE_INTEGER)
      while (revoked.size > 2000) {
        const oldest = revoked.keys().next().value
        if (!oldest) break
        revoked.delete(oldest)
      }
    }
    return res.header('Set-Cookie', 'famila_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0').code(204).send()
  })

  async function loadSnapshot(identity) {
    const response = await upstream(legacy ? '/history' : '/chat/snapshot', { signal: AbortSignal.timeout(15000) }, identity)
    if (!response.ok) throw Error('Agent history unavailable')
    const data = await response.json()
    if (!legacy) return data
    const messages = data.messages.map(m => ({ id: m.requestId, role: 'user', content: m.text, created: m.created }))
    for (const m of data.replies) messages.push({ id: digest(JSON.stringify([m.eventId, m.created, m.content])).toString('hex'), role: 'assistant', content: m.content, created: m.created })
    return { cursor: 0, messages: messages.sort((a, b) => a.created - b.created).slice(-80) }
  }

  async function collectStatus(authenticated, identity) {
    const checks = [
      upstream('/health', { headers: authenticated ? {} : { 'x-famila-health-scope': 'public' }, signal: AbortSignal.timeout(2500) }, authenticated ? identity : undefined).then(async response => {
        if (!response.ok) {
          await response.body?.cancel()
          if (identity?.role === 'tester' && [403, 503].includes(response.status)) {
            return { unavailable: '核心服务暂时无法为当前测试账号提供隔离会话' }
          }
          return null
        }
        return response.json()
      }),
      readFile(join(releaseDir, 'android.json'), 'utf8').then(JSON.parse),
    ]
    let scenesCheck = null
    if (authenticated && !legacy) {
      checks.push(upstream('/tasks', { signal: AbortSignal.timeout(2500) }, identity).then(async response => {
        if (!response.ok) { await response.body?.cancel(); return null }
        const data = await response.json()
        return Array.isArray(data?.tasks) ? data.tasks : null
      }))
      if (identity?.role === 'owner') {
        scenesCheck = upstream('/scenes/recent?limit=3', { signal: AbortSignal.timeout(2500) }, identity).then(async response => {
          if (!response.ok) { await response.body?.cancel(); return null }
          const data = await response.json()
          return Array.isArray(data?.scenes) ? data.scenes : null
        })
        checks.push(scenesCheck)
      }
    }
    const settled = await Promise.allSettled(checks)
    const [healthRes, releaseRes, tasksRes, scenesRes] = settled
    const health = healthRes.status === 'fulfilled' ? healthRes.value : null
    const build = releaseRes.status === 'fulfilled' && Number.isSafeInteger(releaseRes.value?.build) ? releaseRes.value.build : null
    const result = {
      checkedAt: Date.now(),
      mobileOnline: true,
      agentOnline: health?.accepting === true,
      ...(health?.unavailable ? { message: health.unavailable } : {}),
      androidBuild: build,
      authenticated,
      identity: authenticated && identity ? identity : null,
    }
    if (authenticated) {
      const pool = health?.eventPool
      const modelPool = health?.modelPool
      const isOwner = identity?.role === 'owner'
      const primaryProvider = Array.isArray(modelPool?.providers) ? modelPool.providers[0] : null
      const activeProvider = Array.isArray(modelPool?.providers)
        ? modelPool.providers.find(p => p.id === modelPool.activeProviderId) || modelPool.providers[0]
        : null
      const onBackup = Boolean(primaryProvider && activeProvider && activeProvider.id !== primaryProvider.id)
      result.runtime = health && !health.unavailable ? {
        pendingRequests: Number(health.pendingRequests) || 0,
        sceneActionsEnabled: Boolean(health.sceneActionsEnabled),
        phase: pool?.phase || (health.accepting ? ((Number(health.pendingRequests) > 0 || Number(health.pendingTurns) > 0) ? 'processing' : 'idle') : 'offline'),
        activeBatchId: pool?.activeBatchId || null,
        progress: pool?.progress || null,
        lastReceipt: pool?.lastReceipt || null,
        activeModel: modelPool?.activeModel || null,
        activeProviderLabel: activeProvider?.label || null,
        ...(isOwner ? {
          primaryModel: primaryProvider?.model || null,
          primaryHealthy: primaryProvider ? Boolean(primaryProvider.healthy) : true,
          onBackup,
          failoverCount: Number(modelPool?.failoverCount) || 0,
        } : {}),
      } : null
      if (isOwner && health?.incidents) {
        result.incidents = health.incidents
      }
      result.tasks = tasksRes && tasksRes.status === 'fulfilled' ? tasksRes.value : null
      if (isOwner) {
        result.scenes = scenesRes && scenesRes.status === 'fulfilled' ? scenesRes.value : null
      }
    }
    return result
  }

  if (legacy) app.get('/recent', req => loadSnapshot(req.identity))
  app.get('/chat/sync', async (req, res) => {
    try { return await loadSnapshot(req.identity) }
    catch { return res.code(503).send({ error: 'Agent history unavailable' }) }
  })
  app.get('/api/dashboard', async req => {
    const status = await collectStatus(true, req.identity)
    return { state: dashboardState(status), details: renderDashboardDetails(status) }
  })
  app.get('/api/dashboard/metrics', async (req, res) => {
    if (legacy) return res.code(503).send()
    try {
      const upstreamResult = await upstream('/dashboard/metrics', { signal: AbortSignal.timeout(8000) }, req.identity)
      if (!upstreamResult.ok) {
        await upstreamResult.body?.cancel()
        return res.code(upstreamResult.status).send()
      }
      const metrics = await upstreamResult.json()
      if (req.identity.role !== 'owner') {
        delete metrics.budgetMicro
        for (const period of [metrics.today, metrics.week]) {
          delete period.cost
          delete period.scopes
        }
      }
      return metrics
    } catch { return res.code(503).send() }
  })
  app.post('/api/dashboard/budget', async (req, res) => {
    if (req.identity?.role !== 'owner' || req.identity.userId !== 'yz') return res.code(403).send({ error: 'Forbidden' })
    if (legacy) return res.code(503).send({ error: 'Budget control unavailable' })
    const raw = req.body?.dailyCny
    const dailyCny = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
    if (!Number.isFinite(dailyCny) || dailyCny < 0 || dailyCny > 100000) {
      return res.code(400).send({ error: '请输入 0 到 100000 之间的有效金额' })
    }
    const normalized = Math.round(dailyCny * 100) / 100
    try {
      const response = await upstream('/workbench/controls', {
        method: 'PATCH',
        body: JSON.stringify({ dailyCny: normalized }),
        signal: AbortSignal.timeout(8000)
      }, req.identity)
      if (!response.ok) {
        const text = await response.text()
        return res.code(response.status).type('application/json').send(text || JSON.stringify({ error: '预算更新失败' }))
      }
      const data = await response.json()
      const saved = Number.isFinite(Number(data?.dailyCny)) ? Number(data.dailyCny) : normalized
      return res.header('Cache-Control', 'private, no-store').send({
        dailyCny: saved,
        budgetMicro: Math.round(saved * 1000000)
      })
    } catch {
      return res.code(503).send({ error: '预算服务暂不可用' })
    }
  })
  app.get('/api/status', async req => collectStatus(true, req.identity))
  app.post('/api/incidents/ack', async (req, res) => {
    if (req.identity?.role !== 'owner') return res.code(403).send({ error: 'Forbidden' })
    const response = await upstream('/incidents/ack', { method: 'POST', body: '{}', signal: AbortSignal.timeout(5000) }, req.identity)
    const text = await response.text()
    return res.code(response.ok ? 200 : response.status).type('application/json').send(text || '{}')
  })
  app.post('/api/tasks/:id/reannounce', async (req, res) => {
    const taskId = String(req.params.id || '').trim()
    if (!taskId || taskId.length > 128) return res.code(400).send({ error: 'Invalid task id' })
    const response = await upstream('/tasks/' + encodeURIComponent(taskId) + '/reannounce', { method: 'POST', body: '{}', signal: AbortSignal.timeout(8000) }, req.identity)
    const text = await response.text()
    return res.code(response.ok ? 200 : response.status).type('application/json').send(text || '{}')
  })
  app.post('/api/messages/:id/dismiss', async (req, res) => {
    const msgId = String(req.params.id || '').trim()
    if (!msgId || msgId.length > 128) return res.code(400).send({ error: 'Invalid message id' })
    const response = await upstream('/messages/' + encodeURIComponent(msgId) + '/resolve-failed', {
      method: 'POST',
      body: JSON.stringify({ resolution: 'dismissed' }),
      signal: AbortSignal.timeout(8000)
    }, req.identity)
    const text = await response.text()
    return res.code(response.ok ? 200 : response.status).type('application/json').send(text || '{}')
  })

  async function renderChatPage(req, res) {
    let snapshot = null
    let unavailable = false
    try { snapshot = await loadSnapshot(req.identity) }
    catch { unavailable = true; snapshot = { cursor: 0, messages: [] } }
    const isOwner = req.identity?.role === 'owner'
    const messages = snapshot.messages.map(m => {
      const created = Number(m.created) || 0
      const clock = formatClock(created)
      const isMe = m.role === 'user'
      const msgStatus = isMe && typeof m.status === 'string' ? m.status : ''
      const metaAttr = (!isMe || (isOwner && m.meta?.sticker)) && m.meta && (isOwner || m.meta.documents?.length) ? ' data-meta="' + escape(JSON.stringify(isOwner ? m.meta : {documents:m.meta.documents})) + '"' : ''
      const attachmentsAttr = isMe && m.attachments?.length ? ' data-attachments="' + escape(JSON.stringify(m.attachments)) + '"' : ''
      const meMark = !isMe ? '' : (msgStatus === 'failed' ? '<span class="msg-unhandled-tag">未处理</span>' : ICON_CHECK)
      return '<li class="msg ' + (isMe ? 'me' : 'famila') + (msgStatus === 'failed' ? ' is-failed' : '') + '" data-id="' + escape(m.id) + '" data-created="' + created + '"' + (msgStatus ? ' data-status="' + escape(msgStatus) + '"' : '') + metaAttr + attachmentsAttr + '><div class="bubble"><div class="msg-text">' + escape(m.content) + '</div><span class="msg-meta">' + (clock ? '<time>' + clock + '</time>' : '') + meMark + '</span></div></li>'
    }).join('')
    const offlineNotice = unavailable
      ? '<li class="system-notice" id="offline-notice"><strong>Agent 服务当前不可用</strong><span>后端主程序可能处于离线或重启状态，点击上方头像可查看服务详情。</span><a href="/">重新连接</a></li>'
      : ''
    const avatarVersion = Number(snapshot.avatarUpdatedAt) || 0
    const avatarClass = avatarVersion > 0 ? ' has-custom-avatar' : ''
    const avatarInner = avatarVersion > 0
      ? `<img class="famila-avatar-img" src="/api/avatar?v=${avatarVersion}" alt="Famila">`
      : AVATAR
    const emptyState = !unavailable && !snapshot.messages.length
      ? `<li class="empty-stage" id="empty-state"><div class="empty-orb${avatarClass}" aria-hidden="true">${avatarInner}</div><h2 id="empty-greeting">你好，今天想聊点什么？</h2><p class="empty-sub">想聊点什么？也可以发张照片，或让我帮你查资料。</p><div class="empty-chips"><button type="button" class="starter-chip" data-prompt="今天有什么值得关注的动向？">聊聊今日动向</button><button type="button" class="starter-chip" data-prompt="帮我查一下最近一个值得深挖的话题，整理要点给我。">派后台查资料</button><button type="button" class="starter-chip" data-prompt="我最近想理一理手头的计划，陪我一起梳理一下？">一起梳理计划</button></div></li>`
      : ''
    const navItems = [
      { href: '/', label: '对话', active: true, icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' },
      { href: '/dashboard', label: '仪表盘', icon: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>' },
      { href: '/dashboard#memory', label: '关键记忆', icon: '<path d="M12 2a7 7 0 0 0-7 7c0 2.7 1.5 5 3.8 6.2L9 20h6l.2-4.8A7 7 0 0 0 12 2z"/><path d="M9.5 22h5"/>' },
      ...(isOwner ? [
        { href: '/dashboard#persona', label: '人物设定卡', icon: '<circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/>' },
        { href: '/dashboard#devices', label: '远端设备', icon: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>' },
        { href: '/dashboard#attendance', label: '工时与加班', icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>' },
        { href: '/radar', label: 'A股雷达', icon: '<path d="M3 3v18h18"/><path d="m7 14 4-4 3 3 6-7"/>' },
      ] : []),
      { href: '/dashboard#tasks', label: '任务与交付', icon: '<path d="m4 7 2 2 4-4M13 7h7M4 17l2 2 4-4M13 17h7"/>' },
      { href: '/dashboard#settings', label: '设置', icon: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>' }
    ]
    const navLinksHtml = navItems.map((it) =>
      `<a class="sidebar-link${it.active ? ' is-active' : ''}" href="${it.href}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${it.icon}</svg><span>${it.label}</span></a>`
    ).join('')
    const sidebarNav = `<aside id="desktop-sidebar" class="desktop-sidebar" aria-label="工作区导航"><div class="sidebar-head"><a class="sidebar-brand" href="/dashboard"><div class="avatar avatar-sm${avatarClass}" aria-hidden="true">${avatarInner}<span class="presence-dot ${unavailable ? 'offline' : 'online'}" id="sidebar-presence-dot"></span></div><div class="sidebar-brand-text"><strong>Famila</strong><span id="sidebar-activity" class="activity ${unavailable ? 'offline' : ''}">${unavailable ? '暂不可用' : '在线'}</span></div></a></div><nav class="sidebar-nav" aria-label="主要视图">${navLinksHtml}</nav><section class="sidebar-section" aria-label="后台任务速览"><div class="sidebar-section-head"><span>后台任务</span><a href="/dashboard#tasks">全部</a></div><div id="sidebar-task-body" class="sidebar-task-body"><p class="sidebar-task-empty">当前没有进行中的任务</p></div></section><div class="sidebar-bottom"><button type="button" id="theme-toggle-btn" class="sidebar-theme-btn" aria-label="切换浅色或深色外观"><span class="theme-btn-icon" aria-hidden="true"></span><span id="theme-toggle-label">外观</span></button><div class="sidebar-foot" id="sidebar-foot"></div></div></aside>`
    const sidebarToggleBtn = `<button type="button" id="sidebar-toggle" class="sidebar-toggle" aria-label="收起或展开侧边栏" title="收起 / 展开侧边栏"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg></button>`
    const body = `<div class="chat-shell">${sidebarNav}<div class="chat-main"><header class="top-bar chat-header"><div class="header-left">${sidebarToggleBtn}<a class="contact-head" href="/dashboard" aria-label="进入管理仪表盘"><div class="avatar avatar-sm${avatarClass}" aria-hidden="true">${avatarInner}<span class="presence-dot ${unavailable ? 'offline' : 'online'}" id="presence-dot"></span></div><div class="chat-title"><span class="contact-name"><h1>Famila</h1>${ICON_CHEVRON}</span><span id="activity" class="activity ${unavailable ? 'offline' : ''}" role="status">${unavailable ? '暂不可用 · 点此查看' : '在线'}</span></div></a></div><div class="header-right"><span id="status" class="conn-pill" role="status"></span><button type="button" id="task-pill" class="task-pill ${unavailable ? 'offline' : 'idle'}" aria-expanded="false" aria-controls="task-drawer"><span class="task-pill-dot" aria-hidden="true"></span><span id="task-pill-text">${unavailable ? '离线' : '任务'}</span></button></div></header><div id="owner-alert" class="owner-alert" hidden role="status"><span id="owner-alert-text"></span><a class="owner-alert-link" href="/dashboard#system">查看</a><button type="button" id="owner-alert-close" class="owner-alert-close" aria-label="关闭提醒">×</button></div><section id="task-drawer" class="task-drawer" hidden aria-label="后台任务实时状态"><div class="task-drawer-head"><strong id="task-drawer-title">后台任务</strong><a class="task-drawer-link" href="/dashboard#tasks">任务与交付 →</a></div><div id="task-drawer-body" class="task-drawer-body"><p class="task-drawer-empty">目前没有进行中的任务。</p></div></section><div class="chat-stage"><ol id="messages" data-user-id="${escape(req.identity.userId)}" data-role="${escape(req.identity.role)}" data-avatar-v="${avatarVersion}" aria-label="对话" data-legacy="${legacy}" data-cursor="${Number(snapshot.cursor)}">${offlineNotice}${emptyState}${messages}<li id="thinking-indicator" class="thinking-bar" hidden aria-live="polite"><span class="thinking-pill"><span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><span id="thinking-text">法弥拉正在思考…</span></span></li></ol><button type="button" id="jump-bottom" class="jump-bottom" hidden aria-label="回到底部">${ICON_DOWN}<span class="jump-dot" id="jump-dot" hidden></span></button><div id="toast" class="toast" role="status" hidden></div></div><div id="msg-menu-backdrop" class="msg-menu-backdrop" hidden></div><div id="msg-menu" class="msg-menu" hidden role="menu" aria-label="消息操作"></div><div id="select-modal" class="select-modal" hidden role="dialog" aria-modal="true" aria-label="自由选词"><div class="select-sheet"><div class="select-head"><strong>自由选词</strong><button type="button" id="select-close" class="select-close" aria-label="关闭">完成</button></div><div id="select-body" class="select-body selectable-text"></div></div></div>${isOwner?'<section id="sticker-drawer" hidden><header><strong id="sticker-count">我的表情包</strong><button id="sticker-upload" type="button">上传</button><button id="sticker-manage" type="button">管理</button></header><div id="sticker-grid"></div><input id="sticker-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden></section>':''}<div id="image-tray"></div><input id="image-picker" data-limit="${Number(process.env.FAMILA_MEDIA_PER_MESSAGE)||4}" data-bytes="${Number(process.env.FAMILA_MEDIA_UPLOAD_BYTES)||10485760}" type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden>${QUICK_MENU}<form id="compose" class="composer"><div id="quote-bar" class="quote-bar" hidden><span id="quote-text" class="quote-text"></span><button type="button" id="quote-clear" class="quote-clear" aria-label="取消引用">×</button></div><div id="voice-bar" class="voice-bar" hidden aria-live="polite"><span class="voice-rec-dot" aria-hidden="true"></span><span id="voice-status" class="voice-status">正在聆听</span><span id="voice-waves" class="voice-waves" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span><span id="voice-timer" class="voice-timer">0:00</span><button type="button" id="voice-cancel" class="voice-ctrl-btn is-cancel">取消</button><button type="button" id="voice-done" class="voice-ctrl-btn is-done">完成转写</button></div><div class="composer-capsule"><button type="button" id="quick-btn" class="plus-btn" aria-label="更多操作" aria-expanded="false" aria-controls="quick-menu">${ICON_PLUS}</button>${isOwner?'<button type="button" id="sticker-open" class="plus-btn sticker-open-btn" aria-label="我的表情包" aria-expanded="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1 1.4 2.2 2 3.5 2s2.5-.6 3.5-2"/><circle cx="9.2" cy="10" r=".9" fill="currentColor" stroke="none"/><circle cx="14.8" cy="10" r=".9" fill="currentColor" stroke="none"/></svg></button>':''}<textarea id="text" rows="1" maxlength="16000" aria-label="消息" placeholder="发消息给 Famila…" required></textarea><button type="button" id="voice-btn" class="plus-btn voice-btn" aria-label="语音输入" title="语音输入 (Alt+V)">${ICON_MIC}</button><button type="submit" class="send-btn" aria-label="发送">${ICON_SEND}</button></div></form></div></div>`
    return sendHtml(req, res, 200, layout(body, '<script src="' + assetUrl('chat.js') + '" defer></script>', 'page-chat'))
  }

  app.get('/', renderChatPage)
  app.get('/chat', renderChatPage)

  app.get('/pet', async (req, res) => {
    let cursor = 0
    let avatarVer = 0
    try {
      const snap = await loadSnapshot(req.identity)
      cursor = Number(snap?.cursor) || 0
      avatarVer = Number(snap?.avatarUpdatedAt) || 0
    } catch {}
    const avatarSrc = avatarVer > 0 ? `/api/avatar?v=${avatarVer}` : '/api/avatar'
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Famila 桌宠</title><script src="${assetUrl('theme.js')}"></script><link rel="stylesheet" href="${assetUrl('pet.css')}"></head><body>
      <div id="pet-root" class="pet-root" data-cursor="${cursor}">
        <div id="pet-bubble" class="pet-bubble" hidden role="status">
          <div id="pet-bubble-text" class="pet-bubble-text"></div>
        </div>
        <div id="pet-menu" class="pet-menu" hidden role="menu" aria-label="桌宠菜单">
          <button type="button" id="pet-menu-stroll" class="pet-menu-btn">✓ 沿任务栏散步</button>
          <button type="button" id="pet-menu-form" class="pet-menu-btn">形态：像素小人 ›</button>
          <div class="pet-menu-sep"></div>
          <button type="button" id="pet-menu-quick" class="pet-menu-btn">快捷输入 (Alt+·)</button>
          <button type="button" id="pet-menu-main" class="pet-menu-btn">打开主窗口</button>
          <div class="pet-menu-sep"></div>
          <button type="button" id="pet-menu-close" class="pet-menu-btn is-danger">收起桌宠</button>
        </div>
        <div id="pet-body" class="pet-body" data-form="pixel" data-state="idle" title="单击快捷输入 · 双击主窗口 · 头顶轻划摸头 · 右键菜单">
          <div id="pet-emote" class="pet-emote" hidden aria-hidden="true"></div>
          <div id="pet-pixel-stage" class="pet-pixel-stage">
            <div id="pet-pixel-halo" class="pet-pixel-halo" aria-hidden="true"></div>
            <div id="pet-pixel-sprite" class="pet-pixel-sprite" aria-label="Famila"></div>
          </div>
          <div class="pet-portrait-wrap">
            <img id="pet-portrait-img" class="pet-portrait-img${avatarVer > 0 ? '' : ' is-round'}" src="${avatarSrc}" alt="Famila">
            <div id="pet-portrait-fallback" class="pet-portrait-fallback" hidden>${AVATAR}</div>
          </div>
          <div class="pet-geo-wrap" aria-hidden="true">
            <svg class="pet-geo-svg" viewBox="0 0 100 100">
              <defs>
                <linearGradient id="petGeoCore" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stop-color="#3b82f6"/>
                  <stop offset="100%" stop-color="#1d4ed8"/>
                </linearGradient>
              </defs>
              <circle class="pet-geo-ring-outer" cx="50" cy="50" r="44" fill="none" stroke="currentColor" stroke-opacity="0.24" stroke-width="1.4" stroke-dasharray="14 8 4 8"/>
              <circle class="pet-geo-ring-inner" cx="50" cy="50" r="32" fill="none" stroke="var(--pet-accent)" stroke-opacity="0.55" stroke-width="1.5" stroke-dasharray="28 14"/>
              <polygon points="50,22 74,50 50,78 26,50" fill="url(#petGeoCore)"/>
              <polygon points="50,28 67,50 50,72 33,50" fill="none" stroke="rgba(255,255,255,0.65)" stroke-width="1.2"/>
              <circle cx="50" cy="50" r="4.5" fill="#ffffff"/>
            </svg>
          </div>
        </div>
      </div>
      <script src="${assetUrl('pet.js')}" defer></script>
    </body></html>`
    return sendHtml(req, res, 200, html)
  })

  app.get('/quick', async (req, res) => {
    let cursor = 0
    let avatarVer = 0
    try {
      const snap = await loadSnapshot(req.identity)
      cursor = Number(snap?.cursor) || 0
      avatarVer = Number(snap?.avatarUpdatedAt) || 0
    } catch {}
    const avatarSrc = avatarVer > 0 ? `/api/avatar?v=${avatarVer}` : '/api/avatar'
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Famila 快捷输入</title><script src="${assetUrl('theme.js')}"></script><link rel="stylesheet" href="${assetUrl('quick.css')}"></head><body>
      <div id="quick-root" class="quick-shell" data-cursor="${cursor}">
        <div id="quick-card" class="quick-card">
          <form id="quick-form" class="quick-bar">
            <div id="quick-avatar-wrap" class="quick-avatar-wrap" title="拖拽可微调位置">
              <img id="quick-avatar-img" class="quick-avatar-img" src="${avatarSrc}" alt="Famila">
              <div id="quick-avatar-fallback" class="quick-avatar-fallback" hidden>${AVATAR}</div>
              <span id="quick-dot" class="quick-dot"></span>
            </div>
            <textarea id="quick-input" class="quick-input" rows="1" maxlength="8000" placeholder="问 Famila 点什么…（Enter 发送 · Ctrl+V 贴图 · Esc 收起）"></textarea>
            <div class="quick-actions">
              <button type="button" id="quick-shot-btn" class="q-btn" title="截当前屏发给 Famila"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/></svg></button>
              <button type="button" id="quick-voice-btn" class="q-btn" title="语音输入">${ICON_MIC}</button>
              <button type="button" id="quick-pin-btn" class="q-btn" title="图钉锁定"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4H7v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z"/></svg></button>
              <button type="button" id="quick-main-btn" class="q-btn" title="打开完整主窗口"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg></button>
              <button type="submit" id="quick-send-btn" class="q-btn is-send" disabled aria-label="发送">${ICON_SEND}</button>
            </div>
          </form>
          <div id="quick-attach-bar" class="quick-attach-bar" hidden></div>
          <section id="quick-body" class="quick-body" hidden aria-label="实时对话">
            <div id="quick-feed" class="quick-feed">
              <div id="quick-thinking" class="q-thinking" hidden>
                <span class="q-dots"><i></i><i></i><i></i></span>
                <span>法弥拉正在思考…</span>
              </div>
            </div>
          </section>
          <footer class="quick-foot">
            <span id="quick-foot-hint" class="quick-foot-left">Alt+· 呼出/收起 · Esc 或点击外部收起 · 点图钉可锁定</span>
            <span class="quick-foot-right">
              <button type="button" id="quick-clear-btn" class="q-link-btn" hidden>清空预览</button>
            </span>
          </footer>
        </div>
      </div>
      <div id="quick-toast" class="quick-toast" role="status" hidden></div>
      <script src="${assetUrl('quick.js')}" defer></script>
    </body></html>`
    return sendHtml(req, res, 200, html)
  })

  app.get('/dashboard', async (req, res) => {
    const authenticated = Boolean(req.identity)
    const status = await collectStatus(authenticated, req.identity)
    const time = formatClockFull(status.checkedAt)
    const manualUpdate = (req.headers['user-agent'] || '').split(' ').includes('FamilaAndroid/ManualUpdate')
    const update = manualUpdate ? '<a class="action-link" href="/updates/check">检查更新</a>' : ''
    if (!authenticated) {
      const body = `<header class="top-bar dash-bar"><a href="/" class="back-btn">对话</a><h1>服务状态</h1><a href="/dashboard">刷新</a></header>
        <main class="dashboard"><section class="card"><dl>
          <div><dt>移动服务</dt><dd>在线</dd></div><div><dt>Famila</dt><dd>${status.agentOnline ? '在线' : '暂不可用'}</dd></div>
          <div><dt>Android 最新构建</dt><dd>${status.androidBuild ?? '—'}</dd></div>
        </dl>${update}</section><a class="btn-link" href="/">登录</a><p class="checked">北京时间 ${time} 更新</p></main>`
      return sendHtml(req, res, 200, layout(body, '', 'page-dashboard'))
    }
    const body = `<main id="dashboard" data-user-id="${escape(req.identity.userId)}" data-state="${escape(JSON.stringify(dashboardState(status)))}">
      <div id="board-screen"><nav class="fm-nav"><a href="/">对话</a><b>仪表盘</b><a href="/dashboard">刷新</a></nav></div>
      <template id="board-details">${renderDashboardDetails(status)}</template>
      <template id="board-update">${update}</template>
      <div id="toast" class="toast" role="status" hidden></div>
    </main>`
    const scripts = ['chat.js', 'memory.js', 'attendance.js', 'persona.js', 'devices.js', 'dashboard.js'].map(f => '<script src="' + assetUrl(f) + '" defer></script>').join('')
    return sendHtml(req, res, 200, layout(body, scripts, 'page-overview'))
  })

  app.addContentTypeParser('application/octet-stream',{parseAs:'buffer'},(_req,body,done)=>done(null,body))
  async function stickerProxy(req,res) {
    if(req.identity?.role!=='owner' || req.identity.userId!=='yz')return res.code(403).send()
    const path=req.routeOptions.url.slice(4).replace(':id',encodeURIComponent(req.params.id || ''))
    const opts={method:req.method}
    if(req.method==='POST'){
      if(!Buffer.isBuffer(req.body))return res.code(415).send()
      opts.headers={'content-type':'application/octet-stream'}
      opts.body=req.body
    }
    const r=await upstream(path+(req.query.thumb==='1'?'?thumb=1':''),opts,req.identity)
    res.code(r.status)
    if(r.status===204)return res.send()
    if(r.ok && req.method==='GET' && req.params.id)return res.header('Cache-Control','private, max-age=3600').type('image/webp').send(Buffer.from(await r.arrayBuffer()))
    return res.type('application/json').send(await r.text())
  }
  for(const lib of ['owner','mind']){
    app.get('/api/stickers/'+lib,stickerProxy)
    app.get('/api/stickers/'+lib+'/:id',stickerProxy)
  }
  app.post('/api/stickers/owner',{bodyLimit:12*1024**2},stickerProxy)
  app.delete('/api/stickers/owner/:id',stickerProxy)
  app.delete('/api/stickers/mind/:id',stickerProxy)
  app.get('/api/avatar', async (req, res) => {
    if (legacy) return res.code(404).send()
    try {
      const q = req.query?.thumb === '1' ? '?thumb=1' : ''
      const r = await upstream('/avatar' + q, { signal: AbortSignal.timeout(8000) }, req.identity)
      if (!r.ok) { await r.body?.cancel(); return res.code(r.status).send() }
      const mime = r.headers.get('content-type') || 'image/webp'
      const hasVer = typeof req.query?.v === 'string' && /^\d+$/.test(req.query.v)
      return res
        .header('Cache-Control', hasVer ? 'private, max-age=31536000, immutable' : 'private, no-store')
        .type(mime)
        .send(Buffer.from(await r.arrayBuffer()))
    } catch {
      return res.code(503).send()
    }
  })
  app.post('/api/media/upload',{bodyLimit:12*1024**2},async(req,res)=>{
    if(!Buffer.isBuffer(req.body)) return res.code(415).send()
    const r=await upstream('/media/upload',{method:'POST',headers:{'content-type':'application/octet-stream'},body:req.body},req.identity)
    return res.code(r.status).type('application/json').send(await r.text())
  })
  app.post('/api/voice/transcribe', { bodyLimit: 12 * 1024 ** 2 }, async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.code(415).send({ ok: false, error: '需要音频二进制内容' })
    const rawMime = typeof req.headers['x-audio-mime'] === 'string' && req.headers['x-audio-mime'].trim()
      ? req.headers['x-audio-mime'].trim()
      : (typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : 'audio/webm')
    try {
      const r = await upstream('/api/voice/transcribe', {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-audio-mime': rawMime
        },
        body: req.body,
        signal: AbortSignal.timeout(45000)
      }, req.identity)
      return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
    } catch {
      return res.code(503).send({ ok: false, error: '语音转写服务暂不可用，请重试' })
    }
  })
  app.get('/memory',async(req,res)=>res.type('text/html').send(layout(
    '<header class="top-bar dash-bar"><a href="/dashboard" class="back-btn">返回</a><h1>记忆</h1><a href="/memory">刷新</a></header><main class="dashboard" id="memory-page"></main>',
    '<script src="' + assetUrl('memory.js') + '" defer></script>','page-dashboard')))
  app.get('/memory.js', serveStaticAsset('memory.js', true))
  async function memoryProxy(req,res) {
    const {id}=req.params
    const image=req.routeOptions.url==='/api/memory/images/:id'
    if(id && !(image?/^memimg_[a-f0-9]{32}$/:/^c_[a-f0-9]{20}$/).test(id))return res.code(404).send()
    const write=req.method==='POST'
    if(write && req.identity.role!=='owner')return res.code(403).send()
    const path='/api/memory'+(image?'/images/'+id+(req.query.thumb==='1'?'?thumb=1':''):id?'/'+id:'')
    const r=await upstream(path,write?{method:'POST',body:JSON.stringify(req.body)}:{},req.identity)
    res.code(r.status).header('Cache-Control','private, no-store')
    if(image && r.ok)return res.type('image/webp').send(Buffer.from(await r.arrayBuffer()))
    return res.type('application/json').send(await r.text())
  }
  app.get('/api/memory',memoryProxy)
  app.post('/api/memory',memoryProxy)
  app.get('/api/memory/:id',memoryProxy)
  app.get('/api/memory/images/:id',memoryProxy)
  async function attendanceProxy(req, res) {
    if (req.identity?.role !== 'owner' || req.identity.userId !== 'yz') return res.code(403).send({ error: 'Forbidden' })
    if (legacy) return res.code(503).send({ error: 'Attendance unavailable' })
    const route = req.routeOptions.url
    let path = '/api/attendance'
    let method = 'GET'
    let body
    if (route === '/api/attendance') {
      const days = Number(req.query?.days)
      path = '/api/attendance' + (Number.isInteger(days) && days >= 1 && days <= 90 ? '?days=' + days : '')
    } else if (route === '/api/attendance/event') {
      path = '/api/attendance/event'
      method = 'POST'
      body = JSON.stringify(req.body || {})
    } else if (route === '/api/attendance/config') {
      path = '/api/attendance/config'
      method = 'PATCH'
      body = JSON.stringify(req.body || {})
    } else if (route === '/api/attendance/days/:dayKey') {
      const dayKey = String(req.params.dayKey || '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return res.code(400).send({ error: '日期格式无效' })
      path = '/api/attendance/days/' + dayKey
      method = 'PATCH'
      body = JSON.stringify(req.body || {})
    }
    try {
      const r = await upstream(path, method === 'GET' ? { signal: AbortSignal.timeout(8000) } : { method, body, signal: AbortSignal.timeout(8000) }, req.identity)
      return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
    } catch {
      return res.code(503).send({ error: '考勤服务暂不可用' })
    }
  }
  async function devicesProxy(req, res) {
    if (req.identity?.role !== 'owner' || req.identity.userId !== 'yz') return res.code(403).send({ error: 'Forbidden' })
    if (legacy) return res.code(503).send({ error: 'Remote devices unavailable' })
    const route = req.routeOptions.url
    try {
      if (route === '/api/devices' && req.method === 'GET') {
        const r = await upstream('/api/devices', { signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/register' && req.method === 'POST') {
        const r = await upstream('/api/devices/register', { method: 'POST', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/privacy' && req.method === 'POST') {
        const r = await upstream('/api/devices/privacy', { method: 'PATCH', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/:id' && req.method === 'POST') {
        const id = encodeURIComponent(String(req.params.id || ''))
        const r = await upstream('/api/devices/' + id, { method: 'PATCH', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/:id' && req.method === 'DELETE') {
        const id = encodeURIComponent(String(req.params.id || ''))
        const r = await upstream('/api/devices/' + id, { method: 'DELETE', signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/:id/control' && req.method === 'POST') {
        const id = encodeURIComponent(String(req.params.id || ''))
        const r = await upstream('/api/devices/' + id + '/control', { method: 'POST', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(22000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/:id/live/start' && req.method === 'POST') {
        const id = encodeURIComponent(String(req.params.id || ''))
        const r = await upstream('/api/devices/' + id + '/live/start', { method: 'POST', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/:id/live/stop' && req.method === 'POST') {
        const id = encodeURIComponent(String(req.params.id || ''))
        const r = await upstream('/api/devices/' + id + '/live/stop', { method: 'POST', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/:id/live/status' && req.method === 'GET') {
        const id = encodeURIComponent(String(req.params.id || ''))
        const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
        const r = await upstream('/api/devices/' + id + '/live/status' + qs, { signal: AbortSignal.timeout(6000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/notify-update' && req.method === 'POST') {
        const r = await upstream('/api/devices/notify-update', { method: 'POST', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/devices/codex-jobs/:jobId/cancel' && req.method === 'POST') {
        const jobId = encodeURIComponent(String(req.params.jobId || ''))
        const r = await upstream('/api/devices/codex-jobs/' + jobId + '/cancel', { method: 'POST', body: '{}', signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      return res.code(404).send({ error: 'Not found' })
    } catch {
      return res.code(503).send({ error: '远端设备服务暂不可用' })
    }
  }
  app.get('/api/devices', devicesProxy)
  app.post('/api/devices/register', devicesProxy)
  app.post('/api/devices/privacy', devicesProxy)
  app.post('/api/devices/:id', devicesProxy)
  app.delete('/api/devices/:id', devicesProxy)
  app.post('/api/devices/:id/control', devicesProxy)
  app.post('/api/devices/:id/live/start', devicesProxy)
  app.post('/api/devices/:id/live/stop', devicesProxy)
  app.get('/api/devices/:id/live/status', devicesProxy)
  app.post('/api/devices/notify-update', devicesProxy)
  app.post('/api/devices/codex-jobs/:jobId/cancel', devicesProxy)
  app.get('/api/devices/:id/live/stream', async (req, res) => {
    if (req.identity?.role !== 'owner' || req.identity.userId !== 'yz') return res.code(403).send({ error: 'Forbidden' })
    if (legacy) return res.code(503).send({ error: 'Remote devices unavailable' })
    const id = encodeURIComponent(String(req.params.id || ''))
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
    const ctrl = new AbortController()
    req.raw.once('close', () => ctrl.abort())
    try {
      const r = await upstream('/api/devices/' + id + '/live/stream' + qs, { signal: ctrl.signal }, req.identity)
      if (!r.ok || !r.body) {
        await r.body?.cancel()
        return res.code(r.status || 503).send()
      }
      return res
        .header('Content-Type', r.headers.get('content-type') || 'multipart/x-mixed-replace; boundary=familaframe')
        .header('Cache-Control', 'private, no-cache, no-store, no-transform')
        .header('X-Accel-Buffering', 'no')
        .send(Readable.fromWeb(r.body))
    } catch {
      return res.code(503).send()
    }
  })
  app.get('/api/devices/poll', async (req, res) => {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : ''
    if (!/^Bearer\s+famdev_[a-f0-9]{48}$/i.test(auth)) return res.code(401).send({ error: 'Invalid device token' })
    if (legacy) return res.code(503).send({ error: 'Remote devices unavailable' })
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
    const ownerId = { userId: 'yz', role: 'owner' }
    const ctrl = new AbortController()
    req.raw.once('close', () => ctrl.abort())
    try {
      const r = await upstream('/api/devices/poll' + qs, { headers: { 'x-famila-device-token': auth }, signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(32000)]) }, ownerId)
      return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
    } catch {
      return res.code(503).send({ error: 'Device poll unavailable' })
    }
  })
  app.post('/api/devices/result', { bodyLimit: 8 * 1024 ** 2 }, async (req, res) => {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : ''
    if (!/^Bearer\s+famdev_[a-f0-9]{48}$/i.test(auth)) return res.code(401).send({ error: 'Invalid device token' })
    if (legacy) return res.code(503).send({ error: 'Remote devices unavailable' })
    const ownerId = { userId: 'yz', role: 'owner' }
    try {
      const r = await upstream('/api/devices/result', { method: 'POST', headers: { 'x-famila-device-token': auth }, body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(15000) }, ownerId)
      return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
    } catch {
      return res.code(503).send({ error: 'Device result upload failed' })
    }
  })
  app.post('/api/devices/control-result', { bodyLimit: 8 * 1024 ** 2 }, async (req, res) => {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : ''
    if (!/^Bearer\s+famdev_[a-f0-9]{48}$/i.test(auth)) return res.code(401).send({ error: 'Invalid device token' })
    if (legacy) return res.code(503).send({ error: 'Remote devices unavailable' })
    const ownerId = { userId: 'yz', role: 'owner' }
    try {
      const r = await upstream('/api/devices/control-result', { method: 'POST', headers: { 'x-famila-device-token': auth }, body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(15000) }, ownerId)
      return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
    } catch {
      return res.code(503).send({ error: 'Device control result failed' })
    }
  })
  app.post('/api/devices/live-frame', { bodyLimit: 4 * 1024 ** 2 }, async (req, res) => {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : ''
    if (!/^Bearer\s+famdev_[a-f0-9]{48}$/i.test(auth)) return res.code(401).send({ error: 'Invalid device token' })
    if (legacy) return res.code(503).send({ error: 'Remote devices unavailable' })
    const ownerId = { userId: 'yz', role: 'owner' }
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
    const isBuf = Buffer.isBuffer(req.body)
    try {
      const r = await upstream('/api/devices/live-frame' + qs, {
        method: 'POST',
        headers: {
          'x-famila-device-token': auth,
          'content-type': isBuf ? (req.headers['content-type'] || 'image/jpeg') : 'application/octet-stream'
        },
        body: isBuf ? req.body : Buffer.alloc(0),
        signal: AbortSignal.timeout(8000)
      }, ownerId)
      return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
    } catch {
      return res.code(503).send({ error: 'Live frame relay failed' })
    }
  })
  for (const codexPath of ['/api/devices/codex-sync', '/api/devices/codex-event', '/api/devices/codex-session-result']) {
    app.post(codexPath, { bodyLimit: 512 * 1024 }, async (req, res) => {
      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : ''
      if (!/^Bearer\s+famdev_[a-f0-9]{48}$/i.test(auth)) return res.code(401).send({ error: 'Invalid device token' })
      if (legacy) return res.code(503).send({ error: 'Remote devices unavailable' })
      const ownerId = { userId: 'yz', role: 'owner' }
      try {
        const r = await upstream(codexPath, { method: 'POST', headers: { 'x-famila-device-token': auth }, body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(15000) }, ownerId)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      } catch {
        return res.code(503).send({ error: 'Device Codex relay failed' })
      }
    })
  }
  app.get('/api/attendance', attendanceProxy)
  app.post('/api/attendance/event', attendanceProxy)
  app.post('/api/attendance/config', attendanceProxy)
  app.post('/api/attendance/days/:dayKey', attendanceProxy)
  async function personaProxy(req, res) {
    if (req.identity?.role !== 'owner' || req.identity.userId !== 'yz') return res.code(403).send({ error: 'Forbidden' })
    if (legacy) return res.code(503).send({ error: 'Persona unavailable' })
    const route = req.routeOptions.url
    try {
      if (route === '/api/persona' && req.method === 'GET') {
        const r = await upstream('/api/persona', { signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/persona' && req.method === 'POST') {
        const r = await upstream('/api/persona', { method: 'PATCH', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/persona/anchors' && req.method === 'POST') {
        const r = await upstream('/api/persona/anchors', { method: 'POST', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(12000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/persona/anchors/upload' && req.method === 'POST') {
        if (!Buffer.isBuffer(req.body)) return res.code(415).send({ error: '需要图片二进制内容' })
        const extraHeaders = { 'content-type': 'application/octet-stream' }
        if (typeof req.headers['x-anchor-label'] === 'string') extraHeaders['x-anchor-label'] = req.headers['x-anchor-label']
        if (typeof req.headers['x-anchor-description'] === 'string') extraHeaders['x-anchor-description'] = req.headers['x-anchor-description']
        const r = await upstream('/api/persona/anchors/upload', { method: 'POST', headers: extraHeaders, body: req.body, signal: AbortSignal.timeout(20000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/persona/avatar' && req.method === 'POST') {
        const r = await upstream('/api/persona/avatar', { method: 'POST', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(12000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/persona/avatar/upload' && req.method === 'POST') {
        if (!Buffer.isBuffer(req.body)) return res.code(415).send({ error: '需要图片二进制内容' })
        const r = await upstream('/api/persona/avatar/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: req.body, signal: AbortSignal.timeout(20000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/persona/avatar' && req.method === 'DELETE') {
        const r = await upstream('/api/persona/avatar', { method: 'DELETE', signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      const id = String(req.params?.id || '')
      if (!/^pimg_[0-9a-f]{32}$/.test(id)) return res.code(404).send({ error: '无效编号' })
      if (route === '/api/persona/anchors/:id/image') {
        const q = req.query?.thumb === '1' ? '?thumb=1' : ''
        const r = await upstream('/api/persona/anchors/' + id + '/image' + q, { signal: AbortSignal.timeout(10000) }, req.identity)
        if (!r.ok) { await r.body?.cancel(); return res.code(r.status).send() }
        return res.header('Cache-Control', 'private, no-store').type('image/webp').send(Buffer.from(await r.arrayBuffer()))
      }
      if (route === '/api/persona/anchors/:id' && req.method === 'POST') {
        const r = await upstream('/api/persona/anchors/' + id, { method: 'PATCH', body: JSON.stringify(req.body || {}), signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      if (route === '/api/persona/anchors/:id' && req.method === 'DELETE') {
        const r = await upstream('/api/persona/anchors/' + id, { method: 'DELETE', signal: AbortSignal.timeout(8000) }, req.identity)
        return res.code(r.status).header('Cache-Control', 'private, no-store').type('application/json').send(await r.text())
      }
      return res.code(404).send()
    } catch {
      return res.code(503).send({ error: '人物设定卡服务暂不可用' })
    }
  }
  app.get('/api/persona', personaProxy)
  app.post('/api/persona', personaProxy)
  app.post('/api/persona/anchors', personaProxy)
  app.post('/api/persona/anchors/upload', { bodyLimit: 12 * 1024 ** 2 }, personaProxy)
  app.post('/api/persona/avatar', personaProxy)
  app.post('/api/persona/avatar/upload', { bodyLimit: 12 * 1024 ** 2 }, personaProxy)
  app.delete('/api/persona/avatar', personaProxy)

  // Owner-only reverse proxy to isolated local A-share event radar service (127.0.0.1:8788)
  const radarBaseUrl = (process.env.FAMILA_RADAR_URL || 'http://127.0.0.1:8788').replace(/\/+$/, '')
  const RADAR_GET_PATHS = new Set(['/', '/app.css', '/app.js', '/health', '/api/overview', '/api/backtest'])
  const RADAR_POST_PATHS = new Set(['/api/scan', '/api/verify', '/api/premarket', '/api/review'])
  async function radarProxy(req, res) {
    if (req.identity?.role !== 'owner' || req.identity.userId !== 'yz') return res.code(403).send({ error: 'Forbidden' })
    const rawSub = req.routeOptions.url === '/radar' || req.routeOptions.url === '/radar/'
      ? '/'
      : '/' + String(req.params['*'] || '').replace(/^\/+/, '')
    const allowed = req.method === 'POST' ? RADAR_POST_PATHS.has(rawSub) : RADAR_GET_PATHS.has(rawSub)
    if (!allowed) return res.code(404).send({ error: 'Not found' })
    const qIdx = req.url.indexOf('?')
    const query = qIdx >= 0 ? req.url.slice(qIdx) : ''
    try {
      const r = await fetch(radarBaseUrl + rawSub + query, {
        method: req.method,
        headers: { 'x-radar-base': '/radar' },
        signal: AbortSignal.timeout(req.method === 'POST' ? 90000 : 15000),
      })
      const buf = Buffer.from(await r.arrayBuffer())
      const ct = r.headers.get('content-type') || 'application/octet-stream'
      return res.code(r.status).header('Cache-Control', 'private, no-store').type(ct).send(buf)
    } catch {
      return res.code(503).send({ error: 'A股事件雷达服务暂不可用' })
    }
  }
  app.get('/radar', radarProxy)
  app.get('/radar/', radarProxy)
  app.get('/radar/*', radarProxy)
  app.post('/radar/*', radarProxy)
  app.post('/api/persona/anchors/:id', personaProxy)
  app.delete('/api/persona/anchors/:id', personaProxy)
  app.get('/api/persona/anchors/:id/image', personaProxy)
  app.get('/api/documents/:id', async(req,res)=>{
    if (!/^doc_[a-f0-9]{32}$/.test(req.params.id)) return res.code(404).send()
    const response = await upstream('/api/documents/'+req.params.id, {}, req.identity)
    if (!response.ok) { await response.body?.cancel(); return res.code(response.status).send() }
    const doc = await response.json()
    res.header('Cache-Control','private, no-store')
    if (req.query.download === '1') {
      const filename = encodeURIComponent(doc.title.replace(/[^\p{L}\p{N} _-]/gu,'_') + '.md')
      return res.header('Content-Disposition',"attachment; filename=report.md; filename*=UTF-8''"+filename).type('text/markdown; charset=utf-8').send(doc.markdown)
    }
    return doc
  })
  app.get('/api/media/:id',async(req,res)=>{
    if(!/^img_[0-9a-f]{32}$/.test(req.params.id)) return res.code(404).send()
    const r=await upstream('/media/'+req.params.id+(req.query.thumb==='1'?'?thumb=1':''),{},req.identity)
    if(!r.ok){await r.body?.cancel();return res.code(r.status).send()}
    return res.header('Cache-Control', 'private, max-age=3600').type('image/webp').send(Buffer.from(await r.arrayBuffer()))
  })
  app.get('/api/generated/:id',async(req,res)=>{
    if(!/^genimg_[0-9a-f]{32}$/.test(req.params.id)) return res.code(404).send()
    const qs = new URLSearchParams()
    if (req.query.thumb === '1') qs.set('thumb', '1')
    if (req.query.format === 'png') qs.set('format', 'png')
    if (req.query.download === '1') qs.set('download', '1')
    const suffix = qs.toString() ? '?' + qs.toString() : ''
    const r=await upstream('/generated/'+req.params.id+suffix,{},req.identity)
    if(!r.ok){await r.body?.cancel();return res.code(r.status).send()}
    const mime = r.headers.get('content-type') || 'image/webp'
    const disp = r.headers.get('content-disposition')
    if (disp) res.header('Content-Disposition', disp)
    return res.header('Cache-Control','private, max-age=3600').type(mime).send(Buffer.from(await r.arrayBuffer()))
  })

  app.post('/say', async (req, res) => {
    const { id, retryOf, attachments, stickerId } = req.body || {}
    if(stickerId!==undefined){
      if(req.identity.role!=='owner')return res.code(403).send()
      if(legacy || attachments || !/^ostk_[a-f0-9]{32}$/.test(stickerId))return res.code(400).send()
    }
    if (attachments !== undefined && (!Array.isArray(attachments) || attachments.length > (Number(process.env.FAMILA_MEDIA_PER_MESSAGE) || 4))) return res.code(400).send()
    if (legacy && attachments?.length) return res.code(503).send({ error: '当前运行模式不支持图片' })
    if (req.body?.text !== undefined && typeof req.body.text !== 'string') return res.code(400).send()
    const text = req.body?.text?.trim() || (stickerId?'[表情包]':'') || (attachments?.length ? '[发来 '+attachments.length+' 张图片]' : '')
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || typeof text !== 'string' || !text.trim() || text.length > 16000) {
      console.warn(`[mobile] rejected POST /say 400 idOk=${typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)} textLen=${typeof text === 'string' ? text.length : -1}`)
      return res.code(400).send()
    }
    const cleanRetryOf = typeof retryOf === 'string' && retryOf.trim() && retryOf.trim().length <= 128 ? retryOf.trim() : null
    if (legacy) {
      const response = await upstream('/messages', { method: 'POST', body: JSON.stringify({ requestId: id, text }), signal: AbortSignal.timeout(15000) }, req.identity)
      await response.body?.cancel()
      if (response.status === 429) return res.code(429).send({ error: '今日测试消息额度已达上限，明天再来吧。' })
      if (!response.ok) return res.code(503).send()
      for (let attempt = 0; attempt < 12; attempt++) {
        if ((await loadSnapshot(req.identity)).messages.some(m => m.role === 'user' && m.id === id)) return res.code(202).send()
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      return res.code(503).send()
    }
    const response = await upstream('/events', { method: 'POST', signal: AbortSignal.timeout(15000), body: JSON.stringify({ events: [{ id, type: 'user_message', source: req.identity.role === 'tester' ? `mobile:${req.identity.userId}` : 'mobile', payload: { text, ...(stickerId?{stickerId}:{}), ...(attachments?.length ? {attachments} : {}) } }] }) }, req.identity)
    if (response.status === 429) {
      let msg = '今日测试消息额度已达上限，明天再来吧。'
      try { const j = await response.json(); if (j?.error) msg = j.error } catch {}
      return res.code(429).send({ error: msg })
    }
    await response.body?.cancel()
    if (response.ok && cleanRetryOf) {
      try {
        const sup = await upstream('/messages/' + encodeURIComponent(cleanRetryOf) + '/resolve-failed', {
          method: 'POST',
          body: JSON.stringify({ resolution: 'superseded' }),
          signal: AbortSignal.timeout(5000)
        }, req.identity)
        await sup.body?.cancel()
      } catch {}
    }
    return res.code(response.ok ? 202 : 503).send()
  })

  app.get('/feed', async (req, res) => {
    const cursor = req.headers['last-event-id'] ?? req.query.after ?? '0'
    if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) return res.code(400).send()
    const controller = new AbortController()
    const maxStreamMs = 24 * 60 * 60 * 1000
    const streamMs = req.sessionExpiry > 0 ? Math.max(1000, Math.min(req.sessionExpiry - Date.now(), maxStreamMs)) : maxStreamMs
    const timer = setTimeout(() => controller.abort(), streamMs)
    res.raw.once('close', () => { clearTimeout(timer); controller.abort() })
    const response = await upstream('/deliveries?after=' + cursor, { signal: controller.signal }, req.identity)
    if (!response.ok) { await response.body?.cancel(); return res.code(503).send() }
    return res.type('text/event-stream').header('X-Accel-Buffering', 'no').send(Readable.fromWeb(response.body))
  })

  // Zero-copy WebSocket relay for H.264 desktop live ingest & owner live viewer
  const liveProxyWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 })
  app.server.on('upgrade', (req, socket, head) => {
    const reject = (code, msg) => {
      try { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`) } catch {}
      socket.destroy()
    }
    if (legacy) return reject(503, 'Service Unavailable')
    let parsedUrl
    try { parsedUrl = new URL(req.url || '/', 'http://127.0.0.1') } catch { return reject(400, 'Bad Request') }
    const pathname = parsedUrl.pathname
    const isIngest = pathname === '/api/devices/live-ingest'
    const isViewer = /^\/api\/devices\/[^/]+\/live\/ws$/.test(pathname)
    if (!isIngest && !isViewer) return reject(404, 'Not Found')

    const upstreamHeaders = {
      'x-famila-user': 'yz',
      'x-famila-role': 'owner',
      ...(agentToken ? { authorization: `Bearer ${agentToken}` } : {})
    }

    if (isIngest) {
      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : ''
      if (!/^Bearer\s+famdev_[a-f0-9]{48}$/i.test(auth)) return reject(401, 'Unauthorized')
      upstreamHeaders['x-famila-device-token'] = auth
    } else {
      if (req.headers.origin && !allowedOrigins.has(req.headers.origin)) return reject(403, 'Forbidden')
      const session = parseSession(req.headers.cookie)
      if (!session.identity || session.identity.role !== 'owner' || session.identity.userId !== 'yz') {
        return reject(401, 'Unauthorized')
      }
    }

    if (typeof socket.setNoDelay === 'function') socket.setNoDelay(true)
    const targetWsUrl = new URL(req.url, agentUrl)
    targetWsUrl.protocol = targetWsUrl.protocol === 'https:' ? 'wss:' : 'ws:'

    liveProxyWss.handleUpgrade(req, socket, head, clientWs => {
      const upWs = new WebSocket(targetWsUrl.toString(), { headers: upstreamHeaders })
      const pending = []
      const closeBoth = () => {
        try { if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) clientWs.close() } catch {}
        try { if (upWs.readyState === WebSocket.OPEN || upWs.readyState === WebSocket.CONNECTING) upWs.close() } catch {}
      }
      upWs.on('open', () => {
        if (upWs._socket && typeof upWs._socket.setNoDelay === 'function') upWs._socket.setNoDelay(true)
        while (pending.length) {
          const item = pending.shift()
          try { upWs.send(item.data, { binary: item.isBinary }) } catch {}
        }
      })
      upWs.on('message', (data, isBinary) => {
        if (clientWs.readyState === WebSocket.OPEN && clientWs.bufferedAmount < 2 * 1024 * 1024) {
          clientWs.send(data, { binary: isBinary })
        }
      })
      clientWs.on('message', (data, isBinary) => {
        if (upWs.readyState === WebSocket.OPEN) {
          if (upWs.bufferedAmount < 2 * 1024 * 1024) upWs.send(data, { binary: isBinary })
        } else if (upWs.readyState === WebSocket.CONNECTING && pending.length < 16) {
          pending.push({ data, isBinary })
        }
      })
      upWs.on('close', closeBoth)
      upWs.on('error', closeBoth)
      clientWs.on('close', closeBoth)
      clientWs.on('error', closeBoth)
    })
  })

  return app
}

module.exports = { mobileServer }
if (require.main === module) {
  const e = process.env
  const defaultIdFile = '/etc/famila-mobile/identities.json'
  const identitiesFile = e.FAMILA_MOBILE_IDENTITIES_FILE || (existsSync(defaultIdFile) ? defaultIdFile : undefined)
  const app = mobileServer({ tls: e.FAMILA_TLS_CERT ? { cert: readFileSync(e.FAMILA_TLS_CERT), key: readFileSync(e.FAMILA_TLS_KEY) } : undefined, legacy: e.FAMILA_MOBILE_LEGACY === '1', agentUrl: e.FAMILA_AGENT_URL, agentToken: e.FAMILA_API_TOKEN, origin: e.FAMILA_MOBILE_ORIGIN, previousOrigin: e.FAMILA_MOBILE_PREVIOUS_ORIGIN, passphrase: e.FAMILA_MOBILE_PASSWORD, identitiesFile })
  if (e.FAMILA_DOMAIN_TLS_CERT && e.FAMILA_DOMAIN_TLS_KEY) {
    const hostname = new URL(e.FAMILA_MOBILE_ORIGIN).hostname
    const loadCertificate = () => app.server.addContext(hostname, {
      cert: readFileSync(e.FAMILA_DOMAIN_TLS_CERT),
      key: readFileSync(e.FAMILA_DOMAIN_TLS_KEY),
    })
    loadCertificate()
    process.on('SIGHUP', () => {
      try { loadCertificate() }
      catch (error) { console.error('Domain certificate reload failed', error.message) }
    })
  }
  app.listen({ host: e.FAMILA_MOBILE_BIND || '127.0.0.1', port: Number(e.FAMILA_MOBILE_PORT || 4320) }).catch(e => { console.error(e.message); process.exitCode = 1 })
}
