import { randomUUID } from 'node:crypto'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import { redactText } from './activityLog'
import type { SceneTool } from './sceneActions'
import { terms, type CognitionStore } from './cognition'

const DAY = 86400000
const states = ['待想', '探索中', '搁置', '想通', '失去兴趣', '复查']
const dormant = ['搁置', '想通', '失去兴趣']
const reject = (message: string) => ({ ok: false, message })
type Topic = {
  topic: string
  thought: string
  state: string
  interest: number
  familiarity: number
  uncertainty: number
  feeling: string
  plan: string
  object_id: string
  attempts: number
  updated: number
  resume_at: number
  previous: number
  asked: number
  question: string
}
const effective = (r: Topic, now: number) =>
  Math.round(r.interest * Math.pow(0.5, Math.max(0, now - r.updated) / (30 * DAY)))
const compact = (r: Topic, now: number) => ({
  主题: r.topic,
  进展: r.thought,
  状态: r.state,
  兴趣: effective(r, now),
  熟悉: r.familiarity,
  疑惑: r.uncertainty,
  ...(r.feeling && { 感受: r.feeling }),
  ...(r.plan && { 下一步: r.plan }),
  ...(r.object_id && { 关联: r.object_id }),
  ...(r.state === '等回答' && { 已问: r.question })
})

export async function logStep(query: Query, topic: string, kind: string, detail: string, ref: string, now: number) {
  await query(
    'INSERT INTO famila_exploration_steps (id,topic,kind,detail,ref,created) VALUES (?,?,?,?,?,?)',
    randomUUID(),
    topic,
    kind,
    redactText(detail).slice(0, 600),
    redactText(ref).slice(0, 180),
    now
  )
}

/** The thought book remains a compatible projection. Only actual receipts set waiting states. */
export class ExplorationStore {
  constructor(
    private db: HdsiDatabase,
    private cognition?: CognitionStore,
    private now = Date.now
  ) {}

  async initialize() {
    await this.db.transaction(async (q) => {
      await q(`CREATE TABLE IF NOT EXISTS famila_explorations (
        topic TEXT PRIMARY KEY, thought TEXT NOT NULL, state TEXT NOT NULL, interest INTEGER NOT NULL DEFAULT 60,
        previous INTEGER NOT NULL DEFAULT 60, familiarity INTEGER NOT NULL DEFAULT 30, uncertainty INTEGER NOT NULL DEFAULT 60,
        feeling TEXT NOT NULL DEFAULT '', plan TEXT NOT NULL DEFAULT '', object_id TEXT NOT NULL DEFAULT '',
        attempts INTEGER NOT NULL DEFAULT 0, updated DOUBLE PRECISION NOT NULL, resume_at DOUBLE PRECISION NOT NULL DEFAULT 0,
        asked DOUBLE PRECISION NOT NULL DEFAULT 0, question TEXT NOT NULL DEFAULT '')`)
      await q('CREATE INDEX IF NOT EXISTS exploration_by_object ON famila_explorations(object_id)')
      await q(`CREATE TABLE IF NOT EXISTS famila_exploration_steps (
        id TEXT PRIMARY KEY, topic TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, ref TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)`)
      await q('CREATE INDEX IF NOT EXISTS exploration_by_time ON famila_exploration_steps(topic,created)')
      await q(`CREATE TABLE IF NOT EXISTS famila_exploration_asks (
        batch TEXT PRIMARY KEY, topic TEXT NOT NULL, content TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)`)
      await q(`INSERT INTO famila_explorations(topic,thought,state,updated)
        SELECT topic,thought,CASE WHEN resolved=1 THEN '想通' ELSE '待想' END,updated_at FROM famila_thoughts WHERE 1=1
        ON CONFLICT(topic) DO NOTHING`)
      await q(`INSERT INTO famila_exploration_steps(id,topic,kind,detail,ref,created)
        SELECT 'legacy-' || t.topic,t.topic,'原思绪',t.thought,t.trigger_ref,t.updated_at FROM famila_thoughts t
        WHERE NOT EXISTS (SELECT 1 FROM famila_exploration_steps s WHERE s.topic=t.topic) ON CONFLICT(id) DO NOTHING`)
    })
    this.cognition?.watchChanges((q, id, version, title, state, ref) => this.changed(q, id, version, title, state, ref))
  }

  async record(f: Record<string, string>, ref: string) {
    const topic = f.主题?.trim(),
      thought = f.想法?.trim(),
      state = f.状态
    if (
      !topic ||
      topic.length > 40 ||
      !thought ||
      thought.length > 300 ||
      !states.includes(state) ||
      (f.下一步?.length ?? 0) > 120 ||
      (f.感受?.length ?? 0) > 80
    )
      return reject('主题限40字，想法限300字，下一步限120字，感受限80字。')
    if (Object.values(f).some((v) => redactText(v) !== v || v.includes('\0'))) return reject('不能记录凭据或无效字符。')
    for (const key of ['兴趣', '熟悉', '疑惑'])
      if (f[key] && !/^(100|[1-9]?\d)$/.test(f[key])) return reject(key + '应为0至100的整数。')
    if (f.搁置天数 && (state !== '搁置' || !/^\d{1,3}$/.test(f.搁置天数) || +f.搁置天数 > 365))
      return reject('仅搁置时可设置0至365天，0代表不定期。')
    if (
      f.关联 &&
      f.关联 !== '解除' &&
      (!this.cognition || !/^c_[a-f0-9]{20}$/.test(f.关联) || !(await this.cognition.search(f.关联)).length)
    )
      return reject('请先查到有效的认知条目编号。')
    return this.db.transaction(async (q) => {
      const old: Topic | undefined = (await q('SELECT * FROM famila_explorations WHERE topic=?', topic)).rows[0]
      const now = this.now()
      const interest = Number(f.兴趣 ?? old?.interest ?? 60)
      const object = f.关联 === '解除' ? '' : (f.关联 ?? old?.object_id ?? '')
      const resume = Number(f.搁置天数) ? now + Number(f.搁置天数) * DAY : 0
      const plan = f.下一步 ?? (dormant.includes(state) ? '' : (old?.plan ?? ''))
      const familiarity = Number(f.熟悉 ?? old?.familiarity ?? 30)
      const uncertainty = Number(f.疑惑 ?? old?.uncertainty ?? 60)
      const feeling = f.感受 ?? old?.feeling ?? ''
      if (
        old &&
        old.state === state &&
        old.thought === thought &&
        old.interest === interest &&
        old.object_id === object &&
        old.plan === plan &&
        old.familiarity === familiarity &&
        old.uncertainty === uncertainty &&
        old.feeling === feeling &&
        old.resume_at === resume
      )
        return { ok: true, unchanged: true, topic, status: state }
      await q(
        `INSERT INTO famila_explorations
        (topic,thought,state,interest,previous,familiarity,uncertainty,feeling,plan,object_id,attempts,updated,resume_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(topic) DO UPDATE SET
        thought=excluded.thought,state=excluded.state,interest=excluded.interest,previous=excluded.previous,
        familiarity=excluded.familiarity,uncertainty=excluded.uncertainty,feeling=excluded.feeling,plan=excluded.plan,
        object_id=excluded.object_id,attempts=excluded.attempts,updated=excluded.updated,resume_at=excluded.resume_at`,
        topic,
        thought,
        state,
        interest,
        old?.interest ?? interest,
        familiarity,
        uncertainty,
        feeling,
        plan,
        object,
        (old?.attempts ?? 0) + 1,
        now,
        resume
      )
      await q(
        `INSERT INTO famila_thoughts(topic,thought,trigger_ref,updated_at,resolved) VALUES (?,?,?,?,?)
        ON CONFLICT(topic) DO UPDATE SET thought=excluded.thought,trigger_ref=excluded.trigger_ref,
        updated_at=excluded.updated_at,resolved=excluded.resolved`,
        topic,
        thought,
        redactText(ref),
        now,
        Number(dormant.includes(state))
      )
      await logStep(q, topic, state, thought + (plan ? ' · 下一步 ' + plan : ''), ref, now)
      return { ok: true, topic, status: state }
    })
  }

  private async changed(q: Query, id: string, version: number, title: string, state: string, ref: string) {
    const now = this.now()
    const rows: Topic[] = (await q('SELECT * FROM famila_explorations WHERE object_id=?', id)).rows
    for (const r of rows) {
      await logStep(q, r.topic, '关联变化', title + ' v' + version + ' · ' + state, ref, now)
      if (state === '归档') await q("UPDATE famila_explorations SET object_id='' WHERE topic=?", r.topic)
      if (['等回答', '待资料', '失去兴趣', '搁置'].includes(r.state)) continue
      await q("UPDATE famila_explorations SET state='复查',updated=? WHERE topic=?", now, r.topic)
      await q('UPDATE famila_thoughts SET resolved=0 WHERE topic=?', r.topic)
    }
  }

  async history(topic: string, limit = 8) {
    return this.db.all(
      'SELECT kind,detail,ref,created FROM famila_exploration_steps WHERE topic=? ORDER BY created DESC,id LIMIT ?',
      topic,
      limit
    )
  }

  async seed(random = Math.random): Promise<string | undefined> {
    const now = this.now()
    // A small chance to revisit a distant, once important question outside the active window.
    if (random() < 0.1) {
      const distant = await this.db.all(
        `SELECT topic FROM famila_explorations WHERE interest>=70
        AND updated<? AND state IN ('待想','探索中','想通') ORDER BY updated LIMIT 24`,
        now - 30 * DAY
      )
      if (distant.length) return '可以接着想「' + distant[Math.floor(random() * distant.length)].topic + '」'
    }
    const rows: Topic[] = await this.db.all(
      `SELECT * FROM famila_explorations WHERE
      state IN ('待想','探索中','复查') OR (state='搁置' AND resume_at>0 AND resume_at<=?)
      ORDER BY CASE WHEN state='复查' THEN 0 ELSE 1 END,updated DESC LIMIT 100`,
      now
    )
    const weights = rows.map(
      (r) =>
        effective(r, now) *
        (1 + r.uncertainty / 100) *
        (r.state === '复查' ? 3 : 1) *
        (now - r.updated < 6 * 3600000 && r.state === '探索中' ? 0.2 : 1)
    )
    let pick = random() * weights.reduce((a, b) => a + b, 0)
    for (const [i, r] of rows.entries()) {
      pick -= weights[i]
      if (pick < 0) return '可以接着想「' + r.topic + '」'
    }
  }

  async recall(text: string, awake: boolean, objects: string[] = []) {
    if (!text || text.startsWith('自由联想时段')) return []
    const now = this.now()
    const selectedTopic = awake && /^可以接着想「(.+)」$/.exec(text)
    const linked = objects.slice(0, 6)
    const priority = linked.length ? ' OR object_id IN (' + linked.map(() => '?').join(',') + ')' : ''
    const rows: Topic[] = await this.db.all(
      `SELECT * FROM famila_explorations WHERE state<>'失去兴趣'
      AND (state<>'搁置' OR (resume_at>0 AND resume_at<=?)) ORDER BY CASE WHEN topic=?${priority}
      THEN 0 WHEN ? LIKE '%' || topic || '%' THEN 1 ELSE 2 END,updated DESC LIMIT 200`,
      now,
      selectedTopic ? selectedTopic[1] : '',
      ...linked,
      text.slice(0, 1200)
    )
    const keys = new Set(terms(text.slice(0, 1200)))
    const rank = (r: Topic) => {
      if (selectedTopic && selectedTopic[1] === r.topic) return 2000
      if (awake && text.startsWith('回顾近期兴趣')) return r.state === '等回答' ? 0 : effective(r, now)
      const direct = text.includes(r.topic) || objects.includes(r.object_id)
      const overlap = terms(r.topic + ' ' + r.thought).filter((k) => keys.has(k)).length
      if (r.state === '想通' && !direct) return 0
      if (!awake && r.state === '等回答' && now - r.asked < DAY) return direct ? 1100 : 80
      return direct ? 1000 : overlap >= 2 ? (overlap * effective(r, now)) / 100 : 0
    }
    const selected = rows
      .map((r) => ({ r, score: rank(r) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
    return Promise.all(
      selected.map(async ({ r }) => {
        const recent = (await this.history(r.topic, 4)).filter((s) => s.detail !== r.thought).slice(0, 3)
        return { ...compact(r, now), 近期: recent.map((s) => ({ 状态: s.kind, 摘要: s.detail.slice(0, 180) })) }
      })
    )
  }

  async stageAsk(batch: string, topic: string, content: string) {
    return this.db.transaction(async (q) => {
      await q('DELETE FROM famila_exploration_asks WHERE created<?', this.now() - DAY)
      const row = (await q('SELECT state,asked FROM famila_explorations WHERE topic=?', topic)).rows[0]
      if (
        !row ||
        dormant.includes(row.state) ||
        ['等回答', '待资料'].includes(row.state) ||
        (row.asked && this.now() - row.asked < 7 * DAY)
      )
        return false
      if ((await q('SELECT batch FROM famila_exploration_asks WHERE topic=? AND batch<>?', topic, batch)).rows.length)
        return false
      await q(
        `INSERT INTO famila_exploration_asks VALUES (?,?,?,?) ON CONFLICT(batch) DO UPDATE SET
        topic=excluded.topic,content=excluded.content,created=excluded.created`,
        batch,
        topic,
        redactText(content.trim()),
        this.now()
      )
      return true
    })
  }

  async delivered(q: Query, batch: string, content: string) {
    const ask = (await q('SELECT * FROM famila_exploration_asks WHERE batch=?', batch)).rows[0]
    if (!ask || ask.content !== redactText(content.trim())) return
    const now = this.now()
    await q(
      "UPDATE famila_explorations SET state='等回答',question=?,asked=?,updated=? WHERE topic=?",
      ask.content,
      now,
      now,
      ask.topic
    )
    await logStep(q, ask.topic, '已询问', ask.content, batch, now)
    await q('DELETE FROM famila_exploration_asks WHERE batch=?', batch)
  }

  async overview() {
    const now = this.now()
    const rows: Topic[] = await this.db.all('SELECT * FROM famila_explorations ORDER BY updated DESC LIMIT 40')
    const steps = await this.db.all(`SELECT topic,kind,detail,ref,created FROM
      (SELECT *,ROW_NUMBER() OVER(PARTITION BY topic ORDER BY created DESC,id) AS rn FROM famila_exploration_steps
       WHERE topic IN (SELECT topic FROM famila_explorations ORDER BY updated DESC LIMIT 40)) s WHERE rn<=8 ORDER BY created DESC`)
    return rows.map((r) => ({ ...r, effective: effective(r, now), history: steps.filter((s) => s.topic === r.topic) }))
  }

  tools(persona: SceneTool[], latestBrief?: (topic: string) => Promise<unknown>): SceneTool[] {
    const thought = persona.find((t) => t.toolId === 'personal_thought')!
    const revise = persona.find((t) => t.toolId === 'revise_self_persona')!
    return [
      {
        ...thought,
        brief: '延续探索，具体疑问写进想法，关联填认知编号',
        optionalIntegers: {
          兴趣: { minimum: 0, maximum: 100, description: '继续探索的意愿' },
          熟悉: { minimum: 0, maximum: 100, description: '对主题的熟悉程度' },
          疑惑: { minimum: 0, maximum: 100, description: '尚未想明白的程度。具体问题写入想法。' },
          搁置天数: { minimum: 0, maximum: 365, description: '仅在搁置时填写，0 表示不定期' }
        },
        fieldEnums: { 状态: states },
        optionalFields: ['兴趣', '熟悉', '疑惑', '感受', '下一步', '搁置天数', '关联'],
        execute: (f, ctx) => this.record(f, ctx.requestId ?? ctx.idempotencyKey)
      },
      {
        name: '回看探索',
        toolId: 'read_exploration',
        description: '查看一个主题最近的探索记录',
        fields: ['主题'],
        readOnly: true,
        execute: async (f) => ({ steps: await this.history(f.主题, 5), brief: await latestBrief?.(f.主题) })
      },
      {
        ...revise,
        optionalFields: [...(revise.optionalFields ?? []), '关联探索'],
        execute: async (f, ctx) => {
          const topic = f.关联探索
          if (topic && !(await this.history(topic, 1)).length) return reject('未找到关联探索主题。')
          const result = (await revise.execute(f, ctx)) as { applied?: boolean; revision?: number }
          if (topic && result.applied)
            await logStep(
              this.db.run.bind(this.db),
              topic,
              '视角修订',
              'v' + result.revision + ' · ' + f.原因,
              ctx.requestId ?? ctx.idempotencyKey,
              this.now()
            )
          return result
        }
      }
    ]
  }
}
