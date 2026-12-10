// Exercises real scene actions through user messages using the test executor.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { loadRuntimeConfig } = require('../dist/runtime/config')

async function main() {
  const { core } = loadRuntimeConfig()
  assert.equal(process.env.FAMILA_DB_ENV, 'test')
  assert.notEqual(process.env.NODE_ENV, 'production')
  const { codexEndpoint, requestCodex } = require('../dist/runtime/tasks/codexTransport')
  const endpoint = codexEndpoint()
  assert.ok(endpoint, 'Configure the Codex test HTTPS endpoint or socket')
  const health = await requestCodex(endpoint)
  assert.equal(health.environment, 'test')
  if (process.argv.includes('--health-only')) {
    console.log('Codex test executor reachable; active jobs:', health.active)
    return
  }
  const run = randomUUID()
  const dir = path.resolve('evals/companion_zh/reports/codex-agent-' + run)
  fs.mkdirSync(dir, {recursive:true})
  const start = Date.now()
  const report = { run, database:'famila_test', events:[], status:'running' }
  const save = () => fs.writeFileSync(path.join(dir,'timeline.json'),JSON.stringify(report,null,2))
  function mark(event,data) {
    report.events.push({s:+((Date.now()-start)/1000).toFixed(2),event,data})
    save()
    console.log(event, ((Date.now()-start)/1000).toFixed(1))
  }
  function safe(text) {
    for(const [k,v] of Object.entries(process.env)) if(v && /KEY|TOKEN|PASSWORD|SECRET/i.test(k)) text=text.split(v).join('[redacted]')
    return text.replace(/(?:sk-[\w-]{12,}|Bearer\s+\S+)/gi,'[redacted]').slice(0,1800)
  }
  async function until(label,fn,ms=240000) {
    const end=Date.now()+ms
    while(Date.now()<end) {const value=await fn(); if(value)return value; await sleep(700)}
    throw Error('Timeout: '+label)
  }
  const db=await HdsiDatabase.postgres('test')
  let rt
  const recoveryTest = process.argv.includes('--stop-recovery')
  let transportMock
  let faultStage = 0
  let terminalAttempts = 0
  const ids={}
  const jobs={}
  async function send(name,text) {
    ids[name]=run+'-'+name
    await rt.publishEvents([{id:ids[name],type:'user_message',source:'YZ',payload:{text}}])
    mark('user:'+name,{id:ids[name],text})
  }
  const jobFor=async name=>(await db.all("SELECT id,status,revision FROM background_tasks WHERE request_id=? AND id LIKE 'codex-%'",ids[name]))[0]
  async function dispatch(name) {
    return until(name + ' dispatch', async () => {
      const [row] = await db.all(`SELECT i.status AS input_status, t.id,t.status,t.revision
        FROM inbox i LEFT JOIN background_tasks t ON t.request_id=i.client_id AND t.id LIKE 'codex-%'
        WHERE i.client_id=?`, ids[name])
      if (row?.id) return {id:row.id,status:row.status,revision:row.revision}
      if (['failed','completed'].includes(row?.input_status)) throw Error('Scene settled without Codex dispatch: ' + name)
    })
  }
  const replies=(id)=>db.all('SELECT DISTINCT o.rowid,o.content FROM outbox o JOIN inbox i ON i.batch_id=o.batch_id WHERE i.client_id=? ORDER BY o.rowid',id)
  async function bubble(name) {
    const rows=await until('reply '+name,async()=>{const r=await replies(ids[name]); return r.length&&r})
    mark('reply:'+name,rows.map(x=>safe(x.content)))
  }
  async function terminal(name) {
    const row=await until('terminal '+name,async()=>{
      const r=await jobFor(name); return r&&['failed','completed','cancelled','waiting_confirmation'].includes(r.status)&&r
    })
    const event=(await db.all('SELECT client_id,payload FROM inbox WHERE correlation_id=? AND kind=? ORDER BY rowid DESC LIMIT 1',ids[name],'agent_result'))[0]
    const receipt=JSON.parse(event.payload)
    assert.equal(receipt.status,row.status)
    mark('terminal:'+name,{...row,summary:safe(receipt.summary),receipt:event.client_id})
    return {row,event,receipt}
  }
  try {
    assert.equal((await db.all('SELECT current_database() AS db'))[0].db,'famila_test')
    console.log(dir)
    save()
    if (recoveryTest) {
      // Inject faults in this test process only. The real adapter still polls
      // over mTLS, using its durable stop intent and last committed revision.
      const transport = require('../dist/runtime/tasks/codexTransport')
      transportMock = require('node:test').mock.method(transport, 'requestCodex', async (target, input) => {
        if (!jobs.long || input?.id !== jobs.long.id) return requestCodex(target, input)
        if (input.stop && faultStage === 0) {
          faultStage = 1
          mark('offline:before-stop', {taskId:input.id, after:input.after})
          throw Error('Injected disconnect before stop delivery')
        }
        if (input.stop && faultStage === 1) {
          faultStage = 2
          const result = await requestCodex(target, input)
          mark('offline:lost-response', {after:input.after, revisions:result.events.map(e => e.revision)})
          throw Error('Injected lost stop response')
        }
        const result = await requestCodex(target, input)
        if (input.stop && result.events.some(e => e.status === 'cancelled')) terminalAttempts++
        if (input.stop && faultStage === 2 && result.events.some(e => e.status === 'cancelled')) {
          // Reproduce a supervisor replaying the last acknowledged revision
          // together with the new terminal receipt. Both come from the real job.
          const overlap = await requestCodex(target, {...input, after:input.after - 1})
          assert.equal(overlap.events[0]?.revision,input.after)
          assert.deepEqual(overlap.events.slice(1),result.events)
          faultStage = 3
          mark('online:replayed-terminal', {after:input.after, revisions:overlap.events.map(e => e.revision)})
          return overlap
        }
        // An ordinary poll already in flight must see the same simulated outage.
        if (!input.stop && (faultStage === 1 || faultStage === 2)) throw Error('Injected disconnected poll')
        return result
      })
    }
    rt=await startHdsiRuntime({...core,dataDirectory:dir},{mode:'native',databaseStage:'test',normalizedTransport:true,sceneActions:{tools:[]}})
    mark('prior-receipts',{pending:rt.getStatus().pendingRequests})
    await until('prior test receipts drained',()=>!rt.getStatus().pendingRequests,900000)
    mark('baseline',{outbox:(await db.all('SELECT coalesce(max(rowid),0) AS n FROM outbox'))[0].n})
    if (!recoveryTest && !process.argv.includes('--cancel-only')) {
      await send('research','法弥拉，帮我委派一个 Codex 后台工作：用网页检索查 MDN 官方资料，对比 PNG 和 WebP 保存截图的适用场景，写到 report.md，附实际查过的来源链接。为了测试两次采样，请工兵在任务里用 sleep 150 间隔后再复核并交付。你先回我一句收到，期间我们照常聊天；等报告真的回来，再主动告诉我结论和文件名。')
      jobs.research=await dispatch('research')
      mark('dispatch:research',jobs.research)
      await bubble('research')
      assert.ok(['queued','running'].includes((await jobFor('research')).status),'first reply arrived after task ended')
      await send('chat','我在等报告，先聊个别的：你更喜欢晴天散步还是雨天读书？现在回我一句就好。')
      await bubble('chat')
      assert.ok(['queued','running'].includes((await jobFor('research')).status),'chat completed after task ended')
      const a=await terminal('research')
      assert.equal(a.row.status,'completed')
      assert.ok(JSON.parse(a.receipt.summary).documents.some(doc=>doc.title && doc.charCount>0))
      const delivered=await until('final research reply',async()=>{const r=await replies(a.event.client_id);return r.length&&r})
      mark('final:research',delivered.map(r=>safe(r.content)))
      assert.ok(delivered.some(r=>r.content.trim().length>0 && r.content.length<=80))
    }
    await send('long','请再让 Codex 做一个独立的后台计时记录：在任务目录用一条 shell 命令创建 started.txt，等待 180 秒，再创建 finished.txt。交给 Codex 时写明验收要求：工作执行者必须等这条命令退出并亲自核对两个文件后才可以交付；命令若返回会话编号就继续等待该会话。法弥拉这边先告诉我接单即可。')
    jobs.long=await dispatch('long')
    mark('dispatch:long',jobs.long)
    await until('long snapshot',async()=>(await jobFor('long')).revision>=2)
    await bubble('long')
    // Allow the real worker to enter its command before interrupting it.
    await sleep(12000)
    assert.equal((await jobFor('long')).status,'running')
    await send('stop','算了，刚才那个三分钟计时记录不用做了，帮我马上停掉。')
    const b=await terminal('long')
    assert.equal(b.row.status,'cancelled')
    const stopStatus = await until('stop settled', async () => {
      const row = (await db.all('SELECT status FROM inbox WHERE client_id=?',ids.stop))[0]
      return ['completed','failed'].includes(row?.status) && row.status
    })
    await until('visible cancellation receipt', async () => (await replies(b.event.client_id)).length)
    await until('terminal scene settled', async () => {
      const [row] = await db.all('SELECT status FROM inbox WHERE client_id=?', b.event.client_id)
      if (row?.status === 'failed') throw Error('Terminal scene failed')
      return row?.status === 'completed'
    })
    const finalReplies = await replies(b.event.client_id)
    assert.equal(finalReplies.length, 1, 'expected one terminal confirmation in the receipt batch')
    assert.match(finalReplies[0].content, /停|取消|终止|中止|结束|中断/)
    mark('final:stop', finalReplies.map(r => safe(r.content)))
    mark('stop:replies',(await replies(ids.stop)).map(r=>safe(r.content)))
    assert.equal(stopStatus,'completed','stop action ran but its scene failed to commit')
    if (recoveryTest) {
      assert.equal(faultStage,3,'expected a durable stop retry and a terminal receipt after reconnection')
      assert.ok(report.events.some(e => e.event === 'offline:lost-response'),'stop was not forwarded before its response was dropped')
      assert.equal(terminalAttempts,1,'overlapping revisions forced another terminal sync attempt')
      const [intent] = await db.all('SELECT COUNT(*) AS n FROM codex_stop_requests WHERE id=?', b.row.id)
      const [terminalUpdate] = await db.all("SELECT COUNT(*) AS n FROM background_task_updates WHERE task_id=? AND status='cancelled'", b.row.id)
      assert.equal(Number(intent.n),1)
      assert.equal(Number(terminalUpdate.n),1)
      const event = {id:b.event.client_id,type:'agent_result',source:'background_tasks',correlationId:ids.long,payload:b.receipt}
      await rt.publishEvents([event])
      assert.deepEqual(await replies(b.event.client_id),finalReplies,'duplicate event caused redelivery')
      const [scene] = await db.all(`SELECT COUNT(*) AS n FROM interlude_script_entry s JOIN inbox i
        ON s.metadata->>'eventBatchId'=i.batch_id WHERE i.client_id=? AND s.kind='script'`,b.event.client_id)
      assert.equal(Number(scene.n),1)
      mark('duplicate:verified',{stopIntents:1,terminalUpdates:1,scenes:1,outbox:finalReplies.length})
    }
    await rt.drain()
    report.status='passed'
  } catch(error) {
    report.status='failed'
    report.error=safe(error.message)
    save()
    throw Error(report.error)
  } finally {
    try {await rt?.close()} finally {transportMock?.mock.restore();await db.close();report.durationSeconds=(Date.now()-start)/1000;save()}
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
