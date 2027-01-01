import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { HdsiDatabase } from './hdsiDatabase'

export interface CapabilityUpdateEntry {
  id: string
  date: string
  capabilityKey: string
  ownerOnly: boolean
  summary: string
}

export interface PendingCapabilityNotice {
  text: string
  ids: string[]
}

export const KNOWN_CAPABILITY_KEYS = new Set([
  'always',
  'cognition',
  'image_gen',
  'stickers',
  'documents',
  'exploration',
  'self_awakening',
  'self_persona',
  'background_work',
  'travel_planning',
  'remote_screen',
  'remote_desktop_control',
  'local_codex'
])

export const DEFAULT_CAPABILITY_UPDATES_PATH = resolve(__dirname, '../../../resources/capability-updates.json')
export const DIST_CAPABILITY_UPDATES_PATH = resolve(__dirname, './capability-updates.json')

export function resolveCapabilityUpdatesPath(explicitPath?: string): string {
  if (explicitPath) return explicitPath
  if (existsSync(DEFAULT_CAPABILITY_UPDATES_PATH)) return DEFAULT_CAPABILITY_UPDATES_PATH
  return DIST_CAPABILITY_UPDATES_PATH
}

export function loadCapabilityUpdates(filePath?: string): CapabilityUpdateEntry[] {
  try {
    const resolved = resolveCapabilityUpdatesPath(filePath)
    const raw = JSON.parse(readFileSync(resolved, 'utf8'))
    if (!Array.isArray(raw)) return []
    const out: CapabilityUpdateEntry[] = []
    const seen = new Set<string>()
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      const date = typeof item.date === 'string' ? item.date.trim() : ''
      const capabilityKey = typeof item.capabilityKey === 'string' ? item.capabilityKey.trim() : ''
      const summary = typeof item.summary === 'string' ? item.summary.trim() : ''
      const ownerOnly = item.ownerOnly === true
      if (!id || !summary || seen.has(id)) continue
      seen.add(id)
      out.push({ id, date, capabilityKey, ownerOnly, summary })
    }
    return out
  } catch {
    return []
  }
}

export class CapabilityNoticeStore {
  private readonly entries: CapabilityUpdateEntry[]

  constructor(
    private readonly db: HdsiDatabase,
    private readonly owner: boolean,
    private readonly enabledCapabilities: () => ReadonlySet<string>,
    options?: { manifestPath?: string; entries?: CapabilityUpdateEntry[] }
  ) {
    this.entries = options?.entries
      ? options.entries.map(e => ({ ...e }))
      : loadCapabilityUpdates(options?.manifestPath)
  }

  async initialize() {
    await this.db.run(`CREATE TABLE IF NOT EXISTS famila_capability_notice (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_seen_update_id TEXT NOT NULL DEFAULT '',
      seen_ids_json TEXT NOT NULL DEFAULT '[]',
      updated_at DOUBLE PRECISION NOT NULL DEFAULT 0
    )`)
    await this.db.run('INSERT INTO famila_capability_notice(id) VALUES(1) ON CONFLICT DO NOTHING')
  }

  async status() {
    const [row] = await this.db.all(
      'SELECT last_seen_update_id, seen_ids_json, updated_at FROM famila_capability_notice WHERE id=1'
    )
    let seenIds: string[] = []
    try {
      const parsed = JSON.parse(String(row?.seen_ids_json ?? '[]'))
      if (Array.isArray(parsed)) seenIds = parsed.filter((x): x is string => typeof x === 'string' && !!x)
    } catch {}
    return {
      lastSeenUpdateId: String(row?.last_seen_update_id ?? ''),
      seenIds,
      updatedAt: Number(row?.updated_at ?? 0)
    }
  }

  async pendingNotice(): Promise<PendingCapabilityNotice | null> {
    if (!this.entries.length) return null
    const { lastSeenUpdateId, seenIds } = await this.status()
    const seen = new Set<string>(seenIds)
    if (lastSeenUpdateId) seen.add(lastSeenUpdateId)
    const enabled = this.enabledCapabilities()

    const pending = this.entries.filter(entry => {
      if (entry.ownerOnly && !this.owner) return false
      if (entry.capabilityKey && entry.capabilityKey !== 'always' && !enabled.has(entry.capabilityKey)) return false
      return !seen.has(entry.id)
    })
    if (!pending.length) return null

    const lines = pending.map(entry => `- ${entry.date ? `[${entry.date}] ` : ''}${entry.summary}`)
    return {
      text:
        '【近期能力更新（一次性提示）】\n' +
        lines.join('\n') +
        '\n这些是当前实例已生效的新变化，自然知道即可，无需刻意汇报或复述本提示。',
      ids: pending.map(entry => entry.id)
    }
  }

  async markSeen(ids: readonly string[]) {
    const clean = ids.map(s => String(s ?? '').trim()).filter(Boolean)
    if (!clean.length) return
    await this.db.transaction(async q => {
      const [row] = (await q('SELECT last_seen_update_id, seen_ids_json FROM famila_capability_notice WHERE id=1')).rows
      let existing: string[] = []
      try {
        const parsed = JSON.parse(String(row?.seen_ids_json ?? '[]'))
        if (Array.isArray(parsed)) existing = parsed.filter((x): x is string => typeof x === 'string' && !!x)
      } catch {}
      const merged = [...existing]
      for (const id of clean) {
        if (!merged.includes(id)) merged.push(id)
      }
      const lastId = clean[clean.length - 1]
      await q(
        'UPDATE famila_capability_notice SET last_seen_update_id=?, seen_ids_json=?, updated_at=? WHERE id=1',
        lastId,
        JSON.stringify(merged),
        Date.now()
      )
    })
  }
}
