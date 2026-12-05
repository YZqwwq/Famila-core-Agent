// End-to-end acceptance for read-only A-share market tools against remote PostgreSQL famila_test.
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
  const reportDir = path.resolve('evals/companion_zh/reports/market-tools-' + runId)
  fs.mkdirSync(reportDir, { recursive: true })
  const dataDir = await mkdtemp(joinPath(tmpdir(), 'famila-market-acc-'))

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
        label: 'theme-etf-and-crypto-announcements',
        text: '刚看到近期抗量子密码和SHA密码升级的消息，帮我查一下A股网安板块和相关ETF最新表现，顺便查查有没有密码相关的公司公告，带具体代码和数据。'
      },
      {
        label: 'single-stock-quote-and-disclosures',
        text: '再帮我单独查一下电科网安现在的最新行情、涨跌幅，以及它最新的一两条官方公告。'
      }
    ]

    for (const c of cases) {
      const pre = await watermark()
      const requestId = `market-${runId}-${c.label}`
      const t0 = Date.now()
      const chunks = []
      console.log(`\n>>> [${c.label}] Sending (${requestId})...`)
      await runtime.sendMessage({ requestId, text: c.text }, chunk => chunks.push(chunk))

      // Wait briefly for outbox & script persistence to finish settling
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
          provider: parsed?.provider ?? null,
          ok: parsed?.ok ?? null,
          mode: parsed?.mode ?? null,
          topic: parsed?.topic ?? parsed?.query ?? parsed?.symbol?.code ?? null,
          preview: redact(a.result).slice(0, 320)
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
      for (const a of newActions) console.log(`    action: status=${a.status} provider=${a.provider} ok=${a.ok} topic=${a.topic}`)
      for (const r of outRows) console.log(`    reply: ${redact(r.content)}`)

      assert.equal(inRow?.status, 'completed', `${c.label}: inbox row must reach completed`)
      assert.ok(newActions.length >= 1, `${c.label}: must invoke at least 1 real market tool`)
      assert.ok(newActions.some(a => a.ok === true), `${c.label}: at least 1 market tool must return ok=true`)
      assert.ok(scriptRows.length >= 1, `${c.label}: must commit at least 1 script entry`)
      assert.ok(outRows.length >= 1, `${c.label}: must deliver at least 1 outbox reply`)
    }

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

function joinPath(...parts) { return path.join(...parts) }

main().catch(err => { console.error(redact(err?.message || String(err))); process.exitCode = 1 })
