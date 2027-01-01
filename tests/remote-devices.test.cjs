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
    if (lastText.includes('截张图发我看看')) {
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
                    id: 'call_shot_1',
                    type: 'function',
                    function: {
                      name: 'send_device_screenshot',
                      arguments: JSON.stringify({ device: 'Mac', monitorIndex: 1, reason: '截取副屏发给主人看', caption: '副屏截图' })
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

    // 4b. send_device_screenshot saves screenshot into generatedMedia and attaches deliveredImageIds to chat bubble
    const shotPoll = fetch(`${baseUrl}/api/devices/poll?allow=1&app=Edge&title=GitHub&version=0.2.7&waitMs=5000`, {
      headers: { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` }
    }).then((r) => r.json())
    await new Promise((r) => setTimeout(r, 80))
    const shotChatPromise = rt.directEngine.runBatch({
      id: 'batch-remote-shot',
      events: [
        {
          id: 'ev-remote-shot',
          eventId: 'ev-remote-shot',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '帮我截张图发我看看' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-remote-shot'
        }
      ],
      anchorId: 'ev-remote-shot',
      recovering: false
    })
    const shotPollResp = await shotPoll
    assert.equal(shotPollResp.command?.command, 'capture_screen')
    assert.equal(shotPollResp.command?.monitorIndex, 1)
    await fetch(`${baseUrl}/api/devices/result`, {
      method: 'POST',
      headers: { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` },
      body: JSON.stringify({
        requestId: shotPollResp.command.requestId,
        ok: true,
        status: 'ok',
        mime: 'image/jpeg',
        base64: jpegBuf.toString('base64'),
        activeApp: 'Edge',
        activeWindowTitle: 'GitHub'
      })
    })
    const shotChatRes = await shotChatPromise
    assert.equal(shotChatRes.deliveredImageIds.length, 1)
    assert.match(shotChatRes.deliveredImageIds[0], /^genimg_[0-9a-f]{32}$/)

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

test('RemoteDeviceHub: Local Codex Bridge sync, whitelist/mode enforcement, dispatch/event/cancel, session read, and DirectChatEngine tools', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-local-codex-'))
  const observedModelBodies = []
  let scriptedStep = 0

  const modelServer = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    observedModelBodies.push(body)
    const msgs = body.messages || []
    const last = msgs[msgs.length - 1]
    const lastText = typeof last?.content === 'string' ? last.content : ''

    if (lastText.includes('让本地 codex 帮我检查项目结构')) {
      scriptedStep++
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
                    id: 'call_list_codex',
                    type: 'function',
                    function: { name: 'list_local_codex', arguments: '{}' }
                  },
                  {
                    id: 'call_dispatch_write_denied',
                    type: 'function',
                    function: {
                      name: 'dispatch_local_codex',
                      arguments: JSON.stringify({
                        device: 'Windows',
                        workspace: 'Famila-core-Agent',
                        mode: 'workspace-write',
                        prompt: '直接帮我改一下 README'
                      })
                    }
                  },
                  {
                    id: 'call_dispatch_unknown_ws',
                    type: 'function',
                    function: {
                      name: 'dispatch_local_codex',
                      arguments: JSON.stringify({
                        device: 'Windows',
                        workspace: 'NotInWhitelist',
                        mode: 'read-only',
                        prompt: '看看这个目录'
                      })
                    }
                  },
                  {
                    id: 'call_dispatch_ok',
                    type: 'function',
                    function: {
                      name: 'dispatch_local_codex',
                      arguments: JSON.stringify({
                        device: 'Windows',
                        workspace: 'Famila-core-Agent',
                        mode: 'read-only',
                        prompt: '检查一下项目目录结构'
                      })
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
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已经派发给你的 Windows 本地 Codex 在后台只读检查了。' } }]
      })
    )
  })
  await new Promise((r) => modelServer.listen(0, '127.0.0.1', r))
  const modelPort = modelServer.address().port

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
      selfAwakening: true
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

  try {
    // 1. Register Windows device
    const regRes = await fetch(`${baseUrl}/api/devices/register`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ deviceKey: 'win-codex-001', name: '主机 Windows', platform: 'windows', appVersion: '0.1.5' })
    })
    assert.equal(regRes.status, 200)
    const regData = await regRes.json()
    const devHeaders = { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` }

    // 2. Invalid device token rejected on codex-* endpoints
    for (const p of ['/api/devices/codex-sync', '/api/devices/codex-event', '/api/devices/codex-session-result']) {
      const bad = await fetch(`${baseUrl}${p}`, {
        method: 'POST',
        headers: { ...ownerHeaders, 'x-famila-device-token': 'Bearer famdev_' + 'f'.repeat(48) },
        body: JSON.stringify({})
      })
      assert.equal(bad.status, 401, `expected 401 for ${p}`)
    }

    // 3. Device reports local Codex sync (read-only mode + 1 whitelisted workspace + 1 recent session)
    const syncRes = await fetch(`${baseUrl}/api/devices/codex-sync`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        codexAvailable: true,
        localCodexEnabled: true,
        localCodexMode: 'read-only',
        workspaces: [{ alias: 'Famila-core-Agent', name: 'Famila-core-Agent' }],
        sessions: [
          {
            id: 'sess-win-001',
            title: '排查风扇异常脚本',
            updatedAt: '2027-01-01T00:10:00Z'
          }
        ]
      })
    })
    assert.equal(syncRes.status, 200)

    const ov1 = await (await fetch(`${baseUrl}/api/devices`, { headers: ownerHeaders })).json()
    assert.equal(ov1.devices.length, 1)
    assert.equal(ov1.devices[0].codexAvailable, true)
    assert.equal(ov1.devices[0].localCodexEnabled, true)
    assert.equal(ov1.devices[0].localCodexMode, 'read-only')
    assert.equal(ov1.devices[0].effectiveCodexEnabled, true)
    assert.equal(ov1.devices[0].codexWorkspaces.length, 1)
    assert.equal(ov1.devices[0].codexSessions.length, 1)

    // 4. DirectChatEngine exposes Local Codex tools, enforces read-only & whitelist, and accepts valid job
    const chatRes = await rt.directEngine.runBatch({
      id: 'batch-local-codex-1',
      events: [
        {
          id: 'ev-local-codex-1',
          eventId: 'ev-local-codex-1',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '帮我让本地 codex 帮我检查项目结构' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-local-codex-1'
        }
      ],
      anchorId: 'ev-local-codex-1',
      recovering: false
    })
    assert.equal(scriptedStep, 1)
    assert.match(chatRes.bubbles[0], /本地 Codex/)

    const firstToolNames = (observedModelBodies[0]?.tools || []).map((t) => t.function?.name)
    assert.equal(firstToolNames.includes('list_local_codex'), true)
    assert.equal(firstToolNames.includes('read_local_codex'), true)
    assert.equal(firstToolNames.includes('dispatch_local_codex'), true)
    assert.equal(firstToolNames.includes('cancel_local_codex'), true)

    // Inspect tool results returned to model in turn 2
    const toolMsgs = (observedModelBodies[1]?.messages || []).filter((m) => m.role === 'tool')
    const writeDenied = JSON.parse(toolMsgs.find((m) => m.tool_call_id === 'call_dispatch_write_denied').content)
    assert.equal(writeDenied.ok, false)
    assert.match(writeDenied.message, /只读/)

    const unknownWs = JSON.parse(toolMsgs.find((m) => m.tool_call_id === 'call_dispatch_unknown_ws').content)
    assert.equal(unknownWs.ok, false)
    assert.match(unknownWs.message, /白名单/)

    const dispatchedOk = JSON.parse(toolMsgs.find((m) => m.tool_call_id === 'call_dispatch_ok').content)
    assert.equal(dispatchedOk.ok, true)
    assert.match(dispatchedOk.jobId, /^lcodex_[a-f0-9]{16}$/)
    const jobId = dispatchedOk.jobId

    // 5. Device polls queued codex_run command
    const pollRun = await (
      await fetch(`${baseUrl}/api/devices/poll?allow=1&version=0.1.5&waitMs=2000`, { headers: devHeaders })
    ).json()
    assert.equal(pollRun.ok, true)
    assert.equal(pollRun.allowLocalCodex, true)
    assert.equal(pollRun.command?.command, 'codex_run')
    assert.equal(pollRun.command?.jobId, jobId)
    assert.equal(pollRun.command?.workspaceAlias, 'Famila-core-Agent')
    assert.equal(pollRun.command?.mode, 'read-only')

    // 6. Device streams running + completed events (including secret token to verify redaction)
    const evRun = await fetch(`${baseUrl}/api/devices/codex-event`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        jobId,
        status: 'running',
        progress: '正在读取 src/ 与 apps/ 目录'
      })
    })
    assert.equal(evRun.status, 200)

    const evDone = await fetch(`${baseUrl}/api/devices/codex-event`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        jobId,
        status: 'completed',
        codexSessionId: 'sess-win-002',
        resultSummary: '检查完毕，发现可疑 key sk-proj-1234567890abcdefghij 已忽略'
      })
    })
    assert.equal(evDone.status, 200)

    const jobAfter = await rt.remoteDevices.getLocalCodexJob(jobId)
    assert.equal(jobAfter?.status, 'completed')
    assert.equal(jobAfter?.codexSessionId, 'sess-win-002')
    assert.equal(jobAfter?.resultSummary?.includes('sk-proj-1234567890abcdefghij'), false, 'expected secret redaction')

    const tasks = await rt.listTasks()
    const matchedTask = tasks.find((t) => t.id === jobAfter?.taskId)
    assert.ok(matchedTask, 'expected local Codex job to be tracked in TaskCoordinator')
    assert.equal(matchedTask.status, 'completed')

    // 7. Read historical local Codex session over long-poll round-trip
    const readPollPromise = fetch(`${baseUrl}/api/devices/poll?allow=1&waitMs=5000`, { headers: devHeaders }).then((r) =>
      r.json()
    )
    await new Promise((r) => setTimeout(r, 80))
    const sessionReadPromise = rt.remoteDevices.requestCodexSessionRead('Windows', 'sess-win-001', 10)
    const readPoll = await readPollPromise
    assert.equal(readPoll.command?.command, 'codex_read_session')
    assert.equal(readPoll.command?.sessionId, 'sess-win-001')

    const submitSessRes = await fetch(`${baseUrl}/api/devices/codex-session-result`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        requestId: readPoll.command.requestId,
        ok: true,
        sessionId: 'sess-win-001',
        title: '排查风扇异常脚本',
        transcript: '[用户] 帮我查风扇转速，不要泄露 Bearer famdev_' + 'a'.repeat(48) + '\n\n[Codex] 已生成 PowerShell 采样脚本'
      })
    })
    assert.equal(submitSessRes.status, 200)
    const sessionData = await sessionReadPromise
    assert.equal(sessionData.ok, true)
    assert.match(sessionData.transcript || '', /PowerShell/)
    assert.equal((sessionData.transcript || '').includes('famdev_' + 'a'.repeat(48)), false, 'expected device token redaction')

    // 8. Cancel an active job delivers codex_cancel command
    const start2 = await rt.remoteDevices.startLocalCodexJob({
      deviceQuery: 'Windows',
      workspaceAlias: 'Famila-core-Agent',
      mode: 'read-only',
      prompt: '执行一个长任务'
    })
    assert.equal(start2.ok, true)
    const job2Id = start2.job.id
    // Drain codex_run first
    const pollRun2 = await (await fetch(`${baseUrl}/api/devices/poll?allow=1&waitMs=500`, { headers: devHeaders })).json()
    assert.equal(pollRun2.command?.command, 'codex_run')

    const cancelRes = await rt.remoteDevices.cancelLocalCodexJob(job2Id)
    assert.equal(cancelRes.ok, true)
    const pollCancel = await (await fetch(`${baseUrl}/api/devices/poll?allow=1&waitMs=500`, { headers: devHeaders })).json()
    assert.equal(pollCancel.command?.command, 'codex_cancel')
    assert.equal(pollCancel.command?.jobId, job2Id)

    await fetch(`${baseUrl}/api/devices/codex-event`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({ jobId: job2Id, status: 'cancelled', resultSummary: '已按请求停止' })
    })
    assert.equal((await rt.remoteDevices.getLocalCodexJob(job2Id))?.status, 'cancelled')

    // 9. Server-side cloud switch allowLocalCodex=false blocks new dispatch
    const patchRes = await fetch(`${baseUrl}/api/devices/${regData.device.id}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ allowLocalCodex: false })
    })
    assert.equal(patchRes.status, 200)
    const blockedStart = await rt.remoteDevices.startLocalCodexJob({
      deviceQuery: 'Windows',
      workspaceAlias: 'Famila-core-Agent',
      mode: 'read-only',
      prompt: '再跑一次'
    })
    assert.equal(blockedStart.ok, false)
    const pollAfterDisable = await (await fetch(`${baseUrl}/api/devices/poll?allow=1&waitMs=50`, { headers: devHeaders })).json()
    assert.equal(pollAfterDisable.allowLocalCodex, false)

    // 10. Self-awakening NEVER sees Local Codex tools
    observedModelBodies.length = 0
    await rt.directEngine.runBatch({
      id: 'batch-awake-no-codex',
      events: [
        {
          id: 'ev-awake-no-codex',
          eventId: 'ev-awake-no-codex',
          type: 'user_message',
          source: 'self_awakening',
          payload: { seedTopic: '检查一下本地 codex', canContact: false },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-awake-no-codex'
        }
      ],
      anchorId: 'ev-awake-no-codex',
      recovering: false
    })
    const awakeToolNames = (observedModelBodies[0]?.tools || []).map((t) => t.function?.name)
    assert.equal(awakeToolNames.includes('list_local_codex'), false)
    assert.equal(awakeToolNames.includes('dispatch_local_codex'), false)
  } finally {
    await app.close()
    await rt.close()
    await new Promise((r) => modelServer.close(r))
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('RemoteDeviceHub: native desktop control (AI operate_device_desktop) and MJPEG live takeover stream', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-remote-ctrl-'))
  const jpegBuf = await makeJpeg(24, 160, 120)
  const observedModelBodies = []

  const modelServer = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    observedModelBodies.push(body)
    const msgs = body.messages || []
    const last = msgs[msgs.length - 1]
    const lastText = typeof last?.content === 'string' ? last.content : ''

    if (lastText.includes('帮我点一下 Windows 屏幕中间')) {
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
                    id: 'call_operate_1',
                    type: 'function',
                    function: {
                      name: 'operate_device_desktop',
                      arguments: JSON.stringify({
                        device: 'Windows',
                        reason: '帮主人点击屏幕中央并输入文字',
                        actions: [
                          { type: 'click', x: 0.5, y: 0.5, button: 'left' },
                          { type: 'type_text', text: '你好 Famila' }
                        ]
                      })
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
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已经帮你点完并输入好了，新画面我也核对过了。' } }]
      })
    )
  })
  await new Promise((r) => modelServer.listen(0, '127.0.0.1', r))
  const modelPort = modelServer.address().port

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
      selfAwakening: true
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

  try {
    const regData = await (
      await fetch(`${baseUrl}/api/devices/register`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ deviceKey: 'win-ctrl-001', name: '主力 Windows', platform: 'windows', appVersion: '0.2.0' })
      })
    ).json()
    const devHeaders = { ...ownerHeaders, 'x-famila-device-token': `Bearer ${regData.deviceToken}` }

    // 1. Default localControlEnabled=false blocks desktop control
    const blockedCtrl = await rt.remoteDevices.requestDesktopControl('Windows', [{ type: 'click', x: 0.5, y: 0.5 }])
    assert.equal(blockedCtrl.ok, false)
    assert.equal(blockedCtrl.status, 'disabled')

    // 2. Device enables control=1 in long-poll; DirectChatEngine runs operate_device_desktop and injects post-action screenshot
    const pollPromise = fetch(`${baseUrl}/api/devices/poll?allow=1&control=1&app=Code&version=0.2.0&waitMs=5000`, {
      headers: devHeaders
    }).then((r) => r.json())
    await new Promise((r) => setTimeout(r, 80))

    const chatPromise = rt.directEngine.runBatch({
      id: 'batch-remote-ctrl-1',
      events: [
        {
          id: 'ev-remote-ctrl-1',
          eventId: 'ev-remote-ctrl-1',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '帮我点一下 Windows 屏幕中间并输入你好' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-remote-ctrl-1'
        }
      ],
      anchorId: 'ev-remote-ctrl-1',
      recovering: false
    })

    const pollResp = await pollPromise
    assert.equal(pollResp.ok, true)
    assert.equal(pollResp.allowRemoteControl, true)
    assert.equal(pollResp.command?.command, 'desktop_control')
    assert.equal(pollResp.command?.actions?.length, 2)
    assert.equal(pollResp.command?.captureAfter, true)

    const ctrlSubmit = await fetch(`${baseUrl}/api/devices/control-result`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        requestId: pollResp.command.requestId,
        ok: true,
        status: 'ok',
        executed: 2,
        mime: 'image/jpeg',
        base64: jpegBuf.toString('base64'),
        activeApp: 'Code',
        activeWindowTitle: 'main.ts',
        message: '已执行 2 步桌面操作'
      })
    })
    assert.equal(ctrlSubmit.status, 200)

    const chatRes = await chatPromise
    assert.match(chatRes.bubbles[0], /点完/)
    const secondCall = observedModelBodies[observedModelBodies.length - 1]
    const injected = secondCall.messages.find((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'))
    assert.ok(injected, 'expected post-action screenshot injection for operate_device_desktop')

    // 2b. Fast UIA inspectOnly capture (zero image bytes) + click_ref / paste_text / focus_window / read_clipboard roundtrip
    const inspectPoll = fetch(`${baseUrl}/api/devices/poll?allow=1&control=1&waitMs=4000`, { headers: devHeaders }).then((r) => r.json())
    await new Promise((r) => setTimeout(r, 60))
    const inspectReq = rt.remoteDevices.requestScreenCapture('Windows', '快速扫描控件树', undefined, {
      monitorIndex: 1,
      includeUiTree: true,
      inspectOnly: true
    })
    const inspectCmd = await inspectPoll
    assert.equal(inspectCmd.command?.command, 'capture_screen')
    assert.equal(inspectCmd.command?.inspectOnly, true)
    assert.equal(inspectCmd.command?.monitorIndex, 1)
    await fetch(`${baseUrl}/api/devices/result`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        requestId: inspectCmd.command.requestId,
        ok: true,
        status: 'ok',
        activeApp: 'Code',
        activeWindowTitle: 'main.ts',
        monitors: [
          { index: 0, name: '主屏', left: 0, top: 0, width: 2560, height: 1440, primary: true },
          { index: 1, name: '副屏 2', left: 2560, top: 0, width: 2560, height: 1440, primary: false }
        ],
        openWindows: [{ hwnd: 12345, title: 'main.ts - Code', app: 'Code', minimized: false, active: true, monitorIndex: 1 }],
        uiElements: [{ ref: 7, role: 'Button', name: '发布', x: 0.85, y: 0.12, w: 0.05, h: 0.03, monitorIndex: 1 }]
      })
    })
    const inspectRes = await inspectReq
    assert.equal(inspectRes.ok, true)
    assert.equal(inspectRes.buffer, undefined)
    assert.equal(inspectRes.monitors?.length, 2)
    assert.equal(inspectRes.openWindows?.[0]?.app, 'Code')
    assert.equal(inspectRes.uiElements?.[0]?.ref, 7)
    assert.equal(inspectRes.uiElements?.[0]?.name, '发布')

    const refPoll = fetch(`${baseUrl}/api/devices/poll?allow=1&control=1&waitMs=4000`, { headers: devHeaders }).then((r) => r.json())
    await new Promise((r) => setTimeout(r, 60))
    const refCtrlReq = rt.remoteDevices.requestDesktopControl(
      'Windows',
      [
        { type: 'focus_window', appName: 'Code' },
        { type: 'click_ref', ref: 7, count: 2 },
        { type: 'paste_text', text: '极速粘贴中文', restoreClipboard: true },
        { type: 'read_clipboard' }
      ],
      { reason: '快速点击控件并粘贴', captureAfter: false, includeUiTree: true, monitorIndex: 1 }
    )
    const refCmd = await refPoll
    assert.equal(refCmd.command?.command, 'desktop_control')
    assert.equal(refCmd.command?.actions?.length, 4)
    assert.equal(refCmd.command?.actions?.[1]?.type, 'click_ref')
    assert.equal(refCmd.command?.actions?.[1]?.refId, 7)
    assert.equal(refCmd.command?.actions?.[1]?.count, 2)
    assert.equal(refCmd.command?.actions?.[2]?.type, 'paste_text')
    await fetch(`${baseUrl}/api/devices/control-result`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        requestId: refCmd.command.requestId,
        ok: true,
        status: 'ok',
        executed: 4,
        clipboardText: '已读取剪贴板内容',
        activeApp: 'Code',
        activeWindowTitle: 'main.ts',
        message: '已执行 4 步桌面操作'
      })
    })
    const refCtrlRes = await refCtrlReq
    assert.equal(refCtrlRes.ok, true)
    assert.equal(refCtrlRes.executed, 4)
    assert.equal(refCtrlRes.clipboardText, '已读取剪贴板内容')

    // 3. Live takeover stream lifecycle: start -> live_start -> binary JPEG frame -> MJPEG stream -> stop -> 410
    const liveStartRes = await fetch(`${baseUrl}/api/devices/${regData.device.id}/live/start`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ fps: 6, maxDim: 1280, quality: 65 })
    })
    assert.equal(liveStartRes.status, 200)
    const liveInfo = await liveStartRes.json()
    assert.match(liveInfo.sessionId, /^live_[a-f0-9]{20}$/)
    assert.equal(liveInfo.effectiveControlEnabled, true)

    const livePoll = await (await fetch(`${baseUrl}/api/devices/poll?allow=1&control=1&waitMs=500`, { headers: devHeaders })).json()
    assert.equal(livePoll.command?.command, 'live_start')
    assert.equal(livePoll.command?.sessionId, liveInfo.sessionId)

    const framePost = await fetch(
      `${baseUrl}/api/devices/live-frame?sessionId=${encodeURIComponent(liveInfo.sessionId)}&w=32&h=24&app=Code`,
      {
        method: 'POST',
        headers: {
          authorization: ownerHeaders.authorization,
          'x-famila-user': 'yz',
          'x-famila-role': 'owner',
          'x-famila-device-token': `Bearer ${regData.deviceToken}`,
          'content-type': 'image/jpeg'
        },
        body: jpegBuf
      }
    )
    assert.equal(framePost.status, 200)

    const liveStatus = await (
      await fetch(`${baseUrl}/api/devices/${regData.device.id}/live/status?sessionId=${encodeURIComponent(liveInfo.sessionId)}`, {
        headers: ownerHeaders
      })
    ).json()
    assert.equal(liveStatus.active, true)
    assert.equal(liveStatus.seq, 1)
    assert.equal(liveStatus.activeApp, 'Code')

    // Read first MJPEG chunk from /live/stream
    const streamCtrl = new AbortController()
    const streamRes = await fetch(
      `${baseUrl}/api/devices/${regData.device.id}/live/stream?sessionId=${encodeURIComponent(liveInfo.sessionId)}`,
      { headers: ownerHeaders, signal: streamCtrl.signal }
    )
    assert.equal(streamRes.status, 200)
    assert.match(streamRes.headers.get('content-type') || '', /multipart\/x-mixed-replace/)
    const reader = streamRes.body.getReader()
    const { value: firstChunk } = await reader.read()
    assert.ok(firstChunk && firstChunk.length > 0)
    assert.match(Buffer.from(firstChunk).toString('latin1'), /--familaframe/)
    streamCtrl.abort()

    const stopRes = await fetch(`${baseUrl}/api/devices/${regData.device.id}/live/stop`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ sessionId: liveInfo.sessionId })
    })
    assert.equal(stopRes.status, 200)

    const afterStopFrame = await fetch(
      `${baseUrl}/api/devices/live-frame?sessionId=${encodeURIComponent(liveInfo.sessionId)}`,
      {
        method: 'POST',
        headers: {
          authorization: ownerHeaders.authorization,
          'x-famila-user': 'yz',
          'x-famila-role': 'owner',
          'x-famila-device-token': `Bearer ${regData.deviceToken}`,
          'content-type': 'image/jpeg'
        },
        body: jpegBuf
      }
    )
    assert.equal(afterStopFrame.status, 410)

    // 3b. H.264 binary WebSocket relay (producer ingest -> owner viewer + IDR reverse signal)
    const { WebSocket } = require('ws')
    const h264Start = await fetch(`${baseUrl}/api/devices/${encodeURIComponent(regData.device.id)}/live/start`, {
      method: 'POST',
      headers: { ...ownerHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ codec: 'h264', fps: 24, maxDim: 960, bitrateKbps: 1500 })
    })
    assert.equal(h264Start.status, 200)
    const h264Info = await h264Start.json()
    assert.equal(h264Info.codec, 'h264')
    assert.equal(h264Info.fps, 24)

    const wsBase = baseUrl.replace(/^http:/, 'ws:')
    const producerWs = new WebSocket(
      `${wsBase}/api/devices/live-ingest?sessionId=${encodeURIComponent(h264Info.sessionId)}`,
      {
        headers: {
          authorization: ownerHeaders.authorization,
          'x-famila-user': 'yz',
          'x-famila-role': 'owner',
          'x-famila-device-token': `Bearer ${regData.deviceToken}`
        }
      }
    )
    await new Promise((res, rej) => { producerWs.once('open', res); producerWs.once('error', rej) })

    const idrCmds = []
    producerWs.on('message', (data, isBinary) => {
      if (!isBinary) idrCmds.push(JSON.parse(String(data)))
    })

    // Send a 14-byte header + fake H.264 Annex-B IDR payload before viewer connects (must be cached & replayed!)
    const fakeIdr = Buffer.alloc(14 + 8)
    fakeIdr[0] = 0x01
    fakeIdr[1] = 0x01 // keyframe
    fakeIdr.writeUInt16BE(960, 2)
    fakeIdr.writeUInt16BE(540, 4)
    fakeIdr.writeBigUInt64BE(1000n, 6)
    Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x1f]).copy(fakeIdr, 14)
    producerWs.send(JSON.stringify({
      type: 'meta',
      activeApp: 'Antigravity',
      blocked: false,
      width: 960,
      height: 540,
      monitorIndex: 0,
      monitors: [
        { index: 0, name: '主显示器', width: 2560, height: 1440, primary: true },
        { index: 1, name: '副显示器', width: 1920, height: 1080, primary: false }
      ]
    }))
    producerWs.send(fakeIdr, { binary: true })
    await new Promise((r) => setTimeout(r, 60))

    const viewerWs = new WebSocket(
      `${wsBase}/api/devices/${encodeURIComponent(regData.device.id)}/live/ws?sessionId=${encodeURIComponent(h264Info.sessionId)}`,
      { headers: ownerHeaders }
    )
    const viewerBin = []
    const viewerTxt = []
    await new Promise((res, rej) => {
      viewerWs.on('message', (data, isBinary) => {
        if (isBinary) {
          viewerBin.push(Buffer.from(data))
          res()
        } else {
          viewerTxt.push(JSON.parse(String(data)))
        }
      })
      viewerWs.once('error', rej)
      setTimeout(() => rej(new Error('viewer ws timeout')), 4000)
    })
    assert.equal(viewerBin.length >= 1, true)
    assert.equal(Buffer.compare(viewerBin[0], fakeIdr), 0)
    const metaMsg = viewerTxt.find((m) => m.type === 'meta' && m.activeApp === 'Antigravity')
    assert.ok(metaMsg, 'expected meta message with activeApp')
    assert.equal(metaMsg.monitorIndex, 0)
    assert.equal(metaMsg.monitors?.length, 2)

    // Viewer switches to monitor 1 via WS config -> producer receives monitorIndex: 1
    viewerWs.send(JSON.stringify({ type: 'config', monitorIndex: 1 }))
    await new Promise((r) => setTimeout(r, 60))
    assert.equal(idrCmds.some((m) => m.type === 'idr'), true)
    assert.equal(idrCmds.some((m) => m.type === 'config' && m.monitorIndex === 1), true)

    viewerWs.close()
    producerWs.close()
    await fetch(`${baseUrl}/api/devices/${encodeURIComponent(regData.device.id)}/live/stop`, {
      method: 'POST',
      headers: { ...ownerHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: h264Info.sessionId })
    })

    // Drain any queued live_start / live_stop commands before testing push update
    for (let i = 0; i < 4; i++) {
      const drained = await (await fetch(`${baseUrl}/api/devices/poll?allow=1&control=1&waitMs=20`, { headers: devHeaders })).json()
      if (!drained.command) break
    }

    // 3c. Server push update notification wakes alive polling device with check_update command
    const updatePollPromise = fetch(
      `${baseUrl}/api/devices/poll?allow=1&control=1&waitMs=4000`,
      { headers: devHeaders }
    ).then((r) => r.json())
    await new Promise((r) => setTimeout(r, 80))
    const notifyRes = await fetch(`${baseUrl}/api/devices/notify-update`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ platform: 'windows', version: '0.2.5', notes: '双屏与推送更新' })
    })
    assert.equal(notifyRes.status, 200)
    const notifyBody = await notifyRes.json()
    assert.equal(notifyBody.ok, true)
    assert.equal(notifyBody.notified, 1)
    const updatePoll = await updatePollPromise
    assert.equal(updatePoll.ok, true)
    assert.equal(updatePoll.command?.command, 'check_update')
    assert.equal(updatePoll.command?.version, '0.2.5')

    // 4. Self-awakening NEVER sees operate_device_desktop
    observedModelBodies.length = 0
    await rt.directEngine.runBatch({
      id: 'batch-awake-no-ctrl',
      events: [
        {
          id: 'ev-awake-no-ctrl',
          eventId: 'ev-awake-no-ctrl',
          type: 'user_message',
          source: 'self_awakening',
          payload: { seedTopic: '帮我点一下电脑窗口', canContact: false },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'batch-awake-no-ctrl'
        }
      ],
      anchorId: 'ev-awake-no-ctrl',
      recovering: false
    })
    const awakeNames = (observedModelBodies[0]?.tools || []).map((t) => t.function?.name)
    assert.equal(awakeNames.includes('operate_device_desktop'), false)
  } finally {
    await app.close()
    await rt.close()
    await new Promise((r) => modelServer.close(r))
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
