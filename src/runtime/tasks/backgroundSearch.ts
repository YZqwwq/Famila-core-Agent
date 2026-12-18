import type { HdsiDatabase } from '../hdsi/hdsiDatabase'
import type { SceneTool } from '../hdsi/sceneActions'
import type { TaskCoordinator } from './taskCoordinator'

type Job = { id: string; revision: number; status: string; query_text: string }
type Outcome = { status: 'completed' | 'failed'; summary: string }

// Match affirmative claims at a clause boundary. A future or negated lookup
// ("等我查到了再告诉你", "还没查到") is an ordinary acknowledgement.
function claimsPendingSearchResult(reply: string) {
  const claim = /^(?:我(?:这边)?|这边)?(?:刚刚|刚才|刚|已经|总算|终于)?(?:查到|搜到|查完|搜完|查证|核实)了|^(?:这次的?|刚才的?)?(?:搜索结果|查询结果|网页|官网)(?:上)?(?:显示|写着|写的是)|^(?:搜索|查询)结果(?:是|如下|已经出来了|出来了)/
  return reply.split(/[，,。！!；;：:\n]/u).some(part => {
    const clause = part.trim()
    return !/[?？]|(?:再|就)(?:跟你说|告诉你|发给你|回你)/u.test(clause) && claim.test(clause)
  })
}

export class BackgroundSearch {
  private timer?: ReturnType<typeof setInterval>
  private needsScan = true
  private tick?: Promise<void>
  private active?: { job: Job; controller: AbortController; result: Promise<void>; outcome?: Outcome }
  constructor(private db: HdsiDatabase, private tasks: TaskCoordinator, private provider: SceneTool,private networkPaused?:()=>boolean) {}

  async initialize() {
    await this.db.run('CREATE TABLE IF NOT EXISTS background_searches (id TEXT PRIMARY KEY, query_text TEXT NOT NULL)')
  }

  private jobs() {
    return this.db.all("SELECT s.id,s.query_text,t.revision,t.status FROM background_searches s JOIN background_tasks t ON t.id=s.id WHERE t.status IN ('queued','running') ORDER BY s.id") as Promise<Job[]>
  }

  tools(): SceneTool[] {
    const valid = (query: string) => query.trim().length > 0 && query.length <= 500
    return [{
      name: this.provider.name, toolId: this.provider.toolId ?? 'search_public_info', readOnly: false, fields: ['问题'],
      description: '后台搜索公开信息，只提交必要的公开查询。受理表示搜索正在等待结果，来源与结果另行到达。此时可以照常接话或保持沉默。',
      validateReply: input => {
        if (input.observations.some(o => o.tool === this.provider.name && (o.result as any)?.accepted)) {
          if (claimsPendingSearchResult(input.reply)) return '本次搜索只收到受理回执，结果还未返回。请根据眼前已有的信息重新决定如何接话。'
          return
        }
        if (input.observations.some(o => ['调整搜索','取消搜索','查看搜索'].includes(o.tool))) return
        return this.provider.validateReply?.(input)
      },
      execute: async (fields, ctx) => {
        if (!ctx.requestId || !valid(fields.问题)) return { ok: false, message: '需要有效问题及来源消息' }
        const row = await this.tasks.create({ id: 'search-' + ctx.idempotencyKey, requestId: ctx.requestId, instruction: fields.问题 }, true)
        this.needsScan = true
        return { accepted: true, taskId: row.id, status: row.status }
      },
    }, { name: '查看搜索', toolId: 'list_searches', readOnly: true, fields: [], description: '查看进行中的搜索、编号及查询条件。补充需求或取消前先查看，多个候选时询问用户。', execute: async () => (await this.jobs()).slice(0, 20) },
    ...['调整搜索', '取消搜索'].map((name): SceneTool => ({
      name, toolId: name === '调整搜索' ? 'update_search' : 'cancel_search', readOnly: false, fields: name === '调整搜索' ? ['编号','问题'] : ['编号'],
      description: name === '调整搜索' ? '按已查到的编号，用包含原需求和新增条件的完整问题重新查询。' : '用户消息是外部观察。由你结合上下文决定是否关闭搜索；决定关闭时，按已核实的编号执行。',
      execute: async fields => {
        const job = (await this.jobs()).find(j => j.id === fields.编号)
        if (!job) return { ok: false, message: '搜索已经结束或编号无效' }
        const query = fields.问题
        if (name === '调整搜索' && !valid(query)) return { ok: false, message: '问题须在500字内' }
        const row = await this.tasks.update(job.id, { revision: job.revision, status: query ? 'running' : 'cancelled',
          summary: query ? '已调整查询：' + query : 'Famila 已发起停止搜索' }, query)
        if (this.active?.job.id === job.id) this.active.controller.abort()
        return { taskId: row.id, status: row.status }
      },
    }))]
  }

  start() {
    this.timer = setInterval(() => {
      if (this.tick || (!this.active && !this.needsScan)) return
      this.needsScan = false
      this.tick = this.poll().catch(() => {
        this.needsScan = true
      }).finally(() => { this.tick = undefined })
    }, 500)
  }

  private async poll() {
    const jobs = await this.jobs()
    const active = this.active
    if (active) {
      const current = jobs.find(j => j.id === active.job.id)
      if (!current || current.revision !== active.job.revision) {
        active.controller.abort()
        await active.result
        this.needsScan = true
        this.active = undefined
      } else if (active.outcome) {
        await this.tasks.update(current.id, { revision: current.revision, ...active.outcome })
        this.needsScan = true
        this.active = undefined
      }
      return
    }
    const job = jobs[0]
    if (!job) return
    if(this.networkPaused?.()){this.needsScan=true;return}
    if (job.status === 'queued') {
      const row = await this.tasks.update(job.id, { revision: job.revision, status: 'running', summary: '后台搜索已开始' })
      if (row.status !== 'running' || row.revision !== job.revision + 1) return
      job.revision = row.revision
    }
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])
    const run = { job, controller, result: Promise.resolve(), outcome: undefined as Outcome | undefined }
    this.active = run
    run.result = (async () => {
      try {
        const data = await this.provider.execute({ 问题: job.query_text }, { signal, idempotencyKey: job.id + '-' + job.revision }) as any
        signal.throwIfAborted()
        if (data?.ok && data.sources?.length) {
          run.outcome = { status: 'completed', summary: JSON.stringify({ query: job.query_text, summary: data.summary, sources: data.sources }).slice(0, 16000) }
        } else run.outcome = { status: 'failed', summary: String(data?.message || '没有可核验的来源').slice(0, 1000) }
      } catch { run.outcome = { status: 'failed', summary: '搜索中断或超时' } }
    })()
  }

  async close() {
    clearInterval(this.timer)
    await this.tick
    this.active?.controller.abort()
    await this.active?.result
  }
}
