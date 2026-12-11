const {test}=require('node:test')
const assert=require('node:assert/strict')
const {HdsiDatabase}=require('../dist/runtime/hdsi/hdsiDatabase')
const {DocumentStore}=require('../dist/runtime/hdsi/documentStore')
const {splitDocument}=require('../dist/runtime/hdsi/documentSearch')

async function fixture(t){
  const db=HdsiDatabase.sqlite(':memory:')
  const store=new DocumentStore(db)
  await store.initialize()
  t.after(async()=>{await store.search.drain();await db.close()})
  async function put(title,markdown,deliver=true){
    const card=await store.draft(title,{title,markdown,summary:title})
    if(deliver){
      await store.stage(title,'好。',[card.id])
      await db.transaction(q=>store.bind(q,title,'好。',title))
    }
    return card.id
  }
  return {db,store,put}
}

test('splits sections, sentences, fenced blocks and large tables on row boundaries',()=>{
  const head='| 标识 | 值 |\n| --- | --- |'
  const rows=Array.from({length:65},(_,i)=>'| 2026Q4-'+i+' | 有效 |')
  const chunks=splitDocument('# 报告\n## 明细\n'+head+'\n'+rows.join('\n')+'\n\n### 示例\n```js\n# not heading\n\nconst n=123;\n```')
  assert.ok(chunks.every(c=>c.content.length<=500))
  const tables=chunks.filter(c=>c.section.includes('明细') && !c.section.includes('示例'))
  assert.ok(tables.length>1 && tables.every(c=>c.content.startsWith(head)))
  assert.deepEqual(tables.flatMap(c=>c.content.split('\n').slice(2)),rows)
  assert.ok(chunks.at(-1).content.includes('# not heading\n\nconst n=123'))
})

test('BM25 indexes drafts transactionally, backfills legacy rows, ranks exact matches and caps excerpts',async t=>{
  const {db,store,put}=await fixture(t)
  const code='VAL-3930C0E14303'
  const id=await put('报告','# 封面\n## 背景\n'+'前文无关。'.repeat(200)+'\n## 附录\n结论编号 '+code+'；证券代码 512480。')
  await db.run('DELETE FROM chat_document_chunks WHERE doc_id=?',id)
  const draft=await put('草稿','禁止公开的秘密编号 '+code,false)
  for(const intent of [code,'512480']){
    const found=await store.search.lookup({intent})
    assert.ok(found.results[0].excerpt.includes(intent))
    assert.ok(found.results.every(r=>r.docId===id))
    assert.ok(found.results.reduce((n,r)=>n+r.excerpt.length,0)<=750)
  }
  assert.deepEqual((await store.search.lookup({docId:draft,mode:'deep',intent:'秘密'})).results,[])
  const catalog=await store.search.lookup({mode:'catalog'})
  assert.equal(catalog.documents.length,1)
  assert.ok(catalog.documents[0].sections.some(s=>s.count>1))
  const page=await store.search.lookup({docId:id,section:'S1',offset:1})
  assert.ok(page.results.length && page.results.every(r=>r.chunkIndex>=1 && r.sectionPath.startsWith('S1 ·')))
})

test('semantic retrieval, unavailable embeddings, and bounded tenant-scoped deep reading',async t=>{
  const {store,put}=await fixture(t)
  const sibling=await fixture(t)
  await sibling.put('不相关的租户','隔离验证')
  await put('资料一','## 日期\n推进时间表：2026 Q4。\n## 明细\n编号：512480。')
  await put('资料二','第二份已交付文件。')
  await put('草稿','不可交付数据。',false)
  store.search.services={
    embed:async inputs=>inputs.map(s=>{
      const vector=Array(768).fill(0)
      vector[/什么时候落地|推进时间表/.test(s)?0:1]=1
      return vector
    }),
    read:async(intent,docs)=>{
      assert.equal(docs.length,2)
      assert.ok(!JSON.stringify(docs).includes('隔离验证')&&!JSON.stringify(docs).includes('不可交付'))
      return '核对卡'.repeat(150)
    }
  }
  const answer=await store.search.lookup({intent:'什么时候落地'})
  assert.match(answer.results[0].excerpt,/2026 Q4/)
  const card=await store.search.lookup({intent:'全文盘点',mode:'deep'})
  assert.equal([...card.card].length,300)
  assert.ok(!JSON.stringify(card).includes('推进时间表'))
  store.search.services.embed=async()=>{throw Error('timeout')}
  assert.match((await store.search.lookup({intent:'512480'})).results[0].excerpt,/512480/)
})

test('only sections with content consume ordinals; Chinese selectors and misses stay scoped',async t=>{
  const {db,store,put}=await fixture(t)
  const id=await put('报告','# 主标题\n## 范围\n内容甲\n## 空容器\n### 方法\n内容乙\n## 核验\n业务编号 VAL-123。')
  await put('另一份','其他文档也有 VAL-123。')
  const sections=async()=>(await store.search.lookup({mode:'catalog',docId:id})).documents[0].sections.map(s=>s.sectionPath)
  const expected=['S1 · 主标题 / 范围','S2 · 主标题 / 空容器 / 方法','S3 · 主标题 / 核验']
  assert.deepEqual(await sections(),expected)
  for(const section of ['第三节','第３章','s3','核验']){
    const found=await store.search.lookup({docId:id,section})
    assert.deepEqual(found.results.map(r=>r.sectionPath),[expected[2]])
  }
  const fallback=await store.search.lookup({docId:id,section:'第十二节',intent:'VAL-123'})
  assert.ok(fallback.sectionFallback)
  assert.deepEqual(fallback.results.map(r=>r.docId),[id])
  await db.run('DELETE FROM chat_document_index_migrations')
  for(const [i,path] of expected.entries()){
    await db.run('UPDATE chat_document_chunks SET section_path=?,embedding_json=? WHERE section_path=?',path.replace(/^S\d+/,'S'+(i+5)),'[]',path)
  }
  await store.initialize()
  await store.initialize()
  assert.deepEqual(await sections(),expected)
  assert.ok((await db.all('SELECT embedding_json FROM chat_document_chunks WHERE doc_id=?',id)).every(c=>c.embedding_json===null))
})

test('deep reader allows source identifiers and adds reasoning effort only on Google',async t=>{
  const {documentReader}=require('../dist/runtime/hdsi/documentSearch')
  const bodies=[]
  t.mock.method(global,'fetch',async(url,options)=>{
    bodies.push(JSON.parse(options.body))
    return Response.json({choices:[{message:{content:'核验 VAL-003。'}}]})
  })
  for(const kind of ['google','dashscope','openai']){
    const reader=documentReader({kind,model:'fixture',baseURL:'https://example.invalid',apiKey:'fixture'})
    assert.match(await reader.read('业务编号？',[{id:'doc_'+'a'.repeat(32),title:'核验',markdown:'VAL-003'}]),/VAL-003/)
    const body=bodies.at(-1)
    assert.equal(body.reasoning_effort,kind==='google'?'low':undefined)
    assert.match(body.messages[0].content,/业务编号/)
    assert.ok(!body.messages[1].content.includes('doc_'+'a'.repeat(32)))
  }
})
