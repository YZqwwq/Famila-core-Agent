import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import { checkImageSignature, MediaStore, mediaError, mediaLimit, withImageDecoder } from './mediaStore'
import { GENERATED_IMAGE_ID_RE, type GeneratedMediaStore } from './imageGeneration'
import { redactText } from './activityLog'

export async function initializeMemoryAssetsTable(q: Query) {
  await q(`CREATE TABLE IF NOT EXISTS famila_memory_assets (
    id TEXT PRIMARY KEY, sha256 TEXT UNIQUE NOT NULL, source_media_id TEXT, mime TEXT NOT NULL,
    width INTEGER, height INTEGER, bytes INTEGER NOT NULL, path TEXT, thumb_path TEXT,
    caption TEXT, status TEXT NOT NULL, created_at DOUBLE PRECISION)`)
}

export async function initializeMemory(q: Query, postgres: boolean) {
  const columns = (
    await q(
      postgres
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='famila_cognition'"
        : 'PRAGMA table_info(famila_cognition)'
    )
  ).rows
  for (const [name, definition] of Object.entries({
    aliases: "TEXT NOT NULL DEFAULT '[]'",
    importance: 'REAL NOT NULL DEFAULT 0.5 CHECK (importance BETWEEN 0 AND 1)',
    pinned: 'INTEGER NOT NULL DEFAULT 0',
    promise_stage: "TEXT NOT NULL DEFAULT ''",
    receipt_ref: "TEXT NOT NULL DEFAULT ''",
    details_json: "TEXT NOT NULL DEFAULT '{}'"
  }))
    if (!columns.some((c) => c.name === name))
      await q('ALTER TABLE famila_cognition ADD COLUMN ' + name + ' ' + definition)
  await initializeMemoryAssetsTable(q)
  await q(`CREATE TABLE IF NOT EXISTS famila_memory_asset_links (
    cognition_id TEXT, asset_id TEXT REFERENCES famila_memory_assets(id), role TEXT, created_at DOUBLE PRECISION,
    PRIMARY KEY(cognition_id,asset_id))`)
  await q(`CREATE TABLE IF NOT EXISTS famila_cognition_embeddings (
    cognition_id TEXT, version INTEGER, model TEXT, dim INTEGER, vector_json TEXT, updated_at DOUBLE PRECISION,
    PRIMARY KEY(cognition_id,version,model))`)
  await q(`CREATE TABLE IF NOT EXISTS famila_memory_tombstones (
    id TEXT PRIMARY KEY, fingerprint TEXT, kind TEXT, title TEXT, aliases TEXT, source_entry_ids_json TEXT, created_at DOUBLE PRECISION)`)
  await q(`CREATE TABLE IF NOT EXISTS famila_memory_cursors (
    id INTEGER PRIMARY KEY CHECK(id=1), last_entry_id INTEGER DEFAULT 0, last_session_run_at DOUBLE PRECISION DEFAULT 0,
    last_nightly_run_at DOUBLE PRECISION DEFAULT 0, pending_retry_at DOUBLE PRECISION DEFAULT 0,
    failures INTEGER DEFAULT 0, last_error TEXT DEFAULT '',
    last_direct_entry_id INTEGER DEFAULT 0, nightly_failures INTEGER DEFAULT 0, nightly_retry_at DOUBLE PRECISION DEFAULT 0)`)
  const cursorCols = (
    await q(
      postgres
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='famila_memory_cursors'"
        : 'PRAGMA table_info(famila_memory_cursors)'
    )
  ).rows
  for (const [name, definition] of Object.entries({
    last_direct_entry_id: 'INTEGER DEFAULT 0',
    nightly_failures: 'INTEGER DEFAULT 0',
    nightly_retry_at: 'DOUBLE PRECISION DEFAULT 0'
  }))
    if (!cursorCols.some((c) => c.name === name))
      await q('ALTER TABLE famila_memory_cursors ADD COLUMN ' + name + ' ' + definition)
  await q('INSERT INTO famila_memory_cursors(id) VALUES(1) ON CONFLICT DO NOTHING')
}

const hash = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')
export class MemoryAssets {
  constructor(
    private db: HdsiDatabase,
    readonly media: MediaStore,
    private dir: string,
    readonly owner: boolean,
    readonly generated?: GeneratedMediaStore
  ) {}

  async initialize() {
    await this.db.transaction(async (q) => {
      await initializeMemoryAssetsTable(q)
    })
  }

  async prepare(source: string, label: string, recent = true) {
    if (typeof label !== 'string' || !label.trim()) throw mediaError(404, '请填写图片说明')
    if (GENERATED_IMAGE_ID_RE.test(source) && this.generated) {
      const row = await this.generated.meta(source)
      if (!row || row.status === 'expired' || row.status === 'discarded' || Number(row.expires) <= Date.now()) throw mediaError(404, '生成图片不可用')
      const data = await this.generated.read(source)
      const thumb = await this.generated.read(source, true)
      return {
        source,
        caption: redactText(label).slice(0, 200),
        sha: hash(data),
        data,
        thumb,
        width: Number(row.width),
        height: Number(row.height),
        role: 'generated' as const
      }
    }
    if (
      !/^img_[a-f0-9]{32}$/.test(source) ||
      (recent && !(await this.media.recent()).some((r) => r.id === source && r.status === 'active'))
    )
      throw mediaError(404, '请从近期已发送或已生成图片中选择')
    const [row] = await this.db.all('SELECT width,height FROM chat_media WHERE id=? AND message_id IS NOT NULL', source)
    if (!row) throw mediaError(404, '图片不可用')
    const data = await this.media.read(source)
    const thumb = await this.media.read(source, true)
    return {
      source,
      caption: redactText(label).slice(0, 200),
      sha: hash(data),
      data,
      thumb,
      width: row.width,
      height: row.height,
      role: 'reference' as const
    }
  }

  // Stage files within the serialized transaction. Never overwrite an existing asset.
  async persist(q: Query, input: Awaited<ReturnType<MemoryAssets['prepare']>>, created: string[]) {
    const { sha, data, thumb, source, caption, width, height } = input
    const [match] = (await q("SELECT id FROM famila_memory_assets WHERE sha256=? AND status='active'", sha)).rows
    if (match) return match.id as string
    const [usage] = (
      await q("SELECT COUNT(*) AS n,COALESCE(SUM(bytes),0) AS total FROM famila_memory_assets WHERE status='active'")
    ).rows
    const prefix = this.owner ? 'OWNER_MEMORY_' : 'TESTER_MEMORY_'
    if (
      +usage.n >= mediaLimit(prefix + 'COUNT', this.owner ? 200 : 20) ||
      +usage.total + data.length + thumb.length > mediaLimit(prefix + 'BYTES', (this.owner ? 100 : 15) * 1024 ** 2)
    )
      throw mediaError(507, '永久参考图配额不足')
    const id = 'memimg_' + randomUUID().replaceAll('-', '')
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    for (const [suffix, buf] of [
      ['.webp', data],
      ['.thumb.webp', thumb]
    ] as const) {
      const path = join(this.dir, id + suffix)
      created.push(path)
      await writeFile(path, buf, { flag: 'wx', mode: 0o600 })
    }
    await q(
      "INSERT INTO famila_memory_assets VALUES(?,?,?,'image/webp',?,?,?,?,?,?,'active',?)",
      id,
      sha,
      source,
      width,
      height,
      data.length + thumb.length,
      id + '.webp',
      id + '.thumb.webp',
      caption,
      Date.now()
    )
    return id
  }
  async transaction<T>(fn: (q: Query, created: string[]) => Promise<T>) {
    const created: string[] = []
    try {
      return await this.db.transaction((q) => fn(q, created))
    } catch (e) {
      await Promise.allSettled(created.map((path) => unlink(path)))
      throw e
    }
  }
  async link(q: Query, id: string, asset: string, role = 'reference') {
    if (
      !(await q("SELECT id FROM famila_cognition WHERE latest=1 AND state NOT IN ('归档','过时') AND id=?", id)).rows
        .length
    )
      throw mediaError(404, '记忆不存在')
    await q('INSERT INTO famila_memory_asset_links VALUES(?,?,?,?) ON CONFLICT DO NOTHING', id, asset, role, Date.now())
  }
  async archive(source: string, label: string, id?: string, role?: string) {
    const file = await this.prepare(source, label)
    return this.transaction(async (q, created) => {
      const asset = await this.persist(q, file, created)
      if (id) await this.link(q, id, asset, role ?? file.role)
      return asset
    })
  }
  /** Decode and prepare an uploaded image buffer for atomic transaction persistence. */
  async prepareUpload(raw: Buffer, label: string, sourceTag = 'persona_upload') {
    if (!Buffer.isBuffer(raw) || raw.length === 0) throw mediaError(400, '图片内容为空')
    if (raw.length > mediaLimit('UPLOAD_BYTES', 12 * 1024 * 1024)) throw mediaError(413, '图片体积过大（上限 12 MB）')
    checkImageSignature(raw)
    const { data, thumb, width, height } = await withImageDecoder(async () => {
      const base = sharp(raw, { failOn: 'error', limitInputPixels: 40_000_000 }).rotate()
      const main = await base
        .clone()
        .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 88 })
        .toBuffer({ resolveWithObject: true })
      const preview = await base
        .clone()
        .resize({ width: 360, height: 360, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78 })
        .toBuffer()
      return {
        data: main.data,
        thumb: preview,
        width: main.info.width,
        height: main.info.height
      }
    })
    return {
      source: sourceTag,
      caption: redactText(String(label || '视觉参考图')).slice(0, 200),
      sha: hash(data),
      data: Buffer.from(data),
      thumb: Buffer.from(thumb),
      width,
      height,
      role: 'reference' as const
    }
  }
  /** Persist a directly uploaded image buffer (e.g. persona visual anchor) permanently with SHA-256 dedup. */
  async archiveBuffer(raw: Buffer, label: string, sourceTag = 'persona_upload') {
    const prepared = await this.prepareUpload(raw, label, sourceTag)
    return this.transaction(async (q, created) => {
      const assetId = await this.persist(q, prepared, created)
      return { assetId, width: prepared.width, height: prepared.height }
    })
  }
  async list(id?: string) {
    return this.db.all(
      `SELECT a.id,a.caption,a.width,a.height,a.created_at${id ? ',l.role' : ''}
      FROM famila_memory_assets a ${id ? 'JOIN famila_memory_asset_links l ON a.id=l.asset_id' : ''}
      WHERE a.status='active'${id ? ' AND l.cognition_id=?' : ''} ORDER BY a.created_at DESC`,
      ...(id ? [id] : [])
    )
  }
  // Only model tools may resolve a truncated identifier. HTTP and disk reads always require a full ID.
  async readForScene(ref: unknown) {
    const invalid = () =>
      mediaError(404, '参考图编号无效，请核对本轮编号，或用 recall_cognition 查询近期参考图后重试。')
    if (typeof ref !== 'string' || !/^memimg_[a-f0-9]{16,32}$/i.test(ref)) throw invalid()
    let id = ref.toLowerCase()
    if (id.length < 39) {
      const matches = await this.db.all(
        "SELECT id FROM famila_memory_assets WHERE status='active' AND substr(id,1,?)=? LIMIT 2",
        id.length,
        id
      )
      if (matches.length !== 1) throw invalid()
      id = matches[0].id
    }
    return this.read(id)
  }

  async read(id: string, thumb = false) {
    if (
      typeof id !== 'string' ||
      !/^memimg_[a-f0-9]{32}$/.test(id) ||
      !(await this.db.all("SELECT id FROM famila_memory_assets WHERE id=? AND status='active'", id)).length
    )
      throw mediaError(404, '永久参考图不存在')
    return readFile(join(this.dir, id + (thumb ? '.thumb.webp' : '.webp'))).catch(() => {
      throw mediaError(410, '永久参考图不可读')
    })
  }
  async verify() {
    for (const row of await this.db.all("SELECT id,sha256 FROM famila_memory_assets WHERE status='active'")) {
      if (hash(await this.read(row.id)) !== row.sha256 || !(await this.read(row.id, true)).length)
        throw Error('永久参考图校验失败')
    }
  }
  async purgeDeleted() {
    for (const { id } of await this.db.all("SELECT id FROM famila_memory_assets WHERE status='deleted'")) {
      if (!/^memimg_[a-f0-9]{32}$/.test(id)) throw Error('无效参考图')
      // Recheck all known reference tables before unlinking files on disk.
      const stillReferenced = await this.db.transaction(async (q) => {
        const hasMemLinks = this.db.isPostgres
          ? (await q("SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='famila_memory_asset_links' LIMIT 1")).rows.length > 0
          : (await q("SELECT 1 FROM sqlite_master WHERE type='table' AND name='famila_memory_asset_links' LIMIT 1")).rows.length > 0
        if (hasMemLinks) {
          const memRef = (await q('SELECT 1 FROM famila_memory_asset_links WHERE asset_id=? LIMIT 1', id)).rows
          if (memRef.length > 0) return true
        }
        const hasAnchorTbl = this.db.isPostgres
          ? (await q("SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='famila_persona_anchors' LIMIT 1")).rows.length > 0
          : (await q("SELECT 1 FROM sqlite_master WHERE type='table' AND name='famila_persona_anchors' LIMIT 1")).rows.length > 0
        if (hasAnchorTbl) {
          const anchorRef = (await q('SELECT 1 FROM famila_persona_anchors WHERE asset_id=? LIMIT 1', id)).rows
          if (anchorRef.length > 0) return true
        }
        const hasAvatarCol = this.db.isPostgres
          ? (await q("SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='famila_character_card' AND column_name='avatar_asset_id' LIMIT 1")).rows.length > 0
          : (await q('PRAGMA table_info(famila_character_card)')).rows.some((c: any) => c.name === 'avatar_asset_id')
        if (hasAvatarCol) {
          const avatarRef = (await q('SELECT 1 FROM famila_character_card WHERE avatar_asset_id=? LIMIT 1', id)).rows
          if (avatarRef.length > 0) return true
        }
        return false
      })
      if (stillReferenced) continue
      for (const suffix of ['.webp', '.thumb.webp'])
        await unlink(join(this.dir, id + suffix)).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
      await this.db.run("DELETE FROM famila_memory_assets WHERE id=? AND status='deleted'", id)
    }
  }
}
