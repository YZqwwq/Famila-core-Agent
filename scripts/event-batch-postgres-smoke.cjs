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
  while (!(await check())) { if (Date.now() - start > 25000) throw Error('Timed out: ' + label); await sleep(20) }
}
function connection(stage) { const { connection, connect_timeout, ...config } = postgresConfig(stage); return new Client({ ...config, connectionTimeoutMillis: 8000, options: '-c search_path=famila' }) }

async function main() {
  process.loadEnvFile('.env')
  assert.equal(databaseStage(), 'test')
  assert.notEqual(process.env.NODE_ENV, 'production')
  const marker = randomUUID()
  const directory = path.resolve('evals/companion_zh/reports/event-batches-' + marker)
  fs.mkdirSync(directory, { recursive: true })
  // Leave room for remote transaction latency between separate HTTP admissions.
  const windowMs = 1000
  const report = { marker, database: 'famila_test', windowMs, status: 'pending', checks: {} }
  const mainRequests = [], gates = []
  let held, app, runtime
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
      const reply = '这组事件已收到。'
      text = JSON.stringify({ script: user ? '她把同时出现的信息放在一起看，发出：<say id="r">' + reply + '</say>。' : '她读完电脑返回的两份信息，把这次观察留在当前场景里，继续手边的事。',
        interaction: { seen: user, reply: user ? { mode: 'immediate', content: reply } : { mode: 'none' } }, alter: 0 })
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const options = { dataDirectory: directory, model: { model: 'fixture', modelKey: 'fixture', baseURL: 'http://127.0.0.1:' + provider.address().port } }
  const start = async () => {
    runtime = await startHdsiRuntime(options, { databaseStage: 'test', mode: 'native', evaluation: true, normalizedTransport: true, eventBatchWindowMs: windowMs })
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
    await publish(later)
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
      assert.equal(count.rows[0].n, 1, 'A raw event was recorded more than once')
      const sources = await client.query("SELECT kind FROM famila.interlude_script_entry WHERE metadata->>'messageId'=$1", [eventStorageId(input.id)])
      assert.deepEqual(sources.rows.map(row => row.kind), [input.type === 'user_message' ? 'user-message' : 'world-event'], 'Recovery changed the source event type')
    }
    report.checks.oneScenePerGroup = true; report.checks.rawEventsOnce = true; report.checks.deliveriesMatchDecision = true
    await app.close(); app = undefined; runtime = undefined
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
