// One real Google runtime in a fresh schema on the remote famila_test database.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { mkdtemp } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { loadRuntimeConfig } = require('../dist/runtime/config')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const sharp=require('sharp')
const { resolveModelPoolProviders } = require('../dist/runtime/hdsi/modelPool')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')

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
  assert.ok(googlePool.length,'Configure the Google API for live sticker acceptance')
  assert.equal(core.model.vendor,'google','The main test runtime must use Google')
  console.log('Live sticker acceptance via Google:',googlePool.map(p=>p.model).join(', '))

  const schema = 'sticker_test_' + randomUUID().replaceAll('-','')
  console.log(schema)
  const db = await HdsiDatabase.postgres('test',console.error,{schema})
  let rt, app, mobile
  try {
    assert.equal((await db.all('SELECT current_database() AS n'))[0].n,'famila_test')
    const dir = await mkdtemp(join(tmpdir(),'famila-stickers-'))
    rt = await startHdsiRuntime({...core,dataDirectory:dir},{databaseSchema:schema,databaseStage:'test',mode:'native',sceneActions:{tools:[]},backgroundWork:{},userPortrait:false,modelPool:googlePool})

    const pool=rt.getModelPool(), request=pool.request.bind(pool)
    const calls=[],frames=[]
    pool.request=async(body,options)=>{
      frames.push(JSON.stringify(body.messages).includes('data:image/'))
      const r=await request(body,options)
      assert.equal(r.kind,'google')
      calls.push(...(r.payload.choices?.[0]?.message?.tool_calls || []).map(c=>c.function.name))
      return r
    }
    app=createFamilaServer(rt,{token:'fixture'})
    const origin='https://stickers.test'
    mobile=mobileServer({origin,agentUrl:await app.listen({host:'127.0.0.1',port:0}),agentToken:'fixture',releaseDir:dir,
      sessionSecret:randomUUID(),identities:[{userId:'yz',role:'owner',code:'owner-fixture'},{userId:'tester-01',role:'tester',code:'tester-fixture'}]})
    async function login(password){
      const r=await mobile.inject({method:'POST',url:'/session',headers:{origin},payload:{password}})
      assert.equal(r.statusCode,204);return {origin,cookie:r.headers['set-cookie'].split(';')[0]}
    }
    const owner=await login('owner-fixture'), tester=await login('tester-fixture')
    assert.equal((await mobile.inject({url:'/api/stickers/mind'})).statusCode,401)
    assert.equal((await mobile.inject({url:'/api/stickers/owner',headers:tester})).statusCode,403)
    const raw=await sharp({create:{width:130,height:100,channels:3,background:'red'}}).png().toBuffer()
    const upload=await mobile.inject({method:'POST',url:'/api/stickers/owner',headers:{...owner,'content-type':'application/octet-stream'},payload:raw})
    assert.equal(upload.statusCode,200,upload.body)
    async function send(text,stickerId){
      const id=randomUUID()
      const r=await mobile.inject({method:'POST',url:'/say',headers:owner,payload:{id,text,stickerId}})
      assert.equal(r.statusCode,202,r.body)
      await until('settled '+id,async()=>{
        const row=(await db.all('SELECT status FROM inbox WHERE client_id=?',id))[0]
        assert.notEqual(row?.status,'failed')
        return row?.status==='completed'
      })
    }
    await send('看看我发的这张表情包是什么颜色的？请把它收藏到你自己的表情包里，用画面真实的颜色写备注。',upload.json().id)
    const [item]=(await rt.stickers.list('mind')).items
    assert.ok(frames.includes(true))
    assert.ok(calls.includes('collect_mind_sticker'))
    assert.match(item.note,/红|red/i)
    frames.length=0
    await send('把你刚才收藏的那张表情包发过来给我看看。')
    assert.ok(calls.includes('send_mind_sticker'))
    const snap=(await mobile.inject({url:'/chat/sync',headers:owner})).json()
    assert.ok(snap.messages.some(m=>m.role==='assistant' && m.meta?.sticker?.id===item.id))
    assert.ok(snap.messages.some(m=>m.role==='user' && m.meta?.sticker?.id===upload.json().id))
    const image=await mobile.inject({url:'/api/stickers/mind/'+item.id,headers:owner})
    assert.equal(image.statusCode,200);assert.match(image.headers['content-type'],/image\/webp/)
    assert.ok(frames.length && !frames.includes(true))
    console.log('Passed: live Gemini vision, collection, sticker delivery, snapshot, access and text-only follow-up.')
  } finally {
    await mobile?.close();if(app)await app.close();else await rt?.close()
    await db.close()
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
