import { randomUUID } from 'node:crypto'
import type { HdsiDatabase } from './hdsiDatabase'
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
}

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

const MAX_ANCHORS = 8
const ANCHOR_ID_RE = /^pimg_[0-9a-f]{32}$/
const SHORT_REF_RE = /^self_ref_(\d{1,2})$/i
const MEMIMG_ID_RE = /^memimg_[0-9a-f]{32}$/i

const FIELD_LIMITS: Record<keyof Omit<CharacterCardFields, 'updatedAt'>, number> = {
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

export class CharacterCardStore {
  private card: CharacterCardFields = {
    ...familaStoryDefaults,
    updatedAt: 0
  }

  constructor(
    private readonly db: HdsiDatabase,
    private readonly assets?: MemoryAssets,
    private readonly defaults: typeof familaStoryDefaults = familaStoryDefaults
  ) {}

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
        updated_at DOUBLE PRECISION NOT NULL DEFAULT 0
      )`)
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

      const existing = (await q('SELECT * FROM famila_character_card WHERE id=1')).rows[0]
      if (existing) {
        this.card = this.rowToCard(existing)
        return
      }

      // First-time init: migrate text fields from legacy interlude_story if present, else use defaults.
      let seed: Omit<CharacterCardFields, 'updatedAt'> = { ...this.defaults }
      let hasLegacyStory = false
      try {
        const check = await q(
          "SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='interlude_story' LIMIT 1"
        )
        hasLegacyStory = check.rows.length > 0
      } catch {
        // SQLite fallback
        const check = await q("SELECT 1 FROM sqlite_master WHERE type='table' AND name='interlude_story' LIMIT 1").catch(
          () => ({ rows: [] })
        )
        hasLegacyStory = check.rows.length > 0
      }
      if (hasLegacyStory) {
        const legacy = (await q('SELECT * FROM interlude_story ORDER BY id ASC LIMIT 1')).rows[0]
        if (legacy) {
          const parsedProfile =
            typeof legacy.characterProfile === 'string'
              ? legacy.characterProfile
              : typeof legacy.character_profile === 'string'
                ? legacy.character_profile
                : undefined
          const parsedName =
            typeof legacy.characterName === 'string'
              ? legacy.characterName
              : typeof legacy.character_name === 'string'
                ? legacy.character_name
                : undefined
          if (parsedName || parsedProfile) {
            seed = {
              characterName: cleanText(parsedName ?? this.defaults.characterName, FIELD_LIMITS.characterName),
              characterProfile: cleanText(parsedProfile ?? this.defaults.characterProfile, FIELD_LIMITS.characterProfile),
              perspective: cleanText(legacy.perspective ?? this.defaults.perspective, FIELD_LIMITS.perspective),
              relationship: cleanText(legacy.relationship ?? this.defaults.relationship, FIELD_LIMITS.relationship),
              world: cleanText(legacy.world ?? this.defaults.world, FIELD_LIMITS.world),
              style: cleanText(legacy.style ?? this.defaults.style, FIELD_LIMITS.style),
              location: cleanText(legacy.location ?? this.defaults.location, FIELD_LIMITS.location)
            }
          }
        }
      }

      const now = Date.now()
      await q(
        `INSERT INTO famila_character_card
         (id, character_name, character_profile, perspective, relationship, world, style, location, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        seed.characterName,
        seed.characterProfile,
        seed.perspective,
        seed.relationship,
        seed.world,
        seed.style,
        seed.location,
        now
      )
      this.card = { ...seed, updatedAt: now }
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
      updatedAt: Number(row.updated_at ?? 0)
    }
  }

  get(): CharacterCardFields {
    return { ...this.card }
  }

  async update(patch: Partial<Omit<CharacterCardFields, 'updatedAt'>>): Promise<CharacterCardFields> {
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
      updatedAt: Date.now()
    }
    await this.db.run(
      `UPDATE famila_character_card
       SET character_name=?, character_profile=?, perspective=?, relationship=?, world=?, style=?, location=?, updated_at=?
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
    const rows = await this.db.all(
      `SELECT p.id, p.asset_id, p.label, p.description, p.sort_order, p.created_at, p.updated_at,
              a.width, a.height
       FROM famila_persona_anchors p
       LEFT JOIN famila_memory_assets a ON a.id = p.asset_id AND a.status = 'active'
       ORDER BY p.sort_order ASC, p.created_at ASC`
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

  async addAnchorFromUpload(raw: Buffer, label: string, description = ''): Promise<PersonaAnchorImage> {
    if (!this.assets) throw mediaError(503, '当前未启用图片资产存储')
    const current = await this.listAnchors()
    if (current.length >= MAX_ANCHORS) throw mediaError(400, `人物设定卡最多绑定 ${MAX_ANCHORS} 张视觉参考图`)
    const cleanLabel = redactText(cleanText(label, 40) || '形象参考').slice(0, 40)
    const cleanDesc = redactText(cleanText(description, 240)).slice(0, 240)
    const { assetId } = await this.assets.archiveBuffer(raw, cleanDesc || cleanLabel, 'persona_upload')
    return this.insertAnchorRow(assetId, cleanLabel, cleanDesc, current.length)
  }

  async addAnchorFromExisting(sourceId: string, label?: string, description?: string): Promise<PersonaAnchorImage> {
    if (!this.assets) throw mediaError(503, '当前未启用图片资产存储')
    const current = await this.listAnchors()
    if (current.length >= MAX_ANCHORS) throw mediaError(400, `人物设定卡最多绑定 ${MAX_ANCHORS} 张视觉参考图`)

    let assetId = String(sourceId ?? '').trim()
    let fallbackCaption = ''
    if (MEMIMG_ID_RE.test(assetId)) {
      const [row] = await this.db.all(
        "SELECT id, caption FROM famila_memory_assets WHERE id=? AND status='active'",
        assetId.toLowerCase()
      )
      if (!row) throw mediaError(404, '未找到该永久参考图')
      assetId = String(row.id)
      fallbackCaption = String(row.caption ?? '')
    } else {
      const labelForArchive = cleanText(label ?? description ?? '人物设定参考图', 80) || '人物设定参考图'
      assetId = await this.assets.archive(assetId, labelForArchive)
      fallbackCaption = labelForArchive
    }

    const dup = current.find((a) => a.assetId === assetId)
    if (dup) {
      return this.updateAnchor(dup.id, {
        ...(label !== undefined ? { label } : {}),
        ...(description !== undefined ? { description } : {})
      })
    }

    const cleanLabel = redactText(cleanText(label ?? '', 40) || '形象参考').slice(0, 40)
    const cleanDesc = redactText(cleanText(description ?? fallbackCaption, 240)).slice(0, 240)
    return this.insertAnchorRow(assetId, cleanLabel, cleanDesc, current.length)
  }

  private async insertAnchorRow(
    assetId: string,
    label: string,
    description: string,
    sortOrder: number
  ): Promise<PersonaAnchorImage> {
    const id = 'pimg_' + randomUUID().replaceAll('-', '')
    const now = Date.now()
    await this.db.run(
      `INSERT INTO famila_persona_anchors (id, asset_id, label, description, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      assetId,
      label,
      description,
      sortOrder,
      now,
      now
    )
    const all = await this.listAnchors()
    const created = all.find((a) => a.id === id)
    if (!created) throw mediaError(500, '人物参考图保存失败')
    return created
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

  async readAnchorImage(refOrId: string, thumb = false): Promise<{ anchor: PersonaAnchorImage; buffer: Buffer }> {
    if (!this.assets) throw mediaError(503, '当前未启用图片资产存储')
    const anchor = await this.findAnchor(refOrId)
    if (!anchor) throw mediaError(404, '未找到对应的人物设定参考图，请核对编号（如 self_ref_01）')
    const buffer = await this.assets.read(anchor.assetId, thumb)
    return { anchor, buffer }
  }

  /**
   * Build the clean native-RP character prompt (zero theater-script boilerplate).
   * Visual anchors are listed as a compact text catalog; raw pixels are loaded strictly on demand.
   */
  async buildSystemPrompt(): Promise<string> {
    const c = this.card
    const anchors = await this.listAnchors()
    const lines: string[] = []
    if (c.characterName) lines.push(`你是${c.characterName}。`)
    if (c.characterProfile) lines.push(c.characterProfile)
    if (c.relationship) lines.push(`关系：${c.relationship}`)
    if (c.world) lines.push(`背景：${c.world}`)
    if (c.location) lines.push(`常处环境：${c.location}`)
    if (c.perspective) lines.push(`你的观察与成长视角：${c.perspective}`)
    if (c.style) lines.push(`表达偏好：${c.style}`)

    if (anchors.length > 0) {
      lines.push('')
      lines.push('【你的视觉形象设定参考（默认仅文字目录，不占用上下文像素）】')
      lines.push(
        '当需要确认自己外观细节时，可调用 view_persona_image 按编号查看原图；给自己画图、画头像或延续自身形象时，请务必将对应编号（如 self_ref_01）填入 generate_image 的 refIds，并选用「精细」档位以保持形象一致。不要向对方念出内部编号。'
      )
      for (const a of anchors) {
        const desc = a.description ? `：${a.description}` : ''
        lines.push(`- ${a.refId}（${a.label || '形象参考'}）${desc}`)
      }
    }
    return lines.join('\n').trim()
  }
}
