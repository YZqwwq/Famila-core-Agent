const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
const {
  CapabilityNoticeStore,
  loadCapabilityUpdates,
  KNOWN_CAPABILITY_KEYS,
  DEFAULT_CAPABILITY_UPDATES_PATH,
  DIST_CAPABILITY_UPDATES_PATH
} = require('../dist/runtime/hdsi/capabilityUpdates')

test('resources/capability-updates.json loads cleanly, syncs to dist, uses valid keys, and keeps tester-visible notices owner-agnostic', () => {
  const entries = loadCapabilityUpdates(DEFAULT_CAPABILITY_UPDATES_PATH)
  assert.ok(entries.length >= 2)
  assert.equal(existsSync(DIST_CAPABILITY_UPDATES_PATH), true, 'Expected build-hdsi.cjs to sync dist fallback copy')
  assert.equal(
    readFileSync(DIST_CAPABILITY_UPDATES_PATH, 'utf8'),
    readFileSync(DEFAULT_CAPABILITY_UPDATES_PATH, 'utf8')
  )
  assert.deepEqual(loadCapabilityUpdates(DIST_CAPABILITY_UPDATES_PATH), entries)
  for (const e of entries) {
    assert.ok(e.id && e.date && e.summary)
    assert.ok(KNOWN_CAPABILITY_KEYS.has(e.capabilityKey), `Unknown capabilityKey: ${e.capabilityKey}`)
    if (!e.ownerOnly) {
      assert.doesNotMatch(e.summary, /\bYZ\b/, `Non-owner update ${e.id} must not leak owner identity`)
    }
  }
})

test('CapabilityNoticeStore: filters by ownerOnly and enabled capabilities, persists last_seen_update_id, and supports deferred activation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'famila-cap-notice-'))
  const db = HdsiDatabase.sqlite(join(dir, 'test.sqlite'))
  const sampleEntries = [
    { id: 'u1-memory', date: '2026-12-18', capabilityKey: 'cognition', ownerOnly: false, summary: '已开启长期关键记忆。' },
    { id: 'u2-draw', date: '2026-12-20', capabilityKey: 'image_gen', ownerOnly: true, summary: 'YZ 为你接入了后台绘图能力。' },
    { id: 'u3-docs', date: '2026-12-21', capabilityKey: 'documents', ownerOnly: false, summary: '文档交付能力已更新。' }
  ]
  try {
    // Owner starts with cognition only (image_gen disabled, documents disabled)
    const enabled = new Set(['cognition'])
    const ownerStore = new CapabilityNoticeStore(db, true, () => enabled, { entries: sampleEntries })
    await ownerStore.initialize()

    const first = await ownerStore.pendingNotice()
    assert.ok(first)
    assert.deepEqual(first.ids, ['u1-memory'])
    assert.match(first.text, /长期关键记忆/)
    assert.doesNotMatch(first.text, /后台绘图/)

    await ownerStore.markSeen(first.ids)
    assert.equal(await ownerStore.pendingNotice(), null)
    const st1 = await ownerStore.status()
    assert.equal(st1.lastSeenUpdateId, 'u1-memory')
    assert.deepEqual(st1.seenIds, ['u1-memory'])

    // Later documents is enabled first (skipping u2-draw which is still off)
    enabled.add('documents')
    const second = await ownerStore.pendingNotice()
    assert.deepEqual(second?.ids, ['u3-docs'])
    await ownerStore.markSeen(second.ids)
    assert.equal((await ownerStore.status()).lastSeenUpdateId, 'u3-docs')

    // Even later, image_gen is finally turned on -> u2-draw still surfaces once!
    enabled.add('image_gen')
    const third = await ownerStore.pendingNotice()
    assert.deepEqual(third?.ids, ['u2-draw'])
    await ownerStore.markSeen(third.ids)
    assert.equal(await ownerStore.pendingNotice(), null)

    // Tester isolation: never sees ownerOnly entries even when image_gen is enabled
    const testerDb = HdsiDatabase.sqlite(join(dir, 'tester.sqlite'))
    try {
      const testerStore = new CapabilityNoticeStore(testerDb, false, () => new Set(['cognition', 'image_gen', 'documents']), { entries: sampleEntries })
      await testerStore.initialize()
      const testerNotice = await testerStore.pendingNotice()
      assert.deepEqual(testerNotice?.ids, ['u1-memory', 'u3-docs'])
      assert.doesNotMatch(testerNotice.text, /YZ/)
    } finally {
      await testerDb.close()
    }
  } finally {
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SceneGateway: injects capability notice once on user-message or self-awakening and only marks seen on successful turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'famila-cap-gw-'))
  const db = HdsiDatabase.sqlite(join(dir, 'test.sqlite'))

  const seenSystemPrompts = []
  let failNext = true
  const llmServer = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const sysText = (body.messages || []).filter(m => m.role === 'system').map(m => m.content).join('\n')
      seenSystemPrompts.push(sysText)
      if (failNext) {
        failNext = false
        res.writeHead(500, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end(JSON.stringify({ error: { message: 'transient upstream error' } }))
        return
      }
      const isAwake = sysText.includes('白昼独处自唤醒')
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify({
        id: 'chat-cap',
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              script: '她安静地留意到自己多了一项新能力。',
              interaction: isAwake
                ? { seen: false, reply: { mode: 'none' } }
                : { seen: true, reply: { mode: 'immediate', content: '嗯，知道了。' } }
            })
          }
        }]
      }))
    })
  })
  await new Promise(resolve => llmServer.listen(0, '127.0.0.1', resolve))
  const llmPort = llmServer.address().port

  let gateway
  try {
    const enabled = new Set(['cognition'])
    const entries = [
      { id: 'u1-memory', date: '2026-12-18', capabilityKey: 'cognition', ownerOnly: false, summary: '已获得长期关键记忆能力。' },
      { id: 'u2-draw', date: '2026-12-20', capabilityKey: 'image_gen', ownerOnly: true, summary: 'YZ 刚刚为你接入了后台绘图能力。' }
    ]
    const noticeStore = new CapabilityNoticeStore(db, true, () => enabled, { entries })
    await noticeStore.initialize()

    gateway = new SceneGateway(
      { baseURL: `http://127.0.0.1:${llmPort}/v1`, model: 'mock-chat', modelKey: 'k' },
      db,
      {
        tools: [],
        capabilityNotice: () => noticeStore.pendingNotice(),
        acknowledgeCapabilityNotice: ids => noticeStore.markSeen(ids)
      }
    )
    const gwInfo = await gateway.start()

    const callTurn = async (phase, batchEvents) => {
      const ctx = {
        authoringWindow: { phase },
        incomingEvent: {
          event: {
            content: '你好',
            batch: { id: 'b-' + Date.now() + Math.random(), events: batchEvents }
          }
        },
        ongoingThreads: { currentParticipant: { id: 'yz', lastUserMessageAt: Date.now() } }
      }
      return fetch(`${gwInfo.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gwInfo.modelKey}` },
        body: JSON.stringify({
          model: 'mock-chat',
          messages: [
            { role: 'system', content: 'You are writing a living stage script in JSON.' },
            { role: 'user', content: JSON.stringify(ctx) }
          ]
        })
      })
    }

    // Turn 1 fails upstream with HTTP 500 (gateway returns 502) -> notice injected, NOT marked seen
    const res1 = await callTurn('user-message', [{ type: 'user_message', id: 'm1', payload: { text: '你好' } }])
    assert.equal(res1.status, 502)
    assert.match(seenSystemPrompts[0], /近期能力更新（一次性提示）/)
    assert.equal((await noticeStore.status()).lastSeenUpdateId, '')

    // Turn 2 succeeds -> notice injected AND marked seen
    const res2 = await callTurn('user-message', [{ type: 'user_message', id: 'm2', payload: { text: '在吗' } }])
    assert.equal(res2.status, 200)
    assert.match(seenSystemPrompts[1], /已获得长期关键记忆能力/)
    assert.equal((await noticeStore.status()).lastSeenUpdateId, 'u1-memory')

    // Turn 3 succeeds -> NO capability notice injected (zero extra tokens)
    const res3 = await callTurn('user-message', [{ type: 'user_message', id: 'm3', payload: { text: '聊聊别的' } }])
    assert.equal(res3.status, 200)
    assert.doesNotMatch(seenSystemPrompts[2], /近期能力更新（一次性提示）/)

    // Enable image_gen -> first self-awakening turn receives u2-draw once and marks it seen
    enabled.add('image_gen')
    const res4 = await callTurn('intent-due', [{ type: 'tool_result', source: 'self_awakening', payload: { seedTopic: '午后发呆', canContact: false } }])
    assert.equal(res4.status, 200)
    assert.match(seenSystemPrompts[3], /后台绘图能力/)
    assert.equal((await noticeStore.status()).lastSeenUpdateId, 'u2-draw')

    // Next self-awakening turn does NOT repeat u2-draw
    const res5 = await callTurn('intent-due', [{ type: 'tool_result', source: 'self_awakening', payload: { seedTopic: '傍晚散步', canContact: false } }])
    assert.equal(res5.status, 200)
    assert.doesNotMatch(seenSystemPrompts[4], /近期能力更新（一次性提示）/)
  } finally {
    await gateway?.close()
    llmServer.closeAllConnections?.()
    llmServer.close()
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
