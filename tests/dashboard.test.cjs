const assert = require('node:assert/strict')
const { test } = require('node:test')
const { dashboardMetrics } = require('../dist/runtime/hdsi/dashboard')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { createFamilaServer } = require('../dist/server')
const { mobileServer } = require('../apps/mobile-web/server.cjs')

test('dashboard counts Beijing user batches once, first replies, distinct memories and actual microcharges', async (t) => {
  const db = HdsiDatabase.sqlite(':memory:')
  t.after(() => db.close())
  const start = Date.parse('2026-01-01T00:00:00+08:00'),
    day = 86400000
  for (const table of [
    'event_batches (id, anchor_id, created, status)',
    'inbox (id, batch_id, kind, created, status)',
    'outbox (batch_id, created)',
    'famila_usage (day_key,created,scope,charged_micro)',
    'famila_cognition (id, version, latest, kind, state, updated)',
    'chat_documents (id,title,created,char_count,status,markdown)'
  ])
    await db.run('CREATE TABLE ' + table)
  await db.run("INSERT INTO inbox VALUES ('extra','a','user_message',?,'completed')", start)
  for (const [id, created, latency] of [
    ['old', start - 6 * day - 1, 900],
    ['prior', start - 6 * day, 12000],
    ['a', start, 2000],
    ['b', start + 20000, 4000],
    ['silent', start + 40000],
    ['bad', start + 50000]
  ]) {
    const status = id === 'bad' ? 'failed' : 'completed'
    await db.run("INSERT INTO inbox VALUES (?,?,'user_message',?,?)", id, id, created, status)
    await db.run('INSERT INTO event_batches VALUES (?,?,?,?)', id, id, created, status)
    if (latency) await db.run('INSERT INTO outbox VALUES (?,?)', id, created + latency)
  }
  await db.run("INSERT INTO outbox VALUES ('a',?)", start + 8000)
  await db.run("INSERT INTO event_batches VALUES ('receipt','a',?,'completed')", start + 30000)
  await db.run(
    "INSERT INTO famila_usage VALUES ('2025-12-31',?,'dialogue',123),('2026-01-01',?,'embeddings',14),('2026-01-01',?,'dialogue',60000)",
    start - 1,
    start + 10,
    start + 3599999
  )
  await db.run(
    `INSERT INTO famila_cognition VALUES ('a',1,0,'人物','当前',?), ('a',2,1,'人物','当前',?),
    ('b',1,1,'成长','当前',?),('c',1,1,'经历','归档',?)`,
    start - 1,
    start + 1,
    start,
    start
  )
  await db.run(
    "INSERT INTO chat_documents VALUES ('d1','可读',?,5,'delivered','正文'),('d2','草稿',?,4,'ready','未交付')",
    start,
    start
  )
  const data = await dashboardMetrics(db, true, 5, start + 3600000)
  assert.deepEqual(data.today.talk, [3, 0])
  assert.deepEqual(data.today.latency, [2000, 4000])
  assert.equal(data.today.medianMs, 3000)
  assert.equal(data.week.medianMs, 4000)
  assert.deepEqual(data.week.latency, [12000, null, null, null, null, null, 3000])
  assert.deepEqual(data.today.memory, { added: 1, updated: 1 })
  assert.deepEqual(data.week.memory, { added: 2, updated: 0 })
  assert.deepEqual(data.today.cost, [60014, 0])
  assert.equal(data.week.scopes.dialogue, 60123)
  assert.equal(data.budgetMicro, 5000000)
  assert.equal(data.failedAt, start + 50000)
  assert.deepEqual(data.documents, [{ id: 'd1', title: '可读', created: start, charCount: 5 }])
  await db.run("UPDATE inbox SET status='dismissed' WHERE id='bad'")
  await db.run('DROP TABLE famila_usage')
  const tester = await dashboardMetrics(db, false, undefined, start + 3600000)
  assert.equal(tester.failedAt, null)
  assert.equal(tester.week.memory, null)
  assert.doesNotMatch(JSON.stringify(tester), /budgetMicro|cost|scopes|正文|草稿/)
})

test('dashboard requires explicit identity, cannot fall back to a shared runtime', async (t) => {
  const app = createFamilaServer({
    getStatus: () => ({ accepting: true }),
    drain: async () => {},
    close: async () => {},
    dashboardMetrics: async (identity) => ({ user: identity.userId })
  })
  t.after(() => app.close())
  for (const [user, role, code] of [
    ['', '', 400],
    ['yz', 'tester', 403],
    ['other', 'owner', 403],
    ['other', 'tester', 503],
    ['yz', 'owner', 200]
  ]) {
    const res = await app.inject({
      url: '/dashboard/metrics',
      headers: user ? { 'x-famila-user': user, 'x-famila-role': role } : {}
    })
    assert.equal(res.statusCode, code)
    if (code === 200) assert.equal(res.json().user, 'yz')
  }
})

test('dashboard pages isolate signed accounts, redact owner-only fields and reject stale actions', async (t) => {
  const server = require('fastify')()
  server.get('/health', async (req) => ({
    accepting: true,
    incidents: { unreadCount: 1, recent: [{ title: '私人异常' }] }
  }))
  server.get('/scenes/recent', async () => ({ scenes: [{ id: 1, content: '私人剧幕' }] }))
  server.get('/tasks', async (req) => ({
    tasks: [{ instruction: req.headers['x-famila-user'] + ' <script>oops</script>', status: 'running' }]
  }))
  server.get('/dashboard/metrics', async (req) => ({
    user: req.headers['x-famila-user'],
    proxy: req.headers['x-famila-proxy'],
    budgetMicro: 1234567,
    today: { cost: [100], scopes: { dialogue: 100 } },
    week: { cost: [100], scopes: { dialogue: 100 } }
  }))
  let savedBudget = 5
  server.patch('/workbench/controls', async (req) => {
    if (typeof req.body?.dailyCny === 'number') savedBudget = req.body.dailyCny
    return { pausedExploration: false, pausedNetwork: false, pausedContact: false, dailyCny: savedBudget }
  })
  const agentUrl = await server.listen({ host: '127.0.0.1', port: 0 })
  const identities = ['yz', 'tester-01', 'tester_01'].map((userId) => ({
    userId,
    role: userId === 'yz' ? 'owner' : 'tester',
    code: 'test-' + userId + '-secret'
  }))
  const origin = 'https://dashboard.test'
  const app = mobileServer({ origin, agentUrl, agentToken: 'fixture', identities })
  t.after(async () => {
    await app.close()
    await server.close()
  })
  for (const url of ['/api/dashboard', '/api/dashboard/metrics', '/dashboard.js', '/dashboard.css'])
    assert.equal((await app.inject(url)).statusCode, 401)
  assert.equal(
    (await app.inject({ url: '/api/dashboard/budget', method: 'POST', headers: { origin }, payload: { dailyCny: 30 } }))
      .statusCode,
    401
  )
  assert.doesNotMatch((await app.inject('/dashboard')).body, /私人|board-details|budgetMicro/)
  for (const { userId, role, code } of identities) {
    const session = await app.inject({
      method: 'POST',
      url: '/session',
      headers: { origin },
      payload: { password: code }
    })
    const cookie = session.headers['set-cookie'].split(';')[0]
    const get = (url) => app.inject({ url, headers: { cookie, 'x-famila-user': 'yz', 'x-famila-role': 'owner' } })
    const page = await get('/dashboard')
    assert.match(page.body, /dashboard\.js/)
    assert.match(page.body, /&lt;script&gt;/)
    assert.doesNotMatch(page.body, /<script>oops/)
    const snap = (await get('/api/dashboard')).json()
    assert.equal(snap.state.identity.userId, userId)
    assert.ok(snap.details.includes(userId + ' &lt;'))
    const metrics = (await get('/api/dashboard/metrics')).json()
    assert.equal(metrics.user, userId)
    assert.equal(metrics.proxy, 'mobile-multiuser')
    if (role === 'tester') {
      assert.doesNotMatch(
        page.body + JSON.stringify(snap) + JSON.stringify(metrics),
        /私人|budgetMicro|cost|scopes|incidents|lastScene/
      )
      assert.equal(
        (
          await app.inject({
            url: '/api/tasks/a/reannounce',
            method: 'POST',
            headers: { cookie, origin, 'x-dashboard-user': 'yz' }
          })
        ).statusCode,
        401
      )
      assert.equal(
        (await app.inject({ url: '/api/incidents/ack', method: 'POST', headers: { cookie, origin } })).statusCode,
        403
      )
      assert.equal(
        (
          await app.inject({
            url: '/api/dashboard/budget',
            method: 'POST',
            headers: { cookie, origin },
            payload: { dailyCny: 30 }
          })
        ).statusCode,
        403
      )
    } else {
      assert.match(snap.details, /私人剧幕/)
      assert.equal(metrics.budgetMicro, 1234567)
      assert.equal(
        (
          await app.inject({
            url: '/api/dashboard/budget',
            method: 'POST',
            headers: { cookie, origin, 'x-dashboard-user': 'tester-01' },
            payload: { dailyCny: 30 }
          })
        ).statusCode,
        401
      )
      for (const bad of [{ dailyCny: -1 }, { dailyCny: 100001 }, { dailyCny: 'abc' }, {}]) {
        assert.equal(
          (
            await app.inject({
              url: '/api/dashboard/budget',
              method: 'POST',
              headers: { cookie, origin },
              payload: bad
            })
          ).statusCode,
          400
        )
      }
      const ok = await app.inject({
        url: '/api/dashboard/budget',
        method: 'POST',
        headers: { cookie, origin, 'x-dashboard-user': 'yz' },
        payload: { dailyCny: 30 }
      })
      assert.equal(ok.statusCode, 200)
      assert.deepEqual(ok.json(), { dailyCny: 30, budgetMicro: 30000000 })
      assert.equal(savedBudget, 30)
    }
  }
})
