const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { existsSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const sharp = require('sharp')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { EventPool } = require('../dist/runtime/events/eventPool')
const { TaskCoordinator } = require('../dist/runtime/tasks/taskCoordinator')
const { MediaStore } = require('../dist/runtime/hdsi/mediaStore')
const { MemoryAssets } = require('../dist/runtime/hdsi/memoryAssets')
const { CognitionStore } = require('../dist/runtime/hdsi/cognition')
const { StickerStore } = require('../dist/runtime/hdsi/stickerStore')
const { ActivityLog } = require('../dist/runtime/hdsi/activityLog')
const { RuntimeOperations } = require('../dist/runtime/hdsi/runtimeOperations')
const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
const {
  GeneratedMediaStore,
  BackgroundImageGenerator,
  resolveImageGenConfig,
  createGeminiImageProvider,
  DEFAULT_IMAGE_GEN_MODEL,
  DEFAULT_IMAGE_GEN_PRECISION_MODEL,
  DEFAULT_GEMINI_IMAGE_GEN_MODEL,
  DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL,
  DEFAULT_GEMINI_IMAGE_GEN_BASE_URL
} = require('../dist/runtime/hdsi/imageGeneration')

async function makePng(r, g, b, size = 128) {
  return sharp({ create: { width: size, height: size, channels: 4, background: { r, g, b, alpha: 1 } } }).png().toBuffer()
}

test('resolveImageGenConfig: honors Tokyo env vars, flare/sunburst defaults, and owner-only default quota', () => {
  const env = {
    FAMILA_IMAGE_GEN_PROVIDER: 'openai',
    FAMILA_OPENAI_API_KEY: 'sk-proj-test-key',
    FAMILA_IMAGE_GEN_QUALITY: 'medium'
  }
  const ownerCfg = resolveImageGenConfig(env, true)
  assert.ok(ownerCfg)
  assert.equal(ownerCfg.model, DEFAULT_IMAGE_GEN_MODEL)
  assert.equal(ownerCfg.precisionModel, DEFAULT_IMAGE_GEN_PRECISION_MODEL)
  assert.equal(ownerCfg.quality, 'medium')
  assert.equal(ownerCfg.dailyLimit, 20)

  // Testers are disabled by default unless explicitly given quota
  assert.equal(resolveImageGenConfig(env, false), undefined)
  const testerCfg = resolveImageGenConfig({ ...env, FAMILA_IMAGE_GEN_TESTER_DAILY_LIMIT: '3' }, false)
  assert.equal(testerCfg?.dailyLimit, 3)

  // Disabled when key missing or explicitly turned off
  assert.equal(resolveImageGenConfig({ FAMILA_IMAGE_GEN_PROVIDER: 'openai' }, true), undefined)
  assert.equal(resolveImageGenConfig({ ...env, FAMILA_IMAGE_GEN_ENABLED: '0' }, true), undefined)
})

test('GeneratedMediaStore + BackgroundImageGenerator + Memory linkage + Self-drawn stickers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'famila-imggen-'))
  const db = HdsiDatabase.sqlite(join(dir, 'test.sqlite'))
  try {
    await db.run('CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, client_id TEXT UNIQUE, text TEXT NOT NULL, status TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)')
    await db.run('CREATE TABLE IF NOT EXISTS outbox (key TEXT PRIMARY KEY, inbox_id TEXT, content TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)')
    const pool = new EventPool(db, 10)
    await pool.initialize(false)
    const woken = []
    const tasks = new TaskCoordinator(db, pool, id => woken.push(id))
    await tasks.initialize()
    const ops = new RuntimeOperations(db)
    await ops.initialize()
    const activity = new ActivityLog(db)
    await activity.initialize()
    const media = new MediaStore(db, join(dir, 'media', 'yz'), true, false)
    await media.initialize()
    const genStore = new GeneratedMediaStore(db, join(dir, 'media', 'generated', 'yz'), true)
    await genStore.initialize()
    const assets = new MemoryAssets(db, media, join(dir, 'media', 'memories', 'yz'), true, genStore)
    const cognition = new CognitionStore(db, assets)
    await cognition.initialize()
    const stickers = new StickerStore(db, join(dir, 'media', 'stickers'), media, false, genStore)
    await stickers.initialize()

    // Prepare a chat photo + permanent memory asset to test multi-source reference editing
    const chatPng = await makePng(40, 120, 220)
    const uploaded = await media.upload(chatPng)
    await db.transaction(async q => {
      await media.bind(q, 'msg-ref-1', [uploaded.mediaId])
    })
    const savedMem = await cognition.write({
      类型: '人物',
      标题: '塔利娅',
      摘要: '短银发，蓝色瞳孔，常穿深灰风衣',
      依据: '用户陈述',
      引文: '塔利娅是短银发'
    }, 'req-ref-1', [{ kind: '用户陈述', ref: 'msg-ref-1', text: '塔利娅是短银发' }])
    assert.equal(savedMem.ok, true)
    const memAssetId = await assets.archive(uploaded.mediaId, '塔利娅初始设定图', savedMem.id)
    assert.match(memAssetId, /^memimg_[0-9a-f]{32}$/)

    // Inject deterministic OpenAI provider spy
    const calls = []
    const genPng1 = await makePng(220, 80, 90, 256)
    const genPng2 = await makePng(90, 200, 110, 256)
    const generator = new BackgroundImageGenerator({
      config: {
        provider: 'openai',
        apiKey: 'test-key',
        baseURL: 'https://api.openai.com/v1',
        model: DEFAULT_IMAGE_GEN_MODEL,
        precisionModel: DEFAULT_IMAGE_GEN_PRECISION_MODEL,
        quality: 'medium',
        dailyLimit: 2
      },
      tasks,
      store: genStore,
      media,
      assets,
      operations: ops,
      activity,
      provider: async req => {
        calls.push({ model: req.model, prompt: req.prompt, size: req.size, quality: req.quality, refIds: req.references.map(r => r.id) })
        return {
          buffer: calls.length === 1 ? genPng1 : genPng2,
          usage: { input_tokens: 120, output_tokens: 1056 }
        }
      }
    })

    // 1. Standard tier (gpt-image-2.6-flare), text-to-image
    const job1 = await generator.startJob({
      requestId: 'req-gen-1',
      prompt: '一只戴着小围巾的柴犬举着“加油”牌子的可爱贴纸',
      size: '方图',
      tier: '标准',
      note: '自画加油贴图'
    })
    assert.equal(job1.accepted, true)
    assert.equal(job1.model, DEFAULT_IMAGE_GEN_MODEL)

    // Wait for async job1 completion
    for (let i = 0; i < 40; i++) {
      const t = await tasks.get(job1.taskId)
      if (t.status === 'completed') break
      await sleep(25)
    }
    const task1 = await tasks.get(job1.taskId)
    assert.equal(task1.status, 'completed')
    const receipt1 = JSON.parse(task1.summary)
    assert.equal(receipt1.generatedImages.length, 1)
    const genId1 = receipt1.generatedImages[0].id
    assert.match(genId1, /^genimg_[0-9a-f]{32}$/)
    assert.equal(woken.length, 1)

    // Verify self-inspection parts + stage -> bind delivery
    const parts = await genStore.parts([genId1])
    assert.equal(parts.length, 1)
    assert.ok(parts[0].image_url.url.startsWith('data:image/webp;base64,'))

    await genStore.stage('batch-1', '画好了，给你看看。', [genId1])
    let bound
    await db.transaction(async q => {
      bound = await genStore.bind(q, 'batch-1', '画好了，给你看看。', 'outbox-key-1')
    })
    assert.equal(bound.length, 1)
    assert.equal(bound[0].id, genId1)

    // 2. Self-drawn sticker collection from genimg_*!
    const collected = await stickers.collectForMind('generated_media', genId1, '自画加油柴犬')
    assert.equal(collected.ok, true)
    assert.match(collected.id, /^mstk_[0-9a-f]{32}$/)
    const stickerBytes = await stickers.read('mind', collected.id)
    assert.ok(stickerBytes.length > 0)

    // 3. Precision tier (gpt-image-2.6-sunburst) with multi-source references (memimg_* + img_* + genimg_*)
    const job2 = await generator.startJob({
      requestId: 'req-gen-2',
      prompt: '塔利娅在雨夜咖啡馆窗边看书，精细光影',
      size: '横图',
      tier: '精细',
      refIds: [memAssetId, uploaded.mediaId, genId1],
      note: '塔利娅雨夜咖啡馆'
    })
    assert.equal(job2.model, DEFAULT_IMAGE_GEN_PRECISION_MODEL)
    assert.equal(job2.referenceCount, 3)

    for (let i = 0; i < 40; i++) {
      const t = await tasks.get(job2.taskId)
      if (t.status === 'completed') break
      await sleep(25)
    }
    const task2 = await tasks.get(job2.taskId)
    assert.equal(task2.status, 'completed')
    const genId2 = JSON.parse(task2.summary).generatedImages[0].id
    assert.equal(calls[1].model, DEFAULT_IMAGE_GEN_PRECISION_MODEL)
    assert.equal(calls[1].size, '1536x1024')
    assert.deepEqual(calls[1].refIds, [memAssetId, uploaded.mediaId, genId1])

    // 4. Promote generated image into permanent memory (role='generated', distinct from 'reference')
    const promotedAssetId = await assets.archive(genId2, '塔利娅雨夜咖啡馆定稿', savedMem.id)
    assert.match(promotedAssetId, /^memimg_[0-9a-f]{32}$/)
    const linkedAssets = await assets.list(savedMem.id)
    const genLink = linkedAssets.find(a => a.id === promotedAssetId)
    assert.equal(genLink.role, 'generated')
    const refLink = linkedAssets.find(a => a.id === memAssetId)
    assert.equal(refLink.role, 'reference')

    // 5. Daily limit (2/day) enforced on 3rd request
    await assert.rejects(
      () => generator.startJob({ requestId: 'req-gen-3', prompt: '第三张超限测试' }),
      /今日生图额度已用完/
    )

    // 6. Budget ledger recorded image_gen scope & ActivityLog recorded completions
    const usageRows = await db.all("SELECT scope, provider, model, state, charged_micro FROM famila_usage WHERE scope='image_gen'")
    assert.equal(usageRows.length, 2)
    assert.ok(usageRows.every(r => r.state === 'ok' && Number(r.charged_micro) > 0))
    const logs = await activity.list(10, 'tool_action')
    assert.ok(logs.filter(l => l.summary.includes('后台生图完成')).length === 2)

    await generator.close()
    genStore.close()
    media.close()
  } finally {
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveImageGenConfig + createGeminiImageProvider: Nano Banana 3 Interactions API, reference image, and usage billing', async () => {
  const geminiCfg = resolveImageGenConfig({
    FAMILA_IMAGE_GEN_PROVIDER: 'gemini',
    FAMILA_GEMINI_API_KEY: 'AIza-test-gemini-key',
    FAMILA_GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    FAMILA_GEMINI_CF_AIG_TOKEN: 'cf-tok',
    FAMILA_IMAGE_GEN_QUALITY: 'low'
  }, true)
  assert.ok(geminiCfg)
  assert.equal(geminiCfg.provider, 'gemini')
  assert.equal(geminiCfg.model, DEFAULT_GEMINI_IMAGE_GEN_MODEL)
  assert.equal(geminiCfg.precisionModel, DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL)
  assert.equal(geminiCfg.baseURL, DEFAULT_GEMINI_IMAGE_GEN_BASE_URL)
  assert.equal(geminiCfg.headers?.['cf-aig-authorization'], 'Bearer cf-tok')

  const autoCfg = resolveImageGenConfig({
    FAMILA_IMAGE_GEN_PROVIDER: 'auto',
    GEMINI_API_KEY: 'AIza-fallback-key'
  }, true)
  assert.equal(autoCfg?.provider, 'gemini')
  assert.equal(autoCfg?.model, DEFAULT_GEMINI_IMAGE_GEN_MODEL)

  // Local mock Gemini Interactions API server
  const fakePng = await makePng(120, 180, 240, 128)
  const received = []
  const srv = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      received.push({
        url: req.url,
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8'))
      })
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify({
        id: 'int_test_1',
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [
              { type: 'image', mime_type: 'image/png', data: fakePng.toString('base64') }
            ]
          }
        ],
        usage: {
          total_input_tokens: 180,
          total_output_tokens: 1680,
          total_thought_tokens: 220
        }
      }))
    })
  })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  const port = srv.address().port
  const dir = mkdtempSync(join(tmpdir(), 'famila-gemini-imggen-'))
  const db = HdsiDatabase.sqlite(join(dir, 'test.sqlite'))
  try {
    await db.run('CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, client_id TEXT UNIQUE, text TEXT NOT NULL, status TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)')
    await db.run('CREATE TABLE IF NOT EXISTS outbox (key TEXT PRIMARY KEY, inbox_id TEXT, content TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)')
    const pool = new EventPool(db, 10)
    await pool.initialize(false)
    const tasks = new TaskCoordinator(db, pool)
    await tasks.initialize()
    const ops = new RuntimeOperations(db)
    await ops.initialize()
    const genStore = new GeneratedMediaStore(db, join(dir, 'media', 'generated', 'yz'), true)
    await genStore.initialize()

    const refBuf = await makePng(20, 40, 60, 64)
    const provider = createGeminiImageProvider({
      apiKey: 'AIza-test-key',
      baseURL: `http://127.0.0.1:${port}/v1beta/openai`,
      headers: { 'cf-aig-authorization': 'Bearer cf-tok' }
    })

    // Direct call with quality='low' + tier='标准' -> thinking_level must be 'minimal' (never 'low')
    const out1 = await provider({
      model: 'gemini-nano-banana-3',
      prompt: '一只白色小猫坐在窗台',
      size: '1024x1024',
      quality: 'low',
      tier: '标准',
      references: [],
      signal: AbortSignal.timeout(5000)
    })
    assert.ok(out1.buffer.length > 0)
    assert.equal(received[0].url, '/v1beta/interactions')
    assert.equal(received[0].headers['x-goog-api-key'], 'AIza-test-key')
    assert.equal(received[0].headers['api-revision'], '2026-05-20')
    assert.equal(received[0].headers['cf-aig-authorization'], 'Bearer cf-tok')
    assert.equal(received[0].body.store, false)
    assert.equal(received[0].body.response_format.image_size, '1K')
    assert.equal(received[0].body.response_format.aspect_ratio, '1:1')
    assert.equal(received[0].body.generation_config.thinking_level, 'minimal')

    // End-to-end BackgroundImageGenerator with provider='gemini' + tier='精细' + reference
    const savedRef = await genStore.save(refBuf, {
      taskId: 'seed-task',
      prompt: 'seed',
      model: 'gemini-nano-banana-3',
      quality: 'medium',
      size: '1024x1024',
      refIds: []
    })
    const generator = new BackgroundImageGenerator({
      config: {
        provider: 'gemini',
        apiKey: 'AIza-test-key',
        baseURL: `http://127.0.0.1:${port}/v1beta`,
        model: 'gemini-nano-banana-3',
        precisionModel: 'gemini-nano-banana-3',
        quality: 'medium',
        dailyLimit: 5
      },
      tasks,
      store: genStore,
      operations: ops
    })
    const job = await generator.startJob({
      requestId: 'req-gemini-1',
      prompt: '保持角色外貌，改为黄昏街道横图',
      size: '横图',
      tier: '精细',
      refIds: [savedRef.id],
      note: '黄昏街道'
    })
    for (let i = 0; i < 40; i++) {
      const t = await tasks.get(job.taskId)
      if (t.status === 'completed') break
      await sleep(25)
    }
    const task = await tasks.get(job.taskId)
    assert.equal(task.status, 'completed')
    assert.equal(received[1].body.response_format.image_size, '2K')
    assert.equal(received[1].body.response_format.aspect_ratio, '3:2')
    assert.equal(received[1].body.generation_config.thinking_level, 'high')
    assert.ok(Array.isArray(received[1].body.input) && received[1].body.input.length === 2)
    assert.equal(received[1].body.input[1].type, 'image')
    assert.equal(received[1].body.input[1].mime_type, 'image/webp')

    const [usageRow] = await db.all("SELECT provider, model, state, input_tokens, output_tokens, charged_micro FROM famila_usage WHERE scope='image_gen'")
    assert.equal(usageRow.provider, 'gemini')
    assert.equal(usageRow.model, 'gemini-nano-banana-3')
    assert.equal(usageRow.state, 'ok')
    assert.equal(Number(usageRow.input_tokens), 180)
    assert.equal(Number(usageRow.output_tokens), 1900) // 1680 + 220 thinking tokens
    assert.ok(Number(usageRow.charged_micro) > 0)

    await generator.close()
    genStore.close()
  } finally {
    srv.closeAllConnections?.()
    srv.close()
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('GeneratedMediaStore: post-commit disk unlink safety and discard semantics', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'famila-imggen-clean-'))
  const db = HdsiDatabase.sqlite(join(dir, 'test.sqlite'))
  const mediaDir = join(dir, 'media', 'generated', 'yz')
  try {
    const media = new MediaStore(db, join(dir, 'media', 'yz'), true, false)
    await media.initialize()
    const genStore = new GeneratedMediaStore(db, mediaDir, true, false)
    await genStore.initialize()
    const assets = new MemoryAssets(db, media, join(dir, 'media', 'memories', 'yz'), true, genStore)
    const cognition = new CognitionStore(db, assets)
    await cognition.initialize()

    const card = await genStore.save(await makePng(100, 150, 200, 128), {
      taskId: 'task-clean-1',
      prompt: 'test clean',
      model: 'gemini-nano-banana-3',
      quality: 'medium',
      size: '1024x1024',
      refIds: []
    })
    const imgPath = join(mediaDir, card.id + '.webp')
    const thumbPath = join(mediaDir, card.id + '.thumb.webp')
    assert.equal(existsSync(imgPath), true)
    assert.equal(existsSync(thumbPath), true)

    // Force DB expiry, then simulate a transaction rollback during clean(): disk files MUST stay intact!
    await db.run('UPDATE generated_media SET expires=? WHERE id=?', Date.now() - 1000, card.id)
    const origTx = db.transaction.bind(db)
    db.transaction = async () => { throw new Error('simulated rollback') }
    await assert.rejects(() => genStore.clean(), /simulated rollback/)
    assert.equal(existsSync(imgPath), true, 'Disk file must not be deleted when DB transaction fails')
    assert.equal(existsSync(thumbPath), true)

    // Restore transaction: normal clean() commits expiry and deletes files post-commit
    db.transaction = origTx
    await genStore.clean()
    assert.equal(existsSync(imgPath), false)
    assert.equal(existsSync(thumbPath), false)

    // Save a fresh card and discard it
    const card2 = await genStore.save(await makePng(200, 100, 80, 128), {
      taskId: 'task-discard-1',
      prompt: 'bad draft',
      model: 'gemini-nano-banana-3',
      quality: 'medium',
      size: '1024x1024',
      refIds: []
    })
    const discarded = await genStore.discard(card2.id)
    assert.equal(discarded, true)
    assert.equal(existsSync(join(mediaDir, card2.id + '.webp')), false)
    assert.equal(existsSync(join(mediaDir, card2.id + '.thumb.webp')), false)
    assert.equal((await genStore.ready([card2.id])).length, 0)
    await assert.rejects(() => genStore.read(card2.id), /生成图片已过期/)
    await assert.rejects(() => assets.archive(card2.id, '不应允许归档已放弃图片'), /生成图片不可用/)
    // Discarded row still counts toward daily quota
    assert.equal(await genStore.todayCount(), 2)

    genStore.close()
    media.close()
  } finally {
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SceneGateway: model can discard a flawed generated image and trigger redraw in receipt turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'famila-imggen-gw-'))
  const db = HdsiDatabase.sqlite(join(dir, 'test.sqlite'))
  const mediaDir = join(dir, 'media', 'generated', 'yz')

  // Mock LLM server:
  // Turn 1 (round 1): receives readyImages, calls discard_image + generate_image (redraw) in parallel
  // Turn 1 (round 2): receives tool receipts, outputs final HDSI JSON apologizing and saying redraw started
  let llmRound = 0
  let capturedTools = []
  let firstImageId = ''
  const llmServer = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      llmRound++
      if (llmRound === 1) {
        capturedTools = (body.tools || []).map(t => t.function.name)
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end(JSON.stringify({
          id: 'chat-1',
          choices: [{
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'tc_discard',
                  type: 'function',
                  function: { name: 'discard_image', arguments: JSON.stringify({ imageId: firstImageId, reason: '人物构图偏移' }) }
                },
                {
                  id: 'tc_redraw',
                  type: 'function',
                  function: { name: 'generate_image', arguments: JSON.stringify({ prompt: '重新构图：清晰的蓝眼短银发角色半身像', tier: '精细', size: '方图', note: '重画版本' }) }
                }
              ]
            }
          }]
        }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify({
        id: 'chat-2',
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              script: '她看了一眼刚生成的画面，发现构图有点偏，便放弃了这张草稿并重新起了一张更精细的画。',
              interaction: {
                seen: true,
                reply: { mode: 'immediate', content: '刚才那张构图有点偏我先弃掉了，已经按精细档重新帮你画一张，稍等一下。' }
              }
            })
          }
        }]
      }))
    })
  })
  await new Promise(resolve => llmServer.listen(0, '127.0.0.1', resolve))
  const llmPort = llmServer.address().port

  let gateway
  let generator
  let genStore
  try {
    await db.run('CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, client_id TEXT UNIQUE, text TEXT NOT NULL, status TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)')
    await db.run('CREATE TABLE IF NOT EXISTS outbox (key TEXT PRIMARY KEY, inbox_id TEXT, content TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)')
    const pool = new EventPool(db, 10)
    await pool.initialize(false)
    const tasks = new TaskCoordinator(db, pool)
    await tasks.initialize()
    const ops = new RuntimeOperations(db)
    await ops.initialize()
    const activity = new ActivityLog(db)
    await activity.initialize()
    genStore = new GeneratedMediaStore(db, mediaDir, true, false)
    await genStore.initialize()

    const redrawCalls = []
    generator = new BackgroundImageGenerator({
      config: {
        provider: 'gemini',
        apiKey: 'test-key',
        baseURL: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-nano-banana-3',
        precisionModel: 'gemini-nano-banana-3',
        quality: 'medium',
        dailyLimit: 5
      },
      tasks,
      store: genStore,
      operations: ops,
      activity,
      provider: async req => {
        redrawCalls.push(req)
        return { buffer: await makePng(60, 180, 120, 128), usage: { total_input_tokens: 90, total_output_tokens: 1120 } }
      }
    })

    const initialCard = await genStore.save(await makePng(220, 50, 50, 128), {
      taskId: 'imggen-initial',
      prompt: 'initial flawed draft',
      model: 'gemini-nano-banana-3',
      quality: 'medium',
      size: '1024x1024',
      refIds: [],
      note: '初稿'
    })
    firstImageId = initialCard.id

    gateway = new SceneGateway(
      { baseURL: `http://127.0.0.1:${llmPort}/v1`, model: 'mock-chat', modelKey: 'k' },
      db,
      { tools: [] },
      undefined, // onProgress
      undefined, // confirmedStops
      undefined, // getStancePrompt
      undefined, // pool
      undefined, // getPortraitPrompt
      undefined, // mediaParts
      undefined, // onVisionFallback
      undefined, // media
      undefined, // documents
      undefined, // stickers
      undefined, // cognition
      undefined, // contextBudget
      undefined, // exploration
      undefined, // research
      ops,
      generator
    )
    const gwInfo = await gateway.start()

    const contextPayload = {
      authoringWindow: { phase: 'intent-due' },
      incomingEvent: {
        event: {
          batch: {
            id: 'batch-img-receipt-1',
            events: [
              {
                type: 'agent_result',
                source: 'background_tasks',
                payload: {
                  status: 'completed',
                  summary: JSON.stringify({ generatedImages: [initialCard], summary: '图片已生成' })
                }
              }
            ]
          }
        }
      },
      ongoingThreads: { currentParticipant: { id: 'yz', lastUserMessageAt: Date.now() } }
    }

    const res = await fetch(`${gwInfo.baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gwInfo.modelKey}` },
      body: JSON.stringify({
        model: 'mock-chat',
        messages: [
          { role: 'system', content: 'You are writing a living stage script in JSON.' },
          { role: 'user', content: JSON.stringify(contextPayload) }
        ]
      })
    })
    assert.equal(res.status, 200)
    const completed = await res.json()
    const finalJson = JSON.parse(completed.choices[0].message.content)
    assert.match(finalJson.interaction.reply.content, /弃掉了/)
    assert.ok(capturedTools.includes('discard_image'))
    assert.ok(capturedTools.includes('generate_image'))
    assert.equal(llmRound, 2)

    // First image was discarded & unlinked; redraw job ran in background
    const [row1] = await db.all('SELECT status, path FROM generated_media WHERE id=?', firstImageId)
    assert.equal(row1.status, 'discarded')
    assert.equal(existsSync(join(mediaDir, firstImageId + '.webp')), false)

    for (let i = 0; i < 40; i++) {
      if (redrawCalls.length > 0 && (await genStore.recent()).length > 0) break
      await sleep(25)
    }
    assert.equal(redrawCalls.length, 1)
    assert.equal(redrawCalls[0].tier, '精细')
  } finally {
    await gateway?.close()
    await generator?.close()
    genStore?.close()
    llmServer.closeAllConnections?.()
    llmServer.close()
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('transparent PNG generation preserves alpha, passes OpenAI params, serves image/png, and routes complex tasks to Codex', async () => {
  const { createOpenAiImageProvider } = require('../dist/runtime/hdsi/imageGeneration')
  const { BackgroundWorkManager } = require('../dist/runtime/tasks/backgroundWork')
  const sharp = require('sharp')

  const alphaPng = await sharp({
    create: { width: 64, height: 64, channels: 4, background: { r: 80, g: 140, b: 255, alpha: 0 } }
  }).png().toBuffer()

  const received = []
  const srv = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    received.push({ url: req.url, contentType: req.headers['content-type'] || '', raw })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: alphaPng.toString('base64') }] }))
  })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  const port = srv.address().port

  const dir = mkdtempSync(join(tmpdir(), 'famila-imggen-png-'))
  const db = HdsiDatabase.sqlite(join(dir, 'test.sqlite'))
  const mediaDir = join(dir, 'media', 'generated', 'yz')
  try {
    const genStore = new GeneratedMediaStore(db, mediaDir, true, false)
    await genStore.initialize()
    const provider = createOpenAiImageProvider({ apiKey: 'sk-test-123', baseURL: `http://127.0.0.1:${port}/v1` })

    // 1) Text-to-image transparent PNG
    const out1 = await provider({
      model: 'gpt-image-2.6-sunburst',
      prompt: '透明底头像',
      size: '1024x1024',
      quality: 'medium',
      tier: '精细',
      transparent: true,
      format: 'png',
      references: [],
      signal: AbortSignal.timeout(5000)
    })
    const body1 = JSON.parse(received[0].raw)
    assert.equal(body1.background, 'transparent')
    assert.equal(body1.output_format, 'png')

    // 2) Reference edit transparent PNG (multipart FormData)
    await provider({
      model: 'gpt-image-2.6-sunburst',
      prompt: '参考形象生成透明底半身头像',
      size: '1024x1024',
      quality: 'medium',
      tier: '精细',
      transparent: true,
      format: 'png',
      references: [{ id: 'self_ref_01', buffer: alphaPng }],
      signal: AbortSignal.timeout(5000)
    })
    assert.match(received[1].url, /\/images\/edits$/)
    assert.match(received[1].raw, /name="background"[\s\S]*transparent/)
    assert.match(received[1].raw, /name="output_format"[\s\S]*png/)

    // 3) Save preserves PNG format + RGBA alpha + parts() uses image/png
    const saved = await genStore.save(out1.buffer, {
      taskId: 'task-png-1',
      prompt: '透明底头像',
      model: 'gpt-image-2.6-sunburst',
      quality: 'medium',
      size: '1024x1024',
      format: 'png',
      refIds: []
    })
    assert.equal(saved.format, 'png')
    assert.equal(existsSync(join(mediaDir, saved.id + '.png')), true)
    const full = await genStore.readWithMeta(saved.id, false)
    assert.equal(full.mime, 'image/png')
    assert.equal(full.ext, 'png')
    const meta = await sharp(full.buffer).metadata()
    assert.equal(meta.format, 'png')
    assert.equal(meta.hasAlpha, true)
    const parts = await genStore.parts([saved.id])
    assert.equal(parts.length, 1)
    assert.ok(parts[0].image_url.url.startsWith('data:image/png;base64,'))

    // 4) BackgroundWorkManager routes image-processing/script/conversion problems to Codex
    const bw = new BackgroundWorkManager(db, {}, {
      codexEndpoint: { kind: 'unix', socketPath: '/tmp/unused.sock' },
      fastLookup: async () => ({ ok: true, summary: 's', sources: [{ title: 't', url: 'https://example.com' }] })
    })
    assert.deepEqual(bw.selectLane('帮我写个脚本把图片抠图并转成透明底 png'), { ok: true, lane: 'codex' })
    assert.deepEqual(bw.selectLane('帮我做个数据分析和原型验证'), { ok: true, lane: 'codex' })
    assert.deepEqual(bw.selectLane('查一下今天上海天气新闻'), { ok: true, lane: 'fast' })

    genStore.close()
  } finally {
    srv.closeAllConnections?.()
    srv.close()
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
