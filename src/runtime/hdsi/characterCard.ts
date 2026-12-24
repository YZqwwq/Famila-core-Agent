import { randomUUID } from 'node:crypto'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import type { MemoryAssets } from './memoryAssets'
import { mediaError } from './mediaStore'
import { redactText } from './activityLog'
import { familaStoryDefaults } from './persona'

export interface CharacterCardFields {
  characterName: string
  characterProfile: string
  perspective: string
  relationship: string
  world: string
  style: string
  location: string
  updatedAt: number
  avatarAssetId?: string
  avatarUpdatedAt?: number
}

export type AvatarSourceType = 'generated_media' | 'persona_anchor' | 'memory_image' | 'chat_media' | 'reset'

export interface PersonaAnchorImage {
  id: string
  /** Clean short alias exposed to the model (e.g. self_ref_01). */
  refId: string
  assetId: string
  label: string
  description: string
  width: number | null
  height: number | null
  sortOrder: number
  createdAt: number
  updatedAt: number
}

export interface PersonaCardSnapshot {
  card: CharacterCardFields
  anchors: PersonaAnchorImage[]
  availableAssets?: Array<{ id: string; caption: string; width: number | null; height: number | null; createdAt: number }>
}

export interface PersonaAnchorTurnSnapshot {
  anchors: PersonaAnchorImage[]
  resolve(refOrId: string): PersonaAnchorImage | undefined
}

const MAX_ANCHORS = 8
const ANCHOR_ID_RE = /^pimg_[0-9a-f]{32}$/
const SHORT_REF_RE = /^self_ref_(\d{1,2})$/i
const MEMIMG_ID_RE = /^memimg_[0-9a-f]{32}$/i

function detectAvatarMime(buf: Buffer): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png'
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg'
  }
  return 'image/webp'
}

const FIELD_LIMITS: Record<keyof Omit<CharacterCardFields, 'updatedAt' | 'avatarAssetId' | 'avatarUpdatedAt'>, number> = {
  characterName: 80,
  characterProfile: 4000,
  perspective: 2000,
  relationship: 1200,
  world: 1200,
  style: 1200,
  location: 240
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\r\n/g, '\n').trim().slice(0, maxLen)
}

function parseLegacyStorySetting(
  row: any,
  defaults: typeof familaStoryDefaults
): Omit<CharacterCardFields, 'updatedAt' | 'avatarAssetId' | 'avatarUpdatedAt'> | null {
  if (!row || typeof row !== 'object') return null
  let setting: any = row.setting
  if (typeof setting === 'string') {
    try {
      setting = JSON.parse(setting)
    } catch {
      setting = null
    }
  }
  const hasJsonSetting = setting && typeof setting === 'object'
  const charObj = hasJsonSetting && setting.character && typeof setting.character === 'object' ? setting.character : null

  const rawName = charObj?.name ?? row.characterName ?? row.character_name
  const rawProfile = charObj?.profile ?? row.characterProfile ?? row.character_profile
  const rawPerspective = hasJsonSetting ? setting.perspective : row.perspective
  const rawRelationship = hasJsonSetting ? setting.relationship : row.relationship
  const rawWorld = hasJsonSetting ? setting.world : row.world
  const rawStyle = hasJsonSetting ? setting.style : row.style
  const rawLocation = hasJsonSetting ? setting.location : row.location

  if (
    rawName === undefined &&
    rawProfile === undefined &&
    rawPerspective === undefined &&
    rawRelationship === undefined &&
    rawWorld === undefined &&
    rawStyle === undefined &&
    rawLocation === undefined
  ) {
    return null
  }

  return {
    characterName: cleanText(rawName ?? defaults.characterName, FIELD_LIMITS.characterName),
    characterProfile: cleanText(rawProfile ?? defaults.characterProfile, FIELD_LIMITS.characterProfile),
    perspective: cleanText(rawPerspective ?? defaults.perspective, FIELD_LIMITS.perspective),
    relationship: cleanText(rawRelationship ?? defaults.relationship, FIELD_LIMITS.relationship),
    world: cleanText(rawWorld ?? defaults.world, FIELD_LIMITS.world),
    style: cleanText(rawStyle ?? defaults.style, FIELD_LIMITS.style),
    location: cleanText(rawLocation ?? defaults.location, FIELD_LIMITS.location)
  }
}

function matchesDefaults(card: CharacterCardFields, defaults: typeof familaStoryDefaults): boolean {
  return (
    card.characterName === cleanText(defaults.characterName, FIELD_LIMITS.characterName) &&
    card.characterProfile === cleanText(defaults.characterProfile, FIELD_LIMITS.characterProfile) &&
    card.perspective === cleanText(defaults.perspective, FIELD_LIMITS.perspective) &&
    card.relationship === cleanText(defaults.relationship, FIELD_LIMITS.relationship) &&
    card.world === cleanText(defaults.world, FIELD_LIMITS.world) &&
    card.style === cleanText(defaults.style, FIELD_LIMITS.style) &&
    card.location === cleanText(defaults.location, FIELD_LIMITS.location)
  )
}

export class CharacterCardStore {
  private card: CharacterCardFields = {
    ...familaStoryDefaults,
    updatedAt: 0,
    avatarAssetId: '',
    avatarUpdatedAt: 0
  }

  constructor(
    private readonly db: HdsiDatabase,
    private readonly assets?: MemoryAssets,
    private readonly defaults: typeof familaStoryDefaults = familaStoryDefaults
  ) {}

  private async tableExists(q: Query, name: string): Promise<boolean> {
    if (this.db.isPostgres) {
      const r = await q(
        'SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name=? LIMIT 1',
        name
      )
      return r.rows.length > 0
    }
    const r = await q("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1", name)
    return r.rows.length > 0
  }

  private async loadActiveLegacyStory(
    q: Query
  ): Promise<{ id: string; updatedAtMs: number; fields: Omit<CharacterCardFields, 'updatedAt' | 'avatarAssetId' | 'avatarUpdatedAt'> } | null> {
    if (!(await this.tableExists(q, 'interlude_story'))) return null
    const cols = this.db.isPostgres
      ? (
          await q(
            "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='interlude_story'"
          )
        ).rows.map((r: any) => String(r.name))
      : (await q('PRAGMA table_info(interlude_story)')).rows.map((r: any) => String(r.name))
    const hasStatus = cols.includes('status')
    const hasUpdatedAt = cols.includes('updatedAt')
    const orderClause = hasUpdatedAt ? 'ORDER BY "updatedAt" DESC, id DESC' : 'ORDER BY id DESC'
    let row: any
    if (hasStatus) {
      row = (await q(`SELECT * FROM interlude_story WHERE status='active' ${orderClause} LIMIT 1`)).rows[0]
    }
    if (!row) {
      row = (await q(`SELECT * FROM interlude_story ${orderClause} LIMIT 1`)).rows[0]
    }
    const fields = parseLegacyStorySetting(row, this.defaults)
    if (!fields) return null
    let updatedAtMs = 0
    if (row?.updatedAt != null) {
      if (row.updatedAt instanceof Date) updatedAtMs = row.updatedAt.getTime()
      else if (typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt)) updatedAtMs = row.updatedAt
      else {
        const parsed = Date.parse(String(row.updatedAt))
        if (Number.isFinite(parsed)) updatedAtMs = parsed
      }
    }
    return { id: String(row.id ?? ''), updatedAtMs, fields }
  }

  async initialize() {
    await this.db.transaction(async (q) => {
      await q(`CREATE TABLE IF NOT EXISTS famila_character_card (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        character_name TEXT NOT NULL DEFAULT '',
        character_profile TEXT NOT NULL DEFAULT '',
        perspective TEXT NOT NULL DEFAULT '',
        relationship TEXT NOT NULL DEFAULT '',
        world TEXT NOT NULL DEFAULT '',
        style TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        updated_at DOUBLE PRECISION NOT NULL DEFAULT 0,
        migrated_from_story_id TEXT NOT NULL DEFAULT '',
        migration_version INTEGER NOT NULL DEFAULT 0,
        edited_in_direct INTEGER NOT NULL DEFAULT 0,
        avatar_asset_id TEXT NOT NULL DEFAULT '',
        avatar_updated_at DOUBLE PRECISION NOT NULL DEFAULT 0
      )`)
      const cardCols = this.db.isPostgres
        ? (
            await q(
              "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='famila_character_card'"
            )
          ).rows.map((r: any) => String(r.name))
        : (await q('PRAGMA table_info(famila_character_card)')).rows.map((r: any) => String(r.name))
      if (!cardCols.includes('migrated_from_story_id')) {
        await q("ALTER TABLE famila_character_card ADD COLUMN migrated_from_story_id TEXT NOT NULL DEFAULT ''")
      }
      if (!cardCols.includes('migration_version')) {
        await q('ALTER TABLE famila_character_card ADD COLUMN migration_version INTEGER NOT NULL DEFAULT 0')
      }
      if (!cardCols.includes('edited_in_direct')) {
        await q('ALTER TABLE famila_character_card ADD COLUMN edited_in_direct INTEGER NOT NULL DEFAULT 0')
      }
      if (!cardCols.includes('avatar_asset_id')) {
        await q("ALTER TABLE famila_character_card ADD COLUMN avatar_asset_id TEXT NOT NULL DEFAULT ''")
      }
      if (!cardCols.includes('avatar_updated_at')) {
        await q('ALTER TABLE famila_character_card ADD COLUMN avatar_updated_at DOUBLE PRECISION NOT NULL DEFAULT 0')
      }

      await q(`CREATE TABLE IF NOT EXISTS famila_persona_anchors (
        id TEXT PRIMARY KEY,
        asset_id TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at DOUBLE PRECISION NOT NULL,
        updated_at DOUBLE PRECISION NOT NULL
      )`)
      await q('CREATE INDEX IF NOT EXISTS famila_persona_anchors_order ON famila_persona_anchors(sort_order, created_at)')
      // Clean any historical duplicate asset_id bindings before enforcing uniqueness.
      await q(`DELETE FROM famila_persona_anchors WHERE id NOT IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY asset_id ORDER BY sort_order ASC, created_at ASC, id ASC) AS rn
          FROM famila_persona_anchors
        ) t WHERE rn = 1
      )`)
      await q('CREATE UNIQUE INDEX IF NOT EXISTS famila_persona_anchors_asset_uidx ON famila_persona_anchors(asset_id)')

      const existing = (await q('SELECT * FROM famila_character_card WHERE id=1')).rows[0]
      if (existing) {
        this.card = this.rowToCard(existing)
        const migVer = Number(existing.migration_version ?? 0)
        const editedInDirect = Number(existing.edited_in_direct ?? 0) > 0
        if (!editedInDirect) {
          const legacy = await this.loadActiveLegacyStory(q)
          const legacyIsNewer = legacy && legacy.updatedAtMs > Number(existing.updated_at ?? 0)
          const needsInitialBackfill = migVer < 1 && matchesDefaults(this.card, this.defaults) && Boolean(legacy)
          if (legacy && (needsInitialBackfill || legacyIsNewer)) {
            const syncTs = Math.max(Date.now(), legacy.updatedAtMs)
            await q(
              `UPDATE famila_character_card
               SET character_name=?, character_profile=?, perspective=?, relationship=?, world=?, style=?, location=?,
                   updated_at=?, migrated_from_story_id=?, migration_version=1
               WHERE id=1`,
              legacy.fields.characterName,
              legacy.fields.characterProfile,
              legacy.fields.perspective,
              legacy.fields.relationship,
              legacy.fields.world,
              legacy.fields.style,
              legacy.fields.location,
              syncTs,
              legacy.id
            )
            this.card = {
              ...legacy.fields,
              updatedAt: syncTs,
              avatarAssetId: this.card.avatarAssetId || '',
              avatarUpdatedAt: this.card.avatarUpdatedAt || 0
            }
          } else if (migVer < 1) {
            await q('UPDATE famila_character_card SET migration_version=1 WHERE id=1')
          }
        }
        return
      }

      const legacy = await this.loadActiveLegacyStory(q)
      const seed = legacy?.fields ?? {
        characterName: cleanText(this.defaults.characterName, FIELD_LIMITS.characterName),
        characterProfile: cleanText(this.defaults.characterProfile, FIELD_LIMITS.characterProfile),
        perspective: cleanText(this.defaults.perspective, FIELD_LIMITS.perspective),
        relationship: cleanText(this.defaults.relationship, FIELD_LIMITS.relationship),
        world: cleanText(this.defaults.world, FIELD_LIMITS.world),
        style: cleanText(this.defaults.style, FIELD_LIMITS.style),
        location: cleanText(this.defaults.location, FIELD_LIMITS.location)
      }
      const now = Math.max(Date.now(), legacy?.updatedAtMs ?? 0)
      await q(
        `INSERT INTO famila_character_card
         (id, character_name, character_profile, perspective, relationship, world, style, location, updated_at, migrated_from_story_id, migration_version, edited_in_direct)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`,
        seed.characterName,
        seed.characterProfile,
        seed.perspective,
        seed.relationship,
        seed.world,
        seed.style,
        seed.location,
        now,
        legacy?.id ?? ''
      )
      this.card = { ...seed, updatedAt: now, avatarAssetId: '', avatarUpdatedAt: 0 }
    })
  }

  private rowToCard(row: any): CharacterCardFields {
    return {
      characterName: String(row.character_name ?? ''),
      characterProfile: String(row.character_profile ?? ''),
      perspective: String(row.perspective ?? ''),
      relationship: String(row.relationship ?? ''),
      world: String(row.world ?? ''),
      style: String(row.style ?? ''),
      location: String(row.location ?? ''),
      updatedAt: Number(row.updated_at ?? 0),
      avatarAssetId: String(row.avatar_asset_id ?? ''),
      avatarUpdatedAt: Number(row.avatar_updated_at ?? 0)
    }
  }

  get(): CharacterCardFields {
    return { ...this.card }
  }

  async refreshFromDb(): Promise<CharacterCardFields> {
    const [row] = await this.db.all('SELECT * FROM famila_character_card WHERE id=1')
    if (row) this.card = this.rowToCard(row)
    return this.get()
  }

  /** Optimistically update perspective inside an existing transaction (used by SelfPersonaEvolution). */
  async updatePerspectiveInTransaction(q: Query, before: string, after: string): Promise<boolean> {
    const cleanAfter = cleanText(after, FIELD_LIMITS.perspective)
    const now = Date.now()
    const res = await q(
      'UPDATE famila_character_card SET perspective=?, updated_at=?, edited_in_direct=1 WHERE id=1 AND perspective=?',
      cleanAfter,
      now,
      before
    )
    return res.changes === 1
  }

  setCachedPerspective(perspective: string, updatedAt = Date.now()) {
    this.card = { ...this.card, perspective: cleanText(perspective, FIELD_LIMITS.perspective), updatedAt }
  }

  async update(patch: Partial<Omit<CharacterCardFields, 'updatedAt' | 'avatarAssetId' | 'avatarUpdatedAt'>>): Promise<CharacterCardFields> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw mediaError(400, '人物设定卡格式无效')
    }
    const next: CharacterCardFields = {
      characterName:
        'characterName' in patch ? cleanText(patch.characterName, FIELD_LIMITS.characterName) : this.card.characterName,
      characterProfile:
        'characterProfile' in patch
          ? cleanText(patch.characterProfile, FIELD_LIMITS.characterProfile)
          : this.card.characterProfile,
      perspective:
        'perspective' in patch ? cleanText(patch.perspective, FIELD_LIMITS.perspective) : this.card.perspective,
      relationship:
        'relationship' in patch ? cleanText(patch.relationship, FIELD_LIMITS.relationship) : this.card.relationship,
      world: 'world' in patch ? cleanText(patch.world, FIELD_LIMITS.world) : this.card.world,
      style: 'style' in patch ? cleanText(patch.style, FIELD_LIMITS.style) : this.card.style,
      location: 'location' in patch ? cleanText(patch.location, FIELD_LIMITS.location) : this.card.location,
      updatedAt: Date.now(),
      avatarAssetId: this.card.avatarAssetId || '',
      avatarUpdatedAt: this.card.avatarUpdatedAt || 0
    }
    await this.db.run(
      `UPDATE famila_character_card
       SET character_name=?, character_profile=?, perspective=?, relationship=?, world=?, style=?, location=?, updated_at=?, migration_version=1, edited_in_direct=1
       WHERE id=1`,
      next.characterName,
      next.characterProfile,
      next.perspective,
      next.relationship,
      next.world,
      next.style,
      next.location,
      next.updatedAt
    )
    this.card = next
    return this.get()
  }

  async listAnchors(): Promise<PersonaAnchorImage[]> {
    if (!this.assets) return []
    const rows = await this.db.all(
      `SELECT p.id, p.asset_id, p.label, p.description, p.sort_order, p.created_at, p.updated_at,
              a.width, a.height
       FROM famila_persona_anchors p
       JOIN famila_memory_assets a ON a.id = p.asset_id AND a.status = 'active'
       ORDER BY p.sort_order ASC, p.created_at ASC, p.id ASC`
    )
    return rows.map((r: any, idx: number) => ({
      id: String(r.id),
      refId: `self_ref_${String(idx + 1).padStart(2, '0')}`,
      assetId: String(r.asset_id),
      label: String(r.label ?? ''),
      description: String(r.description ?? ''),
      width: r.width != null ? Number(r.width) : null,
      height: r.height != null ? Number(r.height) : null,
      sortOrder: Number(r.sort_order ?? idx),
      createdAt: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0)
    }))
  }

  /** Capture a frozen per-turn map of self_ref_XX -> stable anchor so concurrent edits never shift targets mid-turn. */
  async buildTurnSnapshot(): Promise<PersonaAnchorTurnSnapshot> {
    const anchors = await this.listAnchors()
    const byRef = new Map<string, PersonaAnchorImage>()
    const byId = new Map<string, PersonaAnchorImage>()
    const byAsset = new Map<string, PersonaAnchorImage>()
    for (const a of anchors) {
      byRef.set(a.refId.toLowerCase(), a)
      byId.set(a.id.toLowerCase(), a)
      byAsset.set(a.assetId.toLowerCase(), a)
    }
    return {
      anchors,
      resolve(refOrId: string) {
        const key = String(refOrId ?? '').trim().toLowerCase()
        if (!key) return undefined
        return byRef.get(key) ?? byId.get(key) ?? byAsset.get(key)
      }
    }
  }

  async snapshot(includeAvailableAssets = false): Promise<PersonaCardSnapshot> {
    const anchors = await this.listAnchors()
    let availableAssets: PersonaCardSnapshot['availableAssets']
    if (includeAvailableAssets && this.assets) {
      const all = await this.assets.list()
      availableAssets = all.map((a: any) => ({
        id: String(a.id),
        caption: String(a.caption ?? ''),
        width: a.width != null ? Number(a.width) : null,
        height: a.height != null ? Number(a.height) : null,
        createdAt: Number(a.created_at ?? 0)
      }))
    }
    return {
      card: this.get(),
      anchors,
      ...(availableAssets ? { availableAssets } : {})
    }
  }

  private async upsertAnchorInTx(
    q: Query,
    assetId: string,
    label: string | undefined,
    description: string | undefined,
    fallbackDesc: string
  ): Promise<string> {
    const existing = (await q('SELECT id, label, description FROM famila_persona_anchors WHERE asset_id=?', assetId)).rows[0]
    const now = Date.now()
    if (existing) {
      const nextLabel =
        label !== undefined ? redactText(cleanText(label, 40) || '形象参考').slice(0, 40) : String(existing.label)
      const nextDesc =
        description !== undefined
          ? redactText(cleanText(description, 240)).slice(0, 240)
          : String(existing.description)
      await q('UPDATE famila_persona_anchors SET label=?, description=?, updated_at=? WHERE id=?', nextLabel, nextDesc, now, existing.id)
      return String(existing.id)
    }
    const countRow = (await q('SELECT COUNT(*) AS n, COALESCE(MAX(sort_order), -1) AS max_order FROM famila_persona_anchors')).rows[0]
    if (Number(countRow?.n ?? 0) >= MAX_ANCHORS) {
      throw mediaError(400, `人物设定卡最多绑定 ${MAX_ANCHORS} 张视觉参考图`)
    }
    const id = 'pimg_' + randomUUID().replaceAll('-', '')
    const cleanLabel = redactText(cleanText(label ?? '', 40) || '形象参考').slice(0, 40)
    const cleanDesc = redactText(cleanText(description ?? fallbackDesc, 240)).slice(0, 240)
    const sortOrder = Number(countRow?.max_order ?? -1) + 1
    await q(
      `INSERT INTO famila_persona_anchors (id, asset_id, label, description, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      assetId,
      cleanLabel,
      cleanDesc,
      sortOrder,
      now,
      now
    )
    return id
  }

  async addAnchorFromUpload(raw: Buffer, label: string, description = ''): Promise<PersonaAnchorImage> {
    if (!this.assets) throw mediaError(503, '当前未启用图片资产存储')
    const cleanLabel = redactText(cleanText(label, 40) || '形象参考').slice(0, 40)
    const cleanDesc = redactText(cleanText(description, 240)).slice(0, 240)
    const prepared = await this.assets.prepareUpload(raw, cleanDesc || cleanLabel, 'persona_upload')
    const anchorId = await this.assets.transaction(async (q, created) => {
      const assetId = await this.assets!.persist(q, prepared, created)
      return this.upsertAnchorInTx(q, assetId, cleanLabel, cleanDesc, cleanDesc)
    })
    const all = await this.listAnchors()
    const saved = all.find((a) => a.id === anchorId)
    if (!saved) throw mediaError(500, '人物参考图保存失败')
    return saved
  }

  async addAnchorFromExisting(sourceId: string, label?: string, description?: string): Promise<PersonaAnchorImage> {
    if (!this.assets) throw mediaError(503, '当前未启用图片资产存储')
    const trimmed = String(sourceId ?? '').trim()
    let anchorId: string

    if (MEMIMG_ID_RE.test(trimmed)) {
      anchorId = await this.assets.transaction(async (q) => {
        const row = (
          await q("SELECT id, caption FROM famila_memory_assets WHERE id=? AND status='active'", trimmed.toLowerCase())
        ).rows[0]
        if (!row) throw mediaError(404, '未找到该永久参考图')
        return this.upsertAnchorInTx(q, String(row.id), label, description, String(row.caption ?? ''))
      })
    } else {
      const labelForArchive = cleanText(label ?? description ?? '人物设定参考图', 80) || '人物设定参考图'
      const prepared = await this.assets.prepare(trimmed, labelForArchive)
      anchorId = await this.assets.transaction(async (q, created) => {
        const assetId = await this.assets!.persist(q, prepared, created)
        return this.upsertAnchorInTx(q, assetId, label, description, labelForArchive)
      })
    }

    const all = await this.listAnchors()
    const saved = all.find((a) => a.id === anchorId)
    if (!saved) throw mediaError(500, '人物参考图保存失败')
    return saved
  }

  async updateAnchor(
    id: string,
    patch: { label?: string; description?: string; sortOrder?: number }
  ): Promise<PersonaAnchorImage> {
    if (!ANCHOR_ID_RE.test(id)) throw mediaError(400, '参考图编号无效')
    const [row] = await this.db.all('SELECT * FROM famila_persona_anchors WHERE id=?', id)
    if (!row) throw mediaError(404, '未找到该人物参考图')
    const label =
      patch.label !== undefined ? redactText(cleanText(patch.label, 40) || '形象参考').slice(0, 40) : String(row.label)
    const description =
      patch.description !== undefined
        ? redactText(cleanText(patch.description, 240)).slice(0, 240)
        : String(row.description)
    const sortOrder =
      typeof patch.sortOrder === 'number' && Number.isInteger(patch.sortOrder) && patch.sortOrder >= 0
        ? patch.sortOrder
        : Number(row.sort_order ?? 0)
    await this.db.run(
      'UPDATE famila_persona_anchors SET label=?, description=?, sort_order=?, updated_at=? WHERE id=?',
      label,
      description,
      sortOrder,
      Date.now(),
      id
    )
    const all = await this.listAnchors()
    const updated = all.find((a) => a.id === id)
    if (!updated) throw mediaError(404, '未找到该人物参考图')
    return updated
  }

  async removeAnchor(id: string): Promise<{ deleted: boolean }> {
    if (!ANCHOR_ID_RE.test(id)) throw mediaError(400, '参考图编号无效')
    const result = await this.db.run('DELETE FROM famila_persona_anchors WHERE id=?', id)
    return { deleted: result.changes > 0 }
  }

  async findAnchor(refOrId: string): Promise<PersonaAnchorImage | undefined> {
    const clean = String(refOrId ?? '').trim()
    if (!clean) return undefined
    const anchors = await this.listAnchors()
    const shortMatch = SHORT_REF_RE.exec(clean)
    if (shortMatch) {
      const idx = Number(shortMatch[1]) - 1
      return anchors[idx]
    }
    if (ANCHOR_ID_RE.test(clean)) {
      return anchors.find((a) => a.id === clean)
    }
    if (MEMIMG_ID_RE.test(clean)) {
      return anchors.find((a) => a.assetId.toLowerCase() === clean.toLowerCase())
    }
    return undefined
  }

  async assertAnchorStillBound(anchorId: string): Promise<void> {
    const rows = await this.db.all('SELECT id FROM famila_persona_anchors WHERE id=?', anchorId)
    if (!rows.length) throw mediaError(404, '该人物参考图已被解绑，无法再用于生图或查看')
  }

  async readAnchorImage(
    refOrId: string,
    thumb = false,
    turnSnapshot?: PersonaAnchorTurnSnapshot
  ): Promise<{ anchor: PersonaAnchorImage; buffer: Buffer }> {
    if (!this.assets) throw mediaError(503, '当前未启用图片资产存储')
    const anchor = turnSnapshot ? turnSnapshot.resolve(refOrId) : await this.findAnchor(refOrId)
    if (!anchor) throw mediaError(404, '未找到对应的人物设定参考图，请核对编号（如 self_ref_01）')
    // Verify anchor is still bound in DB when using a frozen turn snapshot.
    if (turnSnapshot) {
      const stillBound = await this.db.all('SELECT id FROM famila_persona_anchors WHERE id=?', anchor.id)
      if (!stillBound.length) throw mediaError(404, '该人物参考图已被解绑，请重新查看最新参考图目录')
    }
    const buffer = await this.assets.read(anchor.assetId, thumb)
    return { anchor, buffer }
  }

  async setAvatarFromSource(
    sourceType: AvatarSourceType,
    sourceRef = '',
    note = '法弥拉头像',
    turnSnapshot?: PersonaAnchorTurnSnapshot
  ): Promise<{ ok: true; avatarAssetId: string; avatarUpdatedAt: number; reset?: boolean }> {
    if (sourceType === 'reset') {
      await this.db.run("UPDATE famila_character_card SET avatar_asset_id='', avatar_updated_at=0 WHERE id=1")
      this.card = { ...this.card, avatarAssetId: '', avatarUpdatedAt: 0 }
      return { ok: true, avatarAssetId: '', avatarUpdatedAt: 0, reset: true }
    }
    if (!this.assets) throw mediaError(503, '当前未启用图片资产存储')
    const trimmed = String(sourceRef ?? '').trim()
    if (!trimmed) throw mediaError(400, '请指定要设为头像的图片编号')
    const cleanNote = redactText(cleanText(note, 80) || '法弥拉头像').slice(0, 80)
    const now = Date.now()
    let assetId = ''

    if (sourceType === 'persona_anchor') {
      const anchor = turnSnapshot ? turnSnapshot.resolve(trimmed) : await this.findAnchor(trimmed)
      if (!anchor) throw mediaError(404, '未找到对应的人物设定参考图')
      await this.assertAnchorStillBound(anchor.id)
      assetId = anchor.assetId
      await this.db.run(
        'UPDATE famila_character_card SET avatar_asset_id=?, avatar_updated_at=? WHERE id=1',
        assetId,
        now
      )
    } else if (sourceType === 'memory_image') {
      if (!/^memimg_[0-9a-f]{16,32}$/i.test(trimmed)) throw mediaError(404, '未找到该永久参考图')
      const lower = trimmed.toLowerCase()
      const matches =
        lower.length < 39
          ? await this.db.all(
              "SELECT id FROM famila_memory_assets WHERE status='active' AND substr(id,1,?)=? LIMIT 2",
              lower.length,
              lower
            )
          : await this.db.all("SELECT id FROM famila_memory_assets WHERE status='active' AND id=? LIMIT 1", lower)
      if (matches.length !== 1) throw mediaError(404, '未找到该永久参考图')
      assetId = String(matches[0].id)
      await this.db.run(
        'UPDATE famila_character_card SET avatar_asset_id=?, avatar_updated_at=? WHERE id=1',
        assetId,
        now
      )
    } else if (sourceType === 'generated_media' || sourceType === 'chat_media') {
      const prepared = await this.assets.prepare(trimmed, cleanNote)
      assetId = await this.assets.transaction(async (q, created) => {
        const savedId = await this.assets!.persist(q, prepared, created)
        await q('UPDATE famila_character_card SET avatar_asset_id=?, avatar_updated_at=? WHERE id=1', savedId, now)
        return savedId
      })
    } else {
      throw mediaError(400, '不支持的头像图片来源')
    }

    this.card = { ...this.card, avatarAssetId: assetId, avatarUpdatedAt: now }
    return { ok: true, avatarAssetId: assetId, avatarUpdatedAt: now }
  }

  async setAvatarFromUpload(
    raw: Buffer,
    note = '法弥拉头像'
  ): Promise<{ ok: true; avatarAssetId: string; avatarUpdatedAt: number }> {
    if (!this.assets) throw mediaError(503, '当前未启用图片资产存储')
    const cleanNote = redactText(cleanText(note, 80) || '法弥拉头像').slice(0, 80)
    const prepared = await this.assets.prepareUpload(raw, cleanNote, 'avatar_upload')
    const now = Date.now()
    const assetId = await this.assets.transaction(async (q, created) => {
      const savedId = await this.assets!.persist(q, prepared, created)
      await q('UPDATE famila_character_card SET avatar_asset_id=?, avatar_updated_at=? WHERE id=1', savedId, now)
      return savedId
    })
    this.card = { ...this.card, avatarAssetId: assetId, avatarUpdatedAt: now }
    return { ok: true, avatarAssetId: assetId, avatarUpdatedAt: now }
  }

  async readAvatarImage(thumb = false): Promise<{ buffer: Buffer; mime: string; updatedAt: number } | null> {
    if (!this.assets) return null
    const [row] = await this.db.all('SELECT avatar_asset_id, avatar_updated_at FROM famila_character_card WHERE id=1')
    const assetId = String(row?.avatar_asset_id ?? '')
    const updatedAt = Number(row?.avatar_updated_at ?? 0)
    if (!assetId || !MEMIMG_ID_RE.test(assetId)) return null
    const buffer = await this.assets.read(assetId, thumb)
    return { buffer, mime: detectAvatarMime(buffer), updatedAt }
  }

  /**
   * Build the clean native-RP character prompt (zero theater-script boilerplate).
   * Visual anchors are listed as a compact text catalog; raw pixels are loaded strictly on demand.
   */
  async buildSystemPrompt(anchorsOverride?: PersonaAnchorImage[]): Promise<string> {
    const c = this.card
    const anchors = anchorsOverride ?? (await this.listAnchors())
    const lines: string[] = []
    if (c.characterName) lines.push(`你是${c.characterName}。`)
    if (c.characterProfile) lines.push(c.characterProfile)
    if (c.relationship) lines.push(`关系：${c.relationship}`)
    if (c.world) lines.push(`背景：${c.world}`)
    if (c.location) lines.push(`常处环境：${c.location}`)
    if (c.perspective) lines.push(`你的观察与成长视角：${c.perspective}`)
    if (c.style) lines.push(`表达偏好：${c.style}`)
    lines.push(
      c.avatarAssetId
        ? '当前聊天头像：已启用你自己的自定义头像（想更换或恢复默认时可随时调用 set_avatar）。'
        : '当前聊天头像：尚未设置自定义头像（正在使用默认图标；你可以自己画一张满意的头像，或挑选设定参考图/聊天图，调用 set_avatar 换上）。'
    )

    if (anchors.length > 0) {
      lines.push('')
      lines.push('【你的视觉形象设定参考（默认仅文字目录，不占用上下文像素）】')
      lines.push(
        '当需要确认自己外观细节时，可调用 view_persona_image 按编号查看原图；给自己画图、画头像或创作自用表情包时，请务必将对应编号（如 self_ref_01）填入 refIds，以保持自身形象一致。不要向对方念出内部编号。'
      )
      for (const a of anchors) {
        const desc = a.description ? `：${a.description}` : ''
        lines.push(`- ${a.refId}（${a.label || '形象参考'}）${desc}`)
      }
    }
    return lines.join('\n').trim()
  }
}
