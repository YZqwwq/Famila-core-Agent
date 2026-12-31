import type { StreamChunk } from '../share/cache/render/aiagent/aiContent'
import type { EventInput } from './events/types'
export type { EventInput, EventKind, JsonValue, EventBatch, StoredEvent } from './events/types'

export interface DeliveredBubble {
  cursor: number
  requestId: string | null
  content: string
  created: number
  batchId?: string
  eventIds?: string[]
  meta?: Record<string, unknown>
  avatarUpdatedAt?: number
}

export type RuntimeIdentity = {
  userId: string
  role: 'owner' | 'tester'
}

export interface AgentRuntime {
  stickers?: import('./hdsi/stickerStore').StickerStore
  documents?: import('./hdsi/documentStore').DocumentStore
  memory?: import('./hdsi/memoryOrganizer').MemoryOrganizer
  media?: import('./hdsi/mediaStore').MediaStore
  generatedMedia?: import('./hdsi/imageGeneration').GeneratedMediaStore
  attendance?: import('./hdsi/attendance').AttendanceStore
  characterCard?: import('./hdsi/characterCard').CharacterCardStore
  remoteDevices?: import('./hdsi/remoteDevices').RemoteDeviceHub
  resolveRuntime?(identity?: RuntimeIdentity): Promise<AgentRuntime>
  checkUserQuota?(identity: RuntimeIdentity, consume?: boolean): { allowed: boolean; remaining: number; limit: number }
  dashboardMetrics?(identity: RuntimeIdentity): Promise<import('./hdsi/dashboard').DashboardMetrics>
  getTask?(id: string): Promise<unknown>
  listTasks?(): Promise<unknown>
  recentScenes?(limit?: number): Promise<Array<{ id: number; occurredAt: number | null; content: string }>>
  reannounceTask?(id: string): Promise<unknown>
  listIncidents?(limit?: number): Promise<unknown>
  acknowledgeIncidents?(): Promise<unknown>
  resolveFailedUserMessage?(clientId: string, resolution: 'superseded' | 'dismissed'): Promise<{ updated: boolean }>
  workbench?(patch?: Record<string, string>): Promise<unknown>
  rollbackSelfPersona?(revision: number, mode?: 'before' | 'after', note?: string): Promise<unknown>
  setRuntimeControls?(patch:Partial<import('./hdsi/runtimeOperations').RuntimeControls>):Promise<unknown>
  triggerSelfAwakening?(seedTopic?: string): Promise<unknown>
  listActivityLogs?(limit?: number, kind?: string): Promise<unknown>
  updateUserPortrait?(patch: Record<string, unknown>): Promise<unknown>
  reflectUserPortrait?(force?: boolean): Promise<unknown>
  getStatus(): { accepting: boolean; pendingRequests: number }
  sendMessage(input: { text: string; requestId?: string }, onChunk?: (chunk: StreamChunk) => void): Promise<void>
  sendEvent?(event: EventInput, onChunk?: (chunk: StreamChunk) => void): Promise<void>
  sendEvents?(events: EventInput[]): Promise<void>
  publishEvents?(events: EventInput[]): Promise<void>
  getEvents?(): Promise<unknown>
  getChatSnapshot?(): Promise<unknown>
  getHistory(): Promise<unknown>
  /** Omit after for live only. A cursor replays subsequent persisted bubbles first. */
  deliveries?(after: number | undefined, signal: AbortSignal): AsyncIterable<DeliveredBubble>
  interrupt(): { message: string }
  onFatal?(listener: (error: Error) => void): () => void
  drain(): Promise<void>
  close(): Promise<void>
}
