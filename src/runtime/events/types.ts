export type EventKind = 'user_message' | 'tool_result' | 'agent_result'
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export interface EventInput {
  id: string
  type: EventKind
  source: string
  payload: JsonValue
  occurredAt?: string
  correlationId?: string
}

export interface StoredEvent {
  receiptRetries?: number
  id: string
  eventId: string
  type: EventKind
  source: string
  payload: JsonValue
  occurredAt: string
  receivedAt: number
  correlationId?: string
  batchId?: string
  status: string
}

export interface EventBatch {
  id: string
  events: StoredEvent[]
  anchorId: string
  recovering: boolean
}
