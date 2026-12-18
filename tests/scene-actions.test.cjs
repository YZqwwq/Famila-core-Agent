const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createServer } = require('node:http')
const Database = require('better-sqlite3')
const { SceneActionStore, parseSceneAction } = require('../dist/runtime/hdsi/sceneActions')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { createFamilaServer } = require('../dist/server')
const { readInlineInk } = require('../dist/runtime/hdsi/sceneWorld')

test('inline ink appends once to the observed draft and leaves ordinary prose alone', async () => {
  const store = new SceneActionStore(':memory:')
  try {
    for (const s of ['她想写钥匙。', '他说：“写个钥匙。”', '她在便签上画了猫。']) assert.deepEqual(readInlineInk(s), { script: s })
    const mark = '【文稿落字】钥匙【/文稿落字】'
    for (const s of [mark + mark, '【文稿落字】未写完', '<say id="r">' + mark + '</say>']) assert.throws(() => readInlineInk(s))
    const ink = readInlineInk('她敲下' + mark + '，又在纸上画了猫。')
    assert.deepEqual(ink, { script: '她敲下钥匙，又在纸上画了猫。', addition: '钥匙' })
    await store.ready
    const world = store.world
    await world.act('打开文稿', { 标题: '出门' })
    await world.act('编辑文稿', { 内容: '带上' })
    const page = (await world.view()).电脑编辑器
    await world.appendInk('turn', page, ink.addition)
    await world.appendInk('turn', page, ink.addition)
    await assert.rejects(() => world.appendInk('other', page, '伞'))
    await assert.rejects(() => world.appendInk('turn', page, '伞'))
    assert.deepEqual((await world.view()).电脑编辑器, { 标题: '出门', 正文: '带上钥匙', 已保存: false })
  } finally { await store.close() }
})

test('world objects keep drafts, saved text and the last weather page across a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-world-'))
  const file = join(dir, 'actions.sqlite')
  let weather = { ok: true, place: { name: '杭州' }, days: [{ date: '2026-11-22', minC: 6, maxC: 17 }] }
  const tool = { name: '查询天气', description: '', fields: ['城市', '日期'], readOnly: true, execute: async () => weather }
  let store = new SceneActionStore(file, [tool])
  const signal = new AbortController().signal
  const act = async (name, fields, slot) => JSON.parse(await store.execute('world', slot, { name, fields }, signal))
  try {
    assert.equal((await act('编辑文稿', { 内容: '草稿' }, 0)).ok, false)
    await act('打开文稿', { 标题: '清单' }, 1)
    await act('编辑文稿', { 内容: '钥匙' }, 2)
    await act('保存文稿', {}, 3)
    await act('编辑文稿', { 内容: '' }, 4)
    await act('打开文稿', { 标题: '另一页' }, 5)
    await act('查询天气', { 城市: '杭州', 日期: '明天' }, 6)
    await store.close(); store = new SceneActionStore(file, [tool])
    assert.equal((await store.world.view()).电脑编辑器.标题, '另一页')
    assert.equal((await store.world.view()).手机上次打开的天气页.页面.预报[0].最高温, 17)
    assert.equal((await act('查看文稿', {}, 9)).页面.标题, '另一页')
    assert.equal((await act('查看天气页', {}, 10)).页面.页面.预报[0].最高温, 17)
    const reopened = await act('打开文稿', { 标题: '清单' }, 7)
    assert.deepEqual(reopened.页面, { 标题: '清单', 正文: '', 已保存: false })
    await act('保存文稿', {}, 3) // Replay the earlier receipt without saving the new draft.
    assert.equal((await store.world.view()).电脑编辑器.已保存, false)
    weather = { ok: false }
    await act('查询天气', { 城市: '北京', 日期: '今天' }, 8)
    assert.equal((await store.world.view()).手机上次打开的天气页.页面, '未取得预报')
  } finally { await store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('scene actions: bounded prose parsing, atomic notes, replay conflict and uncertain external effects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-action-'))
  const file = join(dir, 'actions.sqlite')
  let count = 0
  const tool = { name: '测试外部写入', description: '测试', fields: [], execute: async () => { count++; throw Error('lost receipt') } }
  let store = new SceneActionStore(file, [tool])
  const signal = new AbortController().signal
  try {
    assert.equal(parseSceneAction('她看了看窗外。'), undefined)
    assert.throws(() => parseSceneAction('{"script":"【工具调用：保存笔记】"}'))
    assert.throws(() => parseSceneAction('【工具调用：查询时间】\n\n【工具结束】\n然后她已经查到了。'))
    const action = parseSceneAction('她拿起笔。\n【工具调用：保存笔记】\n标题：出行\n内容：带伞\n标题：这是正文\n【工具结束】')
    assert.equal(action.fields['内容'], '带伞\n标题：这是正文')
    assert.equal(parseSceneAction('【工具调用：保存笔记】\n标题：出行\n内容：\n带伞\n【工具结束】').fields['内容'], '带伞')
    assert.equal(parseSceneAction('【工具调用：读取笔记】\n参数：标题：出行\n【工具结束】').fields['标题'], '出行')
    const result = await store.execute('turn', 0, action, signal)
    assert.match(result, /saved/)
    assert.equal(await store.execute('turn', 0, action, signal), result)
    assert.match(await store.execute('turn', 0, { ...action, fields: { '标题': '别的', '内容': '内容' } }, signal), /变化/)
    assert.match(await store.execute('turn', 1, { name: tool.name, fields: {} }, signal), /未知/)
    await store.close(); store = new SceneActionStore(file, [tool])
    assert.match(await store.execute('turn', 1, { name: tool.name, fields: {} }, signal), /未知/)
    assert.equal(count, 1)
    const read = await store.execute('read', 0, { name: '读取笔记', fields: { '标题': '出行' } }, signal)
    assert.equal(JSON.parse(read).content, action.fields['内容'])
    assert.match(await store.execute('bad', 0, { name: '保存笔记', fields: { '标题': '缺正文' } }, signal), /参数/)
  } finally { await store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('scene gateway: native HDSI tool loop, real observations, only final commit, HTTP replay and restart', { timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-native-'))
  let mainCalls = 0, ordinaryCalls = 0
  const provider = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part
    const body = JSON.parse(raw)
    const enabled = Array.isArray(body.tools) && body.tools.length > 0
    assert.equal(body.messages.some(m => typeof m.content === 'string' && m.content.startsWith('【场景物品')), false, 'Scene/weather state must not be auto-injected every turn')
    let text
    if (!enabled) { ordinaryCalls++; text = '{}' }
    else {
      assert.equal(body.response_format, undefined, 'Plain scene actions must not be constrained by native JSON transport')
      mainCalls++
      const observations = body.messages.filter(m => m.content.startsWith('【工具观察：'))
      const event = JSON.parse(body.messages.find(m => m.role === 'user').content).incomingEvent.event.content
      if (event.includes('晚饭')) text = '她准备烧水。\n\n' + JSON.stringify({ script: '她想起刚才保存笔记并读取核对的事，然后准备煮面，发出：<say id="r">先烧水煮面。</say>。', interaction: { seen: true, reply: { mode: 'immediate', content: '先烧水煮面。' } } })
      else if (observations.length === 0) text = '她准备记住这件事。\n【工具调用：保存笔记】\n标题：出行\n内容：\n周六带伞\n【工具结束】'
      else if (observations.length === 1 && !body.messages.some(m => m.content.startsWith('没有真实的读取笔记回执'))) {
        text = JSON.stringify({ script: '她保存笔记后已经读取核对，发出：<say id="r">核对好了。</say>。', interaction: { seen: true, reply: { mode: 'immediate', content: '核对好了。' } } })
      }
      else if (observations.length === 1) {
        assert.match(observations[0].content, /saved/)
        text = '她决定核对一下。\n【工具调用：读取笔记】\n标题：出行\n【工具结束】'
      } else {
        assert.match(observations[1].content, /周六带伞/)
        text = JSON.stringify({ script: '她写下周六带伞，又核对了记录，发出：<say id="r">记好了，周六带伞。</say>。', interaction: { seen: true, reply: { mode: 'immediate', content: '记好了，周六带伞。' } }, alter: 2 })
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const opts = { dataDirectory: dir, model: { model: 'fixture', modelKey: 'fixture', baseURL: `http://127.0.0.1:${provider.address().port}` } }
  let runtime, server
  try {
    runtime = await startHdsiRuntime(opts, { isolatedSqlite: true, mode: 'native', sceneActions: {}, evaluation: true })
    server = createFamilaServer(runtime)
    const send = () => server.inject({ method: 'POST', url: '/messages', payload: { requestId: 'write-read', text: '帮我记下周六带伞，保存后核对一下。' } })
    const response = await send()
    assert.match(response.body, /记好了，周六带伞/)
    assert.ok(!response.body.includes('工具调用'))
    assert.equal(mainCalls, 4)
    const snapshot = await runtime.evaluate('snapshot')
    assert.equal(snapshot.interlude_script_entry.filter(e => e.kind === 'script').length, 1)
    assert.equal(snapshot.interlude_story[0].state.alterSystem.alterValue, 2)
    assert.equal(snapshot.interlude_script_entry.some(e => e.content.includes('她准备记住')), false)
    assert.match((await send()).body, /记好了/)
    assert.equal(mainCalls, 4)
    const dinner = await server.inject({ method: 'POST', url: '/messages', payload: { requestId: 'dinner', text: '晚饭想煮面，先做什么？' } })
    assert.match(dinner.body, /先烧水煮面/)
    assert.equal(mainCalls, 5, 'Historical note narration must not trigger current-turn note guards')
    await server.close(); server = undefined; runtime = undefined
    runtime = await startHdsiRuntime(opts, { isolatedSqlite: true, mode: 'native', sceneActions: {} })
    const chunks = []
    await runtime.sendMessage({ requestId: 'write-read', text: '帮我记下周六带伞，保存后核对一下。' }, c => chunks.push(c))
    assert.equal(mainCalls, 5)
    assert.match(chunks[0].content, /记好了/)
    const db = new Database(join(dir, 'hdsi/actions.sqlite'), { readonly: true })
    assert.equal(db.prepare('SELECT count(*) n FROM actions').get().n, 2)
    assert.equal(db.prepare('SELECT content FROM notes').get().content, '周六带伞')
    db.close()
  } finally {
    if (server) await server.close(); else if (runtime) await runtime.close()
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scene gateway: native parallel read-only tool_calls and dual-layer sceneActions separation', { timeout: 30000 }, async () => {
  const prevBudget = process.env.FAMILA_MEMORY_BUDGET
  process.env.FAMILA_MEMORY_BUDGET = '24000'
  const dir = mkdtempSync(join(tmpdir(), 'scene-native-parallel-'))
  let activeReads = 0, maxConcurrentReads = 0, providerCalls = 0
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const slowReadTool = name => ({
    name, readOnly: true, fields: ['主题'], description: '并发只读测试工具',
    async execute(fields) {
      activeReads++
      if (activeReads > maxConcurrentReads) maxConcurrentReads = activeReads
      await delay(80)
      activeReads--
      return { ok: true, topic: fields['主题'], source: name }
    }
  })
  const provider = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part
    const body = JSON.parse(raw)
    const enabled = Array.isArray(body.tools) && body.tools.length > 0
    if (!enabled) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }))
      return
    }
    providerCalls++
    assert.equal(body.parallel_tool_calls, true)
    assert.equal(body.tool_choice, 'auto')
    const event = JSON.parse(body.messages.find(m => m.role === 'user').content).incomingEvent.event.content
    const toolMsgs = body.messages.filter(m => m.role === 'tool')
    let message
    if (event.includes('并发查询')) {
      if (toolMsgs.length === 0) {
        const readA = body.tools.find(t => t.function.description.includes('只读源A')).function.name
        const readB = body.tools.find(t => t.function.description.includes('只读源B')).function.name
        message = {
          role: 'assistant', content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: readA, arguments: JSON.stringify({ 主题: '天气' }) } },
            { id: 'c2', type: 'function', function: { name: readB, arguments: JSON.stringify({ 主题: '交通' }) } }
          ]
        }
      } else {
        assert.equal(toolMsgs.length, 2)
        assert.match(toolMsgs[0].content, /只读源A/)
        assert.match(toolMsgs[1].content, /只读源B/)
        message = {
          role: 'assistant',
          content: JSON.stringify({
            script: '她同时查了两处信息，心里有了数，发出：<say id="r">两项都查到了。</say>。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '两项都查到了。' } },
            sceneActions: [{ tool: 'save_note', args: { 标题: '并发总结', 内容: '天气与交通已核对' } }]
          })
        }
      }
    } else if (event.includes('纸上涂鸦')) {
      message = {
        role: 'assistant',
        content: JSON.stringify({
          script: '她在草稿纸上写下“周日买花”，没有打开任何电脑或笔记软件，发出：<say id="r">记在纸上了。</say>。',
          interaction: { seen: true, reply: { mode: 'immediate', content: '记在纸上了。' } }
        })
      }
    } else if (event.includes('拦截测试')) {
      const hasReadReject = body.messages.some(m => m.role === 'system' && m.content.includes('查询/读取类工具'))
      const hasFailReject = body.messages.some(m => m.role === 'system' && m.content.includes('以下 sceneActions 未执行成功'))
      if (!hasReadReject) {
        message = {
          role: 'assistant',
          content: JSON.stringify({
            script: '她直接把只读工具塞进了 sceneActions。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '查到了' } },
            sceneActions: [{ tool: 'read_note', args: { 标题: '并发总结' } }]
          })
        }
      } else if (!hasFailReject) {
        message = {
          role: 'assistant',
          content: JSON.stringify({
            script: '她没打开文稿就试图直接编辑。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '改好了' } },
            sceneActions: [{ tool: 'edit_document', args: { 内容: '失败测试' } }]
          })
        }
      } else {
        message = {
          role: 'assistant',
          content: JSON.stringify({
            script: '她发现编辑器还没打开，如实告知对方，发出：<say id="r">还没打开文稿，暂未修改。</say>。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '还没打开文稿，暂未修改。' } }
          })
        }
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const opts = { dataDirectory: dir, model: { model: 'fixture', modelKey: 'fixture', baseURL: `http://127.0.0.1:${provider.address().port}` } }
  let runtime, server
  try {
    runtime = await startHdsiRuntime(opts, { isolatedSqlite: true, mode: 'native', sceneActions: { tools: [slowReadTool('只读源A'), slowReadTool('只读源B')] }, evaluation: true })
    server = createFamilaServer(runtime)
    const r1 = await server.inject({ method: 'POST', url: '/messages', payload: { requestId: 'p1', text: '帮我并发查询并总结' } })
    assert.match(r1.body, /两项都查到了/)
    assert.equal(maxConcurrentReads, 2, 'Read-only native tool_calls must execute concurrently')
    const r2 = await server.inject({ method: 'POST', url: '/messages', payload: { requestId: 'p2', text: '随便纸上涂鸦一下' } })
    assert.match(r2.body, /记在纸上了/)
    const r3 = await server.inject({ method: 'POST', url: '/messages', payload: { requestId: 'p3', text: '执行拦截测试' } })
    assert.match(r3.body, /还没打开文稿/)
    const snapshot = await runtime.evaluate('snapshot')
    const scripts = snapshot.interlude_script_entry.filter(e => e.kind === 'script')
    assert.equal(scripts.length, 3)
    assert.equal(scripts.some(s => s.content.includes('sceneActions') || s.content.includes('save_note')), false, 'Tool actions must be stripped from committed world scripts')
    const db = new Database(join(dir, 'hdsi/actions.sqlite'), { readonly: true })
    const notes = db.prepare('SELECT title, content FROM notes').all()
    assert.deepEqual(notes, [{ title: '并发总结', content: '天气与交通已核对' }])
    db.close()
    assert.ok(providerCalls >= 6)
  } finally {
    if (prevBudget === undefined) delete process.env.FAMILA_MEMORY_BUDGET
    else process.env.FAMILA_MEMORY_BUDGET = prevBudget
    if (server) await server.close(); else if (runtime) await runtime.close()
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})
