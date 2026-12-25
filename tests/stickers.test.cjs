const test=require('node:test')
const assert=require('node:assert/strict')
const {mkdtemp,rm,stat}=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const sharp=require('sharp')
const {HdsiDatabase}=require('../dist/runtime/hdsi/hdsiDatabase')
const {StickerStore}=require('../dist/runtime/hdsi/stickerStore')
const {createFamilaServer}=require('../dist/server')
const {mobileServer}=require('../apps/mobile-web/server.cjs')

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'sticker-unit-')),db=HdsiDatabase.sqlite(':memory:')
  const store=new StickerStore(db,dir,{},false)
  await store.initialize()
  t.after(async()=>{await db.close();await rm(dir,{recursive:true,force:true})})
  return {store,db,dir}
}
const picture=n=>sharp({create:{width:11+n,height:16,channels:3,background:'orange'}}).png().toBuffer()
test('owner and mind quotas, authorized copies, replacement and durable delivery',async t=>{
  const {store,db}=await fixture(t)
  const {formatMindStickerIndex}=require('../dist/runtime/hdsi/stickerStore')
  const now=Date.UTC(2026,11,25,10,0,0)
  const formatted=formatMindStickerIndex([
    {id:'mstk_'+'1'.repeat(32),note:'捂脸叹气-亏钱安慰用',useCount:0,lastUsed:0},
    {id:'mstk_'+'2'.repeat(32),note:'偷笑得意-调侃时用',useCount:2,lastUsed:now-5*60_000},
    {id:'mstk_'+'3'.repeat(32),note:'举牌加油-打气用',useCount:4,lastUsed:now-3*3600_000},
    {id:'mstk_'+'4'.repeat(32),note:'瘫倒摆烂-摸鱼用',useCount:7,lastUsed:now-72*3600_000}
  ],now)
  assert.ok(formatted.includes('捂脸叹气-亏钱安慰用（未用过）'))
  assert.ok(formatted.includes('偷笑得意-调侃时用（刚发过，累计2次）'))
  assert.ok(formatted.includes('举牌加油-打气用（今天发过，累计4次）'))
  assert.ok(formatted.includes('瘫倒摆烂-摸鱼用（用过7次）'))
  const owned=[]
  for(let i=0;i<20;i++)owned.push((await store.upload(await picture(i))).id)
  const extra=await picture(21)
  await assert.rejects(store.upload(extra),{statusCode:409})
  await assert.rejects(store.collectForMind('owner_sticker',owned[0],'备注'),{statusCode:404})
  await assert.rejects(store.checkSend(owned[0]),{statusCode:404})
  const collected=[]
  for(let i=0;i<31;i++){
    let id=owned[i]
    if(!id){
      await store.remove('owner',owned[i-20])
      id=(await store.upload(await picture(i))).id
    }
    await db.transaction(q=>store.receive(q,'m'+i,id))
    const result=await store.collectForMind('owner_sticker',id,'备注'+i)
    if(i<30)collected.push(result.id)
    else {
      assert.equal(result.reason,'full')
      const replacement=await store.collectForMind('owner_sticker',id,'新备注',collected[29])
      assert.equal(replacement.count,30)
      await assert.rejects(store.read('mind',collected[29]),{statusCode:404})
    }
  }
  assert.ok((await store.read('mind',collected[0])).length)
  await assert.rejects(db.transaction(q=>store.receive(q,'wrong',collected[0])),{statusCode:400})
  await store.stage('batch','[表情包]',collected[0])
  assert.equal(await db.transaction(q=>store.bind(q,'batch','其他','key0')),undefined)
  assert.equal((await db.transaction(q=>store.bind(q,'batch','[表情包]','key1'))).id,collected[0])
  assert.equal(await db.transaction(q=>store.bind(q,'batch','[表情包]','key2')),undefined)
  assert.equal((await store.list('mind')).items.find(i=>i.id===collected[0]).useCount,1)
})
test('animated WebP retains distinct frames; thumbnail is still and files are private',async t=>{
  const {store,dir}=await fixture(t)
  const gif=await sharp(Buffer.concat([Buffer.alloc(24,50),Buffer.alloc(24,220)]),{raw:{width:2,height:8,pageHeight:4,channels:3}}).gif({delay:[100,150]}).toBuffer()
  const {id}=await store.upload(gif)
  const meta=await sharp(await store.read('owner',id),{animated:true}).metadata()
  assert.equal(meta.pages,2);assert.equal(meta.pageHeight,4)
  assert.equal((await store.list('owner')).items[0].animated,1)
  assert.equal((await sharp(await store.read('owner',id,true)).metadata()).pages??1,1)
  assert.equal((await stat(join(dir,'owner',id+'.webp'))).mode&0o777,0o600)
  assert.equal((await stat(join(dir,'owner'))).mode&0o777,0o700)
  await assert.rejects(store.upload(Buffer.from('invalid image')),{statusCode:415})
  for(const url of ['http://example.org','https://127.0.0.1','https://169.254.169.254','https://10.0.0.1','https://[::1]'])
    await assert.rejects(store.collectForMind('url',url,'无图'),{statusCode:400})
})
test('sticker library routes and mobile sending enforce one-way owner access',async t=>{
  const {store,dir}=await fixture(t)
  const runtime={getStatus:()=>({accepting:true}),stickers:store,drain:async()=>{},close:async()=>{}}
  const app=createFamilaServer(runtime),origin='https://sticker.example'
  const mobile=mobileServer({origin,agentUrl:await app.listen({host:'127.0.0.1',port:0}),agentToken:'fixture',releaseDir:dir,
    sessionSecret:'private-session-secret',identities:[{userId:'yz',role:'owner',code:'owner-test'},{userId:'tester-01',role:'tester',code:'tester-test'}]})
  t.after(async()=>{await mobile.close();await app.close()})
  async function login(password){
    const r=await mobile.inject({method:'POST',url:'/session',headers:{origin},payload:{password}})
    return {origin,cookie:r.headers['set-cookie'].split(';')[0]}
  }
  const owner=await login('owner-test'),tester=await login('tester-test')
  for(const [method,url] of [['GET','/stickers/owner'],['POST','/stickers/owner'],['DELETE','/stickers/owner/ostk_x'],['GET','/stickers/owner/ostk_x'],['GET','/stickers/mind'],['GET','/stickers/mind/mstk_x']]){
    const data=method==='POST'?{payload:await picture(1)}:{}
    const headers=method==='POST'?{'content-type':'application/octet-stream'}:{}
    assert.equal((await app.inject({method,url,...data,headers:{...headers,'x-famila-user':'tester-01','x-famila-role':'tester'}})).statusCode,403)
    assert.equal((await mobile.inject({method,url:'/api'+url,...data,headers:{...tester,...headers}})).statusCode,403)
  }
  const r=await mobile.inject({url:'/api/stickers/owner',method:'POST',headers:{...owner,'content-type':'application/octet-stream'},payload:await picture(1)})
  assert.equal(r.statusCode,200,r.body)
  assert.equal((await mobile.inject({url:'/api/stickers/owner/'+r.json().id,method:'DELETE',headers:owner})).statusCode,204)
  assert.equal((await mobile.inject({url:'/say',method:'POST',headers:owner,payload:{stickerId:'mstk_'+'a'.repeat(32)}})).statusCode,400)
})

test('gateway keeps sticker catalog textual and rejects internal IDs and unbound sends', async t => {
  const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
  const { store, db } = await fixture(t)
  const ownerId = (await store.upload(await picture(1))).id
  await db.transaction(q => store.receive(q, 'earlier', ownerId))
  const mindId = (await store.collectForMind('owner_sticker', ownerId, '温暖')).id
  const replies = [mindId, ownerId, '[表情包]', '在。']
  let calls = 0
  const pool = {
    primaryProvider: () => ({model:'fixture'}),
    confirmPrimarySuccess() {},
    async request(body) {
      const context = JSON.stringify(body.messages)
      assert.ok(context.includes(mindId) && context.includes('温暖'))
      assert.ok(!context.includes('data:image/'))
      const content = replies[calls++]
      return {kind:'google',providerId:'fixture',model:'fixture',failovers:0,payload:{
        choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({
          script: '她发出去一句：' + content, interaction:{seen:true,reply:{mode:'immediate',content}}
        })}}]
      }}
    }
  }
  const gateway = new SceneGateway({}, db, {tools:[]}, undefined, undefined, undefined, pool,
    undefined, undefined, undefined, undefined, undefined, store)
  try {
    const {baseURL, modelKey} = await gateway.start()
    const context = {authoringWindow:{phase:'user-message'}, incomingEvent:{event:{batch:{id:'now',events:[
      {id:'now',type:'user_message',payload:{text:'在吗'}}
    ]}}}}
    const res = await fetch(baseURL+'/chat/completions', {method:'POST', headers:{authorization:'Bearer '+modelKey},
      body:JSON.stringify({messages:[{role:'system',content:'living stage script'},{role:'user',content:JSON.stringify(context)}]})})
    assert.equal(res.status, 200)
    const final = JSON.parse((await res.json()).choices[0].message.content)
    assert.equal(final.interaction.reply.content, '在。')
    assert.equal(calls, replies.length)
  } finally {
    await gateway.close()
  }
})
