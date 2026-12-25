import { createHash } from 'node:crypto'
import { redactText } from './activityLog'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import { claimsWrite, type SceneTool } from './sceneActions'

import { initializeMemory, type MemoryAssets } from './memoryAssets'
import { embeddingModel, normalize as unit, tokens } from './documentSearch'
import { mediaError } from './mediaStore'

export const coreKinds = ['人物', '项目', '经历', '成长', '约定']
export const stages = ['讨论', '意向', '明确约定', '执行中', '已完成', '暂缓', '取消']
const kinds = ['经历', '成长', '约定', '知识', '人物', '项目', '组织', '地点', '事物', '概念', '事件', '工具', '关系']
const bases = ['用户陈述', '文档摘录', '检索简报', '推测', '个人理解']
const states = ['当前', '有争议', '过时', '归档']
export type Evidence = { kind: '用户陈述' | '文档摘录' | '检索简报'; ref: string; text: string }
type Fields = Record<string, string>
export type MemoryDetails = {
  ownerFact?: string
  updates?: string[]
  appearance?: string
  impression?: string
  occurredAt?: string
  sourceEntryIds?: Array<number | string>
}
export type Extra = {
  aliases?: string[]
  importance?: number
  details?: MemoryDetails
  stage?: string
  receipt?: string
  reopen?: boolean
}
export type Entry = {
  aliases: string
  importance: number
  details_json: string
  pinned: number
  promise_stage: string
  receipt_ref: string
  id: string
  version: number
  kind: string
  title: string
  summary: string
  basis: string
  source: string
  quote: string
  request: string
  state: string
  updated: number
  origin: string
  target: string
  reason: string
  originName?: string
  targetName?: string
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
export function isInternalLinkEdge(row: { kind?: string; title?: string; summary?: string }): boolean {
  return row.kind === '关系' && row.title === '相关' && row.summary === '同一主题的关联档案'
}
const reject = (message: string) => ({ ok: false as const, message })
export function terms(text: string) {
  const keys = new Set<string>()
  for (const word of normalize(text).match(/[a-z0-9_-]+|[\u3400-\u9fff]+/g) ?? []) {
    if (/^[a-z0-9_-]/.test(word) || word.length === 1) keys.add(word.slice(0, 64))
    else for (let i = 1; i < word.length; i++) keys.add(word.slice(i - 1, i + 1))
  }
  return [...keys]
}

export function indexText(row: Pick<Entry, 'title' | 'aliases' | 'summary' | 'details_json'>) {
  const d = JSON.parse(row.details_json)
  return [row.title, ...JSON.parse(row.aliases), row.summary, d.appearance, d.impression, ...(d.updates ?? [])]
    .filter(Boolean)
    .join(' ')
}
const current = `SELECT c.*, a.title AS "originName", b.title AS "targetName" FROM famila_cognition c
  LEFT JOIN famila_cognition a ON a.id=c.origin AND a.latest=1 AND a.state NOT IN ('归档','过时')
  LEFT JOIN famila_cognition b ON b.id=c.target AND b.latest=1 AND b.state NOT IN ('归档','过时')
  WHERE c.latest=1 AND c.state<>'归档' AND (c.kind<>'关系' OR
    (a.id IS NOT NULL AND b.id IS NOT NULL))`

/** One instance per HDSI database/schema. Revisions are immutable apart from the latest pointer. */
export class CognitionStore {
  constructor(
    readonly db: HdsiDatabase,
    readonly assets?: MemoryAssets,
    readonly embed?: (inputs: string[]) => Promise<number[][]>
  ) {}
  private watcher?: (q: Query, id: string, version: number, title: string, state: string, ref: string) => Promise<void>
  watchChanges(callback: NonNullable<CognitionStore['watcher']>) {
    this.watcher = callback
  }

  async initialize() {
    await this.db.transaction(async (query) => {
      await query(`CREATE TABLE IF NOT EXISTS famila_cognition (
        id TEXT NOT NULL, version INTEGER NOT NULL, latest INTEGER NOT NULL,
        kind TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
        basis TEXT NOT NULL, source TEXT NOT NULL, quote TEXT NOT NULL, request TEXT NOT NULL,
        state TEXT NOT NULL, updated DOUBLE PRECISION NOT NULL, reason TEXT NOT NULL,
        origin TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(id,version))`)
      await initializeMemory(query, this.db.isPostgres)
      await query('CREATE UNIQUE INDEX IF NOT EXISTS cognition_latest ON famila_cognition(id) WHERE latest=1')
      await query('CREATE INDEX IF NOT EXISTS cognition_recent ON famila_cognition(latest,updated)')
      await query(
        'CREATE TABLE IF NOT EXISTS famila_cognition_terms (term TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(term,id))'
      )
      await query('CREATE INDEX IF NOT EXISTS cognition_by_id ON famila_cognition_terms(id)')
    })
  }

  async write(f: Fields, request: string, evidence: Evidence[] = [], extra: Extra = {}, tx?: Query) {
    const kind = f.类型,
      title = f.标题?.trim(),
      summary = f.摘要?.trim()
    const basis = f.依据,
      state = f.状态 || '当前',
      reason = f.原因?.trim() || ''
    const origin = f.起点 || '',
      target = f.终点 || '',
      quote = f.引文?.trim() || ''
    if (!kinds.includes(kind) || !bases.includes(basis) || !states.includes(state))
      return reject('类型、依据或状态不正确。')
    if (!title || !summary || title.length > 64 || summary.length > 500 || quote.length > 240 || reason.length > 160)
      return reject('标题限1到64字，摘要限1到500字，引文限240字，原因限160字。')
    if (Object.values(f).some((value) => redactText(value) !== value || value.includes('\0')))
      return reject('请去掉敏感凭据或无效字符。')
    if (kind === '关系' ? !origin || !target || origin === target : origin || target)
      return reject('仅关系需要起点与终点，填写两个不同的已有条目编号。')
    if (
      /memimg_|refpic_|\/api\/memory\/images|img_[0-9a-f]{32}|data:image\/|\/srv\/famila\/media/i.test(
        JSON.stringify([title, summary, extra.details, extra.aliases])
      )
    )
      return reject('档案文字不能包含内部图片数据。')
    const source = evidence.find((e) => e.kind === basis && quote && e.text.includes(quote))
    const id =
      'c_' +
      createHash('sha256')
        .update(JSON.stringify([kind, normalize(title), origin, target]))
        .digest('hex')
        .slice(0, 20)
    const save = async (query: Query) => {
      const old: Entry | undefined = (await query('SELECT * FROM famila_cognition WHERE id=? AND latest=1', id)).rows[0]
      if (
        extra.receipt &&
        !(await query("SELECT id FROM background_tasks WHERE id=? AND status='completed'", extra.receipt)).rows.length
      )
        return reject('请使用已完成任务的真实回执')
      if (!old && !extra.reopen && (await query('SELECT id FROM famila_memory_tombstones WHERE id=?', id)).rows.length)
        return reject('已删除的记忆不能从旧资料恢复。')
      const prior: MemoryDetails = JSON.parse(old?.details_json ?? '{}')
      const details = { ...prior, ...extra.details }
      // Upgrade corrections saved before ownerFact was introduced. An automatic rewrite must
      // not erase a correction, even after later revisions change the request marker.
      if (old?.request === 'owner-correction' && !details.ownerFact) details.ownerFact = old.summary
      if (details.ownerFact && request !== 'owner-correction' && !summary.startsWith(details.ownerFact))
        return reject('请保留主人纠正的原始事实，在此基础上补充新进展。')
      if (extra.details?.sourceEntryIds)
        details.sourceEntryIds = [...new Set([...(prior.sourceEntryIds ?? []), ...extra.details.sourceEntryIds])]
      const aliases = [...new Set<string>([...JSON.parse(old?.aliases ?? '[]'), ...(extra.aliases ?? [])])].slice(0, 16)
      const importance = extra.importance ?? old?.importance ?? 0.5
      const stage = extra.stage || old?.promise_stage || (kind === '约定' ? '讨论' : '')
      const receipt = extra.receipt ?? old?.receipt_ref ?? ''
      if (
        !Number.isFinite(importance) ||
        importance < 0 ||
        importance > 1 ||
        (kind === '约定' ? !stages.includes(stage) : !!(stage || receipt)) ||
        aliases.some((s) => typeof s !== 'string' || !s.trim() || s.length > 64)
      )
        return reject('无效的别名、重要度或约定阶段')
      const encoded = JSON.stringify(details),
        names = JSON.stringify(aliases)
      if ([encoded, names, receipt].some((v) => redactText(v) !== v)) return reject('请去掉敏感凭据')
      if (stage === '已完成' && !receipt && !source && old?.promise_stage !== '已完成')
        return reject('确认完成需要真实回执或引文。')
      if (
        old &&
        old.details_json === encoded &&
        old.aliases === names &&
        Math.abs(old.importance - importance) < 1e-6 &&
        old.promise_stage === stage &&
        old.receipt_ref === receipt &&
        old.summary === summary &&
        old.state === state &&
        old.basis === basis &&
        old.quote === quote
      )
        return { ok: true, unchanged: true, id, version: old.version }
      if ((old && (!reason || f.版本 !== String(old.version))) || (!old && f.版本 && f.版本 !== '0'))
        return reject('版本不符或缺少修改原因，请先查询最新条目。')
      if (state === '归档' && !old) return reject('不能归档不存在的条目。')
      const unchangedEvidence = old && old.basis === basis && old.quote === quote && old.summary === summary
      if (basis === '用户陈述' || basis === '文档摘录' || basis === '检索简报') {
        if (!source && !unchangedEvidence)
          return reject('请引用本轮用户原话、已读取的文档或回看探索中的检索简报。无法核对时请标明推测或个人理解。')
      } else if (quote) return reject('推测与个人理解不能附带未经核验的引文。')
      if (
        kind === '关系' &&
        (await query(`${current} AND c.kind<>'关系' AND c.id IN (?,?)`, origin, target)).rows.length !== 2
      )
        return reject('请先建立两个有效档案，并使用查询返回的编号。')
      const version = (old?.version ?? 0) + 1
      if (old) {
        await query('UPDATE famila_cognition SET latest=0 WHERE id=? AND latest=1', id)
        await query('DELETE FROM famila_cognition_terms WHERE id=?', id)
      }
      await query(
        `INSERT INTO famila_cognition
        (id,version,latest,kind,title,summary,basis,source,quote,request,state,updated,reason,origin,target,aliases,importance,pinned,promise_stage,receipt_ref,details_json)
        VALUES (?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        version,
        kind,
        title,
        summary,
        basis,
        unchangedEvidence ? old.source : redactText(source?.ref || '').slice(0, 180),
        quote,
        redactText(request).slice(0, 180),
        state,
        Date.now(),
        reason,
        origin,
        target,
        names,
        importance,
        state === '当前' || state === '有争议' ? (old?.pinned ?? 0) : 0,
        stage,
        receipt,
        encoded
      )
      const words = terms(indexText({ title, summary, aliases: names, details_json: encoded })).slice(0, 384)
      if (words.length && state !== '归档') {
        await query(
          'INSERT INTO famila_cognition_terms (term,id) VALUES ' + words.map(() => '(?,?)').join(','),
          ...words.flatMap((word) => [word, id])
        )
      }
      if (old) await this.watcher?.(query, id, version, title, state, request)
      return { ok: true, id, version, state }
    }
    return tx ? save(tx) : this.db.transaction(save)
  }

  async search(text: string, limit = 6): Promise<Entry[]> {
    const q = text.trim()
    if (!q) return []
    if (/^c_[a-f0-9]{20}$/.test(q)) return this.db.all(`${current} AND c.id=?`, q)
    const words = terms(q.slice(0, 1000)).slice(0, 80)
    if (!words.length) return []
    const matches: Entry[] = await this.db.all(
      `SELECT hit.* FROM (${current}) hit JOIN
      (SELECT id,COUNT(*) AS score FROM famila_cognition_terms WHERE term IN (${words.map(() => '?').join(',')}) GROUP BY id) k
      ON hit.id=k.id ORDER BY k.score DESC,hit.updated DESC,hit.id LIMIT 40`,
      ...words
    )
    const focus = normalize(q)
    const score = (row: Entry) => {
      const name = normalize(row.title)
      const overlap = new Set(terms(indexText(row)))
      const n = words.filter((w) => overlap.has(w)).length
      if (
        JSON.parse(row.aliases).some((s: string) => focus.includes(normalize(s))) ||
        focus.includes(name) ||
        name.includes(focus)
      )
        return 1000 + n
      return n >= Math.min(2, words.length) ? n : 0
    }
    return matches
      .filter((row) => !isInternalLinkEdge(row))
      .map((row) => ({ row, rank: score(row) }))
      .filter((item) => item.rank)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, limit)
      .map((item) => item.row)
  }

  async related(rows: Entry[]) {
    const ids = rows.map((row) => row.id)
    if (!ids.length) return []
    const slots = ids.map(() => '?').join(',')
    return this.db.all(
      `${current} AND (c.origin IN (${slots}) OR c.target IN (${slots})) ORDER BY c.updated DESC LIMIT 5`,
      ...ids,
      ...ids
    )
  }

  async detail(row: Entry) {
    const { details_json, aliases, ...rest } = row
    return {
      ...rest,
      aliases: JSON.parse(aliases),
      details: JSON.parse(details_json),
      assets: (await this.assets?.list(row.id)) ?? [],
      history: (await this.history(row.id))
        .slice(1)
        .map(({ version, summary, updated, reason, state }) => ({ version, summary, updated, reason, state }))
    }
  }

  async get(id: string) {
    if (!/^c_[a-f0-9]{20}$/.test(id)) throw mediaError(404, '记忆不存在')
    const [row] = await this.db.all(current + ' AND c.id=?', id)
    if (!row) throw mediaError(404, '记忆不存在')
    return { ...(await this.detail(row)), relations: await this.related([row]) }
  }

  async manage(action: string, id: string, version: number, value: string) {
    if (!this.assets?.owner) throw mediaError(403, '仅主人可操作')
    if (!id || !Number.isInteger(version)) throw mediaError(400, '需要记忆编号和版本')
    const [row]: Entry[] = await this.db.all(current + ' AND c.id=?', id)
    if (!row) throw mediaError(404, '记忆不存在')
    if (row.version !== version) throw mediaError(409, '条目已更新，请刷新')
    if (action === 'archive' && row.kind === '关系') throw mediaError(400, '请将图片绑定到实体档案')
    if (action === 'archive') return { assetId: await this.assets.archive(value, row.title, id) }
    if (action === 'correct') {
      if (typeof value !== 'string' || !value.trim() || value.length > 500)
        throw mediaError(400, '请输入500字内的客观事实')
      const saved = await this.write(
        {
          类型: row.kind,
          标题: row.title,
          摘要: value,
          依据: '用户陈述',
          引文: value.trim().slice(0, 200),
          起点: row.origin,
          终点: row.target,
          版本: String(version),
          原因: '主人纠正'
        },
        'owner-correction',
        [{ kind: '用户陈述', text: value, ref: 'owner-correction' }],
        { details: { ownerFact: value.trim() } }
      )
      if ('message' in saved) throw mediaError(409, saved.message)
      return saved
    }
    await this.db.transaction(async (q) => {
      if (!(await q('SELECT id FROM famila_cognition WHERE latest=1 AND id=? AND version=?', id, version)).rows.length)
        throw mediaError(409, '条目已更新，请刷新')
      if (action === 'pin' || action === 'unpin') {
        if (
          action === 'pin' &&
          (await q('SELECT id FROM famila_cognition WHERE latest=1 AND pinned=1 AND id<>?', id)).rows.length >= 2
        )
          throw mediaError(409, '最多置顶两条')
        await q('UPDATE famila_cognition SET pinned=? WHERE id=? AND latest=1', action === 'pin' ? 1 : 0, id)
        return
      }
      if (action !== 'delete') throw mediaError(400, '未知记忆操作')
      const fingerprint = createHash('sha256').update(normalize(row.title)).digest('hex')
      await q('DELETE FROM famila_memory_tombstones WHERE id=?', id)
      await q(
        'INSERT INTO famila_memory_tombstones VALUES(?,?,?,?,?,?,?)',
        id,
        fingerprint,
        row.kind,
        row.title,
        row.aliases,
        JSON.stringify(JSON.parse(row.details_json).sourceEntryIds ?? []),
        Date.now()
      )
      const linked = (await q('SELECT asset_id FROM famila_memory_asset_links WHERE cognition_id=?', id)).rows
      await q('DELETE FROM famila_memory_asset_links WHERE cognition_id=?', id)
      const hasPersonaAnchors = this.db.isPostgres
        ? (
            await q(
              "SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='famila_persona_anchors' LIMIT 1"
            )
          ).rows.length > 0
        : (await q("SELECT 1 FROM sqlite_master WHERE type='table' AND name='famila_persona_anchors' LIMIT 1")).rows
            .length > 0
      const hasCharacterCard = this.db.isPostgres
        ? (
            await q(
              "SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='famila_character_card' AND column_name='avatar_asset_id' LIMIT 1"
            )
          ).rows.length > 0
        : (await q('PRAGMA table_info(famila_character_card)')).rows.some((c: any) => c.name === 'avatar_asset_id')
      for (const { asset_id } of linked) {
        if (hasPersonaAnchors) {
          const anchored = (await q('SELECT 1 FROM famila_persona_anchors WHERE asset_id=? LIMIT 1', asset_id)).rows
          if (anchored.length > 0) continue
        }
        if (hasCharacterCard) {
          const avatarRef = (await q('SELECT 1 FROM famila_character_card WHERE avatar_asset_id=? LIMIT 1', asset_id))
            .rows
          if (avatarRef.length > 0) continue
        }
        await q(
          `UPDATE famila_memory_assets SET status='deleted',sha256=id,caption=''
        WHERE id=? AND NOT EXISTS(SELECT 1 FROM famila_memory_asset_links WHERE asset_id=?)`,
          asset_id,
          asset_id
        )
      }
      for (const { id: key } of (
        await q('SELECT DISTINCT id FROM famila_cognition WHERE id=? OR origin=? OR target=?', id, id, id)
      ).rows) {
        await q('DELETE FROM famila_cognition_embeddings WHERE cognition_id=?', key)
        await q('DELETE FROM famila_cognition_terms WHERE id=?', key)
        await q('DELETE FROM famila_cognition WHERE id=?', key)
      }
      await this.watcher?.(q, id, version + 1, row.title, '归档', 'owner-delete')
    })
    if (action === 'delete') await this.assets.purgeDeleted()
    return { ok: true }
  }

  async indexMissing(signal?: AbortSignal) {
    if (!this.embed) return
    const rows: Entry[] = (
      await this.db.all(
        current +
          ` AND c.state<>'过时' AND NOT EXISTS
      (SELECT 1 FROM famila_cognition_embeddings v WHERE v.cognition_id=c.id AND v.version=c.version AND v.model=?)`,
        embeddingModel
      )
    ).filter((r: Entry) => !isInternalLinkEdge(r))
    for (let i = 0; i < rows.length; i += 8) {
      signal?.throwIfAborted()
      const batch = rows.slice(i, i + 8)
      const vectors = await this.embed(batch.map(indexText))
      if (vectors.length !== batch.length) throw Error('向量数量不符')
      await this.db.transaction(async (q) => {
        for (const [j, r] of batch.entries()) {
          signal?.throwIfAborted()
          await q(
            `INSERT INTO famila_cognition_embeddings SELECT id,version,?,768,?,? FROM famila_cognition
            WHERE id=? AND latest=1 AND version=? AND updated=? ON CONFLICT DO NOTHING`,
            embeddingModel,
            JSON.stringify(unit(vectors[j])),
            Date.now(),
            r.id,
            r.version,
            r.updated
          )
        }
      })
    }
  }

  async recall(text: string, facts: unknown = [], awake = false) {
    const free = awake && text.startsWith('自由联想时段')
    const rows = await this.db.all(
      `SELECT r.*,v.vector_json FROM (${current} AND c.state<>'过时') r
      LEFT JOIN famila_cognition_embeddings v ON v.cognition_id=r.id AND v.version=r.version AND v.model=?`,
      embeddingModel
    )
    if (!rows.length) return []
    const candidates = rows.filter((r) => !isInternalLinkEdge(r))
    if (!candidates.length) return []
    const focus = normalize(text.slice(0, 800))
    const vector =
      !free && focus && this.embed && candidates.some((r) => r.vector_json)
        ? await this.embed([focus])
            .then((v) => unit(v[0]))
            .catch(() => undefined)
        : undefined
    const words = [...new Set(tokens(focus))].filter(
      (w) =>
        w.length >= 2 &&
        !/^(那个|之前|我们|这个|什么|一下|我的|想起|还是|记得|怎么|继续|可以|现在|一个|时候|自己|你还|你说)$/.test(w)
    )
    const docs = candidates.map((r) => tokens(indexText(r)))
    const avg = docs.reduce((n, d) => n + d.length, 0) / candidates.length || 1
    const idf = words.map((w) =>
      Math.log(
        1 +
          (candidates.length - docs.filter((d) => d.includes(w)).length + 0.5) /
            (docs.filter((d) => d.includes(w)).length + 0.5)
      )
    )
    const ranked = candidates
      .map((r, i) => {
        const exact = [r.title, ...JSON.parse(r.aliases)].some(
          (s) => s.length >= 2 && (focus.includes(normalize(s)) || (focus.length >= 3 && normalize(s).includes(focus)))
        )
        let matches = 0
        const bm = words.reduce((n, w, j) => {
          const tf = docs[i].filter((t) => t === w).length
          if (tf) matches++
          return n + (idf[j] * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * docs[i].length) / avg))
        }, 0)
        const cos =
          vector && r.vector_json
            ? JSON.parse(r.vector_json).reduce((n: number, x: number, j: number) => n + x * vector[j], 0)
            : 0
        const specific = words.some(
          (w) =>
            docs[i].includes(w) &&
            w.length >= 2 &&
            docs.filter((d) => d.includes(w)).length === 1 &&
            !/^(真的|可以|看到|感觉|觉得|说过|用户|聊天|之前|喜欢|今天|一起|想要|知道|时候)$/.test(w)
        )
        const relevant =
          exact ||
          matches >= 2 ||
          (matches === 1 &&
            (cos >= 0.56 || (specific && cos >= 0.46) || words.some((w) => w.length >= 2 && r.title.includes(w)))) ||
          cos >= 0.74
        const score =
          (exact ? 10 : 0) +
          Math.min(3, bm) +
          cos * 3 +
          r.importance * 0.35 +
          0.15 * Math.exp((r.updated - Date.now()) / 2592000000)
        return { r, score, relevant: free ? r.importance >= 0.65 : relevant }
      })
      .sort((a, b) => b.score - a.score)
    const chosen = ranked.filter((x) => x.relevant).map((x) => x.r)
    const direct = new Set(chosen.map((r) => r.id))
    for (const edge of rows.filter((r) => r.kind === '关系' && (direct.has(r.origin) || direct.has(r.target)))) {
      const next = candidates.find((r) => r.id === (direct.has(edge.origin) ? edge.target : edge.origin))
      if (next && !chosen.includes(next)) chosen.push(next)
    }
    const result: Array<{ id: string; title: string; [k: string]: unknown }> = []
    const known = normalize(JSON.stringify(facts ?? [])).replace(/[\s，。！？、]/g, '')
    const sourceFacts = new Set<number>(
      (Array.isArray(facts) ? facts : []).flatMap((f) =>
        Array.isArray(f?.sourceEntryIds) ? f.sourceEntryIds.map(Number) : []
      )
    )
    const unique = (s: string) =>
      s && !known.includes(normalize(s).replace(/[\s，。！？、]/g, '')) ? s.slice(0, 85) : undefined
    const links = await this.db.all('SELECT cognition_id,asset_id FROM famila_memory_asset_links ORDER BY created_at')
    const pins = candidates.filter((r) => r.pinned && !chosen.includes(r)).slice(0, 2)
    const order = chosen.length ? [chosen[0], ...pins, ...chosen.slice(1)] : pins
    for (const r of order) {
      if (result.length >= (awake ? 2 : 3)) break
      const d = JSON.parse(r.details_json)
      const images = links.filter((l) => l.cognition_id === r.id).map((l) => l.asset_id)
      const item: any = { id: r.id, title: r.title, kind: r.kind, basis: r.basis, state: r.state }
      if (r.pinned) item.pinned = true
      if (pins.includes(r)) {
        item.summary = unique(d.ownerFact || r.summary)?.slice(0, 48)
      } else {
        item.appearance = unique(d.appearance)
        item.impression = unique(d.impression)
        if (images.length) {
          item.imageCount = images.length
          item.assetId = images[0]
        }
        const alreadyKnown = d.sourceEntryIds?.some((id: unknown) => typeof id === 'number' && sourceFacts.has(id))
        if (d.ownerFact || r.request === 'owner-correction' || !alreadyKnown || item.appearance) {
          item.summary = unique(d.ownerFact || r.summary)
          if (item.summary === item.appearance) delete item.summary
        }
        const update = (d.updates as string[] | undefined)?.slice().reverse().map(unique).filter(Boolean).join('；').slice(0, 100)
        if (update && update !== item.summary) item.update = update
        if (!item.appearance && !item.impression && !item.summary && !item.update && !images.length && !r.pinned) {
          if (direct.has(r.id) && chosen.some((x) => !direct.has(x.id))) item.related = true
          else continue
        }
        if (r.promise_stage) item.stage = r.promise_stage
      }
      if (d.occurredAt) item.occurredAt = d.occurredAt
      // Preserve identity and visual facts ahead of impressions when space runs short.
      if (JSON.stringify([...result, item]).length > 600) delete item.occurredAt
      if (JSON.stringify([...result, item]).length > 600) delete item.impression
      for (const field of ['appearance', 'update', 'summary']) {
        const excess = JSON.stringify([...result, item]).length - 600
        if (excess <= 0) break
        if (item[field]?.length > 24) item[field] = item[field].slice(0, Math.max(24, item[field].length - excess))
      }
      if (JSON.stringify([...result, item]).length <= 600) result.push(item)
    }
    return result
  }

  async history(id: string) {
    return this.db.all('SELECT * FROM famila_cognition WHERE id=? ORDER BY version DESC LIMIT 8', id)
  }

  async questions(): Promise<string[]> {
    const rows: Entry[] = await this.db.all(`${current} AND c.state='有争议' ORDER BY c.updated DESC LIMIT 3`)
    return rows.map(
      (row) =>
        '仍有争议，哪些证据会改变我的理解？「' +
        [row.originName, row.title, row.targetName].filter(Boolean).join(' → ') +
        '」'
    )
  }

  async overview(all = false) {
    const visibleFilter = `${current} AND NOT (c.kind='关系' AND c.title='相关' AND c.summary='同一主题的关联档案')`
    const counts = await this.db.all(`SELECT kind,COUNT(*) AS n FROM (${visibleFilter}) visible GROUP BY kind`)
    const entries: Entry[] = await this.db.all(`${visibleFilter} ORDER BY c.updated DESC` + (all ? '' : ' LIMIT 40'))
    const revisions = await this.db.all(
      'SELECT id,title,kind,version,summary,basis,state,updated,reason,source,quote,request FROM famila_cognition WHERE latest=0 OR state=? ORDER BY updated DESC LIMIT 20',
      '归档'
    )
    return { counts, entries, revisions }
  }

  tools(): SceneTool[] {
    return [
      {
        name: '查阅认知',
        toolId: 'recall_cognition',
        readOnly: true,
        brief: '按主题回想往事、关系或找留存的图',
        description: '检索认知，历史查询用条目编号。',
        fields: ['查询'],
        optionalFields: ['模式'],
        fieldEnums: { 模式: ['检索', '历史', '参考图'] },
        execute: async (fields) => {
          if (fields.模式 === '参考图') {
            const focus = normalize(fields.查询)
            const images = (await this.assets?.list()) ?? []
            return {
              images: images.filter((a) => focus === '近期' || normalize(a.caption).includes(focus)).slice(0, 12)
            }
          }
          if (fields.模式 === '历史') return { versions: await this.history(fields.查询) }
          const entries = await this.search(fields.查询, 4)
          return {
            entries: await Promise.all(entries.map((row) => this.detail(row))),
            relations: await this.related(entries)
          }
        }
      },
      {
        name: '整理认知',
        toolId: 'save_cognition',
        brief: '有意记下重要的新理解',
        description: '日常不用记。修订同类同名内容需当前版本和原因。关系以关系名为标题，起点终点填已有编号。用户陈述和文档摘录须附本轮逐字短引文。区分陈述、推测与个人理解，冲突可标有争议。',
        fields: ['类型', '标题', '摘要', '依据'],
        optionalFields: ['起点', '终点', '状态', '版本', '原因', '引文', '别名', '约定阶段', '任务回执'],
        fieldEnums: { 类型: kinds, 依据: bases, 状态: states, 约定阶段: stages },
        validateReply: ({ userMessage, script, reply, observations }) => {
          if (observations.some((o) => o.tool === '整理认知' && (o.result as { ok?: boolean })?.ok === true)) return
          const narrative = userMessage ? script?.split(userMessage).join('') : script
          const claim =
            /(?:已经?|刚刚?|成功).{0,6}(?:归档|写进|写入|存入|保存到|更新|修订).{0,8}(?:知识库|认知库|对象档案|关系档案)|(?:知识库|认知库|对象档案|关系档案).{0,12}(?:保存成功|已更新|已归档|写入成功)/
          if (claimsWrite([narrative, reply].join('\n'), claim))
            return '本轮没有认知库写入成功的回执，不能声称已修改。如需写入请先实际调用 save_cognition。'
        },
        execute: (fields, ctx) =>
          this.write(fields, ctx.requestId || ctx.idempotencyKey, ctx.evidence, {
            aliases: fields.别名
              ?.split(/[,，、]/)
              .map((s) => s.trim())
              .filter(Boolean),
            stage: fields.约定阶段,
            receipt: fields.任务回执
          })
      }
    ]
  }
}
