const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { Client } = require('pg')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { createFamilaServer } = require('../dist/server')
const { databaseStage, postgresConfig } = require('../dist/runtime/hdsi/postgres')
const { eventStorageId } = require('../dist/runtime/events/eventPool')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const gate = () => { let release; const promise = new Promise(resolve => { release = resolve }); return { promise, release } }
async function until(check, label) {
  const start = Date.now()
  while (!(await check())) { if (Date.now() - start > 45000) throw Error('Timed out: ' + label); await sleep(120) }
}
function connection(stage) { const { connection, connect_timeout, ...config } = postgresConfig(stage); return new Client({ ...config, connectionTimeoutMillis: 8000, options: '-c search_path=famila' }) }

async function main() {
  process.loadEnvFile('.env')
  assert.equal(databaseStage(), 'test')
  assert.notEqual(process.env.NODE_ENV, 'production')
  const marker = randomUUID()
  const directory = path.resolve('evals/companion_zh/reports/event-batches-' + marker)
  fs.mkdirSync(directory, { recursive: true })
  // Leave room for remote transaction latency between separate HTTP admissions over SSH.
  const windowMs = Number(process.env.FAMILA_SMOKE_WINDOW_MS ?? 2000)
  const report = { marker, database: 'famila_test', windowMs, status: 'pending', checks: {} }
  const mainRequests = [], gates = []
  let closeSearchDecision = false
  let held, app, runtime, searchTaskId
  const searchCalls = []
  const provider = createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk
    const body = JSON.parse(raw)
    let text = '{}'
    if (body.messages.some(m => typeof m.content === 'string' && m.content.includes('living stage script'))) {
      const context = JSON.parse(body.messages.find(m => m.role === 'user').content)
      const batch = context.incomingEvent.event.batch
      assert.ok(batch && batch.events.length, 'HDSI did not receive a whole event group')
      const record = { id: batch.id, eventIds: batch.events.map(e => e.id), types: batch.events.map(e => e.type) }
      mainRequests.push(record)
      if (held && record.eventIds.includes(held.id)) { held.started.release(); await held.finish.promise }
      if (response.destroyed) return
      const user = batch.events.some(e => e.type === 'user_message')
      const command = batch.events.find(e => e.type === 'user_message')?.payload?.text
      const drafted = body.messages.some(m => m.role === 'assistant')
      const startSearch = command === '搜索周末展览' || command === '搜索音乐会'
      const reply = startSearch ? '行，我看看周末有哪些。' : '这组事件已收到。'
      text = JSON.stringify({ script: user ? '她把同时出现的信息放在一起看，发出：<say id="r">' + reply + '</say>。' : '她读完电脑返回的两份信息，把这次观察留在当前场景里，继续手边的事。',
        editorEffect: 'none', interaction: { seen: user, reply: user ? { mode: 'immediate', content: reply } : { mode: 'none' } }, alter: 0 })
      if (!drafted && startSearch) text = '【工具调用：搜索公开信息】\n问题：' + command + '\n【工具结束】'
      if (!drafted && command === '离地铁近一点') text = '【工具调用：调整搜索】\n编号：' + searchTaskId + '\n问题：周末展览，离地铁近\n【工具结束】'
      if (!drafted && closeSearchDecision && command === '算了，不用查了') text = '【工具调用：取消搜索】\n编号：' + searchTaskId + '\n【工具结束】'
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const options = { dataDirectory: directory, model: { model: 'fixture', modelKey: 'fixture', baseURL: 'http://127.0.0.1:' + provider.address().port } }
  const start = async (sceneActions) => {
    runtime = await startHdsiRuntime(options, { databaseStage: 'test', mode: 'native', evaluation: true, normalizedTransport: true, eventBatchWindowMs: windowMs, sceneActions })
    app = createFamilaServer(runtime)
  }
  const event = (suffix, type) => ({ id: 'batch-test-' + marker + '-' + suffix, type, source: 'fixture-' + type,
    payload: type === 'user_message' ? { text: '同时到达的用户消息 ' + marker } : { marker, result: suffix } })
  const first = [event('user', 'user_message'), event('tool', 'tool_result'), event('agent', 'agent_result')]
  const later = [event('later-tool', 'tool_result'), event('later-agent', 'agent_result')]
  const crashing = [event('crash-user', 'user_message'), event('crash-tool', 'tool_result')]
  const afterCrash = [event('after-crash-tool', 'tool_result'), event('after-crash-agent', 'agent_result')]
  const inputs = [...first, ...later, ...crashing, ...afterCrash]
  const publish = async events => {
    const response = await app.inject({ method: 'POST', url: '/events', payload: { events } })
    assert.equal(response.statusCode, 202, response.body)
  }
  const completed = async events => {
    const snapshot = await runtime.getEvents()
    return events.every(e => snapshot.events.find(row => row.eventId === e.id)?.status === 'completed')
  }
  const client = connection('test')
  try {
    await client.connect()
    assert.equal((await client.query('SELECT current_database() AS db')).rows[0].db, 'famila_test')
    await start()
    held = { id: first[0].id, started: gate(), finish: gate() }; gates.push(held)
    await publish(first.slice(0, 2))
    await sleep(20)
    await publish(first.slice(2))
    await until(() => mainRequests.some(r => r.eventIds.includes(held.id)), 'model received sealed group')
    assert.deepEqual(mainRequests[0].eventIds, first.map(e => e.id))
    assert.deepEqual(mainRequests[0].types, ['user_message', 'tool_result', 'agent_result'])
    for (const event of later) await publish([event])
    await sleep(300)
    assert.equal(mainRequests.length, 1, 'A later group entered HDSI before the active group finished')
    const health = async () => (await app.inject({ method: 'GET', url: '/health' })).json().eventPool
    const active = await health()
    assert.equal(active.activeBatchId, mainRequests[0].id)
    assert.equal(active.progress.stage, 'model_wait')
    assert.ok(active.progress.lastProgressAt >= active.progress.stageStartedAt && active.progress.stageStartedAt > 0)
    await sleep(300)
    assert.deepEqual((await health()).progress, active.progress)
    const waiting = await runtime.getEvents()
    assert.ok(later.every(e => waiting.events.find(row => row.eventId === e.id).status === 'queued'))
    held.finish.release(); held = undefined
    await until(async () => {
      const receipt = (await health()).lastReceipt
      if (receipt?.batchId !== active.activeBatchId || !receipt.settledAt) return false
      const times = [receipt.dispatchedAt, receipt.sentAt, receipt.receivedAt, receipt.handlingAt, receipt.settledAt]
      assert.ok(times.every((t, i) => Number.isSafeInteger(t) && t > 0 && (!i || t >= times[i - 1])))
      report.firstBatchReceipt = receipt
      return true
    }, 'first batch receipt timings')
    await until(() => completed([...first, ...later]), 'two event groups')
    assert.equal(mainRequests.length, 2)
    assert.deepEqual(mainRequests[1].eventIds, later.map(e => e.id))
    await until(async () => (await health()).progress === null, 'idle progress cleared')
    report.checks.batchProgress = true
    report.checks.mixedGroup = true; report.checks.laterEventsWait = true
    await publish(first)
    await sleep(300)
    assert.equal(mainRequests.length, 2, 'Duplicate events generated another scene')
    const conflict = await app.inject({ method: 'POST', url: '/events', payload: { events: [{ ...first[0], payload: { text: 'different' } }] } })
    assert.equal(conflict.statusCode, 400)
    report.checks.dedupe = true

    held = { id: crashing[0].id, started: gate(), finish: gate() }; gates.push(held)
    await publish(crashing)
    await until(() => mainRequests.some(r => r.eventIds.includes(held.id)), 'model received sealed group')
    const interruptedBatch = mainRequests[2].id
    runtime.child.kill('SIGKILL')
    await until(() => !runtime.getStatus().accepting, 'worker crash')
    await app.close(); app = undefined; runtime = undefined
    held.finish.release(); held = undefined
    await start()
    await publish(afterCrash)
    await until(() => completed([...crashing, ...afterCrash]), 'recovered group and later group')
    assert.equal(mainRequests[3].id, interruptedBatch)
    assert.deepEqual(mainRequests[3].eventIds, crashing.map(e => e.id), 'Recovery absorbed later events into the sealed group')
    assert.deepEqual(mainRequests[4].eventIds, afterCrash.map(e => e.id))
    report.checks.crashPreservesMembership = true

    await app.close(); app = undefined; runtime = undefined
    const completedBatch = mainRequests[4].id
    await client.query('BEGIN')
    await client.query("UPDATE event_batches SET status='processing',completed=NULL WHERE id=$1", [completedBatch])
    await client.query("UPDATE inbox SET status='processing' WHERE batch_id=$1", [completedBatch])
    await client.query('COMMIT')
    const callsBefore = mainRequests.length
    await start()
    await until(() => completed(afterCrash), 'native commit acknowledgement recovery')
    assert.equal(mainRequests.length, callsBefore, 'A committed scene was generated again after acknowledgement recovery')
    report.checks.commitAcknowledgementRecovery = true
    const snapshot = await runtime.getEvents()
    const own = snapshot.events.filter(e => inputs.some(input => input.id === e.eventId))
    assert.equal(own.length, inputs.length)
    const batchIds = [...new Set(own.map(e => e.batchId))]
    assert.equal(batchIds.length, 4)
    for (const batchId of batchIds) {
      const scripts = await client.query("SELECT id,metadata->'eventIds' AS ids,metadata->>'eventBatchSettled' AS settled FROM famila.interlude_script_entry WHERE kind='script' AND metadata->>'eventBatchId'=$1", [batchId])
      assert.equal(scripts.rows.length, 1, 'An event group must commit exactly one native scene')
      assert.equal(scripts.rows[0].settled, 'true')
      const members = own.filter(e => e.batchId === batchId).map(e => e.eventId)
      assert.deepEqual(scripts.rows[0].ids, members)
      const outgoing = await client.query('SELECT content FROM famila.outbox WHERE batch_id=$1', [batchId])
      const hasUser = own.some(e => e.batchId === batchId && e.type === 'user_message')
      assert.deepEqual(outgoing.rows.map(row => row.content), hasUser ? ['这组事件已收到。'] : [], 'Actual deliveries must match the scene reply decision')
    }
    for (const input of inputs) {
      const count = await client.query("SELECT count(*)::int AS n FROM famila.interlude_script_entry WHERE metadata->>'eventId'=$1", [input.id])
      const sources = await client.query("SELECT kind FROM famila.interlude_script_entry WHERE metadata->>'messageId'=$1", [eventStorageId(input.id)])
      if (input.type === 'user_message') {
        assert.equal(count.rows[0].n, 1, 'A user event must be recorded once in the world stream')
        assert.deepEqual(sources.rows.map(row => row.kind), ['user-message'], 'Recovery changed the user event type')
      } else {
        assert.equal(count.rows[0].n, 0, 'Raw tool/agent return events must not be written into the world script stream')
        assert.deepEqual(sources.rows, [], 'Raw tool/agent return events must stay in the event pool')
      }
    }
    report.checks.oneScenePerGroup = true; report.checks.rawEventsOnce = true; report.checks.deliveriesMatchDecision = true
    const taskId = 'job-' + marker
    const taskUrl = '/tasks/' + taskId
    const taskRequest = (method, url, payload) => app.inject({ method, url, payload })
    const task = { id: taskId, requestId: first[0].id, instruction: 'fixture analysis' }
    assert.equal((await taskRequest('POST', '/tasks', task)).statusCode, 404)
    // Exercise the internal ledger independently of the public observation surface.
    assert.equal((await runtime.tasks.create(task)).status, 'queued')
    const update = (revision, status, summary) => runtime.tasks.update(taskId, { revision, status, summary })
    assert.equal((await update(0, 'running', 'started')).revision, 1)
    assert.equal((await update(0, 'running', 'started')).revision, 1)
    await assert.rejects(update(0, 'completed', 'stale'), { statusCode: 409 })
    await app.close()
    await start()
    assert.equal((await taskRequest('GET', taskUrl)).json().status, 'running')
    assert.equal((await update(1, 'cancelled', 'stopped')).revision, 2)
    await assert.rejects(update(2, 'completed', 'late'), { statusCode: 409 })
    await until(async () => {
      const events = (await runtime.getEvents()).events.filter(e => e.payload?.taskId === taskId)
      return events.length === 2 && events.every(e => e.status === 'completed' && e.correlationId === task.requestId)
    }, 'task updates committed through HDSI')
    const history = await client.query('SELECT status FROM famila.background_task_updates WHERE task_id=$1 ORDER BY revision', [taskId])
    assert.deepEqual(history.rows.map(row => row.status), ['running', 'cancelled'])
    report.checks.taskLifecycle = true
    const origin = 'https://mobile.example'
    const mobile = require('../apps/mobile-web/server.cjs').mobileServer({
      agentUrl: await app.listen({ host: '127.0.0.1', port: 0 }), agentToken: 'fixture', origin, passphrase: marker,
    })
    try {
      const mobileUrl = await mobile.listen({host:'127.0.0.1',port:0})
      const dashboard = await mobile.inject('/dashboard')
      assert.equal(dashboard.statusCode, 200)
      assert.match(dashboard.body, /仪表盘/)
      assert.doesNotMatch(dashboard.body, /访问口令/)
      assert.equal((await mobile.inject('/')).statusCode, 401)
      assert.equal((await mobile.inject('/feed')).statusCode, 401)
      const login = await mobile.inject({method:'POST',url:'/session',headers:{origin},payload:{password:marker}})
      assert.equal(login.statusCode, 204)
      const cookie = login.headers['set-cookie'].split(';')[0]
      const headers = { cookie, origin }
      assert.match((await mobile.inject({url:'/dashboard', headers})).body, /服务状态/)
      const page = () => mobile.inject({url:'/', headers})
      const cursor = (await page()).body.match(/data-cursor="(\d+)"/)[1]
      const payload = { id: randomUUID(), text: 'mobile <test> ' + marker }
      for (let i = 0; i < 2; i++) assert.equal((await mobile.inject({method:'POST',url:'/say',headers,payload})).statusCode, 202)
      await until(() => completed([{ id:payload.id }]), 'mobile chat settled')
      const html = (await page()).body
      assert.equal(html.split(payload.id).length - 1, 1)
      assert.ok(html.includes('mobile &lt;test&gt; ' + marker))
      const stop = new AbortController()
      try {
        const feed = await fetch(mobileUrl + '/feed?after=' + cursor, {headers:{cookie},signal:AbortSignal.any([stop.signal,AbortSignal.timeout(10000)])})
        let frames = ''
        for await (const chunk of feed.body) {
          frames += Buffer.from(chunk).toString()
          if (frames.includes(payload.id)) break
        }
        assert.ok(frames.includes('event: bubble') && frames.includes(payload.id))
      } finally { stop.abort() }
      report.checks.mobileChat = true
    } finally { await mobile.close() }
    await app.close(); app = undefined; runtime = undefined
    const searchActions = { tools: [{ name: '搜索公开信息', readOnly: true, fields: ['问题'], description: 'fixture',
      async execute(fields, { signal }) {
        const call = { query: fields.问题, signal, finish: gate() }
        searchCalls.push(call)
        signal.addEventListener('abort', call.finish.release, { once: true })
        await call.finish.promise
        return { ok: true, summary: fields.问题, sources: [{ title: 'fixture', url: 'https://example.org/fixture' }] }
      } }] }
    await start(searchActions)
    const chat = text => runtime.sendMessage({ text, requestId: 'search-chat-' + randomUUID() })
    const searchRow = async query => (await client.query('SELECT t.* FROM famila.background_tasks t JOIN famila.background_searches s ON s.id=t.id WHERE t.request_id=$1', [query])).rows[0]
    const firstSearchId = randomUUID()
    await runtime.sendMessage({ text: '搜索周末展览', requestId: firstSearchId })
    await until(() => searchCalls.length === 1, 'background search started')
    searchTaskId = (await searchRow(firstSearchId)).id
    await chat('离地铁近一点')
    await until(() => searchCalls.length === 2, 'search amended')
    assert.ok(searchCalls[0].signal.aborted)
    assert.match(searchCalls[1].query, /地铁/)
    await app.close()
    assert.ok(searchCalls[1].signal.aborted)
    await start(searchActions)
    await until(() => searchCalls.length === 3, 'resume durable search')
    assert.equal(searchCalls[2].query, searchCalls[1].query)
    searchCalls[2].finish.release()
    await until(async () => (await searchRow(firstSearchId)).status === 'completed', 'revised result')
    assert.match((await searchRow(firstSearchId)).summary, /example.org/)
    const secondSearchId = randomUUID()
    await runtime.sendMessage({ text: '搜索音乐会', requestId: secondSearchId })
    await until(() => searchCalls.length === 4, 'second search')
    searchTaskId = (await searchRow(secondSearchId)).id
    const direct = await taskRequest('POST', '/tasks/' + searchTaskId + '/updates', { revision: 1, status: 'cancelled', summary: 'stop' })
    assert.equal(direct.statusCode, 404)
    await chat('算了，不用查了')
    assert.equal((await searchRow(secondSearchId)).status, 'running')
    assert.equal(searchCalls[3].signal.aborted, false)
    closeSearchDecision = true
    await chat('算了，不用查了')
    await until(() => searchCalls[3].signal.aborted, 'cancel reached executor')
    await app.close(); app = undefined; runtime = undefined
    assert.equal((await searchRow(secondSearchId)).status, 'cancelled')
    const resultEvents = await client.query("SELECT correlation_id,payload,status FROM famila.inbox WHERE source='background_tasks' AND correlation_id=ANY($1::text[])", [[firstSearchId,secondSearchId]])
    const terminal = resultEvents.rows.map(r => ({ ...r, payload: JSON.parse(r.payload) })).filter(r => ['completed','failed','cancelled'].includes(r.payload.status))
    assert.equal(terminal.length, 2)
    assert.ok(terminal.every(r => r.status === 'completed'))
    assert.ok(terminal.some(r => r.correlation_id === firstSearchId && r.payload.status === 'completed' && r.payload.summary.includes('地铁')))
    assert.ok(terminal.some(r => r.correlation_id === secondSearchId && r.payload.status === 'cancelled'))
    report.checks.backgroundSearch = true
    const lock = await client.query('SELECT pg_try_advisory_lock(197801,1) AS acquired')
    assert.equal(lock.rows[0].acquired, true)
    await client.query('SELECT pg_advisory_unlock(197801,1)')
    report.checks.closed = true
    const production = connection('prod')
    try {
      await production.connect()
      const count = await production.query('SELECT count(*)::int AS n FROM famila.inbox WHERE client_id=ANY($1::text[])', [inputs.map(e => e.id)])
      assert.equal(count.rows[0].n, 0)
      report.checks.productionUntouched = true
    } finally { await production.end() }
    report.status = 'ok'; report.groups = batchIds; report.mainRequests = mainRequests
    console.log('PostgreSQL event batches passed mixed grouping, serial handoff, dedupe, crash recovery and commit acknowledgement recovery.')
  } catch (error) {
    report.status = 'failed'; report.error = error.message
    throw error
  } finally {
    for (const item of gates) item.finish.release()
    await app?.close()
    await client.end()
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve))
    fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(report, null, 2))
    console.log('Report: ' + path.join(directory, 'result.json'))
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
