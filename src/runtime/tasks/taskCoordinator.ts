import { DocumentStore, type DocumentArtifact } from '../hdsi/documentStore'
import { createHash, randomUUID } from 'node:crypto'
import type { HdsiDatabase } from '../hdsi/hdsiDatabase'
import type { EventPool } from '../events/eventPool'

const transitions: Record<string, readonly string[]> = {
  queued: ['running', 'cancelled'],
  running: ['running', 'waiting_confirmation', 'completed', 'failed', 'cancelled'],
  waiting_confirmation: ['running', 'cancelled', 'failed'],
}
export interface TaskInput { id: string; requestId: string; instruction: string }
export interface TaskUpdate { revision: number; status: string; summary: string }

export function taskEventId(id: string, revision: number) {
  return 'task-' + createHash('sha256').update(id).digest('hex') + '-' + revision
}

function problem(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode })
}

export class TaskCoordinator {
  constructor(
    private db: HdsiDatabase,
    private pool: EventPool,
    private wake: (id: string) => void,
    private onTaskTerminal?: (info: { id: string; status: string; instruction: string; summary: string }) => void
  ) {}

  async initialize() {
    await this.db.run('CREATE TABLE IF NOT EXISTS background_tasks (id TEXT PRIMARY KEY, request_id TEXT NOT NULL, instruction TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL)')
    await this.db.run('CREATE TABLE IF NOT EXISTS background_task_updates (task_id TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL, created DOUBLE PRECISION NOT NULL, PRIMARY KEY(task_id,revision))')
  }

  async create(input: TaskInput, search = false) {
    return this.db.transaction(async query => {
      await query("INSERT INTO background_tasks VALUES (?,?,?,0,'queued','') ON CONFLICT(id) DO NOTHING", input.id, input.requestId, input.instruction)
      const row = (await query('SELECT * FROM background_tasks WHERE id=?', input.id)).rows[0]
      if (row.request_id !== input.requestId || row.instruction !== input.instruction) throw problem(409, 'Task id already in use')
      if (search) await query('INSERT INTO background_searches (id,query_text) VALUES (?,?) ON CONFLICT(id) DO NOTHING', input.id, input.instruction)
      return row
    })
  }

  async get(id: string) {
    const [row] = await this.db.all('SELECT * FROM background_tasks WHERE id=?', id)
    if (!row) throw problem(404, 'Unknown task')
    return row
  }

  async list(limit = 20) {
    const size = Math.max(1, Math.min(50, Math.floor(limit)))
    const rows = await this.db.all(`SELECT t.id, t.request_id AS "requestId", t.instruction, t.revision, t.status, t.summary,
      u.updated_at AS "updatedAt"
      FROM background_tasks t
      LEFT JOIN (SELECT task_id, MAX(created) AS updated_at FROM background_task_updates GROUP BY task_id) u ON u.task_id = t.id
      ORDER BY CASE WHEN t.status IN ('waiting_confirmation','running','queued') THEN 0 ELSE 1 END,
        COALESCE(u.updated_at, 0) DESC, t.id DESC
      LIMIT ?`, size)
    return rows.map((row: any) => ({
      id: row.id,
      requestId: row.requestId,
      instruction: row.instruction,
      revision: Number(row.revision),
      status: row.status,
      summary: row.summary,
      updatedAt: row.updatedAt != null ? Number(row.updatedAt) : null,
    }))
  }

  async update(id: string, input: TaskUpdate, searchQuery?: string, options?: { emitEvent?: boolean; documents?: DocumentArtifact[] }) {
    const emitEvent = options?.emitEvent !== false
    const result = await this.db.transaction(async query => {
      const row = (await query('SELECT * FROM background_tasks WHERE id=?', id)).rows[0]
      if (!row) throw problem(404, 'Unknown task')
      if (options?.documents) {
        if (input.status !== 'completed') throw Error('Unexpected document receipt')
        const cards = await DocumentStore.receive(query,id,input.summary,options.documents)
        input = { ...input, summary: JSON.stringify({ documents: cards }) }
      }
      if (input.revision !== row.revision) {
        const old = (await query('SELECT status,summary FROM background_task_updates WHERE task_id=? AND revision=?', id, input.revision + 1)).rows[0]
        if (old?.status === input.status && old.summary === input.summary) return { row }
        throw problem(409, 'Stale task revision')
      }
      if (!transitions[row.status]?.includes(input.status)) throw problem(409, 'Invalid task transition')
      if (searchQuery !== undefined) await query('UPDATE background_searches SET query_text=? WHERE id=?', searchQuery, id)
      const revision = row.revision + 1
      const now = Date.now()
      await query('INSERT INTO background_task_updates VALUES (?,?,?,?,?)', id, revision, input.status, input.summary, now)
      await query('UPDATE background_tasks SET revision=?,status=?,summary=? WHERE id=?', revision, input.status, input.summary, id)
      const [event] = emitEvent
        ? await this.pool.enqueueInTransaction(query, [{ id: taskEventId(id, revision),
            type: 'agent_result', source: 'background_tasks', correlationId: row.request_id,
            payload: { taskId: id, revision, status: input.status, summary: input.summary } }], now)
        : [undefined]
      return { row: { ...row, revision, status: input.status, summary: input.summary }, event }
    })
    if (result.event) this.wake(result.event.id)
    if (['failed', 'cancelled'].includes(input.status)) {
      try { this.onTaskTerminal?.({ id, status: input.status, instruction: String(result.row.instruction ?? ''), summary: input.summary }) } catch {}
    }
    return result.row
  }

  /**
   * Re-emit a terminal task's result as a fresh agent_result event so the main mind can read and report it
   * if the original receipt batch failed.
   */
  async reannounce(id: string) {
    const row = await this.get(id)
    if (!['completed', 'failed', 'cancelled'].includes(String(row.status))) {
      throw problem(409, 'Only finished tasks can be re-announced.')
    }
    const now = Date.now()
    const eventId = `task-reannounce-${randomUUID().slice(0, 12)}`
    const [event] = await this.pool.enqueue([{
      id: eventId,
      type: 'agent_result',
      source: 'background_tasks',
      correlationId: row.request_id,
      payload: {
        taskId: row.id,
        revision: Number(row.revision),
        status: row.status,
        summary: row.summary,
        reannounced: true,
      }
    }], now)
    if (event) this.wake(event.id)
    return { taskId: row.id, eventId, status: row.status }
  }
}
