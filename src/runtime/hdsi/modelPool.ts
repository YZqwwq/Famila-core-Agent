import { createServer, type Server } from 'node:http'
import type { ContextBudget } from './contextBudget'
import { randomUUID } from 'node:crypto'
import type { ModelConfigInput } from '../../share/cache/AItype/model/modelConfigPayload'

export type ModelProviderKind = 'google' | 'dashscope' | 'openai'
export type GeminiReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

export type ModelPoolProvider = {
  id: string
  label: string
  kind: ModelProviderKind
  baseURL: string
  apiKey: string
  model: string
  vision?: boolean
  priority: number
  reasoningEffort?: GeminiReasoningEffort
  enableThinking?: boolean
  timeoutMs?: number
  headers?: Record<string, string>
}

export type ModelPoolProviderStatus = {
  id: string
  label: string
  kind: ModelProviderKind
  model: string
  priority: number
  endpointHost: string
  healthy: boolean
  cooldownUntil: number | null
  consecutiveFailures: number
  totalRequests: number
  totalSuccesses: number
  totalFailures: number
  lastLatencyMs: number | null
  lastUsedAt: number | null
  lastError: string | null
}

export type ModelPoolStatus = {
  activeProviderId: string | null
  activeModel: string | null
  failoverCount: number
  providers: ModelPoolProviderStatus[]
}

export type ModelPoolResponse = {
  vision?: boolean
  payload: any
  providerId: string
  providerLabel: string
  kind: ModelProviderKind
  model: string
  failovers: number
  failoverFromProviderId?: string
  failoverFromModel?: string
  failoverReason?: string
  latencyMs: number
}

export type ModelPoolFailoverEvent = {
  fromProviderId: string
  fromModel: string
  toProviderId: string
  toModel: string
  reason: string
  semantic?: boolean
}

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'
export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen'
export const DEFAULT_QWEN_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
export const DEFAULT_QWEN_MODEL = 'qwen-plus'

const VALID_REASONING_EFFORTS = new Set<GeminiReasoningEffort>(['minimal', 'low', 'medium', 'high', 'xhigh'])

function normalizeBaseURL(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'unknown'
  }
}

export function isLoopbackUrl(url?: string): boolean {
  if (!url) return false
  try {
    const { hostname } = new URL(url)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]'
  } catch {
    return false
  }
}

export function inferProviderKind(options: { vendor?: string; baseURL?: string; model?: string; kind?: string }): ModelProviderKind {
  const explicit = options.kind?.trim().toLowerCase()
  if (explicit === 'google' || explicit === 'gemini') return 'google'
  if (explicit === 'dashscope' || explicit === 'qwen') return 'dashscope'
  if (explicit === 'openai') return 'openai'

  if (options.vendor === 'google') return 'google'
  const host = options.baseURL ? hostOf(options.baseURL).toLowerCase() : ''
  if (host.includes('generativelanguage.googleapis.com') || host.includes('aiplatform.googleapis.com')) return 'google'
  if (host.includes('dashscope.aliyuncs.com') || host.includes('dashscope-intl.aliyuncs.com')) return 'dashscope'

  const model = options.model?.trim().toLowerCase() ?? ''
  if (model.startsWith('gemini-')) return 'google'
  if (model.startsWith('qwen')) return 'dashscope'
  return 'openai'
}

function parseReasoningEffort(raw?: string): GeminiReasoningEffort | undefined {
  const value = raw?.trim().toLowerCase()
  if (!value || value === 'off' || value === 'default' || value === 'none') return undefined
  if (VALID_REASONING_EFFORTS.has(value as GeminiReasoningEffort)) return value as GeminiReasoningEffort
  return undefined
}

function defaultLabel(kind: ModelProviderKind): string {
  if (kind === 'google') return 'Google Gemini'
  if (kind === 'dashscope') return 'Qwen (DashScope)'
  return 'OpenAI-compatible'
}

function sanitizeErrorText(text: string): string {
  return text
    .replace(/bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/sk-[\w-]{10,}/g, 'sk-[redacted]')
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, 'AIza[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180)
}

function parsePriorityOrder(env: NodeJS.ProcessEnv): ModelProviderKind[] {
  const raw = env.FAMILA_MODEL_PRIORITY?.trim()
  if (!raw) return ['google', 'dashscope', 'openai']
  const parsed: ModelProviderKind[] = []
  for (const token of raw.split(',')) {
    const kind = inferProviderKind({ kind: token })
    if (!parsed.includes(kind)) parsed.push(kind)
  }
  for (const fallback of ['google', 'dashscope', 'openai'] as const) {
    if (!parsed.includes(fallback)) parsed.push(fallback)
  }
  return parsed
}

function parseJsonPool(raw: string): ModelPoolProvider[] {
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error('FAMILA_MODEL_POOL_JSON must be a JSON array.')
  return parsed.map((entry: any, index: number) => {
    if (!entry || typeof entry !== 'object') throw new Error(`Invalid model pool entry at index ${index}.`)
    const kind = inferProviderKind({ kind: entry.kind, vendor: entry.vendor, baseURL: entry.baseURL, model: entry.model })
    const baseURL = normalizeBaseURL(String(entry.baseURL ?? (kind === 'google' ? DEFAULT_GEMINI_BASE_URL : kind === 'dashscope' ? DEFAULT_QWEN_BASE_URL : '')))
    const model = String(entry.model ?? (kind === 'google' ? DEFAULT_GEMINI_MODEL : kind === 'dashscope' ? DEFAULT_QWEN_MODEL : '')).trim()
    const apiKey = String(entry.apiKey ?? entry.modelKey ?? '').trim()
    if (!baseURL || !model) throw new Error(`Model pool entry ${index} requires baseURL and model.`)
    return {
      id: String(entry.id ?? `${kind}-${index + 1}`).trim(),
      label: String(entry.label ?? defaultLabel(kind)).trim(),
      kind,
      baseURL,
      apiKey,
      model,
      vision: typeof entry.vision === 'boolean' ? entry.vision : undefined,
      priority: Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : index + 1,
      reasoningEffort: kind === 'google'
        ? parseReasoningEffort(entry.reasoningEffort ?? 'low')
        : undefined,
      enableThinking: typeof entry.enableThinking === 'boolean' ? entry.enableThinking : (kind === 'dashscope' ? false : undefined),
      timeoutMs: Number.isFinite(Number(entry.timeoutMs)) && Number(entry.timeoutMs) >= 1000 ? Number(entry.timeoutMs) : undefined,
      headers: entry.headers && typeof entry.headers === 'object' ? Object.fromEntries(Object.entries(entry.headers).map(([k, v]) => [String(k), String(v)])) : undefined
    }
  })
}

/**
 * Build the ordered provider pool.
 * Priority defaults to Google Gemini first, then Qwen (DashScope) / primary OpenAI-compatible provider,
 * then any additional configured fallback providers.
 */
export function resolveModelPoolProviders(
  primaryModel?: Partial<ModelConfigInput>,
  env: NodeJS.ProcessEnv = process.env,
  options: { allowEnvFallbackForLoopback?: boolean } = {}
): ModelPoolProvider[] {
  const val = (key: string) => env[key]?.trim() || undefined

  // Preserve isolated local loopback mock providers in unit/integration tests unless explicitly opted in.
  if (primaryModel?.baseURL && isLoopbackUrl(primaryModel.baseURL) && !options.allowEnvFallbackForLoopback) {
    const kind = inferProviderKind({ vendor: primaryModel.vendor, baseURL: primaryModel.baseURL, model: primaryModel.model })
    return [{
      id: kind === 'google' ? 'gemini-local' : 'primary-local',
      label: defaultLabel(kind),
      kind,
      baseURL: normalizeBaseURL(primaryModel.baseURL),
      apiKey: primaryModel.modelKey ?? '',
      model: primaryModel.model ?? 'mock-model',
      priority: 1,
      reasoningEffort: kind === 'google' ? 'low' : undefined,
      enableThinking: kind === 'dashscope' ? false : undefined
    }]
  }

  const rawPoolJson = val('FAMILA_MODEL_POOL_JSON')
  if (rawPoolJson) {
    return parseJsonPool(rawPoolJson).sort((a, b) => a.priority - b.priority)
  }

  const candidates: Array<Omit<ModelPoolProvider, 'priority'> & { explicitOrder: number }> = []
  const seen = new Set<string>()
  const pushUnique = (entry: Omit<ModelPoolProvider, 'priority'> & { explicitOrder: number }) => {
    const dedupeKey = `${entry.baseURL}|${entry.model}|${entry.apiKey.slice(0, 8)}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    candidates.push(entry)
  }

  // 1. Google Gemini provider (prioritized first whenever configured via env or primary vendor=google).
  const geminiKey = val('FAMILA_GEMINI_API_KEY')
    ?? val('GEMINI_API_KEY')
    ?? val('GOOGLE_API_KEY')
    ?? (primaryModel?.vendor === 'google' ? primaryModel.modelKey?.trim() : undefined)
  if (geminiKey) {
    const geminiBaseURL = normalizeBaseURL(
      val('FAMILA_GEMINI_BASE_URL')
      ?? (primaryModel?.vendor === 'google' && primaryModel.baseURL ? primaryModel.baseURL : DEFAULT_GEMINI_BASE_URL)
    )
    const geminiModel = val('FAMILA_GEMINI_MODEL')
      ?? (primaryModel?.vendor === 'google' && primaryModel.model ? primaryModel.model : DEFAULT_GEMINI_MODEL)
    const effortRaw = env.FAMILA_GEMINI_REASONING_EFFORT
    const reasoningEffort = effortRaw === undefined ? 'low' : parseReasoningEffort(effortRaw)
    const cfAigToken = val('FAMILA_GEMINI_CF_AIG_TOKEN') ?? val('CF_AIG_TOKEN') ?? val('CLOUDFLARE_AI_GATEWAY_TOKEN')
    pushUnique({
      id: 'gemini-primary',
      label: 'Google Gemini',
      kind: 'google',
      baseURL: geminiBaseURL,
      apiKey: geminiKey,
      model: geminiModel,
      reasoningEffort,
      headers: cfAigToken ? { 'cf-aig-authorization': `Bearer ${cfAigToken}` } : undefined,
      explicitOrder: 10
    })
  }

  // 2. Configured primary model (e.g. Qwen / DashScope or custom OpenAI-compatible endpoint).
  if (primaryModel?.baseURL && primaryModel?.model) {
    const kind = inferProviderKind({
      vendor: primaryModel.vendor,
      baseURL: primaryModel.baseURL,
      model: primaryModel.model
    })
    pushUnique({
      id: kind === 'google' ? 'gemini-configured' : kind === 'dashscope' ? 'qwen-primary' : 'openai-primary',
      label: defaultLabel(kind),
      kind,
      baseURL: normalizeBaseURL(primaryModel.baseURL),
      apiKey: primaryModel.modelKey ?? '',
      model: primaryModel.model.trim(),
      reasoningEffort: kind === 'google' ? (env.FAMILA_GEMINI_REASONING_EFFORT === undefined ? 'low' : parseReasoningEffort(env.FAMILA_GEMINI_REASONING_EFFORT)) : undefined,
      enableThinking: kind === 'dashscope' ? false : undefined,
      explicitOrder: 20
    })
  }

  // 3. Dedicated Qwen fallback env vars (useful when FAMILA_MODEL_* is switched directly to Gemini).
  const qwenKey = val('FAMILA_QWEN_API_KEY')
  if (qwenKey) {
    pushUnique({
      id: 'qwen-fallback',
      label: 'Qwen (DashScope)',
      kind: 'dashscope',
      baseURL: normalizeBaseURL(val('FAMILA_QWEN_BASE_URL') ?? DEFAULT_QWEN_BASE_URL),
      apiKey: qwenKey,
      model: val('FAMILA_QWEN_MODEL') ?? DEFAULT_QWEN_MODEL,
      enableThinking: false,
      explicitOrder: 30
    })
  }

  // 4. Generic secondary OpenAI-compatible fallback env vars.
  const fallbackBaseURL = val('FAMILA_FALLBACK_MODEL_BASE_URL')
  const fallbackModel = val('FAMILA_FALLBACK_MODEL')
  const fallbackKey = val('FAMILA_FALLBACK_MODEL_API_KEY')
  if (fallbackBaseURL && fallbackModel && fallbackKey) {
    const kind = inferProviderKind({
      vendor: val('FAMILA_FALLBACK_MODEL_VENDOR'),
      baseURL: fallbackBaseURL,
      model: fallbackModel
    })
    pushUnique({
      id: `${kind}-fallback`,
      label: defaultLabel(kind),
      kind,
      baseURL: normalizeBaseURL(fallbackBaseURL),
      apiKey: fallbackKey,
      model: fallbackModel,
      reasoningEffort: kind === 'google' ? 'low' : undefined,
      enableThinking: kind === 'dashscope' ? false : undefined,
      explicitOrder: 40
    })
  }

  const order = parsePriorityOrder(env)
  candidates.sort((a, b) => {
    const rankA = order.indexOf(a.kind)
    const rankB = order.indexOf(b.kind)
    if (rankA !== rankB) return rankA - rankB
    return a.explicitOrder - b.explicitOrder
  })

  return candidates.map(({ explicitOrder: _order, ...provider }, idx) => ({
    ...provider,
    priority: idx + 1
  }))
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return content == null ? '' : String(content)
}

function stripGoogleExtraContent(messages: any[]): any[] {
  return messages.map((msg: any) => {
    if (!msg || typeof msg !== 'object') return msg
    const copy = { ...msg }
    delete copy.extra_content
    if (Array.isArray(copy.tool_calls)) {
      copy.tool_calls = copy.tool_calls.map((tc: any) => {
        if (!tc || typeof tc !== 'object') return tc
        const { extra_content: _ignored, ...rest } = tc
        return rest
      })
    }
    return copy
  })
}

/**
 * Adapt an OpenAI-format Chat Completions request body for a specific upstream provider.
 * Ensures provider-specific extensions (e.g., DashScope's `enable_thinking`, OpenAI's `parallel_tool_calls`)
 * never break Google Gemini or vice versa.
 */
export function adaptRequestBody(provider: ModelPoolProvider, rawBody: Record<string, any>): Record<string, any> {
  const body: Record<string, any> = { ...rawBody, model: provider.model }
  if (!(provider.vision ?? (provider.kind==='google')) && Array.isArray(body.messages)) {
    body.messages=body.messages.map((m:any)=>Array.isArray(m.content)&&m.content.some((p:any)=>p.type==='image_url')
      ? {...m,content:m.content.map((p:any)=>p.type==='image_url'?'当前通道只能读取文字，无法查看这张图片。':p.text ?? '').join('\n')} : m)
  }

  if (provider.kind === 'google') {
    // DashScope-only field; Google Gemini rejects unknown JSON keys with HTTP 400.
    delete body.enable_thinking
    // Gemini supports parallel tool calls natively and may reject OpenAI's parallel_tool_calls extension.
    delete body.parallel_tool_calls
    if (provider.reasoningEffort && body.reasoning_effort === undefined) {
      body.reasoning_effort = provider.reasoningEffort
    }
    // Gemini 4 models include thinking tokens within max_tokens; ensure enough headroom so HDSI JSON scripts don't truncate.
    if (typeof body.max_tokens === 'number' && body.max_tokens > 0 && body.max_tokens < 8192) {
      body.max_tokens = 8192
    }
    if (Array.isArray(body.messages)) {
      // Google Gemini's OpenAI-compatible endpoint overwrites systemInstruction when multiple
      // system/developer messages are sent, silently discarding earlier system prompts.
      // Merge all pre-assistant system prompts into one leading system message, and convert
      // any post-assistant system correction notices into chronological user reminders.
      const leadingSystems: string[] = []
      const normalized: any[] = []
      let seenAssistant = false
      for (const msg of body.messages) {
        if (!msg || typeof msg !== 'object') continue
        const role = msg.role
        if (role === 'system' || role === 'developer') {
          const text = messageText(msg.content).trim()
          if (!text) continue
          if (!seenAssistant) {
            leadingSystems.push(text)
          } else {
            normalized.push({ role: 'user', content: `[系统提示]\n${text}` })
          }
          continue
        }
        const copy = { ...msg }
        if (role === 'assistant') {
          seenAssistant = true
          if (Array.isArray(copy.tool_calls) && copy.tool_calls.length > 0 && copy.content === '') {
            copy.content = null
          }
        }
        normalized.push(copy)
      }
      body.messages = leadingSystems.length
        ? [{ role: 'system', content: leadingSystems.join('\n\n') }, ...normalized]
        : normalized
    }
    return body
  }

  if (Array.isArray(body.messages)) {
    body.messages = stripGoogleExtraContent(body.messages)
  }

  if (provider.kind === 'dashscope') {
    delete body.reasoning_effort
    if (body.enable_thinking === undefined) {
      body.enable_thinking = provider.enableThinking ?? false
    }
    return body
  }

  // Generic OpenAI-compatible provider
  delete body.enable_thinking
  return body
}

function retryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null
  const seconds = Number(headerValue.trim())
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(300_000, Math.max(15_000, Math.round(seconds * 1000)))
  }
  return null
}

function cooldownDurationMs(status: number | null, consecutiveFailures: number, retryAfterHeader: string | null): number {
  if (status === 401 || status === 403) return 300_000
  if (status === 429) return retryAfterMs(retryAfterHeader) ?? 60_000
  if (status === 400 || status === 404 || status === 422) return 120_000
  const backoffStep = Math.min(Math.max(0, consecutiveFailures - 1), 3)
  return 30_000 * (2 ** backoffStep)
}

type ProviderMetrics = {
  cooldownUntil: number | null
  consecutiveFailures: number
  totalRequests: number
  totalSuccesses: number
  totalFailures: number
  lastLatencyMs: number | null
  lastUsedAt: number | null
  lastError: string | null
}

export class ModelProviderPool {
  private readonly providers: ModelPoolProvider[]
  private readonly metrics = new Map<string, ProviderMetrics>()
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private activeProviderId: string | null
  private failoverCount = 0
  private readonly failoverListeners = new Set<(event: ModelPoolFailoverEvent) => void>()
  private readonly primarySuccessListeners = new Set<(provider: ModelPoolProvider) => void>()

  constructor(
    providers: ModelPoolProvider[],
    options: { fetch?: typeof fetch; now?: () => number } = {}
  ) {
    if (!providers.length) {
      throw new Error('ModelProviderPool requires at least one configured provider.')
    }
    this.providers = [...providers].sort((a, b) => a.priority - b.priority)
    this.fetchImpl = options.fetch ?? fetch
    this.now = options.now ?? (() => Date.now())
    this.activeProviderId = this.providers[0]?.id ?? null
    for (const provider of this.providers) {
      this.metrics.set(provider.id, {
        cooldownUntil: null,
        consecutiveFailures: 0,
        totalRequests: 0,
        totalSuccesses: 0,
        totalFailures: 0,
        lastLatencyMs: null,
        lastUsedAt: null,
        lastError: null
      })
    }
  }

  get size(): number {
    return this.providers.length
  }

  googleProvider() { return this.providers.find(provider => provider.kind === 'google') }

  primaryProvider(): ModelPoolProvider {
    return this.providers[0]
  }

  onFailover(listener: (event: ModelPoolFailoverEvent) => void): () => void {
    this.failoverListeners.add(listener)
    return () => { this.failoverListeners.delete(listener) }
  }

  onPrimarySuccess(listener: (provider: ModelPoolProvider) => void): () => void {
    this.primarySuccessListeners.add(listener)
    return () => { this.primarySuccessListeners.delete(listener) }
  }

  private emitFailover(event: ModelPoolFailoverEvent): void {
    for (const listener of [...this.failoverListeners]) {
      try { listener(event) } catch {}
    }
  }

  /**
   * Mark a provider temporarily degraded after a semantic/format failure (HTTP 200 with unusable content)
   * so the next attempt in the same turn or immediate follow-up smoothly routes to the backup provider.
   */
  markDegraded(providerId: string, reason: string, cooldownMs = 60_000): void {
    const stat = this.metrics.get(providerId)
    if (!stat) return
    stat.totalFailures++
    stat.consecutiveFailures++
    stat.lastError = sanitizeErrorText(reason)
    stat.cooldownUntil = this.now() + Math.max(10_000, cooldownMs)
    this.failoverCount++
  }

  /**
   * Confirm that the primary provider completed a semantically valid turn (not merely HTTP 200).
   * Callers such as SceneGateway invoke this only after output validation succeeds.
   */
  confirmPrimarySuccess(providerId: string): void {
    const primary = this.providers[0]
    if (!primary || primary.id !== providerId) return
    for (const listener of [...this.primarySuccessListeners]) {
      try { listener(primary) } catch {}
    }
  }

  recordSemanticFailover(fromProviderId: string, toProviderId: string, reason: string): void {
    const from = this.providers.find(p => p.id === fromProviderId)
    const to = this.providers.find(p => p.id === toProviderId)
    if (!from || !to) return
    this.emitFailover({
      fromProviderId: from.id,
      fromModel: from.model,
      toProviderId: to.id,
      toModel: to.model,
      reason: sanitizeErrorText(reason),
      semantic: true,
    })
  }

  activeModel(): string {
    const active = this.providers.find(p => p.id === this.activeProviderId) ?? this.providers[0]
    return active.model
  }

  getStatus(): ModelPoolStatus {
    const currentTime = this.now()
    return {
      activeProviderId: this.activeProviderId,
      activeModel: this.activeModel(),
      failoverCount: this.failoverCount,
      providers: this.providers.map(provider => {
        const stat = this.metrics.get(provider.id)!
        const coolingDown = stat.cooldownUntil !== null && stat.cooldownUntil > currentTime
        return {
          id: provider.id,
          label: provider.label,
          kind: provider.kind,
          model: provider.model,
          priority: provider.priority,
          endpointHost: hostOf(provider.baseURL),
          healthy: !coolingDown,
          cooldownUntil: coolingDown ? stat.cooldownUntil : null,
          consecutiveFailures: stat.consecutiveFailures,
          totalRequests: stat.totalRequests,
          totalSuccesses: stat.totalSuccesses,
          totalFailures: stat.totalFailures,
          lastLatencyMs: stat.lastLatencyMs,
          lastUsedAt: stat.lastUsedAt,
          lastError: stat.lastError
        }
      })
    }
  }

  private orderedCandidates(preferVision = false): ModelPoolProvider[] {
    const currentTime = this.now()
    const healthy: ModelPoolProvider[] = []
    const cooling: ModelPoolProvider[] = []
    for (const provider of this.providers) {
      const stat = this.metrics.get(provider.id)!
      if (stat.cooldownUntil !== null && stat.cooldownUntil > currentTime) {
        cooling.push(provider)
      } else {
        healthy.push(provider)
      }
    }
    cooling.sort((a, b) => (this.metrics.get(a.id)!.cooldownUntil ?? 0) - (this.metrics.get(b.id)!.cooldownUntil ?? 0))
    if (preferVision) {
      const rank = (p: ModelPoolProvider) => Number(p.vision ?? (p.kind === 'google'))
      healthy.sort((a,b) => rank(b) - rank(a))
    }
    return [...healthy, ...cooling]
  }

  async request(
    rawBody: Record<string, any>,
    options: { signal?: AbortSignal; onHeaders?: (provider: ModelPoolProvider) => void; excludeProviderIds?: Iterable<string>; contextBudget?: ContextBudget; operations?: import('./runtimeOperations').RuntimeOperations; scope?:string; beforeAttempt?: () => Promise<void> } = {}
  ): Promise<ModelPoolResponse> {
    const excluded = options.excludeProviderIds ? new Set(options.excludeProviderIds) : null
    const hasImages = rawBody.messages?.some((m:any) => Array.isArray(m.content) && m.content.some((p:any) => p.type === 'image_url'))
    const allCandidates = this.orderedCandidates(hasImages)
    const candidates = excluded?.size ? allCandidates.filter(p => !excluded.has(p.id)) : allCandidates
    if (!candidates.length) {
      throw new Error('No eligible model providers remaining after exclusions')
    }
    let lastFailure: Error | undefined
    let failovers = 0
    let firstFailedProvider: { id: string; model: string; reason: string } | undefined

    for (let index = 0; index < candidates.length; index++) {
      const provider = candidates[index]
      if (options.signal?.aborted) {
        throw options.signal.reason instanceof Error ? options.signal.reason : new Error('Request aborted')
      }
      const stat = this.metrics.get(provider.id)!
      // A retry may use a different tokenizer. Always start with the untouched request.
      const adaptedBody = adaptRequestBody(provider, options.contextBudget?.prepare(rawBody, provider.model) ?? rawBody)
      await options.beforeAttempt?.()
      const end=await options.operations?.begin(provider.model,provider.id,options.scope??'dialogue')
      let usage:unknown, ok=false
      stat.totalRequests++
      const startedAt = this.now()
      const attemptSignal = provider.timeoutMs
        ? (options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(provider.timeoutMs)]) : AbortSignal.timeout(provider.timeoutMs))
        : options.signal

      try {
        const response = await this.fetchImpl(`${provider.baseURL}/chat/completions`, {
          method: 'POST',
          redirect: 'error',
          signal: attemptSignal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${provider.apiKey}`,
            ...(provider.headers ?? {})
          },
          body: JSON.stringify(adaptedBody)
        })
        options.onHeaders?.(provider)
        if (!response.ok) {
          let detail = ''
          try {
            detail = sanitizeErrorText(await response.text())
          } catch {}
          const error = new Error(`Provider ${provider.id} HTTP ${response.status}${detail ? `: ${detail}` : ''}`)
          stat.totalFailures++
          stat.consecutiveFailures++
          stat.lastError = sanitizeErrorText(`HTTP ${response.status}${detail ? ` ${detail}` : ''}`)
          stat.cooldownUntil = this.now() + cooldownDurationMs(response.status, stat.consecutiveFailures, response.headers.get('retry-after'))
          lastFailure = error
          if (!firstFailedProvider) firstFailedProvider = { id: provider.id, model: provider.model, reason: stat.lastError }
          if (index + 1 < candidates.length) {
            failovers++
            this.failoverCount++
            continue
          }
          throw error
        }

        const payload = await response.json() as any
        usage=payload?.usage??payload?.usageMetadata
        if (!payload || !Array.isArray(payload.choices) || !payload.choices.length) {
          const error = new Error(`Provider ${provider.id} returned empty choices`)
          stat.totalFailures++
          stat.consecutiveFailures++
          stat.lastError = 'Empty choices payload'
          stat.cooldownUntil = this.now() + cooldownDurationMs(502, stat.consecutiveFailures, null)
          lastFailure = error
          if (!firstFailedProvider) firstFailedProvider = { id: provider.id, model: provider.model, reason: stat.lastError }
          if (index + 1 < candidates.length) {
            failovers++
            this.failoverCount++
            continue
          }
          throw error
        }

        const finishedAt = this.now()
        stat.totalSuccesses++
        stat.consecutiveFailures = 0
        stat.cooldownUntil = null
        stat.lastError = null
        stat.lastUsedAt = finishedAt
        stat.lastLatencyMs = Math.max(0, finishedAt - startedAt)
        this.activeProviderId = provider.id
        if (firstFailedProvider && provider.id !== firstFailedProvider.id) {
          this.emitFailover({
            fromProviderId: firstFailedProvider.id,
            fromModel: firstFailedProvider.model,
            toProviderId: provider.id,
            toModel: provider.model,
            reason: firstFailedProvider.reason,
          })
        }
        ok=true
        return {
          payload,
          providerId: provider.id,
          vision: provider.vision ?? (provider.kind==='google'),
          providerLabel: provider.label,
          kind: provider.kind,
          model: provider.model,
          failovers,
          ...(firstFailedProvider && provider.id !== firstFailedProvider.id
            ? {
                failoverFromProviderId: firstFailedProvider.id,
                failoverFromModel: firstFailedProvider.model,
                failoverReason: firstFailedProvider.reason,
              }
            : {}),
          latencyMs: stat.lastLatencyMs
        }
      } catch (error) {
        if (options.signal?.aborted) throw error
        const err = error instanceof Error ? error : new Error(String(error))
        if (lastFailure !== err) {
          stat.totalFailures++
          stat.consecutiveFailures++
          stat.lastError = sanitizeErrorText(err.message)
          stat.cooldownUntil = this.now() + cooldownDurationMs(null, stat.consecutiveFailures, null)
          lastFailure = err
          if (!firstFailedProvider) firstFailedProvider = { id: provider.id, model: provider.model, reason: stat.lastError }
          if (index + 1 < candidates.length) {
            failovers++
            this.failoverCount++
            continue
          }
        }
        throw err
      } finally { await end?.(usage,ok) }
    }

    throw lastFailure ?? new Error('All model providers failed')
  }
}

/**
 * Lightweight local OpenAI-compatible HTTP proxy backed by ModelProviderPool,
 * used when HDSI runs without SceneGateway (e.g. FAMILA_HDSI_ACTIONS=0) so Gemini/failover still works seamlessly.
 */
export class ModelPoolProxy {
  private server?: Server
  private readonly token = randomUUID()
  private readonly controllers = new Set<AbortController>()

  constructor(readonly pool: ModelProviderPool, private readonly contextBudget?: ContextBudget,private readonly operations?:import('./runtimeOperations').RuntimeOperations,
    private readonly streaming=false) {}

  async start(): Promise<{ baseURL: string; modelKey: string; model: string; vendor: 'openai' }> {
    this.server = createServer(async (req, res) => {
      if (req.url !== '/chat/completions' || req.method !== 'POST' || req.headers.authorization !== `Bearer ${this.token}`) {
        res.writeHead(403).end()
        return
      }
      const controller = new AbortController()
      this.controllers.add(controller)
      try {
        let raw = ''
        for await (const part of req) {
          raw += part
          if (raw.length > 300000) throw new Error('Request too large')
        }
        const body = JSON.parse(raw)
        if(this.streaming && body.stream){
          const provider=this.pool.primaryProvider()
          const end=await this.operations?.begin(provider.model,provider.id,'dialogue')
          let usage:unknown,done=false
          res.on('close',()=>{if(!res.writableEnded)controller.abort()})
          try{
            const upstream=await fetch(provider.baseURL+'/chat/completions',{
              method:'POST',redirect:'error',signal:controller.signal,
              headers:{'Content-Type':'application/json',Authorization:'Bearer '+provider.apiKey,...provider.headers},
              body:JSON.stringify({...body,model:provider.model,stream_options:{...body.stream_options,include_usage:true}})
            })
            if(!upstream.ok||!upstream.body)throw Error('Streaming provider unavailable')
            res.writeHead(200,{'Content-Type':'text/event-stream'})
            const decoder=new TextDecoder()
            let pending=''
            for await(const chunk of upstream.body as any){
              res.write(chunk)
              const lines=(pending+decoder.decode(chunk,{stream:true})).split('\n')
              pending=lines.pop()??''
              for(const line of lines){
                if(!line.startsWith('data:'))continue
                const data=line.slice(5).trim()
                if(data==='[DONE]'){done=true;continue}
                try{
                  const event=JSON.parse(data)
                  usage=event.usage??event.usageMetadata??usage
                  if(event.choices?.[0]?.finish_reason)done=true
                }catch{}
              }
            }
            res.end()
          }finally{await end?.(usage,done)}
          return
        }
        const result = await this.pool.request(body, { signal: controller.signal, contextBudget: this.contextBudget, operations:this.operations })
        if (result.failovers === 0) this.pool.confirmPrimarySuccess(result.providerId)
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result.payload))
      } catch {
        if (!res.headersSent) res.writeHead(502)
        res.end(JSON.stringify({ error: { message: 'Model pool request failed.' } }))
      } finally {
        this.controllers.delete(controller)
      }
    })
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve))
    const address = this.server.address() as { port: number }
    return {
      baseURL: `http://127.0.0.1:${address.port}`,
      modelKey: this.token,
      model: this.pool.primaryProvider().model,
      vendor: 'openai'
    }
  }

  async close(): Promise<void> {
    for (const controller of this.controllers) controller.abort()
    if (this.server) {
      this.server.closeAllConnections()
      await new Promise<void>(resolve => this.server!.close(() => resolve()))
    }
  }
}
