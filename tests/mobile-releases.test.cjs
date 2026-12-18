const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { mkdtemp, writeFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { publish } = require('../apps/mobile-web/releases.cjs')
const { mobileServer } = require('../apps/mobile-web/server.cjs')

test('shell reads published versions before chat login and fetches exactly the announced bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(),'famila-release-'))
  const app = mobileServer({ origin:'https://chat.example', passphrase:'fixture password only',agentUrl:'http://localhost',agentToken:'fixture', releaseDir:dir })
  try {
    assert.equal((await app.inject('/updates/android')).statusCode,204)
    const loginPage = await app.inject('/')
    assert.equal(loginPage.statusCode, 401)
    assert.match(loginPage.body, /访问口令/)
    assert.match(loginPage.body, /href="\/dashboard"/)
    const dashboard = await app.inject({url:'/dashboard', headers:{'user-agent':'Android FamilaAndroid/ManualUpdate'}})
    assert.equal(dashboard.statusCode, 200)
    assert.match(dashboard.body, /href="\/updates\/check">检查更新/)
    assert.doesNotMatch((await app.inject('/dashboard')).body, /href="\/updates\/check"/)
    const input = join(dir,'fixture.bin')
    await writeFile(input,'fixture package')
    await publish(dir,'android',2,input)
    const info = (await app.inject('/updates/android')).json()
    const apk = await app.inject('/updates/packages/'+info.sha256+'.apk')
    assert.equal(apk.statusCode,200)
    assert.equal(apk.rawPayload.length,info.bytes)
    assert.equal(createHash('sha256').update(apk.rawPayload).digest('hex'),info.sha256)
    assert.equal((await app.inject('/updates/packages/android.json')).statusCode,404)
    assert.equal((await app.inject('/feed')).statusCode,401)
    assert.equal((await app.inject('/api/status')).statusCode,401)
    await assert.rejects(publish(dir,'ios',3,'https://example.org/test'))
    await publish(dir,'ios',3,'https://testflight.apple.com/join/fixture')
    assert.equal((await app.inject('/updates/ios')).json().build,3)
  } finally { await app.close(); await rm(dir,{recursive:true,force:true}) }
})

test('signed mobile session survives server restart, supports logout, and serves authenticated dashboard status', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'famila-mobile-auth-'))
  const agent = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/health') {
      res.end(JSON.stringify({
        status: 'ok', accepting: true, pendingRequests: 2, sceneActionsEnabled: true,
        modelPool: {
          activeProviderId: 'gemini-primary',
          activeModel: 'gemini-4-hydrogen',
          providers: [{ id: 'gemini-primary', label: 'Google Gemini', model: 'gemini-4-hydrogen' }]
        },
        eventPool: {
          phase: 'processing', activeBatchId: 'batch-1',
          progress: { stage: 'model_wait', stageStartedAt: Date.now() - 1200, lastProgressAt: Date.now() },
          lastReceipt: { batchId: 'batch-0', dispatchedAt: 1000, sentAt: 2200, receivedAt: 2210, handlingAt: 2220, settledAt: 2350 },
        },
      }))
      return
    }
    if(req.url==='/api/memory'){
      res.end(JSON.stringify({user:req.headers['x-famila-user'],role:req.headers['x-famila-role'],proxy:req.headers['x-famila-proxy']}))
      return
    }
    if (req.url === '/tasks') {
      res.end(JSON.stringify({ tasks: [{ id: 'task-1', requestId: 'req-1', instruction: '搜索周末展览', revision: 1, status: 'running', summary: '后台搜索已开始', updatedAt: Date.now() }] }))
      return
    }
    if (req.url === '/chat/snapshot') {
      res.end(JSON.stringify({ cursor: 5, messages: [{ id: 'm-1', role: 'user', content: '你好', created: Date.now() }] }))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise(resolve => agent.listen(0, '127.0.0.1', resolve))
  const agentUrl = 'http://127.0.0.1:' + agent.address().port
  const origin = 'https://chat.example'
  const passphrase = 'fixture-secret-passphrase'
  let app1 = mobileServer({ origin, passphrase, agentUrl, agentToken: 'fixture', releaseDir: dir })
  let app2
  try {
    const login = await app1.inject({ method: 'POST', url: '/session', headers: { origin }, payload: { password: passphrase } })
    assert.equal(login.statusCode, 204)
    const cookie = login.headers['set-cookie'].split(';')[0]
    await app1.close(); app1 = undefined

    // Simulate mobile server restart with the same passphrase.
    app2 = mobileServer({ origin, passphrase, agentUrl, agentToken: 'fixture', releaseDir: dir })
    assert.equal((await app2.inject('/memory')).statusCode,401)
    assert.equal((await app2.inject('/api/memory')).statusCode,401)
    assert.match((await app2.inject({url:'/memory',headers:{cookie}})).body,/memory-page/)
    assert.deepEqual((await app2.inject({url:'/api/memory',headers:{cookie,'x-famila-user':'other'}})).json(),
      {user:'yz',role:'owner',proxy:'mobile-multiuser'})
    const statusRes = await app2.inject({ url: '/api/status', headers: { cookie } })
    assert.equal(statusRes.statusCode, 200)
    const status = statusRes.json()
    assert.equal(status.agentOnline, true)
    assert.equal(status.runtime.phase, 'processing')
    assert.equal(status.runtime.activeModel, 'gemini-4-hydrogen')
    assert.equal(status.runtime.activeProviderLabel, 'Google Gemini')
    assert.equal(status.tasks.length, 1)
    assert.equal(status.tasks[0].instruction, '搜索周末展览')

    const board = await app2.inject({ url: '/dashboard', headers: { cookie } })
    assert.equal(board.statusCode, 200)
    assert.match(board.body, /运行状态/)
    assert.match(board.body, /搜索周末展览/)
    assert.match(board.body, /最近一次回复耗时/)

    const chat = await app2.inject({ url: '/', headers: { cookie } })
    assert.equal(chat.statusCode, 200)
    assert.match(chat.body, /href="\/dashboard"/)
    assert.match(chat.body, /data-user-id="yz"/)
    assert.match(chat.body, /class="composer"/)
    assert.match(chat.body, /class="composer-capsule"/)
    assert.match(chat.body, /id="thinking-indicator"/)
    assert.match(chat.body, /id="quick-menu"/)
    assert.match(chat.body, /id="task-pill"/)
    assert.match(chat.body, /id="task-drawer"/)

    const logout = await app2.inject({ method: 'POST', url: '/logout', headers: { origin, cookie } })
    assert.equal(logout.statusCode, 204)
    assert.equal((await app2.inject({ url: '/api/status', headers: { cookie } })).statusCode, 401)
  } finally {
    await app1?.close()
    await app2?.close()
    agent.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('switching users only restores the signed-in user’s pending message', async () => {
  const vm = require('node:vm')
  const { readFile } = require('node:fs/promises')
  const values = new Map([['pending-message', 'old private text']])
  const context = vm.createContext({
    document: { getElementById: () => null, addEventListener() {} },
    localStorage: {
      getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
  })
  vm.runInContext(await readFile(require.resolve('../apps/mobile-web/chat.js'), 'utf8'), context)
  const a = context.pendingMessageStore('tester-01')
  a.write({ text: 'private draft' })
  const b = context.pendingMessageStore('tester_01')
  assert.equal(b.read(), null)
  assert.equal(values.has('pending-message'), false)
  b.write({ text: 'second draft' })
  a.clear()
  assert.equal(b.read().text, 'second draft')
  assert.equal(a.read(), null)
})

test('tester status exposes an unavailable isolation service', async () => {
  const agent = createServer((req, res) => {
    assert.equal(req.headers['x-famila-user'], 'tester-01')
    assert.equal(req.headers['x-famila-role'], 'tester')
    assert.equal(req.headers['x-famila-proxy'], 'mobile-multiuser')
    res.writeHead(503).end()
  })
  await new Promise(resolve => agent.listen(0, '127.0.0.1', resolve))
  const origin = 'https://chat.example'
  const app = mobileServer({ origin, agentUrl: 'http://127.0.0.1:' + agent.address().port,
    agentToken: 'fixture', identities: [{ userId: 'tester-01', role: 'tester', code: 'fixture-code' }] })
  try {
    const login = await app.inject({ method: 'POST', url: '/session', headers: { origin }, payload: { password: 'fixture-code' } })
    const cookie = login.headers['set-cookie'].split(';')[0]
    const status = (await app.inject({ url: '/api/status', headers: { cookie } })).json()
    assert.equal(status.agentOnline, false)
    assert.match(status.message, /隔离会话/)
    assert.equal(status.runtime, null)
  } finally {
    await app.close()
    await new Promise(resolve => agent.close(resolve))
  }
})
