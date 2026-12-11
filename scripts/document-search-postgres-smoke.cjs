// Real HDSI turns against an isolated schema and the configured Google gateway.
const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const {mkdtemp} = require('node:fs/promises')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {loadRuntimeConfig} = require('../dist/runtime/config')
const {HdsiDatabase} = require('../dist/runtime/hdsi/hdsiDatabase')
const {resolveModelPoolProviders} = require('../dist/runtime/hdsi/modelPool')
const {startHdsiRuntime} = require('../dist/runtime/hdsi/hdsiRuntime')

async function main(){
  const {core}=loadRuntimeConfig()
  assert.equal(process.env.FAMILA_DB_ENV,'test')
  assert.notEqual(process.env.NODE_ENV,'production')
  const providers=resolveModelPoolProviders(core.model).filter(p=>p.kind==='google' && p.model==='gemini-4-hydrogen')
  assert.ok(providers.length)
  const schema='search_test_'+randomUUID().replaceAll('-','')
  const db=await HdsiDatabase.postgres('test',console.error,{schema})
  let rt
  try {
    assert.equal((await db.all('SELECT current_database() AS n'))[0].n,'famila_test')
    const dir=await mkdtemp(join(tmpdir(),'document-search-'))
    rt=await startHdsiRuntime({...core,dataDirectory:dir},{databaseSchema:schema,databaseStage:'test',mode:'native',sceneActions:{tools:[]},userPortrait:false,modelPool:providers})
    const marker='VAL-'+randomUUID().replaceAll('-','').slice(0,12).toUpperCase()
    const filler='测算采用分层抽样，并按不同日期校对公开资料。附录保留样本分组、采样间隔及四舍五入的说明，以便后续复核。'
    const markdown=['# 跨境交易模拟报告','## 时间表与资金流','推进时间表定为2028年第四季度。测算预计跨境ETF净流出为零，不发生资金外流。纽约证券交易所参加试点。',
      '## 定价','折溢价观察由香港交易所负责。', '## 校验','本次独立校验编号为 '+marker+'。上海证券交易所负责复核。',
      '## 方法附录',...Array.from({length:52},(_,i)=>'样本组'+i+'。'+filler)].join('\n\n')
    const {DocumentStore}=require('../dist/runtime/hdsi/documentStore')
    const store=new DocumentStore(db)
    store.search.services={...rt.documents.search.services}
    const embed=store.search.services.embed
    assert.ok(embed,'Google embedding service not configured')
    store.search.services.embed=async inputs=>{
      try{return await embed(inputs)}catch(error){console.error('Embedding batch',inputs.length,error.name,error.message);throw error}
    }
    const card=await store.draft(schema,{title:'跨境交易模拟报告',summary:'测试报告',markdown})
    await store.stage(schema,'交付。',[card.id])
    await db.transaction(q=>store.bind(q,schema,'交付。',randomUUID()))
    await store.search.drain()
    const counts=await db.all('SELECT embedding_model,embedding_json FROM chat_document_chunks WHERE doc_id=?',card.id)
    assert.ok(counts.length>5)
    assert.ok(counts.every(c=>c.embedding_model==='gemini-embedding-001' && JSON.parse(c.embedding_json).length===768),'real embeddings missing')
    console.log(schema,counts.length,'indexed chunks with real vectors')
    const third=await store.search.lookup({docId:card.id,section:'第三节',intent:'校验编号'})
    assert.match(third.results[0].sectionPath,/^S3 · /)
    assert.ok(third.results[0].excerpt.includes(marker))
    const fallback=await store.search.lookup({docId:card.id,section:'不存在的章节',intent:marker})
    assert.ok(fallback.sectionFallback && fallback.results[0].excerpt.includes(marker))
    const deep=await store.search.lookup({docId:card.id,mode:'deep',intent:'请逐字给出报告第三节的业务校验编号。'})
    assert.ok(deep.card?.includes(marker),'Deep reader must reproduce the exact business identifier')
    console.log('Passed third-section lookup, scoped fallback and exact Google deep-reader identifier.')
    const calls=[],observations=[]
    const pool=rt.getModelPool(),request=pool.request.bind(pool)
    pool.request=async(body,options)=>{
      assert.ok(!JSON.stringify(body.messages).includes(JSON.stringify(markdown).slice(1,-1)))
      for(const m of body.messages.filter(m=>m.role==='tool')){
        let obj;try{obj=JSON.parse(m.content)}catch{continue}
        if(!obj.note || !obj.mode)continue
        assert.ok((obj.results??[]).reduce((s,r)=>s+[...r.excerpt].length,0)<=750)
        assert.ok([...obj.card??''].length<=300)
        observations.push(obj.mode)
      }
      const r=await request(body,options)
      const message=r.payload.choices?.[0]?.message
      if(message?.tool_calls)console.log('tools',message.tool_calls.map(c=>[c.function?.name,c.function?.name==='read_document'?JSON.parse(c.function.arguments):null]))
      else if(body.tools){let final;try{final=JSON.parse(message.content)}catch{}
        console.log('scene response',final?.interaction?.reply?.mode,final?.interaction?.reply?.content?.length)}
      for(const call of r.payload.choices?.[0]?.message?.tool_calls??[])if(call.function.name==='read_document')calls.push(JSON.parse(call.function.arguments))
      return r
    }
    async function ask(text){
      console.log('Asking:',text)
      let answer=''
      await rt.sendMessage({text,requestId:randomUUID()},chunk=>{if(chunk.type==='text_delta')answer+=chunk.content})
      console.log('Observed modes:',observations.join(','),'reply length',answer.length)
      return answer
    }
    const first=await ask('请查阅跨境交易模拟报告：大概啥时候正式实施，资金会不会被抽走？请在同一句里同时告诉我时间和资金这两项，不要漏掉第二项。')
    assert.match(first,/2028/);assert.match(first,/第四季|四季度|Q4/i);assert.match(first,/零|不会|没有|不.*流出|不.*外流|净流出.{0,4}0|[无未].*(流出|外流)/)
    assert.ok(calls.some(c=>c.intent && c.mode!=='deep') && observations.includes('search'))
    assert.ok((await ask('请查阅报告第三节，准确告诉我校验编号。')).includes(marker))
    const global=await ask('请全文盘点这份报告：总共点名了哪几家交易所？请用完整名称列全。')
    for(const name of ['纽约','香港','上海'])assert.ok(global.includes(name),'missing '+name)
    const history=JSON.stringify(await db.all('SELECT content FROM interlude_script_entry'))
    assert.ok(!history.includes(filler))
    let leaked=false
    const inspect=pool.request.bind(pool)
    pool.request=async(body,options)=>{
      if(JSON.stringify(body.messages).includes(filler)||body.messages.some(m=>m.role==='tool' && m.content.includes('本轮核对参考')))leaked=true
      return inspect(body,options)
    }
    await ask('我们换个话题。早上好。')
    assert.equal(leaked,false)
    console.log('Passed semantic question, exact identifier, global inventory and follow-up isolation:',observations.join(','))
  }finally{try{await rt?.close()}finally{await db.close()}}
}
main().catch(e=>{console.error(e);process.exitCode=1})
