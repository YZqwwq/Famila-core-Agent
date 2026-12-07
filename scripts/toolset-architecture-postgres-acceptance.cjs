// Formal end-to-end acceptance for Minimal Resident Surface, Toolset Layer, and Unified BackgroundWorkManager
// against remote PostgreSQL famila_test with the real configured LLM and real external web lookup.
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { setTimeout: sleep } = require('node:timers/promises')
const { Client } = require('pg')
const { loadRuntimeConfig } = require('../dist/runtime/config')
const { startAgentRuntime } = require('../dist/runtime/startRuntime')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { postgresConfig } = require('../dist/runtime/hdsi/postgres')

function redact(text) {
  let out = String(text ?? '')
  for (const [k, v] of Object.entries(process.env)) {
    if (v && /KEY|TOKEN|PASSWORD|SECRET/i.test(k) && v.length >= 6) out = out.split(v).join('[redacted]')
  }
  return out.replace(/(?:sk-[\w-]{12,}|Bearer\s+\S+)/gi, '[redacted]')
}

function pgClient(stage) {
  const { connection, connect_timeout, ...cfg } = postgresConfig(stage)
  return new Client({ ...cfg, connectionTimeoutMillis: 8000, options: '-c search_path=famila' })
}

async function main() {
  const envOverrides = {
    FAMILA_TEST_PG_HOST: process.env.FAMILA_TEST_PG_HOST,
    FAMILA_TEST_PG_PORT: process.env.FAMILA_TEST_PG_PORT,
    FAMILA_PG_CA_FILE: process.env.FAMILA_PG_CA_FILE
  }
  const { core } = loadRuntimeConfig()
  for (const [k, v] of Object.entries(envOverrides)) if (v) process.env[k] = v
  process.env.FAMILA_DB_ENV = 'test'
  process.env.FAMILA_HDSI_MODE = 'native'
  process.env.FAMILA_HDSI_ACTIONS = '1'
  process.env.FAMILA_MARKET_TOOLS = '1'
  assert.notEqual(process.env.NODE_ENV, 'production', 'Acceptance must not run in production')

  const runId = randomUUID()
  const reportDir = path.resolve('evals/companion_zh/reports/toolset-architecture-' + runId)
  fs.mkdirSync(reportDir, { recursive: true })
  const dataDir = await mkdtemp(path.join(tmpdir(), 'famila-toolset-acc-'))

  // Transparent local observer proxy in front of the real upstream LLM to inspect injected tool schemas without altering traffic.
  const upstreamBase = core.model.baseURL.replace(/\/$/, '')
  const upstreamKey = core.model.modelKey
  const observedModelRequests = []
  const observer = createServer(async (req, res) => {
    try {
      let raw = ''
      for await (const chunk of req) raw += chunk
      let parsed = null
      try { parsed = JSON.parse(raw) } catch {}
      if (Array.isArray(parsed?.tools)) {
        let userPreview = ''
        try {
          const u = JSON.parse(parsed.messages?.find(m => m.role === 'user')?.content ?? '{}')
          userPreview = String(u?.incomingEvent?.event?.content ?? '').slice(0, 80)
        } catch {}
        observedModelRequests.push({
          at: Date.now(),
          userPreview,
          toolCount: parsed.tools.length,
          toolIds: parsed.tools.map(t => t?.function?.name),
          maxDescLen: Math.max(0, ...parsed.tools.map(t => String(t?.function?.description ?? '').length))
        })
      }
      const upstream = await fetch(upstreamBase + req.url, {
        method: req.method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${upstreamKey}`
        },
        body: raw,
        signal: AbortSignal.timeout(90000)
      })
      const respText = await upstream.text()
      res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json' })
      res.end(respText)
    } catch (err) {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Observer upstream proxy error' } }))
    }
  })
  await new Promise(resolve => observer.listen(0, '127.0.0.1', resolve))
  const proxyBaseURL = `http://127.0.0.1:${observer.address().port}`

  const db = await HdsiDatabase.postgres('test', err => console.error('PG_ERR', redact(err.message)))
  let runtime
  const startedAt = Date.now()
  const sentIds = []
  const report = {
    runId,
    database: 'famila_test',
    model: core.model.model,
    status: 'running',
    observedModelRequests: [],
    turns: []
  }

  try {
    const [dbInfo] = await db.all('SELECT current_database() AS db, current_user AS usr')
    assert.equal(dbInfo.db, 'famila_test')
    assert.equal(dbInfo.usr, 'famila_test_app')

    const watermark = async () => {
      const [inbox] = await db.all('SELECT coalesce(max(rowid),0) AS v FROM inbox').catch(() => [{ v: 0 }])
      const [outbox] = await db.all('SELECT coalesce(max(rowid),0) AS v FROM outbox').catch(() => [{ v: 0 }])
      const [scripts] = await db.all("SELECT coalesce(max(id),0) AS v FROM interlude_script_entry WHERE kind='script'").catch(() => [{ v: 0 }])
      const actionIds = new Set((await db.all('SELECT id FROM actions').catch(() => [])).map(r => r.id))
      return { inbox: Number(inbox.v), outbox: Number(outbox.v), scripts: Number(scripts.v), actionIds }
    }

    const base = await watermark()
    console.log('Connected to remote famila_test. Baseline watermark:', {
      inbox: base.inbox, outbox: base.outbox, scripts: base.scripts, actions: base.actionIds.size
    })

    // Start runtime pointing main model through observer. If local Codex test socket exists and no env override was given, enable it.
    const defaultCodexSock = path.resolve('.famila/codex-test.sock')
    if (!process.env.FAMILA_CODEX_TEST_URL && !process.env.FAMILA_CODEX_TEST_SOCKET && fs.existsSync(defaultCodexSock)) {
      process.env.FAMILA_CODEX_TEST_SOCKET = defaultCodexSock
    }
    runtime = await startAgentRuntime({
      ...core,
      dataDirectory: dataDir,
      model: { ...core.model, baseURL: proxyBaseURL }
    }, 'hdsi')

    // Drain any left-over pending events before starting our watermarked turns
    const drainDeadline = Date.now() + 30000
    while (runtime.getStatus().pendingRequests > 0 && Date.now() < drainDeadline) await sleep(300)

    // Turn 1: Ordinary daily chat -> verify minimal 5 resident tools, zero search tools, zero unopened drawers
    {
      const pre = await watermark()
      const obsStart = observedModelRequests.length
      const requestId = `toolset-${runId}-daily`
      sentIds.push(requestId)
      const t0 = Date.now()
      console.log(`\n>>> [daily-minimal] Sending (${requestId})...`)
      await runtime.sendMessage({ requestId, text: '刚泡了杯热茶坐下歇会儿，跟你说一声，不用查任何东西。' })
      const elapsedMs = Date.now() - t0
      const reqs = observedModelRequests.slice(obsStart)
      assert.ok(reqs.length >= 1, 'Daily turn must invoke scene model at least once')
      const firstToolIds = reqs[0].toolIds
      console.log('    resident toolIds:', firstToolIds, 'maxDescLen:', reqs[0].maxDescLen)
      assert.deepEqual(firstToolIds, [
        'get_current_time',
        'personal_note',
        'query_weather',
        'background_work',
        'open_toolset'
      ])
      assert.equal(firstToolIds.some(id => /search|ashare|document/.test(id)), false, 'No direct search or unopened drawer tools on daily turn')
      assert.ok(reqs[0].maxDescLen <= 36, 'Resident tool descriptions must stay concise')
      const outRows = await db.all('SELECT rowid, content FROM outbox WHERE rowid>? ORDER BY rowid', pre.outbox)
      const scriptRows = await db.all("SELECT id, content FROM interlude_script_entry WHERE kind='script' AND id>? ORDER BY id", pre.scripts)
      assert.ok(scriptRows.length >= 1, 'Daily turn must commit script')
      report.turns.push({ label: 'daily-minimal', requestId, elapsedMs, toolIds: firstToolIds, replies: outRows.map(r => redact(r.content)) })
    }

    // Turn 2: A-share topic -> verify A股投研 toolset auto-opens and executes real tools + persists unique run marker in famila_test
    {
      const pre = await watermark()
      const obsStart = observedModelRequests.length
      const requestId = `toolset-${runId}-market`
      const shortRun = runId.slice(0, 8)
      sentIds.push(requestId)
      const t0 = Date.now()
      console.log(`\n>>> [market-drawer] Sending (${requestId})...`)
      await runtime.sendMessage({
        requestId,
        text: `帮我把“半导体ETF(512480)”记进股市观察本，类型填ETF，代码512480，风格填“波段跟踪”，逻辑填“工具集验收记录-${shortRun}”，证伪条件填“放量跌破60日线”；存好后再读一次股市观察本确认这条记录在里面。`
      })
      const elapsedMs = Date.now() - t0
      const reqs = observedModelRequests.slice(obsStart)
      assert.ok(reqs.some(r => r.toolIds.includes('save_market_watch') && r.toolIds.includes('list_market_watch')), 'A股投研 toolset must open')
      const allActions = await db.all('SELECT id, status, result FROM actions')
      const newActions = allActions.filter(a => !pre.actionIds.has(a.id))
      assert.ok(newActions.length >= 1, 'Market turn must execute real market/watchlist tools')
      const [watchRow] = await db.all("SELECT code, thesis FROM market_watchlist WHERE code='512480'")
      assert.ok(watchRow && String(watchRow.thesis).includes(shortRun), 'market_watchlist in remote famila_test must persist this run marker')
      const outRows = await db.all('SELECT rowid, content FROM outbox WHERE rowid>? ORDER BY rowid', pre.outbox)
      console.log(`<<< [market-drawer] ${elapsedMs}ms | actions=${newActions.length} | watchThesis=${watchRow.thesis} | reply=${redact(outRows[0]?.content ?? '')}`)
      assert.ok(outRows.length >= 1, 'Market turn must deliver reply')
      report.turns.push({ label: 'market-drawer', requestId, elapsedMs, actionCount: newActions.length, watchThesis: watchRow.thesis, replies: outRows.map(r => redact(r.content)) })
    }

    // Turn 3: External web query -> verify zero direct search on mind, routes to unified background_work (fast-lane or Tokyo Codex), and delivers async result via EventPool
    {
      const pre = await watermark()
      const requestId = `toolset-${runId}-bgwork`
      sentIds.push(requestId)
      const t0 = Date.now()
      console.log(`\n>>> [background-work-external-query] Sending (${requestId})...`)
      await runtime.sendMessage({
        requestId,
        text: '帮我派个后台工作去网上查一下：MDN 文档里 HTTP 状态码 418 代表什么意思？受理后先回我一句，等后台查回来再告诉我结果。'
      })
      const dispatchElapsedMs = Date.now() - t0
      const [taskRow] = await db.all('SELECT id, status, revision, instruction FROM background_tasks WHERE request_id=?', requestId)
      assert.ok(taskRow, 'External query must create a durable background_tasks row via background_work')
      assert.match(taskRow.id, /^(?:fast|codex)-/, 'External lookup must route through BackgroundWorkManager')
      const lane = taskRow.id.startsWith('codex-') ? 'codex' : 'fast'
      console.log(`    dispatched lane=${lane} taskId=${taskRow.id} in ${dispatchElapsedMs}ms; waiting for async completion & HDSI follow-up...`)

      const deadline = Date.now() + 240000
      let completedTask = null
      let followUpReplies = []
      while (Date.now() < deadline) {
        const [cur] = await db.all('SELECT id, status, revision, summary FROM background_tasks WHERE id=?', taskRow.id)
        if (cur && ['completed', 'failed', 'cancelled'].includes(cur.status)) {
          completedTask = cur
          const [agentEvent] = await db.all(
            "SELECT client_id, status, batch_id FROM inbox WHERE correlation_id=? AND kind='agent_result' ORDER BY rowid DESC LIMIT 1",
            requestId
          )
          if (agentEvent?.status === 'completed' && agentEvent.batch_id) {
            followUpReplies = await db.all('SELECT rowid, content FROM outbox WHERE batch_id=? ORDER BY rowid', agentEvent.batch_id)
            break
          }
        }
        await sleep(1000)
      }
      assert.ok(completedTask, 'Background work task must reach terminal status')
      assert.equal(completedTask.status, 'completed', `Expected completed background lookup, got ${completedTask.status}: ${redact(completedTask.summary)}`)
      const parsedSummary = JSON.parse(completedTask.summary)
      if (lane === 'fast') {
        assert.ok(Array.isArray(parsedSummary.sources) && parsedSummary.sources.length >= 1, 'Fast-lane lookup must include verifiable URLs')
      } else {
        assert.ok(Array.isArray(parsedSummary.artifacts) && parsedSummary.artifacts.includes('report.md'), 'Codex lookup must deliver report.md')
      }
      const allTurnReplies = await db.all('SELECT rowid, content FROM outbox WHERE rowid>? ORDER BY rowid', pre.outbox)
      console.log(`<<< [background-work-external-query] lane=${lane} total=${Date.now() - t0}ms | totalBubbles=${allTurnReplies.length}`)
      for (const r of allTurnReplies) console.log('    bubble:', redact(r.content))
      report.turns.push({
        label: 'background-work-external-query',
        lane,
        requestId,
        taskId: taskRow.id,
        dispatchElapsedMs,
        totalElapsedMs: Date.now() - t0,
        summaryPreview: redact(parsedSummary.summary || '').slice(0, 300),
        artifacts: parsedSummary.artifacts ?? null,
        sourcesCount: parsedSummary.sources?.length ?? null,
        followUpDelivered: followUpReplies.length > 0,
        replies: allTurnReplies.map(r => redact(r.content))
      })
    }

    report.observedModelRequests = observedModelRequests
    await runtime.close()
    runtime = undefined

    // Verify advisory lock released cleanly and famila_prod was completely untouched
    const testPg = pgClient('test')
    await testPg.connect()
    try {
      const lock = await testPg.query('SELECT pg_try_advisory_lock(197801, 1) AS acquired')
      assert.equal(lock.rows[0].acquired, true, 'HDSI advisory lock must be released on close')
      await testPg.query('SELECT pg_advisory_unlock(197801, 1)')
    } finally {
      await testPg.end()
    }

    const prodPg = pgClient('prod')
    await prodPg.connect()
    try {
      const checkProd = await prodPg.query('SELECT count(*)::int AS n FROM famila.inbox WHERE client_id = ANY($1::text[])', [sentIds])
      assert.equal(checkProd.rows[0].n, 0, 'Production database famila_prod must remain untouched')
      report.productionUntouched = true
    } finally {
      await prodPg.end()
    }

    report.status = 'passed'
    report.totalElapsedMs = Date.now() - startedAt
    const outPath = path.join(reportDir, 'report.json')
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2))
    console.log('\nTOOLSET_ARCHITECTURE_ACCEPTANCE_PASSED:', outPath)
  } catch (err) {
    report.status = 'failed'
    report.observedModelRequests = observedModelRequests
    report.error = redact(err?.stack || err?.message || String(err))
    fs.writeFileSync(path.join(reportDir, 'report.json'), JSON.stringify(report, null, 2))
    throw err
  } finally {
    await runtime?.close()
    await db.close()
    observer.closeAllConnections()
    await new Promise(resolve => observer.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error(redact(err?.stack || err?.message || String(err)))
  process.exitCode = 1
})
