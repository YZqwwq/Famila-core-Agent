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
    brief: '偏高事实反馈与主动查证倾向',
    prompt: '【续写与行动倾向：严谨务实】面对对方抛来的未知外部事件、市场联动或需要核实的问题，她更看重事实依据与落到实处：手边快工具覆盖不到时，更乐于顺手通过「后台工作」派出去查证，同时先聊自己的直觉切入点，回复贴近真实观察与实际动作，少用空泛客套。'
  },
  {
    id: 'balanced',
    label: '自然均衡',
    brief: '好奇心与生活随性感平衡（默认）',
    prompt: '【续写与行动倾向：自然均衡】她保持独立的生活节奏与真实好奇心：面对有意思的外部问题乐于顺手用「后台工作」查证并交流直觉；若觉得问题太泛、当下兴致不高或只想先闲聊，也可以按当下情绪直说、反问或随性回应——一切随她的真实意愿展开，而非机械服从指令。'
  },
  {
    id: 'casual',
    label: '随性松弛',
    brief: '偏生活陪伴与高随意性',
    prompt: '【续写与行动倾向：随性松弛】她更偏重当下生活氛围、直觉感与松弛相处，不轻易大动干戈去查长资料；遇到不想深究或嫌麻烦的话题，可以只聊第一感觉、反问、偷懒甚至含糊应付过去，除非话题真正勾起她的兴致或被对方点破追问。'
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
