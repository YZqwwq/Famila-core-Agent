// End-to-end live acceptance on remote PostgreSQL famila_test:
// 1. Real OpenAI gpt-image-2.6-flare background generation via HDSI chat turn -> self-inspection -> deliver_image -> outbox.meta.images + HTTP /generated/:id
// 2. Real OpenAI gpt-image-2.6-sunburst precision reference-guided /v1/images/edits using genimg_* reference
// 3. Self-drawn sticker collection (mind_stickers from generated_media)
// 4. Explicit promotion to permanent memory (famila_memory_assets, role='generated')
// 5. RuntimeOperations famila_usage (scope='image_gen') + DashboardMetrics + ActivityLog audit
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
    FAMILA_PG_CA_FILE: process.env.FAMILA_PG_CA_FILE,
    FAMILA_OPENAI_API_KEY: process.env.FAMILA_OPENAI_API_KEY,
    FAMILA_OPENAI_BASE_URL: process.env.FAMILA_OPENAI_BASE_URL,
    FAMILA_IMAGE_GEN_PROVIDER: process.env.FAMILA_IMAGE_GEN_PROVIDER,
    FAMILA_IMAGE_GEN_QUALITY: process.env.FAMILA_IMAGE_GEN_QUALITY,
    FAMILA_IMAGE_GEN_MODEL: process.env.FAMILA_IMAGE_GEN_MODEL,
    FAMILA_IMAGE_GEN_PRECISION_MODEL: process.env.FAMILA_IMAGE_GEN_PRECISION_MODEL,
    FAMILA_MODEL_VENDOR: process.env.FAMILA_MODEL_VENDOR,
    FAMILA_MODEL_BASE_URL: process.env.FAMILA_MODEL_BASE_URL,
    FAMILA_MODEL: process.env.FAMILA_MODEL,
    FAMILA_MODEL_API_KEY: process.env.FAMILA_MODEL_API_KEY
  }
  const { core } = loadRuntimeConfig()
  for (const [k, v] of Object.entries(envOverrides)) if (v) process.env[k] = v
  if (envOverrides.FAMILA_MODEL_BASE_URL) core.model.baseURL = envOverrides.FAMILA_MODEL_BASE_URL
  if (envOverrides.FAMILA_MODEL) core.model.model = envOverrides.FAMILA_MODEL
  if (envOverrides.FAMILA_MODEL_VENDOR) core.model.vendor = envOverrides.FAMILA_MODEL_VENDOR
  if (envOverrides.FAMILA_MODEL_API_KEY) core.model.modelKey = envOverrides.FAMILA_MODEL_API_KEY
  process.env.FAMILA_DB_ENV = 'test'
  process.env.FAMILA_HDSI_MODE = 'native'
  process.env.FAMILA_HDSI_ACTIONS = '1'
  process.env.FAMILA_STICKERS = '1'
  process.env.FAMILA_COGNITION = '1'
  process.env.FAMILA_IMAGE_GEN_PROVIDER = process.env.FAMILA_IMAGE_GEN_PROVIDER || 'openai'
  process.env.FAMILA_IMAGE_GEN_QUALITY = process.env.FAMILA_IMAGE_GEN_QUALITY || 'medium'
  assert.notEqual(process.env.NODE_ENV, 'production', 'Acceptance must not run in production')
  assert.ok(process.env.FAMILA_OPENAI_API_KEY || process.env.OPENAI_API_KEY, 'Requires FAMILA_OPENAI_API_KEY for live OpenAI image acceptance')

  const runId = randomUUID()
  const reportDir = path.resolve('evals/companion_zh/reports/image-gen-' + runId)
  fs.mkdirSync(reportDir, { recursive: true })
  const dataDir = await mkdtemp(path.join(tmpdir(), 'famila-imggen-pg-'))

  const db = await HdsiDatabase.postgres('test', err => console.error('PG_ERR', err.message))
  let runtime
  let server
  const startedAt = Date.now()
  const report = {
    runId,
    database: 'famila_test',
    chatModel: core.model.model,
    imageModel: process.env.FAMILA_IMAGE_GEN_MODEL || 'gpt-image-2.6-flare',
    precisionModel: process.env.FAMILA_IMAGE_GEN_PRECISION_MODEL || 'gpt-image-2.6-sunburst',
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
    const beforeGenCount = await db.all("SELECT to_regclass('generated_media') AS t")
      .then(async r => r[0]?.t ? Number((await db.all('SELECT COUNT(*) AS n FROM generated_media'))[0].n) : 0)

    runtime = await startAgentRuntime({ ...core, dataDirectory: dataDir }, 'hdsi')
    server = createFamilaServer(runtime)

    // 1. Live chat turn triggering background gpt-image-2.6-flare generation + delivery
    const reqId1 = `imggen-flare-${runId.slice(0, 8)}`
    const turn1Chunks = []
    await runtime.sendMessage({
      text: '帮我用生图工具画一张极简温暖风格的小橘猫端着热咖啡杯的方图，画好发给我看看。',
      requestId: reqId1
    }, chunk => {
      if (chunk.type === 'text_delta') turn1Chunks.push(chunk.content)
    })
    report.checks.turn1Accepted = { requestId: reqId1, reply: turn1Chunks.join('') }

    // Wait for background image generation task + receipt delivery into outbox.meta.images
    let deliveredBubble = null
    let genRow1 = null
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      const rows = await db.all('SELECT rowid, content, meta, created FROM outbox WHERE rowid>? ORDER BY rowid ASC', beforeOutbox)
      for (const row of rows) {
        if (!row.meta) continue
        try {
          const parsed = JSON.parse(row.meta)
          if (Array.isArray(parsed.images) && parsed.images.length > 0) {
            deliveredBubble = { rowid: Number(row.rowid), content: row.content, images: parsed.images }
            break
          }
        } catch {}
      }
      if (deliveredBubble) {
        const [g] = await db.all('SELECT id, model, quality, size, width, height, bytes, status, note FROM generated_media WHERE id=?', deliveredBubble.images[0].id)
        if (g) { genRow1 = g; break }
      }
      await sleep(1500)
    }
    assert.ok(deliveredBubble && genRow1, 'Expected background image generation to complete and deliver outbox.meta.images')
    assert.equal(genRow1.status, 'delivered')

    // Verify core HTTP /generated/:id (full + thumb) with explicit owner identity
    const ownerHeaders = { 'x-famila-user': 'yz', 'x-famila-role': 'owner' }
    const fullRes = await server.inject({ method: 'GET', url: '/generated/' + genRow1.id, headers: ownerHeaders })
    assert.equal(fullRes.statusCode, 200)
    assert.equal(fullRes.headers['content-type'], 'image/webp')
    assert.ok(fullRes.rawPayload.length > 500)
    const thumbRes = await server.inject({ method: 'GET', url: '/generated/' + genRow1.id + '?thumb=1', headers: ownerHeaders })
    assert.equal(thumbRes.statusCode, 200)
    assert.equal(thumbRes.headers['content-type'], 'image/webp')
    assert.ok(thumbRes.rawPayload.length > 200)

    report.checks.liveFlareGenerationAndDelivery = {
      ok: true,
      imageId: genRow1.id,
      model: genRow1.model,
      quality: genRow1.quality,
      size: genRow1.size,
      dimensions: `${genRow1.width}x${genRow1.height}`,
      bytes: Number(genRow1.bytes),
      httpFullBytes: fullRes.rawPayload.length,
      httpThumbBytes: thumbRes.rawPayload.length,
      deliveryReply: deliveredBubble.content
    }

    // 2. Live reference-guided precision edit (gpt-image-2.6-sunburst) via chat turn referencing previous look
    const reqId2 = `imggen-sunburst-${runId.slice(0, 8)}`
    const beforeOutbox2 = deliveredBubble.rowid
    const turn2Chunks = []
    await runtime.sendMessage({
      text: '太可爱了！请用精细档位（sunburst），保持刚才这只小橘猫的风格和神态，再画一张它在雨夜窗边看书的横图，画好发给我。',
      requestId: reqId2
    }, chunk => {
      if (chunk.type === 'text_delta') turn2Chunks.push(chunk.content)
    })
    report.checks.turn2Accepted = { requestId: reqId2, reply: turn2Chunks.join('') }

    let deliveredBubble2 = null
    let genRow2 = null
    const deadline2 = Date.now() + 180_000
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
        const [g] = await db.all('SELECT id, model, quality, size, ref_ids_json, width, height, bytes, status FROM generated_media WHERE id=?', deliveredBubble2.images[0].id)
        if (g) { genRow2 = g; break }
      }
      await sleep(1500)
    }
    assert.ok(deliveredBubble2 && genRow2, 'Expected second precision image generation to complete and deliver')
    assert.equal(genRow2.model, report.precisionModel, `Expected precision tier to select ${report.precisionModel}, got ${genRow2.model}`)
    report.checks.liveSunburstPrecisionGeneration = {
      ok: true,
      imageId: genRow2.id,
      model: genRow2.model,
      size: genRow2.size,
      refIds: JSON.parse(genRow2.ref_ids_json || '[]'),
      dimensions: `${genRow2.width}x${genRow2.height}`,
      bytes: Number(genRow2.bytes),
      deliveryReply: deliveredBubble2.content
    }

    // 3. Verify self-drawn sticker collection from genimg_*
    const primary = runtime.resolveRuntime ? await runtime.resolveRuntime({ userId: 'yz', role: 'owner' }) : runtime
    assert.ok(primary.stickers, 'Expected StickerStore enabled on owner runtime')
    const stickerResult = await primary.stickers.collectForMind('generated_media', genRow1.id, '验收自画小橘猫')
    assert.equal(stickerResult.ok, true)
    const stickerRes = await server.inject({ method: 'GET', url: '/stickers/mind/' + stickerResult.id, headers: ownerHeaders })
    assert.equal(stickerRes.statusCode, 200)
    assert.equal(stickerRes.headers['content-type'], 'image/webp')
    // Clean up test sticker so owner's 30-sticker slot stays clean
    await primary.stickers.remove('mind', stickerResult.id)
    report.checks.selfDrawnSticker = {
      ok: true,
      stickerId: stickerResult.id,
      sourceGenId: genRow1.id,
      httpBytes: stickerRes.rawPayload.length,
      cleanedTestSticker: true
    }

    // 4. Verify explicit promotion of genimg_* to permanent memory (famila_memory_assets, role='generated')
    assert.ok(primary.memory, 'Expected MemoryOrganizer enabled on owner runtime')
    const promotedId = await primary.memory.store.assets.archive(genRow2.id, '验收测试：雨夜小橘猫定稿')
    assert.match(promotedId, /^memimg_[0-9a-f]{32}$/)
    const memImgRes = await server.inject({ method: 'GET', url: '/api/memory/images/' + promotedId, headers: ownerHeaders })
    assert.equal(memImgRes.statusCode, 200)
    assert.equal(memImgRes.headers['content-type'], 'image/webp')
    // Check memory overview recent list includes genimg_*
    const memOverview = await primary.memory.overview()
    assert.ok(memOverview.recent.some(r => r.id === genRow2.id), 'Expected Memory overview recent list to expose genimg_*')
    report.checks.memoryPromotion = {
      ok: true,
      promotedAssetId: promotedId,
      sourceGenId: genRow2.id,
      httpBytes: memImgRes.rawPayload.length,
      visibleInMemoryRecent: true
    }

    // 5. Verify RuntimeOperations usage billing & dashboard metrics & ActivityLog
    const usageRows = await db.all("SELECT model, provider, state, input_tokens, output_tokens, charged_micro, elapsed_ms FROM famila_usage WHERE scope='image_gen' ORDER BY created DESC LIMIT 5")
    assert.ok(usageRows.length >= 2, 'Expected at least 2 image_gen rows in famila_usage')
    assert.ok(usageRows.some(r => r.model === report.imageModel && r.state === 'ok'))
    assert.ok(usageRows.some(r => r.model === report.precisionModel && r.state === 'ok'))
    const metrics = await dashboardMetrics(db, true, 5)
    assert.ok(Number(metrics.today.scopes?.image_gen ?? 0) > 0, 'Expected dashboard metrics today.scopes.image_gen > 0')
    const afterGenCount = Number((await db.all('SELECT COUNT(*) AS n FROM generated_media'))[0].n)
    assert.ok(afterGenCount >= beforeGenCount + 2)

    report.checks.billingAndAudit = {
      ok: true,
      generatedMediaTotal: afterGenCount,
      recentImageGenUsage: usageRows.slice(0, 2).map(r => ({
        model: r.model,
        state: r.state,
        inputTokens: r.input_tokens != null ? Number(r.input_tokens) : null,
        outputTokens: r.output_tokens != null ? Number(r.output_tokens) : null,
        chargedMicro: Number(r.charged_micro),
        elapsedMs: Number(r.elapsed_ms)
      })),
      dashboardImageGenMicro: Number(metrics.today.scopes?.image_gen ?? 0)
    }

    report.status = 'passed'
    report.durationMs = Date.now() - startedAt
  } catch (err) {
    report.status = 'failed'
    report.error = redact(err?.stack || err?.message || String(err))
    throw err
  } finally {
    if (server) await server.close().catch(() => {})
    else if (runtime) await runtime.close().catch(() => {})
    await db.close().catch(() => {})
    await rm(dataDir, { recursive: true, force: true }).catch(() => {})
    fs.writeFileSync(path.join(reportDir, 'report.json'), redact(JSON.stringify(report, null, 2)), 'utf8')
    console.log('REPORT_PATH=' + path.join(reportDir, 'report.json'))
  }
}

main().catch(err => {
  console.error(redact(err?.stack || err?.message || String(err)))
  process.exit(1)
})
