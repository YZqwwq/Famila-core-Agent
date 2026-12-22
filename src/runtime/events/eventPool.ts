import { createHash, randomUUID } from 'node:crypto'
import type { HdsiDatabase, Query } from '../hdsi/hdsiDatabase'
import type { EventInput, EventBatch, StoredEvent, JsonValue } from './types'

export const eventStorageId = (id: string) => 'famila-' + createHash('sha256').update(id).digest('hex').slice(0, 40)

function canonical(value: JsonValue): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  throw new Error('Event payload must be JSON data.')
}

export function normalizeEvent(input: EventInput, now: number): StoredEvent {
  if (!input || typeof input.id !== 'string' || !input.id.trim() || input.id.length > 128) throw new Error('Invalid event id.')
  if (!['user_message', 'tool_result', 'agent_result'].includes(input.type)) throw new Error('Invalid event type.')
  if (typeof input.source !== 'string' || !input.source.trim() || input.source.length > 200) throw new Error('Invalid event source.')
  if (input.correlationId !== undefined && (typeof input.correlationId !== 'string' || !input.correlationId.trim() || input.correlationId.length > 128)) throw new Error('Invalid correlation id.')
  const encoded = canonical(input.payload)
  if (encoded.length > 64000) throw new Error('Event payload is too large.')
  if (input.type === 'user_message' && (input.payload === null || typeof input.payload !== 'object' || Array.isArray(input.payload)
    || typeof input.payload.text !== 'string' || !input.payload.text.trim())) throw new Error('User event requires payload.text.')
  const occurred = input.occurredAt === undefined ? now : Date.parse(input.occurredAt)
  if (!Number.isFinite(occurred)) throw new Error('Invalid event time.')
  const eventId = input.id.trim()
  return { id: eventStorageId(eventId), eventId, type: input.type, source: input.source.trim(), payload: JSON.parse(encoded),
    occurredAt: new Date(occurred).toISOString(), receivedAt: now, correlationId: input.correlationId, status: 'queued' }
}

const fromRow = (row: any): StoredEvent => ({ id: row.id, eventId: row.client_id, type: row.kind ?? 'user_message',
  ...(row.receipt_retries ? {receiptRetries:Number(row.receipt_retries)}:{}),
  source: row.source ?? 'user', payload: row.payload == null ? { text: row.text } : JSON.parse(row.payload),
  occurredAt: new Date(row.occurred ?? row.created).toISOString(), receivedAt: row.created,
  correlationId: row.correlation_id ?? undefined, batchId: row.batch_id ?? undefined, status: row.status })

/** A durable transport pool. HDSI alone owns scene writing and memory. */
export class EventPool {
  constructor(private readonly db: HdsiDatabase, readonly windowMs = 200, readonly maxEvents = 64) {
    if (!Number.isInteger(windowMs) || windowMs < 0 || windowMs > 5000) throw new Error('Event batch window must be 0..5000 ms.')
  }

  async initialize(postgres: boolean) {
    const columns = postgres
      ? await this.db.all("SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='inbox'")
      : await this.db.all('PRAGMA table_info(inbox)')
    for (const [name, type] of Object.entries({ kind: "TEXT NOT NULL DEFAULT 'user_message'", source: "TEXT NOT NULL DEFAULT 'user'",
      payload: 'TEXT', occurred: 'DOUBLE PRECISION', correlation_id: 'TEXT', batch_id: 'TEXT', receipt_retries: 'INTEGER NOT NULL DEFAULT 0' })) {
      if (!columns.some(c => c.name === name)) await this.db.run('ALTER TABLE inbox ADD COLUMN ' + name + ' ' + type)
    }
    const outColumns = postgres
      ? await this.db.all("SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='outbox'")
      : await this.db.all('PRAGMA table_info(outbox)')
    if (!outColumns.some(c => c.name === 'batch_id')) await this.db.run('ALTER TABLE outbox ADD COLUMN batch_id TEXT')
    if (!outColumns.some(c => c.name === 'meta')) await this.db.run('ALTER TABLE outbox ADD COLUMN meta TEXT')
    await this.db.run('CREATE TABLE IF NOT EXISTS event_batches (id TEXT PRIMARY KEY, event_ids TEXT NOT NULL, anchor_id TEXT NOT NULL, status TEXT NOT NULL, created DOUBLE PRECISION NOT NULL, completed DOUBLE PRECISION, error TEXT)')
    await this.db.run('CREATE INDEX IF NOT EXISTS inbox_event_queue ON inbox(status,created)')
    await this.db.run("UPDATE inbox SET status='queued' WHERE status='processing' AND batch_id IS NULL")
  }

  async enqueue(inputs: EventInput[], now = Date.now()): Promise<StoredEvent[]> {
    return this.db.transaction(query => this.enqueueInTransaction(query, inputs, now))
  }

  async enqueueInTransaction(query: Query, inputs: EventInput[], now: number): Promise<StoredEvent[]> {
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > this.maxEvents) throw new Error('An admission must contain 1..64 events.')
    const events = inputs.map(input => normalizeEvent(input, now))
    const count = (await query("SELECT count(*) AS n FROM inbox WHERE status IN ('queued','processing','delivered')")).rows[0].n
    const output: StoredEvent[] = []
    let added = 0
    for (const event of events) {
      const old = (await query('SELECT * FROM inbox WHERE id=?', event.id)).rows[0]
      if (old) {
        const stored = fromRow(old)
        if (stored.type !== event.type || stored.source !== event.source || canonical(stored.payload) !== canonical(event.payload)
          || stored.correlationId !== event.correlationId) throw new Error('Event id already belongs to different content.')
        if (stored.status === 'failed') throw new Error('Previous event group failed. Use a new event id.')
        output.push(stored)
        continue
      }
      if (Number(count) + ++added > this.maxEvents) throw new Error('HDSI input queue is full.')
      const text = event.type === 'user_message' ? (event.payload as { text: string }).text : canonical(event.payload)
      await query("INSERT INTO inbox (id,client_id,text,status,created,kind,source,payload,occurred,correlation_id) VALUES (?,?,?,'queued',?,?,?,?,?,?)",
        event.id, event.eventId, text, now, event.type, event.source, canonical(event.payload), Date.parse(event.occurredAt), event.correlationId ?? null)
      output.push(event)
    }
    return output
  }

  async next(now = Date.now()): Promise<{ delay?: number; batch?: EventBatch }> {
    return this.db.transaction(async query => {
      const active = (await query("SELECT * FROM event_batches WHERE status='processing' ORDER BY created,id LIMIT 1")).rows[0]
      if (active) {
        const ids: string[] = JSON.parse(active.event_ids)
        const events: StoredEvent[] = []
        for (const id of ids) events.push(fromRow((await query('SELECT * FROM inbox WHERE id=?', id)).rows[0]))
        return { batch: { id: active.id, events, anchorId: active.anchor_id, recovering: true } }
      }
      const first = (await query("SELECT * FROM inbox WHERE status='queued' ORDER BY created,rowid LIMIT 1")).rows[0]
      if (!first) return {}
      const cutoff = first.created + this.windowMs
      if (cutoff > now) return { delay: cutoff - now }
      const candidates = (await query("SELECT * FROM inbox WHERE status='queued' AND created<=? ORDER BY created,rowid LIMIT 64", cutoff)).rows
      const rows: any[] = []
      let characters = 0
      for (const row of candidates) {
        characters += (row.payload ?? row.text).length
        if (rows.length && characters > 128000) break
        rows.push(row)
      }
      const events = rows.map(fromRow)
      const id = 'event-batch-' + randomUUID()
      let anchorId = events.filter(e => e.type === 'user_message').at(-1)?.id ?? events[0].id
      if (!events.some(e => e.type === 'user_message')) {
        const correlation = events.find(e => e.correlationId)?.correlationId
        if (correlation) {
          const original = (await query('SELECT id FROM inbox WHERE client_id=?', correlation)).rows[0]
          if (original) anchorId = original.id
        }
      }
      await query("INSERT INTO event_batches(id,event_ids,anchor_id,status,created) VALUES (?,?,?,'processing',?)", id, JSON.stringify(events.map(e => e.id)), anchorId, now)
      for (const event of events) {
        await query("UPDATE inbox SET status='processing',batch_id=? WHERE id=?", id, event.id)
        event.status = 'processing'; event.batchId = id
      }
      return { batch: { id, events, anchorId, recovering: false } }
    })
  }

  async settleInTransaction(query: Query, batch: EventBatch, error?: string) {
    const status = error === undefined ? 'completed' : 'failed'
    for (const event of batch.events) await query('UPDATE inbox SET status=? WHERE id=?', status, event.id)
    await query('UPDATE event_batches SET status=?,completed=?,error=? WHERE id=?', status, Date.now(), error ?? null, batch.id)
  }

  async settle(batch: EventBatch, error?: string, onSettled?: (query: Query) => Promise<void>) {
    await this.db.transaction(async query => {
      await onSettled?.(query)
      await this.settleInTransaction(query, batch, error)
    })
  }

  /**
   * Requeue events from a failed batch (used for high-value non-user subagent receipts
   * so completed background work is not silently dropped when the main mind transiently fails).
   */
  async requeueBatch(batch: EventBatch, error: string) {
    await this.db.transaction(async query => {
      await query('UPDATE event_batches SET status=?,completed=?,error=? WHERE id=?', 'failed', Date.now(), error, batch.id)
      for (const event of batch.events) {
        await query("UPDATE inbox SET status='queued',batch_id=NULL,receipt_retries=receipt_retries+1 WHERE id=?", event.id)
      }
    })
  }

  /** Settle failed user events in a mixed batch while requeuing eligible non-user receipt events for independent retry. */
  async settlePartialRetry(batch: EventBatch, error: string, retryIds: Set<string>, onSettled?: (query: Query) => Promise<void>) {
    await this.db.transaction(async query => {
      await onSettled?.(query)
      for (const event of batch.events) {
        if (retryIds.has(event.id)) {
          await query("UPDATE inbox SET status='queued',batch_id=NULL,receipt_retries=receipt_retries+1 WHERE id=?", event.id)
        } else {
          await query("UPDATE inbox SET status='failed' WHERE id=?", event.id)
        }
      }
      await query('UPDATE event_batches SET status=?,completed=?,error=? WHERE id=?', 'failed', Date.now(), error, batch.id)
    })
  }

  async pendingIds() { return (await this.db.all("SELECT id FROM inbox WHERE status IN ('queued','processing') OR batch_id IN (SELECT id FROM event_batches WHERE status='processing') ORDER BY created,rowid")).map(r => r.id as string) }
  async snapshot() {
    return { events: (await this.db.all('SELECT * FROM inbox ORDER BY created,rowid')).map(fromRow),
      batches: await this.db.all('SELECT * FROM event_batches ORDER BY created,id') }
  }
}
