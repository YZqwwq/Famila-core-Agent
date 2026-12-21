import { createHash } from 'node:crypto'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import type { EventBatch } from '../events/types'
import type { CharacterCardStore } from './characterCard'
import type { CognitionStore, Evidence } from './cognition'
import type { ContextBudget } from './contextBudget'
import type { DocumentStore } from './documentStore'
import { extractDocumentHeadings } from './documentStore'
import type { ExplorationStore } from './exploration'
import type { ExplorationResearch } from './explorationResearch'
import { GENERATED_IMAGE_ID_RE, type BackgroundImageGenerator, type GeneratedImageCard } from './imageGeneration'
import type { MediaStore } from './mediaStore'
import type { ModelProviderPool, ModelPoolResponse } from './modelPool'
import { ActivitySuspended, normalized, type RuntimeOperations } from './runtimeOperations'
import { SceneActionStore, type SceneActionsOptions } from './sceneActions'
import { claimsPermanentImage, type DeliveryMeta } from './sceneGateway'
import type { StickerStore } from './stickerStore'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')

function payloadObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

const INTERNAL_ID_LEAK_RE = /\b(?:self_ref_\d{1,2}|refpic_\d{1,3}|(?:memimg|genimg|img|doc|ostk|mstk)_[0-9a-f]{12,32})\b/gi
const AWAKENING_ALLOWED_TOOLS = new Set([
  'recall_cognition',
  'save_cognition',
  'view_memory_image',
  'view_persona_image',
  'personal_thought',
  'read_exploration',
  'explore_public',
  'revise_self_persona',
  'read_document',
  'personal_notes',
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

function extractToolResultDocs(batch: EventBatch): Array<{ id: string; title: string; summary: string; charCount: number }> {
  const out: Array<{ id: string; title: string; summary: string; charCount: number }> = []
  const seen = new Set<string>()
  for (const ev of batch.events) {
    if (ev.type !== 'agent_result' && ev.type !== 'tool_result') continue
    const p = payloadObj(ev.payload)
    const summary = typeof p.summary === 'string' ? p.summary : ''
    if (!summary) continue
    try {
      const parsed = JSON.parse(summary)
      if (Array.isArray(parsed?.documents)) {
        for (const doc of parsed.documents) {
          if (doc && typeof doc.id === 'string' && !seen.has(doc.id)) {
            seen.add(doc.id)
            out.push({
              id: doc.id,
              title: String(doc.title ?? ''),
              summary: String(doc.summary ?? ''),
              charCount: Number(doc.charCount ?? 0)
            })
          }
        }
      }
    } catch {}
  }
  return out
}

function extractToolResultImages(batch: EventBatch): GeneratedImageCard[] {
  const out: GeneratedImageCard[] = []
  const seen = new Set<string>()
  for (const ev of batch.events) {
    if (ev.type !== 'agent_result' && ev.type !== 'tool_result') continue
    const p = payloadObj(ev.payload)
    const summary = typeof p.summary === 'string' ? p.summary : ''
    if (!summary) continue
    try {
      const parsed = JSON.parse(summary)
      if (Array.isArray(parsed?.generatedImages)) {
        for (const img of parsed.generatedImages) {
          if (img && typeof img.id === 'string' && GENERATED_IMAGE_ID_RE.test(img.id) && !seen.has(img.id)) {
            seen.add(img.id)
            out.push({
              id: img.id,
              width: Number(img.width ?? 1024),
              height: Number(img.height ?? 1024),
              model: String(img.model ?? ''),
              quality: String(img.quality ?? 'medium'),
              size: String(img.size ?? '1024x1024'),
              prompt: String(img.prompt ?? ''),
              note: String(img.note ?? '')
            })
          }
        }
      }
    } catch {}
  }
  return out
}

function assistantHistoryMessage(choiceMessage: any, content: string, toolCalls?: any[]) {
  const message: Record<string, any> = { role: 'assistant', content }
  if (toolCalls && toolCalls.length > 0) message.tool_calls = toolCalls
  if (choiceMessage?.extra_content !== undefined) message.extra_content = choiceMessage.extra_content
  return message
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
}

/**
 * Direct Native RP Chat Engine:
 * - Zero HDSI theater-script wrapper, zero third-person scene generation, zero JSON schema ceremony.
 * - Uses the model's native conversational / RP ability + native function calling + full Famila harness.
 */
export class DirectChatEngine {
  readonly store: SceneActionStore
  private readonly maxActions: number
  private readonly recentToolsets = new Map<string, number>()
  private readonly controllers = new Set<AbortController>()

  constructor(private readonly deps: DirectChatEngineDeps) {
    this.maxActions = Math.min(8, Math.max(2, deps.actionsOptions.maxActions ?? 6))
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
    await this.deps.db.run(
      'CREATE INDEX IF NOT EXISTS famila_dialogue_log_kind ON famila_dialogue_log(kind, id)'
    )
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

  private async loadRecentHistory(currentBatchId: string, maxRows = 28): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
    const rows = await this.deps.db.all(
      `WITH u AS (
        SELECT client_id AS id, text AS content, created, rowid AS seq, 'user' AS role
        FROM inbox
        WHERE kind='user_message' AND status NOT IN ('superseded','dismissed')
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

  async runBatch(batch: EventBatch): Promise<DirectBatchResult> {
    const controller = new AbortController()
    this.controllers.add(controller)
    const startedBatchAt = Date.now()
    try {
      const events = batch.events
      const isSelfAwakening =
        events.length > 0 && events.every((e) => e.source === 'self_awakening')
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

      const canContact = () => this.deps.actionsOptions.allowAwakeningContact?.() === true
      const permitted = (name: string) => !isSelfAwakening || AWAKENING_ALLOWED_TOOLS.has(name)

      // Short alias maps for references within this single turn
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

      // Extract ready documents & generated images from receipt events
      const readyDocs = extractToolResultDocs(batch)
      const readyImages = extractToolResultImages(batch)
      const selectedDocs = new Set<string>()
      const deliveredImages = new Set<string>()
      const discardedImages = new Set<string>()
      let stagedStickerId: string | undefined
      let startedImageJob = false
      let authored = false

      // Gather visual anchors & character card prompt
      const anchors = await this.deps.characterCard.listAnchors()
      const cardPrompt = await this.deps.characterCard.buildSystemPrompt()

      // Dynamic context signals
      const focusText = isSelfAwakening
        ? String(payloadObj(events[0]?.payload).seedTopic ?? '')
        : userText ||
          receiptEvents
            .map((e) => {
              const p = payloadObj(e.payload)
              return typeof p.summary === 'string' ? p.summary : ''
            })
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
      const ownerSchedule =
        !isSelfAwakening ? await this.deps.actionsOptions.attendanceContext?.().catch(() => undefined) : undefined
      const capabilityNotice =
        !isSelfAwakening && userEvents.length > 0
          ? await this.deps.actionsOptions.capabilityNotice?.().catch(() => null)
          : null
      const restorationNotice = this.deps.actionsOptions.restorationNotice?.() || ''
      const stops = this.deps.confirmedStops ? await this.deps.confirmedStops(events) : []

      // Compose clean native-RP system prompt
      const sysParts: string[] = [
        cardPrompt,
        `当前时间：${formatBeijingNow(startedBatchAt)}。`,
        isSelfAwakening
          ? '【独处清醒时段】这段时间只属于你，没有任何虚构场景或剧本。你可以安静思考、回看记忆、整理想法或做公开探索；如果没有必要打扰对方，最终直接输出 [SILENT] 即可结束。' +
            (canContact()
              ? '只有在你真的有具体想分享或想问 YZ 的事时，才直接输出一条简短自然的消息（80字内）发给他。'
              : '本次保持静默思考，请勿发消息，最终输出 [SILENT]。')
          : '【对话方式】像真实聊天一样自然交流，不需要写第三人称旁白、舞台动作或剧本。默认发一条自然回复；只有在明显需要自然停顿分成两句短消息时，才在两句之间单独一行写 ---（最多拆成 2 条）。严禁向对方说出任何内部编号（如 self_ref_、refpic_、memimg_、genimg_、doc_、img_）或工具名。'
      ]

      if (portrait) sysParts.push(portrait)
      if (ownerSchedule) sysParts.push(`【对方今日作息参考】${ownerSchedule}（仅作自然背景了解，不必主动盘问）。`)
      if (restorationNotice) sysParts.push(restorationNotice)
      if (capabilityNotice?.text) sysParts.push(capabilityNotice.text)

      if (recalled.length) {
        const memLines = recalled.map((item) => {
          const bits = [`- ${item.title}：${item.summary}`]
          if (item.appearance) bits.push(`外观：${item.appearance}`)
          if (item.impression) bits.push(`你的印象：${item.impression}`)
          if (item.update) bits.push(`近况：${item.update}`)
          if (item.occurredAt) bits.push(`时间：${item.occurredAt}`)
          if (item.stage) bits.push(`阶段：${item.stage}`)
          if (typeof item.assetId === 'string') bits.push(`可查看参考图：${shortRef(item.assetId)}`)
          return bits.join('；')
        })
        sysParts.push(
          '【脑海里浮现的长期记忆线索（仅供参考，不必强行提及；想看清留存的图片时可调用 view_memory_image）】\n' +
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
      if (stance) sysParts.push(stance)

      if (this.deps.imageGen && !isSelfAwakening && !readyImages.length) {
        const recentGen = (await this.deps.imageGen.store.recent(4)).filter((g: any) => g.status !== 'expired')
        const recentNote = recentGen.length
          ? ' 近期自画图：' + recentGen.map((g: any) => `${shortRef(g.id)}（${g.note || '画作'}）`).join('、') + '。'
          : ''
        sysParts.push(
          `【生图能力】对方请你画图/改图，或你想主动配图时，调用 generate_image 后台生成（受理后简短回应即可）。默认「标准」档（${this.deps.imageGen.config.model}）；需要更高精度、细节或人物参考图强一致时选「精细」档（${this.deps.imageGen.config.precisionModel}）。画自己或换头像时，请把人物设定卡中的锚定图编号（如 self_ref_01）放入 refIds。${recentNote}`
        )
      }

      if (readyImages.length) {
        const brief = readyImages
          .map((c) => `${c.id}（${c.model}，${c.width}×${c.height}${c.note ? '，' + c.note : ''}）`)
          .join('；')
        sysParts.push(
          '【刚画好的图已展示给你】请基于实际画面自然评价：满意就调用 deliver_image 发给对方（也可顺手 collect_mind_sticker 或 archive_memory_image）；画崩或不合适就调用 discard_image 放弃，并说明或调用 generate_image 重画一次。切勿把图片编号说给对方。可操作图片：' +
            brief
        )
      }

      if (readyDocs.length) {
        const brief = readyDocs
          .map((d) => `${d.id}《${d.title}》（${d.charCount}字）：${d.summary}`)
          .join('\n')
        sysParts.push('【后台文档已就绪】请先调用 deliver_document 绑定编号，再用一两句自然告知对方。\n' + brief)
      }

      if (stops.length) {
        sysParts.push(`已确认对方要求停止的后台任务已结束（${stops.join('、')}），请简短自然地告诉对方一声。`)
      }

      // Sticker catalog
      const stickerTools =
        !isSelfAwakening && (userEvents.length > 0 || readyImages.length > 0) ? this.deps.stickers : undefined
      let mindStickerCount = 0
      if (stickerTools) {
        const { items } = await stickerTools.list('mind')
        mindStickerCount = items.length
        if (items.length === 0) {
          sysParts.push('私有表情包收藏为空（0/30），遇到喜欢的图可按需用 collect_mind_sticker 收藏。')
        } else {
          const noteBudget = Math.min(60, Math.floor(1500 / Math.max(1, items.length)) - 41)
          const idx = items.map((i: any) => `${i.id}：${String(i.note ?? '').slice(0, noteBudget)}`).join('\n')
          sysParts.push(`私有表情包（${items.length}/30）：\n${idx}\n按需用 send_mind_sticker 发送（纯贴图回复写 [表情包]）。`)
        }
      }

      if (this.deps.operations?.networkPaused) {
        sysParts.push('工具联网暂时停用，实时外部信息无法查证时请如实说明。')
      }

      // Build messages array: [system, ...real history, current user/event turn]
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

      let currentPromptText = userText
      if (isSelfAwakening) {
        const seed = String(payloadObj(events[0]?.payload).seedTopic ?? '自由思考')
        currentPromptText = `[独处清醒触发 · 引子：${seed}]`
      } else if (!currentPromptText && receiptEvents.length) {
        const summaries = receiptEvents.map((e) => {
          const p = payloadObj(e.payload)
          const raw = typeof p.summary === 'string' ? p.summary : JSON.stringify(e.payload ?? {})
          try {
            const parsed = JSON.parse(raw)
            if (typeof parsed?.summary === 'string') return parsed.summary
          } catch {}
          return raw.slice(0, 600)
        })
        currentPromptText = `[后台任务回执]\n${summaries.join('\n')}`
      } else if (!currentPromptText) {
        currentPromptText = '[收到消息]'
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

      const assets = this.deps.cognition?.assets
      const hasPermanent = !!(assets && (await assets.list()).length > 0)
      const hasChatImages = !!(this.deps.media && (await this.deps.media.recent()).length > 0)
      const hasGeneratedImages = !!(
        this.deps.imageGen &&
        (readyImages.length > 0 || (await this.deps.imageGen.store.recent()).length > 0)
      )
      const canReadDocs = !!(this.deps.documents && (await this.deps.documents.hasDelivered()))
      const archived = new Set<string>()

      const generateImageTool = () => ({
        type: 'function',
        function: {
          name: 'generate_image',
          description: `在后台生图或按参考图改图（不阻塞聊天）。默认标准档（${this.deps.imageGen!.config.model}），需要高精度、细节或人物参考图强一致时选精细档（${this.deps.imageGen!.config.precisionModel}）。画自己或换头像时，请把人物卡视觉参考编号（如 self_ref_01）放入 refIds。`,
          parameters: {
            type: 'object',
            properties: {
              prompt: { type: 'string' },
              size: { type: 'string', enum: ['方图', '横图', '竖图'] },
              tier: { type: 'string', enum: ['标准', '精细'] },
              refIds: { type: 'array', maxItems: 4, items: { type: 'string' } },
              note: { type: 'string' }
            },
            required: ['prompt'],
            additionalProperties: false
          }
        }
      })

      const buildTools = (): any[] => {
        const availableReadyImages = readyImages.filter((c) => !discardedImages.has(c.id))
        const tools: any[] = [...this.store.toolDefinitions(activeToolsets)]

        if (anchors.length > 0) {
          tools.push({
            type: 'function',
            function: {
              name: 'view_persona_image',
              description: '查看自己人物设定卡上附带的视觉锚定参考图原图（按需查看外观细节，传入 self_ref_01 等编号）。',
              parameters: {
                type: 'object',
                properties: { refId: { type: 'string' } },
                required: ['refId'],
                additionalProperties: false
              }
            }
          })
        }

        if (stickerTools) {
          const str = { type: 'string' }
          tools.push({
            type: 'function',
            function: {
              name: 'collect_mind_sticker',
              description: '收藏表情包副本（支持聊天图片、对方表情、自画图或公开图片链接）。',
              parameters: {
                type: 'object',
                properties: {
                  sourceType: { type: 'string', enum: ['chat_media', 'owner_sticker', 'generated_media', 'url'] },
                  sourceRef: str,
                  note: str,
                  replaceId: str
                },
                required: ['sourceType', 'sourceRef', 'note'],
                additionalProperties: false
              }
            }
          })
          if (mindStickerCount > 0) {
            tools.push(
              {
                type: 'function',
                function: {
                  name: 'manage_mind_sticker',
                  description: '删除自己的表情收藏或修改备注。',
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
              },
              {
                type: 'function',
                function: {
                  name: 'send_mind_sticker',
                  description: '本轮发送一张自己收藏的表情包。',
                  parameters: {
                    type: 'object',
                    properties: { stickerId: str },
                    required: ['stickerId'],
                    additionalProperties: false
                  }
                }
              }
            )
          }
        }

        if (assets && (hasChatImages || hasGeneratedImages) && !isSelfAwakening) {
          tools.push({
            type: 'function',
            function: {
              name: 'archive_memory_image',
              description: '将一张聊天图片或自画生成图永久留档为参考图。',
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
        if (hasPermanent || archived.size) {
          tools.push({
            type: 'function',
            function: {
              name: 'view_memory_image',
              description: '查看长期记忆中留存的参考图（传入本轮 refpic_ 代号或先用 recall_cognition 查编号）。',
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
              description: '查看近期聊天图片。不传 id 列出近期图片，传 id 查看原图。',
              parameters: {
                type: 'object',
                properties: { id: { type: 'string' } },
                additionalProperties: false
              }
            }
          })
        }
        if (this.deps.imageGen && !isSelfAwakening && !startedImageJob) {
          tools.push(generateImageTool())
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
          const { markdown, ...other } = JSON.parse(call.function.arguments ?? '{}')
          args = markdown ? { ...other, characters: String(markdown.length) } : other
        } catch {}
        await this.store.audit({
          tool,
          toolId: tool,
          args,
          requestId,
          durationMs: Date.now() - start,
          status: failed ? 'failed' : 'completed',
          resultPreview: typeof result === 'string' ? result.slice(0, 500) : JSON.stringify(result ?? null).slice(0, 500)
        })
      }

      const seenActions = new Set<string>()
      const repeated = (name: string, fields: Record<string, unknown>) => {
        const k = JSON.stringify([name, Object.keys(fields).sort().map((f) => [f, normalized(String(fields[f]))])])
        if (seenActions.has(k)) return true
        seenActions.add(k)
        return false
      }

      const evidence: Evidence[] = userEvents.map((e) => ({
        kind: '用户陈述' as const,
        ref: e.eventId,
        text: String(payloadObj(e.payload).text ?? '').slice(0, 120)
      }))

      let actions = 0
      let finalText = ''
      let lastPooled: ModelPoolResponse | undefined
      let httpFailoverFrom: { model?: string; reason?: string } | undefined
      let claimCheckRetried = false
      const limitReached = new Error('Daily exploration budget exhausted')

      for (let round = 0; round < this.maxActions + 3; round++) {
        this.deps.onProgress?.(batch.id, 'model_request')
        const tools = buildTools()
        const reqBody: any = {
          messages,
          temperature: 0.7,
          max_tokens: 2048,
          ...(tools.length ? { tools, tool_choice: 'auto', parallel_tool_calls: true } : {})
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
          this.deps.onVisionFallback?.()
        }

        const choice = pooled.payload?.choices?.[0]
        const msg = choice?.message
        const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : []
        const text = typeof msg?.content === 'string' ? msg.content : ''

        if (toolCalls.length === 0) {
          // Guard against false permanent-image archive claims
          if (!isSelfAwakening && !claimCheckRetried && archived.size === 0 && claimsPermanentImage(text)) {
            claimCheckRetried = true
            messages.push(
              assistantHistoryMessage(msg, text),
              {
                role: 'system',
                content: '你尚未调用 archive_memory_image 完成永久留档。若要永久保存请先调用该工具，否则请据实回复不要声称已永久保存。'
              }
            )
            continue
          }
          finalText = text
          break
        }

        // Execute native tool calls
        messages.push(assistantHistoryMessage(msg, text, toolCalls))
        const injectedImages: Array<{ label: string; buffer: Buffer }> = []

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

          try {
            if (!permitted(name)) throw new Error('独处时不可执行此工具')
            if (name !== 'open_toolset' && ++actions > this.maxActions) throw new Error('本轮工具调用次数已达上限')

            if (name === 'open_toolset') {
              const target = String(args.toolset ?? args.name ?? '').trim()
              if (!this.store.hasToolset(target)) {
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
              const { anchor, buffer } = await this.deps.characterCard.readAnchorImage(String(args.refId ?? ''))
              injectedImages.push({
                label: `人物设定卡视觉参考 ${anchor.refId}（${anchor.label}${anchor.description ? '：' + anchor.description : ''}）`,
                buffer
              })
              result = { ok: true, refId: anchor.refId, label: anchor.label, description: anchor.description }
            } else if (name === 'view_memory_image') {
              const rawRef = String(args.assetId ?? '').trim()
              if (/^self_ref_\d{1,2}$/i.test(rawRef) || /^pimg_[0-9a-f]{32}$/i.test(rawRef)) {
                const { anchor, buffer } = await this.deps.characterCard.readAnchorImage(rawRef)
                injectedImages.push({ label: `人物设定卡视觉参考 ${anchor.refId}（${anchor.label}）`, buffer })
                result = { ok: true, refId: anchor.refId, label: anchor.label }
              } else if (!assets) {
                throw new Error('未启用永久参考图库')
              } else {
                const resolvedId = resolveRef(rawRef)
                const buffer = await assets.readForScene(resolvedId)
                injectedImages.push({ label: `长期记忆参考图（${rawRef}）`, buffer })
                result = { ok: true, shown: true }
              }
            } else if (name === 'archive_memory_image') {
              if (!assets) throw new Error('未启用永久参考图库')
              if (repeated(name, args)) throw new Error('本轮已保存该图片')
              const sourceId = resolveRef(args.sourceMediaId)
              const assetId = await assets.archive(sourceId, String(args.label ?? '参考图'))
              archived.add(assetId)
              result = { ok: true, refId: shortRef(assetId), note: '已永久保存为参考图' }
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
            } else if (name === 'generate_image') {
              if (!this.deps.imageGen) throw new Error('当前未启用生图能力')
              if (startedImageJob) throw new Error('本轮已提交生图任务')
              const rawRefs = Array.isArray(args.refIds) ? args.refIds.map((r: unknown) => resolveRef(r)) : []
              result = await this.deps.imageGen.startJob({
                requestId,
                prompt: String(args.prompt ?? ''),
                size: args.size,
                tier: args.tier,
                refIds: rawRefs,
                note: args.note
              })
              startedImageJob = true
            } else if (name === 'deliver_image') {
              const id = String(args.imageId ?? '')
              if (!readyImages.some((c) => c.id === id) || discardedImages.has(id)) throw new Error('图片不可交付')
              deliveredImages.add(id)
              result = { ok: true, staged: true }
            } else if (name === 'discard_image') {
              const id = String(args.imageId ?? '')
              if (!readyImages.some((c) => c.id === id)) throw new Error('图片编号无效')
              await this.deps.imageGen?.store.discard(id)
              discardedImages.add(id)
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
              const resolvedSource = resolveRef(args.sourceRef)
              result = await stickerTools.collectForMind(args.sourceType, resolvedSource, args.note, args.replaceId)
              mindStickerCount++
            } else if (name === 'manage_mind_sticker') {
              if (!stickerTools) throw new Error('表情包库未启用')
              result = await stickerTools.manage(args.action, args.stickerId, args.note)
            } else if (name === 'send_mind_sticker') {
              if (!stickerTools) throw new Error('表情包库未启用')
              if (stagedStickerId && stagedStickerId !== args.stickerId) throw new Error('每轮限发一张表情包')
              await stickerTools.checkSend(args.stickerId)
              stagedStickerId = String(args.stickerId)
              result = { ok: true }
            } else {
              // Route to SceneActionStore tools (cognition, exploration, background_work, weather, market, notes, persona)
              const strFields: Record<string, string> = {}
              for (const [k, v] of Object.entries(args)) {
                if (v !== undefined && v !== null) strFields[k] = typeof v === 'string' ? v : JSON.stringify(v)
              }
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
              // Rewrite any memimg_ IDs in cognition recall results into short refpic_ aliases
              if (name === 'recall_cognition' && typeof result === 'string') {
                result = result.replace(/memimg_[0-9a-f]{32}/gi, (m) => shortRef(m))
              }
            }
          } catch (err) {
            failed = true
            result = { ok: false, error: (err as Error)?.message?.slice(0, 160) || '工具执行失败' }
          }

          await auditDirect(call, started, result, failed)
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: typeof result === 'string' ? result : JSON.stringify(result ?? null)
          })
        }

        // Inject any newly viewed images temporarily into the next vision round
        if (injectedImages.length) {
          const parts: any[] = []
          for (const img of injectedImages) {
            parts.push(
              { type: 'text', text: `[已为你展开查看：${img.label}。仅作本轮视觉核对，切勿输出任何内部编号]` },
              { type: 'image_url', image_url: { url: `data:image/webp;base64,${img.buffer.toString('base64')}` } }
            )
          }
          messages.push({ role: 'user', content: parts })
        }
      }

      // Decay toolset leases
      for (const [name, ttl] of [...this.recentToolsets.entries()]) {
        if (touchedToolsets.has(name)) continue
        if (ttl <= 1) this.recentToolsets.delete(name)
        else this.recentToolsets.set(name, ttl - 1)
      }
      for (const name of touchedToolsets) this.recentToolsets.set(name, 2)

      // Acknowledge one-time capability notice once delivered
      if (capabilityNotice?.ids?.length && finalText.trim() && !isSelfAwakening) {
        await this.deps.actionsOptions.acknowledgeCapabilityNotice?.(capabilityNotice.ids).catch(() => {})
      }

      const deliveryMeta: DeliveryMeta | undefined = lastPooled
        ? {
            failover: Boolean(httpFailoverFrom),
            providerId: lastPooled.providerId,
            model: lastPooled.model,
            ...(httpFailoverFrom?.model ? { fromModel: httpFailoverFrom.model } : {}),
            ...(httpFailoverFrom?.reason ? { reason: httpFailoverFrom.reason } : {})
          }
        : undefined

      // Handle awakening silence vs outbound bubbles
      const rawTrimmed = finalText.trim()
      const isSilentAwakening =
        isSelfAwakening &&
        (!rawTrimmed ||
          /^\[?SILENT\]?$/i.test(rawTrimmed) ||
          !canContact() ||
          Boolean(this.deps.operations?.contactPaused) ||
          Boolean(this.deps.operations?.paused))

      let bubbles: string[] = []
      let reflection = ''
      if (isSilentAwakening) {
        reflection = rawTrimmed && !/^\[?SILENT\]?$/i.test(rawTrimmed) ? sanitizeOutboundText(rawTrimmed).slice(0, 300) : '静默独处思考完成。'
      } else {
        bubbles = splitNativeBubbles(rawTrimmed, isSelfAwakening ? 1 : 2)
        if (bubbles.length === 0) {
          if (stagedStickerId) bubbles = ['[表情包]']
          else if (deliveredImages.size > 0) bubbles = ['画好了，你看看。']
          else if (selectedDocs.size > 0) bubbles = ['整理好了，放在文档里了。']
          else if (!isSelfAwakening) bubbles = ['嗯。']
        }
      }

      // Persist dialogue log + outbox bubbles atomically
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
        if (deliveredImages.size > 0 && this.deps.imageGen?.store) {
          await this.deps.imageGen.store.stage(batch.id, targetBubble, [...deliveredImages])
        }
      }

      await this.deps.db.transaction(async (q) => {
        for (const ev of userEvents) {
          const txt = String(payloadObj(ev.payload).text ?? '').trim()
          if (!txt) continue
          await this.logEntry(q, 'user-message', txt, now, {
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
            const key = `${batch.id}:${i}:${hash(content).slice(0, 16)}`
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
              // Bind attachments on the last bubble (or first if single)
              if (i === bubbles.length - 1) {
                const documents = this.deps.documents ? await this.deps.documents.bind(q, batch.id, content, key) : []
                const sticker =
                  stagedStickerId && this.deps.stickers
                    ? await this.deps.stickers.bind(q, batch.id, content, key)
                    : undefined
                const images = this.deps.imageGen?.store
                  ? await this.deps.imageGen.store.bind(q, batch.id, content, key)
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
          if (anchorId) {
            await q("UPDATE inbox SET status='delivered' WHERE id=? AND status <> 'completed'", anchorId)
          }
        }
      })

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
