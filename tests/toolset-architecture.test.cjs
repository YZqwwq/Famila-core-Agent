const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createServer } = require('node:http')
const { setTimeout: delay } = require('node:timers/promises')
const { SceneActionStore } = require('../dist/runtime/hdsi/sceneActions')
const { createLivingTools } = require('../dist/runtime/hdsi/livingTools')
const { createMarketToolset } = require('../dist/runtime/hdsi/marketTools')
const { MarketWatchlist } = require('../dist/runtime/hdsi/marketWatchlist')
const { BackgroundWorkManager } = require('../dist/runtime/tasks/backgroundWork')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { createFamilaServer } = require('../dist/server')

test('minimal resident surface: only 5 compact entries exposed by default, zero search tools, concise descriptions', async () => {
  const store = new SceneActionStore(
    ':memory:',
    [
      ...createLivingTools({ includeSearch: false }),
      ...new BackgroundWorkManager({}, {}, { fastLookup: async () => ({ ok: true, summary: 's', sources: [{ title: 't', url: 'https://example.com' }] }) }).tools()
    ],
    [createMarketToolset()]
  )
  try {
    await store.ready
    const resident = store.toolDefinitions()
    const names = resident.map(t => t.function.name)
    assert.deepEqual(names, [
      'get_current_time',
      'personal_note',
      'query_weather',
      'background_work',
      'open_toolset'
    ])
    // Ensure zero direct search or unopened toolset leakage on ordinary chat turns
    assert.equal(names.some(n => /search|ashare|document|watch/.test(n)), false)
    // Every resident description must stay compact (name + brief only, no long rules)
    for (const def of resident) {
      assert.ok(def.function.description.length <= 36, `Tool description too verbose: ${def.function.description}`)
    }
    const opener = resident.find(t => t.function.name === 'open_toolset')
    assert.deepEqual(opener.function.parameters.properties['名称'].enum, ['创作文稿', 'A股投研'])

    // Opening A股投研 reveals market tools and shrinks open_toolset enum to ['创作文稿']
    const openedMarket = store.toolDefinitions(new Set(['A股投研']))
    const marketNames = openedMarket.map(t => t.function.name)
    assert.ok(marketNames.includes('query_ashare_overview'))
    assert.ok(marketNames.includes('query_ashare_quote'))
    assert.equal(marketNames.includes('open_document'), false)
    assert.deepEqual(
      openedMarket.find(t => t.function.name === 'open_toolset').function.parameters.properties['名称'].enum,
      ['创作文稿']
    )

    // Opening both toolsets removes open_toolset completely
    const allOpen = store.toolDefinitions(new Set(['创作文稿', 'A股投研']))
    assert.equal(allOpen.some(t => t.function.name === 'open_toolset'), false)
  } finally {
    await store.close()
  }
})

test('toolset gateway: keyword preopen, explicit open_toolset without budget penalty, 2-turn lease and auto-close', { timeout: 35000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'toolset-gateway-'))
  const observedToolLists = []
  const provider = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part
    const body = JSON.parse(raw)
    if (!Array.isArray(body.tools) || !body.tools.length) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }))
      return
    }
    const toolNames = body.tools.map(t => t.function.name)
    const userText = JSON.parse(body.messages.find(m => m.role === 'user').content).incomingEvent.event.content
    const toolMsgs = body.messages.filter(m => m.role === 'tool')
    observedToolLists.push({ userText, round: toolMsgs.length, toolNames })

    let message
    if (userText.includes('早安')) {
      message = {
        role: 'assistant',
        content: JSON.stringify({
          script: '她抬头回了一句：<say id="r">早安呀。</say>。',
          interaction: { seen: true, reply: { mode: 'immediate', content: '早安呀。' } }
        })
      }
    } else if (userText.includes('灵感记下来')) {
      // No keyword hit for 创作文稿 -> round 0 opens drawer explicitly, round 1 uses open_document + edit_document
      if (toolMsgs.length === 0) {
        assert.equal(toolNames.includes('open_document'), false)
        message = {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'open_1', type: 'function', function: { name: 'open_toolset', arguments: JSON.stringify({ 名称: '创作文稿' }) } }]
        }
      } else {
        assert.equal(toolNames.includes('open_document'), true)
        message = {
          role: 'assistant',
          content: JSON.stringify({
            script: '她在电脑上新建页面记下灵感，发出：<say id="r">写在电脑页里了。</say>。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '写在电脑页里了。' } },
            sceneActions: [
              { tool: 'open_document', args: { 标题: '晨间灵感' } },
              { tool: 'edit_document', args: { 内容: '雨后散步' } }
            ]
          })
        }
      }
    } else if (userText.includes('大盘怎么样')) {
      // Keyword '大盘' auto-preopens A股投研 on round 0!
      assert.equal(toolNames.includes('query_ashare_overview'), true)
      if (toolMsgs.length === 0) {
        message = {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'mkt_1', type: 'function', function: { name: 'query_ashare_overview', arguments: '{}' } }]
        }
      } else {
        message = {
          role: 'assistant',
          content: JSON.stringify({
            script: '她看了一眼盘面数据，发出：<say id="r">沪指红盘，成交活跃。</say>。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '沪指红盘，成交活跃。' } }
          })
        }
      }
    } else {
      message = {
        role: 'assistant',
        content: JSON.stringify({
          script: '她点点头，发出：<say id="r">嗯呢。</say>。',
          interaction: { seen: true, reply: { mode: 'immediate', content: '嗯呢。' } }
        })
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const mockMarketSet = {
    name: 'A股投研',
    brief: 'A股行情与观察本',
    keywords: /大盘|A股|ETF/,
    tools: [{
      name: '查询A股大盘概览',
      toolId: 'query_ashare_overview',
      brief: '查大盘指数与情绪',
      description: '查大盘',
      fields: [],
      readOnly: true,
      execute: async () => ({ ok: true, index: 3350 })
    }]
  }
  const opts = { dataDirectory: dir, model: { model: 'fixture', modelKey: 'fixture', baseURL: `http://127.0.0.1:${provider.address().port}` } }
  let runtime, server
  try {
    runtime = await startHdsiRuntime(opts, {
      isolatedSqlite: true,
      mode: 'native',
      sceneActions: { tools: createLivingTools({ includeSearch: false }), toolsets: [mockMarketSet], maxActions: 2 }
    })
    server = createFamilaServer(runtime)
    const say = (id, text) => server.inject({ method: 'POST', url: '/messages', payload: { requestId: id, text } })

    // Turn 1: Ordinary greeting -> minimal resident tools only (plus resident cognition tools when enabled)
    assert.match((await say('t1', '早安')).body, /早安呀/)
    assert.deepEqual(observedToolLists[0].toolNames.slice().sort(), ['author_document', 'get_current_time', 'open_toolset', 'personal_note', 'query_weather', 'recall_cognition', 'save_cognition'])

    // Turn 2: Explicit open_toolset('创作文稿') + 2 write actions succeeds even with maxActions=2 (open_toolset takes 0 action budget!)
    assert.match((await say('t2', '帮我把这个灵感记下来放到页面里')).body, /写在电脑页里了/)

    // Turn 3: Keyword '大盘' preopens A股投研 on round 0; 创作文稿 is still warm (lease=2 -> 1)
    assert.match((await say('t3', '今天大盘怎么样')).body, /沪指红盘/)
    const t3Round0 = observedToolLists.find(x => x.userText === '今天大盘怎么样' && x.round === 0)
    assert.equal(t3Round0.toolNames.includes('query_ashare_overview'), true)
    assert.equal(t3Round0.toolNames.includes('open_document'), true)

    // Turn 4 & Turn 5: Two unrelated turns decay leases; by Turn 6 both drawers auto-close!
    await say('t4', '喝杯茶休息下')
    await say('t5', '窗外风挺舒服')
    await say('t6', '早安再聊两句')
    const t6Round0 = observedToolLists.filter(x => x.userText === '早安再聊两句')[0]
    assert.equal(t6Round0.toolNames.includes('open_document'), false, '创作文稿 should auto-close after lease expires')
    assert.equal(t6Round0.toolNames.includes('query_ashare_overview'), false, 'A股投研 should auto-close after lease expires')
  } finally {
    if (server) await server.close(); else if (runtime) await runtime.close()
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unified BackgroundWorkManager: fast-lane external lookup, heavy-lane Codex routing, and two-phase stop', { timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-work-'))
  let fastGateRelease
  const fastGate = new Promise(resolve => { fastGateRelease = resolve })
  const fastCalls = []
  const fastLookup = async (query, signal) => {
    fastCalls.push(query)
    if (query.includes('慢查可停')) {
      await new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        fastGate.then(resolve)
      })
    }
    return {
      ok: true,
      summary: `关于「${query}」的核实简报：展会将于9月在幕张展览馆举办。`,
      sources: [{ title: 'TGS Official', url: 'https://example.org/tgs' }]
    }
  }

  // Test lane selector directly
  const selectorOnly = new BackgroundWorkManager({}, {}, { codexEndpoint: '/tmp/fake.sock', fastLookup })
  assert.deepEqual(selectorOnly.selectLane('查一下2026年东京电玩展举办日期'), { ok: true, lane: 'fast' })
  assert.deepEqual(selectorOnly.selectLane('深度调研 X 上的英伟达舆情归因并生成 report.md'), { ok: true, lane: 'codex' })
  const noCodex = new BackgroundWorkManager({}, {}, { fastLookup })
  assert.equal(noCodex.selectLane('在工作区执行 shell 脚本创建 result.py').ok, false)

  // End-to-end runtime check: dispatch fast external query + chat while running + receive agent_result, then dispatch & stop
  let currentWorkHandle = null
  const provider = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part
    const body = JSON.parse(raw)
    const isNarrative = body.messages.some(m => typeof m.content === 'string' && m.content.includes('living stage script'))
    if (!isNarrative) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }))
      return
    }
    if (!Array.isArray(body.tools) || !body.tools.length) {
      // Non-user-message narrative scene (e.g. agent_result intent-due batch)
      const userMsg = body.messages.find(m => m.role === 'user')?.content
      let parsed
      try { parsed = JSON.parse(userMsg) } catch {}
      const events = parsed?.incomingEvent?.event?.batch?.events ?? []
      const completedRes = events.find(e => e.type === 'agent_result' && e.payload?.status === 'completed')
      const cancelledRes = events.find(e => e.type === 'agent_result' && e.payload?.status === 'cancelled')
      if (completedRes) {
        const data = JSON.parse(completedRes.payload.summary)
        const reply = `后台查回来啦：${data.summary}`
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ script: `她看到后台回执，发出：<say id="r">${reply}</say>。`, interaction: { seen: true, reply: { mode: 'immediate', content: reply } } }) }, finish_reason: 'stop' }]
        }))
        return
      }
      if (cancelledRes) {
        const reply = '刚才那个后台查询已经停掉了。'
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ script: `她确认任务结束，发出：<say id="r">${reply}</say>。`, interaction: { seen: true, reply: { mode: 'immediate', content: reply } } }) }, finish_reason: 'stop' }]
        }))
        return
      }
      // Intermediate progress (status === 'running') -> valid silent scene
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ script: '她瞥了一眼后台进度提示，继续手头的事。', interaction: { seen: false, reply: { mode: 'none' } } }) }, finish_reason: 'stop' }]
      }))
      return
    }
    const context = JSON.parse(body.messages.find(m => m.role === 'user').content)
    const userText = context.incomingEvent.event.content ?? ''
    const toolMsgs = body.messages.filter(m => m.role === 'tool')
    let message
    if (userText.includes('电玩展')) {
      message = {
        role: 'assistant',
        content: JSON.stringify({
          script: '她把查询派给后台管家，发出：<say id="r">我让后台查一下电玩展时间，等结果出来跟你说。</say>。',
          interaction: { seen: true, reply: { mode: 'immediate', content: '我让后台查一下电玩展时间，等结果出来跟你说。' } },
          sceneActions: [{ tool: 'background_work', args: { 动作: '委派', 任务: '查一下2026年东京电玩展举办日期' } }]
        })
      }
    } else if (userText.includes('慢查可停')) {
      message = {
        role: 'assistant',
        content: JSON.stringify({
          script: '她提交了后台查询，发出：<say id="r">好，交给后台去查了。</say>。',
          interaction: { seen: true, reply: { mode: 'immediate', content: '好，交给后台去查了。' } },
          sceneActions: [{ tool: 'background_work', args: { 动作: '委派', 任务: '慢查可停资料' } }]
        })
      }
    } else if (userText.includes('不用查了')) {
      if (toolMsgs.length === 0) {
        message = {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'ls_1', type: 'function', function: { name: 'background_work', arguments: JSON.stringify({ 动作: '查看' }) } }]
        }
      } else if (toolMsgs.length === 1) {
        const list = JSON.parse(toolMsgs[0].content)
        currentWorkHandle = list[0].编号
        message = {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'st_1', type: 'function', function: { name: 'background_work', arguments: JSON.stringify({ 动作: '停止', 编号: currentWorkHandle }) } }]
        }
      } else {
        message = {
          role: 'assistant',
          content: JSON.stringify({
            script: '她发出了停止指令，发出：<say id="r">我已经发出停止请求了。</say>。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '我已经发出停止请求了。' } }
          })
        }
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const opts = { dataDirectory: dir, model: { model: 'fixture', modelKey: 'fixture', baseURL: `http://127.0.0.1:${provider.address().port}` } }
  let runtime
  try {
    runtime = await startHdsiRuntime(opts, {
      isolatedSqlite: true,
      mode: 'native',
      sceneActions: { tools: createLivingTools({ includeSearch: false }) },
      backgroundWork: { fastLookup }
    })
    // 1. Fast-lane lookup completes asynchronously and delivers follow-up reply
    await runtime.sendMessage({ requestId: 'q1', text: '帮我联网查一下2026年东京电玩展举办日期' })
    const deadline1 = Date.now() + 10000
    while (Date.now() < deadline1) {
      const hist = await runtime.getHistory()
      if (hist.replies.some(r => r.content.includes('幕张展览馆'))) break
      await delay(100)
    }
    const hist1 = await runtime.getHistory()
    assert.ok(hist1.replies.some(r => r.content.includes('让后台查一下')))
    assert.ok(hist1.replies.some(r => r.content.includes('幕张展览馆')))

    // 2. Dispatch slow fast-lane lookup and cancel mid-flight -> two-phase stop confirmation
    await runtime.sendMessage({ requestId: 'q2', text: '帮我查一下慢查可停的资料' })
    const deadlineStart = Date.now() + 5000
    while (Date.now() < deadlineStart && fastCalls.length < 2) await delay(50)
    await runtime.sendMessage({ requestId: 'q3', text: '算了，刚才那个后台查询不用查了，停掉吧' })
    const deadline2 = Date.now() + 10000
    while (Date.now() < deadline2) {
      const hist = await runtime.getHistory()
      if (hist.replies.some(r => r.content.includes('已经停掉了'))) break
      await delay(100)
    }
    const hist2 = await runtime.getHistory()
    assert.ok(hist2.replies.some(r => r.content.includes('发出停止请求')))
    assert.ok(hist2.replies.some(r => r.content.includes('已经停掉了')))
  } finally {
    fastGateRelease()
    if (runtime) await runtime.close()
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scene gateway strips legacy disabled-browsing line, injects mind stance weight, and allows non-coercive free refusal', async () => {
  const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
  const { mindStancePrompt } = require('../dist/runtime/hdsi/mindStance')
  const seenSystemPrompts = []
  const provider = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk
    const { messages } = JSON.parse(raw)
    seenSystemPrompts.push(messages.filter(m => m.role === 'system').map(m => m.content).join('\n'))
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      choices: [{
        finish_reason: 'stop',
        message: {
          content: JSON.stringify({
            script: '她靠在椅背里喝茶，决定先不查资料，发出：<say id="r">这两个问题太广了，我现在不想查，先随便聊聊？</say>。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '这两个问题太广了，我现在不想查，先随便聊聊？' } }
          })
        }
      }]
    }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const db = { all: async () => [], run: async () => ({ changes: 1 }), transaction: async fn => fn(async () => ({ rows: [] })) }
  const bg = new BackgroundWorkManager(db, {}, { fastLookup: async () => ({ ok: true, summary: 's', sources: [{ title: 't', url: 'https://example.com' }] }) })
  const gateway = new SceneGateway(
    { baseURL: 'http://127.0.0.1:' + provider.address().port },
    db,
    { tools: bg.tools() },
    undefined,
    undefined,
    () => mindStancePrompt('grounded')
  )
  try {
    const { baseURL, modelKey } = await gateway.start()
    const legacySystem = 'living stage script\nMessage splitting is disabled.\nNew browsing is unavailable in this turn. Existing webContext remains usable evidence; leave browserIntents empty.'
    const context = { authoringWindow: { phase: 'user-message' }, incomingEvent: { event: { content: '帮我联网查一下美股23h交易影响' } } }
    const res = await fetch(baseURL + '/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + modelKey },
      body: JSON.stringify({ messages: [{ role: 'system', content: legacySystem }, { role: 'user', content: JSON.stringify(context) }] })
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    const reply = JSON.parse(body.choices[0].message.content).interaction.reply.content
    assert.match(reply, /不想查/)
    assert.equal(seenSystemPrompts.length, 1, 'Free refusal/casual reply must not be coerced into retry')
    assert.equal(seenSystemPrompts[0].includes('New browsing is unavailable in this turn'), false, 'Legacy disabled-browsing sentence must be stripped cleanly')
    assert.match(seenSystemPrompts[0], /续写与行动倾向：严谨务实/)
  } finally {
    await gateway.close()
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve))
  }
})
