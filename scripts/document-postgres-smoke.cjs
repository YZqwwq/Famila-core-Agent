// Real Codex test executor, real model, one HDSI instance, fresh PostgreSQL schemas.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { mkdtemp } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { loadRuntimeConfig } = require('../dist/runtime/config')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { DocumentStore } = require('../dist/runtime/hdsi/documentStore')
const { resolveModelPoolProviders } = require('../dist/runtime/hdsi/modelPool')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { codexEndpoint, requestCodex } = require('../dist/runtime/tasks/codexTransport')
const { createFamilaServer } = require('../dist/server')
const { mobileServer } = require('../apps/mobile-web/server.cjs')

async function until(label, check) {
  const end = Date.now() + 360000
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await sleep(750)
  }
  throw Error('Timed out waiting for '+label)
}
async function main() {
  const { core } = loadRuntimeConfig()
  assert.equal(process.env.FAMILA_DB_ENV,'test')
  assert.notEqual(process.env.NODE_ENV,'production')
  const googlePool = resolveModelPoolProviders(core.model).filter(p=>p.kind==='google' && p.apiKey)
  assert.ok(googlePool.length,'Configure the Google API for live document acceptance')
  assert.equal(core.model.vendor,'google','The main test runtime must use Google')
  console.log('Live document acceptance via Google:',googlePool.map(p=>p.model).join(', '))
  assert.equal((await requestCodex(codexEndpoint())).environment,'test')
  const schema = 'doc_test_' + randomUUID().replaceAll('-','')
  console.log(schema)
  const db = await HdsiDatabase.postgres('test',console.error,{schema})
  let rt, app, mobile, sibling
  try {
    assert.equal((await db.all('SELECT current_database() AS n'))[0].n,'famila_test')
    const dir = await mkdtemp(join(tmpdir(),'famila-doc-'))
    rt = await startHdsiRuntime({...core,dataDirectory:dir},{databaseSchema:schema,databaseStage:'test',mode:'native',sceneActions:{tools:[]},backgroundWork:{},userPortrait:false,modelPool:googlePool})
    const pool = rt.getModelPool()
    const request = pool.request.bind(pool)
    const traces = []
    const called = []
    let directMarker = ''
    pool.request = async (body,options) => {
      traces.push({ carriesDirect: !!directMarker && JSON.stringify(body.messages).includes(directMarker), hasMarker:/VAL-[0-9A-F]{12}/i.test(JSON.stringify(body.messages)), tool:body.messages.some(m=>m.role==='tool' && /VAL-[0-9A-F]{12}/i.test(m.content)) })
      const response = await request(body,options)
      assert.equal(response.kind,'google')
      for (const call of response.payload.choices?.[0]?.message?.tool_calls || []) called.push(call.function.name)
      if (body.tools && process.env.FAMILA_TIMING === '1') {
        const msg = response.payload.choices?.[0]?.message
        console.log('model response', msg?.tool_calls?.map(c=>c.function.name) || 'narrative',
          'delivery offered',body.tools.some(t=>t.function.name==='deliver_document'))
      }
      return response
    }
    sibling = await HdsiDatabase.postgres('test',console.error,{schema:schema+'_b'})
    const other = new DocumentStore(sibling)
    await other.initialize()
    rt.resolveRuntime = async identity => identity.userId === 'yz' ? rt : {documents:other}
    app = createFamilaServer(rt,{token:'fixture'})
    const origin = 'https://test.example'
    mobile = mobileServer({origin,agentUrl:await app.listen({host:'127.0.0.1',port:0}),agentToken:'fixture',passphrase:'document-test-passphrase',releaseDir:dir})
    const login = await mobile.inject({method:'POST',url:'/session',headers:{origin},payload:{password:'document-test-passphrase'}})
    assert.equal(login.statusCode,204,login.body)
    const cookie = login.headers['set-cookie'].split(';')[0]
    const send = async text => {
      const id = randomUUID()
      const r = await mobile.inject({method:'POST',url:'/say',headers:{cookie,origin},payload:{id,text}})
      assert.equal(r.statusCode,202,r.body)
      return id
    }
    await send('请委派后台 Codex 用 Markdown 写一份三节的资料，介绍 Markdown 标题和列表写法，联网查证并附来源。第三节标题为「校验」，由 Codex 在执行端随机生成一个 VAL- 后接12个十六进制数字的校验串写进第三节。摘要和聊天都不提校验串。产物 report.md，完成后交付文档卡片。')
    const doc = await until('document card',async()=>{
      const row = (await db.all("SELECT * FROM chat_documents WHERE status='delivered' LIMIT 1"))[0]
      if (!row && (await db.all("SELECT id FROM background_tasks WHERE status='failed'")).length) throw Error('Codex job failed')
      return row
    })
    const marker = doc.markdown.match(/VAL-[0-9a-f]{12}/i)?.[0]
    assert.ok(marker)
    assert.ok(!doc.summary.includes(marker))
    const history = await db.all('SELECT content FROM interlude_script_entry')
    assert.ok(!JSON.stringify(history).includes(marker))
    assert.ok(!JSON.stringify(await db.all('SELECT payload FROM inbox')).includes(marker))
    assert.ok(!traces.some(t=>t.hasMarker))
    const snapshot = (await mobile.inject({url:'/chat/sync',headers:{cookie}})).json()
    assert.ok(snapshot.messages.some(m=>m.meta?.documents?.some(d=>d.id===doc.id)))
    const url = '/api/documents/'+doc.id
    assert.equal((await mobile.inject({url,headers:{cookie}})).json().markdown,doc.markdown)
    assert.equal((await mobile.inject({url:url+'?download=1',headers:{cookie}})).body,doc.markdown)
    assert.equal((await mobile.inject({url})).statusCode,401)
    assert.equal((await app.inject({url,headers:{authorization:'Bearer fixture','x-famila-user':'second','x-famila-role':'tester'}})).statusCode,404)
    const ordinary = await send('下午好，先聊句别的。')
    await until('ordinary conversation',async()=> (await db.all("SELECT status FROM inbox WHERE client_id=?",ordinary))[0]?.status === 'completed')
    assert.ok(!traces.some(t=>t.hasMarker),'ordinary turn must not carry document body')
    const follow = await send('请查阅刚才文档中标题为「校验」的那一节，准确告诉我校验串。')
    const replies = await until('section answer',async()=> {
      const rows = await db.all('SELECT o.content FROM outbox o JOIN inbox i ON i.batch_id=o.batch_id WHERE i.client_id=?',follow)
      return rows.length ? rows : null
    })
    assert.ok(replies.some(r=>r.content.includes(marker)),'reply must reproduce the marker from the section')
    assert.ok(traces.some(t=>t.tool))
    assert.ok(called.includes('deliver_document') && called.includes('read_document'))
    const jobsBefore = (await db.all('SELECT count(*) AS n FROM background_tasks'))[0].n
    const authorMessage = await send('请你亲自写一份关于整理书桌的 Markdown 文档，含标题和两节具体做法。第二节末尾自创一句独特的长句作为落款，摘要和聊天里都省略落款。')
    const direct = await until('directly authored document',async()=> {
      const [row] = await db.all("SELECT * FROM chat_documents WHERE task_id LIKE 'scene:%' AND status='delivered'")
      if (!row) {
        const [msg] = await db.all('SELECT status FROM inbox WHERE client_id=?',authorMessage)
        assert.ok(!['completed','failed'].includes(msg?.status),'direct author turn ended without its card')
      }
      return row
    })
    assert.ok(called.includes('author_document'))
    assert.equal((await db.all('SELECT count(*) AS n FROM background_tasks'))[0].n,jobsBefore)
    directMarker = direct.markdown.trim().split('\n').at(-1).trim()
    assert.ok(directMarker.length>=8 && !direct.summary.includes(directMarker))
    const directSnap = (await mobile.inject({url:'/chat/sync',headers:{cookie}})).json()
    assert.ok(directSnap.messages.some(m=>typeof m.content==='string' && m.content.trim().length>0 && m.content.trim().length<=160 && !m.content.includes(directMarker) && m.meta?.documents?.some(d=>d.id===direct.id)))
    assert.equal((await mobile.inject({url:'/api/documents/'+direct.id,headers:{cookie}})).json().markdown,direct.markdown)
    assert.equal((await app.inject({url:'/api/documents/'+direct.id,headers:{authorization:'Bearer fixture','x-famila-user':'second','x-famila-role':'tester'}})).statusCode,404)
    const next = await send('晚安，跟我道个晚安吧。')
    await until('ordinary turn after direct delivery',async()=> (await db.all('SELECT status FROM inbox WHERE client_id=?',next))[0]?.status==='completed')
    assert.ok(!traces.some(t=>t.carriesDirect))
    assert.ok(!JSON.stringify(await db.all('SELECT content FROM interlude_script_entry')).includes(directMarker))
    assert.ok(!JSON.stringify(await db.all('SELECT payload FROM inbox')).includes(directMarker))
    console.log('Google direct authoring, short reply, isolated card and clean follow-up passed.')
    console.log('Real Codex, isolated document, mobile card, download, private read and on-demand recall passed.')
  } finally {
    await mobile?.close()
    if (app) await app.close()
    else await rt?.close()
    await sibling?.close()
    await db.close()
  }
}
main().catch(e=>{ console.error(e); process.exitCode=1 })
