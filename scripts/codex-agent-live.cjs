// Exercises real scene actions through user messages. Requires the Tokyo test tunnels.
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
  assert.ok(fs.statSync(process.env.FAMILA_CODEX_TEST_SOCKET).isSocket())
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
  const ids={}
  const jobs={}
  async function send(name,text) {
    ids[name]=run+'-'+name
    await rt.publishEvents([{id:ids[name],type:'user_message',source:'YZ',payload:{text}}])
    mark('user:'+name,{id:ids[name],text})
  }
  const jobFor=async name=>(await db.all("SELECT id,status,revision FROM background_tasks WHERE request_id=? AND id LIKE 'codex-%'",ids[name]))[0]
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
    rt=await startHdsiRuntime({...core,dataDirectory:dir},{mode:'native',databaseStage:'test',normalizedTransport:true,sceneActions:{tools:[]}})
    mark('prior-receipts',{pending:rt.getStatus().pendingRequests})
    await until('prior test receipts drained',()=>!rt.getStatus().pendingRequests,900000)
    mark('baseline',{outbox:(await db.all('SELECT coalesce(max(rowid),0) AS n FROM outbox'))[0].n})
    if (!process.argv.includes('--cancel-only')) {
      await send('research','法弥拉，帮我委派一个 Codex 后台工作：用网页检索查 MDN 官方资料，对比 PNG 和 WebP 保存截图的适用场景，写到 report.md，附实际查过的来源链接。为了测试两次采样，请工兵在任务里用 sleep 150 间隔后再复核并交付。你先回我一句收到，期间我们照常聊天；等报告真的回来，再主动告诉我结论和文件名。')
      jobs.research=await until('research dispatch',()=>jobFor('research'))
      mark('dispatch:research',jobs.research)
      await bubble('research')
      assert.ok(['queued','running'].includes((await jobFor('research')).status),'first reply arrived after task ended')
      await send('chat','我在等报告，先聊个别的：你更喜欢晴天散步还是雨天读书？现在回我一句就好。')
      await bubble('chat')
      assert.ok(['queued','running'].includes((await jobFor('research')).status),'chat completed after task ended')
      const a=await terminal('research')
      assert.equal(a.row.status,'completed')
      assert.ok(JSON.parse(a.receipt.summary).artifacts.includes('report.md'))
      const delivered=await until('final research reply',async()=>{const r=await replies(a.event.client_id);return r.length&&r})
      mark('final:research',delivered.map(r=>safe(r.content)))
      assert.match(delivered.map(r=>r.content).join(' '),/PNG|WebP|截图/i)
    }
    await send('long','请再让 Codex 做一个独立的后台计时记录：在任务目录用一条 shell 命令创建 started.txt，等待 180 秒，再创建 finished.txt。交给它执行，你不用等，先告诉我接单即可。')
    jobs.long=await until('long dispatch',()=>jobFor('long'))
    mark('dispatch:long',jobs.long)
    await until('long snapshot',async()=>(await jobFor('long')).revision>=2)
    await bubble('long')
    // Allow the real worker to enter its command before interrupting it.
    await sleep(12000)
    assert.equal((await jobFor('long')).status,'running')
    await send('stop','算了，刚才那个三分钟计时记录不用做了，帮我马上停掉。')
    const b=await terminal('long')
    assert.equal(b.row.status,'cancelled')
    await until('stop committed',async()=>(await db.all('SELECT status FROM inbox WHERE client_id=?',ids.stop))[0]?.status==='completed')
    await rt.drain()
    mark('stop:replies',(await replies(ids.stop)).map(r=>safe(r.content)))
    report.status='passed'
  } catch(error) {
    report.status='failed'
    report.error=safe(error.message)
    save()
    throw Error(report.error)
  } finally {
    try {await rt?.close()} finally {await db.close();report.durationSeconds=(Date.now()-start)/1000;save()}
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
