const test = require('node:test')
const assert = require('node:assert/strict')
const { DocumentStore } = require('../dist/runtime/hdsi/documentStore')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')

test('a document becomes readable only on its exact delivered reply; metadata and directory omit body', async t => {
  const db = HdsiDatabase.sqlite(':memory:')
  t.after(()=>db.close())
  const store = new DocumentStore(db)
  await store.initialize()
  const body = '# Report\n## First\nPublic fact\n## Third\nPrivate body marker.'
  const receive = () => db.transaction(query=>DocumentStore.receive(query,'task','Short summary',[{title:'Report',markdown:body}]))
  const [card] = await receive()
  assert.deepEqual(await receive(),[card])
  await assert.rejects(db.transaction(q=>DocumentStore.receive(q,'task','Short summary',[{title:'Report',markdown:'Changed'}])))
  assert.ok(!JSON.stringify(card).includes('marker'))
  assert.equal(await store.read(card.id),undefined)
  await store.stage('batch','已整理。',[card.id])
  const bind = (batch, text, key)=>db.transaction(query=>store.bind(query,batch,text,key))
  assert.deepEqual(await bind('other','已整理。','wrong'),[])
  assert.deepEqual(await bind('batch','其他回复','other'),[])
  assert.deepEqual(await bind('batch','已整理。','message'),[card])
  assert.deepEqual(await bind('batch','已整理。','again'),[])
  assert.equal((await store.read(card.id)).markdown,body)
  assert.ok(!JSON.stringify(await store.inspect()).includes('marker'))
  const result = await store.inspect(card.id,'third')
  assert.ok(result.excerpt.includes('marker'))
  assert.ok(!result.excerpt.includes('Public fact'))
  const longBody = '# 长报告\n## 深度分析\n' + '前文铺垫内容。'.repeat(120) + '\n关键核验结论：DEEP-WINDOW-9981。\n' + '后文补充说明。'.repeat(120)
  const [longCard] = await db.transaction(q=>DocumentStore.receive(q,'long-task','长报告摘要',[{title:'长报告',markdown:longBody}]))
  await store.stage('long-batch','我找了些资料。',[longCard.id])
  await db.transaction(q=>store.bind(q,'long-batch','我找了些资料。','long-msg'))
  const focused = await store.inspect(longCard.id,'DEEP-WINDOW-9981')
  assert.ok(focused.excerpt.includes('DEEP-WINDOW-9981'))
  assert.ok(focused.excerpt.length <= 710)
  assert.equal(focused.truncated,true)
  assert.deepEqual(await store.inspect('doc_'+'a'.repeat(32)),[])
  await assert.rejects(db.transaction(q=>DocumentStore.receive(q,'big','summary',[{title:'Big',markdown:'图'.repeat(22000)}])))
})

test('direct authoring stages one private draft per batch and preserves it on retry', async t => {
  const db = HdsiDatabase.sqlite(':memory:')
  t.after(()=>db.close())
  const store = new DocumentStore(db)
  await store.initialize()
  const fields = {title:'书桌',summary:'两项做法',markdown:'# 书桌\n正文'}
  await store.author('batch','整理好了。',fields,[])
  await store.author('batch','整理好了。',{...fields,markdown:'重试时的另一稿'},[])
  const [row] = await db.all('SELECT id FROM chat_documents')
  assert.equal(await store.read(row.id),undefined)
  const cards = await db.transaction(q=>store.bind(q,'batch','整理好了。','reply'))
  assert.equal(cards.length,1)
  assert.equal((await store.read(row.id)).markdown,fields.markdown)
  await assert.rejects(store.author('other','整理好了。',{...fields,markdown:'图'.repeat(22000)},[]))
})

test('requesting a new document keeps other tools open, avoids false section read, and preserves authentic script', async () => {
  const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
  const db = HdsiDatabase.sqlite(':memory:')
  const store = new DocumentStore(db)
  await store.initialize()
  await store.author('old-batch','整理好了。',{title:'旧资料',summary:'旧摘要',markdown:'# 旧资料'},[])
  await db.transaction(q=>store.bind(q,'old-batch','整理好了。','old-reply'))
  const fields = {title:'新资料',summary:'书桌收纳',markdown:'## 第二节\n只在新文档中出现的原文。'}
  let calls = 0
  const pool = {
    primaryProvider:()=>({model:'fixture'}),
    confirmPrimarySuccess:()=>{},
    request:async body=>{
      calls++
      if (calls === 1) {
        const names = body.tools.map(t=>t.function.name)
        assert.ok(names.includes('author_document'))
        assert.ok(names.includes('read_document'))
        assert.equal(body.tool_choice,'auto')
        return {kind:'google',providerId:'fixture',model:'fixture',failovers:0,payload:{choices:[
          {finish_reason:'tool_calls',message:{tool_calls:[{id:'author',function:{name:'author_document',arguments:JSON.stringify(fields)}}]}}
        ]}}
      }
      assert.ok(!body.tools.map(t=>t.function.name).includes('author_document'))
      assert.ok(JSON.stringify(body.messages).includes('第二节'),'round 2 should receive section outline headings')
      assert.ok(!JSON.stringify(body.messages).includes('只在新文档中出现的原文'),'round 2 must not carry authored markdown body')
      return {kind:'google',providerId:'fixture',model:'fixture',failovers:0,payload:{choices:[
        {finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({
          script:'她将书桌收纳的几个要点收进文档，内心保持安静，只发去一句简短提示。',
          interaction:{seen:true,reply:{mode:'immediate',content:'整理好了。'}},
          alter:0
        })}}
      ]}}
    }
  }
  const gateway = new SceneGateway({},db,{tools:[]},undefined,undefined,undefined,pool,undefined,undefined,undefined,undefined,store)
  try {
    const {baseURL,modelKey} = await gateway.start()
    const context = {authoringWindow:{phase:'user-message'},incomingEvent:{event:{batch:{id:'new-batch',events:[
      {id:'msg',type:'user_message',payload:{text:'请你亲自写一份文档，第二节介绍书桌收纳。'}}
    ]}}}}
    const response = await fetch(baseURL+'/chat/completions',{method:'POST',headers:{authorization:'Bearer '+modelKey},
      body:JSON.stringify({messages:[{role:'system',content:'living stage script'},{role:'user',content:JSON.stringify(context)}]})})
    assert.equal(response.status,200)
    const text = (await response.json()).choices[0].message.content
    const parsed = JSON.parse(text)
    assert.equal(parsed.interaction.reply.content,'整理好了。')
    assert.ok(parsed.script.includes('内心保持安静'))
    assert.ok(!text.includes('只在新文档中出现的原文'))
    assert.equal(calls,2)
    const cards = await db.transaction(q=>store.bind(q,'new-batch','整理好了。','new-reply'))
    assert.equal(cards.length,1)
    assert.equal(cards[0].title,'新资料')
  } finally {
    await gateway.close()
    await db.close()
  }
})

test('intent-due Codex document delivery lets the mind write its authentic script after binding', async () => {
  const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
  const db = HdsiDatabase.sqlite(':memory:')
  const store = new DocumentStore(db)
  await store.initialize()
  const [card] = await db.transaction(q=>DocumentStore.receive(q,'codex-1','简短摘要',[{title:'外部调研',markdown:'# 外部调研\n## 传导路径\n正文内容'}]))
  let calls = 0
  const pool = {
    primaryProvider:()=>({model:'fixture'}),
    confirmPrimarySuccess:()=>{},
    request:async body=>{
      calls++
      if (calls === 1) {
        assert.equal(body.tool_choice.function.name,'deliver_document')
        assert.ok(JSON.stringify(body.messages).includes('传导路径'))
        assert.ok(!JSON.stringify(body.messages).includes('正文内容'))
        return {kind:'google',providerId:'fixture',model:'fixture',failovers:0,payload:{choices:[
          {finish_reason:'tool_calls',message:{tool_calls:[{id:'deliv',function:{name:'deliver_document',arguments:JSON.stringify({docId:card.id})}}]}}
        ]}}
      }
      assert.equal(body.tool_choice,'auto')
      assert.ok(JSON.stringify(body.messages).includes('传导路径'))
      assert.ok(!JSON.stringify(body.messages).includes('正文内容'))
      return {kind:'google',providerId:'fixture',model:'fixture',failovers:0,payload:{choices:[
        {finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({
          script:'后台回执到达，她快速扫过摘要后将文档推给对方。',
          interaction:{seen:false,reply:{mode:'immediate',content:'我找了些资料。'}},
          alter:0
        })}}
      ]}}
    }
  }
  const gateway = new SceneGateway({},db,{tools:[]},undefined,undefined,undefined,pool,undefined,undefined,undefined,undefined,store)
  try {
    const {baseURL,modelKey} = await gateway.start()
    const context = {authoringWindow:{phase:'intent-due'},incomingEvent:{event:{batch:{id:'due-batch',events:[
      {id:'ev1',type:'agent_result',source:'background_tasks',payload:{status:'completed',summary:JSON.stringify({documents:[card]})}}
    ]}}}}
    const response = await fetch(baseURL+'/chat/completions',{method:'POST',headers:{authorization:'Bearer '+modelKey},
      body:JSON.stringify({messages:[{role:'system',content:'living stage script'},{role:'user',content:JSON.stringify(context)}]})})
    assert.equal(response.status,200)
    const parsed = JSON.parse((await response.json()).choices[0].message.content)
    assert.equal(parsed.interaction.reply.content,'我找了些资料。')
    assert.ok(parsed.script.includes('快速扫过摘要'))
    assert.equal(calls,2)
    const bound = await db.transaction(q=>store.bind(q,'due-batch','我找了些资料。','due-reply'))
    assert.equal(bound.length,1)
    assert.equal(bound[0].id,card.id)
  } finally {
    await gateway.close()
    await db.close()
  }
})

test('gateway rejects script that copies authored document body verbatim and requires clean rewrite', async () => {
  const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
  const db = HdsiDatabase.sqlite(':memory:')
  const store = new DocumentStore(db)
  await store.initialize()
  const secretLine = '这是一句绝对不能落入内世界剧本的文档正文落款。'
  const fields = {title:'工作流清单',summary:'三步流程摘要',markdown:`# 工作流清单\n## 正文\n${secretLine}`}
  let calls = 0
  const pool = {
    primaryProvider:()=>({model:'fixture'}),
    confirmPrimarySuccess:()=>{},
    request:async body=>{
      calls++
      if (calls === 1) {
        return {kind:'google',providerId:'fixture',model:'fixture',failovers:0,payload:{choices:[
          {finish_reason:'tool_calls',message:{tool_calls:[{id:'author',function:{name:'author_document',arguments:JSON.stringify(fields)}}]}}
        ]}}
      }
      assert.ok(!JSON.stringify(body.messages).includes(secretLine),'authored markdown must never re-enter prompt')
      if (calls === 2) {
        // Simulate a model attempting to leak verbatim document body into script.
        return {kind:'google',providerId:'fixture',model:'fixture',failovers:0,payload:{choices:[
          {finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({
            script:`她在内心复述了一遍正文：${secretLine}`,
            interaction:{seen:true,reply:{mode:'immediate',content:'整理好了。'}},
            alter:0
          })}}
        ]}}
      }
      return {kind:'google',providerId:'fixture',model:'fixture',failovers:0,payload:{choices:[
        {finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({
          script:'她把清单收进了独立文档，只在界面上发去一句简短提示。',
          interaction:{seen:true,reply:{mode:'immediate',content:'整理好了。'}},
          alter:0
        })}}
      ]}}
    }
  }
  const gateway = new SceneGateway({},db,{tools:[]},undefined,undefined,undefined,pool,undefined,undefined,undefined,undefined,store)
  try {
    const {baseURL,modelKey} = await gateway.start()
    const context = {authoringWindow:{phase:'user-message'},incomingEvent:{event:{batch:{id:'leak-guard-batch',events:[
      {id:'msg',type:'user_message',payload:{text:'帮我列个简单的三步工作流框架。'}}
    ]}}}}
    const response = await fetch(baseURL+'/chat/completions',{method:'POST',headers:{authorization:'Bearer '+modelKey},
      body:JSON.stringify({messages:[{role:'system',content:'living stage script'},{role:'user',content:JSON.stringify(context)}]})})
    assert.equal(response.status,200)
    const parsed = JSON.parse((await response.json()).choices[0].message.content)
    assert.equal(calls,3)
    assert.ok(!parsed.script.includes(secretLine))
    assert.equal(parsed.interaction.reply.content,'整理好了。')
  } finally {
    await gateway.close()
    await db.close()
  }
})
