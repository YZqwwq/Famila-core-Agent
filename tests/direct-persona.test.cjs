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

test('splitNativeBubbles splits at most 2 bubbles and strips leaked internal IDs', () => {
  assert.deepEqual(splitNativeBubbles('早上好\n---\n今天去公司了吗？'), ['早上好', '今天去公司了吗？'])
  assert.deepEqual(splitNativeBubbles('第一句\n---\n第二句\n---\n第三句', 2), ['第一句', '第二句\n\n第三句'])
  assert.deepEqual(splitNativeBubbles('我看了 self_ref_01 和 memimg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 挺清楚的'), [
    '我看了  和  挺清楚的'
  ])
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
