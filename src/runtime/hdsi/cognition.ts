import { createHash } from 'node:crypto'
import { redactText } from './activityLog'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import { claimsWrite, type SceneTool } from './sceneActions'

const kinds = ['知识', '人物', '项目', '组织', '地点', '事物', '概念', '事件', '工具', '关系']
const bases = ['用户陈述', '文档摘录', '检索简报', '推测', '个人理解']
const states = ['当前', '有争议', '过时', '归档']
export type Evidence = { kind: '用户陈述' | '文档摘录' | '检索简报'; ref: string; text: string }
type Fields = Record<string, string>
type Entry = {
  id: string; version: number; kind: string; title: string; summary: string; basis: string
  source: string; quote: string; request: string; state: string; updated: number
  origin: string; target: string; reason: string; originName?: string; targetName?: string
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const reject = (message: string) => ({ ok: false as const, message })
export function terms(text: string) {
  const keys = new Set<string>()
  for (const word of normalize(text).match(/[a-z0-9_-]+|[\u3400-\u9fff]+/g) ?? []) {
    if (/^[a-z0-9_-]/.test(word) || word.length === 1) keys.add(word.slice(0, 64))
    else for (let i = 1; i < word.length; i++) keys.add(word.slice(i - 1, i + 1))
  }
  return [...keys]
}

const current = `SELECT c.*, a.title AS "originName", b.title AS "targetName" FROM famila_cognition c
  LEFT JOIN famila_cognition a ON a.id=c.origin AND a.latest=1 AND a.state NOT IN ('归档','过时')
  LEFT JOIN famila_cognition b ON b.id=c.target AND b.latest=1 AND b.state NOT IN ('归档','过时')
  WHERE c.latest=1 AND c.state<>'归档' AND (c.kind<>'关系' OR
    (a.id IS NOT NULL AND b.id IS NOT NULL))`

/** One instance per HDSI database/schema. Revisions are immutable apart from the latest pointer. */
export class CognitionStore {
  constructor(private readonly db: HdsiDatabase) {}
  private watcher?: (q:Query,id:string,version:number,title:string,state:string,ref:string)=>Promise<void>
  watchChanges(callback: NonNullable<CognitionStore['watcher']>) { this.watcher = callback }

  async initialize() {
    await this.db.transaction(async query => {
      await query(`CREATE TABLE IF NOT EXISTS famila_cognition (
        id TEXT NOT NULL, version INTEGER NOT NULL, latest INTEGER NOT NULL,
        kind TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
        basis TEXT NOT NULL, source TEXT NOT NULL, quote TEXT NOT NULL, request TEXT NOT NULL,
        state TEXT NOT NULL, updated DOUBLE PRECISION NOT NULL, reason TEXT NOT NULL,
        origin TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(id,version))`)
      await query('CREATE UNIQUE INDEX IF NOT EXISTS cognition_latest ON famila_cognition(id) WHERE latest=1')
      await query('CREATE INDEX IF NOT EXISTS cognition_recent ON famila_cognition(latest,updated)')
      await query('CREATE TABLE IF NOT EXISTS famila_cognition_terms (term TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(term,id))')
      await query('CREATE INDEX IF NOT EXISTS cognition_by_id ON famila_cognition_terms(id)')
    })
  }

  async write(f: Fields, request: string, evidence: Evidence[] = []) {
    const kind = f.类型, title = f.标题?.trim(), summary = f.摘要?.trim()
    const basis = f.依据, state = f.状态 || '当前', reason = f.原因?.trim() || ''
    const origin = f.起点 || '', target = f.终点 || '', quote = f.引文?.trim() || ''
    if (!kinds.includes(kind) || !bases.includes(basis) || !states.includes(state)) return reject('类型、依据或状态不正确。')
    if (!title || !summary || title.length > 64 || summary.length > 500 || quote.length > 240 || reason.length > 160)
      return reject('标题限1到64字，摘要限1到500字，引文限240字，原因限160字。')
    if (Object.values(f).some(value => redactText(value) !== value || value.includes('\0'))) return reject('请去掉敏感凭据或无效字符。')
    if (kind === '关系' ? (!origin || !target || origin === target) : (origin || target))
      return reject('仅关系需要起点与终点，填写两个不同的已有条目编号。')
    const source = evidence.find(e => e.kind === basis && quote && e.text.includes(quote))
    const id = 'c_' + createHash('sha256').update(JSON.stringify([kind, normalize(title), origin, target])).digest('hex').slice(0, 20)
    return this.db.transaction(async query => {
      const old: Entry | undefined = (await query('SELECT * FROM famila_cognition WHERE id=? AND latest=1', id)).rows[0]
      if (old && old.summary === summary && old.state === state && old.basis === basis && old.quote === quote)
        return { ok: true, unchanged: true, id, version: old.version }
      if ((old && (!reason || f.版本 !== String(old.version))) || (!old && f.版本 && f.版本 !== '0'))
        return reject('版本不符或缺少修改原因，请先查询最新条目。')
      if (state === '归档' && !old) return reject('不能归档不存在的条目。')
      const unchangedEvidence = old && old.basis === basis && old.quote === quote && old.summary === summary
      if (basis === '用户陈述' || basis === '文档摘录' || basis === '检索简报') {
        if (!source && !unchangedEvidence) return reject('请引用本轮用户原话、已读取的文档或回看探索中的检索简报。无法核对时请标明推测或个人理解。')
      } else if (quote) return reject('推测与个人理解不能附带未经核验的引文。')
      if (kind === '关系' && (await query(`${current} AND c.kind<>'关系' AND c.id IN (?,?)`, origin, target)).rows.length !== 2)
        return reject('请先建立两个有效档案，并使用查询返回的编号。')
      const version = (old?.version ?? 0) + 1
      if (old) {
        await query('UPDATE famila_cognition SET latest=0 WHERE id=? AND latest=1', id)
        await query('DELETE FROM famila_cognition_terms WHERE id=?', id)
      }
      await query(`INSERT INTO famila_cognition
        (id,version,latest,kind,title,summary,basis,source,quote,request,state,updated,reason,origin,target)
        VALUES (?,?,1,?,?,?,?,?,?,?,?,?,?,?,?)`, id, version, kind, title, summary, basis, unchangedEvidence ? old.source : redactText(source?.ref || '').slice(0, 180), quote,
        redactText(request).slice(0, 180), state, Date.now(), reason, origin, target)
      const words = terms(title + ' ' + summary).slice(0, 384)
      if (words.length && state !== '归档') {
        await query('INSERT INTO famila_cognition_terms (term,id) VALUES ' + words.map(() => '(?,?)').join(','),
          ...words.flatMap(word => [word, id]))
      }
      if (old) await this.watcher?.(query,id,version,title,state,request)
      return { ok: true, id, version, state }
    })
  }

  async search(text: string, limit = 6): Promise<Entry[]> {
    const q = text.trim()
    if (!q) return []
    if (/^c_[a-f0-9]{20}$/.test(q)) return this.db.all(`${current} AND c.id=?`, q)
    const words = terms(q.slice(0, 1000)).slice(0, 80)
    if (!words.length) return []
    const matches: Entry[] = await this.db.all(`SELECT hit.* FROM (${current}) hit JOIN
      (SELECT id,COUNT(*) AS score FROM famila_cognition_terms WHERE term IN (${words.map(() => '?').join(',')}) GROUP BY id) k
      ON hit.id=k.id ORDER BY k.score DESC,hit.updated DESC,hit.id LIMIT 40`, ...words)
    const focus = normalize(q)
    const score = (row: Entry) => {
      const name = normalize(row.title)
      const overlap = new Set(terms(row.title + ' ' + row.summary))
      const n = words.filter(w => overlap.has(w)).length
      if (focus.includes(name) || name.includes(focus)) return 1000 + n
      return n >= Math.min(2, words.length) ? n : 0
    }
    return matches.map(row => ({ row, rank: score(row) })).filter(item => item.rank)
      .sort((a,b) => b.rank - a.rank).slice(0, limit).map(item => item.row)
  }

  async related(rows: Entry[]) {
    const ids = rows.map(row => row.id)
    if (!ids.length) return []
    const slots = ids.map(() => '?').join(',')
    return this.db.all(`${current} AND (c.origin IN (${slots}) OR c.target IN (${slots})) ORDER BY c.updated DESC LIMIT 5`, ...ids, ...ids)
  }

  async recall(text: string) {
    const hits = (await this.search(text)).filter(row => row.state !== '过时')
    const edges: Entry[] = await this.related(hits)
    return [...new Map([...hits, ...edges].map(row => [row.id, row])).values()]
      .filter(r => r.state !== '过时').slice(0, 6)
      .map(({id, version, kind, title, summary, basis, state, origin, target, originName, targetName}) =>
        ({id, version, kind, title, summary, basis, state, ...(origin ? {origin, target, originName, targetName} : {})}))
  }

  async history(id: string) {
    return this.db.all('SELECT * FROM famila_cognition WHERE id=? ORDER BY version DESC LIMIT 8', id)
  }

  async questions(): Promise<string[]> {
    const rows: Entry[] = await this.db.all(`${current} AND c.state='有争议' ORDER BY c.updated DESC LIMIT 3`)
    return rows.map(row => '仍有争议，哪些证据会改变我的理解？「' +
      [row.originName, row.title, row.targetName].filter(Boolean).join(' → ') + '」')
  }

  async overview() {
    const counts = await this.db.all(`SELECT kind,COUNT(*) AS n FROM (${current}) visible GROUP BY kind`)
    const entries: Entry[] = await this.db.all(`${current} ORDER BY c.updated DESC LIMIT 40`)
    const revisions = await this.db.all('SELECT id,title,kind,version,summary,basis,state,updated,reason,source,quote,request FROM famila_cognition WHERE latest=0 OR state=? ORDER BY updated DESC LIMIT 20', '归档')
    return { counts, entries, revisions }
  }

  tools(): SceneTool[] {
    return [
      {
        name: '查阅认知', toolId: 'recall_cognition', readOnly: true, brief: '按主题或编号查知识、档案及关系；可查版本',
        description: '检索认知，历史查询用条目编号。', fields: ['查询'], optionalFields: ['模式'], fieldEnums: { 模式: ['检索','历史'] },
        execute: async fields => {
          if (fields.模式 === '历史') return { versions: await this.history(fields.查询) }
          const entries = await this.search(fields.查询, 4)
          return { entries, relations: await this.related(entries) }
        }
      },
      {
        name: '整理认知', toolId: 'save_cognition', brief: '自总结知识、画像或关系；修订需版本和原因',
        description: '按类型与标题更新。关系还需两个档案编号。', fields: ['类型','标题','摘要','依据'],
        optionalFields: ['起点','终点','状态','版本','原因','引文'], fieldEnums: { 类型: kinds, 依据: bases, 状态: states },
        validateReply: ({ userMessage, script, reply, observations }) => {
          if (observations.some(o => o.tool === '整理认知' && (o.result as {ok?:boolean})?.ok === true)) return
          const narrative = userMessage ? script?.split(userMessage).join('') : script
          const claim = /(?:已经?|刚刚?|成功).{0,6}(?:归档|写进|写入|存入|保存到|更新|修订).{0,8}(?:知识库|认知库|对象档案|关系档案)|(?:知识库|认知库|对象档案|关系档案).{0,12}(?:保存成功|已更新|已归档|写入成功)/
          if (claimsWrite([narrative,reply].join('\n'),claim)) return '本轮没有认知库写入成功的回执，不能声称已修改。如需写入请先实际调用 save_cognition。'
        },
        execute: (fields, ctx) => this.write(fields, ctx.requestId || ctx.idempotencyKey, ctx.evidence)
      }
    ]
  }
}
