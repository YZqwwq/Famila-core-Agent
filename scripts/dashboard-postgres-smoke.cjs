// Single HDSI instance at a time, independent retained schemas on the remote test database.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { mkdtemp } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { loadRuntimeConfig } = require('../dist/runtime/config')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { resolveModelPoolProviders } = require('../dist/runtime/hdsi/modelPool')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { createFamilaServer } = require('../dist/server')
const { mobileServer } = require('../apps/mobile-web/server.cjs')

async function main() {
  const { core } = loadRuntimeConfig()
  assert.equal(process.env.FAMILA_DB_ENV, 'test')
  assert.notEqual(process.env.NODE_ENV, 'production')
  const modelPool = resolveModelPoolProviders(core.model).filter(
    (p) => p.kind === 'google' && p.model === 'gemini-4-hydrogen'
  )
  assert.ok(modelPool.length)
  const base = 'dash_' + randomUUID().replaceAll('-', '')
  const dir = await mkdtemp(join(tmpdir(), 'famila-dashboard-'))
  process.env.FAMILA_MEDIA_ROOT = join(dir, 'media')
  process.env.FAMILA_MEMORY_AUTO = '0'
  process.env.FAMILA_TEST_PG_SLOW_LINK = '1'
  const origin = 'https://dashboard.test'
  const token = randomUUID()
  let ownerDocument
  for (const userId of ['yz', 'tester-01']) {
    const owner = userId === 'yz'
    const role = owner ? 'owner' : 'tester'
    const schema = owner ? base : base + '_t'
    const db = await HdsiDatabase.postgres('test', console.error, { schema })
    let rt, app, mobile
    try {
      assert.deepEqual((await db.all('SELECT current_database() AS db,current_schema() AS name'))[0], {
        db: 'famila_test',
        name: schema
      })
      console.log('famila_test', schema, role)
      rt = await startHdsiRuntime(
        { ...core, dataDirectory: join(dir, userId) },
        {
          databaseSchema: schema,
          mediaUserId: userId,
          databaseStage: 'test',
          mode: 'native',
          evaluation: true,
          normalizedTransport: true,
          sceneActions: { tools: [] },
          userPortrait: false,
          modelPool
        }
      )
      const requestId = randomUUID()
      await rt.sendEvent({
        id: requestId,
        type: 'user_message',
        source: 'user',
        payload: { text: '下午好，能用一句话跟我打个招呼吗？' }
      })
      const [receipt] = await db.all(
        `SELECT b.id, b.created, MIN(o.created) AS sent FROM inbox i
        JOIN event_batches b ON b.id=i.batch_id JOIN outbox o ON o.batch_id=b.id
        WHERE i.client_id=? AND b.status='completed' GROUP BY b.id,b.created`,
        requestId
      )
      assert.ok(receipt?.sent)
      if (owner) {
        await rt.documents.author(
          receipt.id,
          '整理好了。',
          { title: '仪表盘验收', summary: '摘要', markdown: '# 仪表盘验收\n\n仅主人可读的正文。' },
          []
        )
        const cards = await db.transaction((q) => rt.documents.bind(q, receipt.id, '整理好了。', requestId))
        ownerDocument = cards[0].id
      }
      // Stand in for the manager so the owner and tester workers never run concurrently.
      app = createFamilaServer(
        {
          getStatus: () => rt.getStatus(),
          listTasks: rt.listTasks,
          recentScenes: rt.recentScenes,
          resolveRuntime: async (identity) => {
            assert.deepEqual(identity, { userId, role })
            return rt
          },
          drain: async () => {},
          close: async () => {}
        },
        { token }
      )
      const agentUrl = await app.listen({ host: '127.0.0.1', port: 0 })
      const password = randomUUID()
      mobile = mobileServer({
        agentUrl,
        agentToken: token,
        origin,
        identities: [{ userId, role, code: password }],
        sessionSecret: randomUUID()
      })
      const login = await mobile.inject({
        url: '/session',
        method: 'POST',
        headers: { origin },
        payload: { password }
      })
      assert.equal(login.statusCode, 204)
      const headers = { cookie: login.headers['set-cookie'].split(';')[0], 'x-dashboard-user': userId }
      const get = (url) => mobile.inject({ url, headers })
      assert.equal((await get('/dashboard')).statusCode, 200)
      const snapshot = (await get('/api/dashboard')).json()
      assert.equal(snapshot.state.identity.userId, userId)
      assert.equal(snapshot.state.agentOnline, true)
      assert.equal('incidents' in snapshot.state, owner)
      const res = await get('/api/dashboard/metrics')
      assert.equal(res.statusCode, 200)
      const metrics = res.json()
      assert.equal(
        metrics.week.talk.reduce((a, b) => a + b, 0),
        1
      )
      assert.equal(metrics.week.medianMs, receipt.sent - receipt.created)
      assert.equal('budgetMicro' in metrics, owner)
      assert.equal('cost' in metrics.week, owner)
      assert.equal('scopes' in metrics.today, owner)
      assert.equal(
        metrics.documents.some((doc) => doc.id === ownerDocument),
        owner
      )
      assert.ok(!res.body.includes('仅主人可读的正文'))
      if (owner) {
        const charged = Number(
          (await db.all('SELECT SUM(charged_micro) AS n FROM famila_usage WHERE created<=?', metrics.at))[0].n
        )
        assert.ok(charged > 0)
        assert.equal(
          metrics.week.cost.reduce((a, b) => a + b, 0),
          charged
        )
        assert.equal(
          Object.values(metrics.week.scopes).reduce((a, b) => a + b, 0),
          charged
        )
        console.log('owner charged_micro', charged)
      }
      assert.equal((await get('/api/documents/' + ownerDocument)).statusCode, owner ? 200 : 404)
      console.log(
        role,
        'real turn, latency, accounting visibility and document isolation passed',
        metrics.week.medianMs
      )
    } finally {
      try {
        await mobile?.close()
        await app?.close()
      } finally {
        try {
          await rt?.close()
        } finally {
          await db.close()
        }
      }
    }
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
