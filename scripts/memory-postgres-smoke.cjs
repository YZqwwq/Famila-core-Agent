const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { mkdtemp, readdir } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const sharp = require('sharp')
const { loadRuntimeConfig } = require('../dist/runtime/config')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { resolveModelPoolProviders } = require('../dist/runtime/hdsi/modelPool')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { createFamilaServer } = require('../dist/server')
async function main() {
  const { core } = loadRuntimeConfig()
  assert.equal(process.env.FAMILA_DB_ENV, 'test')
  assert.notEqual(process.env.NODE_ENV, 'production')
  const modelPool = resolveModelPoolProviders(core.model).filter(
    (p) => p.kind === 'google' && p.model === 'gemini-4-hydrogen'
  )
  assert.ok(modelPool.length)
  const schema = 'memory_' + randomUUID().replaceAll('-', '')
  const dir = await mkdtemp(join(tmpdir(), 'famila-memory-'))
  process.env.FAMILA_MEDIA_ROOT = join(dir, 'media')
  process.env.FAMILA_MEMORY_AUTO = '0'
  process.env.FAMILA_TEST_PG_SLOW_LINK = '1'
  assert.equal(Number(process.env.FAMILA_DAILY_BUDGET_CNY ?? 5), 5, 'Run with the default daily budget')
  const db = await HdsiDatabase.postgres('test', console.error, { schema })
  let rt, app, other
  const start = (tenant = false) =>
    startHdsiRuntime(
      { ...core, dataDirectory: tenant ? join(dir, 'tester-data') : dir },
      {
        databaseSchema: tenant ? schema + '_t' : schema,
        mediaUserId: tenant ? 'tester-01' : 'yz',
        databaseStage: 'test',
        mode: 'native',
        evaluation: true,
        normalizedTransport: true,
        sceneActions: { tools: [] },
        userPortrait: false,
        modelPool
      }
    )
  const log = []
  let expectedImage
  const trace = () => {
    const pool = rt.getModelPool(),
      request = pool.request.bind(pool)
    pool.request = async (body, options) => {
      const result = await request(body, options)
      const msg = result.payload.choices?.[0]?.message
      if (options?.scope === 'memory') console.log('extraction', msg?.content?.length, 'characters')
      const part = body.messages.find((m) => m.role === 'user')?.content
      let context
      try {
        context = JSON.parse(typeof part === 'string' ? part : part.find((p) => p.type === 'text').text)
      } catch {}
      if (context?.authoringWindow) {
        assert.ok(!body.tools?.some((t) => t.function.name === 'save_cognition'))
        const episodes = context.relevantEstablishedEpisodes
        const tools = msg?.tool_calls?.map((c) => c.function.name) ?? []
        const pixels = JSON.stringify(body.messages).includes('data:image/webp')
        const view = msg?.tool_calls?.find((c) => c.function.name === 'view_memory_image')
        const ref = view && JSON.parse(view.function.arguments).assetId
        const exactImage =
          expectedImage &&
          body.messages.some(
            (m) => Array.isArray(m.content) && m.content.some((p) => p.image_url?.url === expectedImage)
          )
        log.push({ episodes, tools, pixels, ref, exactImage })
        console.log(
          'recall',
          episodes?.cognition?.map((x) => x.title),
          tools,
          pixels
        )
        assert.ok(!body.messages.some((m) => m.role === 'system' && /memimg_[a-f0-9]{32}/.test(m.content)))
      }
      return result
    }
  }
  async function ask(text, attachments) {
    let answer = ''
    log.length = 0
    await rt.sendEvent(
      {
        id: randomUUID(),
        type: 'user_message',
        source: 'user',
        payload: { text, ...(attachments ? { attachments } : {}) }
      },
      (c) => {
        if (c.type === 'text_delta') answer += c.content
      }
    )
    console.log('reply', answer.slice(0, 160))
    return answer
  }
  async function reflect(database = db) {
    // A delivered scene may still have HDSI maintenance in flight over the test tunnel.
    const deadline = Date.now() + 240000
    while (Date.now() < deadline) {
      try {
        return await rt.memory.run(true)
      } catch (e) {
        if (e.statusCode !== 409) {
          console.log(await database.all('SELECT last_error FROM famila_memory_cursors'))
          throw e
        }
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    throw Error('HDSI still busy after 240 seconds; no concurrent reflection was started')
  }
  try {
    assert.equal((await db.all('SELECT current_database() AS n'))[0].n, 'famila_test')
    console.log('famila_test', schema, dir)
    rt = await start()
    console.log('HDSI ready')
    trace()
    const png = await sharp(
      Buffer.from(`<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg">
    <rect width="512" height="512" fill="white"/><ellipse cx="256" cy="260" rx="164" ry="204" fill="#b7c3d0"/>
    <circle cx="256" cy="272" r="137" fill="#ffe3ce"/><path d="M108 225 Q245 0 406 225 L290 174 L245 240 L220 180 Z" fill="#b7c3d0"/>
    <g fill="#1862ed"><circle cx="200" cy="271" r="22"/><circle cx="312" cy="271" r="22"/></g>
    <path d="M222 340 Q256 370 290 340" stroke="black" fill="none" stroke-width="8"/>
    <rect x="400" width="105" y="7" height="105" fill="#f00000"/></svg>`)
    )
      .png()
      .toBuffer()
    await ask(
      '我正在做一个2.5D搜打撤游戏，叫雾港。这两张是同一位我画的角色塔利娅（Talia），她是银发蓝眼的女孩，也是雾港第一个定下的角色。',
      [await rt.media.upload(png), await rt.media.upload(png)]
    )
    await ask('我最早给你画的形象只是起点。以后让你自己决定模样，按照你自己的审美慢慢成长。')
    console.log('processed', await reflect())
    const rows = await db.all('SELECT * FROM famila_cognition WHERE latest=1')
    for (const kind of ['人物', '项目', '成长'])
      assert.ok(
        rows.some((r) => r.kind === kind),
        kind
      )
    assert.ok(
      !(await db.all('SELECT content FROM interlude_script_entry')).some((r) =>
        /memimg_|data:image|sourceEntryIds/.test(r.content)
      )
    )
    const summaries = rows.filter((r) => r.kind !== '关系').map((r) => r.summary)
    console.log('Owner summaries', JSON.stringify(summaries))
    assert.match(summaries.join(' '), /YZ/i)
    assert.doesNotMatch(summaries.join(' '), /用户|客户表示/)
    const [person] = rows.filter((r) => r.kind === '人物')
    const [growth] = rows.filter((r) => r.kind === '成长')
    const files = await db.all('SELECT id FROM famila_memory_assets')
    assert.equal(files.length, 1)
    assert.equal((await readdir(join(dir, 'media/memories/yz'))).length, 2)
    const vectors = await db.all("SELECT * FROM famila_cognition_embeddings WHERE model='gemini-embedding-001'")
    assert.ok(vectors.length >= 3 && vectors.every((r) => JSON.parse(r.vector_json).length === 768))
    await rt.close()
    rt = undefined
    rt = await start()
    trace()
    await rt.evaluate('restrict-context')
    await db.run("UPDATE chat_media SET status='expired',expires=0")
    for (const r of await db.all('SELECT id FROM chat_media'))
      await assert.rejects(rt.media.read(r.id), { statusCode: 410 })
    const memory = rt.memory.store
    const original = await memory.assets.read(files[0].id)
    expectedImage = 'data:image/webp;base64,' + original.toString('base64')
    assert.deepEqual(await memory.assets.readForScene(files[0].id.slice(0, -6)), original)
    await assert.rejects(memory.assets.read(files[0].id.slice(0, -6)), { statusCode: 404 })
    console.log('Verified six-character truncation and strict HTTP storage reads.')
    assert.equal((await memory.get(person.id)).assets[0].id, files[0].id)
    for (const [text, kind] of [
      ['之前那个银发蓝眼的女孩', '人物'],
      ['我想继续做那个游戏', '项目'],
      ['我最早给你画的形象', '成长'],
      ['中午吃啥', null]
    ]) {
      const recalled = await memory.recall(text)
      const hits = await memory.recall(
        text,
        rows.map((r) => r.summary)
      )
      console.log(
        text,
        recalled.map((r) => r.title),
        'after fact dedup',
        hits.map((r) => r.title)
      )
      if (kind)
        assert.ok(
          recalled.some((r) => r.kind === kind),
          kind
        )
      else assert.equal(hits.length + recalled.length, 0)
      assert.ok(hits.every((r) => !r.summary))
    }
    const recheck = async (prompt, color, shape) => {
      const answer = await ask(prompt)
      const cues = log[0].episodes.cognition
      assert.ok(cues.some((r) => r.title === person.title && /^refpic_\d{3}$/.test(r.assetId)))
      assert.doesNotMatch(JSON.stringify(cues), /memimg_|"id":|"basis":|"state":|c_[a-f0-9]{20}/)
      console.log('Cues', JSON.stringify(cues))
      assert.ok(!JSON.stringify(log[0].episodes.recentScript ?? []).includes('第一个定下的角色'))
      const viewIndex = log.findIndex((l) => l.tools.includes('view_memory_image'))
      assert.ok(
        viewIndex >= 0 && !log[0].pixels && log.slice(viewIndex + 1).some((l) => l.exactImage),
        'Missing exact archived pixels after tool call'
      )
      assert.match(log[viewIndex].ref, /^refpic_[0-9]{3}$/)
      assert.match(answer, color)
      assert.match(answer, shape)
      assert.doesNotMatch(answer, /refpic_|memimg_|\/api\/memory\/images/i)
      const [scene] = await db.all(
        "SELECT id,content FROM interlude_script_entry WHERE kind='script' ORDER BY id DESC LIMIT 1"
      )
      assert.ok(scene?.content)
      console.log('Reopen scene', scene.id, JSON.stringify(scene.content))
      assert.doesNotMatch(
        scene.content + answer,
        /refpic_|memimg_|img_[a-f0-9]{32}|c_[a-f0-9]{20}|记忆档案|记忆库界面|认知库|档案界面|调取记录|view_memory_image|recall_cognition/i
      )
      console.log('Reopen OK', log[viewIndex].ref)
    }
    await recheck(
      '之前那个银发蓝眼的女孩，请翻出以前留的那张画再看看，图片右上角有什么颜色的什么形状？',
      /红/,
      /方|矩形/
    )
    await ask('中午吃啥')
    assert.ok(!log[0].episodes.cognition?.length && log.every((l) => !l.pixels))
    const before = await memory.get(person.id)
    const correction = '塔利娅是雾港首位定稿角色，代号为北辰。'
    await memory.manage('correct', person.id, before.version, correction)
    const corrected = await memory.get(person.id)
    assert.equal(corrected.details.appearance, before.details.appearance)
    assert.ok(corrected.history.length)
    let prior = corrected
    const updates = []
    for (const [line, marker] of [
      ['塔利娅的新设定确定了，她是雾港的灯塔守望员。', '守望员'],
      ['你能记住塔利娅的另一个新设定吗？她的随身装备是黄铜罗盘。', '罗盘']
    ]) {
      await ask(line)
      assert.ok(log.every((l) => !l.pixels))
      await reflect()
      const next = await memory.get(person.id)
      updates.push(marker)
      console.log('Revisions', prior.version, '->', next.version, 'observed updates', next.details.updates)
      assert.ok(next.version > prior.version)
      assert.equal(next.summary, correction)
      assert.equal(next.details.ownerFact, correction)
      for (const word of updates)
        assert.ok(
          next.details.updates.some((text) => text.includes(word)),
          'Missing ' + word
        )
      assert.ok(next.history.some((r) => r.version === prior.version))
      assert.equal(next.assets[0].id, files[0].id)
      assert.equal(next.details.appearance, before.details.appearance)
      assert.equal(
        (
          await db.all(
            'SELECT dim FROM famila_cognition_embeddings WHERE cognition_id=? AND version=?',
            person.id,
            next.version
          )
        )[0]?.dim,
        768
      )
      prior = next
    }
    const cue = (await memory.recall('塔利娅')).find((r) => r.id === person.id)
    assert.match(cue.summary, /北辰/)
    assert.match(cue.update, /罗盘/)
    await recheck('请现在翻出之前留着的塔利娅那张画，仔细看原图，眼睛是什么颜色和形状？请简短回答。', /蓝/, /圆/)
    await recheck('再看一次之前留的塔利娅那张原图，核对右上角的标记，告诉我颜色和形状。', /红/, /方|矩形/)
    assert.ok(
      !(await db.all('SELECT content FROM interlude_script_entry')).some((r) =>
        /refpic_|memimg_|data:image|\/api\/memory\/images/.test(r.content)
      )
    )
    await reflect()
    await memory.manage('delete', growth.id, (await memory.get(growth.id)).version)
    assert.ok((await db.all('SELECT id FROM famila_memory_tombstones WHERE id=?', growth.id)).length)
    await db.run('UPDATE famila_memory_cursors SET last_entry_id=0')
    await reflect()
    assert.equal((await db.all("SELECT id FROM famila_cognition WHERE latest=1 AND kind='成长'")).length, 0)
    const replayed = await memory.get(person.id)
    assert.equal(replayed.summary, correction)
    assert.deepEqual(replayed.details.updates, prior.details.updates)
    console.log('Replay OK: deletion retained, correction and both updates persisted')
    async function ledger(database, label) {
      const entries = await database.all(
        "SELECT model, input_tokens, state, charged_micro FROM famila_usage WHERE scope='embeddings' ORDER BY created"
      )
      const charges = entries.map((r) => Number(r.charged_micro))
      const total = charges.reduce((a, b) => a + b, 0)
      const daily = await database.all('SELECT day_key, SUM(charged_micro) AS used FROM famila_usage GROUP BY day_key')
      console.log(
        label,
        'ledger',
        JSON.stringify({
          charges,
          total,
          errors: entries.filter((r) => r.state !== 'ok'),
          missing: entries.filter((r) => r.input_tokens == null).length,
          daily
        })
      )
      assert.ok(entries.length && entries.every((r) => r.model === 'gemini-embedding-001' && r.state === 'ok'))
      assert.ok(charges.every((n) => n > 0) && total < 100000)
      assert.ok(daily.every((d) => Number(d.used) < 5000000))
    }
    await ledger(db, 'Owner')
    other = await HdsiDatabase.postgres('test', console.error, { schema: schema + '_t' })
    const { CognitionStore } = require('../dist/runtime/hdsi/cognition')
    const { MemoryAssets } = require('../dist/runtime/hdsi/memoryAssets')
    const { MediaStore } = require('../dist/runtime/hdsi/mediaStore')
    const media = new MediaStore(other, join(dir, 'tester'), false, true)
    await media.initialize()
    try {
      const store = new CognitionStore(other, new MemoryAssets(other, media, join(dir, 'permanent-tester'), false))
      await store.initialize()
      const tester = await store.write(
        { 类型: '项目', 标题: '远端测试' + schema, 摘要: '独立记录', 依据: '个人理解' },
        randomUUID()
      )
      const upload = await media.upload(png)
      await other.run('UPDATE chat_media SET message_id=? WHERE id=?', randomUUID(), upload.mediaId)
      const pic = await store.assets.archive(upload.mediaId, '独立图片', tester.id)
      await assert.rejects(store.assets.readForScene(files[0].id.slice(0, -6)), { statusCode: 404 })
      await assert.rejects(memory.assets.readForScene(pic.slice(0, -6)), { statusCode: 404 })
      app = createFamilaServer({
        drain: async () => {},
        close: async () => {},
        getStatus: () => ({ accepting: true }),
        resolveRuntime: async (i) => (i.role === 'owner' ? rt : { memory: { store } })
      })
      for (const [role, id, asset] of [
        ['tester', person.id, files[0].id],
        ['owner', tester.id, pic]
      ]) {
        const headers = { 'x-famila-role': role, 'x-famila-user': role === 'tester' ? 'tester-01' : 'yz' }
        const own = role === 'tester' ? [tester.id, pic] : [person.id, files[0].id]
        for (const path of [own[0], 'images/' + own[1]])
          assert.equal((await app.inject({ url: '/api/memory/' + path, headers })).statusCode, 200)
        for (const path of [id, 'images/' + asset])
          assert.equal((await app.inject({ url: '/api/memory/' + path, headers })).statusCode, 404)
        if (role === 'tester')
          assert.equal(
            (await app.inject({ url: '/api/memory', method: 'POST', headers, payload: { action: 'reflect' } }))
              .statusCode,
            403
          )
      }
    } finally {
      media.close()
    }
    await app.close()
    app = undefined
    await rt.close()
    rt = undefined
    console.log('Starting isolated tester after owner shutdown')
    rt = await start(true)
    trace()
    await ask('请记住，我正在独立开发一款名叫《海风邮局》的海岛送信游戏，第一座岛叫月牙岛。')
    await reflect(other)
    const testerRows = await other.all(
      "SELECT title, summary FROM famila_cognition WHERE latest=1 AND kind<>'关系' AND request LIKE 'entry:%'"
    )
    console.log('Tester summaries', JSON.stringify(testerRows))
    const project = testerRows.find(r => /海风邮局/.test(r.title + r.summary))
    assert.ok(project, 'Project name missing from both title and summary')
    assert.match(project.summary, /对方/)
    assert.match(JSON.stringify(testerRows), /月牙岛/)
    assert.doesNotMatch(JSON.stringify(testerRows), /YZ|用户|塔利娅|雾港/i)
    await ledger(other, 'Tester')
    console.log('All memory assertions completed.')
  } finally {
    const closed = await Promise.allSettled([app?.close(), rt?.close(), other?.close(), db.close()])
    for (const result of closed) if (result.status === 'rejected') throw result.reason
  }
}
main()
  .then(() => console.log('PASS: Google vision, embeddings, replay, tenant boundaries and cleanup'))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
