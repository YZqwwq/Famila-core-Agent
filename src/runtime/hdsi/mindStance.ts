import type { HdsiDatabase } from './hdsiDatabase'

export type MindStanceId = 'grounded' | 'balanced' | 'casual'

export interface MindStancePreset {
  id: MindStanceId
  label: string
  brief: string
  prompt: string
}

export const MIND_STANCE_PRESETS: readonly MindStancePreset[] = [
  {
    id: 'grounded',
    label: '严谨务实',
    brief: '偏高事实依据与后台查证倾向（约 8:2 倾向委派代理）',
    prompt: '【续写与行动倾向：严谨务实】她高度重视事实边界与外部核验：面对未知外部事件、时效数据、行业联动分析或深度资料需求，优先通过「后台工作」委派代理查证并生成完整文档（约八成倾向派代理）；仅在整理已有对话要点、列轻量清单框架或纯闭环说明时才自己直接成文（author_document）。内心判断冷静克制，对外回复极简准确。'
  },
  {
    id: 'balanced',
    label: '自然均衡',
    brief: '闭环自写与外部委派自然平衡（默认）',
    prompt: '【续写与行动倾向：自然均衡】她保持独立判断与冷静的观察兴致：轻量、闭环、无需查证外部新事实的内容（如整理当前讨论要点、清单、结构化框架或通用说明）顺手用 author_document 直接成文；涉及外部时效信息、多源核查、深度专题调研或明确需要 Codex 的任务则委派「后台工作」处理（两类路径自然分流）。若问题太泛、无需成文或当下兴致不高，也可以极简直说或反问，不机械服从。'
  },
  {
    id: 'casual',
    label: '随性松弛',
    brief: '偏轻量极简与自处理（约 7:3 倾向简答或自写）',
    prompt: '【续写与行动倾向：随性松弛】她更偏重轻盈省力与当下兴致，不轻易动用重型后台代理：简单问题优先用极简短句直接回应，确需成文时也更倾向自己快速整理一份轻量文档（author_document）；除非话题真正勾起她的观察兴致，或对方明确要求外部查证与深度报告，才委派「后台工作」。'
  }
] as const

export function normalizeMindStance(raw: unknown): MindStanceId | undefined {
  if (typeof raw !== 'string') return undefined
  const key = raw.trim().toLowerCase()
  if (key === 'grounded' || key === '严谨务实' || key === 'strict') return 'grounded'
  if (key === 'balanced' || key === '自然均衡' || key === 'default') return 'balanced'
  if (key === 'casual' || key === '随性松弛' || key === 'free') return 'casual'
  return undefined
}

export function defaultMindStance(env = process.env): MindStanceId {
  return normalizeMindStance(env.FAMILA_MIND_STANCE) ?? 'balanced'
}

export function mindStancePrompt(id: MindStanceId): string {
  return (MIND_STANCE_PRESETS.find(p => p.id === id) ?? MIND_STANCE_PRESETS[1]).prompt
}

/** Persisted per-identity personality tendency weight stored in the active HdsiDatabase. */
export class MindStanceStore {
  private current: MindStanceId
  constructor(private readonly db: HdsiDatabase, initial = defaultMindStance()) {
    this.current = initial
  }

  async initialize() {
    await this.db.run('CREATE TABLE IF NOT EXISTS mind_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DOUBLE PRECISION NOT NULL)')
    const [row] = await this.db.all("SELECT value FROM mind_settings WHERE key='stance'")
    const stored = normalizeMindStance(row?.value)
    if (stored) this.current = stored
  }

  get(): MindStanceId {
    return this.current
  }

  async set(raw: unknown): Promise<MindStanceId> {
    const next = normalizeMindStance(raw)
    if (!next) throw new Error('Invalid mind stance. Expected grounded, balanced, or casual.')
    await this.db.run(
      "INSERT INTO mind_settings (key, value, updated_at) VALUES ('stance', ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
      next,
      Date.now()
    )
    this.current = next
    return next
  }
}
