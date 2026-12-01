const Fastify = require('fastify')
const { randomBytes, timingSafeEqual, createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { Readable } = require('node:stream')

const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const digest = value => createHash('sha256').update(value).digest()
const asset = name => readFileSync(join(__dirname, name), 'utf8')
const layout = (body, script = '') => '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Famila</title><link rel="stylesheet" href="/chat.css"></head><body>' + body + script + '</body></html>'

function mobileServer({ agentUrl, agentToken, passphrase, origin, legacy = false, tls, releaseDir = process.env.FAMILA_MOBILE_RELEASE_DIR || '/srv/famila/mobile-releases' }) {
  if (!agentToken || !passphrase || passphrase.length < 16 || !origin || !agentUrl) throw Error('Configure mobile origin, agent URL, agent token and a mobile passphrase of at least 16 characters')
  const app = Fastify({ https: tls, bodyLimit: 96 * 1024 })
  const sessions = new Map()
  const ttl = 7 * 86400000
  let failures = 0, resetAt = 0
  const styles = asset('chat.css'), client = asset('chat.js')
  const upstream = (path, options = {}) => fetch(new URL(path, agentUrl), {
    ...options, redirect: 'error', headers: { authorization: 'Bearer ' + agentToken, 'content-type': 'application/json' }
  })
  app.addHook('onRequest', async (req, res) => {
    res.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').header('X-Content-Type-Options','nosniff')
      .header('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    if (req.method === 'POST' && req.headers.origin !== origin) return res.code(403).send()
    const key = /(?:^|; *)famila_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]
    req.sessionExpiry = sessions.get(key) || 0
    if (req.routeOptions.url === '/chat' && req.sessionExpiry <= Date.now()) {
      const body = '<main class="login"><h1>Famila</h1><form id="login"><label>访问口令<input type="password" required autocomplete="current-password" id="password"></label><button>进入对话</button></form><p role="status" id="status"></p></main>'
      return res.code(401).type('text/html').send(layout(body, '<script src="/chat.js" defer></script>'))
    }
    if (!['/', '/session', '/chat.js','/chat.css','/updates/:platform','/updates/packages/:name'].includes(req.routeOptions.url) && req.sessionExpiry <= Date.now()) return res.code(401).send()
  })
  require('./releases.cjs').releaseRoutes(app, releaseDir)
  app.get('/chat.css', (_, res) => res.type('text/css').send(styles))
  app.get('/chat.js', (_, res) => res.type('application/javascript').send(client))
  app.post('/session', async (req, res) => {
    if (Date.now() >= resetAt) { failures = 0; resetAt = Date.now() + 60000 }
    if (failures >= 10) return res.code(429).send()
    if (typeof req.body?.password !== 'string' || !timingSafeEqual(digest(req.body.password), digest(passphrase))) {
      failures++
      return res.code(401).send()
    }
    for (const [key, expiry] of sessions) if (expiry <= Date.now()) sessions.delete(key)
    const token = randomBytes(32).toString('hex')
    sessions.set(token, Date.now() + ttl)
    return res.header('Set-Cookie', 'famila_session=' + token + '; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800').code(204).send()
  })
  async function loadSnapshot() {
    const response = await upstream(legacy ? '/history' : '/chat/snapshot', {signal:AbortSignal.timeout(10000)})
    if (!response.ok) throw Error('Agent history unavailable')
    const data = await response.json()
    if (!legacy) return data
    const messages = data.messages.map(m => ({id:m.requestId, role:'user',content:m.text,created:m.created}))
    for (const m of data.replies) messages.push({id:digest(JSON.stringify([m.eventId,m.created,m.content])).toString('hex'),role:'assistant',content:m.content,created:m.created})
    return {cursor:0,messages:messages.sort((a,b) => a.created-b.created).slice(-80)}
  }
  if (legacy) app.get('/recent', loadSnapshot)
  app.get('/', async (req, res) => {
    const [agent, release] = await Promise.allSettled([
      upstream('/health', {signal: AbortSignal.timeout(1500)}).then(async response => {
        if (!response.ok) { await response.body?.cancel(); return false }
        return (await response.json()).accepting === true
      }),
      readFile(join(releaseDir, 'android.json'), 'utf8').then(JSON.parse),
    ])
    const online = agent.status === 'fulfilled' && agent.value
    const build = release.status === 'fulfilled' && release.value?.build
    const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false }).format(new Date())
    const body = `<main class="dashboard"><header><h1>Famila</h1><a href="/">刷新</a></header>
      <h2>仪表盘</h2><section aria-labelledby="services"><h3 id="services">服务状态</h3><dl>
      <div><dt>移动服务</dt><dd class="online">在线</dd></div>
      <div><dt>Agent</dt><dd class="${online ? 'online' : 'offline'}">${online ? '在线' : '暂不可用'}</dd></div>
      </dl></section><section aria-labelledby="release"><h3 id="release">客户端发布</h3><dl>
      <div><dt>Android 最新构建</dt><dd>${Number.isSafeInteger(build) ? build : '暂无版本信息'}</dd></div>
      </dl>${(req.headers['user-agent'] || '').split(' ').includes('FamilaAndroid/ManualUpdate') ? '<a href="/updates/check">检查更新</a>' : ''}</section><p class="checked">北京时间 ${time} 更新</p></main>`
    return res.type('text/html').send(layout(body))
  })
  app.get('/chat', async (_, res) => {
      let snapshot
      try { snapshot = await loadSnapshot() }
      catch { return res.code(503).type('text/html').send(layout('<main><p>暂时无法读取对话。</p><a href="/">重新连接</a></main>')) }
      const messages = snapshot.messages.map(m => '<li class="' + (m.role === 'user' ? 'me' : 'famila') + '" data-id="' + escape(m.id) + '">'+ escape(m.content) + '</li>').join('')
      const body = '<header><h1>Famila</h1><span id="status" role="status"></span></header><ol id="messages" aria-label="对话" data-legacy="' + legacy + '" data-cursor="' + Number(snapshot.cursor) + '">' + messages + '</ol><form id="compose"><textarea id="text" rows="1" maxlength="16000" aria-label="消息" placeholder="给 Famila 发消息" required></textarea><button>发送</button></form>'
      res.type('text/html').send(layout(body, '<script src="/chat.js" defer></script>'))
  })
  app.post('/say', async (req, res) => {
    const { id, text } = req.body || {}
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || typeof text !== 'string' || !text.trim() || text.length > 16000) return res.code(400).send()
    if (legacy) {
      const response = await upstream('/messages', {method:'POST',body:JSON.stringify({requestId:id,text}),signal:AbortSignal.timeout(15000)})
      // The legacy agent continues its durable turn after the SSE reader disconnects.
      await response.body?.cancel()
      if (!response.ok) return res.code(503).send()
      for (let attempt=0; attempt<12; attempt++) {
        if ((await loadSnapshot()).messages.some(m => m.role === 'user' && m.id === id)) return res.code(202).send()
        await new Promise(resolve => setTimeout(resolve,250))
      }
      return res.code(503).send()
    }
    const response = await upstream('/events', {method: 'POST', signal: AbortSignal.timeout(15000), body: JSON.stringify({ events: [{ id, type: 'user_message', source: 'mobile', payload: {text} }] })})
    await response.body?.cancel()
    return res.code(response.ok ? 202 : 503).send()
  })
  app.get('/feed', async (req, res) => {
    const cursor = req.headers['last-event-id'] ?? req.query.after ?? '0'
    if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) return res.code(400).send()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), req.sessionExpiry - Date.now())
    res.raw.once('close', () => { clearTimeout(timer); controller.abort() })
    const response = await upstream('/deliveries?after=' + cursor, { signal: controller.signal })
    if (!response.ok) { await response.body?.cancel(); return res.code(503).send() }
    return res.type('text/event-stream').header('X-Accel-Buffering','no').send(Readable.fromWeb(response.body))
  })
  return app
}
module.exports = { mobileServer }
if (require.main === module) {
  const e = process.env
  mobileServer({tls:e.FAMILA_TLS_CERT ? {cert:readFileSync(e.FAMILA_TLS_CERT),key:readFileSync(e.FAMILA_TLS_KEY)} : undefined,legacy:e.FAMILA_MOBILE_LEGACY === "1",agentUrl: e.FAMILA_AGENT_URL, agentToken: e.FAMILA_API_TOKEN, origin: e.FAMILA_MOBILE_ORIGIN, passphrase: e.FAMILA_MOBILE_PASSWORD})
    .listen({host:e.FAMILA_MOBILE_BIND || '127.0.0.1',port:Number(e.FAMILA_MOBILE_PORT || 4320)}).catch(e => { console.error(e.message); process.exitCode = 1 })
}
