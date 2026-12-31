const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const sharp = require('sharp')

const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { createFamilaServer } = require('../dist/server')

async function makeJpeg(r, g, b) {
  return sharp({ create: { width: 32, height: 24, channels: 3, background: { r, g, b } } })
    .jpeg({ quality: 80 })
    .toBuffer()
}

test('RemoteDeviceHub: registration, long-poll ephemeral screen capture, privacy blacklist, revocation, and owner-only HTTP isolation', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-remote-dev-'))
  const jpegBuf = await makeJpeg(42, 130, 210)
  const observedModelBodies = []

  let modelTurn = 0
  const modelServer = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    observedModelBodies.push(body)
    const msgs = body.messages || []
    const last = msgs[msgs.length - 1]
    const lastText = typeof last?.content === 'string' ? last.content : ''

    if (lastText.includes('看看我 Mac 屏幕上')) {
      modelTurn++
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_view_1',
                    type: 'function',
                    function: {
                      name: 'view_device_screen',
                      arguments: JSON.stringify({ device: 'Mac', reason: '帮主人看 Mac 当前屏幕' })
                    }
                  }
                ]
              }
            }
          ]
        })
      )
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '看到了，你 Mac 屏幕上开着 Cursor。' } }]
      })
    )
  })
  await new Promise((r) => modelServer.listen(0, '127.0.0.1', r))
  const modelPort = modelServer.address().port

  const prevStickers = process.env.FAMILA_STICKERS
  process.env.FAMILA_STICKERS = '1'
  const rt = await startHdsiRuntime(
    {
      dataDirectory: tmpDir,
      model: { baseURL: `http://127.0.0.1:${modelPort}/v1`, modelKey: 'k', model: 'gemini-4-hydrogen', vendor: 'google' }
    },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfPersona: false,
      exploration: false,
      selfAwakening: true,
      imageGen: {
        config: { provider: 'openai', apiKey: 'test' },
        provider: async () => ({ buffer: jpegBuf, mime: 'image/jpeg', model: 'mock-img' })
      }
    }
  )

  const app = createFamilaServer(rt, { token: 'core-secret-token' })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`
  const ownerHeaders = {
    authorization: 'Bearer core-secret-token',
    'x-famila-user': 'yz',
    'x-famila-role': 'owner',
    'content-type': 'application/json'
  }
  const testerHeaders = {
    authorization: 'Bearer core-secret-token',
    'x-famila-user': 'guest1',
    'x-famila-role': 'tester',
    'content-type': 'application/json'
  }

  try {
    // 1. Tester is strictly forbidden (403)
    const testerRes = await fetch(`${baseUrl}/api/devices`, { headers: testerHeaders })
    assert.equal(testerRes.status, 403)

    // 2. Register owner Mac device
    const regRes = await fetch(`${baseUrl}/api/devices/register`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ deviceKey: 'macos-test-001', name: '主力 MacBook', platform: 'macos', appVersion: '0.1.4' })
    })
    assert.equal(regRes.status, 200)
    const regData = await regRes.json()
    assert.match(regData.device.id, /^dev_[a-f0-9]{16}$/)
    assert.match(regData.deviceToken, /^famdev_[a-f0-9]{48}$/)

    // 3. Invalid device token rejected (401)
    const badPoll = await fetch(`${baseUrl}/api/devices/poll?waitMs=10`, {
      headers: { ...ownerHeaders, 'x-famila-device-token': 'Bearer famdev_' + '0'.repeat(48) }
    })
    assert.equal(badPoll.status, 401)

    // 4. Start simulated device long-poll, then trigger DirectChatEngine view_device_screen
    const pollPromise = fetch(
      `${baseUrl}/api/devices/poll?allow=1&app=Cursor&title=App.tsx&version=0.1.4&waitMs=5000`,
      { headers: { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` } }
    ).then((r) => r.json())

    // Wait briefly so long-poll is registered as active waiter
    await new Promise((r) => setTimeout(r, 80))

    const chatPromise = rt.directEngine.runBatch({
      id: 'batch-remote-screen',
      events: [
        {
          id: 'ev-remote-screen',
          eventId: 'ev-remote-screen',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '帮我看看我 Mac 屏幕上现在是什么' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-remote-screen'
        }
      ],
      anchorId: 'ev-remote-screen',
      recovering: false
    })

    const pollResp = await pollPromise
    assert.equal(pollResp.ok, true)
    assert.equal(pollResp.command?.command, 'capture_screen')
    assert.ok(pollResp.privacy?.apps?.includes('1Password'))

    // Device uploads ephemeral JPEG screenshot
    const submitRes = await fetch(`${baseUrl}/api/devices/result`, {
      method: 'POST',
      headers: { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` },
      body: JSON.stringify({
        requestId: pollResp.command.requestId,
        ok: true,
        status: 'ok',
        mime: 'image/jpeg',
        base64: jpegBuf.toString('base64'),
        activeApp: 'Cursor',
        activeWindowTitle: 'App.tsx'
      })
    })
    assert.equal(submitRes.status, 200)

    const chatRes = await chatPromise
    assert.equal(chatRes.bubbles[0], '看到了，你 Mac 屏幕上开着 Cursor。')
    assert.equal(modelTurn, 1)

    // Verify Gemini received the exact JPEG bytes ephemerally as image_url
    const secondCall = observedModelBodies[observedModelBodies.length - 1]
    const injectedMsg = secondCall.messages.find((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'))
    assert.ok(injectedMsg, 'expected multimodal image injection for remote screen capture')
    const imgPart = injectedMsg.content.find((p) => p.type === 'image_url')
    assert.equal(imgPart.image_url.url, `data:image/jpeg;base64,${jpegBuf.toString('base64')}`)

    // 5. Server-side defense-in-depth blacklist check blocks 1Password even if device sent bytes
    const poll2 = fetch(`${baseUrl}/api/devices/poll?allow=1&app=1Password&waitMs=5000`, {
      headers: { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` }
    }).then((r) => r.json())
    await new Promise((r) => setTimeout(r, 80))
    const cap2Promise = rt.remoteDevices.requestScreenCapture('Mac', '测试黑名单拦截')
    const poll2Resp = await poll2
    await fetch(`${baseUrl}/api/devices/result`, {
      method: 'POST',
      headers: { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` },
      body: JSON.stringify({
        requestId: poll2Resp.command.requestId,
        ok: true,
        mime: 'image/jpeg',
        base64: jpegBuf.toString('base64'),
        activeApp: '1Password',
        activeWindowTitle: 'Vault'
      })
    })
    const cap2 = await cap2Promise
    assert.equal(cap2.ok, false)
    assert.equal(cap2.status, 'blocked_blacklist')
    assert.equal(cap2.buffer, undefined)

    // 5.5 Ordinary chat keeps remote screen tools resident while folding heavy creative tools into 形象与创作 drawer
    observedModelBodies.length = 0
    await rt.directEngine.runBatch({
      id: 'batch-ordinary-chat-tools',
      events: [
        {
          id: 'ev-ordinary-chat-tools',
          eventId: 'ev-ordinary-chat-tools',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '早安，刚泡完咖啡准备开始干活' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-ordinary-chat-tools'
        }
      ],
      anchorId: 'ev-ordinary-chat-tools',
      recovering: false
    })
    const ordinaryTools = observedModelBodies[0]?.tools || []
    const ordinaryToolNames = ordinaryTools.map((t) => t.function?.name)
    assert.equal(ordinaryToolNames.includes('list_my_devices'), true)
    assert.equal(ordinaryToolNames.includes('view_device_screen'), true)
    assert.equal(ordinaryToolNames.includes('generate_image'), false)
    assert.equal(ordinaryToolNames.includes('create_sticker'), false)
    assert.equal(ordinaryToolNames.includes('set_avatar'), false)
    assert.equal(ordinaryToolNames.includes('collect_mind_sticker'), false)
    assert.equal(ordinaryToolNames.includes('manage_mind_sticker'), false)
    assert.equal(ordinaryToolNames.includes('archive_memory_image'), false)
    const openToolsetDecl = ordinaryTools.find((t) => t.function?.name === 'open_toolset')
    assert.ok(openToolsetDecl, 'expected open_toolset to be available')
    assert.ok(openToolsetDecl.function?.parameters?.properties?.['名称']?.enum?.includes('形象与创作'))

    // Creative intent auto-preopens 形象与创作 drawer on round 0
    observedModelBodies.length = 0
    await rt.directEngine.runBatch({
      id: 'batch-creative-chat-tools',
      events: [
        {
          id: 'ev-creative-chat-tools',
          eventId: 'ev-creative-chat-tools',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '帮自己画个新头像或者收藏一张表情包吧' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-creative-chat-tools'
        }
      ],
      anchorId: 'ev-creative-chat-tools',
      recovering: false
    })
    const creativeToolNames = (observedModelBodies[0]?.tools || []).map((t) => t.function?.name)
    assert.equal(creativeToolNames.includes('generate_image'), true)
    assert.equal(creativeToolNames.includes('create_sticker'), true)
    assert.equal(creativeToolNames.includes('collect_mind_sticker'), true)
    assert.equal(creativeToolNames.includes('list_my_devices'), true)
    assert.equal(creativeToolNames.includes('view_device_screen'), true)

    // 6. Self-awakening must NEVER see view_device_screen tool
    observedModelBodies.length = 0
    await rt.directEngine.runBatch({
      id: 'batch-awake-no-screen',
      events: [
        {
          id: 'ev-awake-no-screen',
          eventId: 'ev-awake-no-screen',
          type: 'user_message',
          source: 'self_awakening',
          payload: { seedTopic: '独处时间', canContact: false },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-awake-no-screen'
        }
      ],
      anchorId: 'ev-awake-no-screen',
      recovering: false
    })
    const awakeToolNames = (observedModelBodies[0]?.tools || []).map((t) => t.function?.name)
    assert.equal(awakeToolNames.includes('view_device_screen'), false)
    assert.equal(awakeToolNames.includes('list_my_devices'), false)

    // 7. Audit logs record both views; privacy config updates; revocation invalidates token immediately
    const ov = await (await fetch(`${baseUrl}/api/devices`, { headers: ownerHeaders })).json()
    assert.equal(ov.devices.length, 1)
    assert.equal(ov.devices[0].activeApp, '隐私保护中')
    assert.ok(ov.logs.some((l) => l.status === 'ok'))
    assert.ok(ov.logs.some((l) => l.status === 'blocked_blacklist'))

    const delRes = await fetch(`${baseUrl}/api/devices/${regData.device.id}`, {
      method: 'DELETE',
      headers: {
        authorization: ownerHeaders.authorization,
        'x-famila-user': 'yz',
        'x-famila-role': 'owner'
      }
    })
    assert.equal(delRes.status, 200)
    const afterRevokePoll = await fetch(`${baseUrl}/api/devices/poll?waitMs=10`, {
      headers: { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` }
    })
    assert.equal(afterRevokePoll.status, 401)
  } finally {
    if (prevStickers === undefined) delete process.env.FAMILA_STICKERS
    else process.env.FAMILA_STICKERS = prevStickers
    await app.close()
    await rt.close()
    await new Promise((r) => modelServer.close(r))
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
