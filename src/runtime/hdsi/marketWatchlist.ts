import type { HdsiDatabase } from './hdsiDatabase'
import type { SceneTool } from './sceneActions'

export type WatchKind = 'stock' | 'etf' | 'theme'

export interface WatchItem {
  itemKey: string
  kind: WatchKind
  name: string
  code: string
  style: string
  thesis: string
  invalidator: string
  updatedAt: string
}

const KIND_MAP: Record<string, WatchKind> = {
  '个股': 'stock',
  '股票': 'stock',
  stock: 'stock',
  'ETF': 'etf',
  etf: 'etf',
  '基金': 'etf',
  '主题': 'theme',
  '板块': 'theme',
  '题材': 'theme',
  theme: 'theme'
}

const KIND_LABEL: Record<WatchKind, string> = {
  stock: '个股',
  etf: 'ETF',
  theme: '主题'
}

const clip = (s: unknown, max: number) => typeof s === 'string' ? s.trim().slice(0, max) : ''
const bjTime = (ms: number) => new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })

function normalizeKey(kind: WatchKind, name: string, code: string) {
  if (kind !== 'theme' && /^\d{6}$/.test(code)) return `${kind}:${code}`
  return `${kind}:${name.toLowerCase()}`
}

/** Persistent A-share watchlist, ETF/theme tracking and thesis/invalidator journal backed by HdsiDatabase. */
export class MarketWatchlist {
  constructor(private readonly db: HdsiDatabase) {}

  async initialize() {
    await this.db.run(`CREATE TABLE IF NOT EXISTS market_watchlist (
      item_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      style TEXT NOT NULL,
      thesis TEXT NOT NULL,
      invalidator TEXT NOT NULL,
      updated_at DOUBLE PRECISION NOT NULL
    )`)
  }

  async list(limit = 40): Promise<WatchItem[]> {
    const rows = await this.db.all(
      'SELECT item_key, kind, name, code, style, thesis, invalidator, updated_at FROM market_watchlist ORDER BY updated_at DESC LIMIT ?',
      limit
    ) as Array<{
      item_key: string
      kind: WatchKind
      name: string
      code: string
      style: string
      thesis: string
      invalidator: string
      updated_at: number
    }>
    return rows.map(r => ({
      itemKey: r.item_key,
      kind: r.kind,
      name: r.name,
      code: r.code,
      style: r.style,
      thesis: r.thesis,
      invalidator: r.invalidator,
      updatedAt: bjTime(Number(r.updated_at))
    }))
  }

  tools(): SceneTool[] {
    const listTool: SceneTool = {
      name: '查看股市观察本',
      toolId: 'list_market_watch',
      brief: '读取自选标的与逻辑',
      readOnly: true,
      fields: [],
      description: '读取用户已保存的A股自选个股、关注ETF、题材主题以及此前讨论过的核心逻辑与证伪条件，用于持续跟踪和跨天复盘。',
      execute: async () => {
        const items = await this.list(40)
        return {
          ok: true,
          count: items.length,
          items: items.map(i => ({
            类型: KIND_LABEL[i.kind] ?? i.kind,
            名称: i.name,
            代码: i.code || '无',
            风格: i.style,
            逻辑: i.thesis,
            证伪条件: i.invalidator,
            更新时间: i.updatedAt
          })),
          note: items.length
            ? '可结合最新行情与公告对照此前逻辑与证伪条件进行复盘。'
            : '股市观察本当前为空。与用户达成具体关注标的或主题逻辑时，可用记录股市观察保存。'
        }
      }
    }

    const saveTool: SceneTool = {
      name: '记录股市观察',
      toolId: 'save_market_watch',
      brief: '保存关注标的、逻辑与证伪条件',
      readOnly: false,
      fields: ['类型', '名称', '代码', '风格', '逻辑', '证伪条件'],
      description: '将用户关注的A股个股、ETF或题材主题及其核心逻辑、风格（如 题材短线/ETF波段）与证伪/风险条件写入持久观察本；同代码或同主题会覆盖更新。主题无代码时“代码”填“无”。',
      execute: async fields => {
        const rawKind = clip(fields['类型'], 20)
        const kind = KIND_MAP[rawKind] ?? KIND_MAP[rawKind.toLowerCase()]
        if (!kind) return { ok: false, message: '类型必须为 个股、ETF 或 主题。' }
        const name = clip(fields['名称'], 80)
        if (!name) return { ok: false, message: '名称不能为空。' }
        const rawCode = clip(fields['代码'], 20).replace(/^(sh|sz|bj)\.?/i, '')
        const code = /^(无|none|-|n\/a)$/i.test(rawCode) ? '' : rawCode
        if (kind !== 'theme' && code && !/^\d{6}$/.test(code)) {
          return { ok: false, message: '个股或ETF代码需为6位数字，或暂填“无”。' }
        }
        const style = clip(fields['风格'], 40)
        const thesis = clip(fields['逻辑'], 600)
        const invalidator = clip(fields['证伪条件'], 400)
        if (!style || !thesis || !invalidator) {
          return { ok: false, message: '风格、逻辑与证伪条件均不能为空。' }
        }
        const itemKey = normalizeKey(kind, name, code)
        const now = Date.now()
        await this.db.run(
          `INSERT INTO market_watchlist (item_key, kind, name, code, style, thesis, invalidator, updated_at)
           VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(item_key) DO UPDATE SET
             kind=excluded.kind, name=excluded.name, code=excluded.code,
             style=excluded.style, thesis=excluded.thesis, invalidator=excluded.invalidator,
             updated_at=excluded.updated_at`,
          itemKey, kind, name, code, style, thesis, invalidator, now
        )
        return {
          ok: true,
          saved: true,
          item: {
            类型: KIND_LABEL[kind],
            名称: name,
            代码: code || '无',
            风格: style,
            逻辑: thesis,
            证伪条件: invalidator,
            更新时间: bjTime(now)
          }
        }
      }
    }

    const removeTool: SceneTool = {
      name: '移除股市观察',
      toolId: 'remove_market_watch',
      brief: '移除观察本标的或主题',
      readOnly: false,
      fields: ['名称或代码'],
      description: '从股市观察本中移除不再跟踪的个股、ETF或题材主题（支持按6位代码或名称匹配）。',
      execute: async fields => {
        const key = clip(fields['名称或代码'], 80)
        if (!key) return { ok: false, message: '请提供要移除的标的或主题名称/代码。' }
        const cleanCode = key.replace(/^(sh|sz|bj)\.?/i, '')
        const matches = await this.db.all(
          'SELECT item_key, kind, name, code FROM market_watchlist WHERE code=? OR lower(name)=lower(?)',
          cleanCode, key
        ) as Array<{ item_key: string; kind: WatchKind; name: string; code: string }>
        if (!matches.length) {
          return { ok: false, found: false, message: `观察本中未找到“${key}”。` }
        }
        for (const m of matches) {
          await this.db.run('DELETE FROM market_watchlist WHERE item_key=?', m.item_key)
        }
        return {
          ok: true,
          removed: matches.map(m => ({ 类型: KIND_LABEL[m.kind] ?? m.kind, 名称: m.name, 代码: m.code || '无' }))
        }
      }
    }

    return [listTool, saveTool, removeTool]
  }
}
