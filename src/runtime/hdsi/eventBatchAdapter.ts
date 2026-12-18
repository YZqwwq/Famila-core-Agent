import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { EventBatch } from '../events/types'
import { eventStorageId } from '../events/eventPool'

/** The single bridge from raw event groups to HDSI's native authoring flow. */
export class HdsiEventBatchAdapter {
  private context = new AsyncLocalStorage<EventBatch>()
  private active?: { batch: EventBatch; storyId: string; watching: boolean }
  private checking = false

  constructor(private readonly service: any, private readonly app: any, private readonly upstream: any,
    private readonly publish: (message: unknown) => void, private readonly senderName = '用户') {}

  currentContext() {
    const batch = this.context.getStore()
    return batch && batch.id === this.active?.batch.id ? { id: batch.id, events: batch.events.map(e => ({
      id: e.eventId, type: e.type, source: e.source, payload: e.payload, occurredAt: e.occurredAt,
      ...(e.correlationId ? { correlationId: e.correlationId } : {}),
    })) } : undefined
  }

  async receive(batch: EventBatch) {
    if (this.active) throw new Error('HDSI already has an active event group.')
    this.active = { batch, storyId: '', watching: false }
    this.publish({ type: 'famila-batch-progress', batchId: batch.id, stage: 'preparing' })
    await this.context.run(batch, () => this.upstream.desktopProcessingContext.run({
      traceId: batch.anchorId, processingId: batch.id,
    }, async () => {
      const now = new Date()
      const users = batch.events.filter(e => e.type === 'user_message')
      const content = users.map(e => (e.payload as { text: string }).text).join('\n')
      const event = { transport: 'sandbox', accountKey: 'sandbox:famila', platform: 'sandbox', selfId: 'famila',
        senderId: 'user', senderName: this.senderName, kind: 'private', content, rawMessageId: batch.anchorId,
        traceId: batch.anchorId, occurredAt: now.toISOString() }
      const session = this.upstream.desktopSession(event, (payload: any) => new Promise<string[]>((resolve, reject) => {
        // Use the existing desktop delivery protocol, with stable batch correlation.
        const deliveryId = randomUUID()
        const timer = setTimeout(() => { this.receipts.delete(deliveryId); reject(new Error('Event group delivery timed out.')) }, 45000)
        this.receipts.set(deliveryId, { resolve, reject, timer })
        this.publish({ type: 'hdsi-desktop', event: 'delivery', payload: { ...payload, traceId: batch.anchorId,
          batchId: batch.id, deliveryId, occurredAt: new Date().toISOString() } })
      }))
      const story = await this.service.findStory(session) ?? await this.service.createStory(session)
      this.active = { batch, storyId: story.id, watching: false }
      const participant = await this.service.ensureParticipant(story, session, now)
      // Observe this live local transport through the same native endpoint path.
      const source = { platform: session.platform, selfId: String(session.selfId), userId: String(session.userId) }
      const channel = await this.service.channelMetadataFor(source, { userId: source.userId })
      await this.service.touchEndpointStateInbound(source)
      const previous = await this.app.database.get('interlude_script_entry', { storyId: story.id, kind: 'script', 'metadata.eventBatchId': batch.id })
      if (previous.length) {
        if (!previous[0].metadata?.eventBatchSettled) throw new Error('Event group has an incomplete native commit; it was not replayed.')
        this.finish(previous[0])
        return
      }
      let superseded: any[] = []
      await this.service.serial(story.id, async () => {
        if (users.length) {
          await this.service.recordIncomingMessage(participant, now)
          superseded = await this.service.cancelPendingOutgoingMessages(story.id, participant.id, now, this.service.config.runtime.cancelDelayedRepliesOnUserMessage)
        }
        await this.service.dbWrite(async () => {
          this.service.transactionRunning = true
          try {
            await this.app.database.withTransaction((database: any) => this.service.transactionScope.run(database, async () => {
              for (const input of users) {
                const old = await this.service.dbGet('interlude_script_entry', { storyId: story.id, 'metadata.messageId': input.id })
                if (old.length) continue
                const original = input.correlationId
                  ? (await this.service.dbGet('interlude_script_entry', { storyId: story.id, 'metadata.messageId': eventStorageId(input.correlationId) }))[0]
                  : undefined
                await this.service.appendEntry(story.id, { kind: 'user-message', actor: 'user',
                  content: (input.payload as { text: string }).text,
                  occurredAt: input.occurredAt, metadata: { messageId: input.id, eventId: input.eventId, eventType: input.type,
                    eventSource: input.source, eventBatchId: batch.id, platform: 'sandbox', selfId: 'famila',
                    ...(input.correlationId ? { correlationId: input.correlationId } : {}),
                    ...(original ? { sourceEntryId: original.id } : {}) } }, now, participant.id)
              }
              if (!users.length) {
                const existing = await this.service.dbGet('interlude_intent', { storyId: story.id, 'payload.eventBatchId': batch.id })
                if (!existing.length) await this.service.appendIntent(story.id, { type: 'external-event-batch',
                  summary: '外部观测回流：' + batch.events.map(e => `${e.source}(${e.type})`).join('、'),
                  notBefore: new Date(now.getTime() + 1).toISOString(),
                  payload: { userInitiated: true, eventBatchId: batch.id, traceId: batch.anchorId } }, now, participant.id)
              }
            }))
          } finally { this.service.transactionRunning = false }
        })
      })
      if (users.length) {
        this.service.interruptedTypingParticipants.delete(participant.id)
        this.service.bufferUserNarrative(story, participant, session, now, superseded, content, [], [], undefined, channel?.endpointId)
        this.active!.watching = true
      } else {
        await new Promise(resolve => setTimeout(resolve, 2))
        const drafts = await this.service.advanceStory(story, false)
        if (drafts.length) await this.service.sendScheduledMessages(story, drafts.map((d: any) => ({ ...d, traceId: batch.anchorId })), participant, session)
        await this.commitComplete()
      }
    }))
  }

  private receipts = new Map<string, { resolve: (ids: string[]) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  settleDelivery(value: any) {
    const receipt = this.receipts.get(value.deliveryId)
    if (!receipt) return false
    this.receipts.delete(value.deliveryId)
    clearTimeout(receipt.timer)
    if (value.status === 'sent') receipt.resolve(value.messageIds ?? [])
    else receipt.reject(new Error('Event group delivery failed.'))
    return true
  }

  async onIdle() {
    if (!this.active?.watching || this.checking) return
    this.checking = true
    try { await this.commitComplete() } catch (error) { this.reject(error) }
    finally { this.checking = false }
  }

  private async commitComplete() {
    const active = this.active
    if (!active) return
    this.publish({ type: 'famila-batch-progress', batchId: active.batch.id, stage: 'checking_commit' })
    const rows = await this.app.database.get('interlude_script_entry', { storyId: active.storyId, kind: 'script', 'metadata.eventBatchId': active.batch.id })
    if (rows.length !== 1 || !rows[0].metadata?.eventBatchCommitted) throw new Error('HDSI did not commit exactly one scene for this event group.')
    await this.service.serial(active.storyId, async () => {
      const fresh = (await this.app.database.get('interlude_script_entry', { id: rows[0].id }))[0]
      await this.app.database.set('interlude_script_entry', { id: fresh.id }, { metadata: { ...fresh.metadata, eventBatchSettled: true } })
    })
    this.finish(rows[0])
  }

  private finish(script: { id: number; content: string }) {
    const batchId = this.active!.batch.id
    this.active = undefined
    this.publish({ type: 'famila-batch-result', sentAt: Date.now(), batchId, scriptEntryId: script.id, scriptContent: script.content })
  }

  reject(error: unknown) {
    if (!this.active) return
    const batchId = this.active.batch.id
    this.active = undefined
    this.publish({ type: 'famila-batch-result', sentAt: Date.now(), batchId, error: error instanceof Error ? error.message : 'Event group processing failed.' })
  }
}
