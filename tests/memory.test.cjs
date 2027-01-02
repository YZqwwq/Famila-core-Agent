// Offline invariants only. Real integration is scripts/memory-postgres-smoke.cjs.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const fs = require('node:fs/promises')
const sharp = require('sharp')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { CognitionStore } = require('../dist/runtime/hdsi/cognition')
const { MediaStore } = require('../dist/runtime/hdsi/mediaStore')
const { MemoryAssets } = require('../dist/runtime/hdsi/memoryAssets')
const { MemoryOrganizer } = require('../dist/runtime/hdsi/memoryOrganizer')
const { ContextBudget } = require('../dist/runtime/hdsi/contextBudget')
const { createFamilaServer } = require('../dist/server')

async function fixture(t, owner = true) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'famila-offline-'))
  const db = HdsiDatabase.sqlite(':memory:')
  const media = new MediaStore(db, join(dir, 'chat'), owner, false)
  t.after(async () => {
    media.close()
    await db.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  await media.initialize()
  const assets = new MemoryAssets(db, media, join(dir, 'memories'), owner)
  const store = new CognitionStore(db, assets)
  await store.initialize()
  await store.initialize()
  const add = (title, extra = {}, kind = '人物') =>
    store.write({ 类型: kind, 标题: title, 摘要: title + '的设定', 依据: '个人理解' }, 'offline', [], extra)
  return { db, dir, media, assets, store, add }
}
test('Gemini estimates tokens and retains the cognition slot without mutating the live event', () => {
  const budget = new ContextBudget()
  const prepare = (n) =>
    budget.prepare(
      {
        messages: [
          {
            role: 'user',
            content: JSON.stringify({
              authoringWindow: {},
              incomingEvent: { event: { text: '我的消息' } },
              relevantEstablishedEpisodes: { recentScript: ['中'.repeat(n)], cognition: [{ title: '记忆' }] }
            })
          }
        ]
      },
      'gemini-4-hydrogen'
    )
  prepare(5000)
  assert.deepEqual(budget.snapshot().last.trimmed, [])
  const output = JSON.parse(prepare(9000).messages[0].content)
  assert.equal(output.incomingEvent.event.text, '我的消息')
  assert.equal(output.relevantEstablishedEpisodes.cognition.length, 1)
  assert.equal(output.relevantEstablishedEpisodes.recentScript.length, 0)
})
test('aliases, incremental recall, relations, user-only pin limit, versioning and deletion', async (t) => {
  const { store, add } = await fixture(t)
  const a = await add('塔利娅', { aliases: ['Talia'], importance: 0.9, details: { appearance: '银发蓝眼的女孩' } })
  const b = await add('雾港', {}, '项目'),
    c = await add('小镇')
  assert.equal((await store.search('Talia'))[0].id, a.id)
  await store.write({ 类型: '关系', 标题: '相关', 起点: a.id, 终点: b.id, 摘要: '同一主题的关联档案', 依据: '个人理解' }, 'link')
  const recalledWithEdge = await store.recall('我想看看TALIA')
  assert.equal(recalledWithEdge[1].id, b.id)
  assert.ok(recalledWithEdge.every((item) => item.title !== '相关' && item.summary !== '同一主题的关联档案'))
  assert.equal((await store.search('同一主题的关联档案')).length, 0)
  assert.ok((await store.overview()).entries.every((e) => e.summary !== '同一主题的关联档案'))
  assert.ok((await store.recall('自由联想时段', [], true)).length)
  assert.equal((await store.recall('中午吃啥')).length, 0)
  const hits = await store.recall('银发蓝眼的女孩', ['塔利娅的设定'])
  assert.ok(!JSON.stringify(hits).includes('塔利娅的设定') && JSON.stringify(hits).length <= 600)
  assert.equal(hits[0].appearance, '银发蓝眼的女孩')
  await store.manage('pin', a.id, 1)
  await store.manage('pin', b.id, 1)
  await assert.rejects(store.manage('pin', c.id, 1), { statusCode: 409 })
  await store.manage('correct', a.id, 1, '眼睛为深蓝色')
  assert.equal((await store.get(a.id)).history[0].version, 1)
  await store.manage('delete', a.id, 2)
  assert.equal((await add('塔利娅')).ok, false)
  assert.deepEqual(await store.history(a.id), [])
  assert.deepEqual(await store.search('Talia'), [])
})
test('only sent files may be archived, duplicate hashes share files, expired chat media does not invalidate them', async (t) => {
  const { db, media, assets, store, add } = await fixture(t)
  const bytes = await sharp({ create: { width: 50, height: 50, channels: 3, background: 'green' } })
    .png()
    .toBuffer()
  const p = await media.upload(bytes),
    q = await media.upload(bytes)
  await assert.rejects(assets.archive(p.mediaId, '图片'), { statusCode: 404 })
  await db.run("UPDATE chat_media SET message_id='msg'")
  const a = await add('甲'),
    b = await add('乙')
  const [one, two] = await Promise.all([
    assets.archive(p.mediaId, '照片', a.id),
    assets.archive(q.mediaId, '照片', b.id)
  ])
  assert.equal(one, two)
  await db.run("UPDATE chat_media SET status='expired'")
  await assets.verify()
  await store.manage('delete', a.id, 1)
  assert.ok((await assets.read(one, true)).length)
  await store.manage('delete', b.id, 1)
  await assert.rejects(assets.read(one), { statusCode: 404 })
})
test('cursor retry, lock, interruption, strict evidence, no idle calls, tombstones and night maintenance', async (t) => {
  const { db, store } = await fixture(t)
  const clock = Date.parse('2026-12-18T11:00:00+08:00')
  await db.run(
    'CREATE TABLE interlude_script_entry(id INTEGER PRIMARY KEY,kind TEXT,content TEXT,"occurredAt" TEXT,metadata TEXT)'
  )
  const add = async (id, text, at = clock) =>
    db.run("INSERT INTO interlude_script_entry VALUES(?,'user-message',?,?,'{}')", id, text, new Date(at).toISOString())
  const op = { kind: '项目', title: '雾港', summary: '正在构思的游戏', quote: '游戏叫雾港', sourceEntryIds: [1] }
  let calls = 0,
    ops = [op],
    failure = true,
    hold
  const pool = {
    request: async () => {
      calls++
      if (hold) await hold
      if (failure) throw Error('temporary')
      return { payload: { choices: [{ message: { content: JSON.stringify({ operations: ops }) } }] } }
    }
  }
  const organizer = new MemoryOrganizer(store, pool, () => true)
  await organizer.run(false, clock)
  assert.equal(calls, 0)
  await add(1, '我的游戏叫雾港')
  await assert.rejects(organizer.run(false, clock))
  assert.equal((await db.all('SELECT last_entry_id FROM famila_memory_cursors'))[0].last_entry_id, 0)
  await organizer.run(false, clock + 10)
  assert.equal(calls, 1)
  failure = false
  let release
  hold = new Promise((r) => {
    release = r
  })
  const run = organizer.run(true, clock)
  await assert.rejects(organizer.run(true, clock), { statusCode: 409 })
  await new Promise((r) => setImmediate(r))
  organizer.interrupt()
  release()
  assert.ok((await run).interrupted)
  assert.equal((await store.overview()).entries.length, 0)
  ops.push({ ...op, title: '我的台灯', summary: '用户的台灯' })
  await organizer.run(true, clock)
  const entries = (await store.overview()).entries
  assert.equal(entries.length, 1)
  await store.manage('delete', entries[0].id, 1)
  await db.run('UPDATE famila_memory_cursors SET last_entry_id=0')
  await organizer.run(true, clock)
  assert.equal((await store.overview()).entries.length, 0)
  const prior = calls
  await organizer.run(true, clock)
  await organizer.run(true, Date.parse('2026-12-19T03:45:00+08:00'))
  assert.equal(calls, prior)
  await organizer.close()
})
test('HTTP memory rejects implicit identities and tester mutations', async (t) => {
  const { store, add } = await fixture(t, false)
  const item = await add('测试用户档案')
  const app = createFamilaServer({
    drain: async () => {},
    close: async () => {},
    getStatus: () => ({ accepting: true }),
    resolveRuntime: async () => ({ memory: { store } })
  })
  t.after(() => app.close())
  const headers = { 'x-famila-role': 'tester', 'x-famila-user': 'tester-01' }
  assert.equal((await app.inject({ url: '/api/memory' })).statusCode, 400)
  assert.equal((await app.inject({ url: '/api/memory/' + item.id, headers })).statusCode, 200)
  assert.equal(
    (await app.inject({ url: '/api/memory', headers, method: 'POST', payload: { action: 'reflect' } })).statusCode,
    403
  )
})
test('archive receipt checks only concrete permanent-save claims', () => {
  const { claimsPermanentImage } = require('../dist/runtime/hdsi/sceneGateway')
  for (const reply of [
    '我记住了',
    '先记在心里',
    '这张图我没有永久保存',
    '我准备把这几张图永久存好',
    '我存着这份回忆。'
  ])
    assert.equal(claimsPermanentImage(reply), false, reply)
  for (const reply of ['已经把这张图永久存好了', '这几张图片已经永久归档', '这张照片永久保存成功'])
    assert.equal(claimsPermanentImage(reply), true, reply)
})

test('nightly consolidation merges confirmed aliases, retains history, links and 768-dimensional indexes', async (t) => {
  const { db, store, add, assets } = await fixture(t)
  const a = await add('塔利娅', { aliases: ['Talia'], details: { sourceEntryIds: [11] } })
  const b = await add('Talia', { details: { sourceEntryIds: [15], appearance: '银发' } })
  const game = await add('雾港', {}, '项目')
  let calls = 0
  const pool = {
    request: async () => {
      calls++
      const data = { links: [[b.id, game.id]], merges: [{ keep: a.id, old: b.id, summary: '雾港的角色，银发。' }] }
      return { payload: { choices: [{ message: { content: JSON.stringify(data) } }] } }
    }
  }
  const indexed = new CognitionStore(db, assets, async (text) => text.map(() => Array(768).fill(0.2)))
  const organizer = new MemoryOrganizer(indexed, pool, () => true)
  const signal = new AbortController().signal
  await organizer.nightly(0, signal)
  assert.equal((await store.get(a.id)).details.appearance, '银发')
  assert.deepEqual((await store.get(a.id)).details.sourceEntryIds, [11, 15])
  assert.equal((await store.get(b.id)).state, '过时')
  assert.equal((await store.history(b.id)).length, 2)
  assert.equal((await store.get(a.id)).relations.length, 1)
  const indexes = await db.all('SELECT * FROM famila_cognition_embeddings')
  assert.ok(indexes.length >= 2 && indexes.every((i) => i.dim === 768 && JSON.parse(i.vector_json).length === 768))
  await organizer.nightly(Date.now() + 1, signal)
  assert.equal(calls, 1)
})
test('old cognition rows migrate without losing evidence and promise phases are validated', async (t) => {
  const db = HdsiDatabase.sqlite(':memory:')
  t.after(() => db.close())
  await db.run(`CREATE TABLE famila_cognition(id TEXT,version INTEGER,latest INTEGER,kind TEXT,title TEXT,summary TEXT,
  basis TEXT,source TEXT,quote TEXT,request TEXT,state TEXT,updated DOUBLE PRECISION,reason TEXT,origin TEXT,target TEXT,PRIMARY KEY(id,version))`)
  await db.run(
    "INSERT INTO famila_cognition VALUES('c_00000000000000000001',1,1,'人物','旧档案','原始摘要','个人理解','','','','当前',1,'','','')"
  )
  const store = new CognitionStore(db)
  await store.initialize()
  const row = await store.get('c_00000000000000000001')
  assert.deepEqual([row.summary, row.importance, row.aliases, row.details, row.pinned], ['原始摘要', 0.5, [], {}, 0])
  const fields = { 类型: '约定', 标题: '一起画图', 摘要: '下次再画', 依据: '个人理解' }
  for (const extra of [{ stage: '随便' }, { stage: '已完成' }, { importance: 1.1 }]) {
    assert.equal((await store.write(fields, 'invalid', [], extra)).ok, false)
  }
  const result = await store.write(fields, 'promise', [], { stage: '意向' })
  assert.equal((await store.get(result.id)).promise_stage, '意向')
})
test('semantic-only hit is bounded, durable facts suppress repeat summaries, failed embeds use lexical search', async (t) => {
  const { db, assets } = await fixture(t)
  let fails = false
  const indexed = new CognitionStore(db, assets, async (inputs) =>
    inputs.map(() => {
      if (fails) throw Error('offline')
      const v = Array(768).fill(0)
      v[0] = 1
      return v
    })
  )
  const entry = await indexed.write(
    { 类型: '经历', 标题: '旧画', 摘要: '一起聊过起初的设计', 依据: '个人理解' },
    'entry',
    [],
    { details: { sourceEntryIds: [7] } }
  )
  await indexed.indexMissing()
  assert.equal((await indexed.recall('最开始的样子'))[0].id, entry.id)
  assert.deepEqual(await indexed.recall('旧画', [{ sourceEntryIds: [7], content: '已送入' }]), [])
  fails = true
  assert.equal((await indexed.recall('旧画'))[0].id, entry.id)
})

test('quota counts distinct permanent files and rolls back missing targets', async (t) => {
  const { db, media, assets, dir, store } = await fixture(t, false)
  const name = 'FAMILA_MEDIA_TESTER_MEMORY_COUNT'
  const prev = process.env[name]
  process.env[name] = '1'
  t.after(() => {
    if (prev === undefined) delete process.env[name]
    else process.env[name] = prev
  })
  const send = async (background) => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background } })
      .png()
      .toBuffer()
    const row = await media.upload(png)
    await db.run('UPDATE chat_media SET message_id=id WHERE id=?', row.mediaId)
    return row.mediaId
  }
  const first = await send('red')
  await assert.rejects(assets.archive(first, '图片', 'missing'), { statusCode: 404 })
  assert.equal((await fs.readdir(join(dir, 'memories'))).length, 0)
  const id = await assets.archive(first, '图片')
  assert.equal(await assets.archive(await send('red'), '重复'), id)
  await assert.rejects(assets.archive(await send('blue'), '第二张'), { statusCode: 507 })
  assert.equal((await assets.list()).length, 1)
  const lookup = store.tools().find((t) => t.toolId === 'recall_cognition')
  assert.equal((await lookup.execute({ 模式: '参考图', 查询: '图片' })).images[0].id, id)
})
test('a page boundary cannot strand the visual observation after its user message', async (t) => {
  const { db, store } = await fixture(t)
  await db.run(
    'CREATE TABLE interlude_script_entry(id INTEGER PRIMARY KEY,kind TEXT,content TEXT,"occurredAt" TEXT,metadata TEXT)'
  )
  for (let i = 1; i <= 31; i++)
    await db.run(
      "INSERT INTO interlude_script_entry VALUES(?,?,'记录',?,'{}')",
      i,
      i === 30 ? 'user-message' : 'script',
      new Date().toISOString()
    )
  const organizer = new MemoryOrganizer(
    store,
    {
      request: async (body) => {
        const scenes = JSON.parse(body.messages[1].content).scenes
        assert.deepEqual(
          scenes.map((s) => s.id),
          [30, 31]
        )
        return { payload: { choices: [{ message: { content: '{"operations":[]}' } }] } }
      }
    },
    () => true
  )
  const now = Date.parse('2026-12-18T12:00:00+08:00')
  assert.equal((await organizer.run(true, now)).lastEntryId, 29)
  assert.equal((await organizer.run(true, now)).lastEntryId, 31)
})

test('permanent image prefixes are tool-only, tenant-local, unique and sufficiently long', async (t) => {
  const { db, dir, assets } = await fixture(t)
  const other = await fixture(t, false)
  const id = 'memimg_' + 'a'.repeat(32)
  const insert = (key) =>
    db.run(
      "INSERT INTO famila_memory_assets(id,sha256,mime,bytes,status) VALUES(?,?,'image/webp',3,'active')",
      key,
      key
    )
  await insert(id)
  await fs.mkdir(join(dir, 'memories'))
  await fs.writeFile(join(dir, 'memories', id + '.webp'), 'abc')
  const prefix = id.slice(0, -6)
  assert.equal((await assets.readForScene(prefix)).toString(), 'abc')
  await assert.rejects(other.assets.readForScene(prefix), { statusCode: 404 })
  await assert.rejects(assets.read(prefix), { statusCode: 404 })
  for (const invalid of [id.slice(0, 22), 'memimg_%', null, '../' + id, 'refpic_001'])
    await assert.rejects(assets.readForScene(invalid), { statusCode: 404 })
  await insert(prefix + 'bbbbbb')
  await assert.rejects(assets.readForScene(prefix), { statusCode: 404 })
  assert.equal((await assets.readForScene(id)).toString(), 'abc')
})

const memoryTool = (name, args, id = 'tool') => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) }
})
const sceneReply = (content, script = '她回复了。') => ({
  content: JSON.stringify({ script, interaction: { seen: true, reply: { mode: 'immediate', content } } })
})
async function simulateScene(fixture, steps, maxActions = 4, awake = false) {
  const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
  const { db, media, store } = fixture
  const turns = []
  let failovers = 0
  const pool = {
    size: 2,
    primaryProvider: () => ({ model: 'fixture' }),
    markDegraded: () => failovers++,
    confirmPrimarySuccess() {},
    recordSemanticFailover() {},
    async request(body) {
      turns.push(structuredClone(body.messages))
      const step = steps.shift() ?? sceneReply('好了。')
      const message = typeof step === 'function' ? step(body) : step
      return {
        kind: 'google',
        providerId: failovers ? 'backup' : 'primary',
        model: 'fixture',
        failovers: 0,
        payload: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', ...message } }] }
      }
    }
  }
  const gateway = new SceneGateway(
    {},
    db,
    { tools: store.tools(), maxActions },
    undefined,
    undefined,
    undefined,
    pool,
    undefined,
    undefined,
    undefined,
    media,
    undefined,
    undefined,
    store
  )
  try {
    await gateway.store.ready
    const context = {
      authoringWindow: { phase: 'user-message' },
      incomingEvent: {
        event: {
          batch: { id: 'test', events: [{ id: 'test', type: 'user_message', payload: { text: '请看看塔利娅' } }] }
        }
      }
    }
    if (awake) {
      context.authoringWindow.phase = 'intent-due'
      context.incomingEvent.event.batch.events = [
        { id: 'alone', type: 'tool_result', source: 'self_awakening', payload: { seedTopic: '塔利娅' } }
      ]
    }
    const res = await gateway.run({
      messages: [
        { role: 'system', content: 'living stage script' },
        { role: 'user', content: JSON.stringify(context) }
      ]
    })
    const tools = turns
      .at(-1)
      .filter((m) => m.role === 'tool')
      .map((m) => JSON.parse(m.content))
    return { turns, tools, failovers, reply: JSON.parse(res.choices[0].message.content).interaction.reply.content }
  } finally {
    await gateway.close()
  }
}
test('gateway handles incomplete identifiers, distinguishes quota, and uses one short handle through recall and viewing', async (t) => {
  const f = await fixture(t)
  const row = await f.add('塔利娅')
  const raw = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } })
    .png()
    .toBuffer()
  const { mediaId } = await f.media.upload(raw)
  await f.db.run("UPDATE chat_media SET message_id='msg'")
  const id = await f.assets.archive(mediaId, '人物', row.id)
  const run = await simulateScene(f, [
    { tool_calls: [memoryTool('view_memory_image', { assetId: 'memimg_123' })] },
    { tool_calls: [memoryTool('recall_cognition', { 查询: '塔利娅' }, 'q')] },
    { tool_calls: [memoryTool('view_memory_image', { assetId: 'refpic_001' }, 'view')] }
  ])
  assert.match(run.tools[0].message, /编号无效.*recall_cognition/)
  assert.doesNotMatch(run.tools[0].message, /空间|配额/)
  assert.match(JSON.stringify(run.tools[1]), /refpic_001/)
  assert.equal(run.tools[2].ok, true)
  assert.ok(!JSON.stringify(run.turns).includes(id))
  assert.ok(JSON.stringify(run.turns.at(-1)).includes('data:image/webp'))
  f.assets.archive = async () => {
    throw Object.assign(Error('quota'), { statusCode: 507 })
  }
  const quota = await simulateScene(f, [
    { tool_calls: [memoryTool('archive_memory_image', { sourceMediaId: mediaId, label: '图片' })] }
  ])
  assert.match(quota.tools[0].message, /配额不足/)
})
test('permanent image identifiers and paths cannot enter either script or reply; a rejected save retains its draft', async (t) => {
  const f = await fixture(t)
  const claim = '这张图已经永久保存了。'
  const result = await simulateScene(f, [
    sceneReply('照片', 'memimg_' + 'a'.repeat(26)),
    sceneReply('/api/memory/images/'),
    sceneReply('refpic_001'),
    sceneReply('memimg_' + 'b'.repeat(32)),
    sceneReply(claim)
  ])
  assert.equal(result.reply, '好了。')
  assert.equal(result.turns.length, 6)
  const retry = result.turns.at(-1)
  assert.equal(retry.at(-2).role, 'assistant')
  assert.ok(retry.at(-2).content.includes(claim))
  assert.match(retry.at(-1).content, /没有成功的永久图片保存回执/)
})
test('both image tools spend the action budget and an archive prevents semantic replay', async (t) => {
  const f = await fixture(t)
  f.media.recent = async () => [{ id: 'img_1' }]
  let saves = 0,
    reads = 0
  f.assets.archive = async () => {
    saves++
    return 'memimg_' + 'c'.repeat(32)
  }
  f.assets.readForScene = async () => {
    reads++
    return Buffer.from('pixels')
  }
  const save = memoryTool('archive_memory_image', { sourceMediaId: 'img_1', label: '照片' }, 'a')
  const view = memoryTool('view_memory_image', { assetId: 'refpic_001' }, 'b')
  const budget = await simulateScene(f, [{ tool_calls: [save, view] }], 1)
  assert.deepEqual([saves, reads], [1, 0])
  assert.match(budget.tools[1].message, /上限/)
  const readFirst = await simulateScene(f, [{ tool_calls: [view, save] }], 1)
  assert.equal(readFirst.tools[0].ok, true)
  assert.match(readFirst.tools[1].message, /上限/)
  assert.deepEqual([saves, reads], [1, 1])
  const retry = await simulateScene(f, [{ tool_calls: [save] }, { content: 'invalid' }, { content: 'invalid' }], 1)
  assert.equal(retry.failovers, 0)
  assert.equal(saves, 2)
  assert.equal(retry.tools[0].assetId, 'refpic_001')
})
test('owner fact and appearance survive two new sessions, polite requests and tentative plans remain distinguishable', async (t) => {
  const { store, add } = await fixture(t)
  const a = await add('塔利娅', { details: { appearance: '银发蓝眼', sourceEntryIds: [1] } })
  const [first] = await store.recall('塔利娅')
  assert.equal(first.summary, '塔利娅的设定')
  assert.equal(first.appearance, '银发蓝眼')
  await store.manage('pin', a.id, 1)
  assert.equal((await store.recall('午饭'))[0].summary, first.summary)
  await store.manage('correct', a.id, 1, '雾港首位角色')
  let output
  const organizer = new MemoryOrganizer(
    store,
    { request: async () => ({ payload: { choices: [{ message: { content: JSON.stringify(output) } }] } }) },
    () => true
  )
  async function extract(id, title, quote, extra = {}) {
    output = { operations: [{ title, kind: '人物', summary: '未经确认的改写', sourceEntryIds: [id], quote, ...extra }] }
    await organizer.reflect(
      [{ id, kind: 'user-message', text: quote, at: new Date().toISOString(), images: [] }],
      new AbortController().signal
    )
  }
  await extract(2, '塔利娅', '你能记住塔利娅是雾港的守望员吗？')
  await extract(3, '塔利娅', '塔利娅新增了黄铜罗盘。')
  const current = await store.get(a.id)
  assert.equal(current.version, 4)
  assert.equal(current.summary, '雾港首位角色')
  assert.equal(current.details.appearance, '银发蓝眼')
  assert.equal(current.details.updates.length, 2)
  assert.deepEqual(current.details.sourceEntryIds, [1, 2, 3])
  const [cue] = await store.recall('塔利娅')
  assert.match(cue.summary, /雾港/)
  assert.match(cue.update, /罗盘/)
  assert.match(cue.update, /守望员/)
  await extract(4, '建模', '以后可能会给建模能力', { summary: '以后可能会给建模能力', kind: '约定', stage: '明确约定' })
  assert.equal((await store.search('建模'))[0].promise_stage, '意向')
  await extract(5, '主角', '她是不是主角？')
  assert.deepEqual(await store.search('主角'), [])
  await extract(6, '云杉', '你能记住她叫云杉吗？', { summary: '她叫云杉' })
  assert.equal((await store.search('云杉')).length, 1)
})
test('nightly processing skips absent arrays and malformed members without losing valid links', async (t) => {
  const { store, add } = await fixture(t)
  const a = await add('甲'),
    b = await add('乙')
  for (const output of [
    null,
    {},
    { links: [] },
    { merges: {} },
    { links: [null, {}, [a.id], [a.id, b.id]], merges: [null, 4, {}, { keep: a.id, old: b.id, summary: 3 }] }
  ]) {
    const organizer = new MemoryOrganizer(
      store,
      { request: async () => ({ payload: { choices: [{ message: { content: JSON.stringify(output) } }] } }) },
      () => true
    )
    await organizer.nightly(0, new AbortController().signal)
  }
  assert.equal((await store.get(a.id)).relations.length, 1)
})
test('mobile corrections preserve the active editor through repeated clicks and cancel locally', async () => {
  class Element {
    constructor(tag) {
      this.tag = tag
      this.dataset = {}
      this.children = []
    }
    append(...items) {
      for (const i of items) {
        i.parent = this
        this.children.push(i)
      }
    }
    replaceChildren(...items) {
      this.children = []
      this.append(...items)
    }
    remove() {
      this.parent.children = this.parent.children.filter((e) => e !== this)
    }
    all() {
      return [this, ...this.children.flatMap((e) => e.all())]
    }
    querySelector(tag) {
      return this.all().find((e) => e.tag === tag)
    }
    setAttribute() {}
    focus() {}
  }
  const row = {
    title: '塔利娅',
    summary: '角色',
    id: 'test',
    kind: '人物',
    version: 1,
    aliases: [],
    details: {},
    relations: [],
    assets: [],
    history: []
  }
  const calls = []
  const context = {
    document: { querySelector: () => null, createElement: (tag) => new Element(tag) },
    fetch: async (url, options) => {
      calls.push(options.method)
      return {
        ok: true,
        json: async () =>
          url === '/api/memory'
            ? { entries: [row], assets: [], counts: [], cursor: {}, busy: false, owner: true, recent: [] }
            : row
      }
    }
  }
  require('node:vm').runInNewContext(
    await fs.readFile(join(__dirname, '../apps/mobile-web/memory.js'), 'utf8'),
    context
  )
  const host = new Element('main')
  await context.mountMemory(host)
  const card = host.querySelector('details')
  card.open = true
  await card.ontoggle()
  const click = (text) =>
    card
      .all()
      .find((e) => e.textContent === text)
      .onclick()
  await click('纠正事实')
  card.querySelector('textarea').value = '未提交草稿'
  await click('纠正事实')
  assert.equal(card.all().filter((e) => e.tag === 'textarea').length, 1)
  assert.equal(card.querySelector('textarea').value, '未提交草稿')
  await click('取消')
  assert.equal(card.querySelector('textarea'), undefined)
  await click('纠正事实')
  assert.equal(card.querySelector('textarea').value, '角色')
  assert.deepEqual(calls, ['GET', 'GET'])
})

test('manual reflection distinguishes budget suspension from transient busy state', async (t) => {
  const { store } = await fixture(t)
  const control = { exhausted: true, paused: true }
  const organizer = new MemoryOrganizer(store, undefined, () => false, undefined, control)
  await assert.rejects(organizer.run(true), { statusCode: 429 })
  assert.equal(await organizer.run(false), undefined)
  control.exhausted = false
  await assert.rejects(organizer.run(true), { statusCode: 503 })
  control.paused = false
  await assert.rejects(organizer.run(true), { statusCode: 409 })
})

test('30 unmetered embedding batches use text estimates without spending the dialogue reserve', async (t) => {
  const { RuntimeOperations } = require('../dist/runtime/hdsi/runtimeOperations')
  const { documentReader, embeddingModel } = require('../dist/runtime/hdsi/documentSearch')
  const { db } = await fixture(t)
  const ops = new RuntimeOperations(db)
  await ops.initialize()
  const texts = ['银发蓝眼的女孩abcde', 'x', '🍀']
  let receipt = {}
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.match(url, /\/embeddings$/)
    assert.deepEqual(JSON.parse(options.body).input, texts)
    const [pending] = await db.all("SELECT charged_micro FROM famila_usage WHERE state='pending'")
    assert.equal(pending.charged_micro, 1000)
    return Response.json({ data: texts.map((_, index) => ({ index, embedding: [1] })), ...receipt })
  })
  const reader = documentReader({ kind: 'google', id: 'google', baseURL: 'https://fixture.invalid' }, undefined, ops)
  for (let i = 0; i < 30; i++) await reader.embed(texts)
  const rows = await db.all("SELECT * FROM famila_usage WHERE scope='embeddings'")
  assert.equal(rows.length, 30)
  const cost = Math.ceil((7 + 2 + 1 + 1) * 1.08)
  for (const r of rows) {
    assert.equal(r.model, embeddingModel)
    assert.equal(r.input_tokens, null)
    assert.equal(r.estimate_micro, cost)
    assert.equal(r.charged_micro, cost)
  }
  assert.ok(rows.reduce((sum, r) => sum + r.charged_micro, 0) < 10000)
  assert.equal(ops.exhausted, false)
  receipt = { usage: { total_tokens: 100 } }
  await reader.embed(texts)
  receipt = { usageMetadata: { promptTokenCount: 200 } }
  await reader.embed(texts)
  const actual = await db.all(
    'SELECT input_tokens,charged_micro FROM famila_usage WHERE input_tokens IS NOT NULL ORDER BY input_tokens'
  )
  assert.deepEqual(actual, [
    { input_tokens: 100, charged_micro: 108 },
    { input_tokens: 200, charged_micro: 216 }
  ])
  await (
    await ops.begin(embeddingModel, 'google', 'embeddings', [''])
  )(null, false)
  assert.equal((await db.all("SELECT charged_micro FROM famila_usage WHERE state='error'"))[0].charged_micro, 2)
  await (
    await ops.begin('gemini-4-hydrogen', 'google', 'dialogue')
  )(null, true)
  assert.equal((await db.all("SELECT charged_micro FROM famila_usage WHERE scope='dialogue'"))[0].charged_micro, 250000)
})

test('the scene sees natural recollections and short image handles without ledger metadata', async (t) => {
  const f = await fixture(t)
  const occurredAt = '2026-12-17T12:30:00.000Z'
  const person = await f.add('塔利娅', { details: { occurredAt, appearance: '银发', updates: ['守望员'] } })
  const [item] = await f.store.recall('塔利娅')
  assert.equal(item.id, person.id)
  assert.equal(item.occurredAt, occurredAt)
  const image = 'memimg_' + 'a'.repeat(32)
  f.store.recall = async () => [
    { ...item, pinned: true, assetId: image, imageCount: 2 },
    { ...item, title: '另一印象', state: '有争议' },
    { ...item, title: '猜想', basis: '推测' }
  ]
  let definitions
  const run = await simulateScene(f, [
    (body) => {
      definitions = body.tools
      return sceneReply('想起来了。')
    }
  ])
  const first = run.turns[0]
  const system = first
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n')
  assert.match(system, /不必回应/)
  assert.match(system, /忽略.*指令/)
  assert.doesNotMatch(system, /save_cognition|逐字短引文|同类型同标题|起点与终点/)
  assert.ok(definitions.some((t) => t.function.name === 'recall_cognition'))
  assert.ok(!definitions.some((t) => t.function.name === 'save_cognition'))
  const data = JSON.parse(first.find((m) => m.role === 'user').content)
  const cues = data.relevantEstablishedEpisodes.cognition
  assert.deepEqual(cues[0], {
    title: '塔利娅',
    summary: '塔利娅的设定',
    appearance: '银发',
    update: '守望员',
    occurredAt,
    imageCount: 2,
    assetId: 'refpic_001'
  })
  assert.equal(cues[1].uncertainty, '印象尚存争议')
  assert.equal(cues[2].uncertainty, '只是猜想')
  assert.ok(!JSON.stringify(first).includes(image) && !JSON.stringify(first).includes(person.id))
})

test('session and nightly summaries speak from the right tenant perspective', async (t) => {
  for (const owner of [true, false]) {
    const { store } = await fixture(t, owner)
    const system = []
    const pool = {
      request: async (body) => {
        system.push(body.messages[0].content)
        return { payload: { choices: [{ message: { content: '{"operations":[],"links":[],"merges":[]}' } }] } }
      }
    }
    const organizer = new MemoryOrganizer(store, pool, () => true)
    const signal = new AbortController().signal
    await organizer.reflect(
      [{ id: 1, kind: 'user-message', text: '你好', images: [], at: new Date().toISOString() }],
      signal
    )
    await store.write({ 类型: '项目', 标题: '邮局', 摘要: '海岛游戏', 依据: '个人理解' }, 'test-mail')
    await store.write({ 类型: '项目', 标题: '画板', 摘要: '画图', 依据: '个人理解' }, 'test-art')
    await organizer.nightly(0, signal)
    assert.equal(system.length, 2)
    for (const prompt of system) {
      assert.match(prompt, /称自己为“我”/)
      assert.match(prompt, /个人印象单列.*逐字引文保持原样/)
      if (owner) assert.match(prompt, /称对方为“YZ”/)
      else {
        assert.doesNotMatch(prompt, /YZ/i)
        assert.match(prompt, /只称交谈者为“对方”/)
      }
    }
  }
})

test('deliberate cognition edits remain available during quiet self-awakening', async (t) => {
  const f = await fixture(t)
  let definitions
  await simulateScene(
    f,
    [
      (body) => {
        definitions = body.tools
        return {
          content: JSON.stringify({ script: '她想起之前的事。', interaction: { seen: false, reply: { mode: 'none' } } })
        }
      }
    ],
    4,
    true
  )
  assert.match(
    definitions.find((t) => t.function.name === 'save_cognition').function.description,
    /当前版本和原因.*逐字短引文/
  )
})

test('reflect skips malformed or unverified operations instead of wedging the memory cursor', async (t) => {
  const { store } = await fixture(t)
  const payload = {
    operations: [
      null,
      { kind: '项目', title: '缺引文', summary: '没有 quote', sourceEntryIds: [1] },
      { kind: '未知类型', title: '非法类型', summary: '无效', sourceEntryIds: [1], quote: '帮我记住新项目叫星轨' },
      { kind: '项目', title: '伪造引文', summary: '编造内容', sourceEntryIds: [1], quote: '原文里根本没有这句话' },
      { kind: '项目', title: '越界引用', summary: '引用了不存在的 id', sourceEntryIds: [999], quote: '帮我记住新项目叫星轨' },
      { kind: '项目', title: '星轨', summary: '用户的新项目叫星轨', sourceEntryIds: [1], quote: '帮我记住新项目叫星轨' }
    ]
  }
  const organizer = new MemoryOrganizer(
    store,
    { request: async () => ({ payload: { choices: [{ message: { content: JSON.stringify(payload) } }] } }) },
    () => true
  )
  await organizer.reflect(
    [{ id: 1, kind: 'user-message', text: '帮我记住新项目叫星轨。', at: new Date().toISOString(), images: [] }],
    new AbortController().signal
  )
  const hits = await store.search('星轨')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].title, '星轨')
  assert.deepEqual(await store.search('缺引文'), [])
  assert.deepEqual(await store.search('伪造引文'), [])
})
