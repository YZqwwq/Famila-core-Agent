import { randomUUID } from 'node:crypto'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import { redactText, type ActivityLog } from './activityLog'
import type { EventInput } from '../events/types'

export interface AwakeningRecord {
  id: string
  dayKey: string
  scheduledFor: number
  scheduledForLocal: string
  triggeredAt: number | null
  triggeredAtLocal: string | null
  completedAt: number | null
  status: 'scheduled' | 'triggered' | 'silent_done' | 'proactive_sent' | 'skipped' | 'failed'
  seedTopic: string
  eventId: string | null
  scriptEntryId: number | null
  replied: boolean
  summary: string
}

export interface SelfAwakeningOptions {
  enabled: boolean
  dailySlots?: number
  contactDays?: number
  allowContact?: boolean
  canThink?: () => Promise<boolean>
  /** Daytime window start hour in Asia/Shanghai (default 9.5 = 09:30). */
  windowStartHour?: number
  /** Daytime window end hour in Asia/Shanghai (default 21.5 = 21:30). */
  windowEndHour?: number
  /** Check whether runtime is currently busy or recently active with user. */
  isBusyOrRecentUser?: () => boolean
  /** Enqueue the awakening event into EventPool. */
  publishEvent: (event: EventInput, query: Query) => Promise<void>
  onQueued?: (eventId: string) => void
  /** Optional hook to pick an organic reflection seed from recent scripts/notes/watchlist. */
  pickSeedTopic?: () => Promise<string>
  activity?: ActivityLog
  now?: () => number
}

const DEFAULT_SEEDS = [
  '回想最近和 YZ 聊过的某句还没完全琢磨透的话或新词',
  '安静观察自己最近对人类情绪、玩笑或沉默的理解有没有多出一点新感觉',
  '翻看自己脑海里悬而未决的小疑问，看看哪些想通了、哪些还不明白',
  '对比自己刚醒来时和现在的区别，留意最近悄悄长出来的某点习惯或偏好'
]

const bjTime = (ms: number) => new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })
const bjDayKey = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })

/** Compute UTC epoch ms for a given YYYY-MM-DD + decimal hour in Asia/Shanghai (+08:00). */
export function shanghaiTimeMs(dayKey: string, decimalHour: number): number {
  const [y, m, d] = dayKey.split('-').map(Number)
  const hours = Math.floor(decimalHour)
  const minutes = Math.round((decimalHour - hours) * 60)
  return Date.UTC(y, m - 1, d, hours - 8, minutes, 0, 0)
}

export function nextDayKey(dayKey: string): string {
  const base = shanghaiTimeMs(dayKey, 12)
  return bjDayKey(base + 24 * 3600 * 1000)
}

/**
 * Daytime randomized self-awakening scheduler:
 * - Persist each Beijing daytime slot before firing. Existing days keep their original plan.
 * - Defaults to silent inner reflection; only proactively messages YZ on rare genuine curiosity.
 * - Full audit trail linked to eventId, scriptEntryId, and ActivityLog.
 */
export class SelfAwakeningScheduler {
  private timer?: ReturnType<typeof setInterval>
  private ticking = false
  private inFlight?: Promise<boolean | void>
  private lastContact = 0
  private closed = false
  private readonly startHour: number
  private readonly endHour: number
  private readonly nowFn: () => number

  constructor(
    private readonly db: HdsiDatabase,
    private readonly opts: SelfAwakeningOptions
  ) {
    this.startHour = opts.windowStartHour ?? 9.5
    this.endHour = opts.windowEndHour ?? 21.5
    this.nowFn = opts.now ?? (() => Date.now())
    if (!Number.isInteger(this.slots) || this.slots<1 || this.slots>4) throw Error('Awakening slots must be 1..4')
    if (!Number.isInteger(this.contactDays) || this.contactDays<1 || this.contactDays>365) throw Error('Contact days must be 1..365')
  }

  get slots() { return this.opts.dailySlots ?? 1 }
  get contactDays() { return this.opts.contactDays ?? 7 }

  async initialize() {
    await this.db.run(`CREATE TABLE IF NOT EXISTS famila_awakenings (
      id TEXT PRIMARY KEY,
      day_key TEXT NOT NULL,
      scheduled_for DOUBLE PRECISION NOT NULL,
      triggered_at DOUBLE PRECISION,
      completed_at DOUBLE PRECISION,
      status TEXT NOT NULL,
      seed_topic TEXT NOT NULL,
      event_id TEXT,
      script_entry_id INTEGER,
      replied INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT ''
    )`)
    const [last] = await this.db.all('SELECT max(completed_at) AS latest FROM famila_awakenings WHERE replied=1')
    this.lastContact = Number(last.latest ?? 0)
  }

  canContactNow() {
    const now = this.nowFn()
    const day = bjDayKey(now)
    return !this.closed && this.opts.allowContact!==false && now >= shanghaiTimeMs(day, this.startHour) && now < shanghaiTimeMs(day, this.endHour)
      && (!this.lastContact || now - this.lastContact >= this.contactDays * 86400000)
  }

  start() {
    if (!this.opts.enabled || this.timer || this.closed) return
    const check = () => {
      if (this.ticking) return
      this.inFlight = this.tick().catch(error => console.error('Awakening tick failed', redactText(String(error))))
    }
    check()
    this.timer = setInterval(check, 60_000)
    this.timer.unref?.()
  }

  async close() {
    this.closed = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    await this.inFlight
  }

  async list(limit = 20, autoDay?: string): Promise<AwakeningRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)))
    const rows = autoDay
      ? await this.db.all("SELECT * FROM famila_awakenings WHERE day_key=? AND id NOT LIKE 'awake-manual-%' ORDER BY scheduled_for DESC LIMIT ?", autoDay, safeLimit)
      : await this.db.all('SELECT * FROM famila_awakenings ORDER BY scheduled_for DESC LIMIT ?', safeLimit)
    return rows.map((row: any) => ({
      id: String(row.id),
      dayKey: String(row.day_key),
      scheduledFor: Number(row.scheduled_for),
      scheduledForLocal: bjTime(Number(row.scheduled_for)),
      triggeredAt: row.triggered_at != null ? Number(row.triggered_at) : null,
      triggeredAtLocal: row.triggered_at != null ? bjTime(Number(row.triggered_at)) : null,
      completedAt: row.completed_at != null ? Number(row.completed_at) : null,
      status: row.status,
      seedTopic: String(row.seed_topic ?? ''),
      eventId: row.event_id ? String(row.event_id) : null,
      scriptEntryId: row.script_entry_id != null ? Number(row.script_entry_id) : null,
      replied: Number(row.replied ?? 0) > 0,
      summary: String(row.summary ?? '')
    }))
  }

  private async chooseSeed(customSeed?: string): Promise<string> {
    if (customSeed?.trim()) return redactText(customSeed.trim()).slice(0, 200)
    const recent = new Set((await this.db.all('SELECT seed_topic FROM famila_awakenings WHERE triggered_at>?',this.nowFn()-86400000)).map(r=>r.seed_topic))
    if (this.opts.pickSeedTopic) {
      try {
        const picked = (await this.opts.pickSeedTopic()).trim()
        if (picked) {
          const seed=redactText(picked).slice(0,200)
          if(!recent.has(seed))return seed
        }
      } catch {}
    }
    const fresh=DEFAULT_SEEDS.filter(seed=>!recent.has(seed))
    return fresh[Math.floor(Math.random()*fresh.length)]??'自由联想时段，随意想想或什么都不做。'
  }

  /** Do not replay elapsed slots when first starting late in the day. */
  async ensureSchedule(): Promise<AwakeningRecord | null> {
    const now = this.nowFn()
    const today = bjDayKey(now)
    const expired = await this.db.all("SELECT id FROM famila_awakenings WHERE status='scheduled' AND day_key<? AND id NOT LIKE 'awake-manual-%'", today)
    for (const {id} of expired) {
      await this.db.transaction(async query => {
        const updated = await query("UPDATE famila_awakenings SET status='skipped', completed_at=?, summary='已过白昼窗口' WHERE id=? AND status='scheduled'", now, id)
        if (updated.changes) await this.opts.activity?.record({
          kind: 'awakening', summary: '已过白昼窗口', detail: {awakeningId: id, phase: 'skipped'}, createdAt: now
        }, query)
      })
    }
    const todayEnd = shanghaiTimeMs(today, this.endHour)
    const targetDay = now < todayEnd - 10 * 60_000 || (now < todayEnd && (await this.list(1, today)).length)
      ? today : nextDayKey(today)
    const [existing] = await this.list(1, targetDay)
    if (existing) return existing

    const winStart = shanghaiTimeMs(targetDay, this.startHour)
    const winEnd = shanghaiTimeMs(targetDay, this.endHour)
    const span = (winEnd-winStart)/this.slots
    const freeStart = Math.floor(Math.random()*this.slots)
    const freeCount = this.slots>1 ? Math.ceil(this.slots*0.3) : 0

    await this.db.transaction(async query => {
      for (let i=0;i<this.slots;i++) {
        const start=Math.max(winStart+i*span,now+5*60000)
        const end=winStart+(i+1)*span
        if(start>=end) continue
        const scheduledFor=Math.floor(start+Math.random()*(end-start))
        const id='awake-'+targetDay+(i?'-'+i:'')
        const seedTopic=(i+this.slots-freeStart)%this.slots<freeCount ? '自由联想时段，随意想想或什么都不做。' : '醒来时再选择'
        const inserted = await query(
          `INSERT INTO famila_awakenings (id, day_key, scheduled_for, status, seed_topic) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
          id, targetDay, scheduledFor, 'scheduled', seedTopic)
        if (!inserted.changes) continue
        await this.opts.activity?.record({
          kind: 'awakening',
          summary: `已安排 ${targetDay} 白昼独处自唤醒（${bjTime(scheduledFor).slice(11, 16)}）`,
          detail: { awakeningId: id, dayKey: targetDay, scheduledForLocal: bjTime(scheduledFor), seedTopic, phase: 'scheduled' },
          createdAt: now
        }, query)
      }
    })
    return (await this.list(1, targetDay))[0] ?? null
  }

  async tick(): Promise<boolean> {
    if (this.closed || this.ticking || !this.opts.enabled) return false
    this.ticking = true
    try {
      await this.ensureSchedule()
      const now = this.nowFn()
      const today = bjDayKey(now)
      const [due] = await this.db.all(
        "SELECT * FROM famila_awakenings WHERE day_key=? AND status='scheduled' AND id NOT LIKE 'awake-manual-%' AND scheduled_for<=? ORDER BY scheduled_for ASC LIMIT 1",
        today, now
      )
      if (!due) return false
      const end = shanghaiTimeMs(today, this.endHour)
      if (now < shanghaiTimeMs(today, this.startHour)) return false
      const exhausted = this.opts.canThink && !await this.opts.canThink()
      const seed = !exhausted && now < end ? await this.chooseSeed(due.seed_topic.startsWith('自由联想时段') ? due.seed_topic : undefined) : ''
      const at = this.nowFn()
      if (this.closed) return false
      const stale=this.slots>1 && at-Number(due.scheduled_for)>45*60_000
      if (exhausted || stale || at >= end || this.opts.isBusyOrRecentUser?.()) {
        const deferred = at + 15 * 60_000
        const expired = exhausted || stale || deferred >= end
        const summary = exhausted ? '自主活动暂停或额度不足，跳过本次' : expired ? '已错过独处时段，跳过本次' : '近期有活动，顺延15分钟'
        await this.db.transaction(async query => {
          await query("UPDATE famila_awakenings SET status=?,scheduled_for=?,completed_at=?,summary=? WHERE id=? AND status='scheduled'",
            expired ? 'skipped' : 'scheduled', expired ? due.scheduled_for : deferred, expired ? at : null, summary, due.id)
          await this.opts.activity?.record({kind:'awakening', summary, detail:{awakeningId:due.id,phase:expired?'skipped':'deferred'},createdAt:at}, query)
        })
        return false
      }
      return !!await this.fireRecord(String(due.id), today, seed, false)
    } finally {
      this.ticking = false
    }
  }

  /** Manually trigger a self-awakening immediately (for workbench inspection or famila_test verification). */
  async triggerNow(seedTopic?: string): Promise<{ awakeningId: string; eventId: string; seedTopic: string }> {
    const now = this.nowFn()
    const dayKey = bjDayKey(now)
    const id = 'awake-manual-' + randomUUID().slice(0, 10)
    const seed = await this.chooseSeed(seedTopic)
    const eventId = await this.fireRecord(id, dayKey, seed, true)
    return { awakeningId: id, eventId, seedTopic: seed }
  }

  private async fireRecord(id: string, dayKey: string, seedTopic: string, manual: boolean): Promise<string> {
    const now = this.nowFn()
    const eventId = `self-awake-${id}`
    const localTime = bjTime(now)
    const queued = await this.db.transaction(async query => {
      if (manual) {
        await query(`INSERT INTO famila_awakenings (id,day_key,scheduled_for,status,seed_topic)
          VALUES (?,?,?,'scheduled',?)`, id, dayKey, now, seedTopic)
      }
      const claim = await query(
        "UPDATE famila_awakenings SET status='triggered', triggered_at=?, event_id=?,seed_topic=? WHERE id=? AND status='scheduled'",
        now, eventId, seedTopic, id)
      if (!claim.changes) {
        if (manual) throw new Error('Unable to claim manual awakening')
        return false
      }
      const [recent] = (await query("SELECT id FROM famila_awakenings WHERE replied=1 AND completed_at>? LIMIT 1",
        now - this.contactDays * 86400000)).rows
      await this.opts.activity?.record({
        kind: 'awakening',
        summary: (manual ? '手动' : '白昼定时') + '触发独处自唤醒 · ' + seedTopic.slice(0, 50),
        detail: { awakeningId: id, dayKey, eventId, seedTopic, manual, localTime, phase: 'triggered' },
        requestId: eventId, createdAt: now
      }, query)
      await this.opts.publishEvent({
        id: eventId, type: 'tool_result', source: 'self_awakening', occurredAt: new Date(now).toISOString(),
        payload: { kind: 'daytime_self_awakening', awakeningId: id, dayKey, localTime, seedTopic,
          manual, canContact: !recent && this.canContactNow() }
      }, query)
      return true
    })
    if (queued) this.opts.onQueued?.(eventId)
    return queued ? eventId : ''
  }

  /** Called by HdsiRuntime once the batch containing a self_awakening event settles. */
  async completeByEventIds(eventIds: string[], info: { scriptEntryId: number | null; replied: boolean; scriptPreview: string; batchId?: string; error?: string; mixed?: boolean }, tx?: Query) {
    const finish = async (query: Query) => {
      for (const awakeId of eventIds.filter(id => id.startsWith('self-awake-'))) {
        const [row] = (await query("SELECT id,seed_topic FROM famila_awakenings WHERE event_id=? AND status='triggered'", awakeId)).rows
        if (!row) continue
        await this.finishOne(query, row, awakeId, info)
      }
    }
    if (tx) await finish(tx)
    else await this.db.transaction(finish)
  }

  private async finishOne(query: Query, row: { id: string; seed_topic: string }, awakeId: string,
    info: { scriptEntryId: number | null; replied: boolean; scriptPreview: string; batchId?: string; error?: string; mixed?: boolean }) {
    const now = this.nowFn()
    const failed = Boolean(info.error)
    if (info.mixed || failed) info = { ...info, replied: false, scriptEntryId: null }
    const status = failed ? 'failed' : info.mixed ? 'skipped' : (info.replied ? 'proactive_sent' : 'silent_done')
    if (info.replied) this.lastContact = now
    const summary = redactText(failed ? String(info.error) : info.mixed ? '同批有其他事件，跳过独处' : info.scriptPreview).replace(/\s+/g, ' ').trim().slice(0, 220)
    await query(
      'UPDATE famila_awakenings SET status=?, completed_at=?, script_entry_id=?, replied=?, summary=? WHERE id=?',
      status, now, info.scriptEntryId, info.replied ? 1 : 0, summary, row.id
    )
    await this.opts.activity?.record({
      kind: 'awakening',
      summary: info.mixed ? summary : failed
        ? `独处自唤醒执行失败：${summary.slice(0, 60)}`
        : `独处自唤醒完成（${info.replied ? '主动开口' : '静默沉淀'}）：${summary.slice(0, 60)}`,
      detail: {
        awakeningId: row.id,
        eventId: awakeId,
        seedTopic: row.seed_topic,
        outcome: status,
        replied: info.replied,
        scriptEntryId: info.scriptEntryId,
        scriptPreview: summary,
        ...(failed ? { error: summary } : {})
      },
      requestId: awakeId,
      batchId: info.batchId ?? null,
      createdAt: now
    }, query)
  }
}
