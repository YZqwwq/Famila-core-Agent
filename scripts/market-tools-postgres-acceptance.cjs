// End-to-end acceptance for A-share market overview, 60-day quote analytics, ETF/theme, announcements and persistent watchlist against remote PostgreSQL famila_test.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { setTimeout: sleep } = require('node:timers/promises')
const { loadRuntimeConfig } = require('../dist/runtime/config')
const { startAgentRuntime } = require('../dist/runtime/startRuntime')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')

function redact(text) {
  let out = String(text ?? '')
  for (const [k, v] of Object.entries(process.env)) {
    if (v && /KEY|TOKEN|PASSWORD|SECRET/i.test(k) && v.length >= 6) out = out.split(v).join('[redacted]')
  }
  return out.replace(/(?:sk-[\w-]{12,}|Bearer\s+\S+)/gi, '[redacted]')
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
  const shortRun = runId.slice(0, 8)
  const reportDir = path.resolve('evals/companion_zh/reports/market-tools-' + runId)
  fs.mkdirSync(reportDir, { recursive: true })
  const dataDir = await mkdtemp(path.join(tmpdir(), 'famila-market-acc-'))

  const db = await HdsiDatabase.postgres('test', err => console.error('PG_ERR', err.message))
  let runtime
  const startedAt = Date.now()
  const report = {
    runId,
    database: 'famila_test',
    pgHost: process.env.FAMILA_TEST_PG_HOST,
    pgPort: Number(process.env.FAMILA_TEST_PG_PORT),
    model: core.model.model,
    turns: [],
    status: 'running'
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
    console.log('Connected to remote famila_test. Watermark:', { inbox: base.inbox, outbox: base.outbox, scripts: base.scripts, actions: base.actionIds.size })

    runtime = await startAgentRuntime({ ...core, dataDirectory: dataDir }, 'hdsi')
    console.log('HDSI native runtime started with real model:', core.model.model)

    const cases = [
      {
        label: 'overview-analytics-and-save-watch',
        text: `帮我看一下大盘现在的整体温度（成交额、涨跌家数、涨停情绪），顺便对比下软件ETF嘉实(159852)和电科网安(002268)近60日位置和量能。另外帮我把“软件ETF嘉实(159852)”记进股市观察本，风格写ETF波段，逻辑写“网安信创高流动性ETF回踩观察(${shortRun})”，证伪条件写“放量跌破20日线”。`
      },
      {
        label: 'read-back-watchlist',
        text: '查一下我的股市观察本里刚才那条软件ETF嘉实的记录是不是已经存好了，简短告诉我里面的风格和证伪条件。'
      }
    ]

    for (const c of cases) {
      const pre = await watermark()
      const requestId = `market-${runId}-${c.label}`
      const t0 = Date.now()
      console.log(`\n>>> [${c.label}] Sending (${requestId})...`)
      await runtime.sendMessage({ requestId, text: c.text })

      const deadline = Date.now() + 30000
      let outRows = []
      let scriptRows = []
      while (Date.now() < deadline) {
        const [inRow] = await db.all('SELECT status, batch_id FROM inbox WHERE client_id=?', requestId)
        outRows = await db.all('SELECT rowid, content, created FROM outbox WHERE rowid>? ORDER BY rowid', pre.outbox)
        scriptRows = await db.all("SELECT id, content, \"occurredAt\" FROM interlude_script_entry WHERE kind='script' AND id>? ORDER BY id", pre.scripts)
        if (inRow?.status === 'completed' && scriptRows.length > 0) break
        await sleep(500)
      }
      const elapsedMs = Date.now() - t0
      const allActions = await db.all('SELECT id, status, result FROM actions')
      const newActions = allActions.filter(a => !pre.actionIds.has(a.id)).map(a => {
        let parsed = null
        try { parsed = JSON.parse(a.result) } catch {}
        return {
          id: a.id,
          status: a.status,
          provider: parsed?.provider ?? (parsed?.saved ? 'MarketWatchlist:save' : parsed?.items ? 'MarketWatchlist:list' : null),
          ok: parsed?.ok ?? null,
          summary: redact(a.result).slice(0, 320)
        }
      })

      const [inRow] = await db.all('SELECT client_id, status, batch_id FROM inbox WHERE client_id=?', requestId)
      const turnSummary = {
        label: c.label,
        requestId,
        elapsedMs,
        inboxStatus: inRow?.status ?? null,
        batchId: inRow?.batch_id ?? null,
        newActionCount: newActions.length,
        newActions,
        scriptCount: scriptRows.length,
        scripts: scriptRows.map(s => ({ id: s.id, content: redact(s.content) })),
        replyCount: outRows.length,
        replies: outRows.map(r => ({ rowid: r.rowid, content: redact(r.content) }))
      }
      report.turns.push(turnSummary)
      console.log(`<<< [${c.label}] ${elapsedMs}ms | inbox=${turnSummary.inboxStatus} | actions=${newActions.length} | scripts=${scriptRows.length} | replies=${outRows.length}`)
      for (const a of newActions) console.log(`    action: status=${a.status} provider=${a.provider} ok=${a.ok}`)
      for (const r of outRows) console.log(`    reply: ${redact(r.content)}`)

      assert.equal(inRow?.status, 'completed', `${c.label}: inbox row must reach completed`)
      assert.ok(newActions.length >= 1, `${c.label}: must invoke at least 1 tool`)
      assert.ok(newActions.some(a => a.ok === true), `${c.label}: at least 1 tool must succeed`)
      assert.ok(scriptRows.length >= 1, `${c.label}: must commit at least 1 script entry`)
      assert.ok(outRows.length >= 1, `${c.label}: must deliver at least 1 outbox reply`)
    }

    const watchRows = await db.all("SELECT item_key, kind, name, code, style, thesis, invalidator FROM market_watchlist WHERE code='159852'")
    assert.equal(watchRows.length, 1, 'market_watchlist must persist 159852 in remote famila_test')
    assert.match(watchRows[0].thesis, new RegExp(shortRun), 'persisted thesis must include this run marker')
    report.watchlistRow = watchRows[0]
    report.status = 'passed'
    report.totalElapsedMs = Date.now() - startedAt
    const outPath = path.join(reportDir, 'report.json')
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2))
    console.log('\nACCEPTANCE_PASSED report:', outPath)
  } catch (err) {
    report.status = 'failed'
    report.error = redact(err?.stack || err?.message || String(err))
    fs.writeFileSync(path.join(reportDir, 'report.json'), JSON.stringify(report, null, 2))
    throw err
  } finally {
    await runtime?.close()
    await db.close()
    await rm(dataDir, { recursive: true, force: true })
  }
}

main().catch(err => { console.error(redact(err?.message || String(err))); process.exitCode = 1 })
