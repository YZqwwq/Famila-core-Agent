const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')

const { normalizeIdentity, schemaForUser, MultiUserRuntimeManager } = require('../dist/runtime/hdsi/tenantManager')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { createFamilaServer } = require('../dist/server')
const { mobileServer } = require('../apps/mobile-web/server.cjs')

async function run() {
  // 1. Identity normalization & schema mapping
  {
    assert.deepEqual(normalizeIdentity(), { userId: 'yz', role: 'owner' })
    assert.throws(() => normalizeIdentity({ userId: 'yz', role: 'tester' }))
    assert.deepEqual(normalizeIdentity({ userId: 'tester-01', role: 'tester' }), { userId: 'tester-01', role: 'tester' })
    assert.equal(schemaForUser('yz'), 'famila')
    const ids = ['tester-01', 'tester_01', 'a' + '-'.repeat(31)]
    const schemas = ids.map(schemaForUser)
    assert.equal(new Set(schemas).size, ids.length)
    for (const schema of schemas) assert.match(schema, /^[a-z][a-z0-9_]{0,49}$/)
    const { assertUniqueSchemas } = require('../src/runtime/hdsi/tenant-schema.cjs')
    assert.throws(() => assertUniqueSchemas(ids.map(userId => ({ userId })), () => 'same'), /Conflicting/)
    assert.throws(() => normalizeIdentity({ userId: '../etc/passwd', role: 'tester' }))
  }

  const single = createFamilaServer({
    getStatus: () => ({ accepting: true }), drain: async () => {}, close: async () => {},
    listTasks() {}, getTask() {}, deliveries() {}, getChatSnapshot() {}, publishEvents() {}, getEvents() {},
  })
  try {
    const tester = { 'x-famila-user': 'tester-01', 'x-famila-role': 'tester' }
    for (const url of ['/health', '/tasks', '/tasks/1', '/chat/snapshot', '/history', '/events', '/deliveries']) {
      assert.equal((await single.inject({ url, headers: tester })).statusCode, 503, url)
    }
    for (const [url, payload] of [['/interrupt', undefined], ['/messages', { text: 'test' }],
      ['/events', { events: [{ id: 'test', type: 'user_message', source: 'test', payload: {} }] }]]) {
      assert.equal((await single.inject({ method: 'POST', url, payload, headers: tester })).statusCode, 503, url)
    }
    for (const [headers, code] of [
      [{ ...tester, 'x-famila-role': 'owner' }, 403], [{ ...tester, 'x-famila-user': 'yz' }, 403],
      [{ 'x-famila-proxy': 'mobile-multiuser' }, 400], [{ 'x-famila-auth-mode': 'mobile' }, 400],
    ]) assert.equal((await single.inject({ url: '/health', headers })).statusCode, code)
    const previous = process.env.FAMILA_REQUIRE_EXPLICIT_IDENTITY
    try {
      process.env.FAMILA_REQUIRE_EXPLICIT_IDENTITY = '1'
      assert.equal((await single.inject('/history')).statusCode, 400)
      assert.deepEqual((await single.inject({ url: '/health', headers: { 'x-famila-health-scope': 'public' } })).json(), { accepting: true })
    } finally {
      if (previous === undefined) delete process.env.FAMILA_REQUIRE_EXPLICIT_IDENTITY
      else process.env.FAMILA_REQUIRE_EXPLICIT_IDENTITY = previous
    }
  } finally { await single.close() }

  // 2. End-to-end MultiUserRuntimeManager + createFamilaServer + mobileServer isolation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famila-multiuser-test-'))
  const seenPrompts = []
  const mockLlm = http.createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    const userMsg = body.messages?.find(m => m.role === 'user')?.content || ''
    seenPrompts.push(userMsg)
    const isTester = userMsg.includes('测试用户')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      choices: [{
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            script: isTester ? '法弥拉平静地回复了测试用户。' : '法弥拉自然地回复了 YZ。',
            interaction: { seen: true, reply: { mode: 'immediate', content: isTester ? '你好，测试用户' : '你好，YZ' } },
            alter: 0
          })
        }
      }]
    }))
  })
  await new Promise(resolve => mockLlm.listen(0, '127.0.0.1', resolve))
  const llmUrl = `http://127.0.0.1:${mockLlm.address().port}`

  const coreOpts = {
    dataDirectory: path.join(tmpDir, 'data'),
    model: { vendor: 'openai', baseURL: llmUrl, modelKey: 'mock-key', model: 'mock-model' }
  }
  const baseExec = () => ({ isolatedSqlite: true, mode: 'native', userPortrait: false })
  const primary = await startHdsiRuntime(coreOpts, baseExec())
  const manager = new MultiUserRuntimeManager(primary, coreOpts, () => baseExec(), { testerDailyLimit: 2 })
  const coreApp = createFamilaServer(manager, { token: 'core-secret-token' })
  await coreApp.listen({ host: '127.0.0.1', port: 0 })
  const coreUrl = `http://127.0.0.1:${coreApp.server.address().port}`

  const idFile = path.join(tmpDir, 'identities.json')
  const { createHash } = require('node:crypto')
  const sha = v => createHash('sha256').update(v).digest('hex')
  fs.writeFileSync(idFile, JSON.stringify({
    sessionSecret: 'test-session-secret-1234567890abcdef',
    users: [
      { userId: 'yz', role: 'owner', label: 'YZ（主人）', codeHash: sha('OWNER-CODE-9999') },
      { userId: 'tester-01', role: 'tester', label: '测试用户 01', codeHash: sha('TEST-CODE-0001') },
      { userId: 'tester-02', role: 'tester', label: '测试用户 02', codeHash: sha('TEST-CODE-0002') }
    ]
  }))

  const origin = 'https://chat.example'
  const mobileApp = mobileServer({
    agentUrl: coreUrl,
    agentToken: 'core-secret-token',
    identitiesFile: idFile,
    origin,
    releaseDir: tmpDir
  })

  try {
    // Login as YZ (owner) and tester-01
    const loginYz = await mobileApp.inject({ method: 'POST', url: '/session', headers: { origin }, payload: { password: 'OWNER-CODE-9999' } })
    assert.equal(loginYz.statusCode, 204)
    const cookieYz = loginYz.headers['set-cookie'].split(';')[0]

    const loginT1 = await mobileApp.inject({ method: 'POST', url: '/session', headers: { origin }, payload: { password: 'TEST-CODE-0001' } })
    assert.equal(loginT1.statusCode, 204)
    const cookieT1 = loginT1.headers['set-cookie'].split(';')[0]

    const loginT2 = await mobileApp.inject({ method: 'POST', url: '/session', headers: { origin }, payload: { password: 'TEST-CODE-0002' } })
    assert.equal(loginT2.statusCode, 204)
    const cookieT2 = loginT2.headers['set-cookie'].split(';')[0]

    // Verify identities in /api/status
    const stYz = (await mobileApp.inject({ url: '/api/status', headers: { cookie: cookieYz } })).json()
    assert.equal(stYz.identity.userId, 'yz')
    assert.equal(stYz.identity.role, 'owner')

    const stT1 = (await mobileApp.inject({ url: '/api/status', headers: { cookie: cookieT1 } })).json()
    assert.equal(stT1.identity.userId, 'tester-01')
    assert.equal(stT1.identity.role, 'tester')
    assert.equal(stT1.identity.label, '测试用户 01')

    // Send a private message as YZ
    const yzId = '11111111-1111-4111-8111-111111111111'
    const sayYz = await mobileApp.inject({ method: 'POST', url: '/say', headers: { origin, cookie: cookieYz }, payload: { id: yzId, text: 'YZ专属机密信息' } })
    assert.equal(sayYz.statusCode, 202)

    // Send a message as tester-01
    const t1Id = '22222222-2222-4222-8222-222222222222'
    const sayT1 = await mobileApp.inject({ method: 'POST', url: '/say', headers: { origin, cookie: cookieT1 }, payload: { id: t1Id, text: '测试用户1的独立消息' } })
    assert.equal(sayT1.statusCode, 202)

    // Wait briefly for both scenes to settle
    await new Promise(resolve => setTimeout(resolve, 1200))

    // Verify 100% isolation between YZ, tester-01, and tester-02!
    const snapYz = (await mobileApp.inject({ url: '/chat/sync', headers: { cookie: cookieYz } })).json()
    const snapT1 = (await mobileApp.inject({ url: '/chat/sync', headers: { cookie: cookieT1 } })).json()
    const snapT2 = (await mobileApp.inject({ url: '/chat/sync', headers: { cookie: cookieT2 } })).json()

    assert.ok(snapYz.messages.some(m => m.content.includes('YZ专属机密信息')))
    assert.equal(snapYz.messages.some(m => m.content.includes('测试用户1的独立消息')), false)

    assert.ok(snapT1.messages.some(m => m.content.includes('测试用户1的独立消息')))
    assert.equal(snapT1.messages.some(m => m.content.includes('YZ专属机密信息')), false)
    assert.equal(snapT2.messages.length, 0)

    // Verify tester-01 cannot access Workbench (403) while owner can (200)
    const wbT1 = await coreApp.inject({ url: '/workbench/data', headers: { authorization: 'Bearer core-secret-token', 'x-famila-user': 'tester-01', 'x-famila-role': 'tester' } })
    assert.equal(wbT1.statusCode, 403)
    const wbYz = await coreApp.inject({ url: '/workbench/data', headers: { authorization: 'Bearer core-secret-token', 'x-famila-user': 'yz', 'x-famila-role': 'owner' } })
    assert.equal(wbYz.statusCode, 200)

    // Verify tester daily quota (limit = 2; 1 already used above)
    const sayT1b = await mobileApp.inject({ method: 'POST', url: '/say', headers: { origin, cookie: cookieT1 }, payload: { id: '33333333-3333-4333-8333-333333333333', text: '第二条' } })
    assert.equal(sayT1b.statusCode, 202)
    const sayT1c = await mobileApp.inject({ method: 'POST', url: '/say', headers: { origin, cookie: cookieT1 }, payload: { id: '44444444-4444-4444-8444-444444444444', text: '超额第三条' } })
    assert.equal(sayT1c.statusCode, 429)

    // Verify rotating tester-01's code immediately invalidates tester-01's old cookie while keeping YZ logged in!
    await new Promise(resolve => setTimeout(resolve, 20))
    fs.writeFileSync(idFile, JSON.stringify({
      sessionSecret: 'test-session-secret-1234567890abcdef',
      users: [
        { userId: 'yz', role: 'owner', label: 'YZ（主人）', codeHash: sha('OWNER-CODE-9999') },
        { userId: 'tester-01', role: 'tester', label: '测试用户 01', codeHash: sha('ROTATED-CODE-0001') }
      ]
    }))
    const afterRotateT1 = await mobileApp.inject({ url: '/api/status', headers: { cookie: cookieT1 } })
    assert.equal(afterRotateT1.statusCode, 401)
    const afterRotateYz = await mobileApp.inject({ url: '/api/status', headers: { cookie: cookieYz } })
    assert.equal(afterRotateYz.statusCode, 200)

    console.log('multi-user.test.cjs: ALL ISOLATION, QUOTA & CODE ROTATION CHECKS PASSED')
  } finally {
    await mobileApp.close()
    await coreApp.close()
    await new Promise(resolve => { mockLlm.closeAllConnections(); mockLlm.close(resolve) })
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
