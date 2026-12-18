import type { FastLookupFn } from '../tasks/backgroundWork'
import { ActivitySuspended, normalized, type RuntimeOperations } from './runtimeOperations'
import { redactText } from './activityLog'
import { logStep } from './exploration'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import type { SceneTool } from './sceneActions'

const setting = (name: string, fallback: number, max: number) => {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw Error('Invalid ' + name)
  return value
}
export const explorationLimits = () => ({
  models: setting('FAMILA_EXPLORE_MODEL_CALLS', 16, 100),
  queries: setting('FAMILA_EXPLORE_QUERIES', 3, 20),
  cost: setting('FAMILA_EXPLORE_COST_LIMIT', 25, 10000000),
  modelCost: setting('FAMILA_EXPLORE_MODEL_COST', 1, 1000000),
  queryCost: setting('FAMILA_EXPLORE_QUERY_COST', 3, 1000000)
})
const dayKey = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const reject = (message: string) => ({ ok: false as const, message })
type Job = { id: string; topic: string; query_text: string; status: string; day_key: string; attempts: number }

/** Private research uses only the public search adapter. Never generates a user-facing task receipt. */
export class ExplorationResearch {
  private flight?: Promise<void>
  private controller?: AbortController
  private closing = false
  private pending = false
  private retry?: ReturnType<typeof setTimeout>
  constructor(
    private db: HdsiDatabase,
    private lookup?: FastLookupFn,
    readonly limits = explorationLimits(),
    private now = Date.now,
    private hasCognition = false,
    private operations?: RuntimeOperations
  ) {
    if (!limits.modelCost || !limits.queryCost) throw Error('Exploration unit costs must be positive')
  }
  get enabled() {
    return !!this.lookup && this.limits.queries > 0
  }

  async initialize() {
    await this.db.transaction(async (q) => {
      await q(`CREATE TABLE IF NOT EXISTS famila_exploration_usage (
        day_key TEXT PRIMARY KEY, models INTEGER NOT NULL, queries INTEGER NOT NULL, cost INTEGER NOT NULL)`)
      await q(`CREATE TABLE IF NOT EXISTS famila_exploration_jobs (
        id TEXT PRIMARY KEY,topic TEXT NOT NULL,query_text TEXT NOT NULL,status TEXT NOT NULL,
        created DOUBLE PRECISION NOT NULL,day_key TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',sources TEXT NOT NULL DEFAULT '[]')`)
      await q("UPDATE famila_exploration_jobs SET status='queued' WHERE status='running'")
    })
  }

  private async reserve(q: Query, kind: 'models' | 'queries') {
    const day = dayKey(this.now())
    const cost = kind === 'models' ? this.limits.modelCost : this.limits.queryCost
    await q('INSERT INTO famila_exploration_usage VALUES (?,0,0,0) ON CONFLICT(day_key) DO NOTHING', day)
    return !!(
      await q(
        `UPDATE famila_exploration_usage SET ${kind}=${kind}+1,cost=cost+?
      WHERE day_key=? AND ${kind}<? AND cost+?<=?`,
        cost,
        day,
        this.limits[kind],
        cost,
        this.limits.cost
      )
    ).changes
  }

  async reserveModel() {
    if (this.operations?.paused) return false
    return this.db.transaction((q) => this.reserve(q, 'models'))
  }

  async canThink() {
    if (this.operations?.paused) return false
    const [usage] = await this.db.all(
      'SELECT models,cost FROM famila_exploration_usage WHERE day_key=?',
      dayKey(this.now())
    )
    return (usage?.models ?? 0) < this.limits.models && (usage?.cost ?? 0) + this.limits.modelCost <= this.limits.cost
  }

  async overview() {
    const [usage] = await this.db.all('SELECT * FROM famila_exploration_usage WHERE day_key=?', dayKey(this.now()))
    const jobs = await this.db.all('SELECT * FROM famila_exploration_jobs ORDER BY created DESC LIMIT 20')
    return {
      enabled: this.enabled,
      limits: this.limits,
      usage: usage ?? { models: 0, queries: 0, cost: 0 },
      jobs: jobs.map((j) => ({ ...j, sources: JSON.parse(j.sources) }))
    }
  }

  async latestBrief(topic: string) {
    const [row] = await this.db.all(
      "SELECT id,summary,sources FROM famila_exploration_jobs WHERE topic=? AND status='completed' ORDER BY created DESC LIMIT 1",
      topic
    )
    if (row) return { id: row.id, summary: row.summary, sources: JSON.parse(row.sources).slice(0, 3) }
  }

  tool(): SceneTool {
    return {
      name: '独处查资料',
      toolId: 'explore_public',
      brief: '只查公开概念，不含身份或对话信息',
      description: '仅独处可用。提供已有探索主题和公开关键词。稍后回流，不向用户发送。',
      fields: ['主题', '关键词'],
      execute: (f, ctx) => this.enqueue(f.主题, f.关键词, ctx.idempotencyKey)
    }
  }

  async enqueue(topic: string, keywords: string, id: string) {
    if (this.operations?.paused || this.operations?.networkPaused) return reject('自主活动或联网已暂停。')
    if (!this.enabled || this.closing) return reject('独处检索未启用。')
    const text = keywords.normalize('NFKC').trim()
    if (
      text.length < 2 ||
      text.length > 72 ||
      !/^[\p{L}\p{N} ·-]+$/u.test(text) ||
      redactText(text) !== text ||
      /\d{6}|\bYZ\b|Famila|法弥拉|我[们的]|用户|对话|聊天|账号|手机|住址|身份证|邮件|密码|私密|隐私|执行命令|脚本|工作区|codex|shell|token/i.test(
        text
      )
    )
      return reject('限2至72字的公开主题关键词，禁止私人信息、链接或执行指令。')
    const result = await this.db.transaction(async (q) => {
      const prior = (await q('SELECT * FROM famila_exploration_jobs WHERE id=?', id)).rows[0]
      if (prior)
        return prior.topic === topic && prior.query_text === text
          ? { ok: true, accepted: true, id, status: prior.status }
          : reject('查询编号已使用。')
      const row = (await q('SELECT state FROM famila_explorations WHERE topic=?', topic)).rows[0]
      if (!row || !['待想', '探索中', '复查'].includes(row.state)) return reject('请先记录一个可以继续探索的主题。')
      if (
        this.hasCognition &&
        (
          await q(
            `SELECT id FROM famila_cognition WHERE kind='人物' AND latest=1
        AND LOWER(?) LIKE '%' || LOWER(title) || '%' LIMIT 1`,
            text
          )
        ).rows.length
      )
        return reject('关键词含已知人物姓名，请改为公开概念。')
      const active = (await q("SELECT topic FROM famila_exploration_jobs WHERE status IN ('queued','running')")).rows
      if (active.length >= 2 || active.some((r) => r.topic === topic))
        return reject('已有同主题查询或已达到两项并行上限。')
      const now = this.now()
      const day = dayKey(now)
      if (
        (await q('SELECT query_text FROM famila_exploration_jobs WHERE day_key=?', day)).rows.some(
          (r) => normalized(r.query_text) === normalized(text)
        )
      )
        return reject('今天已查询过相同关键词。')
      if (!(await this.reserve(q, 'queries'))) return reject('今日独处检索或费用预算已用完。')
      await q(
        "INSERT INTO famila_exploration_jobs(id,topic,query_text,status,created,day_key) VALUES (?,?,?,'queued',?,?)",
        id,
        topic,
        text,
        now,
        day
      )
      await q("UPDATE famila_explorations SET state='待资料',updated=? WHERE topic=?", now, topic)
      await logStep(q, topic, '待资料', text, id, now)
      return { ok: true, accepted: true, id, status: 'queued' }
    })
    if (result.ok) this.start()
    return result
  }

  start() {
    if (this.closing) return
    clearTimeout(this.retry)
    if (this.flight) {
      this.pending = true
      return
    }
    this.flight = this.run()
      .catch(() => console.warn('Exploration queue interrupted. Check database health.'))
      .finally(() => {
        this.flight = undefined
        if (!this.closing && this.operations?.exhausted) {
          this.retry = setTimeout(() => this.start(), 86400000 - ((this.now() + 28800000) % 86400000) + 100)
          this.retry.unref()
        }
        if (this.pending) {
          this.pending = false
          this.start()
        }
      })
  }

  private async finish(q: Query, job: Job, summary: string, sources: { title: string; url: string }[]) {
    const now = this.now()
    const ok = !!sources.length
    await q(
      'UPDATE famila_exploration_jobs SET status=?,summary=?,sources=? WHERE id=?',
      ok ? 'completed' : 'failed',
      summary,
      JSON.stringify(sources),
      job.id
    )
    // A late receipt must not overwrite a newer decision to abandon or close the topic.
    await q(
      "UPDATE famila_explorations SET state=?,updated=? WHERE topic=? AND state='待资料'",
      ok ? '复查' : '探索中',
      now,
      job.topic
    )
    await logStep(q, job.topic, ok ? '检索简报' : '检索失败', summary, job.id, now)
  }

  private async run() {
    while (!this.closing && !this.operations?.paused && !this.operations?.networkPaused) {
      const job = await this.db.transaction(async (q) => {
        const row: Job | undefined = (
          await q("SELECT * FROM famila_exploration_jobs WHERE status='queued' ORDER BY created LIMIT 1")
        ).rows[0]
        if (!row) return
        const topic = (await q('SELECT state FROM famila_explorations WHERE topic=?', row.topic)).rows[0]
        if (
          !this.enabled ||
          topic?.state !== '待资料' ||
          row.attempts >= 2 ||
          ((row.attempts > 0 || row.day_key !== dayKey(this.now())) && !(await this.reserve(q, 'queries')))
        ) {
          await this.finish(q, row, '查询已停用、主题已关闭或重试额度不足。', [])
          return null
        }
        await q("UPDATE famila_exploration_jobs SET status='running',attempts=attempts+1 WHERE id=?", row.id)
        return row
      })
      if (job === undefined) break
      if (!job) continue
      if (this.closing || this.operations?.paused || this.operations?.networkPaused) {
        await this.db.run("UPDATE famila_exploration_jobs SET status='queued',attempts=attempts-1 WHERE id=?", job.id)
        break
      }
      this.controller = new AbortController()
      let summary = '未取得可核对的公开来源。'
      let sources: { title: string; url: string }[] = []
      try {
        const result = await this.lookup!(
          job.query_text,
          AbortSignal.any([this.controller.signal, AbortSignal.timeout(30000)])
        )
        if (result.ok && result.summary?.trim()) {
          sources = (result.sources ?? [])
            .filter((s) => /^https?:\/\//i.test(s.url) && s.url.length <= 600 && redactText(s.url) === s.url)
            .slice(0, 5)
            .map((s) => ({ title: redactText(s.title).slice(0, 100), url: s.url }))
          if (sources.length) summary = redactText(result.summary).slice(0, 480)
        }
      } catch (error) {
        if (error instanceof ActivitySuspended) {
          await this.db.run("UPDATE famila_exploration_jobs SET status='queued',attempts=attempts-1 WHERE id=?", job.id)
          break
        }
        summary = '检索超时或连接中断。'
      }
      if (this.closing && !sources.length) break
      await this.db.transaction((q) => this.finish(q, job, summary, sources))
    }
  }

  async close() {
    this.closing = true
    clearTimeout(this.retry)
    this.controller?.abort()
    await this.flight
  }
}
