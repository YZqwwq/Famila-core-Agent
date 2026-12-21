// End-to-end live acceptance on remote PostgreSQL famila_test for:
// 1. Gemini Nano Banana 3 (gemini-nano-banana-3) live background generation via HDSI chat turn
//    -> self-inspection -> deliver_image -> outbox.meta.images + HTTP /generated/:id
// 2. Gemini Nano Banana 3 precision (2K + high thinking) reference-guided generation using genimg_* ref
// 3. Discard + post-commit cleanup with real PostgreSQL pg_advisory_xact_lock(197801, 90211)
// 4. One-time capability update notice (famila_capability_notice) persistence on remote famila_test
// 5. RuntimeOperations famila_usage (provider='gemini', model='gemini-nano-banana-3') + DashboardMetrics
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { setTimeout: sleep } = require('node:timers/promises')
const { loadRuntimeConfig } = require('../dist/runtime/config')
const { startAgentRuntime } = require('../dist/runtime/startRuntime')
const { createFamilaServer } = require('../dist/server')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { dashboardMetrics } = require('../dist/runtime/hdsi/dashboard')
const {
  DEFAULT_GEMINI_IMAGE_GEN_MODEL,
  DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL
} = require('../dist/runtime/hdsi/imageGeneration')

function redact(text) {
  let out = String(text ?? '')
  for (const [k, v] of Object.entries(process.env)) {
    if (v && /KEY|TOKEN|PASSWORD|SECRET/i.test(k) && v.length >= 6) out = out.split(v).join('[redacted]')
  }
  return out.replace(/(?:sk-[\w-]{12,}|AIza[\w-]{12,}|AQ\.[\w.-]{12,}|Bearer\s+\S+)/gi, '[redacted]')
}

async function main() {
  const { core } = loadRuntimeConfig()
  process.env.FAMILA_DB_ENV = 'test'
  process.env.FAMILA_HDSI_MODE = 'native'
  process.env.FAMILA_HDSI_ACTIONS = '1'
  process.env.FAMILA_STICKERS = '1'
  process.env.FAMILA_COGNITION = '1'
  process.env.FAMILA_MULTI_USER = '0'
  process.env.FAMILA_SELF_AWAKENING = '0'
  process.env.FAMILA_MEMORY_AUTO = '0'
  process.env.FAMILA_MARKET_TOOLS = '0'
  process.env.FAMILA_IMAGE_GEN_PROVIDER = 'gemini'
  process.env.FAMILA_IMAGE_GEN_QUALITY = process.env.FAMILA_IMAGE_GEN_QUALITY || 'medium'
  process.env.FAMILA_IMAGE_GEN_MODEL = process.env.FAMILA_IMAGE_GEN_MODEL || DEFAULT_GEMINI_IMAGE_GEN_MODEL
  process.env.FAMILA_IMAGE_GEN_PRECISION_MODEL =
    process.env.FAMILA_IMAGE_GEN_PRECISION_MODEL || DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL
  assert.notEqual(process.env.NODE_ENV, 'production', 'Acceptance must not run in production')
  const geminiKey =
    process.env.FAMILA_GEMINI_IMAGE_API_KEY ||
    process.env.FAMILA_GEMINI_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY
  assert.ok(geminiKey, 'Requires Gemini API key for live Nano Banana 3 acceptance')

  const runId = randomUUID()
  const reportDir = path.resolve('evals/companion_zh/reports/image-gen-gemini-' + runId)
  fs.mkdirSync(reportDir, { recursive: true })
  const dataDir = await mkdtemp(path.join(tmpdir(), 'famila-imggen-gemini-pg-'))

  const db = await HdsiDatabase.postgres('test', err => console.error('PG_ERR', err.message))
  let runtime
  let server
  const startedAt = Date.now()
  const report = {
    runId,
    database: 'famila_test',
    provider: 'gemini',
    chatModel: core.model.model,
    imageModel: process.env.FAMILA_IMAGE_GEN_MODEL,
    precisionModel: process.env.FAMILA_IMAGE_GEN_PRECISION_MODEL,
    quality: process.env.FAMILA_IMAGE_GEN_QUALITY,
    checks: {},
    status: 'running'
  }

  try {
    const [dbInfo] = await db.all('SELECT current_database() AS db, current_user AS usr')
    assert.equal(dbInfo.db, 'famila_test')
    assert.equal(dbInfo.usr, 'famila_test_app')
    report.dbInfo = dbInfo

    const beforeOutbox = Number((await db.all('SELECT COALESCE(MAX(rowid),0) AS m FROM outbox'))[0].m)
    const beforeUsageRow = (await db.all("SELECT COALESCE(MAX(created),0) AS m FROM famila_usage WHERE scope='image_gen'"))[0]
    const beforeUsageCreated = Number(beforeUsageRow?.m ?? 0)

    runtime = await startAgentRuntime({ ...core, dataDirectory: dataDir }, 'hdsi')
    server = createFamilaServer(runtime)
    const ownerHeaders = { 'x-famila-user': 'yz', 'x-famila-role': 'owner' }

    // 1. Live chat turn triggering Gemini Nano Banana 3 (standard 1K) generation + delivery
    //    Also triggers first-turn one-time capability update notice persistence if not yet seen.
    const reqId1 = `imggen-nb3-std-${runId.slice(0, 8)}`
    const turn1Chunks = []
    await runtime.sendMessage({
      text: '帮我用生图工具画一张极简治愈风格的小柴犬围着红围巾看雪的方图，画好发给我看看。',
      requestId: reqId1
    }, chunk => {
      if (chunk.type === 'text_delta') turn1Chunks.push(chunk.content)
    })
    report.checks.turn1Accepted = { requestId: reqId1, reply: turn1Chunks.join('') }

    // Verify famila_capability_notice was created & updated on remote PostgreSQL famila_test
    const [noticeRow1] = await db.all(
      'SELECT last_seen_update_id, seen_ids_json, updated_at FROM famila_capability_notice WHERE id=1'
    )
    assert.ok(noticeRow1 && noticeRow1.last_seen_update_id, 'Expected famila_capability_notice to record last_seen_update_id after first turn')
    const seenIds1 = JSON.parse(noticeRow1.seen_ids_json || '[]')
    assert.ok(seenIds1.includes('2026-12-20-image-generation'), 'Expected image-generation capability notice to be marked seen')
    report.checks.capabilityNoticeAfterTurn1 = {
      ok: true,
      lastSeenUpdateId: noticeRow1.last_seen_update_id,
      seenIds: seenIds1,
      updatedAt: Number(noticeRow1.updated_at)
    }

    // Wait for background Gemini Nano Banana 3 standard image generation + delivery
    let deliveredBubble1 = null
    let genRow1 = null
    const deadline1 = Date.now() + 240_000
    while (Date.now() < deadline1) {
      const rows = await db.all('SELECT rowid, content, meta, created FROM outbox WHERE rowid>? ORDER BY rowid ASC', beforeOutbox)
      for (const row of rows) {
        if (!row.meta) continue
        try {
          const parsed = JSON.parse(row.meta)
          if (Array.isArray(parsed.images) && parsed.images.length > 0) {
            deliveredBubble1 = { rowid: Number(row.rowid), content: row.content, images: parsed.images }
            break
          }
        } catch {}
      }
      if (deliveredBubble1) {
        const [g] = await db.all(
          'SELECT id, model, quality, size, width, height, bytes, status, note FROM generated_media WHERE id=?',
          deliveredBubble1.images[0].id
        )
        if (g) { genRow1 = g; break }
      }
      await sleep(1500)
    }
    assert.ok(deliveredBubble1 && genRow1, 'Expected Gemini Nano Banana 3 standard generation to complete and deliver')
    assert.equal(genRow1.model, report.imageModel)
    assert.equal(genRow1.status, 'delivered')

    const fullRes = await server.inject({ method: 'GET', url: '/generated/' + genRow1.id, headers: ownerHeaders })
    assert.equal(fullRes.statusCode, 200)
    assert.equal(fullRes.headers['content-type'], 'image/webp')
    assert.ok(fullRes.rawPayload.length > 500)
    const thumbRes = await server.inject({ method: 'GET', url: '/generated/' + genRow1.id + '?thumb=1', headers: ownerHeaders })
    assert.equal(thumbRes.statusCode, 200)
    assert.equal(thumbRes.headers['content-type'], 'image/webp')

    report.checks.liveGeminiStandardGeneration = {
      ok: true,
      imageId: genRow1.id,
      model: genRow1.model,
      dimensions: `${genRow1.width}x${genRow1.height}`,
      bytes: Number(genRow1.bytes),
      httpFullBytes: fullRes.rawPayload.length,
      httpThumbBytes: thumbRes.rawPayload.length,
      deliveryReply: deliveredBubble1.content
    }

    // 2. Live precision (2K + high thinking) reference-guided generation using genRow1.id
    const reqId2 = `imggen-nb3-prec-${runId.slice(0, 8)}`
    const beforeOutbox2 = deliveredBubble1.rowid
    const turn2Chunks = []
    await runtime.sendMessage({
      text: '很可爱！请用精细档位，参考刚才那只红围巾小柴犬的样子，再画一张它在暖黄路灯下散步的横图，画好发给我。',
      requestId: reqId2
    }, chunk => {
      if (chunk.type === 'text_delta') turn2Chunks.push(chunk.content)
    })
    report.checks.turn2Accepted = { requestId: reqId2, reply: turn2Chunks.join('') }

    // Verify capability notice updated_at did NOT change on turn 2 (zero repeat ack)
    const [noticeRow2] = await db.all('SELECT last_seen_update_id, updated_at FROM famila_capability_notice WHERE id=1')
    assert.equal(Number(noticeRow2.updated_at), Number(noticeRow1.updated_at), 'Capability notice should not re-trigger on turn 2')
    report.checks.capabilityNoticeNoRepeat = { ok: true, updatedAtUnchanged: true }

    let deliveredBubble2 = null
    let genRow2 = null
    const deadline2 = Date.now() + 240_000
    while (Date.now() < deadline2) {
      const rows = await db.all('SELECT rowid, content, meta FROM outbox WHERE rowid>? ORDER BY rowid ASC', beforeOutbox2)
      for (const row of rows) {
        if (!row.meta) continue
        try {
          const parsed = JSON.parse(row.meta)
          if (Array.isArray(parsed.images) && parsed.images.length > 0) {
            deliveredBubble2 = { rowid: Number(row.rowid), content: row.content, images: parsed.images }
            break
          }
        } catch {}
      }
      if (deliveredBubble2) {
        const [g] = await db.all(
          'SELECT id, model, quality, size, ref_ids_json, width, height, bytes, status FROM generated_media WHERE id=?',
          deliveredBubble2.images[0].id
        )
        if (g) { genRow2 = g; break }
      }
      await sleep(1500)
    }
    assert.ok(deliveredBubble2 && genRow2, 'Expected Gemini Nano Banana 3 precision generation to complete and deliver')
    assert.equal(genRow2.model, report.precisionModel)
    assert.equal(genRow2.status, 'delivered')
    report.checks.liveGeminiPrecisionGeneration = {
      ok: true,
      imageId: genRow2.id,
      model: genRow2.model,
      size: genRow2.size,
      refIds: JSON.parse(genRow2.ref_ids_json || '[]'),
      dimensions: `${genRow2.width}x${genRow2.height}`,
      bytes: Number(genRow2.bytes),
      deliveryReply: deliveredBubble2.content
    }

    // 3. Verify discard + post-commit cleanup + pg_advisory_xact_lock directly against remote famila_test
    const primary = runtime.resolveRuntime ? await runtime.resolveRuntime({ userId: 'yz', role: 'owner' }) : runtime
    assert.ok(primary.generatedMedia, 'Expected generatedMedia store on owner runtime')
    const draftCard = await primary.generatedMedia.save(fullRes.rawPayload, {
      taskId: `discard-test-${runId.slice(0, 8)}`,
      prompt: 'acceptance discard verification draft',
      model: report.imageModel,
      quality: 'medium',
      size: '1024x1024',
      refIds: [],
      note: '验收放弃测试草稿'
    })
    const discarded = await primary.generatedMedia.discard(draftCard.id)
    assert.equal(discarded, true)
    const [discardedRow] = await db.all('SELECT status, path FROM generated_media WHERE id=?', draftCard.id)
    assert.equal(discardedRow.status, 'discarded')
    assert.equal(discardedRow.path, '')
    const discardedHttp = await server.inject({ method: 'GET', url: '/generated/' + draftCard.id, headers: ownerHeaders })
    assert.equal(discardedHttp.statusCode, 410)
    // Exercise clean() with PostgreSQL advisory lock on remote famila_test
    await primary.generatedMedia.clean()
    report.checks.discardAndPostCommitClean = {
      ok: true,
      discardedId: draftCard.id,
      dbStatus: discardedRow.status,
      httpStatusAfterDiscard: discardedHttp.statusCode,
      postgresAdvisoryLockCleanOk: true
    }

    // 4. Verify RuntimeOperations usage billing for provider='gemini' & model='gemini-nano-banana-3'
    const usageRows = await db.all(
      "SELECT provider, model, state, input_tokens, output_tokens, charged_micro, elapsed_ms FROM famila_usage WHERE scope='image_gen' AND created>? ORDER BY created DESC",
      beforeUsageCreated
    )
    const geminiUsage = usageRows.filter(r => r.provider === 'gemini' && r.model === report.imageModel && r.state === 'ok')
    assert.ok(geminiUsage.length >= 2, `Expected >=2 ok gemini image_gen usage rows, got ${geminiUsage.length}`)
    assert.ok(geminiUsage.every(r => Number(r.charged_micro) > 0))
    const metrics = await dashboardMetrics(db, true, 5)
    assert.ok(Number(metrics.today.scopes?.image_gen ?? 0) > 0)

    report.checks.geminiBillingAndAudit = {
      ok: true,
      geminiUsageCount: geminiUsage.length,
      recentGeminiUsage: geminiUsage.slice(0, 2).map(r => ({
        provider: r.provider,
        model: r.model,
        state: r.state,
        inputTokens: Number(r.input_tokens ?? 0),
        outputTokens: Number(r.output_tokens ?? 0),
        chargedMicro: Number(r.charged_micro ?? 0),
        elapsedMs: Number(r.elapsed_ms ?? 0)
      })),
      dashboardImageGenMicro: Number(metrics.today.scopes?.image_gen ?? 0)
    }

    report.status = 'passed'
  } catch (err) {
    report.status = 'failed'
    report.error = redact(err && err.stack ? err.stack : String(err))
    throw err
  } finally {
    report.durationMs = Date.now() - startedAt
    fs.writeFileSync(path.join(reportDir, 'report.json'), JSON.stringify(report, null, 2))
    if (server) await server.close().catch(() => {})
    if (runtime) await runtime.close().catch(() => {})
    await db.close().catch(() => {})
    await rm(dataDir, { recursive: true, force: true }).catch(() => {})
    console.log('REPORT:', path.join(reportDir, 'report.json'))
    console.log(redact(JSON.stringify(report, null, 2)))
  }
}

main().catch(err => {
  console.error('ACCEPTANCE_FAILED:', redact(err?.message || String(err)))
  process.exit(1)
})
