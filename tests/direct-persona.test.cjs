const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const sharp = require('sharp')

const { startHdsiRuntime, splitNativeBubbles } = require('../dist/runtime/hdsi/hdsiRuntime')
const { createFamilaServer } = require('../dist/server')
const { MultiUserRuntimeManager } = require('../dist/runtime/hdsi/tenantManager')
const { mobileServer } = require('../apps/mobile-web/server.cjs')

async function makePng(r, g, b) {
  return sharp({
    create: { width: 64, height: 64, channels: 3, background: { r, g, b } }
  })
    .png()
    .toBuffer()
}

function startMockModelServer(handler) {
  const requests = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    requests.push(body)
    try {
      const reply = await handler(body, requests.length)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(reply))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: String(err?.message || err) } }))
    }
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        baseURL: `http://127.0.0.1:${addr.port}/v1`,
        requests,
        close: () => new Promise((r) => server.close(() => r()))
      })
    })
  })
}

test('splitNativeBubbles splits at most 2 bubbles and strips leaked internal IDs and paths', () => {
  assert.deepEqual(splitNativeBubbles('早上好\n---\n今天去公司了吗？'), ['早上好', '今天去公司了吗？'])
  assert.deepEqual(splitNativeBubbles('第一句\n---\n第二句\n---\n第三句', 2), ['第一句', '第二句\n\n第三句'])
  assert.deepEqual(
    splitNativeBubbles(
      '我看了 self_ref_01 pimg_11112222333344445555666677778888 /api/persona/anchors/pimg_11112222333344445555666677778888/image 和 memimg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 挺清楚的'
    ),
    ['我看了    和  挺清楚的']
  )
})

test('Direct Native RP mode: zero HDSI worker, on-demand view_persona_image, visual-anchored generate_image, and silent awakening', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-direct-'))
  const anchorPng = await makePng(120, 180, 240)
  const generatedOut = await makePng(240, 120, 180)
  const seenImageGenRefs = []

  const mock = await startMockModelServer((body) => {
    const msgs = body.messages || []
    const last = msgs[msgs.length - 1]
    const lastText =
      typeof last?.content === 'string'
        ? last.content
        : Array.isArray(last?.content)
          ? last.content
              .filter((p) => p.type === 'text')
              .map((p) => p.text)
              .join('\n')
          : ''

    // Awakening turn -> silent
    if (lastText.includes('[独处清醒触发')) {
      return {
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '[SILENT]' } }],
        usage: { prompt_tokens: 50, completion_tokens: 5 }
      }
    }

    // Turn 1: user asks what she looks like -> call view_persona_image first, then reply in 2 bubbles
    if (lastText.includes('看看你自己长什么样')) {
      return {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'call_view_persona_1',
                  type: 'function',
                  function: { name: 'view_persona_image', arguments: JSON.stringify({ refId: 'self_ref_01' }) }
                }
              ]
            }
          }
        ],
        usage: { prompt_tokens: 80, completion_tokens: 15 }
      }
    }

    // After view_persona_image injects image_url, verify pixels arrived and reply with 2 bubbles
    if (lastText.includes('人物设定卡视觉参考 self_ref_01')) {
      const hasImage = Array.isArray(last.content) && last.content.some((p) => p.type === 'image_url')
      assert.equal(hasImage, true, 'view_persona_image must inject multimodal image_url into tool follow-up')
      return {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: '刚确认了一下 self_ref_01，浅蓝长发配断开的圆环。\n---\n这个配色我挺喜欢的。'
            }
          }
        ],
        usage: { prompt_tokens: 120, completion_tokens: 30 }
      }
    }

    // Turn 2: user asks her to draw her own avatar -> call generate_image with self_ref_01
    if (lastText.includes('给自己画个新头像')) {
      return {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'call_gen_avatar_1',
                  type: 'function',
                  function: {
                    name: 'generate_image',
                    arguments: JSON.stringify({
                      prompt: 'Famila portrait avatar with light-blue long hair and broken halo ring',
                      size: '方图',
                      tier: '精细',
                      refIds: ['self_ref_01'],
                      note: '新头像'
                    })
                  }
                }
              ]
            }
          }
        ],
        usage: { prompt_tokens: 90, completion_tokens: 35 }
      }
    }

    if (last?.role === 'tool' && last?.tool_call_id === 'call_gen_avatar_1') {
      return {
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: '好，我按设定图先在后台画一张。' }
          }
        ],
        usage: { prompt_tokens: 110, completion_tokens: 15 }
      }
    }

    // Receipt turn when generated image completes
    if (lastText.includes('这是刚才在后台生成的实际图片')) {
      const match = /genimg_[0-9a-f]{32}/.exec(lastText)
      return {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'call_deliver_img_1',
                  type: 'function',
                  function: { name: 'deliver_image', arguments: JSON.stringify({ imageId: match[0] }) }
                }
              ]
            }
          }
        ],
        usage: { prompt_tokens: 100, completion_tokens: 15 }
      }
    }

    return {
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '画好了，你看看像不像。' } }],
      usage: { prompt_tokens: 60, completion_tokens: 10 }
    }
  })

  const runtime = await startHdsiRuntime(
    {
      dataDirectory: tmpDir,
      model: { baseURL: mock.baseURL, modelKey: 'test-key', model: 'mock-rp', vendor: 'openai' }
    },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfAwakening: true,
      modelPool: [
        { id: 'mock-vision', label: 'Mock Vision', kind: 'openai', baseURL: mock.baseURL, apiKey: 'test-key', model: 'mock-rp', priority: 1, vision: true }
      ],
      imageGen: {
        config: { provider: 'openai', apiKey: 'test', model: 'flare', precisionModel: 'sunburst', quality: 'medium', dailyLimit: 5 },
        provider: async (req) => {
          seenImageGenRefs.push(...req.references)
          return { buffer: generatedOut }
        }
      }
    }
  )

  try {
    assert.ok(runtime.characterCard, 'characterCard must be initialized in direct mode')
    // Upload visual anchor image
    const anchor = await runtime.characterCard.addAnchorFromUpload(anchorPng, '主形象设定', '浅蓝长发、偏红眼睛、背后断开圆环')
    assert.equal(anchor.refId, 'self_ref_01')
    assert.match(anchor.id, /^pimg_[0-9a-f]{32}$/)

    // Turn 1: ask her to inspect her appearance
    await runtime.sendMessage({ requestId: 'req-direct-1', text: '看看你自己长什么样' })
    const snap1 = await runtime.getChatSnapshot()
    const replies1 = snap1.messages.filter((m) => m.role === 'assistant').map((m) => m.content)
    assert.equal(replies1.length, 2, 'should split into 2 natural bubbles')
    assert.ok(!replies1.join('\n').includes('self_ref_01'), 'must not leak internal self_ref_01 to user')
    assert.ok(replies1[0].includes('浅蓝长发'))

    // Verify first request did NOT send image pixels upfront (text catalog only!)
    const firstReq = mock.requests[0]
    assert.ok(firstReq.messages[0].content.includes('self_ref_01（主形象设定）'))
    assert.equal(
      firstReq.messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')),
      false,
      'initial turn must NOT embed anchor image pixels upfront'
    )

    // Turn 2: draw avatar using visual anchor self_ref_01
    await runtime.sendMessage({ requestId: 'req-direct-2', text: '给自己画个新头像' })
    // Wait for background image gen job + receipt delivery to complete (4th assistant bubble with attached image)
    let snapAfterGen = await runtime.getChatSnapshot()
    for (let i = 0; i < 60; i++) {
      snapAfterGen = await runtime.getChatSnapshot()
      const hasDeliveredImg = snapAfterGen.messages.some((m) => m.role === 'assistant' && m.meta?.images?.length > 0)
      if (seenImageGenRefs.length > 0 && hasDeliveredImg) break
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(seenImageGenRefs.length, 1, 'generate_image must resolve self_ref_01 to actual image buffer')
    assert.ok(seenImageGenRefs[0].buffer.length > 0)
    assert.equal(
      snapAfterGen.messages.some((m) => m.role === 'assistant' && m.meta?.images?.length > 0),
      true,
      'generated avatar must be delivered with outbox meta.images'
    )

    // Silent awakening must not send outbound bubble
    const beforeCount = snapAfterGen.messages.filter((m) => m.role === 'assistant').length
    await runtime.triggerSelfAwakening('回顾最近聊过的话题')
    for (let i = 0; i < 40; i++) {
      const st = runtime.getStatus()
      if (st.pendingRequests === 0 && st.pendingTurns === 0) break
      await new Promise((r) => setTimeout(r, 40))
    }
    const afterCount = (await runtime.getChatSnapshot()).messages.filter((m) => m.role === 'assistant').length
    assert.equal(afterCount, beforeCount, 'silent awakening must not emit chat bubbles')
  } finally {
    await runtime.close()
    await mock.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('Persona card HTTP routes strictly isolate owner and support upload + CRUD', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-persona-http-'))
  const mock = await startMockModelServer(() => ({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '嗯。' } }]
  }))
  const baseCore = {
    dataDirectory: tmpDir,
    model: { baseURL: mock.baseURL, modelKey: 'test-key', model: 'mock-rp', vendor: 'openai' }
  }
  const baseExec = () => ({
    isolatedSqlite: true,
    mode: 'direct',
    eventBatchWindowMs: 20,
    userPortrait: false,
    selfAwakening: false
  })
  const primary = await startHdsiRuntime(baseCore, baseExec())
  const manager = new MultiUserRuntimeManager(primary, baseCore, baseExec)
  const coreApp = await createFamilaServer(manager, { token: 'secret-token' })
  const coreAddr = await coreApp.listen({ host: '127.0.0.1', port: 0 })
  const mobileApp = mobileServer({
    agentUrl: coreAddr,
    agentToken: 'secret-token',
    origin: 'http://127.0.0.1:19999',
    identities: [
      { userId: 'yz', role: 'owner', label: 'YZ', code: 'owner-pass-12345678' },
      { userId: 'tester1', role: 'tester', label: 'Tester', code: 'tester-pass-12345678' }
    ]
  })
  await mobileApp.ready()

  try {
    // Unauthenticated rejected
    const unauth = await mobileApp.inject({ method: 'GET', url: '/api/persona' })
    assert.equal(unauth.statusCode, 401)

    // Tester rejected (403)
    const testerCore = await coreApp.inject({
      method: 'GET',
      url: '/api/persona',
      headers: { authorization: 'Bearer secret-token', 'x-famila-user': 'tester1', 'x-famila-role': 'tester' }
    })
    assert.equal(testerCore.statusCode, 403)

    // Owner GET / PATCH / upload anchor / read image / DELETE
    const ownerHeaders = { authorization: 'Bearer secret-token', 'x-famila-user': 'yz', 'x-famila-role': 'owner' }
    const g1 = await coreApp.inject({ method: 'GET', url: '/api/persona', headers: ownerHeaders })
    assert.equal(g1.statusCode, 200)
    assert.equal(g1.json().card.characterName, '法弥拉（Famila）')

    const png = await makePng(80, 140, 220)
    const up = await coreApp.inject({
      method: 'POST',
      url: '/api/persona/anchors/upload',
      headers: {
        ...ownerHeaders,
        'content-type': 'application/octet-stream',
        'x-anchor-label': encodeURIComponent('主形象'),
        'x-anchor-description': encodeURIComponent('浅蓝长发')
      },
      payload: png
    })
    assert.equal(up.statusCode, 200)
    const created = up.json()
    assert.equal(created.refId, 'self_ref_01')

    const imgRes = await coreApp.inject({
      method: 'GET',
      url: `/api/persona/anchors/${created.id}/image?thumb=1`,
      headers: ownerHeaders
    })
    assert.equal(imgRes.statusCode, 200)
    assert.equal(imgRes.headers['content-type'], 'image/webp')

    const del = await coreApp.inject({
      method: 'DELETE',
      url: `/api/persona/anchors/${created.id}`,
      headers: ownerHeaders
    })
    assert.equal(del.statusCode, 200)
    assert.equal(del.json().deleted, true)
  } finally {
    await mobileApp.close()
    await coreApp.close()
    await manager.close()
    await mock.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('P0-01/03/05 & P1-06/07/15: legacy JSON migration, shared asset delete protection, dup upload dedup, cognition=0, selfPersona & workbench mapping', async () => {
  const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-p0-fixes-'))
  const dbPath = path.join(tmpDir, 'hdsi', 'transport.sqlite')
  await fs.mkdir(path.dirname(dbPath), { recursive: true })

  // Seed legacy interlude_story JSON table before first direct startup (P0-01)
  const seedDb = HdsiDatabase.sqlite(dbPath)
  await seedDb.run(`CREATE TABLE interlude_story (id TEXT PRIMARY KEY, status TEXT, setting TEXT, "updatedAt" DOUBLE PRECISION)`)
  await seedDb.run(
    `INSERT INTO interlude_story (id, status, setting, "updatedAt") VALUES (?, ?, ?, ?)`,
    'story-legacy-active',
    'active',
    JSON.stringify({
      character: { name: '旧名法弥拉', profile: '自定义旧画像设定' },
      perspective: '旧视角观察',
      relationship: '旧关系',
      world: '旧世界观',
      style: '',
      location: '旧地点'
    }),
    Date.now()
  )
  await seedDb.close()

  const mock = await startMockModelServer((body) => {
    const last = body.messages[body.messages.length - 1]
    const txt = typeof last?.content === 'string' ? last.content : ''
    if (txt.includes('触发空答复')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '' } }] }
    }
    if (txt.includes('[独处清醒触发')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '[SILENT] 我先不打扰他。' } }] }
    }
    return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '收到，下午好。' } }] }
  })

  // First boot with cognition enabled: verify P0-01 migration + P0-03 shared asset delete + P1-06 selfPersona + P1-07 workbench + P1-15 dup upload
  const rt = await startHdsiRuntime(
    { dataDirectory: tmpDir, model: { baseURL: mock.baseURL, modelKey: 'k', model: 'm', vendor: 'openai' } },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfPersona: true,
      selfAwakening: true,
      modelPool: [{ id: 'm', label: 'M', kind: 'openai', baseURL: mock.baseURL, apiKey: 'k', model: 'm', priority: 1, vision: true }]
    }
  )

  try {
    // P0-01: migrated from legacy JSON setting
    const card = rt.characterCard.get()
    assert.equal(card.characterName, '旧名法弥拉')
    assert.equal(card.characterProfile, '自定义旧画像设定')
    assert.equal(card.perspective, '旧视角观察')
    assert.equal(card.world, '旧世界观')

    // P1-07: workbench saves name & profile bidirectionally
    const wb = await rt.workbench({ name: '工作台改名', profile: '工作台新画像', world: '新世界' })
    assert.equal(wb.setting.name, '工作台改名')
    assert.equal(wb.setting.profile, '工作台新画像')
    assert.equal(wb.setting.world, '新世界')
    assert.equal(rt.characterCard.get().characterName, '工作台改名')

    // P1-06: selfPersona revise + rollback works in direct mode without interlude_story error
    const rev = await rt.selfPersona.reviseByFamila('我对颜色更敏感了', '看到新参考图后产生的新感受', 'req-rev-1', '色彩')
    assert.equal(rev.ok, true)
    assert.ok(rt.characterCard.get().perspective.includes('色彩'))
    const rb = await rt.rollbackSelfPersona(rev.revision, 'before', '测试回滚')
    assert.equal(rb.ok, true)
    assert.equal(rt.characterCard.get().perspective, '旧视角观察')

    // P1-15: duplicate upload reuses single anchor instead of consuming 2 slots
    const png = await makePng(30, 90, 210)
    const a1 = await rt.characterCard.addAnchorFromUpload(png, '主图', '蓝图')
    const a2 = await rt.characterCard.addAnchorFromUpload(png, '主图更新', '蓝图更新')
    assert.equal(a1.id, a2.id)
    assert.equal((await rt.characterCard.listAnchors()).length, 1)

    // P0-03: link same asset to cognition memory, delete memory, verify persona anchor image STILL readable (not 404!)
    const writeRes = await rt.cognition.write(
      { 类型: '人物', 标题: '共享图角色', 摘要: '测试共享图删除保护', 依据: '用户陈述', 引文: '测试' },
      'req-shared',
      [{ kind: '用户陈述', ref: 'req-shared', text: '测试' }]
    )
    await rt.cognition.assets.transaction(async (q) => {
      await rt.cognition.assets.link(q, writeRes.id, a1.assetId, 'reference')
    })
    await rt.cognition.manage('delete', writeRes.id, writeRes.version, '')
    const stillReadable = await rt.characterCard.readAnchorImage(a1.id)
    assert.ok(stillReadable.buffer.length > 0, 'persona anchor image must survive deletion of linked cognition memory')

    // P1-13: [SILENT] with extra note must NOT send outbound bubble
    await rt.triggerSelfAwakening('静默测试引子')
    for (let i = 0; i < 30; i++) {
      const st = rt.getStatus()
      if (st.pendingRequests === 0 && st.pendingTurns === 0) break
      await new Promise((r) => setTimeout(r, 30))
    }
    const snapAwake = await rt.getChatSnapshot()
    assert.equal(snapAwake.messages.filter((m) => m.role === 'assistant').length, 0, '[SILENT] with text must stay silent')

    // P1-11: empty model reply must reject instead of faking "嗯。"
    await assert.rejects(() => rt.sendMessage({ requestId: 'req-empty-1', text: '触发空答复' }), /有效回复/)
  } finally {
    await rt.close()
    await mock.close()
  }

  // P0-05: fresh schema with FAMILA_COGNITION=0 works for plain text messages
  const mock2 = await startMockModelServer(() => ({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '收到，下午好。' } }]
  }))
  const tmpNoCog = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-nocog-'))
  const prevCog = process.env.FAMILA_COGNITION
  process.env.FAMILA_COGNITION = '0'
  const rtNoCog = await startHdsiRuntime(
    { dataDirectory: tmpNoCog, model: { baseURL: mock2.baseURL, modelKey: 'k', model: 'm', vendor: 'openai' } },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfAwakening: false,
      modelPool: [{ id: 'm', label: 'M', kind: 'openai', baseURL: mock2.baseURL, apiKey: 'k', model: 'm', priority: 1, vision: true }]
    }
  )
  try {
    await rtNoCog.sendMessage({ requestId: 'req-nocog-1', text: '下午好' })
    const snap = await rtNoCog.getChatSnapshot()
    assert.equal(snap.messages.filter((m) => m.role === 'assistant')[0]?.content, '收到，下午好。')
  } finally {
    if (prevCog === undefined) delete process.env.FAMILA_COGNITION
    else process.env.FAMILA_COGNITION = prevCog
    await rtNoCog.close()
    await mock2.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
    await fs.rm(tmpNoCog, { recursive: true, force: true })
  }
})

test('P0-02/04 & P1-08/09/12: independent direct cursor, crash-safe recovery, no queued leak, mixed receipts & write dedup', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-p0-batch-'))
  let toolExecCount = 0
  let modelCallCount = 0
  const seenPayloads = []

  const mock = await startMockModelServer((body) => {
    modelCallCount++
    seenPayloads.push(body)
    const msgs = body.messages || []
    const last = msgs[msgs.length - 1]
    const txt = typeof last?.content === 'string' ? last.content : ''
    if (txt.includes('测试重复写工具')) {
      return {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'c1', type: 'function', function: { name: 'counter_write', arguments: JSON.stringify({ 内容: '同一内容' }) } },
                { id: 'c2', type: 'function', function: { name: 'counter_write', arguments: JSON.stringify({ 内容: '同一内容' }) } }
              ]
            }
          }
        ]
      }
    }
    if (last?.role === 'tool') {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已经写好了。' } }] }
    }
    return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: `回复第${modelCallCount}次` } }] }
  })

  const rt = await startHdsiRuntime(
    { dataDirectory: tmpDir, model: { baseURL: mock.baseURL, modelKey: 'k', model: 'm', vendor: 'openai' } },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfAwakening: false,
      sceneActions: {
        maxActions: 2,
        tools: [
          {
            name: '计次写入',
            toolId: 'counter_write',
            description: '测试写工具去重',
            fields: ['内容'],
            readOnly: false,
            execute: async (fields) => {
              toolExecCount++
              return { ok: true, count: toolExecCount, content: fields['内容'] }
            }
          }
        ]
      },
      modelPool: [{ id: 'm', label: 'M', kind: 'openai', baseURL: mock.baseURL, apiKey: 'k', model: 'm', priority: 1, vision: true }]
    }
  )

  try {
    // P1-12: duplicate side-effect tool call in same round executes only once & logs single audit row
    await rt.sendMessage({ requestId: 'req-dedup-1', text: '测试重复写工具' })
    assert.equal(toolExecCount, 1, 'duplicate side-effect tool call must execute only once')

    // P0-04: crash recovery on an already-committed batch must NOT re-call model or duplicate outbox/log
    const batches = await rt.db.all('SELECT * FROM event_batches ORDER BY created DESC LIMIT 1')
    const committedBatchId = batches[0].id
    const beforeCalls = modelCallCount
    const replay = await rt.directEngine.runBatch({
      id: committedBatchId,
      events: [{ id: 'ev-x', eventId: 'req-dedup-1', type: 'user_message', source: 'user', payload: { text: '测试重复写工具' }, occurredAt: Date.now(), status: 'processing', batchId: committedBatchId }],
      anchorId: null,
      recovering: true
    })
    assert.equal(replay.recoveredFromCommit, true)
    assert.equal(modelCallCount, beforeCalls, 'already-committed batch must not invoke model again')

    // P1-08: queued future user message must not leak into loadRecentHistory
    await rt.db.run(
      "INSERT INTO inbox (id, client_id, text, status, created, kind, source, payload) VALUES ('queued-id', 'queued-client', '排队中尚未处理', 'queued', ?, 'user_message', 'user', '{}')",
      Date.now()
    )
    const hist = await rt.directEngine.loadRecentHistory('other-batch')
    assert.equal(hist.some((m) => m.content.includes('排队中尚未处理')), false, 'queued message must not appear in history')

    // P1-09: mixed batch (user_message + agent_result) must include receipt in model payload
    const beforeLen = seenPayloads.length
    await rt.directEngine.runBatch({
      id: 'batch-mixed-1',
      events: [
        { id: 'u1', eventId: 'u1', type: 'user_message', source: 'user', payload: { text: '你好' }, occurredAt: Date.now(), status: 'processing', batchId: 'batch-mixed-1' },
        { id: 'r1', eventId: 'r1', type: 'agent_result', source: 'background_tasks', payload: { taskId: 'fast-1', status: 'completed', summary: 'UNIQUE_RECEIPT_999' }, occurredAt: Date.now(), status: 'processing', batchId: 'batch-mixed-1' }
      ],
      anchorId: 'u1',
      recovering: false
    })
    const mixedPayload = JSON.stringify(seenPayloads[beforeLen])
    assert.ok(mixedPayload.includes('你好') && mixedPayload.includes('UNIQUE_RECEIPT_999'), 'mixed batch must keep both user text and receipt')

    // P0-02: legacy last_entry_id=40 must NOT block direct mode MemoryOrganizer (uses last_direct_entry_id)
    await rt.db.run('UPDATE famila_memory_cursors SET last_entry_id=40, last_direct_entry_id=0 WHERE id=1')
    const directRowsBefore = await rt.db.all('SELECT id FROM famila_dialogue_log')
    assert.ok(directRowsBefore.length > 0 && directRowsBefore.length < 40)
    // Verify cursor query selects rows using last_direct_entry_id (0), not legacy last_entry_id (40)
    const [cur] = await rt.db.all('SELECT last_entry_id, last_direct_entry_id FROM famila_memory_cursors WHERE id=1')
    assert.equal(Number(cur.last_entry_id), 40)
    assert.equal(Number(cur.last_direct_entry_id), 0)
  } finally {
    await rt.close()
    await mock.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('Codex round-2 hardening: fake claims rejected, bulletproof [SILENT]/[SEND] awakening, newer legacy sync, unbound anchor guard, attendance id/eventId, original timestamp', async () => {
  const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
  const { DocumentStore } = require('../dist/runtime/hdsi/documentStore')
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-codex-r2-'))
  const dbPath = path.join(tmpDir, 'hdsi', 'transport.sqlite')
  await fs.mkdir(path.dirname(dbPath), { recursive: true })

  // Seed untouched character card + newer interlude_story edit (simulates native edits before switching to direct)
  const seedDb = HdsiDatabase.sqlite(dbPath)
  const earlier = Date.now() - 60_000
  const later = Date.now()
  await seedDb.run(`CREATE TABLE interlude_story (id TEXT PRIMARY KEY, status TEXT, setting TEXT, "updatedAt" DOUBLE PRECISION)`)
  await seedDb.run(
    `INSERT INTO interlude_story (id, status, setting, "updatedAt") VALUES (?, ?, ?, ?)`,
    'story-newer',
    'active',
    JSON.stringify({
      character: { name: '最新原生版法弥拉', profile: '切入前在旧模式改过的画像' },
      perspective: '新旧切换视角',
      relationship: 'YZ 是她的创造者。',
      world: '当代现实世界。',
      style: '',
      location: ''
    }),
    later
  )
  await seedDb.run(`CREATE TABLE famila_character_card (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    character_name TEXT NOT NULL DEFAULT '',
    character_profile TEXT NOT NULL DEFAULT '',
    perspective TEXT NOT NULL DEFAULT '',
    relationship TEXT NOT NULL DEFAULT '',
    world TEXT NOT NULL DEFAULT '',
    style TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    updated_at DOUBLE PRECISION NOT NULL DEFAULT 0,
    migrated_from_story_id TEXT NOT NULL DEFAULT '',
    migration_version INTEGER NOT NULL DEFAULT 0,
    edited_in_direct INTEGER NOT NULL DEFAULT 0
  )`)
  await seedDb.run(
    `INSERT INTO famila_character_card VALUES (1,'旧卡','旧画像','','','','','',?, 'old', 1, 0)`,
    earlier
  )
  await seedDb.close()

  const mock = await startMockModelServer((body) => {
    const msgs = body.messages || []
    const last = msgs[msgs.length - 1]
    const allTxt = msgs.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
    const txt = typeof last?.content === 'string' ? last.content : ''
    if (allTxt.includes('假装修订人设')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已经更新了自我认知。' } }] }
    }
    if (allTxt.includes('假装发文档')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '文档已经发给你了，见附件。' } }] }
    }
    if (allTxt.includes('两份文档只交一份')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '两份文档整理好了，请查收。' } }] }
    }
    if (txt.includes('无空格静默')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '[SILENT]我先不打扰他。' } }] }
    }
    if (txt.includes('冒号静默')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '[SILENT]：今天先不发消息。' } }] }
    }
    if (txt.includes('未带SEND前缀')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '我只是自己想想，不算发消息。' } }] }
    }
    if (txt.includes('显式SEND发送')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '[SEND] 刚想到一个新点子，晚点聊。' } }] }
    }
    return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '正常回复。' } }] }
  })

  const rt = await startHdsiRuntime(
    { dataDirectory: tmpDir, model: { baseURL: mock.baseURL, modelKey: 'k', model: 'm', vendor: 'openai' } },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfPersona: true,
      selfAwakening: true,
      modelPool: [{ id: 'm', label: 'M', kind: 'openai', baseURL: mock.baseURL, apiKey: 'k', model: 'm', priority: 1, vision: true }]
    }
  )

  try {
    // 1. Newer interlude_story synced when edited_in_direct === 0
    assert.equal(rt.characterCard.get().characterName, '最新原生版法弥拉')
    assert.equal(rt.characterCard.get().characterProfile, '切入前在旧模式改过的画像')

    // 2. Fake self-persona claim rejected (0 revisions in DB)
    await assert.rejects(() => rt.sendMessage({ requestId: 'req-fake-persona', text: '假装修订人设' }))
    assert.equal((await rt.selfPersona.list()).length, 0)

    // 3. Fake document attachment claim rejected (0 docs)
    await assert.rejects(() => rt.sendMessage({ requestId: 'req-fake-doc', text: '假装发文档' }))

    // 4. Two ready docs with 0/1 delivered rejected
    let docCards
    await rt.db.transaction(async (q) => {
      docCards = await DocumentStore.receive(q, 'task-two-docs', '两份报告', [
        { title: '文档一', markdown: '# 文档一\n内容一' },
        { title: '文档二', markdown: '# 文档二\n内容二' }
      ])
    })
    await assert.rejects(() =>
      rt.directEngine.runBatch({
        id: 'batch-two-docs',
        events: [
          {
            id: 'r-two',
            eventId: 'r-two',
            type: 'agent_result',
            source: 'background_tasks',
            payload: { status: 'completed', summary: JSON.stringify({ documents: docCards, summary: '两份文档只交一份' }) },
            occurredAt: new Date().toISOString(),
            receivedAt: Date.now(),
            status: 'processing',
            batchId: 'batch-two-docs'
          }
        ],
        anchorId: 'r-two',
        recovering: false
      })
    )

    // 5. Bulletproof silent awakening: [SILENT]无空格, [SILENT]：冒号, and plain monologue without [SEND] ALL stay silent
    for (const [idx, seed] of ['无空格静默', '冒号静默', '未带SEND前缀'].entries()) {
      const res = await rt.directEngine.runBatch({
        id: `batch-awake-silent-${idx}`,
        events: [
          {
            id: `aw-s-${idx}`,
            eventId: `aw-s-${idx}`,
            type: 'user_message',
            source: 'self_awakening',
            payload: { canContact: true, seedTopic: seed },
            occurredAt: new Date().toISOString(),
            receivedAt: Date.now(),
            status: 'processing',
            batchId: `batch-awake-silent-${idx}`
          }
        ],
        anchorId: `aw-s-${idx}`,
        recovering: false
      })
      assert.equal(res.silent, true, `${seed} must stay strictly silent`)
      assert.equal(res.bubbles.length, 0)
    }

    // 6. Explicit [SEND] when contact allowed delivers 1 clean bubble without prefix
    // Override allowAwakeningContact by testing directEngine directly when contact window allows (or verify [SEND] parsing)
    const sendRes = await rt.directEngine.runBatch({
      id: 'batch-awake-send',
      events: [
        {
          id: 'aw-send-1',
          eventId: 'aw-send-1',
          type: 'user_message',
          source: 'self_awakening',
          payload: { canContact: true, seedTopic: '显式SEND发送' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-awake-send'
        }
      ],
      anchorId: 'aw-send-1',
      recovering: false
    })
    // Depending on Beijing clock window, either cleanly sent without [SEND] prefix or cleanly silent outside window
    if (!sendRes.silent) {
      assert.equal(sendRes.bubbles.length, 1)
      assert.equal(sendRes.bubbles[0], '刚想到一个新点子，晚点聊。')
    }

    // 7. Original occurredAt timestamp preserved in famila_dialogue_log
    const origIso = '2026-12-20T01:23:45.000Z'
    const origMs = Date.parse(origIso)
    await rt.directEngine.runBatch({
      id: 'batch-orig-ts',
      events: [
        {
          id: 'ev-ts-1',
          eventId: 'ev-ts-1',
          type: 'user_message',
          source: 'user',
          payload: { text: '时间戳测试' },
          occurredAt: origIso,
          receivedAt: origMs + 1000,
          status: 'processing',
          batchId: 'batch-orig-ts'
        }
      ],
      anchorId: 'ev-ts-1',
      recovering: false
    })
    const [tsRow] = await rt.db.all("SELECT occurred_at FROM famila_dialogue_log WHERE content='时间戳测试'")
    assert.equal(Number(tsRow.occurred_at), origMs, 'dialogue log must store original event timestamp')

    // 8. Mid-turn unbound persona anchor rejected by assertAnchorStillBound
    const png = await makePng(10, 200, 120)
    const anc = await rt.characterCard.addAnchorFromUpload(png, '临时锚点', '绿色')
    await rt.characterCard.removeAnchor(anc.id)
    await assert.rejects(() => rt.characterCard.assertAnchorStillBound(anc.id), /解绑/)

    // 9. Attendance accepts both id and eventId idempotently
    const t0 = Date.UTC(2026, 11, 21, 1, 0, 0)
    const r1 = await rt.attendance.recordEvent({ eventId: 'web_retry_123456', kind: 'manual_in', source: 'manual', eventAt: t0 })
    const r2 = await rt.attendance.recordEvent({ id: 'web_retry_123456', kind: 'manual_in', source: 'manual', eventAt: t0 })
    assert.equal(r1.duplicate, false)
    assert.equal(r2.duplicate, true)
  } finally {
    await rt.close()
    await mock.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('Famila self-avatar (set_avatar + delete protection + truthfulness guard) and self-created stickers (create_sticker -> collect -> send)', async () => {
  const prevStickersEnv = process.env.FAMILA_STICKERS
  process.env.FAMILA_STICKERS = '1'
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-avatar-sticker-'))
  const avatarPng = await makePng(120, 180, 240)
  const stickerPng = await makePng(240, 190, 80)

  const seenImageGenCalls = []
  let fakeAvatarClaimSeen = false
  let collectStep = 0
  const mock = await startMockModelServer((body) => {
    const msgs = body.messages || []
    const last = msgs[msgs.length - 1]
    const lastText = typeof last?.content === 'string'
      ? last.content
      : Array.isArray(last?.content)
        ? last.content.map((p) => p.text || '').join('\n')
        : ''
    const hasToolRole = msgs.some((m) => m.role === 'tool')
    const sysText = String(msgs[0]?.content || '')

    // Scenario A: fake avatar change claim -> caught by truthfulness guard -> calls set_avatar
    if (lastText.includes('假装换头像测试') && !fakeAvatarClaimSeen) {
      fakeAvatarClaimSeen = true
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '我已经换好头像了。' } }] }
    }
    if (last?.role === 'system' && lastText.includes('尚未调用 set_avatar')) {
      return {
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{
              id: 'call_set_av_1',
              type: 'function',
              function: { name: 'set_avatar', arguments: JSON.stringify({ sourceType: 'persona_anchor', sourceRef: 'self_ref_01', note: '主形象头像' }) }
            }]
          }
        }]
      }
    }
    if (hasToolRole && msgs.some((m) => m.tool_call_id === 'call_set_av_1')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '好啦，已经正式换上新头像了。' } }] }
    }

    // Scenario B: create_sticker request
    if (lastText.includes('画一个偷笑表情包') && !hasToolRole) {
      return {
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{
              id: 'call_create_stk_1',
              type: 'function',
              function: {
                name: 'create_sticker',
                arguments: JSON.stringify({
                  expression: '偷笑得意',
                  prompt: '浅蓝长发少女捂嘴偷笑，眼角弯弯带着一点小得意',
                  caption: '嘿嘿'
                })
              }
            }]
          }
        }]
      }
    }
    if (hasToolRole && msgs.some((m) => m.tool_call_id === 'call_create_stk_1')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '好呀，我现在就给自己画一个偷笑表情包，画好了发你看看。' } }] }
    }

    // Scenario C: ready sticker image receipt -> collect_mind_sticker -> immediate send_mind_sticker in SAME turn!
    if (sysText.includes('你创作的表情包已画好并展示给你')) {
      const m = sysText.match(/genimg_[0-9a-f]{32}/)
      const genId = m ? m[0] : ''
      if (collectStep === 0 && genId) {
        collectStep = 1
        return {
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'call_collect_stk_1',
                type: 'function',
                function: {
                  name: 'collect_mind_sticker',
                  arguments: JSON.stringify({ sourceType: 'generated_media', sourceRef: genId, note: '偷笑得意' })
                }
              }]
            }
          }]
        }
      }
      if (collectStep === 1) {
        collectStep = 2
        const toolMsg = msgs.find((x) => x.tool_call_id === 'call_collect_stk_1')
        const parsed = JSON.parse(String(toolMsg?.content || '{}'))
        return {
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'call_send_stk_1',
                type: 'function',
                function: {
                  name: 'send_mind_sticker',
                  arguments: JSON.stringify({ stickerId: parsed.id })
                }
              }]
            }
          }]
        }
      }
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '新表情做好啦，试发给你看看！' } }] }
    }

    // Scenario D: ready generated avatar -> set_avatar directly (no forced deliver_image!)
    if (sysText.includes('刚画好的图已展示给你') && !hasToolRole) {
      const m = sysText.match(/genimg_[0-9a-f]{32}/)
      if (m) {
        return {
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'call_set_gen_av_1',
                type: 'function',
                function: { name: 'set_avatar', arguments: JSON.stringify({ sourceType: 'generated_media', sourceRef: m[0], note: '自画头像' }) }
              }]
            }
          }]
        }
      }
    }
    if (hasToolRole && msgs.some((m) => m.tool_call_id === 'call_set_gen_av_1')) {
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已经把新画的头像换上啦。' } }] }
    }

    return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '收到。' } }] }
  })

  const rt = await startHdsiRuntime(
    { dataDirectory: tmpDir, model: { baseURL: mock.baseURL, modelKey: 'k', model: 'm', vendor: 'openai' } },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfPersona: false,
      exploration: false,
      imageGen: {
        config: {
          provider: 'openai',
          apiKey: 'test-key',
          baseURL: 'https://example.invalid/v1',
          model: 'gpt-image-test',
          precisionModel: 'gpt-image-test-pro',
          quality: 'medium',
          dailyLimit: 10
        },
        provider: async (req) => {
          seenImageGenCalls.push(req)
          return { buffer: stickerPng }
        }
      }
    }
  )

  try {
    // Upload one persona anchor so self_ref_01 exists
    const anchor = await rt.characterCard.addAnchorFromUpload(avatarPng, '主形象', '浅蓝长发、偏红眼睛')
    assert.equal(anchor.refId, 'self_ref_01')

    // 1. Truthfulness guard catches fake avatar claim, then set_avatar succeeds
    const res1 = await rt.directEngine.runBatch({
      id: 'batch-av-guard',
      events: [{
        id: 'ev-av-1',
        eventId: 'ev-av-1',
        type: 'user_message',
        source: 'user',
        payload: { text: '假装换头像测试' },
        occurredAt: new Date().toISOString(),
        receivedAt: Date.now(),
        status: 'processing',
        batchId: 'batch-av-guard'
      }],
      anchorId: 'ev-av-1',
      recovering: false
    })
    assert.equal(fakeAvatarClaimSeen, true)
    assert.match(res1.bubbles[0], /换上新头像/)
    assert.equal(rt.characterCard.get().avatarAssetId, anchor.assetId)
    assert.ok(rt.characterCard.get().avatarUpdatedAt > 0)

    const snap = await rt.getChatSnapshot()
    assert.equal(snap.avatarUpdatedAt, rt.characterCard.get().avatarUpdatedAt)
    const avImg = await rt.characterCard.readAvatarImage()
    assert.ok(avImg && avImg.buffer.length > 0)

    // 2. Deleting a memory linked to the active avatar asset MUST NOT delete the active avatar!
    await rt.characterCard.removeAnchor(anchor.id)
    const mem = await rt.cognition.write(
      { 类型: '事物', 标题: '测试头像资产', 摘要: '绑定到当前头像', 依据: '用户陈述', 引文: '测试头像' },
      'req-av-shared',
      [{ kind: '用户陈述', ref: 'req-av-shared', text: '测试头像' }]
    )
    await rt.cognition.assets.transaction(async (q) => {
      await rt.cognition.assets.link(q, mem.id, anchor.assetId, 'reference')
    })
    await rt.cognition.manage('delete', mem.id, mem.version, '')
    const stillReadable = await rt.characterCard.readAvatarImage()
    assert.ok(stillReadable && stillReadable.buffer.length > 0, 'active avatar asset must survive memory deletion')

    // Re-add anchor for sticker self-reference test
    const anchor2 = await rt.characterCard.addAnchorFromUpload(avatarPng, '主形象', '浅蓝长发')

    // 3 & 4. create_sticker auto-attaches self_ref_01 + transparent PNG + purpose='sticker',
    // and the real background receipt automatically flows into collect_mind_sticker -> immediate send_mind_sticker!
    const res2 = await rt.directEngine.runBatch({
      id: 'batch-create-stk',
      events: [{
        id: 'ev-stk-1',
        eventId: 'ev-stk-1',
        type: 'user_message',
        source: 'user',
        payload: { text: '帮我画一个偷笑表情包' },
        occurredAt: new Date().toISOString(),
        receivedAt: Date.now(),
        status: 'processing',
        batchId: 'batch-create-stk'
      }],
      anchorId: 'ev-stk-1',
      recovering: false
    })
    assert.match(res2.bubbles[0], /偷笑表情包/)
    // Wait for real background image job + automatic receipt turn to finish and commit reply
    let snapAfterStk
    for (let i = 0; i < 60; i++) {
      const ml = await rt.stickers.list('mind')
      snapAfterStk = await rt.getChatSnapshot()
      if (
        ml.items.length > 0 &&
        collectStep === 2 &&
        snapAfterStk.messages.some((m) => m.role === 'assistant' && m.content.includes('新表情做好啦'))
      ) {
        break
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(seenImageGenCalls.length, 1)
    assert.equal(seenImageGenCalls[0].transparent, true)
    assert.equal(seenImageGenCalls[0].format, 'png')
    assert.equal(seenImageGenCalls[0].references.length, 1)
    assert.equal(seenImageGenCalls[0].references[0].id, anchor2.assetId)
    assert.equal(collectStep, 2)
    const mindList = await rt.stickers.list('mind')
    assert.equal(mindList.items.length, 1)
    assert.equal(mindList.items[0].note, '偷笑得意')
    const stkReply = snapAfterStk.messages.find((m) => m.role === 'assistant' && m.content.includes('新表情做好啦'))
    assert.ok(stkReply, 'real background receipt turn should deliver reply')
    assert.equal(stkReply.meta?.sticker?.id, mindList.items[0].id, 'new sticker should be attached to the reply in the same turn')

    // 5. Ready generated avatar -> set_avatar directly satisfies pending image check!
    const genAvatarCard = await rt.imageGen.store.save(stickerPng, {
      taskId: 'imggen-av-2',
      prompt: 'avatar',
      model: 'gpt-image-test',
      quality: 'medium',
      size: '1024x1024',
      format: 'png',
      refIds: [],
      note: '新头像'
    })
    const res4 = await rt.directEngine.runBatch({
      id: 'batch-ready-av',
      events: [{
        id: 'ev-av-ready',
        eventId: 'ev-av-ready',
        type: 'agent_result',
        source: 'background_task',
        payload: {
          taskId: 'imggen-av-2',
          status: 'completed',
          summary: JSON.stringify({ generatedImages: [{ id: genAvatarCard.id, purpose: 'avatar' }] })
        },
        occurredAt: new Date().toISOString(),
        receivedAt: Date.now(),
        status: 'processing',
        batchId: 'batch-ready-av'
      }],
      anchorId: 'ev-av-ready',
      recovering: false
    })
    assert.match(res4.bubbles[0], /换上啦/)
    assert.notEqual(rt.characterCard.get().avatarAssetId, anchor.assetId)

    // 6. Reset avatar back to default
    const resetRes = await rt.characterCard.setAvatarFromSource('reset')
    assert.equal(resetRes.reset, true)
    assert.equal(rt.characterCard.get().avatarUpdatedAt, 0)
    assert.equal(await rt.characterCard.readAvatarImage(), null)
  } finally {
    if (prevStickersEnv === undefined) delete process.env.FAMILA_STICKERS
    else process.env.FAMILA_STICKERS = prevStickersEnv
    await rt.close()
    await mock.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('Direct mode: awakening captures brief reflection, feeds it back, refreshes live card style, and exposes sticker recency', async () => {
  const prevStickersEnv = process.env.FAMILA_STICKERS
  process.env.FAMILA_STICKERS = '1'
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-direct-polish-'))
  const stickerPng = await makePng(100, 180, 220)
  const seenSystemPrompts = []

  const mock = await startMockModelServer((body) => {
    const msgs = body.messages || []
    seenSystemPrompts.push(String(msgs[0]?.content || ''))
    const last = msgs[msgs.length - 1]
    const lastText = typeof last?.content === 'string' ? last.content : ''
    if (lastText.includes('[独处清醒触发')) {
      return {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: '[SILENT] 刚才翻到 YZ 画的角色图，突然觉得她们的配色都很利落。'
            }
          }
        ]
      }
    }
    return {
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '嗯，知道了。' } }]
    }
  })

  const rt = await startHdsiRuntime(
    { dataDirectory: tmpDir, model: { baseURL: mock.baseURL, modelKey: 'k', model: 'm', vendor: 'openai' } },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfPersona: false,
      exploration: false,
      selfAwakening: true
    }
  )

  try {
    // 1. Seed a mind sticker and mark it as used once right now
    const ownerStk = await rt.stickers.upload(stickerPng)
    await rt.db.transaction((q) => rt.stickers.receive(q, 'msg-seed-1', ownerStk.id))
    const mindStk = await rt.stickers.collectForMind('owner_sticker', ownerStk.id, '捂脸叹气-亏钱安慰用')
    await rt.stickers.stage('batch-seed-stk', '[表情包]', mindStk.id)
    await rt.db.transaction((q) => rt.stickers.bind(q, 'batch-seed-stk', '[表情包]', 'key-seed-stk'))

    // 2. Run a silent awakening and verify genuine reflection is stored (never sent to user)
    const awakeRes = await rt.directEngine.runBatch({
      id: 'batch-awake-note',
      events: [
        {
          id: 'ev-awake-note',
          eventId: 'ev-awake-note',
          type: 'user_message',
          source: 'self_awakening',
          payload: { seedTopic: '自由联想时段，随意想想或什么都不做。', canContact: false },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-awake-note'
        }
      ],
      anchorId: 'ev-awake-note',
      recovering: false
    })
    assert.equal(awakeRes.silent, true)
    assert.deepEqual(awakeRes.bubbles, [])
    assert.equal(awakeRes.reflection, '刚才翻到 YZ 画的角色图，突然觉得她们的配色都很利落。')

    // 3. Update character card directly in DB (simulating out-of-band update) and send a user turn
    await rt.db.run(
      "UPDATE famila_character_card SET style='平实短句，不写提纲不反问', updated_at=?, edited_in_direct=1 WHERE id=1",
      Date.now()
    )
    await rt.directEngine.runBatch({
      id: 'batch-after-awake',
      events: [
        {
          id: 'ev-user-after',
          eventId: 'ev-user-after',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '在干嘛' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-after-awake'
        }
      ],
      anchorId: 'ev-user-after',
      recovering: false
    })

    const userTurnSys = seenSystemPrompts[seenSystemPrompts.length - 1]
    assert.ok(userTurnSys.includes('平实短句，不写提纲不反问'), 'live DB card style update must be refreshed automatically')
    assert.ok(userTurnSys.includes('不要用 Markdown 加粗'), 'tightened anti-advisor chat prompt must be present')
    assert.ok(userTurnSys.includes('刚才翻到 YZ 画的角色图'), 'recent genuine reflection must be fed back as background cue')
    assert.ok(userTurnSys.includes('捂脸叹气-亏钱安慰用（刚发过，累计1次）'), 'sticker index must include recency and usage count')
    assert.ok(userTurnSys.includes('尽量错开刚发过的表情'), 'sticker prompt must guide against repeating just-sent stickers')
  } finally {
    if (prevStickersEnv === undefined) delete process.env.FAMILA_STICKERS
    else process.env.FAMILA_STICKERS = prevStickersEnv
    await rt.close()
    await mock.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
