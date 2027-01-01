import { fork, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { FamilaCoreOptions } from '../../index'
import type { AgentRuntime, DeliveredBubble } from '../agentRuntime'
import type { StreamChunk } from '../../share/cache/render/aiagent/aiContent'
import { databaseStage, validateSchemaName } from './postgres'
import type { familaStoryDefaults } from './persona'
import { dashboardMetrics } from './dashboard'
import { HdsiDatabase } from './hdsiDatabase'
import { SceneGateway } from './sceneGateway'
import { ModelProviderPool, ModelPoolProxy, resolveModelPoolProviders, type ModelPoolProvider } from './modelPool'
export { ModelProviderPool, ModelPoolProxy, resolveModelPoolProviders, adaptRequestBody, DEFAULT_GEMINI_BASE_URL, DEFAULT_GEMINI_MODEL, DEFAULT_QWEN_BASE_URL, DEFAULT_QWEN_MODEL, type ModelPoolProvider, type ModelPoolStatus, type ModelPoolProviderStatus, type ModelProviderKind } from './modelPool'
import { codexEndpoint } from '../tasks/codexTransport'
import { BackgroundCodex } from '../tasks/backgroundCodex'
import { BackgroundSearch } from '../tasks/backgroundSearch'
import { BackgroundWorkManager, createDashScopeFastLookup, type FastLookupFn } from '../tasks/backgroundWork'
import { TaskCoordinator } from '../tasks/taskCoordinator'
import { EventPool, eventStorageId } from '../events/eventPool'
import type { EventInput, EventBatch } from '../events/types'
export type { EventInput, EventKind, JsonValue } from '../events/types'
import type { SceneActionsOptions, SceneToolset } from './sceneActions'
export type { SceneTool, SceneToolset, SceneActionsOptions } from './sceneActions'
export { createLivingTools, livingToolOptions } from './livingTools'
export { createMarketTools, createMarketToolset, ASHARE_TOOLSET_NAME, ASHARE_TOOLSET_KEYWORDS } from './marketTools'
import { ASHARE_TOOLSET_NAME, ASHARE_TOOLSET_KEYWORDS } from './marketTools'
export { createTravelTools, createTravelToolset, travelToolOptions, hasAnyTravelCredential, TRAVEL_TOOLSET_NAME, TRAVEL_TOOLSET_KEYWORDS, TRAVEL_TOOLSET_PROMPT, type TravelToolsOptions } from './travelTools'
import { TRAVEL_TOOLSET_NAME } from './travelTools'
export { MarketWatchlist } from './marketWatchlist'
import { MarketWatchlist } from './marketWatchlist'
export { MIND_STANCE_PRESETS, MindStanceStore, defaultMindStance, mindStancePrompt, normalizeMindStance, type MindStanceId } from './mindStance'
import { MIND_STANCE_PRESETS, MindStanceStore, mindStancePrompt } from './mindStance'
export { UserPortraitManager, emptyPortraitProfile, formatPortraitPrompt, normalizePortraitProfile, portraitHasContent, DEFAULT_PORTRAIT_MIN_TURNS, DEFAULT_PORTRAIT_MIN_INTERVAL_MS, type UserPortraitProfile, type UserPortraitStatus, type UserPortraitOptions } from './userPortrait'
import { UserPortraitManager, type UserPortraitOptions, type UserPortraitProfile } from './userPortrait'
export { IncidentLog, type RuntimeIncident, type IncidentSummary, type IncidentCategory, type IncidentSeverity } from './incidentLog'
import { IncidentLog } from './incidentLog'
export { ActivityLog, type ActivityEntry, type ActivityInput, type ActivityKind } from './activityLog'
import { ActivityLog, type ActivityKind } from './activityLog'
export { SelfPersonaEvolution, type PersonaRevision, type SelfPersonaEvolutionOptions } from './selfPersonaEvolution'
import { SelfPersonaEvolution } from './selfPersonaEvolution'
import { MemoryAssets } from './memoryAssets'
import { MemoryOrganizer } from './memoryOrganizer'
import { CognitionStore } from './cognition'
import { ExplorationStore } from './exploration'
import { ExplorationResearch } from './explorationResearch'
import { RuntimeOperations,type RuntimeControls } from './runtimeOperations'
import { ContextBudget } from './contextBudget'
export { SelfAwakeningScheduler, shanghaiTimeMs, nextDayKey, type AwakeningRecord, type SelfAwakeningOptions } from './selfAwakening'
import { SelfAwakeningScheduler } from './selfAwakening'

type Row = { id: string; client_id: string; text: string; status: string }
type Subscriber = { emit?: (chunk: StreamChunk) => void; resolve: () => void; reject: (error: Error) => void }
import { DocumentStore } from './documentStore'
import { documentReader } from './documentSearch'
import { StickerStore } from './stickerStore'
import { MediaStore, mediaError } from './mediaStore'
export { GeneratedMediaStore, BackgroundImageGenerator, resolveImageGenConfig, createOpenAiImageProvider, createGeminiImageProvider, createImageGenProvider, DEFAULT_IMAGE_GEN_BASE_URL, DEFAULT_IMAGE_GEN_MODEL, DEFAULT_IMAGE_GEN_PRECISION_MODEL, DEFAULT_GEMINI_IMAGE_GEN_BASE_URL, DEFAULT_GEMINI_IMAGE_GEN_MODEL, DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL, GENERATED_IMAGE_ID_RE, type ImageGenProviderKind, type ImageGenConfig, type GeneratedImageCard, type OutboundImageMeta, type ImageGenProviderFn, type ImageGenProviderRequest, type ImageGenProviderResult } from './imageGeneration'
import { BackgroundImageGenerator, GeneratedMediaStore, resolveImageGenConfig, DEFAULT_GEMINI_IMAGE_GEN_BASE_URL, DEFAULT_GEMINI_IMAGE_GEN_MODEL, DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL, DEFAULT_IMAGE_GEN_BASE_URL, DEFAULT_IMAGE_GEN_MODEL, DEFAULT_IMAGE_GEN_PRECISION_MODEL, type ImageGenConfig, type ImageGenProviderFn } from './imageGeneration'
export { CapabilityNoticeStore, loadCapabilityUpdates, DEFAULT_CAPABILITY_UPDATES_PATH, type CapabilityUpdateEntry, type PendingCapabilityNotice } from './capabilityUpdates'
import { CapabilityNoticeStore } from './capabilityUpdates'
export { AttendanceStore, attendanceDayKey, defaultDayTypeForKey, computeDurations, DEFAULT_ATTENDANCE_CONFIG, type AttendanceConfig, type AttendanceDayRecord, type AttendanceOverview } from './attendance'
import { AttendanceStore } from './attendance'
export { CharacterCardStore, type CharacterCardFields, type PersonaAnchorImage, type PersonaCardSnapshot } from './characterCard'
import { CharacterCardStore } from './characterCard'
export { RemoteDeviceHub, DEFAULT_PRIVACY_APPS, DEFAULT_PRIVACY_TITLE_KEYWORDS, type RemoteDeviceRecord, type PrivacyBlacklistConfig, type DeviceViewLogEntry, type RemoteScreenCaptureResult, type LocalCodexMode, type LocalCodexJobRecord, type LocalCodexWorkspaceInfo, type LocalCodexSessionInfo, type LocalCodexSessionReadResult } from './remoteDevices'
import { RemoteDeviceHub } from './remoteDevices'
export { DirectChatEngine, splitNativeBubbles } from './directChatEngine'
import { DirectChatEngine } from './directChatEngine'
import { familaStoryDefaults as defaultOwnerStory } from './persona'
export type HdsiExecutionOptions = {
  mediaRoot?: string
  mediaUserId?: string
  /** Offline regression and isolated historical comparisons only. */
  isolatedSqlite?: boolean
  databaseStage?: import('./postgres').DatabaseStage
  mode?: 'direct' | 'native' | 'fast'
  /** Evaluation only: load a pinned, unmodified local upstream bundle. Never accepted over HTTP. */
  upstreamBundle?: string
  evaluation?: boolean
  /** Evaluation only: equalize bubble/typing/debounce settings across engines. */
  normalizedTransport?: boolean
  /** Outer harness only; HDSI's source and native commit flow are unchanged. */
  sceneActions?: SceneActionsOptions
  /** Enable persistent A-share watchlist/thesis journal tools on the active HdsiDatabase. */
  marketWatchlist?: boolean
  /** Unified background work butler (fast external web lookup + remote Codex routing); replaces direct mind search tools. */
  backgroundWork?: {
    searchKey?: string
    searchModel?: string
    fastLookup?: FastLookupFn
    legacyCodexAliases?: boolean
  }
  /** Local evaluation only. Callback never crosses IPC or HTTP. */
  onDiagnostic?: (text: string) => void
  /** Fixed collection window before a native event group enters HDSI. */
  eventBatchWindowMs?: number
  /** Optional explicit ordered model API provider pool (defaults to Google Gemini first, then Qwen/OpenAI-compatible fallback). */
  modelPool?: ModelPoolProvider[]
  /** Optional shared live ModelProviderPool instance across isolated multi-user tenants. */
  sharedModelPool?: ModelProviderPool
  /** Idle user-portrait reflection config (enabled by default in native mode; set false to disable). */
  userPortrait?: UserPortraitOptions | false
  /** PostgreSQL schema for isolated multi-user identities (defaults to 'famila' for owner). */
  databaseSchema?: string
  /** Optional story defaults override (e.g. testerStoryDefaults for invited test users). */
  storyDefaults?: typeof familaStoryDefaults
  /** Optional sender display name inside HDSI (e.g. '测试用户' for test users). */
  senderName?: string
  /** Enable Famila's controlled self-modification of her perspective layer (with audit & rollback). */
  selfPersona?: boolean
  /** Enable randomized silent self-awakening (owner runtime only). */
  selfAwakening?: boolean | { windowStartHour?: number; windowEndHour?: number }
  /** Optional image generation override (provider injection for tests, or false to disable). */
  imageGen?: { provider?: ImageGenProviderFn; config?: Partial<ImageGenConfig> } | false
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
function advisoryLockKey(schema: string): number {
  if (schema === 'famila') return 1
  const digest = createHash('sha256').update('famila-schema-lock:' + schema).digest()
  const raw = digest.readUInt32BE(0) & 0x7fffffff
  return raw < 2 ? raw + 2 : raw
}

/** HDSI owns conversation state. This adapter owns durable admission and the local HTTP outbox. */
export class HdsiRuntime implements AgentRuntime {
  private db!: HdsiDatabase
  private readonly pending = new Set<string>()
  private messageQueue: Promise<void> = Promise.resolve()
  private deliveryVersion = 0
  private readonly lease = randomUUID()
  private child?: ChildProcess
  private accepting = true
  private subscribers = new Map<string, Set<Subscriber>>()
  private deliveryWaiters = new Set<() => void>()
  private state = { pendingTurns: 0, backgroundTails: 0, ready: false }
  private sent = new Set<string>()
  private stopping = false
  private closing?: Promise<void>
  private draining?: Promise<void>
  private drainResolved?: () => void
  private childError?: Error
  private fatalListeners = new Set<(error: Error) => void>()
  private fatalNotified = false
  private gateway?: SceneGateway
  private directEngine?: DirectChatEngine
  private modelPool?: ModelProviderPool
  private modelProxy?: ModelPoolProxy
  private codex?: BackgroundCodex
  private work?: BackgroundWorkManager
  private search?: BackgroundSearch
  private tasks?: TaskCoordinator
  private stance?: MindStanceStore
  private portrait?: UserPortraitManager
  stickers?: StickerStore
  documents?: DocumentStore
  media?: MediaStore
  generatedMedia?: GeneratedMediaStore
  attendance?: AttendanceStore
  characterCard?: CharacterCardStore
  remoteDevices?: RemoteDeviceHub
  private imageGen?: BackgroundImageGenerator
  private capabilityNotices?: CapabilityNoticeStore
  private incidents?: IncidentLog
  private activity?: ActivityLog
  private selfPersona?: SelfPersonaEvolution
  private cognition?: CognitionStore
  memory?: MemoryOrganizer
  private exploration?: ExplorationStore
  private research?: ExplorationResearch
  private operations!:RuntimeOperations
  private databaseFailed=false
  private readonly contextBudget = new ContextBudget()
  private awakening?: SelfAwakeningScheduler
  private lastUserActivityAt = 0
  private poolUnsubscribers: Array<() => void> = []
  getTask?: (id: string) => Promise<unknown>
  listTasks?: () => Promise<unknown>
  recentScenes?: (limit?: number) => Promise<Array<{ id: number; occurredAt: number | null; content: string }>>
  reannounceTask?: (id: string) => Promise<unknown>
  private pool?: EventPool
  private activeBatch?: EventBatch
  private sceneModelRequests = 0
  private readonly sceneRetries = new Map<string, number>()
  private progress?: { stage: string; stageStartedAt: number; lastProgressAt: number }
  private recordProgress(batchId: string, stage: string) {
    if (this.activeBatch?.id !== batchId) return
    const now = Date.now()
    if (stage === 'dispatching') {
      this.sceneModelRequests = 0
      this.sceneRetries.clear()
    } else if (stage === 'model_request') this.sceneModelRequests++
    else if (stage.startsWith('retry_')) this.sceneRetries.set(stage, (this.sceneRetries.get(stage) ?? 0) + 1)
    this.progress = { stage, stageStartedAt: this.progress?.stage === stage ? this.progress.stageStartedAt : now, lastProgressAt: now }
  }
  private dispatchedAt = 0
  private lastReceipt?: {
    batchId: string; dispatchedAt: number; sentAt: number; receivedAt: number
    handlingAt: number | null; settledAt: number | null
  }
  private batchTimer?: ReturnType<typeof setTimeout>
  private inspections = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void }>()

  constructor(private readonly options: FamilaCoreOptions, private readonly execution: HdsiExecutionOptions = { mode: 'native' }) {
    if (execution.isolatedSqlite && execution.databaseStage) throw new Error('Choose one HDSI storage backend.')
    if (!execution.isolatedSqlite) this.execution = { ...execution, databaseStage: databaseStage(execution.databaseStage) }
    if (execution.evaluation && (process.env.NODE_ENV === 'production' || this.execution.databaseStage === 'prod')) {
      throw new Error('Evaluation is unavailable in production.')
    }
    if (execution.mode && !['direct', 'native', 'fast'].includes(execution.mode)) throw new Error('HDSI mode must be direct, native or fast.')
    if (execution.sceneActions && execution.mode === 'fast') throw new Error('Scene actions require direct or native execution.')
    if (options.dataSource || options.databasePath) throw new Error('HDSI owns its database; supply dataDirectory only.')
    if (options.model?.vendor && !['openai', 'google'].includes(options.model.vendor)) {
      throw new Error('HDSI adapter currently requires an OpenAI-compatible or Google Gemini model connection.')
    }
  }

  private isDirectMode() {
    return this.execution.mode === 'direct'
  }

  private async openTransport() {
    const directory = resolve(this.options.dataDirectory, 'hdsi')
    mkdirSync(directory, { recursive: true })
    const stage = this.execution.databaseStage
    const schema = validateSchemaName(this.execution.databaseSchema ?? 'famila')
    this.db = stage ? await HdsiDatabase.postgres(stage, error => {
      this.databaseFailed=true
      this.fail(error)
      this.child?.kill()
    }, { schema }) : HdsiDatabase.sqlite(resolve(directory, 'transport.sqlite'))
    try {
      if (stage) {
        const lockKey = advisoryLockKey(schema)
        const [lock] = await this.db.all('SELECT pg_try_advisory_lock(197801, ?) AS acquired', lockKey)
        if (!lock.acquired) throw new Error('This HDSI identity already has a running owner.')
      }
      await this.db.transaction(async query => {
        if (!stage) {
          await query('CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY, token TEXT, pid INTEGER)')
          const [owner] = (await query('SELECT * FROM owner WHERE id=1')).rows
          if (owner) {
            let alive = true
            try { process.kill(owner.pid, 0) } catch (e) { alive = (e as NodeJS.ErrnoException).code !== 'ESRCH' }
            if (alive) throw new Error('This HDSI identity already has a running owner.')
          }
          await query('INSERT OR REPLACE INTO owner VALUES (1,?,?)', this.lease, process.pid)
        }
        const sequence = stage ? ', rowid SERIAL UNIQUE' : ''
        await query('CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, client_id TEXT UNIQUE, text TEXT NOT NULL, status TEXT NOT NULL, created DOUBLE PRECISION NOT NULL' + sequence + ')')
        await query('CREATE TABLE IF NOT EXISTS outbox (key TEXT PRIMARY KEY, inbox_id TEXT, content TEXT NOT NULL, created DOUBLE PRECISION NOT NULL' + sequence + ')')
      })
      this.operations=new RuntimeOperations(this.db)
      await this.operations.initialize()
      if (this.execution.mode !== 'fast' && !this.execution.upstreamBundle) {
        const userId = this.execution.mediaUserId ?? 'yz'
        const root = process.env.FAMILA_MEDIA_ROOT ?? this.execution.mediaRoot ?? (stage==='prod'?'/srv/famila/media':resolve(this.options.dataDirectory,'media'))
        this.media = new MediaStore(this.db,resolve(root,userId),userId==='yz',!!stage)
        await this.media.initialize()
        this.generatedMedia = new GeneratedMediaStore(this.db, resolve(root, 'generated', userId), userId === 'yz', !!stage)
        await this.generatedMedia.initialize()
        if(userId==='yz' && (process.env.FAMILA_STICKERS ?? (stage?'1':'0')) === '1'){
          this.stickers=new StickerStore(this.db,resolve(root,'stickers'),this.media,!!stage,this.generatedMedia)
          await this.stickers.initialize()
        }
        if (userId === 'yz') {
          this.attendance = new AttendanceStore(this.db, true)
          await this.attendance.initialize()
        }
        this.documents = new DocumentStore(this.db)
        await this.documents.initialize()
        this.pool = new EventPool(this.db, this.execution.eventBatchWindowMs ?? 200)
        await this.pool.initialize(!!stage)
        this.incidents = new IncidentLog(this.db)
        await this.incidents.initialize(!!stage)
        this.activity = new ActivityLog(this.db)
        await this.activity.initialize()
        this.tasks = new TaskCoordinator(this.db, this.pool, id => {
          this.pending.add(id)
          this.scheduleBatch(0)
        }, info => {
          if (info.status === 'failed') {
            void this.incidents?.record({
              category: 'subagent_failure',
              scope: 'subagent_task',
              outcome: 'failed',
              severity: 'error',
              source: 'background-work',
              title: '后台子代理任务执行失败',
              detail: `${info.instruction.slice(0, 60)}${info.summary ? `：${info.summary.slice(0, 120)}` : ''}`,
              relatedId: info.id,
            })
          }
        })
        await this.tasks.initialize()
        this.getTask = this.tasks.get.bind(this.tasks)
        this.listTasks = () => this.tasks!.list(20)
        this.reannounceTask = this.tasks.reannounce.bind(this.tasks)
        this.recentScenes = async (limit = 3) => {
          const size = Math.max(1, Math.min(10, Math.floor(limit)))
          const rows = await this.db!.all(
            'SELECT id, content, "occurredAt" FROM interlude_script_entry WHERE kind=? ORDER BY id DESC LIMIT ?',
            'script',
            size
          )
          return rows.map((row: any) => ({
            id: Number(row.id),
            occurredAt: row.occurredAt != null ? Number(row.occurredAt) : null,
            content: String(row.content ?? '').replace(/<say\b[^>]*>([\s\S]*?)<\/say>/g, '$1').trim()
          }))
        }
      } else {
        this.incidents = new IncidentLog(this.db)
        await this.incidents.initialize(!!stage)
        this.activity = new ActivityLog(this.db)
        await this.activity.initialize()
      }
    } catch (error) { await this.db.close(); throw error }
  }

  async start(): Promise<this> {
    await this.openTransport()
    let workerModel = this.options.model
    const resolvedProviders = this.execution.modelPool ?? resolveModelPoolProviders(this.options.model)
    if (this.execution.sharedModelPool) {
      this.modelPool = this.execution.sharedModelPool
    } else if (resolvedProviders.length) {
      this.modelPool = new ModelProviderPool(resolvedProviders)
      this.poolUnsubscribers.push(
        this.modelPool.onFailover(event => {
          void this.incidents?.record({
            category: 'model_failover',
            scope: 'primary_model',
            outcome: 'recovered',
            severity: 'warn',
            source: event.semantic ? 'scene-gateway' : 'model-pool',
            title: event.semantic ? '主模型语义异常，已自动切换备用通道' : '主模型请求异常，已自动切换备用通道',
            detail: event.reason,
            providerFrom: event.fromProviderId,
            providerTo: event.toProviderId,
            modelFrom: event.fromModel,
            modelTo: event.toModel,
          })
        }),
        this.modelPool.onPrimarySuccess(() => {
          this.incidents?.noteScopeSuccess('primary_model')
        })
      )
    }
    const readerProvider = this.modelPool?.googleProvider() ?? this.modelPool?.primaryProvider()
    if (readerProvider && this.documents) {
      const model = this.options.model
      const quickModel = model?.quickBaseURL === readerProvider.baseURL && model?.quickVendor === readerProvider.kind
        ? model.quickModel : undefined
      this.documents.search.services = documentReader(readerProvider,quickModel,this.operations)
    }
    const portraitEnabled = this.execution.userPortrait !== false
      && process.env.FAMILA_USER_PORTRAIT !== '0'
      && this.execution.mode !== 'fast'
      && !this.execution.upstreamBundle
    if (portraitEnabled) {
      const portraitOpts: UserPortraitOptions = typeof this.execution.userPortrait === 'object' ? this.execution.userPortrait : {}
      this.portrait = new UserPortraitManager(this.db, this.modelPool, {
        ...portraitOpts, operations:this.operations,
        hasPoolColumns: !!this.pool,
        onError: message => {
          void this.incidents?.record({
            category: 'background_task',
            scope: 'user_portrait',
            outcome: 'retrying',
            severity: 'warn',
            source: 'user-portrait',
            title: '空闲用户画像整理失败（已进入退避重试）',
            detail: message,
          })
        },
        onSuccess: () => {
          void this.incidents?.markRecoveredByScope('user_portrait', 'user-portrait')
        },
        isIdle: portraitOpts.isIdle ?? (() =>
          this.accepting && !this.childError && !this.stopping
          && this.pending.size === 0 && !this.activeBatch
          && this.state.pendingTurns === 0 && this.state.backgroundTails === 0)
      })
      await this.portrait.initialize()
    }
    if (this.execution.sceneActions || this.isDirectMode()) {
      try {
        let actions: SceneActionsOptions = this.execution.sceneActions ?? {}
        let publicLookup:FastLookupFn|undefined
        const tenant = this.execution.mediaUserId ?? 'yz'
        const root = process.env.FAMILA_MEDIA_ROOT ?? this.execution.mediaRoot ?? (this.execution.databaseStage==='prod'?'/srv/famila/media':resolve(this.options.dataDirectory,'media'))
        const memoryAssets = this.media ? new MemoryAssets(this.db, this.media, resolve(root, 'memories', tenant), tenant === 'yz', this.generatedMedia) : undefined
        if (memoryAssets) await memoryAssets.initialize()
        if (this.pool && process.env.FAMILA_COGNITION !== '0' && memoryAssets) {
          this.cognition = new CognitionStore(this.db, memoryAssets, this.documents?.search.services.embed)
          this.memory = new MemoryOrganizer(
            this.cognition,
            this.modelPool,
            () =>
              this.accepting &&
              !this.stopping &&
              !this.childError &&
              !this.pending.size &&
              !this.activeBatch &&
              !this.state.pendingTurns &&
              !this.state.backgroundTails,
            this.incidents,
            this.operations,
            this.isDirectMode()
          )
          await this.cognition.initialize()
          actions = { ...actions, tools: [...(actions.tools ?? []), ...this.cognition.tools()] }
        }
        if (this.isDirectMode()) {
          this.characterCard = new CharacterCardStore(
            this.db,
            memoryAssets,
            this.execution.storyDefaults ?? defaultOwnerStory
          )
          await this.characterCard.initialize()
        }
        const provider = actions.tools?.find(t => t.name === '搜索公开信息' && t.readOnly)
        if (provider && this.tasks) {
          this.search = new BackgroundSearch(this.db, this.tasks, provider,()=>this.operations.networkPaused)
          await this.search.initialize()
          actions = { ...actions, tools: [...actions.tools!.filter(t => t !== provider), ...this.search.tools()] }
        }
        const executor = this.execution.databaseStage ? codexEndpoint(process.env, this.execution.databaseStage) : undefined
        if (this.execution.backgroundWork && this.tasks) {
          const fastLookup = this.execution.backgroundWork.fastLookup
            ?? createDashScopeFastLookup({
              searchKey: this.execution.backgroundWork.searchKey,
              searchModel: this.execution.backgroundWork.searchModel
            })
          publicLookup = this.operations.lookup(fastLookup,this.execution.backgroundWork.searchModel,'exploration')
          this.work = new BackgroundWorkManager(this.db, this.tasks, {
            tenantId: this.execution.mediaUserId,
            codexEndpoint: executor,
            fastLookup:this.operations.lookup(fastLookup,this.execution.backgroundWork.searchModel,'lookup'),
            networkPaused:()=>this.operations.networkPaused,
            legacyCodexAliases: this.execution.backgroundWork.legacyCodexAliases ?? !!executor
          })
          await this.work.initialize()
          actions = { ...actions, tools: [...(actions.tools ?? []), ...this.work.tools()] }
        } else if (executor && this.tasks && this.execution.databaseStage === 'test' && process.env.NODE_ENV !== 'production') {
          this.codex = new BackgroundCodex(this.db, this.tasks, executor,()=>this.operations.networkPaused)
          await this.codex.initialize()
          actions = { ...actions, tools: [...(actions.tools ?? []), ...this.codex.tools()] }
        }
        if (this.execution.marketWatchlist) {
          const watchlist = new MarketWatchlist(this.db)
          await watchlist.initialize()
          const watchTools = watchlist.tools()
          const existingSets = actions.toolsets ?? []
          if (existingSets.some(ts => ts.name === ASHARE_TOOLSET_NAME)) {
            actions = {
              ...actions,
              toolsets: existingSets.map(ts => ts.name === ASHARE_TOOLSET_NAME ? { ...ts, tools: [...ts.tools, ...watchTools] } : ts)
            }
          } else {
            actions = {
              ...actions,
              toolsets: [
                ...existingSets,
                { name: ASHARE_TOOLSET_NAME, brief: 'A股大盘、行情指标、板块ETF、公告快讯与观察本', keywords: ASHARE_TOOLSET_KEYWORDS, tools: watchTools }
              ]
            }
          }
        }
        if (this.execution.selfPersona && this.execution.mode !== 'fast') {
          this.selfPersona = new SelfPersonaEvolution(this.db, {
            storyId: this.isDirectMode()
              ? undefined
              : this.execution.databaseStage
                ? async () => (await this.workerQuery({ type: 'famila-workbench' })).storyId
                : undefined,
            applyPerspectiveInTransaction: this.isDirectMode()
              ? (q, before, after) => this.characterCard!.updatePerspectiveInTransaction(q, before, after)
              : undefined,
            onPerspectiveCommitted: this.isDirectMode()
              ? after => this.characterCard!.setCachedPerspective(after)
              : undefined,
            getPerspective: this.isDirectMode()
              ? async () => (await this.characterCard!.refreshFromDb()).perspective
              : async () => {
                  const wb = await this.workerQuery({ type: 'famila-workbench' })
                  return String(wb?.setting?.perspective ?? '')
                },
            applyPerspective: this.isDirectMode()
              ? async perspective => {
                  await this.characterCard?.update({ perspective })
                }
              : async perspective => {
                  await this.workerQuery({ type: 'famila-workbench', patch: { perspective } })
                },
            activity: this.activity
          })
          await this.selfPersona.initialize()
          let tools=this.selfPersona.tools()
          if (this.pool && (this.execution.mediaUserId ?? 'yz')==='yz' && process.env.FAMILA_EXPLORATION!=='0') {
            this.exploration=new ExplorationStore(this.db,this.cognition)
            await this.exploration.initialize()
            this.research=new ExplorationResearch(this.db,this.execution.selfAwakening ? publicLookup : undefined,undefined,Date.now,!!this.cognition,this.operations)
            await this.research.initialize()
            tools=this.exploration.tools(tools,topic=>this.research!.latestBrief(topic))
            if(this.research.enabled) tools.push(this.research.tool())
          }
          actions = { ...actions, tools: [...(actions.tools ?? []), ...tools] }
        }
        const isOwner = (this.execution.mediaUserId ?? 'yz') === 'yz'
        if (isOwner) {
          this.remoteDevices = new RemoteDeviceHub(this.db, {
            owner: true,
            postgres: !!this.execution.databaseStage,
            tasks: this.tasks,
            activity: this.activity
          })
          await this.remoteDevices.initialize()
        }
        this.capabilityNotices = new CapabilityNoticeStore(this.db, isOwner, () => {
          const caps = new Set<string>()
          if (this.cognition) caps.add('cognition')
          if (this.imageGen) caps.add('image_gen')
          if (this.stickers) caps.add('stickers')
          if (this.documents) caps.add('documents')
          if (this.exploration) caps.add('exploration')
          if (this.awakening) caps.add('self_awakening')
          if (this.selfPersona) caps.add('self_persona')
          if (this.work) caps.add('background_work')
          if (actions.toolsets?.some(ts => ts.name === TRAVEL_TOOLSET_NAME)) caps.add('travel_planning')
          if (this.remoteDevices) {
            caps.add('remote_screen')
            caps.add('remote_desktop_control')
            caps.add('local_codex')
          }
          return caps
        })
        await this.capabilityNotices.initialize()
        const prevAudit = actions.onAudit
        actions = {
          ...actions,
          allowAwakeningContact: () => !this.operations.contactPaused && !this.operations.paused && this.awakening?.canContactNow() === true
            && Date.now() - this.lastUserActivityAt >= 10 * 60_000,
          restorationNotice: () => this.selfPersona?.restorationNotice() ?? '',
          capabilityNotice: () => this.capabilityNotices!.pendingNotice(),
          acknowledgeCapabilityNotice: ids => this.capabilityNotices!.markSeen(ids),
          attendanceContext: () => this.attendance?.contextLine() ?? Promise.resolve(undefined),
          onAudit: async entry => {
            await prevAudit?.(entry)
            const statusLabel = entry.status === 'completed' ? '成功' : (entry.status === 'unknown' ? '结果未知' : '失败')
            await this.activity?.record({
              kind: 'tool_action',
              summary: `工具「${entry.tool}」${statusLabel}（${entry.durationMs}ms）`,
              detail: entry as unknown as Record<string, unknown>,
              requestId: entry.requestId,
              batchId: this.activeBatch?.id
            })
          }
        }
        const confirmedStops = this.work
          ? this.work.confirmedStops.bind(this.work)
          : this.codex?.confirmedStops.bind(this.codex)
        if (this.tasks && this.generatedMedia && this.execution.imageGen !== false) {
          const isOwner = (this.execution.mediaUserId ?? 'yz') === 'yz'
          const envCfg = this.execution.isolatedSqlite ? undefined : resolveImageGenConfig(process.env, isOwner)
          const explicit = typeof this.execution.imageGen === 'object' ? this.execution.imageGen : undefined
          const mergedCfg: ImageGenConfig | undefined = explicit?.config
            ? (() => {
                const provider = explicit.config.provider ?? envCfg?.provider ?? 'openai'
                const isGemini = provider === 'gemini'
                return {
                  provider,
                  apiKey: explicit.config.apiKey ?? envCfg?.apiKey ?? 'injected',
                  baseURL: explicit.config.baseURL ?? envCfg?.baseURL ?? (isGemini ? DEFAULT_GEMINI_IMAGE_GEN_BASE_URL : DEFAULT_IMAGE_GEN_BASE_URL),
                  model: explicit.config.model ?? envCfg?.model ?? (isGemini ? DEFAULT_GEMINI_IMAGE_GEN_MODEL : DEFAULT_IMAGE_GEN_MODEL),
                  precisionModel: explicit.config.precisionModel ?? envCfg?.precisionModel ?? (isGemini ? DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL : DEFAULT_IMAGE_GEN_PRECISION_MODEL),
                  quality: explicit.config.quality ?? envCfg?.quality ?? 'medium',
                  dailyLimit: explicit.config.dailyLimit ?? envCfg?.dailyLimit ?? 20,
                  headers: explicit.config.headers ?? envCfg?.headers
                }
              })()
            : envCfg
          if (mergedCfg) {
            this.imageGen = new BackgroundImageGenerator({
              config: mergedCfg,
              tasks: this.tasks,
              store: this.generatedMedia,
              media: this.media,
              assets: this.cognition?.assets ?? memoryAssets,
              resolvePersonaAnchor: async (ref) => {
                if (!this.characterCard) return undefined
                try {
                  const { anchor, buffer } = await this.characterCard.readAnchorImage(ref)
                  return { id: anchor.assetId, buffer }
                } catch {
                  return undefined
                }
              },
              operations: this.operations,
              activity: this.activity,
              provider: explicit?.provider
            })
          }
        }
        this.stance = new MindStanceStore(this.db)
        await this.stance.initialize()
        if (this.isDirectMode()) {
          if (!this.modelPool) throw new Error('Direct native RP mode requires a configured model provider pool.')
          this.directEngine = new DirectChatEngine({
            db: this.db,
            postgres: !!this.execution.databaseStage,
            pool: this.modelPool,
            characterCard: this.characterCard!,
            actionsOptions: actions,
            contextBudget: this.contextBudget,
            operations: this.operations,
            media: this.media,
            documents: this.documents,
            stickers: this.stickers,
            cognition: this.cognition,
            exploration: this.exploration,
            research: this.research,
            imageGen: this.imageGen,
            generatedMedia: this.generatedMedia,
            remoteDevices: this.remoteDevices,
            getStancePrompt: () => mindStancePrompt(this.stance!.get()),
            getPortraitPrompt: () => this.portrait?.promptSection(),
            confirmedStops,
            onProgress: (id, stage) => this.recordProgress(id, stage),
            onVisionFallback: () => {
              void this.incidents?.record({
                category: 'model_failover',
                source: 'vision',
                title: '图片转纯文本处理',
                detail: '文本备用通道无法查看画面，已生成有效回复',
                severity: 'warn',
                outcome: 'recovered'
              })
            },
            isOwner
          })
          await this.directEngine.initialize()
          this.recentScenes = (limit = 3) => this.directEngine!.recentEntries(limit)
        } else {
          this.gateway = new SceneGateway(this.options.model ?? {}, this.execution.databaseStage ? this.db : resolve(this.options.dataDirectory, 'hdsi/actions.sqlite'), actions,
            (id, stage) => this.recordProgress(id, stage), confirmedStops, () => mindStancePrompt(this.stance!.get()), this.modelPool,
            () => this.portrait?.promptSection(), async batchId => {
              if (!this.activeBatch || this.activeBatch.id !== batchId) return []
              const ids=this.activeBatch.events.filter(e=>e.type==='user_message').map(e=>e.eventId)
              const parts=await this.media!.parts(ids)
              if(this.stickers || this.cognition){
                const images=await this.media!.images(ids)
                if(images.length) parts.push({type:'text',text:'本轮聊天图片的收藏引用：'+images.map(i=>i.mediaId).join('、')})
                if(this.stickers)parts.push(...await this.stickers.parts(ids))
              }
              return parts
            }, () => { void this.incidents?.record({category:'model_failover',source:'vision',title:'图片转纯文本处理',detail:'文本备用通道无法查看画面，已生成有效回复',severity:'warn',outcome:'recovered'}) },this.media,this.documents,this.stickers,this.cognition,this.contextBudget,this.exploration,this.research,this.operations,this.imageGen)
          workerModel = { ...this.options.model, ...await this.gateway.start() } as typeof workerModel
        }
      } catch (error) { await this.directEngine?.close(); await this.gateway?.close(); await this.release(); throw error }
    } else if (this.modelPool) {
      try {
        this.modelProxy = new ModelPoolProxy(this.modelPool, this.contextBudget,this.operations,this.execution.mode==='fast' && this.modelPool.size===1 && this.modelPool.primaryProvider().kind!=='google')
        workerModel = { ...this.options.model, ...await this.modelProxy.start() } as typeof workerModel
      } catch (error) { await this.modelProxy?.close(); await this.release(); throw error }
    }
    if (this.pool && (this.execution.mediaUserId ?? 'yz') === 'yz' && this.execution.selfAwakening) {
      const awakeCfg = typeof this.execution.selfAwakening === 'object' ? this.execution.selfAwakening : {}
      try {
        this.awakening = new SelfAwakeningScheduler(this.db, {
          enabled: true,
          windowStartHour: awakeCfg.windowStartHour,
          windowEndHour: awakeCfg.windowEndHour,
          dailySlots: this.exploration ? Number(process.env.FAMILA_EXPLORE_SLOTS ?? 3) : 1,
          contactDays: Number(process.env.FAMILA_CONTACT_DAYS ?? 7),
          allowContact: process.env.FAMILA_AWAKE_CONTACT !== '0',
          canThink: async () => !this.operations.paused && (!this.research || this.research.canThink()),
          isBusyOrRecentUser: () =>
            !this.accepting || !!this.childError || this.stopping
            || this.pending.size > 0 || !!this.activeBatch
            || this.state.pendingTurns > 0 || this.state.backgroundTails > 0
            || (this.lastUserActivityAt > 0 && Date.now() - this.lastUserActivityAt < 10 * 60_000),
          publishEvent: async (ev, query) => {
            await this.pool!.enqueueInTransaction(query, [ev], Date.now())
          },
          onQueued: id => {
            this.pending.add(eventStorageId(id))
            this.scheduleBatch(0)
          },
          pickSeedTopic: async () => {
            const seed=await this.exploration?.seed()
            if(seed && Math.random()<0.8) return seed
            const thoughts = this.exploration ? [] : await this.selfPersona?.pendingThoughts() ?? []
            const recent = this.isDirectMode() ? [] : (await this.recentScenes?.(6) ?? [])
            const options = [
              ...(this.exploration ? ['回顾近期兴趣和经历，有哪些看法改变了？可以总结或放下，不必修改自己。'] : []),
              ...(await this.cognition?.questions() ?? []),
              ...thoughts.map(item => '还想弄清的事「' + item.topic + '」' + item.thought),
              ...recent.slice(0, 3).map(item => '曾经的一幕「' + item.content.slice(0, 100) + '」'),
              '顺着此刻自己的兴趣自由联想，也可以放下已有话题。'
            ]
            return options[Math.floor(Math.random() * options.length)]
          },
          activity: this.activity
        })
        await this.awakening.initialize()
      } catch (error) {
        await this.directEngine?.close()
      await this.gateway?.close()
        await this.modelProxy?.close()
        await this.release()
        throw error
      }
    }
    if (this.isDirectMode()) {
      this.state = { pendingTurns: 0, backgroundTails: 0, ready: true }
      await this.db.run("UPDATE inbox SET status='completed' WHERE status='delivered'")
      if (this.pool) {
        for (const id of await this.pool.pendingIds()) this.pending.add(id)
        this.scheduleBatch(0)
      }
      this.search?.start()
      this.work?.start()
      this.research?.start()
      this.codex?.start()
      this.portrait?.start()
      await this.memory?.start()
      if (this.awakening) {
        const [last] = await this.db.all("SELECT max(created) AS latest FROM inbox WHERE kind='user_message'")
        this.lastUserActivityAt = Number(last?.latest ?? 0)
        this.awakening.start()
      }
      return this
    }
    const diagnostics = this.execution.evaluation && !!this.execution.onDiagnostic
    const workerEnv = { ...process.env }
    delete workerEnv.CLOUDFLARE_API_TOKEN
    delete workerEnv.FAMILA_OPENAI_API_KEY
    delete workerEnv.OPENAI_API_KEY
    delete workerEnv.FAMILA_GEMINI_IMAGE_API_KEY
    const worker = fork(resolve(__dirname, 'worker.js'), [], { stdio: ['ignore', diagnostics ? 'pipe' : 'ignore', 'pipe', 'ipc'],
      env: { ...workerEnv, HDSI_DESKTOP_BRIDGE: '1' } })
    this.child = worker
    // Upstream diagnostics may contain model material. Do not relay them to HTTP consumers.
    const diagnostic = (data: Buffer) => {
      const secrets = new Set<string>()
      for (const secret of [
        this.options.model?.modelKey,
        workerModel?.modelKey,
        ...resolvedProviders.map(p => p.apiKey),
        ...resolvedProviders.flatMap(p => Object.values(p.headers ?? {}))
      ]) {
        if (secret) secrets.add(secret)
      }
      if (this.execution.evaluation && this.execution.onDiagnostic) {
        let text = data.toString()
        for (const secret of secrets) text = text.split(secret).join('[redacted]')
        try { this.execution.onDiagnostic(text) } catch {}
      }
    }
    worker.stderr?.on('data', diagnostic)
    worker.stdout?.on('data', diagnostic)
    worker.on('message', (message: any) => {
      if (message.type === 'famila-batch-result' && this.activeBatch?.id === message.batchId) {
        this.lastReceipt = { batchId: message.batchId, dispatchedAt: this.dispatchedAt,
          sentAt: message.sentAt, receivedAt: Date.now(), handlingAt: null, settledAt: null }
      }
      this.messageQueue = this.messageQueue.then(() => this.onMessage(message)).catch(error => this.fail(error))
    })
    worker.on('error', error => this.fail(error))
    worker.on('exit', () => { if (!this.stopping) this.fail(new Error('HDSI worker exited; persisted requests can recover on restart.')) })
    try {
      const delivered = await this.db.all(`SELECT i.id, i.text, ${this.pool ? 'i.batch_id,' : ''} o.content, o.created FROM outbox o
        JOIN inbox i ON i.id=o.inbox_id ORDER BY o.created,o.rowid`)
      const { sceneActions, backgroundWork, onDiagnostic, modelPool: _modelPool, sharedModelPool: _sharedPool, userPortrait: _userPortrait, selfPersona: _selfPersona, selfAwakening: _selfAwakening, imageGen: _imageGen, ...workerExecution } = this.execution
      worker.send({ type: 'famila-start', dataDirectory: resolve(this.options.dataDirectory, 'hdsi'), model: workerModel, delivered,
        execution: { ...workerExecution, sceneActionsEnabled: !!sceneActions, eventBatching: !!this.pool } })
      const started = Date.now()
      const startupLimit = this.execution.databaseStage === 'test'
        && process.env.NODE_ENV !== 'production'
        && process.env.FAMILA_TEST_PG_SLOW_LINK === '1' ? 180000 : 20000
      while (!this.state.ready) {
        if (this.childError) throw this.childError
        if (Date.now() - started > startupLimit) throw new Error('HDSI worker start timeout.')
        await delay(20)
      }
      await this.db.run("UPDATE inbox SET status='completed' WHERE status='delivered'")
      if (this.pool) {
        for (const id of await this.pool.pendingIds()) this.pending.add(id)
        this.scheduleBatch(0)
      } else {
        for (const row of await this.db.all("SELECT * FROM inbox WHERE status IN ('queued','processing') ORDER BY created,rowid")) { this.pending.add(row.id); await this.submit(row, true) }
      }
      this.search?.start()
      this.work?.start()
      this.research?.start()
      this.codex?.start()
      this.portrait?.start()
      await this.memory?.start()
      if (this.awakening) {
        const [last] = await this.db.all("SELECT max(created) AS latest FROM inbox WHERE kind='user_message'")
        this.lastUserActivityAt = Number(last?.latest ?? 0)
        this.awakening.start()
      }
      return this
    } catch (error) { this.stopping = true; worker.kill(); await this.memory?.close(); await this.awakening?.close(); await this.research?.close(); await this.portrait?.close(); await this.gateway?.close(); await this.modelProxy?.close(); await this.release(); throw error }
  }

  getModelPool(): ModelProviderPool | undefined {
    return this.modelPool
  }

  getStatus() {
    return { engine: 'hdsi', executionMode: this.execution.mode ?? 'native', sceneActionsEnabled: !!this.execution.sceneActions, accepting: this.accepting && !this.childError,
      database: this.databaseFailed?'unavailable':'connected',
      pendingRequests: this.pending.size,
      modelPool: this.modelPool?.getStatus(),
      incidents: this.incidents?.getSummary(),
      eventPool: this.pool ? { phase: this.activeBatch ? 'processing' : this.pending.size ? 'collecting' : 'idle',
        lastReceipt: this.lastReceipt ? { ...this.lastReceipt } : null,
        activeBatchId: this.activeBatch?.id ?? null, progress: this.progress ? { ...this.progress } : null, windowMs: this.pool.windowMs } : undefined,
      ...this.state }
  }

  async dashboardMetrics(identity: import('../agentRuntime').RuntimeIdentity) {
    if (!this.pool || identity.userId !== (this.execution.mediaUserId ?? 'yz')) {
      throw Object.assign(Error('Dashboard unavailable'), { statusCode: 503 })
    }
    const owner = identity.role === 'owner' && identity.userId === 'yz'
    return dashboardMetrics(this.db, !!this.cognition, owner ? this.operations.dailyCny : undefined)
  }

  async listIncidents(limit = 30) {
    const incidents = this.incidents ? await this.incidents.list(limit) : []
    return { summary: this.incidents?.getSummary() ?? null, incidents }
  }

  async acknowledgeIncidents() {
    return this.incidents ? this.incidents.acknowledgeAll() : { acknowledged: 0 }
  }

  async resolveFailedUserMessage(clientId: string, resolution: 'superseded' | 'dismissed') {
    const cleanId = String(clientId ?? '').trim()
    if (!cleanId || cleanId.length > 128) throw Object.assign(new Error('Invalid message id.'), { statusCode: 400 })
    if (resolution !== 'superseded' && resolution !== 'dismissed') {
      throw Object.assign(new Error('Invalid resolution.'), { statusCode: 400 })
    }
    const res = await this.db.run(
      `UPDATE inbox SET status=? WHERE client_id=? AND status='failed'${this.pool ? " AND kind='user_message'" : ''}`,
      resolution,
      cleanId
    )
    return { updated: Number(res?.changes ?? 0) > 0 }
  }

  sendMessage(input: { text: string; requestId?: string }, emit?: (chunk: StreamChunk) => void): Promise<void> {
    this.lastUserActivityAt = Date.now()
    this.portrait?.noteUserActivity()
    if (this.pool) return this.sendEvent({ id: input.requestId?.trim() || randomUUID(), type: 'user_message', source: 'user', payload: { text: input.text } }, emit)
    if (!this.accepting || this.childError) return Promise.reject(this.childError ?? new Error('HDSI is draining.'))
    if (!input.text.trim() || input.text.length > 64000) return Promise.reject(new Error('Invalid message.'))
    const clientId = input.requestId?.trim() || randomUUID()
    if (clientId.length > 128) return Promise.reject(new Error('Invalid requestId.'))
    const id = `famila-${hash(clientId).slice(0, 40)}`
    return new Promise<void>((resolve, reject) => {
      const admit = async () => {
        if (this.childError) throw this.childError
        let [row] = await this.db.all('SELECT * FROM inbox WHERE id=?', id)
        if (row && row.text !== input.text) throw new Error('requestId already belongs to different content.')
        if (!row) {
          if (this.getStatus().pendingRequests >= 64) return Promise.reject(new Error('HDSI input queue is full.'))
          await this.db.run("INSERT INTO inbox (id,client_id,text,status,created) VALUES (?,?,?,'queued',?)", id, clientId, input.text, Date.now())
          this.pending.add(id)
          row = { id, client_id: clientId, text: input.text, status: 'queued' }
        }

        const set = this.subscribers.get(id) ?? new Set<Subscriber>()
        set.add({ emit, resolve, reject })
        this.subscribers.set(id, set)
        if (row.status === 'completed') await this.finish(id)
        else if (row.status === 'failed') this.failRequest(id, new Error('Previous HDSI request failed. Use a new requestId to retry.'))
        else {
          try { await this.submit(row, false) } catch (error) { this.failRequest(id, error as Error) }
        }
      }
      this.messageQueue = this.messageQueue.then(admit).catch(reject)
    })
  }

  sendEvent(event: EventInput, emit?: (chunk: StreamChunk) => void): Promise<void> {
    return this.admitEvents([event], emit)
  }

  sendEvents(events: EventInput[]): Promise<void> { return this.admitEvents(events) }
  publishEvents(events: EventInput[]): Promise<void> { return this.admitEvents(events, undefined, false) }

  private async enqueueEvents(events: EventInput[]) {
    if (!events.some(e => e.type === 'user_message' && e.payload && typeof e.payload === 'object' && ('attachments' in e.payload || 'stickerId' in e.payload))) {
      return this.pool!.enqueue(events)
    }
    if (!this.media || (!this.gateway && !this.directEngine)) throw mediaError(503,'当前运行模式不支持图片')
    return this.db.transaction(async query => {
      const clean: EventInput[] = []
      for (const event of events) {
        const payload = event.payload as { stickerId?:string; text?: string; attachments?: Array<{mediaId: string}> }
        if(event.type==='user_message' && payload && typeof payload==='object' && 'stickerId' in payload){
          if(!this.stickers)throw mediaError(403,'当前身份不能使用表情包')
          if(payload.attachments)throw mediaError(400,'请单独发送表情包')
          await this.stickers.receive(query,event.id.trim(),payload.stickerId!)
          clean.push({...event,payload:{text:payload.text?.trim() || '[表情包]'}})
          continue
        }
        if (event.type !== 'user_message' || !payload?.attachments) { clean.push(event); continue }
        if (!Array.isArray(payload.attachments)) throw mediaError(400,'图片列表无效')
        await this.media!.bind(query,event.id.trim(),payload.attachments.map(a=>a?.mediaId))
        clean.push({...event,payload:{text:payload.text?.trim() || '[发来 '+payload.attachments.length+' 张图片]'}})
      }
      return this.pool!.enqueueInTransaction(query, clean, Date.now())
    })
  }

  private admitEvents(events: EventInput[], emit?: (chunk: StreamChunk) => void, waitForScene = true): Promise<void> {
    if (!this.pool) return Promise.reject(new Error('Event batches require native HDSI.'))
    if (!this.accepting || this.childError) return Promise.reject(this.childError ?? new Error('HDSI is draining.'))
    if (events.some(event => event.source?.trim() === 'self_awakening')) {
      return Promise.reject(Object.assign(new Error('Reserved internal awakening source.'), { statusCode: 400 }))
    }
    if (events.some(event => event.type === 'user_message')) {
      this.lastUserActivityAt = Date.now()
      this.memory?.interrupt()
      this.portrait?.noteUserActivity()
    }
    return new Promise<void>((resolve, reject) => {
      const admit = async () => {
        if (this.childError) throw this.childError
        const stored = await this.enqueueEvents(events)
        let remaining = new Set(stored.map(e => e.id)).size
        const complete = () => { if (--remaining === 0) resolve() }
        for (const row of [...new Map(stored.map(e => [e.id, e])).values()]) {
          if (waitForScene) {
            const listeners = this.subscribers.get(row.id) ?? new Set<Subscriber>()
            listeners.add({ emit, resolve: complete, reject })
            this.subscribers.set(row.id, listeners)
          }
          if (row.status === 'completed') await this.finish(row.id)
          else if (row.status === 'failed') {
            if (!waitForScene) throw new Error('Previous event group failed. Use a new event id.')
            this.failRequest(row.id, new Error('Previous event group failed. Use a new event id.'))
          }
          else this.pending.add(row.id)
        }
        this.scheduleBatch(0)
        if (!waitForScene) resolve()
      }
      this.messageQueue = this.messageQueue.then(admit).catch(reject)
    })
  }

  private scheduleBatch(delay: number) {
    if (!this.pool || this.activeBatch || this.stopping || this.childError) return
    if (this.batchTimer) clearTimeout(this.batchTimer)
    this.batchTimer = setTimeout(() => {
      this.batchTimer = undefined
      this.messageQueue = this.messageQueue.then(async () => {
        if (this.activeBatch || this.stopping || this.childError) return
        const next = await this.pool!.next()
        if (next.delay !== undefined) { this.scheduleBatch(next.delay); return }
        if (!next.batch) return
        this.dispatchedAt = Date.now()
        this.activeBatch = next.batch
        this.recordProgress(next.batch.id, 'dispatching')
        if (this.directEngine) {
          void this.runDirectBatch(next.batch)
        } else {
          this.child?.send({ type: 'famila-event-batch', batch: next.batch })
        }
      }).catch(error => this.fail(error))
    }, delay)
  }

  private async runDirectBatch(batch: EventBatch) {
    this.state.pendingTurns++
    let errorMsg: string | undefined
    let result: import('./directChatEngine').DirectBatchResult | undefined
    const eventIds = batch.events.map(e => e.eventId)
    const mixed = batch.events.some(e => e.source !== 'self_awakening')
    const sources = [...new Set(batch.events.map(e => e.source))]
    try {
      result = await this.directEngine!.runBatch(batch, async (query, committed) => {
        const replied = committed.bubbles.length > 0
        const preview = committed.silent ? committed.reflection : committed.bubbles.join(' / ')
        await this.activity?.record(
          {
            kind: 'scene_commit',
            summary: (replied ? '回复 ' + committed.bubbles.length + ' 条' : '静默') + ' · ' + preview.slice(0, 70),
            detail: {
              batchId: batch.id,
              sources,
              eventIds,
              dialogueEntryId: committed.dialogueEntryId,
              replied,
              replyCount: committed.bubbles.length,
              replies: committed.bubbles
            },
            requestId: eventIds[0],
            batchId: batch.id
          },
          query
        )
        await this.awakening?.completeByEventIds(
          eventIds,
          {
            scriptEntryId: committed.dialogueEntryId,
            replied: !mixed && replied,
            scriptPreview: preview,
            batchId: batch.id,
            mixed
          },
          query
        )
        await this.pool!.settleInTransaction(query, batch)
      })
    } catch (error) {
      errorMsg = (error as Error)?.message?.slice(0, 240) || '直接对话处理失败'
    } finally {
      this.state.pendingTurns = Math.max(0, this.state.pendingTurns - 1)
    }

    const sentAt = Date.now()
    this.messageQueue = this.messageQueue
      .then(async () => {
        if (!this.activeBatch || this.activeBatch.id !== batch.id) return
        this.lastReceipt = {
          batchId: batch.id,
          dispatchedAt: this.dispatchedAt,
          sentAt,
          receivedAt: Date.now(),
          handlingAt: Date.now(),
          settledAt: null
        }
        this.recordProgress(batch.id, 'settling')

        const nonUserOnly =
          batch.events.length > 0 &&
          batch.events.every(e => e.type !== 'user_message') &&
          batch.events.some(e => e.source !== 'self_awakening')
        const retryableReceipts = batch.events.filter(
          e => e.type !== 'user_message' && e.source !== 'self_awakening' && (e.receiptRetries ?? 0) < 2
        )
        const retryKey = nonUserOnly ? batch.events.map(e => e.id).sort().join(',') : ''
        let nextDelay = 0
        let partialRetriedIds: Set<string> | undefined

        if (errorMsg && nonUserOnly) {
          const attempts = Math.max(...batch.events.map(e => e.receiptRetries ?? 0))
          if (attempts < 2) {
            nextDelay = attempts === 0 ? 5000 : 25000
            await this.pool!.requeueBatch(batch, errorMsg)
            this.lastReceipt.settledAt = Date.now()
            for (const event of batch.events) this.pending.add(event.id)
            void this.incidents?.record({
              category: 'subagent_receipt_retry',
              scope: 'subagent_receipt',
              outcome: 'retrying',
              severity: 'warn',
              source: 'event-batch',
              title: `后台任务回执消化失败，将在 ${Math.round(nextDelay / 1000)} 秒后第 ${attempts + 1} 次重试`,
              detail: errorMsg,
              relatedId: retryKey
            })
            this.progress = undefined
            this.activeBatch = undefined
            this.scheduleBatch(nextDelay)
            return
          }
          void this.incidents?.record({
            category: 'subagent_failure',
            scope: 'subagent_receipt',
            outcome: 'failed',
            severity: 'error',
            source: 'event-batch',
            title: '后台任务回执多次消化失败',
            detail: `主心智未能读取后台成果（${errorMsg.slice(0, 120)}）`,
            relatedId: retryKey
          })
        } else if (errorMsg) {
          const activeProvider = this.modelPool
            ?.getStatus()
            .providers.find(p => p.id === this.modelPool?.getStatus().activeProviderId)
          void this.incidents?.record({
            category: 'mind_failure',
            scope: 'primary_model',
            outcome: 'failed',
            severity: 'error',
            source: 'direct-chat',
            title: '主心智处理消息失败（未能回复）',
            detail: errorMsg,
            providerFrom: activeProvider?.id ?? null,
            modelFrom: activeProvider?.model ?? null,
            relatedId: batch.id
          })
          // If a mixed batch failed, requeue eligible non-user receipts so background deliverables retry independently.
          if (retryableReceipts.length > 0) {
            const attempts = Math.max(...retryableReceipts.map(e => e.receiptRetries ?? 0))
            nextDelay = attempts === 0 ? 5000 : 25000
            partialRetriedIds = new Set(retryableReceipts.map(e => e.id))
            for (const event of retryableReceipts) this.pending.add(event.id)
          }
        } else if (retryKey) {
          const hadRetry = batch.events.some(e => e.receiptRetries)
          if (hadRetry) void this.incidents?.markRecoveredByRelated(retryKey, 'subagent_receipt')
          else this.incidents?.noteScopeSuccess('subagent_receipt')
        }

        // Only run error settlement separately (successful batches already settled atomically inside runBatch).
        if (errorMsg) {
          const logError = async (query: import('./hdsiDatabase').Query) => {
            await this.activity?.record(
              {
                kind: 'scene_commit',
                summary: '本轮失败 · ' + errorMsg,
                detail: { batchId: batch.id, sources, eventIds, replied: false, error: errorMsg, replyCount: 0, replies: [] },
                requestId: eventIds[0],
                batchId: batch.id
              },
              query
            )
            await this.awakening?.completeByEventIds(
              eventIds,
              { scriptEntryId: null, replied: false, scriptPreview: '', batchId: batch.id, error: errorMsg, mixed },
              query
            )
          }
          if (partialRetriedIds && partialRetriedIds.size > 0) {
            await this.pool!.settlePartialRetry(batch, errorMsg, partialRetriedIds, logError)
          } else {
            await this.pool!.settle(batch, errorMsg, logError)
          }
        }

        if (result && result.bubbles.length > 0) this.wakeDeliveryReaders()
        this.lastReceipt.settledAt = Date.now()
        for (const event of batch.events) {
          if (partialRetriedIds?.has(event.id)) continue
          if (errorMsg) this.failRequest(event.id, new Error(errorMsg))
          else await this.finish(event.id)
        }
        this.progress = undefined
        this.activeBatch = undefined
        this.scheduleBatch(nextDelay)
      })
      .catch(error => this.fail(error))
  }

  private async submit(row: Row, recovering: boolean) {
    if (this.sent.has(row.id)) return
    await this.db.run("UPDATE inbox SET status='processing' WHERE id=?", row.id)
    this.sent.add(row.id)
    this.state.pendingTurns++
    this.child?.send({ type: 'famila-inbound', recovering, id: row.id, text: row.text })
  }

  private async onMessage(frame: any): Promise<void> {
    if (frame.type === 'famila-batch-progress') {
      this.recordProgress(frame.batchId, frame.stage)
      return
    }
    if (frame.type === 'famila-batch-result') {
      const batch = this.activeBatch
      if (!batch || batch.id !== frame.batchId) throw new Error('Unexpected event batch acknowledgement.')
      const receipt = this.lastReceipt!
      receipt.handlingAt = Date.now()
      this.recordProgress(batch.id, 'settling')
      // Retrying a new batch can repeat a write made during the failed awakening.
      const nonUserOnly = batch.events.length > 0 && batch.events.every(e => e.type !== 'user_message')
        && batch.events.some(e => e.source !== 'self_awakening')
      const retryKey = nonUserOnly ? batch.events.map(e => e.id).sort().join(',') : ''
      let nextDelay = 0

      if (frame.error && nonUserOnly) {
        const attempts = Math.max(...batch.events.map(e=>e.receiptRetries??0))
        if (attempts < 2) {
          nextDelay = attempts === 0 ? 5000 : 25000
          await this.pool!.requeueBatch(batch, frame.error)
          receipt.settledAt = Date.now()
          for (const event of batch.events) this.pending.add(event.id)
          void this.incidents?.record({
            category: 'subagent_receipt_retry',
            scope: 'subagent_receipt',
            outcome: 'retrying',
            severity: 'warn',
            source: 'event-batch',
            title: `后台任务回执消化失败，将在 ${Math.round(nextDelay / 1000)} 秒后第 ${attempts + 1} 次重试`,
            detail: String(frame.error),
            relatedId: retryKey,
          })
          this.progress = undefined
          this.activeBatch = undefined
          this.scheduleBatch(nextDelay)
          return
        }
        void this.incidents?.record({
          category: 'subagent_failure',
          scope: 'subagent_receipt',
          outcome: 'failed',
          severity: 'error',
          source: 'event-batch',
          title: '后台任务回执多次消化失败',
          detail: `主心智未能读取后台成果（${String(frame.error).slice(0, 120)}），可在后台任务面板查看摘要或点击「让 Famila 读取」。`,
          relatedId: retryKey,
        })
      } else if (frame.error) {
        const activeProvider = this.modelPool?.getStatus().providers.find(p => p.id === this.modelPool?.getStatus().activeProviderId)
        void this.incidents?.record({
          category: 'mind_failure',
          scope: 'primary_model',
          outcome: 'failed',
          severity: 'error',
          source: 'scene-gateway',
          title: '主心智处理消息失败（未能回复）',
          detail: String(frame.error),
          providerFrom: activeProvider?.id ?? null,
          modelFrom: activeProvider?.model ?? null,
          relatedId: batch.id,
        })
      } else if (retryKey) {
        const hadRetry = batch.events.some(e=>e.receiptRetries)
        if (hadRetry) {
          void this.incidents?.markRecoveredByRelated(retryKey, 'subagent_receipt')
        } else {
          this.incidents?.noteScopeSuccess('subagent_receipt')
        }
      }

      const eventIds = batch.events.map(e => e.eventId)
      const mixed = batch.events.some(e => e.source !== 'self_awakening')
      await this.pool!.settle(batch, frame.error, async query => {
        const outboxRows = (await query('SELECT content FROM outbox WHERE batch_id=? ORDER BY rowid', batch.id)).rows
        const replied = outboxRows.length > 0
        const scriptEntryId = frame.scriptEntryId ?? null
        const scriptContent = String(frame.scriptContent ?? '')
        const sources = [...new Set(batch.events.map(e => e.source))]
        await this.activity?.record({
          kind: 'scene_commit',
          summary: frame.error ? '本幕失败 · ' + frame.error :
            '剧目 #' + scriptEntryId + (replied ? ' · 回复 ' + outboxRows.length + ' 条' : ' · 静默') + ' · ' + scriptContent.slice(0, 70),
          detail: { batchId: batch.id, sources, eventIds, scriptEntryId, scriptContent, replied,
            modelRequests: this.sceneModelRequests, retries: Object.fromEntries(this.sceneRetries),
            error: frame.error, replyCount: outboxRows.length, replies: outboxRows.map(row => row.content) },
          requestId: eventIds[0], batchId: batch.id
        }, query)
        await this.awakening?.completeByEventIds(eventIds, {
          scriptEntryId, replied: !mixed && replied, scriptPreview: scriptContent,
          batchId: batch.id, error: frame.error, mixed
        }, query)
      })
      receipt.settledAt = Date.now()
      for (const event of batch.events) {
        if (frame.error) this.failRequest(event.id, new Error(frame.error))
        else await this.finish(event.id)
      }
      this.progress = undefined
      this.activeBatch = undefined
      this.scheduleBatch(nextDelay)
      return
    }
    if (frame.type === 'famila-evaluation-result') {
      const pending = this.inspections.get(frame.id)
      this.inspections.delete(frame.id)
      if (frame.error) pending?.reject(new Error(frame.error))
      else pending?.resolve(frame.value)
      return
    }
    if (frame.type === 'famila-drained') { this.drainResolved?.(); return }
    if (frame.type === 'famila-status') { this.state = frame.state; return }
    if (frame.type === 'famila-visible-committed') {
      await this.db.run("UPDATE inbox SET status='completed' WHERE id=? AND status='delivered'", frame.id)
      await this.finish(frame.id)
      return
    }
    if (frame.type === 'famila-fatal') { this.fail(new Error('HDSI worker initialization failed.')); return }
    if (frame.type === 'famila-settled') {
      for (const id of frame.ids as string[]) {
        await this.db.run("UPDATE inbox SET status='completed' WHERE id=? AND status IN ('processing','delivered')", id)
        await this.finish(id)
      }
      return
    }
    if (frame.type !== 'hdsi-desktop') return
    if (frame.event === 'inbound-result' && !frame.payload.accepted) {
      await this.db.run("UPDATE inbox SET status='failed' WHERE id=?", frame.payload.requestId)
      this.failRequest(frame.payload.requestId, new Error('HDSI did not accept the request.'))
    }
    if (frame.event !== 'delivery') return
    const delivery = frame.payload
    const id = delivery.traceId
    const key = delivery.intentKey || `${id}:${hash(delivery.content)}`
    // Separator is transport markup, rendered as a line break without rewriting words.
    const content = String(delivery.content).replace(/<sep\s*\/?>/g, '\n')
    const inserted = await this.db.transaction(async query => {
      const batchId = delivery.batchId ?? (delivery.processingId?.startsWith('event-batch-') ? delivery.processingId
        : this.activeBatch && this.activeBatch.anchorId === id ? this.activeBatch.id : null)
      // Recheck persisted policy at the final outbox boundary, including recovered deliveries.
      if(this.pool && (this.operations.contactPaused||this.operations.paused) && (batchId||id)){
        const origins=batchId?(await query('SELECT source FROM inbox WHERE batch_id=?',batchId)).rows
          :(await query('SELECT source FROM inbox WHERE id=?',id)).rows
        if(origins.length&&origins.every(e=>e.source==='self_awakening')) return 0
      }
      const deliveryMeta = this.gateway?.getDeliveryMeta(batchId)
      const metaJson = deliveryMeta ? JSON.stringify(deliveryMeta) : null
      const result = this.pool
        ? await query('INSERT INTO outbox (key,inbox_id,content,created,batch_id,meta) VALUES (?,?,?,?,?,?) ON CONFLICT(key) DO NOTHING', key, id ?? null, content, Date.now(), batchId, metaJson)
        : await query('INSERT INTO outbox (key,inbox_id,content,created) VALUES (?,?,?,?) ON CONFLICT(key) DO NOTHING', key, id ?? null, content, Date.now())
      if (result.changes && batchId) await this.exploration?.delivered(query,batchId,content)
      if (result.changes && batchId) {
        const documents = this.documents ? await this.documents.bind(query, batchId, content, key) : []
        const sticker=await this.stickers?.bind(query,batchId,content,key)
        const images = await this.generatedMedia?.bind(query, batchId, content, key) ?? []
        if (documents.length || sticker || images.length) await query('UPDATE outbox SET meta=? WHERE key=?', JSON.stringify({ ...deliveryMeta, ...(documents.length?{documents}:{}), ...(sticker?{sticker}:{}), ...(images.length?{images}:{}) }), key)
      }
      if (id) await query("UPDATE inbox SET status=CASE WHEN status='completed' THEN status ELSE 'delivered' END WHERE id=?", id)
      return result.changes
    })
    if (inserted) this.wakeDeliveryReaders()
    this.child?.send({ type: 'hdsi-desktop', command: 'delivery-result', value: {
      deliveryId: delivery.deliveryId, status: 'sent', messageIds: [`famila-outbox-${hash(key)}`]
    } })
    // Wait for the native first-reply boundary before completing HTTP streams.
  }

  private wakeDeliveryReaders() {
    this.deliveryVersion++
    for (const wake of this.deliveryWaiters) wake()
  }

  async *deliveries(after: number | undefined, signal: AbortSignal): AsyncIterable<DeliveredBubble> {
    if (signal.aborted || this.stopping || this.childError) return
    let cursor: number = after ?? (await this.db.all('SELECT coalesce(max(rowid),0) AS id FROM outbox'))[0].id
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Invalid delivery cursor.')
    const read = `SELECT o.rowid AS cursor, i.client_id AS "requestId", o.content, o.created
      ${this.pool ? ', o.batch_id AS "batchId", o.meta AS "rawMeta"' : ''} FROM outbox o LEFT JOIN inbox i ON i.id=o.inbox_id WHERE o.rowid>? ORDER BY o.rowid LIMIT 64`
    while (!signal.aborted && !this.stopping && !this.childError) {
      const version = this.deliveryVersion
      const rows = await this.db.all(read, cursor) as Array<DeliveredBubble & { rawMeta?: string | null }>
      for (const row of rows) {
        if (this.pool && row.batchId) {
          row.eventIds = (await this.db.all('SELECT client_id FROM inbox WHERE batch_id=? ORDER BY created,rowid', row.batchId)).map(e => e.client_id)
        }
        if (row.rawMeta) {
          try { row.meta = JSON.parse(row.rawMeta) } catch {}
        }
        delete row.rawMeta
        if (this.characterCard) {
          row.avatarUpdatedAt = this.characterCard.get().avatarUpdatedAt || 0
        }
        if (signal.aborted || this.stopping || this.childError) return
        cursor = row.cursor
        yield row
      }
      if (rows.length || this.deliveryVersion !== version || signal.aborted || this.stopping || this.childError) continue
      // Register before yielding control after the empty read.
      await new Promise<void>(resolve => {
        const wake = () => {
          signal.removeEventListener('abort', wake)
          this.deliveryWaiters.delete(wake)
          resolve()
        }
        this.deliveryWaiters.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
  }

  private async finish(id: string) {
    this.sent.delete(id)
    const replies = this.pool
      ? await this.db.all('SELECT content FROM outbox WHERE inbox_id=? OR batch_id=(SELECT batch_id FROM inbox WHERE id=?) ORDER BY created,rowid', id, id)
      : await this.db.all('SELECT content FROM outbox WHERE inbox_id=? ORDER BY created,rowid', id)
    const content = replies.map((r: any) => r.content).join('\n')
    this.pending.delete(id)
    const listeners = this.subscribers.get(id)
    this.subscribers.delete(id)
    for (const subscriber of listeners ?? []) {
      try { if (content) subscriber.emit?.({ type: 'text_delta', content }); subscriber.emit?.({ type: 'done', fullContent: content ? [{ type: 'text', text: content }] : [] }) } catch {}
      subscriber.resolve()
    }
  }
  private failRequest(id: string, error: Error) {
    this.sent.delete(id)
    this.pending.delete(id)
    for (const subscriber of this.subscribers.get(id) ?? []) subscriber.reject(error)
    this.subscribers.delete(id)
  }
  onFatal(listener: (error: Error) => void) {
    this.fatalListeners.add(listener)
    if (this.childError && !this.stopping) queueMicrotask(() => { if (this.fatalListeners.has(listener)) listener(this.childError!) })
    return () => { this.fatalListeners.delete(listener) }
  }
  private fail(error: Error) {
    const first = !this.childError
    if (first) this.childError = error
    this.wakeDeliveryReaders()
    this.accepting = false
    this.drainResolved?.()
    for (const id of this.subscribers.keys()) this.failRequest(id, error)
    for (const pending of this.inspections.values()) pending.reject(error)
    this.inspections.clear()
    if (!this.stopping && !this.fatalNotified) {
      this.fatalNotified = true
      for (const listener of [...this.fatalListeners]) {
        try { listener(this.childError!) } catch {}
      }
    }
  }
  async evaluate(command: 'snapshot' | 'compact' | 'restrict-context'): Promise<any> {
    if (!this.execution.evaluation) throw new Error('Evaluation access is disabled.')
    if (this.isDirectMode()) throw new Error('Legacy HDSI worker evaluation is unavailable in direct mode.')
    return this.workerQuery({ type: 'famila-evaluation', command })
  }
  async observeTestPage(requestId: string, observation: string) {
    if (!this.execution.evaluation || this.execution.databaseStage !== 'test' || this.execution.isolatedSqlite || process.env.NODE_ENV === 'production') {
      throw new Error('Requires local evaluation against famila_test.')
    }
    if (this.pool) {
      const eventId = 'page-' + hash(requestId + ':' + observation).slice(0, 40)
      await this.sendEvent({ id: eventId, type: 'tool_result',
        source: 'page-observation', payload: { observation }, correlationId: requestId })
      const rows = await this.db.all('SELECT count(*) AS n FROM outbox WHERE batch_id=(SELECT batch_id FROM inbox WHERE id=?)', eventStorageId(eventId))
      return { outgoing: Number(rows[0].n) }
    }
    return this.workerQuery({ type: 'famila-evaluation', command: 'page-observation',
      sourceId: 'famila-' + hash(requestId).slice(0, 40), observation })
  }
  async workbench(patch?: Record<string, string>) {
    let storyPatch = patch
    if (patch && Object.hasOwn(patch, 'mindStance')) {
      if (!this.stance) {
        this.stance = new MindStanceStore(this.db)
        await this.stance.initialize()
      }
      await this.stance.set(patch.mindStance)
      const { mindStance: _stance, ...rest } = patch
      storyPatch = Object.keys(rest).length ? rest : undefined
    }
    let snapshot: Record<string, unknown>
    if (this.isDirectMode() && this.characterCard) {
      let mappedPatch: Record<string, string> | undefined
      if (storyPatch) {
        mappedPatch = {}
        if ('name' in storyPatch) mappedPatch.characterName = storyPatch.name
        if ('characterName' in storyPatch) mappedPatch.characterName = storyPatch.characterName
        if ('profile' in storyPatch) mappedPatch.characterProfile = storyPatch.profile
        if ('characterProfile' in storyPatch) mappedPatch.characterProfile = storyPatch.characterProfile
        for (const k of ['perspective', 'relationship', 'world', 'style', 'location'] as const) {
          if (k in storyPatch) mappedPatch[k] = storyPatch[k]
        }
      }
      const updated = mappedPatch && Object.keys(mappedPatch).length
        ? await this.characterCard.update(mappedPatch)
        : await this.characterCard.refreshFromDb()
      const anchors = await this.characterCard.listAnchors()
      snapshot = {
        storyId: 'direct-persona',
        mode: 'direct',
        setting: {
          name: updated.characterName,
          profile: updated.characterProfile,
          ...updated
        },
        anchors
      }
    } else {
      snapshot = await this.workerQuery({ type: 'famila-workbench', patch: storyPatch })
    }
    const tasks = this.tasks ? await this.tasks.list(20) : []
    if (!this.stance) {
      this.stance = new MindStanceStore(this.db)
      await this.stance.initialize()
    }
    const userPortrait = this.portrait ? await this.portrait.getStatus() : undefined
    const activityLogs = this.activity ? await this.activity.list(60) : []
    const personaRevisions = this.selfPersona ? await this.selfPersona.list(30) : []
    const awakenings = this.awakening ? await this.awakening.list(20) : []
    return {
      ...snapshot,
      ...(this.stickers?{stickers:{owner:await this.stickers.list('owner'),mind:await this.stickers.list('mind')}}:{}),
      status: this.getStatus(),
      model: this.modelPool?.activeModel() ?? this.options.model?.model,
      modelPool: this.modelPool?.getStatus(),
      incidents: this.incidents?.getSummary(),
      tasks,
      mindStance: this.stance.get(),
      mindStancePresets: MIND_STANCE_PRESETS.map(({ id, label, brief }) => ({ id, label, brief })),
      userPortrait,
      activityLogs,
      operations:await this.operations.overview(!!this.tasks,!!this.research),
      contextBudget: this.contextBudget.snapshot(),
      cognition: await this.cognition?.overview(),
      exploration:this.exploration && this.research ? {
        topics:await this.exploration.overview(), ...await this.research.overview(),
        slots:this.awakening?.slots ?? 0,contactDays:this.awakening && process.env.FAMILA_AWAKE_CONTACT!=='0' ? this.awakening.contactDays : 0
      } : undefined,
      personaRevisions,
      manualAwakeningEnabled: Boolean(this.awakening && this.execution.databaseStage !== 'prod'),
      pendingThoughts: await this.selfPersona?.pendingThoughts() ?? [],
      awakenings,
      replies: await this.db.all(`SELECT o.rowid AS "replyId", o.content, o.created, i.client_id AS "requestId",
        i.created AS "requestedAt"${this.pool ? ', o.batch_id AS "batchId"' : ''}
        FROM outbox o LEFT JOIN inbox i ON i.id=o.inbox_id ORDER BY o.rowid DESC LIMIT 40`)
    }
  }
  async rollbackSelfPersona(revision: number, mode: 'before' | 'after' = 'before', note = '') {
    if (!this.selfPersona) throw Object.assign(new Error('Self persona evolution is not enabled.'), { statusCode: 503 })
    return this.selfPersona.rollback(revision, mode, note)
  }
  async setRuntimeControls(patch:Partial<RuntimeControls>) {
    const result=await this.operations.update(patch)
    this.research?.start()
    return result
  }
  async triggerSelfAwakening(seedTopic?: string) {
    if(this.operations.paused)throw Object.assign(new Error('自主活动已暂停或费用已达上限'),{statusCode:409})
    if (this.execution.databaseStage === 'prod') throw Object.assign(new Error('Manual awakening is for tests only.'), {statusCode: 403})
    if (!this.awakening) throw Object.assign(new Error('Self awakening is not enabled.'), { statusCode: 503 })
    return this.awakening.triggerNow(seedTopic)
  }
  async listActivityLogs(limit = 50, kind?: string) {
    const allowed: ActivityKind[] = ['awakening', 'tool_action', 'persona_revision', 'persona_rollback', 'scene_commit']
    const safeKind = kind && allowed.includes(kind as ActivityKind) ? kind as ActivityKind : undefined
    return this.activity ? this.activity.list(limit, safeKind) : []
  }
  async updateUserPortrait(patch: Partial<UserPortraitProfile>) {
    if (!this.portrait) throw new Error('User portrait is not enabled.')
    return this.portrait.updatePortrait(patch)
  }
  async reflectUserPortrait(force = false) {
    if (!this.portrait) throw new Error('User portrait is not enabled.')
    return this.portrait.reflectNow({ force })
  }
  private async workerQuery(frame: Record<string, unknown>): Promise<any> {
    if (this.childError || !this.child?.connected) throw this.childError ?? new Error('Worker unavailable.')
    const id = randomUUID()
    const result = new Promise((resolvePromise, reject) => this.inspections.set(id, { resolve: resolvePromise, reject }))
    this.child.send({ ...frame, id })
    return result
  }
  async getChatSnapshot() {
    const rows = await this.db.all(`WITH messages AS (
      SELECT client_id AS id, text AS content, created, rowid AS seq, 'user' AS role, status, NULL AS meta
      FROM inbox WHERE ${this.pool ? "kind='user_message' AND " : ''}status NOT IN ('superseded','dismissed') ORDER BY rowid DESC LIMIT 80
    ), replies AS (
      SELECT CAST(rowid AS TEXT) AS id, content, created, rowid AS seq, 'assistant' AS role, 'completed' AS status, ${this.pool ? 'meta' : 'NULL AS meta'}
      FROM outbox ORDER BY rowid DESC LIMIT 80
    ), recent AS (
      SELECT * FROM messages UNION ALL SELECT * FROM replies
      ORDER BY created DESC,role ASC,seq DESC LIMIT 80
    ) SELECT id,content,created,role,status,meta,(SELECT max(seq) FROM replies) AS cursor
      FROM recent ORDER BY created,role DESC,seq`)
    const stickers=await this.stickers?.received(rows.filter(r=>r.role==='user').map(r=>r.id)) ?? []
    const pictures = await this.media?.images(rows.filter(r=>r.role==='user').map(r=>r.id)) ?? []
    return {
      cursor: rows[0]?.cursor ?? 0,
      avatarUpdatedAt: this.characterCard?.get().avatarUpdatedAt || 0,
      messages: rows.map(({ id, content, created, role, status, meta }) => {
        let parsedMeta: Record<string, unknown> | undefined
        if (typeof meta === 'string' && meta) {
          try { parsedMeta = JSON.parse(meta) } catch {}
        }
        return {
          id,
          content,
          created,
          role,
          ...(role === 'user' && typeof status === 'string' ? { status } : {}),
          ...(role==='user' && pictures.some(p=>p.messageId===id) ? {attachments:pictures.filter(p=>p.messageId===id)} : {}),
          ...(role==='user' && stickers.some(s=>s.messageId===id)?{meta:{sticker:stickers.find(s=>s.messageId===id)}}:{}),
          ...(parsedMeta ? { meta: parsedMeta } : {}),
        }
      })
    }
  }

  async getHistory() {
    return { engine: 'hdsi', messages: await this.db.all(`SELECT client_id AS "requestId", text, status, created FROM inbox ${this.pool ? "WHERE kind='user_message'" : ''} ORDER BY created,rowid`),
      replies: await this.db.all('SELECT inbox_id AS "eventId", content, created FROM outbox ORDER BY created,rowid') }
  }
  async getEvents() { if (!this.pool) throw new Error('Event batches require native HDSI.'); return this.pool.snapshot() }
  interrupt() { return { message: 'HDSI uses message-driven conversation scheduling.' } }
  async drain() {
    this.accepting = false
    await this.messageQueue
    if (this.pool) {
      this.scheduleBatch(0)
      while (this.pending.size && !this.childError) await delay(10)
      await this.messageQueue
    }
    if (this.childError || !this.child?.connected) return
    this.draining ??= new Promise<void>(resolvePromise => {
      this.drainResolved = resolvePromise
      this.child!.send({ type: 'famila-drain' })
    })
    await this.draining
  }
  close(): Promise<void> {
    return this.closing ??= (async () => {
      this.remoteDevices?.close()
      await this.memory?.close()
      await this.imageGen?.close()
      this.generatedMedia?.close()
      this.media?.close()
      await this.awakening?.close()
      await this.research?.close()
      await this.portrait?.close()
      await this.work?.close()
      await this.codex?.close()
      await this.search?.close()
      await this.drain()
      this.stopping = true
      if (this.batchTimer) clearTimeout(this.batchTimer)
      this.wakeDeliveryReaders()
      if (this.child?.connected) {
        const exited = new Promise<void>(resolvePromise => {
          const force = setTimeout(() => { this.child?.kill(); resolvePromise() }, 3000)
          force.unref()
          this.child!.once('exit', () => { clearTimeout(force); resolvePromise() })
        })
        this.child.send({ type: 'famila-stop' })
        await exited
      }
      await this.directEngine?.close()
      await this.gateway?.close()
      await this.modelProxy?.close()
      for (const unsub of this.poolUnsubscribers) { try { unsub() } catch {} }
      this.poolUnsubscribers = []
      await this.messageQueue
      await this.documents?.search.drain()
      await this.release()
    })()
  }
  private async release() {
    try { if (!this.execution.databaseStage) await this.db.run('DELETE FROM owner WHERE token=?', this.lease) } finally { await this.db.close() }
  }
}

export async function startHdsiRuntime(options: FamilaCoreOptions, execution?: HdsiExecutionOptions): Promise<HdsiRuntime> {
  return new HdsiRuntime(options, execution).start()
}
