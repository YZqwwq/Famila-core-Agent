const { test } = require('node:test')
const assert = require('node:assert/strict')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { EventPool } = require('../dist/runtime/events/eventPool')

test('event pool fixes time-window membership, keeps an in-flight batch, and resumes its original group', async () => {
  const db = HdsiDatabase.sqlite(':memory:')
  try {
    await db.run('CREATE TABLE inbox(id TEXT PRIMARY KEY,client_id TEXT UNIQUE,text TEXT NOT NULL,status TEXT NOT NULL,created DOUBLE PRECISION NOT NULL)')
    await db.run('CREATE TABLE outbox(key TEXT PRIMARY KEY,inbox_id TEXT,content TEXT,created DOUBLE PRECISION)')
    let pool = new EventPool(db, 200)
    await pool.initialize(false)
    const event = (id, type = 'tool_result') => ({ id, type, source: 'fixture', payload: type === 'user_message' ? { text: id } : { result: id } })
    await pool.enqueue([event('tool'), event('user', 'user_message')], 1000)
    await pool.enqueue([event('agent', 'agent_result')], 1100)
    assert.deepEqual(await pool.next(1150), { delay: 50 })
    const first = (await pool.next(1200)).batch
    assert.deepEqual(first.events.map(e => e.eventId), ['tool', 'user', 'agent'])
    await pool.enqueue([event('later')], 1300)
    pool = new EventPool(db, 200)
    await pool.initialize(false)
    const recovered = (await pool.next(2000)).batch
    assert.equal(recovered.id, first.id)
    assert.equal(recovered.recovering, true)
    assert.deepEqual(recovered.events.map(e => e.eventId), ['tool', 'user', 'agent'])
    await pool.settle(recovered)
    const next = (await pool.next(2000)).batch
    assert.deepEqual(next.events.map(e => e.eventId), ['later'])
    await pool.settle(next)
    assert.deepEqual(await pool.next(3000), {})
  } finally { await db.close() }
})

test('event admission is atomic and retries preserve data rather than duplicate or overwrite it', async () => {
  const db = HdsiDatabase.sqlite(':memory:')
  try {
    await db.run('CREATE TABLE inbox(id TEXT PRIMARY KEY,client_id TEXT UNIQUE,text TEXT NOT NULL,status TEXT NOT NULL,created DOUBLE PRECISION NOT NULL)')
    await db.run('CREATE TABLE outbox(key TEXT PRIMARY KEY,inbox_id TEXT,content TEXT,created DOUBLE PRECISION)')
    const pool = new EventPool(db, 0)
    await pool.initialize(false)
    const original = { id: 'a', type: 'agent_result', source: 'research', payload: { x: 1, y: 2 } }
    await pool.enqueue([original], 1000)
    await pool.enqueue([{ ...original, payload: { y: 2, x: 1 } }], 2000)
    await assert.rejects(pool.enqueue([{ id: 'b', type: 'tool_result', source: 'tool', payload: 'ok' }, { ...original, payload: { x: 3 } }]), /different content/)
    const snapshot = await pool.snapshot()
    assert.equal(snapshot.events.length, 1)
    assert.equal(snapshot.events[0].receivedAt, 1000)
    const batch = (await pool.next(3000)).batch
    await pool.settle(batch, 'fixture failure')
    assert.equal((await pool.snapshot()).events[0].status, 'failed')
    await assert.rejects(pool.enqueue([{ id: 'new', type: 'tool_result', source: 'tool', payload: 'ok' }, original]), /Previous event group failed/)
    assert.equal((await pool.snapshot()).events.length, 1)
    assert.deepEqual(await pool.next(4000), {})
  } finally { await db.close() }
})
