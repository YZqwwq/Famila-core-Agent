const assert = require('node:assert/strict')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')

const { ModelProviderPool } = require('../dist/runtime/hdsi/modelPool')
const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
const { IncidentLog } = require('../dist/runtime/hdsi/incidentLog')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { EventPool } = require('../dist/runtime/events/eventPool')
const { TaskCoordinator } = require('../dist/runtime/tasks/taskCoordinator')
const { createFamilaServer } = require('../dist/server')
const { mobileServer } = require('../apps/mobile-web/server.cjs')

async function listenJsonServer(handler) {
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    try {
      const result = await handler(req, body)
      res.writeHead(result.status ?? 200, { 'Content-Type': 'application/json', ...(result.headers ?? {}) })
      res.end(JSON.stringify(result.body))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: err.message } }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    baseURL: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famila-resilience-test-'))
  try {
    // 1. Semantic failover: Gemini returns HTTP 200 with unusable JSON -> SceneGateway fails over to Qwen in the same turn.
    {
      let geminiHits = 0
      let qwenHits = 0
      const failoverEvents = []
      const geminiSrv = await listenJsonServer(() => {
        geminiHits++
        return {
          status: 200,
          body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"reply":"缺少script字段"}' } }] }
        }
      })
      const qwenSrv = await listenJsonServer(() => {
        qwenHits++
        return {
          status: 200,
          body: {
            choices: [{
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  script: '她换到备用通道后顺利回复了一句。',
                  interaction: { seen: true, reply: { mode: 'immediate', content: '备用通道接管成功' } },
                  alter: 0
                })
              }
            }]
          }
        }
      })
      const pool = new ModelProviderPool([
        { id: 'gemini-primary', label: 'Google Gemini', kind: 'google', baseURL: geminiSrv.baseURL, apiKey: 'g', model: 'gemini-4-hydrogen', priority: 1, reasoningEffort: 'low' },
        { id: 'qwen-fallback', label: 'Qwen (DashScope)', kind: 'dashscope', baseURL: qwenSrv.baseURL, apiKey: 'q', model: 'qwen3.8-max', priority: 2, enableThinking: false }
      ])
      pool.onFailover(ev => failoverEvents.push(ev))
      const gateway = new SceneGateway({}, path.join(tmpDir, 'semantic-gw.sqlite'), { tools: [] }, undefined, undefined, undefined, pool)
      try {
        const conn = await gateway.start()
        const batchId = 'event-batch-semantic-1'
        const res = await fetch(`${conn.baseURL}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${conn.modelKey}` },
          body: JSON.stringify({
            model: 'gemini-4-hydrogen',
            messages: [
              { role: 'system', content: 'You are authoring a living stage script.' },
              { role: 'user', content: JSON.stringify({ authoringWindow: { phase: 'user-message' }, incomingEvent: { event: { content: '下午好', batch: { id: batchId, events: [] } } } }) }
            ]
          })
        })
        assert.equal(res.status, 200)
        const payload = await res.json()
        const parsed = JSON.parse(payload.choices[0].message.content)
        assert.equal(parsed.interaction.reply.content, '备用通道接管成功')
        assert.equal(geminiHits, 2) // 1 initial + 1 self-correction attempt, then semantic failover
        assert.equal(qwenHits, 1)
        assert.equal(failoverEvents.length, 1)
        assert.equal(failoverEvents[0].semantic, true)
        assert.equal(failoverEvents[0].fromModel, 'gemini-4-hydrogen')
        assert.equal(failoverEvents[0].toModel, 'qwen3.8-max')
        const deliveryMeta = gateway.getDeliveryMeta(batchId)
        assert.equal(deliveryMeta.failover, true)
        assert.equal(deliveryMeta.fromModel, 'gemini-4-hydrogen')
        assert.equal(deliveryMeta.model, 'qwen3.8-max')
        assert.equal(pool.getStatus().providers[0].healthy, false)
      } finally {
        await gateway.close()
        await geminiSrv.close()
        await qwenSrv.close()
      }
    }

    // 2. Durable IncidentLog persistence, threshold alert, redaction, and acknowledgeAll.
    {
      const dbPath = path.join(tmpDir, 'incidents.sqlite')
      const db = HdsiDatabase.sqlite(dbPath)
      try {
        const log = new IncidentLog(db)
        await log.initialize()
        await log.record({ category: 'model_failover', source: 'model-pool', title: '切换1', detail: 'Bearer secret-token-123 failed', modelFrom: 'gemini-4-hydrogen', modelTo: 'qwen3.8-max', recovered: true })
        await log.record({ category: 'model_failover', source: 'model-pool', title: '切换2', detail: 'timeout', modelFrom: 'gemini-4-hydrogen', modelTo: 'qwen3.8-max', recovered: true })
        assert.equal(log.getSummary().alertActive, false)
        await log.record({ category: 'mind_failure', source: 'scene-gateway', title: '主心智失败', detail: 'AIzaSySecretKey12345678901234567', recovered: false })
        const sum = log.getSummary()
        assert.equal(sum.unreadCount, 3)
        assert.equal(sum.unresolvedCount, 1)
        assert.equal(sum.alertActive, true)
        assert.ok(sum.recent[0].detail.includes('AIza[redacted]'))
        assert.ok(sum.recent[2].detail.includes('Bearer [redacted]'))

        const reloaded = new IncidentLog(db)
        await reloaded.initialize()
        assert.equal((await reloaded.list(10)).length, 3)

        const acked = await log.acknowledgeAll()
        assert.equal(acked.acknowledged, 3)
        assert.equal(log.getSummary().unreadCount, 0)
        assert.equal(log.getSummary().alertActive, false)
      } finally {
        await db.close()
      }
    }

    // 3. EventPool.requeueBatch + TaskCoordinator.reannounce keep subagent receipts from vanishing.
    {
      const db = HdsiDatabase.sqlite(path.join(tmpDir, 'receipt-retry.sqlite'))
      try {
        await db.run('CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, client_id TEXT UNIQUE, text TEXT NOT NULL, status TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)')
        await db.run('CREATE TABLE IF NOT EXISTS outbox (key TEXT PRIMARY KEY, inbox_id TEXT, content TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)')
        const pool = new EventPool(db, 0)
        await pool.initialize(false)
        const woke = []
        const failedNotifications = []
        const tasks = new TaskCoordinator(db, pool, id => woke.push(id), info => failedNotifications.push(info))
        await tasks.initialize()

        await tasks.create({ id: 'fast-abc', requestId: 'req-1', instruction: '查最新数据' })
        await tasks.update('fast-abc', { revision: 0, status: 'running', summary: '启动' }, undefined, { emitEvent: false })
        await tasks.update('fast-abc', { revision: 1, status: 'completed', summary: '查到关键结论' })
        assert.equal(woke.length, 1)

        const firstBatch = await pool.next(Date.now() + 1000)
        assert.ok(firstBatch.batch)
        assert.equal(firstBatch.batch.events[0].type, 'agent_result')

        // Simulate main-mind failure -> requeueBatch preserves the inbox row as queued for automatic retry
        await pool.requeueBatch(firstBatch.batch, 'transient gateway error')
        const secondBatch = await pool.next(Date.now() + 2000)
        assert.ok(secondBatch.batch)
        assert.notEqual(secondBatch.batch.id, firstBatch.batch.id)
        assert.equal(secondBatch.batch.events[0].eventId, firstBatch.batch.events[0].eventId)

        // Manual reannounce creates a brand new agent_result event
        const re = await tasks.reannounce('fast-abc')
        assert.ok(re.eventId.startsWith('task-reannounce-'))
        assert.equal(woke.length, 2)

        // Failed task triggers terminal callback for IncidentLog
        await tasks.create({ id: 'fast-err', requestId: 'req-2', instruction: '会失败的任务' })
        await tasks.update('fast-err', { revision: 0, status: 'running', summary: '开始' }, undefined, { emitEvent: false })
        await tasks.update('fast-err', { revision: 1, status: 'failed', summary: '超时退出' })
        assert.equal(failedNotifications.length, 1)
        assert.equal(failedNotifications[0].status, 'failed')
      } finally {
        await db.close()
      }
    }

    // 4. Server & mobile web: owner sees incidents + failover meta; tester cannot access incidents or see meta; CSS disables native selection.
    {
      let ackCalls = 0
      let reannounceCalls = []
      const fakeRuntime = {
        resolveRuntime: async () => fakeRuntime,
        getStatus: () => ({
          accepting: true,
          pendingRequests: 0,
          modelPool: {
            activeProviderId: 'qwen-primary',
            activeModel: 'qwen3.8-max',
            failoverCount: 1,
            providers: [
              { id: 'gemini-primary', label: 'Google Gemini', model: 'gemini-4-hydrogen', healthy: false },
              { id: 'qwen-primary', label: 'Qwen (DashScope)', model: 'qwen3.8-max', healthy: true }
            ]
          },
          incidents: {
            unreadCount: 1,
            unresolvedCount: 0,
            failoverUnreadCount: 1,
            consecutivePrimaryFailures: 1,
            alertActive: false,
            alertMessage: null,
            recent: [{ id: 'inc-1', category: 'model_failover', severity: 'warn', source: 'scene-gateway', title: '已切换备用', detail: 'timeout', modelFrom: 'gemini-4-hydrogen', modelTo: 'qwen3.8-max', recovered: true, acknowledged: false, created: Date.now() }]
          }
        }),
        listIncidents: async () => ({ summary: fakeRuntime.getStatus().incidents, incidents: fakeRuntime.getStatus().incidents.recent }),
        acknowledgeIncidents: async () => { ackCalls++; return { acknowledged: 1 } },
        listTasks: async () => [{ id: 'fast-1', instruction: '调研任务', revision: 2, status: 'completed', summary: '已完成', updatedAt: Date.now() }],
        reannounceTask: async id => { reannounceCalls.push(id); return { taskId: id, eventId: 'ev-1', status: 'completed' } },
        getChatSnapshot: async () => ({
          cursor: 2,
          messages: [
            { id: 'u1', role: 'user', content: '下午好', created: Date.now() - 1000, status: 'failed' },
            { id: '2', role: 'assistant', content: '备用通道回复', created: Date.now(), meta: { failover: true, model: 'qwen3.8-max', fromModel: 'gemini-4-hydrogen', reason: 'timeout' } }
          ]
        }),
        getHistory: async () => ({ messages: [], replies: [] }),
        sendMessage: async () => {},
        interrupt: () => ({ message: 'ok' }),
        drain: async () => {},
        close: async () => {}
      }

      const core = createFamilaServer(fakeRuntime, { token: 'core-tok', logger: false })
      await core.listen({ host: '127.0.0.1', port: 0 })
      const corePort = core.server.address().port
      const mobile = mobileServer({
        agentUrl: `http://127.0.0.1:${corePort}`,
        agentToken: 'core-tok',
        origin: 'http://127.0.0.1:4320',
        identities: [
          { userId: 'yz', role: 'owner', label: 'YZ', code: 'OWNER-CODE-12345678' },
          { userId: 'tester-01', role: 'tester', label: 'T1', code: 'TESTER-CODE-12345678' }
        ],
        releaseDir: tmpDir
      })
      try {
        // Core owner vs tester guards
        const ownerHealth = (await core.inject({ method: 'GET', url: '/health', headers: { authorization: 'Bearer core-tok', 'x-famila-user': 'yz', 'x-famila-role': 'owner' } })).json()
        assert.equal(ownerHealth.incidents.unreadCount, 1)
        const testerHealth = (await core.inject({ method: 'GET', url: '/health', headers: { authorization: 'Bearer core-tok', 'x-famila-user': 'tester-01', 'x-famila-role': 'tester' } })).json()
        assert.equal('incidents' in testerHealth, false)

        const ownerSnap = (await core.inject({ method: 'GET', url: '/chat/snapshot', headers: { authorization: 'Bearer core-tok', 'x-famila-user': 'yz', 'x-famila-role': 'owner' } })).json()
        assert.equal(ownerSnap.messages[0].status, 'failed')
        assert.equal(ownerSnap.messages[1].meta.failover, true)

        const testerSnap = (await core.inject({ method: 'GET', url: '/chat/snapshot', headers: { authorization: 'Bearer core-tok', 'x-famila-user': 'tester-01', 'x-famila-role': 'tester' } })).json()
        assert.equal('meta' in testerSnap.messages[1], false)

        const testerInc = await core.inject({ method: 'GET', url: '/incidents', headers: { authorization: 'Bearer core-tok', 'x-famila-user': 'tester-01', 'x-famila-role': 'tester' } })
        assert.equal(testerInc.statusCode, 403)

        const ownerAck = await core.inject({ method: 'POST', url: '/incidents/ack', headers: { authorization: 'Bearer core-tok', 'x-famila-user': 'yz', 'x-famila-role': 'owner' } })
        assert.equal(ownerAck.statusCode, 200)
        assert.equal(ackCalls, 1)

        const reRes = await core.inject({ method: 'POST', url: '/tasks/fast-1/reannounce', headers: { authorization: 'Bearer core-tok', 'x-famila-user': 'yz', 'x-famila-role': 'owner' } })
        assert.equal(reRes.statusCode, 200)
        assert.deepEqual(reannounceCalls, ['fast-1'])

        // Mobile web login as owner and verify HTML + CSS + /api/status
        const loginOwner = await mobile.inject({
          method: 'POST',
          url: '/session',
          headers: { origin: 'http://127.0.0.1:4320', 'content-type': 'application/json' },
          payload: { password: 'OWNER-CODE-12345678' }
        })
        assert.equal(loginOwner.statusCode, 204)
        const ownerCookie = loginOwner.headers['set-cookie'].split(';')[0]

        const chatPage = await mobile.inject({ method: 'GET', url: '/', headers: { cookie: ownerCookie } })
        assert.equal(chatPage.statusCode, 200)
        assert.ok(chatPage.body.includes('id="msg-menu"'))
        assert.ok(chatPage.body.includes('id="select-modal"'))
        assert.ok(chatPage.body.includes('id="quote-bar"'))
        assert.ok(chatPage.body.includes('data-status="failed"'))
        assert.ok(chatPage.body.includes('data-meta='))

        const cssRes = await mobile.inject({ method: 'GET', url: '/chat.css' })
        assert.equal(cssRes.statusCode, 200)
        assert.ok(cssRes.body.includes('user-select: none'))
        assert.ok(cssRes.body.includes('-webkit-touch-callout: none'))
        assert.ok(cssRes.body.includes('.selectable-text'))

        const ownerStatus = (await mobile.inject({ method: 'GET', url: '/api/status', headers: { cookie: ownerCookie } })).json()
        assert.equal(ownerStatus.runtime.onBackup, true)
        assert.equal(ownerStatus.incidents.unreadCount, 1)

        // Login as tester and confirm incidents & failover details are hidden
        const loginTester = await mobile.inject({
          method: 'POST',
          url: '/session',
          headers: { origin: 'http://127.0.0.1:4320', 'content-type': 'application/json' },
          payload: { password: 'TESTER-CODE-12345678' }
        })
        const testerCookie = loginTester.headers['set-cookie'].split(';')[0]
        const testerStatus = (await mobile.inject({ method: 'GET', url: '/api/status', headers: { cookie: testerCookie } })).json()
        assert.equal('incidents' in testerStatus, false)
        assert.equal('onBackup' in testerStatus.runtime, false)

        const testerAck = await mobile.inject({ method: 'POST', url: '/api/incidents/ack', headers: { origin: 'http://127.0.0.1:4320', cookie: testerCookie } })
        assert.equal(testerAck.statusCode, 403)
      } finally {
        await mobile.close()
        await core.close()
      }
    }

    console.log('resilience-observability.test.cjs: ALL 4 SUITES PASSED')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
