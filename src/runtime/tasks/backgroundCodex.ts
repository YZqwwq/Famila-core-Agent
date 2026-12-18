import { requestCodex, type CodexEndpoint } from './codexTransport'
import type { HdsiDatabase } from '../hdsi/hdsiDatabase'
import type { SceneTool } from '../hdsi/sceneActions'
import { taskEventId, type TaskCoordinator } from './taskCoordinator'

export const pendingStopReplyError = '执行端尚未确认进程退出。请只说明已发出停止请求。'

interface Receipt { revision: number; status: string; summary: string; documents?: import('../hdsi/documentStore').DocumentArtifact[] }
const handle = (id: string) => id.slice(6, 18)

interface Job { id: string; instruction: string; revision: number; status: string; summary: string; stopping: number }

async function call(endpoint: CodexEndpoint, body: object): Promise<Receipt[]> {
  const result = await requestCodex(endpoint, body)
  if (!Array.isArray(result?.events)) throw Error('Invalid Codex receipt list')
  return result.events
}

export class BackgroundCodex {
  private timer?: ReturnType<typeof setInterval>
  private flight?: Promise<void>
  private closing = false
  private retryAt = 0
  private scan = true
  constructor(private db: HdsiDatabase, private tasks: TaskCoordinator, private endpoint: CodexEndpoint,private networkPaused?:()=>boolean) {}

  async initialize() {
    await this.db.run('CREATE TABLE IF NOT EXISTS codex_stop_requests (id TEXT PRIMARY KEY)')
  }

  private jobs(): Promise<Job[]> {
    return this.db.all(`SELECT t.id,t.instruction,t.revision,t.status,t.summary,
      CASE WHEN c.id IS NULL THEN 0 ELSE 1 END AS stopping FROM background_tasks t
      LEFT JOIN codex_stop_requests c ON c.id=t.id WHERE t.id LIKE 'codex-%'
      AND t.status IN ('queued','running','waiting_confirmation') ORDER BY t.id`) as Promise<Job[]>
  }

  async confirmedStops(events: Array<{ id: string; type: string; source: string; payload?: any }>) {
    const confirmed: string[] = []
    for (const event of events) {
      const p = event.payload
      if (event.type !== 'agent_result' || event.source !== 'background_tasks' || p?.status !== 'cancelled'
        || typeof p.taskId !== 'string' || !p.taskId.startsWith('codex-') || !Number.isSafeInteger(p.revision)
        || event.id !== taskEventId(p.taskId, p.revision)) continue
      const rows = await this.db.all(`SELECT u.task_id FROM background_task_updates u
        JOIN codex_stop_requests s ON s.id=u.task_id
        WHERE u.task_id=? AND u.revision=? AND u.status='cancelled'`, p.taskId, p.revision)
      if (rows.length) confirmed.push(handle(p.taskId))
    }
    return confirmed
  }

  tools(): SceneTool[] {
    return [{
      name: '委派后台工作', toolId: 'dispatch_codex', fields: ['任务'], readOnly: false,
      description: '派给 Codex 处理耗时的公开调研、工作区文件和脚本任务。写明目标、交付文件和验收要求。受理后可继续聊天，完成以后台回执为准。只提交必要的非敏感资料。',
      validateReply({ userMessage, reply, script = '', observations }) {
        if (!/(?:让|请|交给|委派给?)\s*Codex.{0,14}(?:做|写|查|执行|研究|整理|生成|创建)|(?:工作|任务).{0,6}交给\s*Codex/i.test(userMessage)
          || /(?:不用|不要|别|无需)(?:再)?(?:让|请|交给|委派给?)\s*Codex/i.test(userMessage)) return
        if (observations.some(o => o.tool === '委派后台工作' && (o.result as {accepted?: boolean} | null)?.accepted)) return
        if (/^(?:好[的啊呀]?|行|收到|接单)[。！!～~]?$/.test(reply.trim())
          || /已受理|已接单|(?:点击|按下|点下)提交|已.{0,4}(?:派出|派给|排入队列)|挂上了队列/.test(script + '\n' + reply))
          return '这份新委派尚无真实受理回执。如果此刻提交，请执行委派后台工作；否则剧本及消息只能写实际发生的事。'
      },
      execute: async (fields, ctx) => {
        const instruction = fields.任务?.trim()
        if (!ctx.requestId || !instruction || instruction.length > 4000) return { ok: false, message: '任务或来源无效' }
        const row = await this.tasks.create({ id: 'codex-' + ctx.idempotencyKey, requestId: ctx.requestId, instruction })
        this.scan = true
        this.kick()
        return { accepted: true, taskId: row.id, 编号: handle(row.id), status: row.status }
      },
    }, {
      name: '查看后台工作', toolId: 'list_codex', fields: [], readOnly: true,
      description: '查看进行中的 Codex 工作、最近实际进展与待确认请求。', execute: async () =>
        (await this.jobs()).slice(0, 20).map(j => ({ 编号: handle(j.id), id: j.id, goal: j.instruction.slice(0, 180), status: j.status, summary: j.summary, stopping: !!j.stopping, receiptDelayed: this.retryAt > 0 })),
    }, {
      name: '停止后台工作', toolId: 'cancel_codex', fields: ['编号'], readOnly: false,
      description: '由法弥拉结合用户消息决定是否停止。先查看后台工作，复制对应行的 12 位编号。动作受理后仅说明已发出停止请求，等结束回执再确认已停止。',
      validateReply({ userMessage, reply, observations }) {
        const attempts = observations.filter(o => o.tool === '停止后台工作')
        if (!attempts.length && !(/后台|任务|计时记录|Codex/i.test(userMessage) && /停掉|停止|取消|喊停/.test(userMessage))) return
        const accepted = attempts.some(o => (o.result as { accepted?: boolean } | null)?.accepted === true)
        if (!accepted && /停了|停掉了|已停|已.{0,4}取消|已.{0,6}停止请求/.test(reply))
          return '尚无停止受理回执。请查看后台工作，复制目标的编号并执行停止后台工作；目标已结束或不明确时请如实说明。'
        if (accepted && /停了|停掉了|已经?停止了|已取消/.test(reply))
          return pendingStopReplyError
      },
      execute: async fields => {
        const key = fields.编号?.trim()
        const matches = (await this.jobs()).filter(j => j.id === key || handle(j.id) === key)
        if (matches.length !== 1) return { ok: false, message: '请先查看后台工作，复制对应的编号；短编号重合时使用完整 id。' }
        const job = matches[0]
        await this.db.run('INSERT INTO codex_stop_requests VALUES (?) ON CONFLICT(id) DO NOTHING', job.id)
        // Send the durable stop intent even if an ordinary poll is in flight.
        await call(this.endpoint, { id: job.id, instruction: job.instruction, after: job.revision, stop: true }).catch(() => {})
        this.kick()
        return { accepted: true, taskId: job.id, message: '停止请求已登记，等待执行端回执' }
      },
    }]
  }

  start() { this.timer = setInterval(() => this.kick(), 1500); this.kick() }

  private kick() {
    if (!this.scan || this.flight || this.closing || Date.now() < this.retryAt) return
    this.scan = false
    this.flight = this.sync().catch(() => {
      this.scan = true
      this.retryAt = Date.now() + 3000
    }).finally(() => { this.flight = undefined })
  }

  private async sync() {
    for (const job of await this.jobs()) {
      this.scan = true
      if (this.closing) return
      if(!job.stopping&&this.networkPaused?.())continue
      const events = await call(this.endpoint, { id: job.id, instruction: job.instruction, after: job.revision, stop: !!job.stopping })
      this.retryAt = 0
      let revision = job.revision
      for (const event of events) {
        if (!Number.isSafeInteger(event.revision) || event.revision < 1 || event.revision > revision + 1
          || typeof event.summary !== 'string' || event.summary.length > 1800) throw Error('Invalid Codex receipt')
        // The coordinator compares replays with the stored status and summary.
        // A matching overlap must not prevent the next new revision from landing.
        await this.tasks.update(job.id, { revision: event.revision - 1, status: event.status, summary: event.summary }, undefined, { documents: event.documents })
        revision = Math.max(revision, event.revision)
      }
    }
  }

  async close() { this.closing = true; clearInterval(this.timer); await this.flight }
}
