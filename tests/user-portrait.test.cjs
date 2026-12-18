const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')

const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { ModelProviderPool } = require('../dist/runtime/hdsi/modelPool')
const { UserPortraitManager, DEFAULT_PORTRAIT_MIN_TURNS, DEFAULT_PORTRAIT_MIN_INTERVAL_MS } = require('../dist/runtime/hdsi/userPortrait')
const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')

async function insertUserTurns(db, startIdx, count, baseTime) {
  for (let i = 0; i < count; i++) {
    const n = startIdx + i
    const id = `msg-${n}`
    const created = baseTime + i * 60_000
    await db.run(
      "INSERT INTO inbox (id, client_id, text, status, created, kind, source) VALUES (?,?,?,'completed',?,'user_message','user')",
      id, `req-${n}`, `第 ${n} 轮消息：聊一下工作节奏和偏好`, created
    )
    await db.run(
      'INSERT INTO outbox (key, inbox_id, content, created) VALUES (?,?,?,?)',
      `out-${n}`, id, `第 ${n} 轮回复`, created + 2000
    )
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famila-portrait-test-'))
  const db = HdsiDatabase.sqlite(path.join(tmpDir, 'transport.sqlite'))
  try {
    await db.run("CREATE TABLE inbox (id TEXT PRIMARY KEY, client_id TEXT UNIQUE, text TEXT NOT NULL, status TEXT NOT NULL, created DOUBLE PRECISION NOT NULL, kind TEXT NOT NULL DEFAULT 'user_message', source TEXT NOT NULL DEFAULT 'user', batch_id TEXT)")
    await db.run('CREATE TABLE outbox (key TEXT PRIMARY KEY, inbox_id TEXT, content TEXT NOT NULL, created DOUBLE PRECISION NOT NULL, batch_id TEXT)')

    let clock = Date.parse('2026-12-08T10:00:00+08:00')
    let idle = true
    let llmCalls = 0
    const mockFetch = async (_url, init) => {
      llmCalls++
      const body = JSON.parse(init.body)
      assert.ok(body.messages[1].content.includes('近期对话记录'))
      return new Response(JSON.stringify({
        choices: [{
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              summary: `第 ${llmCalls} 次归纳：偏好直给结论、不爱客套，常在晚上讨论 AI 与投资。`,
              chatPreferences: ['偏好先给结论再展开', '反感空话套话'],
              livingHabits: ['晚间 21:00 后常在线聊天'],
              interestsAndFocus: ['AI Agent 架构', 'A股投研'],
              boundariesAndTaboos: ['不要用“等有空”敷衍']
            })
          }
        }]
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const pool = new ModelProviderPool([{
      id: 'gemini-primary',
      label: 'Google Gemini',
      kind: 'google',
      baseURL: 'https://gemini.mock/v1beta/openai',
      apiKey: 'mock-key',
      model: 'gemini-4-hydrogen',
      priority: 1,
      reasoningEffort: 'low'
    }], { fetch: mockFetch, now: () => clock })

    const manager = new UserPortraitManager(db, pool, {
      idleGraceMs: 120_000,
      now: () => clock,
      isIdle: () => idle,
      hasPoolColumns: true
    })
    assert.equal(manager.minTurns, DEFAULT_PORTRAIT_MIN_TURNS)
    assert.equal(manager.minIntervalMs, DEFAULT_PORTRAIT_MIN_INTERVAL_MS)
    await manager.initialize()

    // 1. 49 turns -> NOT eligible even when idle past grace window.
    await insertUserTurns(db, 1, 49, clock - 60 * 60_000)
    clock += 300_000
    assert.equal(await manager.maybeReflectOnIdle(), false)
    assert.equal(llmCalls, 0)
    assert.equal(manager.promptSection(), undefined)

    // 2. 50th turn arrives -> eligible by count, but blocked while busy or within idle grace window!
    await insertUserTurns(db, 50, 1, clock)
    manager.noteUserActivity()
    idle = false
    assert.equal(await manager.maybeReflectOnIdle(), false)
    idle = true
    // Only 30s after user activity (< 120s idleGraceMs) -> still waits!
    clock += 30_000
    assert.equal(await manager.maybeReflectOnIdle(), false)

    // After 120s idle grace window -> reflects automatically!
    clock += 100_000
    assert.equal(await manager.maybeReflectOnIdle(), true)
    assert.equal(llmCalls, 1)
    const status1 = await manager.getStatus()
    assert.equal(status1.hasContent, true)
    assert.equal(status1.meta.reflectionCount, 1)
    assert.equal(status1.meta.newTurnsSinceReflection, 0)
    assert.ok(manager.promptSection().includes('偏好先给结论再展开'))
    assert.ok(manager.promptSection().includes('晚间 21:00 后常在线聊天'))

    // 3. Next 50 turns arrive within 12 hours (< 24h) -> MUST NOT trigger yet!
    await insertUserTurns(db, 51, 50, clock + 10_000)
    clock += 12 * 3600_000
    assert.equal(await manager.maybeReflectOnIdle(), false)
    assert.equal(llmCalls, 1)

    // 4. Advance past 24 hours with >= 50 new turns while idle -> triggers reflection #2!
    clock += 13 * 3600_000
    assert.equal(await manager.maybeReflectOnIdle(), true)
    assert.equal(llmCalls, 2)
    const status2 = await manager.getStatus()
    assert.equal(status2.meta.reflectionCount, 2)
    assert.equal(status2.meta.totalUserTurns, 100)
    assert.equal(status2.meta.newTurnsSinceReflection, 0)

    // 5. Advance another 30 hours with only 10 new turns (< 50) -> MUST NOT trigger!
    await insertUserTurns(db, 101, 10, clock + 10_000)
    clock += 30 * 3600_000
    assert.equal(await manager.maybeReflectOnIdle(), false)
    assert.equal(llmCalls, 2)

    // 6. Persists across restart + manual edit/clear works.
    const reloaded = new UserPortraitManager(db, pool, { now: () => clock, isIdle: () => true })
    await reloaded.initialize()
    assert.ok(reloaded.promptSection().includes('第 2 次归纳'))
    await reloaded.updatePortrait({ summary: '', chatPreferences: [], livingHabits: [], interestsAndFocus: [], boundariesAndTaboos: [] })
    assert.equal(reloaded.promptSection(), undefined)

    // 7. SceneGateway injects user portrait into the structured user data channel (never into system instructions).
    await reloaded.updatePortrait({ chatPreferences: ['说话简短直接'], livingHabits: ['习惯深夜复盘'] })
    const seenSystems = []
    const seenUsers = []
    const mockSrv = http.createServer(async (req, res) => {
      let raw = ''
      for await (const c of req) raw += c
      const body = JSON.parse(raw)
      seenSystems.push(body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n'))
      seenUsers.push(body.messages.filter(m => m.role === 'user').map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n'))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ script: '自然回了一句', interaction: { seen: true, reply: { mode: 'immediate', content: '好' } }, alter: 0 }) } }]
      }))
    })
    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve))
    const gwPool = new ModelProviderPool([{
      id: 'local', label: 'Local', kind: 'openai', baseURL: `http://127.0.0.1:${mockSrv.address().port}`, apiKey: 'k', model: 'm', priority: 1
    }])
    const gw = new SceneGateway({}, path.join(tmpDir, 'actions.sqlite'), { tools: [] }, undefined, undefined, undefined, gwPool, () => reloaded.promptSection())
    try {
      const conn = await gw.start()
      const res = await fetch(`${conn.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${conn.modelKey}` },
        body: JSON.stringify({
          model: 'm',
          messages: [
            { role: 'system', content: 'Write a living stage script in JSON.' },
            { role: 'user', content: JSON.stringify({ authoringWindow: { phase: 'user-message' }, incomingEvent: { event: { content: '晚上好' } } }) }
          ]
        })
      })
      assert.equal(res.status, 200)
      assert.equal(seenSystems[0].includes('说话简短直接'), false)
      assert.ok(seenUsers[0].includes('说话简短直接'))
      assert.ok(seenUsers[0].includes('习惯深夜复盘'))
    } finally {
      await gw.close()
      await new Promise(resolve => { mockSrv.closeAllConnections(); mockSrv.close(resolve) })
    }

    await manager.close()
    await reloaded.close()
    console.log('user-portrait.test.cjs: ALL 7 SUITES PASSED')
  } finally {
    await db.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
