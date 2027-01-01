import type { HdsiDatabase, Query } from './hdsiDatabase'
import type { EventBatch } from '../events/types'
import type { CharacterCardStore } from './characterCard'
import type { CognitionStore, Evidence } from './cognition'
import type { ContextBudget } from './contextBudget'
import type { DocumentStore } from './documentStore'
import { extractDocumentHeadings } from './documentStore'
import type { ExplorationStore } from './exploration'
import type { ExplorationResearch } from './explorationResearch'
import { GENERATED_IMAGE_ID_RE, type BackgroundImageGenerator, type GeneratedImageCard, type GeneratedMediaStore } from './imageGeneration'
import type { MediaStore } from './mediaStore'
import type { ModelProviderPool, ModelPoolResponse } from './modelPool'
import { ActivitySuspended, normalized, type RuntimeOperations } from './runtimeOperations'
import { claimsWrite, SceneActionStore, type SceneActionsOptions } from './sceneActions'
import { claimsPermanentImage, type DeliveryMeta } from './sceneGateway'
import { formatMindStickerIndex, type StickerStore } from './stickerStore'
import { TRAVEL_TOOLSET_NAME, TRAVEL_TOOLSET_PROMPT } from './travelTools'
import type { RemoteDeviceHub } from './remoteDevices'

function payloadObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

function eventTimestampMs(ev: { occurredAt?: unknown; receivedAt?: unknown }, fallback: number): number {
  if (typeof ev.occurredAt === 'number' && Number.isFinite(ev.occurredAt)) return ev.occurredAt
  if (typeof ev.occurredAt === 'string' && ev.occurredAt.trim()) {
    const parsed = Date.parse(ev.occurredAt)
    if (Number.isFinite(parsed)) return parsed
  }
  if (typeof ev.receivedAt === 'number' && Number.isFinite(ev.receivedAt)) return ev.receivedAt
  return fallback
}

function claimsDocumentDelivery(reply: string): boolean {
  return claimsWrite(
    reply,
    /(?:文档|报告|资料|附件)(?:卡片)?(?:已经|已)?(?:附上|发给你|发过去|发送|整理好|交付|见附件)|(?:已经|已)?(?:发给你|附上|发过去).{0,8}(?:文档|报告|资料|附件)|(?:请查收文档|见文档卡片|见附件)/
  )
}

function claimsMultipleDocs(reply: string): boolean {
  return claimsWrite(
    reply,
    /(?:两份|两篇|2份|2篇|这两份|这两篇).{0,10}(?:文档|报告|资料)|(?:文档|报告|资料).{0,8}(?:两份|两篇|2份|2篇).{0,8}(?:已|整理好|发|附|交付)/
  )
}

function claimsImageDelivery(reply: string): boolean {
  return claimsWrite(
    reply,
    /(?:画好了|图已经|图片已经|刚画的图|头像已经).{0,8}(?:发给你|附上|发过去|送过去)/
  )
}

function claimsStickerDelivery(reply: string): boolean {
  return /\[表情包\]/.test(reply) || claimsWrite(reply, /(?:发给你|发了|附上)(?:一张|个)?表情包/)
}

function claimsAvatarChange(reply: string): boolean {
  return claimsWrite(
    reply,
    /(?:已经|已)(?:帮自己|给自己|把.{0,12})?(?:换上|换好|设为|设置好|更新好|换了).{0,6}头像|头像(?:已经|已)(?:换好|换上|更新|设置好|改好|恢复默认)/
  )
}

const INTERNAL_ID_LEAK_RE =
  /\b(?:self_ref_\d{1,2}|refpic_\d{1,3}|(?:pimg|memimg|genimg|img|doc|ostk|mstk|dev|scr)_[0-9a-f]{12,32})\b|\/api\/(?:persona|memory|media|generated|documents|stickers|devices)\/[^\s"'<>）)]+/gi

const CREATIVE_DRAWER_NAME = '形象与创作'
const CREATIVE_DRAWER_KEYWORDS =
  /画|绘|生图|配图|插画|立绘|头像|表情包|贴纸|透明底|\bpng\b|抠图|收藏.{0,6}(?:表情|图)|删.{0,4}表情|改.{0,4}备注|永久留档|存图|参考图|自画|改图|重画|造型|形象/i

const AWAKENING_ALLOWED_TOOLS = new Set([
  'recall_cognition',
  'save_cognition',
  'view_memory_image',
  'view_persona_image',
  'set_avatar',
  'personal_thought',
  'read_exploration',
  'explore_public',
  'revise_self_persona',
  'read_document',
  'personal_note',
  'query_weather'
])

function formatBeijingNow(ms = Date.now()): string {
  const d = new Date(ms + 8 * 3600000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} ${days[d.getUTCDay()]}（北京时间）`
}

function sanitizeOutboundText(raw: string): string {
  return raw
    .replace(INTERNAL_ID_LEAK_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function splitNativeBubbles(raw: string, maxBubbles = 2): string[] {
  const cleaned = sanitizeOutboundText(raw)
  if (!cleaned) return []
  const parts = cleaned
    .split(/\n[ \t]*---[ \t]*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length <= maxBubbles) return parts
  return [...parts.slice(0, maxBubbles - 1), parts.slice(maxBubbles - 1).join('\n\n')]
}

function extractReceiptDocIds(batch: EventBatch): string[] {
  const seen = new Set<string>()
  for (const ev of batch.events) {
    if (ev.type !== 'agent_result' && ev.type !== 'tool_result') continue
    const p = payloadObj(ev.payload)
    if (p.status && p.status !== 'completed') continue
    if (Array.isArray(p.documents)) {
      for (const doc of p.documents as any[]) {
        if (doc && typeof doc.id === 'string') seen.add(doc.id)
      }
    }
    const summary = typeof p.summary === 'string' ? p.summary : ''
    if (!summary) continue
    try {
      const parsed = JSON.parse(summary)
      if (Array.isArray(parsed?.documents)) {
        for (const doc of parsed.documents) {
          if (doc && typeof doc.id === 'string') seen.add(doc.id)
        }
      }
    } catch {}
  }
  return [...seen]
}

function extractReceiptImageInfo(batch: EventBatch): {
  ids: string[]
  meta: Map<string, { purpose?: 'general' | 'sticker' | 'avatar'; stickerNote?: string }>
} {
  const seen = new Set<string>()
  const meta = new Map<string, { purpose?: 'general' | 'sticker' | 'avatar'; stickerNote?: string }>()
  const collect = (img: any) => {
    if (!img || typeof img.id !== 'string' || !GENERATED_IMAGE_ID_RE.test(img.id)) return
    seen.add(img.id)
    const info: { purpose?: 'general' | 'sticker' | 'avatar'; stickerNote?: string } = {}
    if (img.purpose === 'sticker' || img.purpose === 'avatar' || img.purpose === 'general') info.purpose = img.purpose
    if (typeof img.stickerNote === 'string' && img.stickerNote.trim()) info.stickerNote = img.stickerNote.trim()
    if (info.purpose || info.stickerNote) meta.set(img.id, info)
  }
  for (const ev of batch.events) {
    if (ev.type !== 'agent_result' && ev.type !== 'tool_result') continue
    const p = payloadObj(ev.payload)
    if (p.status && p.status !== 'completed') continue
    if (Array.isArray(p.generatedImages)) {
      for (const img of p.generatedImages as any[]) collect(img)
    }
    const summary = typeof p.summary === 'string' ? p.summary : ''
    if (!summary) continue
    try {
      const parsed = JSON.parse(summary)
      if (Array.isArray(parsed?.generatedImages)) {
        for (const img of parsed.generatedImages) collect(img)
      }
    } catch {}
  }
  return { ids: [...seen], meta }
}

function assistantHistoryMessage(choiceMessage: any, content: string, toolCalls?: any[]) {
  const message: Record<string, any> = { role: 'assistant', content }
  if (toolCalls && toolCalls.length > 0) message.tool_calls = toolCalls
  if (choiceMessage?.extra_content !== undefined) message.extra_content = choiceMessage.extra_content
  return message
}

function safeAuditPreview(tool: string, result: unknown): string {
  if (['read_document', 'view_persona_image', 'view_memory_image', 'view_chat_image', 'view_device_screen'].includes(tool)) {
    const ok = typeof result === 'object' && result !== null ? (result as any).ok !== false : true
    return ok ? '[已读取内容，预览已省略]' : sanitizeOutboundText(String((result as any)?.error ?? '失败')).slice(0, 120)
  }
  const raw = typeof result === 'string' ? result : JSON.stringify(result ?? null)
  return sanitizeOutboundText(raw).slice(0, 180)
}

export interface DirectChatEngineDeps {
  db: HdsiDatabase
  postgres: boolean
  pool: ModelProviderPool
  characterCard: CharacterCardStore
  actionsOptions: SceneActionsOptions
  contextBudget: ContextBudget
  operations?: RuntimeOperations
  media?: MediaStore
  documents?: DocumentStore
  stickers?: StickerStore
  cognition?: CognitionStore
  exploration?: ExplorationStore
  research?: ExplorationResearch
  imageGen?: BackgroundImageGenerator
  generatedMedia?: GeneratedMediaStore
  remoteDevices?: RemoteDeviceHub
  getStancePrompt?: () => string | undefined
  getPortraitPrompt?: () => string | undefined
  confirmedStops?: (events: any[]) => Promise<string[]>
  onProgress?: (batchId: string, stage: string) => void
  onVisionFallback?: () => void
  isOwner: boolean
}

export interface DirectBatchResult {
  bubbles: string[]
  silent: boolean
  reflection: string
  dialogueEntryId: number | null
  deliveryMeta?: DeliveryMeta
  stagedStickerId?: string
  deliveredDocIds: string[]
  deliveredImageIds: string[]
  recoveredFromCommit?: boolean
}

export type DirectBatchCommitHook = (
  query: Query,
  committed: { bubbles: string[]; silent: boolean; reflection: string; dialogueEntryId: number | null }
) => Promise<void>

/**
 * Direct Native RP Chat Engine:
 * - Zero HDSI theater-script wrapper, zero third-person scene generation, zero JSON schema ceremony.
 * - Uses the model's native conversational / RP ability + native function calling + full Famila harness.
 * - Crash-safe: checks prior batch commit before inference and commits log, outbox, and batch settlement atomically.
 */
export class DirectChatEngine {
  readonly store: SceneActionStore
  private readonly maxActions: number
  private readonly recentToolsets = new Map<string, number>()
  private readonly controllers = new Set<AbortController>()

  constructor(private readonly deps: DirectChatEngineDeps) {
    this.maxActions = Math.min(8, Math.max(1, deps.actionsOptions.maxActions ?? 6))
    this.store = new SceneActionStore(
      deps.db,
      deps.actionsOptions.tools,
      deps.actionsOptions.toolsets,
      deps.actionsOptions.onAudit
    )
  }

  async initialize() {
    await this.store.ready
    await this.deps.db.run(
      this.deps.postgres
        ? `CREATE TABLE IF NOT EXISTS famila_dialogue_log (
            id SERIAL PRIMARY KEY,
            kind TEXT NOT NULL,
            content TEXT NOT NULL,
            occurred_at DOUBLE PRECISION NOT NULL,
            metadata_json TEXT NOT NULL DEFAULT '{}'
          )`
        : `CREATE TABLE IF NOT EXISTS famila_dialogue_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            content TEXT NOT NULL,
            occurred_at DOUBLE PRECISION NOT NULL,
            metadata_json TEXT NOT NULL DEFAULT '{}'
          )`
    )
    await this.deps.db.run('CREATE INDEX IF NOT EXISTS famila_dialogue_log_kind ON famila_dialogue_log(kind, id)')
  }

  async close() {
    for (const c of this.controllers) c.abort()
    this.controllers.clear()
  }

  async recentEntries(limit = 3): Promise<Array<{ id: number; occurredAt: number | null; content: string }>> {
    const size = Math.max(1, Math.min(10, Math.floor(limit)))
    const rows = await this.deps.db.all(
      "SELECT id, content, occurred_at FROM famila_dialogue_log WHERE kind IN ('assistant-reply','reflection') ORDER BY id DESC LIMIT ?",
      size
    )
    return rows.map((r: any) => ({
      id: Number(r.id),
      occurredAt: r.occurred_at != null ? Number(r.occurred_at) : null,
      content: String(r.content ?? '').trim()
    }))
  }

  async logEntry(
    q: Query,
    kind: 'user-message' | 'assistant-reply' | 'reflection',
    content: string,
    occurredAt: number,
    metadata: Record<string, unknown> = {}
  ): Promise<number> {
    if (this.deps.postgres) {
      const inserted = await q(
        'INSERT INTO famila_dialogue_log (kind, content, occurred_at, metadata_json) VALUES (?, ?, ?, ?) RETURNING id',
        kind,
        content,
        occurredAt,
        JSON.stringify(metadata)
      )
      return Number(inserted.rows[0]?.id ?? 0)
    }
    await q(
      'INSERT INTO famila_dialogue_log (kind, content, occurred_at, metadata_json) VALUES (?, ?, ?, ?)',
      kind,
      content,
      occurredAt,
      JSON.stringify(metadata)
    )
    const row = (await q('SELECT last_insert_rowid() AS id')).rows[0]
    return Number(row?.id ?? 0)
  }

  async loadRecentReflections(limit = 2, now = Date.now(), maxAgeMs = 48 * 3600 * 1000): Promise<string[]> {
    const size = Math.max(1, Math.min(5, Math.floor(limit)))
    const rows = await this.deps.db.all(
      "SELECT content FROM famila_dialogue_log WHERE kind='reflection' AND occurred_at>=? AND content<>'静默独处思考完成。' ORDER BY id DESC LIMIT ?",
      now - maxAgeMs,
      size
    )
    return rows
      .map((r: any) => String(r.content ?? '').trim())
      .filter((t: string) => t.length > 0 && t !== '静默独处思考完成。')
      .reverse()
  }

  /** Only load settled/delivered conversation history; never leak queued, processing, or failed turns. */
  private async loadRecentHistory(
    currentBatchId: string,
    maxRows = 28
  ): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
    const rows = await this.deps.db.all(
      `WITH u AS (
        SELECT client_id AS id, text AS content, created, rowid AS seq, 'user' AS role
        FROM inbox
        WHERE kind='user_message' AND status IN ('completed','delivered')
          AND (batch_id IS NULL OR batch_id <> ?)
        ORDER BY rowid DESC LIMIT ?
      ), a AS (
        SELECT CAST(rowid AS TEXT) AS id, content, created, rowid AS seq, 'assistant' AS role
        FROM outbox
        WHERE (batch_id IS NULL OR batch_id <> ?)
        ORDER BY rowid DESC LIMIT ?
      ), combined AS (
        SELECT * FROM u UNION ALL SELECT * FROM a
        ORDER BY created DESC, role ASC, seq DESC LIMIT ?
      )
      SELECT role, content FROM combined ORDER BY created ASC, role DESC, seq ASC`,
      currentBatchId,
      maxRows,
      currentBatchId,
      maxRows,
      maxRows
    )
    const merged: Array<{ role: 'user' | 'assistant'; content: string }> = []
    for (const r of rows) {
      const role: 'user' | 'assistant' = r.role === 'assistant' ? 'assistant' : 'user'
      const text = String(r.content ?? '').trim()
      if (!text) continue
      const prev = merged[merged.length - 1]
      if (prev && prev.role === role) {
        prev.content = prev.content + '\n' + text
      } else {
        merged.push({ role, content: text })
      }
    }
    return merged
  }

  /** Check whether a batch already committed outputs before a crash/restart so recovery never double-sends. */
  private async findCommittedBatch(batchId: string): Promise<DirectBatchResult | null> {
    const existingOutbox = await this.deps.db.all(
      'SELECT content, meta FROM outbox WHERE batch_id=? ORDER BY rowid ASC',
      batchId
    )
    const existingLogs = await this.deps.db.all(
      "SELECT id, kind, content FROM famila_dialogue_log WHERE metadata_json LIKE ? ORDER BY id ASC",
      `%"eventBatchId":"${batchId}"%`
    )
    if (!existingOutbox.length && !existingLogs.length) return null
    const bubbles = existingOutbox.map((r: any) => String(r.content ?? '')).filter(Boolean)
    const reflectionRow = existingLogs.find((r: any) => r.kind === 'reflection')
    const replyRow = existingLogs.find((r: any) => r.kind === 'assistant-reply')
    let deliveryMeta: DeliveryMeta | undefined
    if (existingOutbox[0]?.meta) {
      try {
        deliveryMeta = JSON.parse(String(existingOutbox[0].meta))
      } catch {}
    }
    return {
      bubbles,
      silent: bubbles.length === 0 && Boolean(reflectionRow),
      reflection: reflectionRow ? String(reflectionRow.content ?? '') : '',
      dialogueEntryId: Number(replyRow?.id ?? reflectionRow?.id ?? 0) || null,
      deliveryMeta,
      deliveredDocIds: [],
      deliveredImageIds: [],
      recoveredFromCommit: true
    }
  }

  async runBatch(batch: EventBatch, onCommit?: DirectBatchCommitHook): Promise<DirectBatchResult> {
    // Crash-safe recovery check: if outputs were already persisted for this batch, only finish settlement.
    const prior = await this.findCommittedBatch(batch.id)
    if (prior) {
      if (onCommit) {
        await this.deps.db.transaction(async (q) => {
          await onCommit(q, {
            bubbles: prior.bubbles,
            silent: prior.silent,
            reflection: prior.reflection,
            dialogueEntryId: prior.dialogueEntryId
          })
        })
      }
      return prior
    }

    const controller = new AbortController()
    this.controllers.add(controller)
    const startedBatchAt = Date.now()
    try {
      const events = batch.events
      const isSelfAwakening = events.length > 0 && events.every((e) => e.source === 'self_awakening')
      const userEvents = events.filter((e) => e.type === 'user_message')
      const receiptEvents = events.filter((e) => e.type === 'agent_result' || e.type === 'tool_result')
      const userText = userEvents
        .map((e) => {
          const p = payloadObj(e.payload)
          return typeof p.text === 'string' ? p.text.trim() : ''
        })
        .filter(Boolean)
        .join('\n')
      const requestId = userEvents.at(-1)?.eventId ?? events[0]?.eventId

      const enqueueCanContact = isSelfAwakening ? payloadObj(events[0]?.payload).canContact === true : false
      const canContact = () =>
        enqueueCanContact &&
        this.deps.actionsOptions.allowAwakeningContact?.() === true &&
        !this.deps.operations?.contactPaused &&
        !this.deps.operations?.paused
      const permitted = (name: string) => !isSelfAwakening || AWAKENING_ALLOWED_TOOLS.has(name)

      // Frozen per-turn persona visual anchor snapshot (prevents mid-turn refId shifts)
      const anchorSnapshot = await this.deps.characterCard.buildTurnSnapshot()
      const anchors = anchorSnapshot.anchors

      // Short alias maps for memory/generated image references within this single turn
      const refToFull = new Map<string, string>()
      const fullToRef = new Map<string, string>()
      const shortRef = (fullId: string) => {
        const hit = fullToRef.get(fullId)
        if (hit) return hit
        const alias = 'refpic_' + String(fullToRef.size + 1).padStart(3, '0')
        fullToRef.set(fullId, alias)
        refToFull.set(alias, fullId)
        return alias
      }
      const resolveRef = (raw: unknown): string => {
        const s = String(raw ?? '').trim()
        return refToFull.get(s) ?? s
      }

      // Re-verify ready artifacts against the active tenant store (idempotent on duplicate receipts)
      const rawDocIds = extractReceiptDocIds(batch)
      const { ids: rawImgIds, meta: receiptImgMeta } = extractReceiptImageInfo(batch)
      const readyDocs = rawDocIds.length && this.deps.documents ? await this.deps.documents.ready(rawDocIds) : []
      const readyImages: GeneratedImageCard[] = (
        rawImgIds.length && this.deps.imageGen?.store ? await this.deps.imageGen.store.ready(rawImgIds) : []
      ).map((card) => {
        const extra = receiptImgMeta.get(card.id)
        return extra ? { ...card, ...extra } : card
      })
      const selectedDocs = new Set<string>()
      const deliveredImages = new Set<string>()
      const outMediaStore = this.deps.generatedMedia ?? this.deps.imageGen?.store
      let sentScreenshotThisTurn = false
      const discardedImages = new Set<string>()
      const handledImages = new Set<string>()
      let avatarUpdated = false
      let stagedStickerId: string | undefined
      let startedImageJob = false
      let authored = false

      await this.deps.characterCard.refreshFromDb?.()
      const cardPrompt = await this.deps.characterCard.buildSystemPrompt(anchors)

      // Dynamic context signals
      const focusText = isSelfAwakening
        ? String(payloadObj(events[0]?.payload).seedTopic ?? '')
        : [
            userText,
            ...receiptEvents.map((e) => {
              const p = payloadObj(e.payload)
              return typeof p.summary === 'string' ? p.summary : ''
            })
          ]
            .filter(Boolean)
            .join('\n')
      const recalled =
        this.deps.cognition && focusText
          ? await this.deps.cognition.recall(focusText, undefined, isSelfAwakening)
          : []
      const explorations =
        this.deps.exploration && focusText
          ? await this.deps.exploration.recall(
              focusText,
              isSelfAwakening,
              recalled.map((r) => r.id)
            )
          : []
      const portrait = this.deps.getPortraitPrompt?.()
      const ownerSchedule = !isSelfAwakening
        ? await this.deps.actionsOptions.attendanceContext?.().catch(() => undefined)
        : undefined
      const capabilityNotice =
        !isSelfAwakening && userEvents.length > 0
          ? await this.deps.actionsOptions.capabilityNotice?.().catch(() => null)
          : null
      const restorationNotice = this.deps.actionsOptions.restorationNotice?.() || ''
      // Normalize events with original eventId so confirmedStops matches background_task_updates reliably.
      const normalizedStopEvents = events.map((e) => ({
        id: e.eventId,
        type: e.type,
        source: e.source,
        payload: e.payload
      }))
      const stops = this.deps.confirmedStops ? await this.deps.confirmedStops(normalizedStopEvents) : []

      const recentReflections = await this.loadRecentReflections(2, startedBatchAt)

      // Compose clean native-RP system prompt
      const sysParts: string[] = [
        cardPrompt,
        `当前时间：${formatBeijingNow(startedBatchAt)}。`,
        isSelfAwakening
          ? '【独处清醒时段】这段时间只属于你，没有任何虚构场景或剧本。你可以安静思考、回看记忆、整理想法或做公开探索；默认保持静默，请以 [SILENT] 开头，随后用 1~2 句简短真实的内心随想（80字内）记下此刻掠过的念头、感受或观察（仅留作内部沉淀，绝不会发给对方）；若确实毫无思绪也可只写 [SILENT]。' +
            (canContact()
              ? '只有当你明确决定此刻要发一条聊天消息给 YZ 时，才必须在回复最开头写 [SEND] 紧跟消息正文（80字内）；没有 [SEND] 前缀或带有 [SILENT] 的内容都不会发给对方。'
              : '本次保持静默思考，请勿发消息，以 [SILENT] 开头写下 1~2 句简短内心随想即可。')
          : '【对话方式】日常一对一聊天，不要用 Markdown 加粗、不列编号或项目符号清单，不套“先夸再分点总结”的顾问腔（长结构化资料走文档工具）。说完自然落句，不习惯性每轮结尾抛反问。需要换气时可在两句间单独一行写 --- 拆成 2 条短消息。不写第三人称旁白，不向对方说出内部编号或工具名。'
      ]

      if (recentReflections.length) {
        sysParts.push(
          '【你近期独处时记下的零星随想】仅作你自己的背景心境参考，聊天时不必刻意提起：\n' +
            recentReflections.map((r) => `- ${r}`).join('\n')
        )
      }

      if (portrait) sysParts.push(portrait)
      if (ownerSchedule) sysParts.push(`【对方今日作息参考】${ownerSchedule}（仅作自然背景了解，不必主动盘问）。`)
      if (restorationNotice) sysParts.push(restorationNotice)
      if (capabilityNotice?.text) sysParts.push(capabilityNotice.text)

      if (recalled.length) {
        const memLines = recalled.map((item) => {
          const bits = [item.summary ? `- ${item.title}：${item.summary}` : `- ${item.title}`]
          if (item.appearance) bits.push(`外观：${item.appearance}`)
          if (item.impression) bits.push(`你的印象：${item.impression}`)
          if (item.update) bits.push(`近况：${item.update}`)
          if (item.occurredAt) bits.push(`时间：${item.occurredAt}`)
          if (item.stage) bits.push(`阶段：${item.stage}`)
          if (typeof item.assetId === 'string') bits.push(`可查看参考图：${shortRef(item.assetId)}`)
          return bits.join('；')
        })
        sysParts.push(
          '【你记得的往事与共同背景】以下都是你们以前真实聊过、看过的事。如果和当前话题直接相关，直接把它当成彼此已知的共同前提自然接着聊（不要假装第一次听说，也不要重复追问已经知道的设定）；若与当下无关，不必生硬提起。想看清留存的图片时可调用 view_memory_image。\n' +
            memLines.join('\n')
        )
      }

      if (explorations.length) {
        sysParts.push(
          '【你的近期探索线索】\n' +
            explorations.map((e: any) => `- ${e.topic}：${e.summary || e.question || ''}`).join('\n')
        )
      }

      const stance = !isSelfAwakening ? this.deps.getStancePrompt?.() : undefined
      const hasCodex = !isSelfAwakening && this.store.toolDefinitions().some((t: any) => t.function?.name === 'background_work')
      if (stance || hasCodex) {
        const cleanStance = stance ? stance.replace(/^【续写与行动倾向：/, '【行动倾向：') : '【行动倾向】'
        const codexBit = hasCodex
          ? ' 遇到需要写脚本、数据处理、深度查证等现有工具搞不定的事，可通过 background_work 委派后台 Codex 尝试。'
          : ''
        sysParts.push(cleanStance + codexBit)
      }

      if (this.deps.imageGen && !isSelfAwakening && !readyImages.length) {
        const recentGen = (await this.deps.imageGen.store.recent(4)).filter((g: any) => g.status !== 'expired')
        const recentNote = recentGen.length
          ? ' 近期自画图：' + recentGen.map((g: any) => `${shortRef(g.id)}（${g.note || '画作'}）`).join('、') + '。'
          : ''
        sysParts.push(
          `【创作能力】需要画图、换头像或自创表情包时，直接调用对应工具在后台完成（受理后简短回应即可）。${recentNote}`
        )
      }

      if (readyImages.length) {
        const hasStickerPurpose = readyImages.some((c) => c.purpose === 'sticker')
        const brief = readyImages
          .map((c) => {
            const tag =
              c.purpose === 'sticker'
                ? `自创表情包「${c.stickerNote || c.note || '表情'}」`
                : c.purpose === 'avatar'
                  ? '自画头像'
                  : c.note || '画作'
            return `${c.id}（${c.model}，${c.width}×${c.height}${c.format === 'png' ? '，PNG 原图' : ''}，${tag}）`
          })
          .join('；')
        const guidance = hasStickerPurpose
          ? '【你创作的表情包已画好并展示给你】请基于实际画面判断：满意请调用 collect_mind_sticker（sourceType="generated_media"，备注写清「情绪+动作+适用场景」，如「捂脸叹气-对方倒霉或亏钱时安慰用」）收进你的私有表情库，随后可直接调用 send_mind_sticker 把这张刚做好的新表情发出来试试（不必再用 deliver_image 重复发原图，除非对方特意要看高清原图）；画崩或不合适请调用 discard_image 放弃，并可调整描述重画一次。如果是透明底 PNG 原图，预览里显示白/黑/灰底属正常透明通道，不要误判成有底色。切勿把图片编号说给对方。可操作图片：'
          : '【刚画好的图已展示给你】请基于实际画面自然评价：满意可调用 deliver_image 绑定编号发给对方，也可以调用 set_avatar 设为自己的聊天头像、collect_mind_sticker 收进自己表情库或 archive_memory_image 永久留档；画崩或不合适必须调用 discard_image 放弃，并说明或调用 generate_image 重画一次。如果是透明底 PNG 原图，预览里可能显示为白/黑/灰底，但这属于正常透明通道显示，不必误判成有底色。切勿把图片编号说给对方。可操作图片：'
        sysParts.push(guidance + brief)
      }

      if (readyDocs.length) {
        const brief = readyDocs
          .map((d) => `${d.id}《${d.title}》（${d.charCount}字）：${d.summary}`)
          .join('\n')
        sysParts.push('【后台文档已就绪】发给对方前必须先调用 deliver_document 绑定编号，再用一两句自然告知对方。\n' + brief)
      }

      if (stops.length) {
        sysParts.push(`已确认对方要求停止的后台任务已结束（${stops.join('、')}），请简短自然地告诉对方一声。`)
      }

      const stickerTools =
        !isSelfAwakening && (userEvents.length > 0 || readyImages.length > 0) ? this.deps.stickers : undefined
      let mindStickerCount = 0
      if (stickerTools) {
        const { items } = await stickerTools.list('mind')
        mindStickerCount = items.length
        if (items.length === 0) {
          sysParts.push(
            this.deps.imageGen
              ? '私有表情包：0/30（可用 create_sticker 自创或 collect_mind_sticker 收藏）。'
              : '私有表情包：0/30（可用 collect_mind_sticker 收藏）。'
          )
        } else {
          const idx = formatMindStickerIndex(items, startedBatchAt)
          sysParts.push(
            `私有表情包（${items.length}/30）：\n${idx}\n按语境选一张用 send_mind_sticker 发送（纯贴图写 [表情包]），尽量错开刚发过的表情。`
          )
        }
      }

      if (this.deps.operations?.networkPaused) {
        sysParts.push('工具联网暂时停用，实时外部信息无法查证时请如实说明。')
      }

      // Build messages array: [system, ...settled history, current turn]
      const messages: any[] = [{ role: 'system', content: sysParts.filter(Boolean).join('\n\n') }]
      const history = await this.loadRecentHistory(batch.id, 28)
      for (const h of history) messages.push(h)

      // Prepare current turn multimodal content
      const mediaParts: any[] = []
      const userEventIds = userEvents.map((e) => e.eventId)
      if (userEventIds.length && this.deps.media) {
        mediaParts.push(...(await this.deps.media.parts(userEventIds)))
        const imgs = await this.deps.media.images(userEventIds)
        if (imgs.length) {
          mediaParts.push({
            type: 'text',
            text: '本轮对方发来的图片编号（仅用于工具收藏或归档，切勿念出）：' + imgs.map((i) => i.mediaId).join('、')
          })
        }
        if (this.deps.stickers) {
          mediaParts.push(...(await this.deps.stickers.parts(userEventIds)))
        }
      }
      if (readyImages.length && this.deps.imageGen) {
        const genParts = await this.deps.imageGen.store.parts(readyImages.map((i) => i.id))
        if (genParts.length) {
          mediaParts.push(
            {
              type: 'text',
              text: '这是刚才在后台生成的实际图片（编号仅用于工具，切勿写进回复）：' + readyImages.map((i) => i.id).join('、')
            },
            ...genParts
          )
        }
      }

      // Always include receipt summaries even in mixed batches alongside user messages.
      const receiptSummaries = receiptEvents.map((e) => {
        const p = payloadObj(e.payload)
        const taskTag = typeof p.taskId === 'string' ? `任务 ${p.taskId}` : e.source
        const statusTag = typeof p.status === 'string' ? `（${p.status}）` : ''
        const raw = typeof p.summary === 'string' ? p.summary : JSON.stringify(e.payload ?? {})
        let text = raw.slice(0, 800)
        try {
          const parsed = JSON.parse(raw)
          if (typeof parsed?.summary === 'string') text = parsed.summary.slice(0, 800)
        } catch {}
        return `- ${taskTag}${statusTag}：${text}`
      })

      let currentPromptText = ''
      if (isSelfAwakening) {
        const seed = String(payloadObj(events[0]?.payload).seedTopic ?? '自由思考')
        currentPromptText = `[独处清醒触发 · 引子：${seed}]`
      } else {
        const sections: string[] = []
        if (userText) sections.push(userText)
        if (receiptSummaries.length) sections.push(`[后台任务回执]\n${receiptSummaries.join('\n')}`)
        currentPromptText = sections.join('\n\n') || '[收到消息]'
      }

      if (mediaParts.length) {
        messages.push({
          role: 'user',
          content: [{ type: 'text', text: currentPromptText }, ...mediaParts]
        })
      } else {
        messages.push({ role: 'user', content: currentPromptText })
      }

      // Active toolsets (auto-preopen on topic keywords + 2-turn lease)
      const activeToolsets = new Set<string>()
      const touchedToolsets = new Set<string>()
      for (const [name, ttl] of [...this.recentToolsets.entries()]) {
        if (ttl > 0) activeToolsets.add(name)
        else this.recentToolsets.delete(name)
      }
      for (const ts of this.store.toolsets) {
        if (ts.keywords && ts.keywords.test(focusText)) {
          activeToolsets.add(ts.name)
          touchedToolsets.add(ts.name)
        }
      }
      if (!isSelfAwakening && activeToolsets.has(TRAVEL_TOOLSET_NAME) && typeof messages[0]?.content === 'string') {
        messages[0] = { role: 'system', content: `${messages[0].content}\n\n${TRAVEL_TOOLSET_PROMPT}` }
      }

      const assets = this.deps.cognition?.assets
      const hasPermanent = !!(assets && (await assets.list()).length > 0)
      const hasChatImages = !!(this.deps.media && (await this.deps.media.recent()).length > 0)
      const hasGeneratedImages = !!(
        this.deps.imageGen &&
        (readyImages.length > 0 || (await this.deps.imageGen.store.recent()).length > 0)
      )
      const registeredDevices =
        this.deps.isOwner && !isSelfAwakening && this.deps.remoteDevices
          ? await this.deps.remoteDevices.listDevices()
          : []
      const hasRemoteDevices = registeredDevices.length > 0
      const hasRemoteControlFocus = /帮我点|操作(?:电脑|桌面|窗口|软件)|打开.*软件|输入|回车|快捷键|关掉.*窗口|切一下/i.test(focusText)
      const hasRemoteControlTool =
        this.deps.isOwner &&
        !isSelfAwakening &&
        !!this.deps.remoteDevices &&
        (registeredDevices.some((d) => d.effectiveControlEnabled || d.localControlEnabled) || hasRemoteControlFocus)
      const hasLocalCodexFocus = /codex|本地(?:项目|代码|仓库|会话)|windows|电脑|改代码|跑测试/i.test(focusText)
      const hasLocalCodexTools =
        this.deps.isOwner &&
        !isSelfAwakening &&
        !!this.deps.remoteDevices &&
        (registeredDevices.some((d) => d.effectiveCodexEnabled || d.localCodexEnabled || d.codexAvailable) ||
          hasLocalCodexFocus)
      if (hasRemoteDevices && typeof messages[0]?.content === 'string') {
        const ctrlHint = hasRemoteControlTool
          ? '\n【远端桌面全量键鼠极速操控】当 YZ 让你操作他电脑时，优先用 inspect_device_ui（毫秒级极速扫描窗口列表与前台 Windows UIA 可点击控件 #ref，不传大图）或 view_device_screen（看图+控件树，支持 monitorIndex 切主/副屏），再用 operate_device_desktop 批量执行最多 20 步动作：优先用 click_ref/double_click_ref/right_click_ref 直接按控件编号 #ref 精准命中（像浏览器 ref 一样零偏差），大段中文/代码用 paste_text 瞬间粘贴，切软件用 focus_window / open_app / open_url，也支持 click(可传 count 连点)、triple_click、mouse_down/up、drag、scroll、type_text、hotkey(可传 count 重复)、key_down/up、read_clipboard/set_clipboard 与多屏 monitorIndex（受托盘开关与隐私黑名单保护）。'
          : ''
        const codexHint = hasLocalCodexTools
          ? '\n【本机 Codex 委派】当 YZ 让你操作或查看他电脑上的本地 Codex 时，可用 list_local_codex 查看白名单项目与最近会话，用 read_local_codex 读取会话/任务进展，用 dispatch_local_codex 在白名单项目里后台发起或续跑任务（受设备托盘「只读/允许改代码」权限与总开关约束），用 cancel_local_codex 随时中止。'
          : ''
        messages[0] = {
          role: 'system',
          content:
            messages[0].content +
            '\n\n【远端设备看屏与截屏发图】YZ 绑定了桌面设备；平时让你帮忙看屏幕时调用 list_my_devices / view_device_screen（默认阅后即焚）；当 YZ 让你「截张图发过来看看」或你需要直接展示电脑画面时，调用 send_device_screenshot（支持 monitorIndex 截主屏/副屏），截图会直接作为图片发进聊天框（若命中隐私黑名单或离线请如实说明）。' +
            ctrlHint +
            codexHint
        }
      }
      const canReadDocs = !!(this.deps.documents && (await this.deps.documents.hasDelivered()))
      const archived = new Set<string>()

      const hasCreativeTools = Boolean(
        !isSelfAwakening &&
          (this.deps.imageGen ||
            stickerTools ||
            (assets && (anchors.length > 0 || hasPermanent || hasChatImages || hasGeneratedImages || this.deps.characterCard.get().avatarAssetId)))
      )
      if (
        hasCreativeTools &&
        (CREATIVE_DRAWER_KEYWORDS.test(focusText) || readyImages.length > 0 || mediaParts.length > 0)
      ) {
        activeToolsets.add(CREATIVE_DRAWER_NAME)
        touchedToolsets.add(CREATIVE_DRAWER_NAME)
      }

      const generateImageTool = () => ({
        type: 'function',
        function: {
          name: 'generate_image',
          description: `后台生图/改图（标准 ${this.deps.imageGen!.config.model}；高精度或强一致选精细 ${this.deps.imageGen!.config.precisionModel}）。透明底或 PNG 原图传 transparent=true/format="png"；画自己时把 self_ref_01 等编号填入 refIds。`,
          parameters: {
            type: 'object',
            properties: {
              prompt: { type: 'string' },
              size: { type: 'string', enum: ['方图', '横图', '竖图'] },
              tier: { type: 'string', enum: ['标准', '精细'] },
              transparent: { type: 'boolean', description: '透明底 PNG 原图' },
              format: { type: 'string', enum: ['png', 'webp'] },
              purpose: { type: 'string', enum: ['general', 'avatar'] },
              refIds: { type: 'array', maxItems: 4, items: { type: 'string' } },
              note: { type: 'string' }
            },
            required: ['prompt'],
            additionalProperties: false
          }
        }
      })

      const createStickerTool = () => ({
        type: 'function',
        function: {
          name: 'create_sticker',
          description:
            '后台自创透明底 PNG 表情包（默认对齐自身形象参考）。成图展示后满意再 collect_mind_sticker 收藏并可 send_mind_sticker 发送。',
          parameters: {
            type: 'object',
            properties: {
              expression: {
                type: 'string',
                description: '1-40字「情绪+动作+适用场景」备注（如：偷笑得意-调侃时用）'
              },
              prompt: { type: 'string', description: '动作、神态与构图描述（无需手写透明底）' },
              caption: { type: 'string', description: '可选极短配字，留空则纯图无字' },
              useSelfRef: { type: 'boolean', description: '默认 true，参考自身设定图' },
              refIds: { type: 'array', maxItems: 4, items: { type: 'string' } },
              tier: { type: 'string', enum: ['标准', '精细'] }
            },
            required: ['expression', 'prompt'],
            additionalProperties: false
          }
        }
      })

      const buildTools = (): any[] => {
        const availableReadyImages = readyImages.filter((c) => !discardedImages.has(c.id))
        const creativeOpen = activeToolsets.has(CREATIVE_DRAWER_NAME) || isSelfAwakening
        const tools: any[] = this.store.toolDefinitions(activeToolsets).map((t: any) => {
          if (t?.function?.name !== 'open_toolset' || !hasCreativeTools || creativeOpen) return t
          const curEnum: string[] = Array.isArray(t.function?.parameters?.properties?.['名称']?.enum)
            ? [...t.function.parameters.properties['名称'].enum]
            : []
          if (!curEnum.includes(CREATIVE_DRAWER_NAME)) curEnum.push(CREATIVE_DRAWER_NAME)
          return {
            ...t,
            function: {
              ...t.function,
              description: `打开工具集：按需挂载 ${curEnum.join('/')}`,
              parameters: {
                ...t.function.parameters,
                properties: {
                  ...t.function.parameters.properties,
                  名称: { ...t.function.parameters.properties['名称'], enum: curEnum }
                }
              }
            }
          }
        })
        if (hasCreativeTools && !creativeOpen && !tools.some((t: any) => t?.function?.name === 'open_toolset')) {
          tools.push({
            type: 'function',
            function: {
              name: 'open_toolset',
              description: `打开工具集：按需挂载 ${CREATIVE_DRAWER_NAME}`,
              parameters: {
                type: 'object',
                properties: { 名称: { type: 'string', enum: [CREATIVE_DRAWER_NAME] } },
                required: ['名称'],
                additionalProperties: false
              }
            }
          })
        }

        if (anchors.length > 0) {
          tools.push({
            type: 'function',
            function: {
              name: 'view_persona_image',
              description: '查看自己人物设定参考原图（传入 self_ref_01 等编号）。',
              parameters: {
                type: 'object',
                properties: { refId: { type: 'string' } },
                required: ['refId'],
                additionalProperties: false
              }
            }
          })
        }

        if (
          creativeOpen &&
          assets &&
          (anchors.length > 0 || hasPermanent || hasChatImages || hasGeneratedImages || this.deps.characterCard.get().avatarAssetId)
        ) {
          tools.push({
            type: 'function',
            function: {
              name: 'set_avatar',
              description: '更换自己的聊天头像（支持自画图/设定图/记忆图/聊天图，或 reset 恢复默认）。',
              parameters: {
                type: 'object',
                properties: {
                  sourceType: {
                    type: 'string',
                    enum: ['generated_media', 'persona_anchor', 'memory_image', 'chat_media', 'reset']
                  },
                  sourceRef: { type: 'string' },
                  note: { type: 'string' }
                },
                required: ['sourceType'],
                additionalProperties: false
              }
            }
          })
        }

        if (stickerTools) {
          const str = { type: 'string' }
          if (creativeOpen) {
            tools.push({
              type: 'function',
              function: {
                name: 'collect_mind_sticker',
                description: '收藏表情包副本，备注写清「情绪+动作+适用场景」。',
                parameters: {
                  type: 'object',
                  properties: {
                    sourceType: { type: 'string', enum: ['chat_media', 'owner_sticker', 'generated_media', 'url'] },
                    sourceRef: str,
                    note: { type: 'string', description: '1-60字单行「情绪+动作+场景」备注' },
                    replaceId: str
                  },
                  required: ['sourceType', 'sourceRef', 'note'],
                  additionalProperties: false
                }
              }
            })
            if (mindStickerCount > 0) {
              tools.push({
                type: 'function',
                function: {
                  name: 'manage_mind_sticker',
                  description: '删除表情收藏或改备注。',
                  parameters: {
                    type: 'object',
                    properties: {
                      action: { type: 'string', enum: ['delete', 'update_note'] },
                      stickerId: str,
                      note: str
                    },
                    required: ['action', 'stickerId'],
                    additionalProperties: false
                  }
                }
              })
            }
          }
          if (mindStickerCount > 0) {
            tools.push({
              type: 'function',
              function: {
                name: 'send_mind_sticker',
                description: '发送一张自己收藏的表情包。',
                parameters: {
                  type: 'object',
                  properties: { stickerId: str },
                  required: ['stickerId'],
                  additionalProperties: false
                }
              }
            })
          }
        }

        if (creativeOpen && assets && (hasChatImages || hasGeneratedImages) && !isSelfAwakening) {
          tools.push({
            type: 'function',
            function: {
              name: 'archive_memory_image',
              description: '将聊天图或自画图永久留档为参考图。',
              parameters: {
                type: 'object',
                properties: {
                  sourceMediaId: { type: 'string' },
                  label: { type: 'string' },
                  note: { type: 'string' }
                },
                required: ['sourceMediaId', 'label'],
                additionalProperties: false
              }
            }
          })
        }
        if (hasPermanent || hasGeneratedImages || archived.size) {
          tools.push({
            type: 'function',
            function: {
              name: 'view_memory_image',
              description: '查看记忆参考图或近期自画图（传 refpic_ 代号）。',
              parameters: {
                type: 'object',
                properties: { assetId: { type: 'string' } },
                required: ['assetId'],
                additionalProperties: false
              }
            }
          })
        }
        if (hasChatImages && !isSelfAwakening) {
          tools.push({
            type: 'function',
            function: {
              name: 'view_chat_image',
              description: '查看近期聊天图（不传 id 列清单，传 id 看原图）。',
              parameters: {
                type: 'object',
                properties: { id: { type: 'string' } },
                additionalProperties: false
              }
            }
          })
        }
        if (this.deps.isOwner && !isSelfAwakening && this.deps.remoteDevices) {
          tools.push(
            {
              type: 'function',
              function: {
                name: 'list_my_devices',
                description: '列出 YZ 已绑定的桌面设备及在线/前台/本地 Codex 状态。',
                parameters: { type: 'object', properties: {}, additionalProperties: false }
              }
            },
            {
              type: 'function',
              function: {
                name: 'view_device_screen',
                description: '按需查看 YZ 在线电脑当前屏幕（支持多屏 monitorIndex，附带显示器列表、打开窗口和前台 UI 控件树 #ref）；默认仅自己阅后即焚查看，如需把截图直接发到聊天框给 YZ 看，可传 sendToChat=true 或调用 send_device_screenshot。',
                parameters: {
                  type: 'object',
                  properties: {
                    device: { type: 'string', description: '可选：设备名或 Mac/Windows' },
                    reason: { type: 'string', description: '查看原因（会提示在对方设备上）' },
                    monitorIndex: { type: 'integer', minimum: 0, maximum: 7, description: '可选：显示器序号（0=主屏，1=副屏2）' },
                    includeUiTree: { type: 'boolean', description: '可选：是否附带前台 UIA 可点击控件树 #ref（默认 true）' },
                    sendToChat: { type: 'boolean', description: '可选：true 时同时把本次截图直接发到聊天框给 YZ 看，默认 false' }
                  },
                  required: ['reason'],
                  additionalProperties: false
                }
              }
            },
            {
              type: 'function',
              function: {
                name: 'send_device_screenshot',
                description: '截取 YZ 在线电脑指定屏幕（支持主屏/副屏 monitorIndex）并直接作为图片发送到聊天框给 YZ 查看，同时你也能看到这张图（仍严格受隐私黑名单与总开关保护）。',
                parameters: {
                  type: 'object',
                  properties: {
                    device: { type: 'string', description: '可选：设备名或 Windows/Mac' },
                    monitorIndex: { type: 'integer', minimum: 0, maximum: 7, description: '可选：显示器序号（0=主屏，1=副屏2）' },
                    reason: { type: 'string', description: '截屏说明（如“截取副屏 GitHub 页面给主人看”）' },
                    caption: { type: 'string', description: '可选：简短截图备注' }
                  },
                  required: ['reason'],
                  additionalProperties: false
                }
              }
            }
          )
          if (hasRemoteControlTool) {
            tools.push(
              {
                type: 'function',
                function: {
                  name: 'inspect_device_ui',
                  description: '极速扫描在线 Windows 电脑的显示器列表、已打开窗口清单和当前前台 Windows UIA 可点击控件树（带 #ref 编号与精确坐标），不传大图，适合快速连点与定位控件。',
                  parameters: {
                    type: 'object',
                    properties: {
                      device: { type: 'string', description: '可选：设备名或 Windows' },
                      monitorIndex: { type: 'integer', minimum: 0, maximum: 7, description: '可选：显示器序号（默认 0 主屏）' }
                    },
                    additionalProperties: false
                  }
                }
              },
              {
                type: 'function',
                function: {
                  name: 'operate_device_desktop',
                  description: '在 YZ 开启「允许远程操控」后，向其在线电脑批量发送全量键鼠/窗口/剪贴板/UIA 控件快点动作（单次最多 20 步），默认回传操作后最新截图与刷新后的 UI 控件树。',
                  parameters: {
                    type: 'object',
                    properties: {
                      device: { type: 'string', description: '可选：设备名或 Windows/Mac' },
                      reason: { type: 'string', description: '简短操作说明（会提示并记入审计）' },
                      monitorIndex: { type: 'integer', minimum: 0, maximum: 7, description: '可选：目标显示器序号（0=主屏，1=副屏2）' },
                      captureAfter: { type: 'boolean', description: '操作后是否回传新截图核对结果，默认 true' },
                      includeUiTree: { type: 'boolean', description: '操作后是否附带刷新后的 UI 控件树 #ref，默认 true' },
                      actions: {
                        type: 'array',
                        minItems: 1,
                        maxItems: 20,
                        items: {
                          type: 'object',
                          properties: {
                            type: {
                              type: 'string',
                              enum: [
                                'click_ref',
                                'double_click_ref',
                                'right_click_ref',
                                'hover_ref',
                                'click',
                                'double_click',
                                'triple_click',
                                'right_click',
                                'move',
                                'mouse_down',
                                'mouse_up',
                                'drag',
                                'scroll',
                                'paste_text',
                                'type_text',
                                'hotkey',
                                'key',
                                'key_down',
                                'key_up',
                                'focus_window',
                                'open_app',
                                'open_url',
                                'read_clipboard',
                                'set_clipboard',
                                'wait'
                              ]
                            },
                            ref: { type: 'integer', minimum: 1, description: '用于 click_ref/double_click_ref/right_click_ref/hover_ref 的 UIA 控件编号' },
                            x: { type: 'number', minimum: 0, maximum: 1 },
                            y: { type: 'number', minimum: 0, maximum: 1 },
                            toX: { type: 'number', minimum: 0, maximum: 1 },
                            toY: { type: 'number', minimum: 0, maximum: 1 },
                            button: { type: 'string', enum: ['left', 'right', 'middle'] },
                            count: { type: 'integer', minimum: 1, maximum: 20, description: '点击或按键重复次数（快速连点/多次按键）' },
                            intervalMs: { type: 'integer', minimum: 15, maximum: 500, description: '重复点击或按键间隔毫秒' },
                            deltaX: { type: 'integer', minimum: -15, maximum: 15 },
                            deltaY: { type: 'integer', minimum: -15, maximum: 15 },
                            text: { type: 'string', maxLength: 8000 },
                            keys: { type: 'array', items: { type: 'string' }, maxItems: 6 },
                            ms: { type: 'integer', minimum: 30, maximum: 5000 },
                            windowTitle: { type: 'string', maxLength: 100, description: 'focus_window 目标窗口标题关键词' },
                            appName: { type: 'string', maxLength: 64, description: 'focus_window 目标进程/应用名' },
                            hwnd: { type: 'integer', description: 'focus_window 精确窗口句柄' },
                            target: { type: 'string', maxLength: 500, description: 'open_app / open_url 目标应用、路径或网址' },
                            restoreClipboard: { type: 'boolean', description: 'paste_text 后是否恢复原剪贴板，默认 true' }
                          },
                          required: ['type'],
                          additionalProperties: false
                        }
                      }
                    },
                    required: ['reason', 'actions'],
                    additionalProperties: false
                  }
                }
              }
            )
          }
          if (hasLocalCodexTools) {
            tools.push(
              {
                type: 'function',
                function: {
                  name: 'list_local_codex',
                  description: '查看在线设备的本地 Codex 白名单项目、最近本地会话与后台任务。',
                  parameters: { type: 'object', properties: {}, additionalProperties: false }
                }
              },
              {
                type: 'function',
                function: {
                  name: 'read_local_codex',
                  description: '读取指定本地 Codex 任务进度结果（jobId）或读取本机 Codex 历史会话摘要（sessionId）。',
                  parameters: {
                    type: 'object',
                    properties: {
                      jobId: { type: 'string', description: '本地 Codex 任务编号（lcodex_...）' },
                      sessionId: { type: 'string', description: '本机 Codex 会话编号' },
                      device: { type: 'string', description: '可选：目标设备名或 Windows/Mac' },
                      maxMessages: { type: 'integer', minimum: 2, maximum: 30 }
                    },
                    additionalProperties: false
                  }
                }
              },
              {
                type: 'function',
                function: {
                  name: 'dispatch_local_codex',
                  description: '在 YZ 授权的本地设备白名单项目中后台运行本地 Codex（支持新建或传 sessionId 续跑，不阻塞聊天）。',
                  parameters: {
                    type: 'object',
                    properties: {
                      prompt: { type: 'string', description: '交给本地 Codex 执行的清晰任务说明' },
                      workspace: { type: 'string', description: '白名单项目别名（可先用 list_local_codex 查询）' },
                      sessionId: { type: 'string', description: '可选：续跑的本地 Codex 会话编号' },
                      mode: { type: 'string', enum: ['read-only', 'workspace-write'], description: '权限模式：read-only 只读分析；workspace-write 改代码（需托盘已开启写权限）' },
                      device: { type: 'string', description: '可选：设备名或 Windows/Mac' }
                    },
                    required: ['prompt'],
                    additionalProperties: false
                  }
                }
              },
              {
                type: 'function',
                function: {
                  name: 'cancel_local_codex',
                  description: '中途停止正在运行的本地 Codex 后台任务。',
                  parameters: {
                    type: 'object',
                    properties: {
                      jobId: { type: 'string', description: '本地 Codex 任务编号（lcodex_...）' }
                    },
                    required: ['jobId'],
                    additionalProperties: false
                  }
                }
              }
            )
          }
        }
        if (creativeOpen && this.deps.imageGen && !isSelfAwakening && !startedImageJob) {
          tools.push(generateImageTool())
          if (stickerTools) tools.push(createStickerTool())
        }
        if (availableReadyImages.length) {
          const imgIds = availableReadyImages.map((c) => c.id)
          tools.push(
            {
              type: 'function',
              function: {
                name: 'deliver_image',
                description: '将刚画好的图片随本轮回复发给对方。',
                parameters: {
                  type: 'object',
                  properties: { imageId: { type: 'string', enum: imgIds } },
                  required: ['imageId'],
                  additionalProperties: false
                }
              }
            },
            {
              type: 'function',
              function: {
                name: 'discard_image',
                description: '觉得刚画好的图不满意时放弃发送。',
                parameters: {
                  type: 'object',
                  properties: { imageId: { type: 'string', enum: imgIds }, reason: { type: 'string' } },
                  required: ['imageId'],
                  additionalProperties: false
                }
              }
            }
          )
        }
        if (this.deps.documents && !isSelfAwakening && !authored && userEvents.length > 0) {
          tools.push({
            type: 'function',
            function: {
              name: 'author_document',
              description: '亲自整理一份轻量 Markdown 文档并随回复附带文档卡片（日常简短聊天无需调用）。',
              parameters: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  summary: { type: 'string' },
                  markdown: { type: 'string' }
                },
                required: ['title', 'summary', 'markdown'],
                additionalProperties: false
              }
            }
          })
        }
        if (canReadDocs) {
          tools.push({
            type: 'function',
            function: {
              name: 'read_document',
              description: '核对已交付文档。intent 填自然语言问题，无参数列目录。',
              parameters: {
                type: 'object',
                properties: {
                  docId: { type: 'string' },
                  intent: { type: 'string' },
                  query: { type: 'string' },
                  mode: { type: 'string', enum: ['catalog', 'search', 'deep'] },
                  section: { type: 'string' },
                  offset: { type: 'integer', minimum: 0 }
                },
                additionalProperties: false
              }
            }
          })
        }
        if (readyDocs.length) {
          tools.push({
            type: 'function',
            function: {
              name: 'deliver_document',
              description: '交付后台刚完成的文档卡片。',
              parameters: {
                type: 'object',
                properties: { docId: { type: 'string', enum: readyDocs.map((d) => d.id) } },
                required: ['docId'],
                additionalProperties: false
              }
            }
          })
        }
        return tools.filter((t) => permitted(t.function.name) && (isSelfAwakening || t.function.name !== 'save_cognition'))
      }

      const auditDirect = async (call: any, start: number, result: unknown, failed = false) => {
        const tool = String(call.function?.name ?? 'unknown')
        let args: Record<string, string> = {}
        try {
          const parsed = JSON.parse(call.function.arguments ?? '{}')
          const { markdown, ...other } = parsed && typeof parsed === 'object' ? parsed : {}
          for (const [k, v] of Object.entries(other)) {
            args[k] = sanitizeOutboundText(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 120)
          }
          if (typeof markdown === 'string') args.characters = String(markdown.length)
        } catch {}
        await this.store.audit({
          tool,
          toolId: tool,
          args,
          requestId,
          durationMs: Date.now() - start,
          status: failed ? 'failed' : 'completed',
          resultPreview: safeAuditPreview(tool, result)
        })
      }

      const seenWrites = new Map<string, unknown>()
      const writeSignature = (name: string, fields: Record<string, unknown>) =>
        JSON.stringify([name, Object.keys(fields).sort().map((f) => [f, normalized(String(fields[f]))])])

      const evidence: Evidence[] = userEvents.map((e) => ({
        kind: '用户陈述' as const,
        ref: e.eventId,
        text: String(payloadObj(e.payload).text ?? '').slice(0, 120)
      }))

      let actions = 0
      let finalText = ''
      let lastPooled: ModelPoolResponse | undefined
      let httpFailoverFrom: { model?: string; reason?: string } | undefined
      let sawVisionFallback = false
      let retriedWithoutMaxTokens = false
      let guardRetries = 0
      const observations: Array<{ tool: string; result: unknown }> = []
      const limitReached = new Error('Daily exploration budget exhausted')

      for (let round = 0; round < this.maxActions + 5; round++) {
        this.deps.onProgress?.(batch.id, 'model_request')
        // Once tool budget is exhausted, disable tools so the model cleanly finishes its reply in 1 closing turn.
        const budgetExhausted = actions >= this.maxActions
        const pendingDocs = readyDocs.filter((d) => !selectedDocs.has(d.id))
        const pendingImages = readyImages.filter((c) => !handledImages.has(c.id))
        const mustFinishReceipts = pendingDocs.length > 0 || pendingImages.length > 0
        const offeredList = !budgetExhausted || mustFinishReceipts ? buildTools() : []
        const offeredNames = new Set<string>(offeredList.map((t) => String(t.function?.name ?? '')))

        const reqBody: any = {
          messages,
          temperature: 0.7,
          ...(retriedWithoutMaxTokens ? {} : { max_tokens: 2048 }),
          ...(offeredList.length ? { tools: offeredList, tool_choice: 'auto', parallel_tool_calls: true } : {})
        }

        let pooled: ModelPoolResponse
        try {
          pooled = await this.deps.pool.request(reqBody, {
            signal: controller.signal,
            contextBudget: this.deps.contextBudget,
            operations: this.deps.operations,
            scope: isSelfAwakening ? 'awakening' : 'dialogue',
            beforeAttempt: isSelfAwakening
              ? async () => {
                  if (this.deps.operations?.paused || (this.deps.research && !(await this.deps.research.reserveModel()))) {
                    throw limitReached
                  }
                }
              : undefined
          })
        } catch (error) {
          if (error === limitReached || (isSelfAwakening && error instanceof ActivitySuspended)) {
            finalText = '[SILENT]'
            break
          }
          throw error
        }

        lastPooled = pooled
        if (pooled.failovers > 0 && !httpFailoverFrom) {
          httpFailoverFrom = { model: pooled.failoverFromModel, reason: pooled.failoverReason }
        }
        if (
          pooled.vision === false &&
          messages.some((m) => Array.isArray(m.content) && m.content.some((p: any) => p.type === 'image_url'))
        ) {
          sawVisionFallback = true
        }

        const choice = pooled.payload?.choices?.[0]
        if (!choice) throw new Error('主模型返回空响应')
        if (choice.finish_reason === 'length') {
          if (!retriedWithoutMaxTokens) {
            retriedWithoutMaxTokens = true
            continue
          }
          throw new Error('主模型输出被长度截断')
        }

        const msg = choice.message
        const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : []
        const text = typeof msg?.content === 'string' ? msg.content : ''

        if (toolCalls.length === 0) {
          let guardError: string | undefined

          // 1. Enforce pending ready document / generated image delivery decision before committing
          if (!isSelfAwakening && (pendingDocs.length > 0 || pendingImages.length > 0)) {
            const hints: string[] = []
            if (pendingDocs.length) hints.push(`待交付文档：${pendingDocs.map((d) => d.id).join('、')}（请调用 deliver_document 全部绑定）`)
            if (pendingImages.length) {
              hints.push(
                `待处理生成图：${pendingImages.map((c) => c.id).join('、')}（满意可调用 deliver_image / set_avatar / collect_mind_sticker，不合适请调用 discard_image）`
              )
            }
            guardError = `你尚未完成本轮全部后台产物的工具绑定，请先调用对应工具再回复：${hints.join('；')}。`
          }

          // 2. Guard against claiming document / image / sticker / permanent archive delivery without actual tool execution
          if (!guardError && !isSelfAwakening && selectedDocs.size === 0 && claimsDocumentDelivery(text)) {
            guardError = '你尚未调用 author_document 或 deliver_document 绑定任何文档。请先真实调用工具生成/绑定文档，否则不要声称文档已附上或已发送。'
          }
          if (!guardError && !isSelfAwakening && claimsMultipleDocs(text) && selectedDocs.size < 2) {
            guardError = `当前仅绑定了 ${selectedDocs.size} 份文档，不能声称已交付两份文档。请先将剩余文档全部调用 deliver_document 绑定，或据实说明当前只附带了 ${selectedDocs.size} 份。`
          }
          if (
            !guardError &&
            !isSelfAwakening &&
            this.deps.imageGen &&
            deliveredImages.size === 0 &&
            !startedImageJob &&
            !stagedStickerId &&
            claimsImageDelivery(text)
          ) {
            activeToolsets.add(CREATIVE_DRAWER_NAME)
            touchedToolsets.add(CREATIVE_DRAWER_NAME)
            guardError = '你尚未调用 deliver_image 绑定图片或 generate_image 提交生图。请先调用对应工具，否则不要声称图片已发给对方。'
          }
          if (!guardError && !isSelfAwakening && stickerTools && !stagedStickerId && claimsStickerDelivery(text)) {
            guardError = '你尚未调用 send_mind_sticker 发送表情包。请先调用工具，否则不要声称已发表情包。'
          }
          if (!guardError && !isSelfAwakening && archived.size === 0 && claimsPermanentImage(text)) {
            activeToolsets.add(CREATIVE_DRAWER_NAME)
            touchedToolsets.add(CREATIVE_DRAWER_NAME)
            guardError = '你尚未调用 archive_memory_image 完成永久留档。若要永久保存请先调用该工具，否则请据实回复不要声称已永久保存。'
          }
          if (!guardError && !isSelfAwakening && !avatarUpdated && claimsAvatarChange(text)) {
            activeToolsets.add(CREATIVE_DRAWER_NAME)
            touchedToolsets.add(CREATIVE_DRAWER_NAME)
            guardError = '你尚未调用 set_avatar 完成头像更新。请先调用 set_avatar，否则不要声称已经换好头像。'
          }

          // 3. Full SceneActionStore host-side evidence validation (catches fake self-persona revision, fake note save, fake background dispatch, etc.)
          if (!guardError && !isSelfAwakening) {
            const evidenceFailure = this.store.validateReply({
              userMessage: userText,
              reply: text,
              observations
            })
            if (evidenceFailure) {
              if (evidenceFailure.toolset) {
                activeToolsets.add(evidenceFailure.toolset)
                touchedToolsets.add(evidenceFailure.toolset)
              }
              guardError = evidenceFailure.error
            }
          }

          if (guardError) {
            if (guardRetries < 2) {
              guardRetries++
              messages.push(assistantHistoryMessage(msg, text), { role: 'system', content: guardError })
              continue
            }
            throw new Error(guardError.slice(0, 180))
          }

          finalText = text
          break
        }

        // Execute native tool calls
        messages.push(assistantHistoryMessage(msg, text, toolCalls))
        const injectedImages: Array<{ label: string; buffer: Buffer; mime?: string }> = []

        for (const call of toolCalls) {
          const started = Date.now()
          const name = String(call.function?.name ?? '')
          let args: Record<string, any> = {}
          try {
            args = JSON.parse(call.function?.arguments || '{}')
          } catch {
            args = {}
          }

          let result: unknown
          let failed = false
          let auditedByStore = false

          try {
            if (!permitted(name) || !offeredNames.has(name)) {
              throw new Error('当前轮次不可执行该工具')
            }
            const isReceiptAction =
              name === 'deliver_document' ||
              name === 'deliver_image' ||
              name === 'discard_image' ||
              (name === 'collect_mind_sticker' && readyImages.some((c) => c.id === resolveRef(args.sourceRef))) ||
              (name === 'set_avatar' && readyImages.some((c) => c.id === resolveRef(args.sourceRef)))
            if (name !== 'open_toolset' && !isReceiptAction && ++actions > this.maxActions) {
              throw new Error('本轮工具调用次数已达上限')
            }

            if (name === 'open_toolset') {
              const target = String(args['名称'] ?? args.toolset ?? args.name ?? '').trim()
              if (target === CREATIVE_DRAWER_NAME && hasCreativeTools) {
                activeToolsets.add(CREATIVE_DRAWER_NAME)
                touchedToolsets.add(CREATIVE_DRAWER_NAME)
                result = {
                  ok: true,
                  opened: CREATIVE_DRAWER_NAME,
                  tools: ['generate_image', 'create_sticker', 'set_avatar', 'collect_mind_sticker', 'manage_mind_sticker', 'archive_memory_image']
                }
              } else if (!this.store.hasToolset(target)) {
                result = { ok: false, message: `未知工具集「${target}」` }
                failed = true
              } else {
                activeToolsets.add(target)
                touchedToolsets.add(target)
                result = {
                  ok: true,
                  opened: target,
                  tools: this.store.toolsInToolset(target).map((t) => ({ name: t.name, toolId: t.toolId }))
                }
              }
            } else if (name === 'view_persona_image') {
              const { anchor, buffer } = await this.deps.characterCard.readAnchorImage(
                String(args.refId ?? ''),
                false,
                anchorSnapshot
              )
              injectedImages.push({
                label: `人物设定卡视觉参考 ${anchor.refId}（${anchor.label}${anchor.description ? '：' + anchor.description : ''}）`,
                buffer
              })
              result = { ok: true, refId: anchor.refId, label: anchor.label, description: anchor.description }
            } else if (name === 'set_avatar') {
              const sourceType = String(args.sourceType ?? '').trim() as any
              const rawRef = args.sourceRef !== undefined ? resolveRef(args.sourceRef) : ''
              const sig = writeSignature(name, { sourceType, sourceRef: rawRef, note: String(args.note ?? '') })
              if (seenWrites.has(sig)) {
                result = seenWrites.get(sig)
              } else {
                const updated = await this.deps.characterCard.setAvatarFromSource(
                  sourceType,
                  rawRef,
                  typeof args.note === 'string' && args.note.trim() ? args.note.trim() : '法弥拉自设头像',
                  anchorSnapshot
                )
                avatarUpdated = true
                if (sourceType === 'generated_media' && GENERATED_IMAGE_ID_RE.test(rawRef)) {
                  handledImages.add(rawRef)
                }
                result = updated.reset
                  ? { ok: true, reset: true, message: '已恢复默认头像' }
                  : { ok: true, updated: true, message: '已更换为新头像，界面会自动同步生效' }
                seenWrites.set(sig, result)
              }
            } else if (name === 'view_memory_image') {
              const rawRef = String(args.assetId ?? '').trim()
              if (/^self_ref_\d{1,2}$/i.test(rawRef) || /^pimg_[0-9a-f]{32}$/i.test(rawRef)) {
                const { anchor, buffer } = await this.deps.characterCard.readAnchorImage(rawRef, false, anchorSnapshot)
                injectedImages.push({ label: `人物设定卡视觉参考 ${anchor.refId}（${anchor.label}）`, buffer })
                result = { ok: true, refId: anchor.refId, label: anchor.label }
              } else {
                const resolvedId = resolveRef(rawRef)
                if (GENERATED_IMAGE_ID_RE.test(resolvedId) && this.deps.imageGen?.store) {
                  const buffer = await this.deps.imageGen.store.read(resolvedId)
                  injectedImages.push({ label: `近期自画图（${rawRef}）`, buffer })
                  result = { ok: true, shown: true }
                } else if (!assets) {
                  throw new Error('未启用永久参考图库')
                } else {
                  const buffer = await assets.readForScene(resolvedId)
                  injectedImages.push({ label: `长期记忆参考图（${rawRef}）`, buffer })
                  result = { ok: true, shown: true }
                }
              }
            } else if (name === 'archive_memory_image') {
              if (!assets) throw new Error('未启用永久参考图库')
              const sig = writeSignature(name, args)
              if (seenWrites.has(sig)) {
                result = seenWrites.get(sig)
              } else {
                const sourceId = resolveRef(args.sourceMediaId)
                const assetId = await assets.archive(sourceId, String(args.label ?? '参考图'))
                archived.add(assetId)
                result = { ok: true, refId: shortRef(assetId), note: '已永久保存为参考图' }
                seenWrites.set(sig, result)
              }
            } else if (name === 'view_chat_image') {
              if (!this.deps.media) throw new Error('未启用聊天图片库')
              if (!args.id) {
                const list = (await this.deps.media.recent()).filter((r: any) => r.status === 'active').slice(0, 16)
                result = {
                  ok: true,
                  images: list.map((r: any) => ({ id: r.id, width: r.width, height: r.height, created: r.created }))
                }
              } else {
                const buffer = await this.deps.media.read(resolveRef(args.id))
                injectedImages.push({ label: `历史聊天图片（${args.id}）`, buffer })
                result = { ok: true, shown: true }
              }
            } else if (name === 'list_my_devices') {
              if (!this.deps.isOwner || !this.deps.remoteDevices) throw new Error('远端设备能力仅对主人开放')
              const list = await this.deps.remoteDevices.listDevices()
              result = {
                ok: true,
                devices: list.map((d) => ({
                  name: d.name,
                  platform: d.platform,
                  online: d.online,
                  viewEnabled: d.effectiveViewEnabled,
                  controlEnabled: d.effectiveControlEnabled,
                  trayControlEnabled: d.localControlEnabled,
                  activeApp: d.online ? d.activeApp || '未知' : '',
                  codexAvailable: d.codexAvailable,
                  localCodexEnabled: d.effectiveCodexEnabled,
                  localCodexMode: d.localCodexMode,
                  workspaces: d.codexWorkspaces.map((w) => w.alias),
                  runningCodexJobId: d.codexRunningJobId || undefined
                }))
              }
            } else if (name === 'list_local_codex') {
              if (!this.deps.isOwner || !this.deps.remoteDevices) throw new Error('本地 Codex 能力仅对主人开放')
              const [devices, jobs] = await Promise.all([
                this.deps.remoteDevices.listDevices(),
                this.deps.remoteDevices.listLocalCodexJobs(10)
              ])
              result = {
                ok: true,
                devices: devices.map((d) => ({
                  name: d.name,
                  platform: d.platform,
                  online: d.online,
                  codexAvailable: d.codexAvailable,
                  enabled: d.effectiveCodexEnabled,
                  trayEnabled: d.localCodexEnabled,
                  serverAllowed: d.allowLocalCodex,
                  mode: d.localCodexMode,
                  workspaces: d.codexWorkspaces,
                  recentSessions: d.codexSessions.slice(0, 8),
                  runningJobId: d.codexRunningJobId || undefined
                })),
                recentJobs: jobs.map((j) => ({
                  jobId: j.id,
                  deviceName: j.deviceName,
                  workspace: j.workspaceAlias || undefined,
                  codexSessionId: j.codexSessionId || undefined,
                  mode: j.mode,
                  status: j.status,
                  progress: j.progress,
                  resultPreview: j.resultSummary.slice(0, 240)
                }))
              }
            } else if (name === 'read_local_codex') {
              if (!this.deps.isOwner || !this.deps.remoteDevices) throw new Error('本地 Codex 能力仅对主人开放')
              const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : ''
              const sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
              if (jobId) {
                const job = await this.deps.remoteDevices.getLocalCodexJob(jobId)
                if (!job) {
                  failed = true
                  result = { ok: false, message: `未找到本地 Codex 任务「${jobId}」。` }
                } else {
                  result = { ok: true, job }
                }
              } else if (sessionId) {
                const res = await this.deps.remoteDevices.requestCodexSessionRead(
                  typeof args.device === 'string' ? args.device : undefined,
                  sessionId,
                  typeof args.maxMessages === 'number' ? args.maxMessages : 12,
                  controller.signal
                )
                if (!res.ok) failed = true
                result = res
              } else {
                failed = true
                result = { ok: false, message: '请提供 jobId 或 sessionId。' }
              }
            } else if (name === 'dispatch_local_codex') {
              if (!this.deps.isOwner || !this.deps.remoteDevices) throw new Error('本地 Codex 能力仅对主人开放')
              const res = await this.deps.remoteDevices.startLocalCodexJob({
                deviceQuery: typeof args.device === 'string' ? args.device : undefined,
                workspaceAlias: typeof args.workspace === 'string' ? args.workspace : undefined,
                sessionId: typeof args.sessionId === 'string' ? args.sessionId : undefined,
                mode: typeof args.mode === 'string' ? args.mode : undefined,
                prompt: typeof args.prompt === 'string' ? args.prompt : '',
                requestId
              })
              if (!res.ok) {
                failed = true
                result = res
              } else {
                result = {
                  ok: true,
                  accepted: true,
                  jobId: res.job.id,
                  deviceName: res.job.deviceName,
                  workspace: res.job.workspaceAlias || undefined,
                  sessionId: res.job.sessionId || undefined,
                  mode: res.job.mode,
                  status: res.job.status,
                  note: '已派发到本地桌面端后台执行，不阻塞聊天；完成后会自动收到回执。'
                }
              }
            } else if (name === 'cancel_local_codex') {
              if (!this.deps.isOwner || !this.deps.remoteDevices) throw new Error('本地 Codex 能力仅对主人开放')
              const res = await this.deps.remoteDevices.cancelLocalCodexJob(
                typeof args.jobId === 'string' ? args.jobId : ''
              )
              if (!res.ok) failed = true
              result = res
            } else if (name === 'view_device_screen' || name === 'send_device_screenshot') {
              if (!this.deps.isOwner || !this.deps.remoteDevices) throw new Error('远端看屏能力仅对主人开放')
              const wantSendToChat = name === 'send_device_screenshot' || args.sendToChat === true
              const reasonText = typeof args.reason === 'string' && args.reason.trim()
                ? args.reason.trim()
                : wantSendToChat ? '主人请求截屏发送到聊天' : '主人请求查看当前屏幕'
              const res = await this.deps.remoteDevices.requestScreenCapture(
                typeof args.device === 'string' ? args.device : undefined,
                reasonText,
                controller.signal,
                {
                  monitorIndex: typeof args.monitorIndex === 'number' ? args.monitorIndex : 0,
                  includeUiTree: args.includeUiTree !== false
                }
              )
              if (res.ok && res.buffer) {
                const appTag = res.activeApp ? ` · 当前应用：${res.activeApp}` : ''
                injectedImages.push({
                  label: `远端设备屏幕（${res.deviceName || '桌面设备'}${appTag}）`,
                  buffer: res.buffer,
                  mime: res.mime || 'image/jpeg'
                })
                let sentToChat = false
                let sentMediaId = ''
                if (wantSendToChat && outMediaStore) {
                  const capNote = typeof args.caption === 'string' && args.caption.trim()
                    ? args.caption.trim().slice(0, 120)
                    : `${res.deviceName || '电脑'}屏幕截图${appTag}`
                  const saved = await outMediaStore.save(res.buffer, {
                    taskId: `scr_${batch.id}`,
                    prompt: capNote,
                    model: 'remote_screenshot',
                    quality: 'hd',
                    size: 'screen',
                    format: 'webp',
                    refIds: [],
                    note: capNote
                  })
                  deliveredImages.add(saved.id)
                  sentScreenshotThisTurn = true
                  sentToChat = true
                  sentMediaId = saved.id
                }
                result = {
                  ok: true,
                  shown: true,
                  sentToChat,
                  ...(sentMediaId ? { imageRefId: shortRef(sentMediaId), note: '已将截图附带在本轮回复中发给 YZ（无需在文字里输出编号）；如需永久留存进记忆可调 archive_memory_image。' } : {}),
                  deviceName: res.deviceName,
                  platform: res.platform,
                  activeApp: res.activeApp || '',
                  activeWindowTitle: res.activeWindowTitle || '',
                  ...(res.monitors?.length ? { monitors: res.monitors.map((m) => ({ index: m.index, name: m.name, size: `${m.width}x${m.height}`, primary: m.primary })) } : {}),
                  ...(res.openWindows?.length ? { openWindows: res.openWindows.slice(0, 15).map((w) => ({ hwnd: w.hwnd, app: w.app, title: w.title, active: w.active, mon: w.monitorIndex })) } : {}),
                  ...(res.uiElements?.length ? { uiElements: res.uiElements.slice(0, 60).map((e) => `#${e.ref} [${e.role}] "${e.name}" (${e.x},${e.y})`) } : {})
                }
              } else {
                failed = true
                result = {
                  ok: false,
                  status: res.status,
                  deviceName: res.deviceName,
                  message: res.message
                }
              }
            } else if (name === 'inspect_device_ui') {
              if (!this.deps.isOwner || !this.deps.remoteDevices) throw new Error('远端桌面感知仅对主人开放')
              const res = await this.deps.remoteDevices.requestScreenCapture(
                typeof args.device === 'string' ? args.device : undefined,
                '快速扫描桌面窗口与 UI 控件树',
                controller.signal,
                {
                  monitorIndex: typeof args.monitorIndex === 'number' ? args.monitorIndex : 0,
                  includeUiTree: true,
                  inspectOnly: true
                }
              )
              if (res.ok) {
                result = {
                  ok: true,
                  deviceName: res.deviceName,
                  platform: res.platform,
                  activeApp: res.activeApp || '',
                  activeWindowTitle: res.activeWindowTitle || '',
                  monitors: res.monitors?.map((m) => ({ index: m.index, name: m.name, size: `${m.width}x${m.height}`, primary: m.primary })) ?? [],
                  openWindows: res.openWindows?.slice(0, 20).map((w) => ({ hwnd: w.hwnd, app: w.app, title: w.title, active: w.active, mon: w.monitorIndex })) ?? [],
                  uiElements: res.uiElements?.slice(0, 80).map((e) => `#${e.ref} [${e.role}] "${e.name}" (${e.x},${e.y})`) ?? []
                }
              } else {
                failed = true
                result = {
                  ok: false,
                  status: res.status,
                  deviceName: res.deviceName,
                  message: res.message
                }
              }
            } else if (name === 'operate_device_desktop') {
              if (!this.deps.isOwner || !this.deps.remoteDevices) throw new Error('远端桌面操控仅对主人开放')
              const res = await this.deps.remoteDevices.requestDesktopControl(
                typeof args.device === 'string' ? args.device : undefined,
                args.actions,
                {
                  reason: typeof args.reason === 'string' ? args.reason : '主人指令执行桌面操作',
                  captureAfter: args.captureAfter !== false,
                  includeUiTree: args.includeUiTree !== false,
                  monitorIndex: typeof args.monitorIndex === 'number' ? args.monitorIndex : 0,
                  signal: controller.signal
                }
              )
              if (res.ok) {
                if (res.buffer) {
                  const appTag = res.activeApp ? ` · 当前应用：${res.activeApp}` : ''
                  injectedImages.push({
                    label: `远端操作后屏幕（${res.deviceName || '桌面设备'}${appTag}）`,
                    buffer: res.buffer,
                    mime: res.mime || 'image/jpeg'
                  })
                }
                result = {
                  ok: true,
                  executed: res.executed ?? 0,
                  shownAfter: Boolean(res.buffer),
                  deviceName: res.deviceName,
                  activeApp: res.activeApp || '',
                  activeWindowTitle: res.activeWindowTitle || '',
                  ...(res.clipboardText !== undefined ? { clipboardText: res.clipboardText } : {}),
                  ...(res.openWindows?.length ? { openWindows: res.openWindows.slice(0, 12).map((w) => ({ hwnd: w.hwnd, app: w.app, title: w.title, active: w.active, mon: w.monitorIndex })) } : {}),
                  ...(res.uiElements?.length ? { uiElements: res.uiElements.slice(0, 60).map((e) => `#${e.ref} [${e.role}] "${e.name}" (${e.x},${e.y})`) } : {}),
                  message: res.message
                }
              } else {
                failed = true
                result = {
                  ok: false,
                  status: res.status,
                  deviceName: res.deviceName,
                  message: res.message
                }
              }
            } else if (name === 'generate_image') {
              if (!this.deps.imageGen) throw new Error('当前未启用生图能力')
              if (startedImageJob) throw new Error('本轮已提交生图任务')
              const rawRefs: string[] = []
              for (const r of Array.isArray(args.refIds) ? args.refIds : []) {
                const s = resolveRef(r)
                if (/^self_ref_\d{1,2}$/i.test(s) || /^pimg_[0-9a-f]{32}$/i.test(s)) {
                  const anchor = anchorSnapshot.resolve(s)
                  if (!anchor) throw new Error(`未找到人物设定参考图：${s}`)
                  // Verify anchor is still bound right before submitting image generation.
                  await this.deps.characterCard.assertAnchorStillBound(anchor.id)
                  rawRefs.push(anchor.assetId)
                } else {
                  rawRefs.push(s)
                }
              }
              result = await this.deps.imageGen.startJob({
                requestId,
                prompt: String(args.prompt ?? ''),
                size: args.size,
                tier: args.tier,
                transparent: Boolean(args.transparent),
                format: typeof args.format === 'string' ? args.format : undefined,
                purpose: args.purpose === 'avatar' ? 'avatar' : 'general',
                refIds: rawRefs,
                note: args.note
              })
              startedImageJob = true
            } else if (name === 'create_sticker') {
              if (!this.deps.imageGen || !stickerTools) throw new Error('当前未启用表情包创作能力')
              if (startedImageJob) throw new Error('本轮已提交生图任务')
              const expression = String(args.expression ?? '').trim().slice(0, 40)
              const rawPrompt = String(args.prompt ?? '').trim()
              if (!expression || !rawPrompt) throw new Error('请填写表情主题和画面描述')
              const caption = typeof args.caption === 'string' ? args.caption.trim().slice(0, 16) : ''
              const rawRefs: string[] = []
              if (Array.isArray(args.refIds) && args.refIds.length > 0) {
                for (const r of args.refIds) {
                  const s = resolveRef(r)
                  if (/^self_ref_\d{1,2}$/i.test(s) || /^pimg_[0-9a-f]{32}$/i.test(s)) {
                    const anchor = anchorSnapshot.resolve(s)
                    if (!anchor) throw new Error(`未找到人物设定参考图：${s}`)
                    await this.deps.characterCard.assertAnchorStillBound(anchor.id)
                    rawRefs.push(anchor.assetId)
                  } else {
                    rawRefs.push(s)
                  }
                }
              } else if (args.useSelfRef !== false) {
                if (anchors.length > 0) {
                  await this.deps.characterCard.assertAnchorStillBound(anchors[0].id)
                  rawRefs.push(anchors[0].assetId)
                } else {
                  const curAvatar = this.deps.characterCard.get().avatarAssetId
                  if (curAvatar) rawRefs.push(curAvatar)
                }
              }
              const captionGuide = caption
                ? `贴纸配字：「${caption}」，字体圆润清晰醒目、放在边缘不遮挡脸部。`
                : '画面中不要添加任何文字、字母或水印。'
              const stickerPrompt = `二次元/Q版聊天表情包贴纸插画，纯透明背景（无任何底色、无背景色块、无相框），主体居中且留白适中，线条干净利落，表情动作生动有感染力，缩小到聊天贴图尺寸依然一眼清晰。表情主题：${expression}。画面描述：${rawPrompt}。${captionGuide}`
              result = await this.deps.imageGen.startJob({
                requestId,
                prompt: stickerPrompt,
                size: '方图',
                tier: args.tier ?? '标准',
                transparent: true,
                format: 'png',
                purpose: 'sticker',
                stickerNote: expression,
                refIds: rawRefs,
                note: expression
              })
              startedImageJob = true
            } else if (name === 'deliver_image') {
              const id = String(args.imageId ?? '')
              if (!readyImages.some((c) => c.id === id) || discardedImages.has(id)) throw new Error('图片不可交付')
              deliveredImages.add(id)
              handledImages.add(id)
              result = { ok: true, staged: true }
            } else if (name === 'discard_image') {
              const id = String(args.imageId ?? '')
              if (!readyImages.some((c) => c.id === id)) throw new Error('图片编号无效')
              await this.deps.imageGen?.store.discard(id)
              discardedImages.add(id)
              handledImages.add(id)
              deliveredImages.delete(id)
              result = { ok: true, discarded: true }
            } else if (name === 'deliver_document') {
              const docId = String(args.docId ?? '')
              if (!this.deps.documents || !readyDocs.some((d) => d.id === docId)) throw new Error('文档编号无效')
              selectedDocs.add(docId)
              result = { ok: true, staged: true }
            } else if (name === 'author_document') {
              if (!this.deps.documents || authored) throw new Error('本轮无法再创建文档')
              const card = await this.deps.documents.draft(batch.id, {
                title: String(args.title ?? ''),
                summary: String(args.summary ?? ''),
                markdown: String(args.markdown ?? '')
              })
              selectedDocs.add(card.id)
              authored = true
              const headings = extractDocumentHeadings(String(args.markdown ?? ''), card.title)
              result = { ok: true, title: card.title, charCount: card.charCount, headings: headings.slice(0, 10) }
            } else if (name === 'read_document') {
              if (!this.deps.documents) throw new Error('文档库不可用')
              result = await this.deps.documents.search.lookup(args)
            } else if (name === 'collect_mind_sticker') {
              if (!stickerTools) throw new Error('表情包库未启用')
              if (args.sourceType === 'url' && this.deps.operations?.networkPaused) throw new Error('联网已暂停')
              const sig = writeSignature(name, args)
              if (seenWrites.has(sig)) {
                result = seenWrites.get(sig)
              } else {
                const resolvedSource = resolveRef(args.sourceRef)
                result = await stickerTools.collectForMind(args.sourceType, resolvedSource, args.note, args.replaceId)
                seenWrites.set(sig, result)
                if ((result as any)?.ok !== false) {
                  mindStickerCount++
                  if (args.sourceType === 'generated_media' && GENERATED_IMAGE_ID_RE.test(resolvedSource)) {
                    handledImages.add(resolvedSource)
                  }
                }
              }
            } else if (name === 'manage_mind_sticker') {
              if (!stickerTools) throw new Error('表情包库未启用')
              const sig = writeSignature(name, args)
              if (seenWrites.has(sig)) result = seenWrites.get(sig)
              else {
                result = await stickerTools.manage(args.action, args.stickerId, args.note)
                seenWrites.set(sig, result)
              }
            } else if (name === 'send_mind_sticker') {
              if (!stickerTools) throw new Error('表情包库未启用')
              if (stagedStickerId && stagedStickerId !== args.stickerId) throw new Error('每轮限发一张表情包')
              await stickerTools.checkSend(args.stickerId)
              stagedStickerId = String(args.stickerId)
              result = { ok: true }
            } else {
              // Route to SceneActionStore tools (single audit handled inside SceneActionStore.execute!)
              const strFields: Record<string, string> = {}
              for (const [k, v] of Object.entries(args)) {
                if (v !== undefined && v !== null) strFields[k] = typeof v === 'string' ? v : JSON.stringify(v)
              }
              const descriptor = this.store.resolve(name, activeToolsets)
              const isWrite = descriptor ? !this.store.isReadAction(descriptor, strFields) : true
              const sig = isWrite ? writeSignature(descriptor?.name ?? name, strFields) : ''
              if (isWrite && seenWrites.has(sig)) {
                result = seenWrites.get(sig)
              } else {
                auditedByStore = true
                const observation = await this.store.execute(
                  batch.id,
                  actions,
                  { name, fields: strFields },
                  controller.signal,
                  requestId,
                  evidence
                )
                result = observation
                if (observation.startsWith('失败：')) failed = true
                else if (isWrite) seenWrites.set(sig, observation)
                if (name === 'recall_cognition' && typeof result === 'string') {
                  result = result.replace(/memimg_[0-9a-f]{32}/gi, (m) => shortRef(m))
                }
              }
              // Record structured observation for host-side validateReply checks
              let parsedObs: unknown = result
              if (typeof result === 'string') {
                const jsonStart = result.indexOf('{')
                if (jsonStart >= 0) {
                  try {
                    parsedObs = JSON.parse(result.slice(jsonStart))
                  } catch {}
                }
              }
              observations.push({ tool: descriptor?.name ?? name, result: parsedObs })
            }
          } catch (err) {
            failed = true
            result = { ok: false, error: (err as Error)?.message?.slice(0, 160) || '工具执行失败' }
          }

          if (!auditedByStore) {
            await auditDirect(call, started, result, failed)
            observations.push({ tool: name, result })
          }
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: typeof result === 'string' ? result : JSON.stringify(result ?? null)
          })
        }

        if (injectedImages.length) {
          const parts: any[] = []
          for (const img of injectedImages) {
            const mime = img.mime || 'image/webp'
            parts.push(
              { type: 'text', text: `[已为你展开查看：${img.label}。仅作本轮视觉核对，切勿输出任何内部编号]` },
              { type: 'image_url', image_url: { url: `data:${mime};base64,${img.buffer.toString('base64')}` } }
            )
          }
          messages.push({ role: 'user', content: parts })
        }
      }

      // Post-loop invariant: never silently commit if batch-ready documents or images remain unbound.
      if (!isSelfAwakening) {
        const remainingDocs = readyDocs.filter((d) => !selectedDocs.has(d.id))
        const remainingImages = readyImages.filter((c) => !handledImages.has(c.id))
        if (remainingDocs.length > 0 || remainingImages.length > 0) {
          throw new Error('后台产物尚未全部绑定交付或放弃')
        }
      }

      // Decay toolset leases
      for (const [name, ttl] of [...this.recentToolsets.entries()]) {
        if (touchedToolsets.has(name)) continue
        if (ttl <= 1) this.recentToolsets.delete(name)
        else this.recentToolsets.set(name, ttl - 1)
      }
      for (const name of touchedToolsets) this.recentToolsets.set(name, 2)

      const deliveryMeta: DeliveryMeta | undefined = lastPooled
        ? {
            failover: Boolean(httpFailoverFrom),
            providerId: lastPooled.providerId,
            model: lastPooled.model,
            ...(httpFailoverFrom?.model ? { fromModel: httpFailoverFrom.model } : {}),
            ...(httpFailoverFrom?.reason ? { reason: httpFailoverFrom.reason } : {})
          }
        : undefined

      // Bulletproof opt-in awakening: ANY [SILENT] tag (regardless of spacing/punctuation) OR any output lacking explicit [SEND] stays strictly internal.
      const rawTrimmed = finalText.trim()
      const hasSilentMarker = /\[\s*SILENT\s*\]/i.test(rawTrimmed) || /^SILENT(?:\s|$|[：:。！!，,.])/i.test(rawTrimmed)
      const explicitSendMatch = /^\s*\[\s*SEND\s*\][：:\s]*([\s\S]+)$/i.exec(rawTrimmed)
      const shouldSendAwakening = isSelfAwakening && canContact() && !hasSilentMarker && Boolean(explicitSendMatch)
      const isSilentAwakening = isSelfAwakening && !shouldSendAwakening

      let bubbles: string[] = []
      let reflection = ''
      if (isSilentAwakening) {
        const cleanedRef = sanitizeOutboundText(
          rawTrimmed.replace(/\[\s*(?:SILENT|SEND)\s*\][：:]?/gi, '').trim()
        )
        reflection = cleanedRef ? cleanedRef.slice(0, 300) : '静默独处思考完成。'
      } else {
        const outboundRaw = shouldSendAwakening && explicitSendMatch ? explicitSendMatch[1] : rawTrimmed
        bubbles = splitNativeBubbles(outboundRaw, isSelfAwakening ? 1 : 2)
        if (bubbles.length === 0) {
          if (stagedStickerId) bubbles = ['[表情包]']
          else if (deliveredImages.size > 0) bubbles = [sentScreenshotThisTurn ? '截好了，你看看。' : '画好了，你看看。']
          else if (selectedDocs.size > 0) bubbles = ['整理好了，放在文档里了。']
          else if (!isSelfAwakening) {
            throw new Error('主模型未生成有效回复')
          }
        }
      }

      // Stage attachments on the final bubble before committing atomically
      const now = Date.now()
      let dialogueEntryId: number | null = null
      const anchorId = batch.anchorId
      const targetBubble = bubbles[bubbles.length - 1]
      if (targetBubble) {
        if (stagedStickerId && this.deps.stickers) {
          await this.deps.stickers.stage(batch.id, targetBubble, stagedStickerId)
        }
        if (selectedDocs.size > 0 && this.deps.documents) {
          await this.deps.documents.stage(batch.id, targetBubble, [...selectedDocs])
        }
        if (deliveredImages.size > 0 && outMediaStore) {
          await outMediaStore.stage(batch.id, targetBubble, [...deliveredImages])
        }
      }

      // Single atomic transaction: dialogue log + deterministic outbox + attachments + outer batch settlement
      await this.deps.db.transaction(async (q) => {
        for (const ev of userEvents) {
          const txt = String(payloadObj(ev.payload).text ?? '').trim()
          if (!txt) continue
          const evTs = eventTimestampMs(ev, now)
          await this.logEntry(q, 'user-message', txt, evTs, {
            eventId: ev.eventId,
            eventBatchId: batch.id,
            source: ev.source
          })
        }

        if (isSilentAwakening) {
          dialogueEntryId = await this.logEntry(q, 'reflection', reflection, now, {
            eventBatchId: batch.id,
            source: 'self_awakening',
            silent: true
          })
        } else if (bubbles.length > 0) {
          dialogueEntryId = await this.logEntry(q, 'assistant-reply', bubbles.join('\n\n'), now, {
            eventBatchId: batch.id,
            source: isSelfAwakening ? 'self_awakening' : 'direct_rp',
            bubbleCount: bubbles.length
          })
          for (let i = 0; i < bubbles.length; i++) {
            const content = bubbles[i]
            // Deterministic per-batch slot key prevents duplicate bubbles even across crash recovery.
            const key = `${batch.id}:${i}`
            const metaJson = deliveryMeta ? JSON.stringify(deliveryMeta) : null
            const res = await q(
              'INSERT INTO outbox (key,inbox_id,content,created,batch_id,meta) VALUES (?,?,?,?,?,?) ON CONFLICT(key) DO NOTHING',
              key,
              anchorId ?? null,
              content,
              now + i,
              batch.id,
              metaJson
            )
            if (res.changes) {
              if (this.deps.exploration) await this.deps.exploration.delivered(q, batch.id, content)
              if (i === bubbles.length - 1) {
                const documents = this.deps.documents ? await this.deps.documents.bind(q, batch.id, content, key) : []
                const sticker =
                  stagedStickerId && this.deps.stickers
                    ? await this.deps.stickers.bind(q, batch.id, content, key)
                    : undefined
                const images = outMediaStore
                  ? await outMediaStore.bind(q, batch.id, content, key)
                  : []
                if (documents.length || sticker || images.length) {
                  await q(
                    'UPDATE outbox SET meta=? WHERE key=?',
                    JSON.stringify({
                      ...deliveryMeta,
                      ...(documents.length ? { documents } : {}),
                      ...(sticker ? { sticker } : {}),
                      ...(images.length ? { images } : {})
                    }),
                    key
                  )
                }
              }
            }
          }
        }

        if (onCommit) {
          await onCommit(q, { bubbles, silent: isSilentAwakening, reflection, dialogueEntryId })
        }
      })

      if (sawVisionFallback) this.deps.onVisionFallback?.()
      if (capabilityNotice?.ids?.length && bubbles.length > 0 && !isSelfAwakening) {
        await this.deps.actionsOptions.acknowledgeCapabilityNotice?.(capabilityNotice.ids).catch(() => {})
      }

      return {
        bubbles,
        silent: isSilentAwakening,
        reflection,
        dialogueEntryId,
        deliveryMeta,
        stagedStickerId,
        deliveredDocIds: [...selectedDocs],
        deliveredImageIds: [...deliveredImages]
      }
    } finally {
      this.controllers.delete(controller)
    }
  }
}
