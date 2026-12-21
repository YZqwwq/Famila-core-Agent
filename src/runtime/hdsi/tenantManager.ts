import { resolve } from 'node:path'
import type { FamilaCoreOptions } from '../../index'
import type { AgentRuntime, DeliveredBubble, RuntimeIdentity } from '../agentRuntime'
import type { StreamChunk } from '../../share/cache/render/aiagent/aiContent'
import type { EventInput } from '../events/types'
import { HdsiRuntime, startHdsiRuntime, type HdsiExecutionOptions } from './hdsiRuntime'
import { testerStoryDefaults } from './persona'
import tenantSchemas = require('./tenant-schema.cjs')

export const OWNER_USER_ID = 'yz'
const USER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/

export function normalizeIdentity(input?: { userId?: string; role?: string }): RuntimeIdentity {
  const rawId = input?.userId?.trim().toLowerCase()
  const rawRole = input?.role?.trim().toLowerCase()
  if (!input) return { userId: OWNER_USER_ID, role: 'owner' }
  if (!rawId || !USER_ID_PATTERN.test(rawId) || (rawRole !== 'owner' && rawRole !== 'tester')) {
    throw Object.assign(new Error('Invalid or incomplete user identity.'), { statusCode: 400 })
  }
  if ((rawId === OWNER_USER_ID) !== (rawRole === 'owner')) {
    throw Object.assign(new Error('Inconsistent user identity.'), { statusCode: 403 })
  }
  return { userId: rawId, role: rawRole }
}

export function schemaForUser(userId: string): string {
  return tenantSchemas.schemaForUser(userId)
}

type TenantEntry = {
  identity: RuntimeIdentity
  runtime: HdsiRuntime
  lastUsedAt: number
}

export type MultiUserOptions = {
  maxActiveTenants?: number
  idleEvictMs?: number
  testerDailyLimit?: number
  createTenantExecution?: (identity: RuntimeIdentity) => HdsiExecutionOptions
}

function shanghaiDayKey(ms = Date.now()): string {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(0, 10)
  }
}

/**
 * Multi-user identity isolator backed by per-user PostgreSQL schemas (or isolated SQLite folders offline).
 * - Owner ('yz') always uses the primary runtime on the existing 'famila' schema with zero migration.
 * - Every test user ('tester-*') gets an air-gapped schema, neutral tester persona, independent memory,
 *   notes, watchlist, background tasks, and user portrait, while sharing the global ModelProviderPool.
 */
export class MultiUserRuntimeManager implements AgentRuntime {
  private readonly tenants = new Map<string, TenantEntry>()
  private readonly starting = new Map<string, Promise<HdsiRuntime>>()
  private readonly dailyCounters = new Map<string, { day: string; count: number }>()
  private readonly maxActiveTenants: number
  private readonly idleEvictMs: number
  private readonly testerDailyLimit: number
  private evictTimer?: ReturnType<typeof setInterval>
  private closing = false

  constructor(
    private readonly primary: HdsiRuntime,
    private readonly baseCoreOptions: FamilaCoreOptions,
    private readonly baseExecutionFactory: (identity: RuntimeIdentity) => HdsiExecutionOptions,
    options: MultiUserOptions = {}
  ) {
    this.maxActiveTenants = options.maxActiveTenants ?? Math.max(1, Number(process.env.FAMILA_MAX_ACTIVE_TENANTS || 8))
    this.idleEvictMs = options.idleEvictMs ?? Math.max(60_000, Number(process.env.FAMILA_TENANT_IDLE_MS || 30 * 60 * 1000))
    this.testerDailyLimit = options.testerDailyLimit ?? Math.max(0, Number(process.env.FAMILA_TESTER_DAILY_LIMIT ?? 80))

    this.evictTimer = setInterval(() => {
      void this.evictIdleTenants().catch(() => {})
    }, Math.min(5 * 60 * 1000, Math.max(30_000, Math.floor(this.idleEvictMs / 2))))
    this.evictTimer.unref()
  }

  checkUserQuota(identity: RuntimeIdentity, consume = false): { allowed: boolean; remaining: number; limit: number } {
    if (identity.role === 'owner' || this.testerDailyLimit <= 0) {
      return { allowed: true, remaining: Number.MAX_SAFE_INTEGER, limit: 0 }
    }
    const today = shanghaiDayKey()
    const current = this.dailyCounters.get(identity.userId)
    const used = current && current.day === today ? current.count : 0
    if (used >= this.testerDailyLimit) {
      return { allowed: false, remaining: 0, limit: this.testerDailyLimit }
    }
    if (consume) {
      this.dailyCounters.set(identity.userId, { day: today, count: used + 1 })
      return { allowed: true, remaining: Math.max(0, this.testerDailyLimit - used - 1), limit: this.testerDailyLimit }
    }
    return { allowed: true, remaining: Math.max(0, this.testerDailyLimit - used), limit: this.testerDailyLimit }
  }

  async resolveRuntime(rawIdentity?: RuntimeIdentity): Promise<AgentRuntime> {
    const identity = normalizeIdentity(rawIdentity)
    if (identity.role === 'owner') return this.primary
    if (this.closing) throw new Error('Agent is shutting down')

    const existing = this.tenants.get(identity.userId)
    if (existing) {
      existing.lastUsedAt = Date.now()
      return existing.runtime
    }

    const pending = this.starting.get(identity.userId)
    if (pending) return pending

    const boot = (async () => {
      await this.evictIdleTenants(true)
      const schema = schemaForUser(identity.userId)
      const baseExec = this.baseExecutionFactory(identity)
      const sharedModelPool = this.primary.getModelPool()
      const tenantDataDir = resolve(this.baseCoreOptions.dataDirectory, 'tenants', identity.userId)
      const runtime = await startHdsiRuntime(
        { ...this.baseCoreOptions, dataDirectory: tenantDataDir },
        {
          ...baseExec,
          ...(baseExec.isolatedSqlite ? {} : { databaseSchema: schema }),
          mediaRoot: baseExec.databaseStage==='prod'?'/srv/famila/media':resolve(this.baseCoreOptions.dataDirectory,'media'),
          mediaUserId: identity.userId,
          sharedModelPool,
          storyDefaults: testerStoryDefaults,
          senderName: '测试用户',
          selfPersona: false,
          selfAwakening: false
        }
      )
      this.tenants.set(identity.userId, { identity, runtime, lastUsedAt: Date.now() })
      return runtime
    })()

    this.starting.set(identity.userId, boot)
    try {
      return await boot
    } finally {
      if (this.starting.get(identity.userId) === boot) this.starting.delete(identity.userId)
    }
  }

  private async evictIdleTenants(forceCapacity = false): Promise<void> {
    const now = Date.now()
    const idleCandidates: Array<[string, TenantEntry]> = []
    for (const entry of this.tenants.entries()) {
      const status = entry[1].runtime.getStatus()
      const busy = status.pendingRequests > 0 || (status as any).pendingTurns > 0 || (status as any).backgroundTails > 0
      if (busy) continue
      if (now - entry[1].lastUsedAt >= this.idleEvictMs) {
        idleCandidates.push(entry)
      }
    }
    for (const [id, entry] of idleCandidates) {
      this.tenants.delete(id)
      await entry.runtime.close().catch(() => {})
    }
    if (forceCapacity && this.tenants.size >= this.maxActiveTenants) {
      const oldest = [...this.tenants.entries()]
        .filter(([, entry]) => {
          const st = entry.runtime.getStatus()
          return st.pendingRequests === 0 && !((st as any).pendingTurns > 0)
        })
        .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)[0]
      if (oldest) {
        this.tenants.delete(oldest[0])
        await oldest[1].runtime.close().catch(() => {})
      }
    }
  }

  // Default AgentRuntime delegation goes to the primary (owner) runtime.
  get getTask() { return this.primary.getTask?.bind(this.primary) }
  get listTasks() { return this.primary.listTasks?.bind(this.primary) }
  get recentScenes() { return this.primary.recentScenes?.bind(this.primary) }
  get reannounceTask() { return this.primary.reannounceTask?.bind(this.primary) }
  get generatedMedia() { return this.primary.generatedMedia }
  get attendance() { return this.primary.attendance }
  get characterCard() { return this.primary.characterCard }
  get listIncidents() { return this.primary.listIncidents?.bind(this.primary) }
  get acknowledgeIncidents() { return this.primary.acknowledgeIncidents?.bind(this.primary) }
  get resolveFailedUserMessage() { return this.primary.resolveFailedUserMessage?.bind(this.primary) }
  workbench(patch?: Record<string, string>) { return this.primary.workbench(patch) }
  updateUserPortrait(patch: Record<string, unknown>) { return this.primary.updateUserPortrait(patch) }
  reflectUserPortrait(force?: boolean) { return this.primary.reflectUserPortrait(force) }
  rollbackSelfPersona(revision: number, mode?: 'before' | 'after', note?: string) { return this.primary.rollbackSelfPersona(revision, mode, note) }
  setRuntimeControls(patch:Partial<import('./runtimeOperations').RuntimeControls>){return this.primary.setRuntimeControls(patch)}
  triggerSelfAwakening(seedTopic?: string) { return this.primary.triggerSelfAwakening(seedTopic) }
  listActivityLogs(limit?: number, kind?: string) { return this.primary.listActivityLogs(limit, kind) }
  getStatus() {
    return {
      ...this.primary.getStatus(),
      multiUser: {
        enabled: true,
        activeTenants: this.tenants.size,
        maxActiveTenants: this.maxActiveTenants,
        testerDailyLimit: this.testerDailyLimit
      }
    }
  }
  sendMessage(input: { text: string; requestId?: string }, onChunk?: (chunk: StreamChunk) => void) { return this.primary.sendMessage(input, onChunk) }
  sendEvent(event: EventInput, onChunk?: (chunk: StreamChunk) => void) { return this.primary.sendEvent(event, onChunk) }
  sendEvents(events: EventInput[]) { return this.primary.sendEvents(events) }
  publishEvents(events: EventInput[]) { return this.primary.publishEvents(events) }
  getEvents() { return this.primary.getEvents() }
  getChatSnapshot() { return this.primary.getChatSnapshot() }
  getHistory() { return this.primary.getHistory() }
  deliveries(after: number | undefined, signal: AbortSignal): AsyncIterable<DeliveredBubble> { return this.primary.deliveries(after, signal) }
  interrupt() { return this.primary.interrupt() }
  onFatal(listener: (error: Error) => void) { return this.primary.onFatal(listener) }

  async drain(): Promise<void> {
    await Promise.allSettled([
      this.primary.drain(),
      ...[...this.tenants.values()].map(t => t.runtime.drain())
    ])
  }

  async close(): Promise<void> {
    this.closing = true
    if (this.evictTimer) {
      clearInterval(this.evictTimer)
      this.evictTimer = undefined
    }
    const entries = [...this.tenants.values()]
    this.tenants.clear()
    await Promise.allSettled([
      ...entries.map(t => t.runtime.close()),
      this.primary.close()
    ])
  }
}
