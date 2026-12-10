const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const http = require('node:http')
const fs = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const sharp = require('sharp')
const { mobileServer } = require('../apps/mobile-web/server.cjs')
const { Client } = require('pg')
const { createFamilaServer } = require('../dist/server')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { postgresConfig } = require('../dist/runtime/hdsi/postgres')

async function main() {
  process.loadEnvFile('.env')
  const schema = 'media_test_' + randomUUID().replaceAll('-', '')
  const directory = await fs.mkdtemp(join(tmpdir(), 'famila-media-'))
  const { host, port, user, password, database, ssl } = postgresConfig('test')
  const db = new Client({
    host,
    port,
    user,
    password,
    database,
    ssl,
    connectionTimeoutMillis: 8000
  })
  const servers = [],
    models = [],
    traces = []
  let core,
    failVision = false,
    revisitId,
    reopened = false
  const owner = { 'x-famila-user': 'yz', 'x-famila-role': 'owner' }
  try {
    await db.connect()
    assert.equal(
      (await db.query('select current_database() n')).rows[0].n,
      'famila_test'
    )
    for (const kind of ['google', 'dashscope']) {
      const server = http.createServer(async (req, res) => {
        let raw = ''
        for await (const chunk of req) raw += chunk
        const body = JSON.parse(raw)
        traces.push({
          kind,
          images: (raw.match(/data:image\/webp;base64,/g) || []).length,
          expired: raw.includes('图片已过期'),
          fallback: raw.includes('无法查看这张图片')
        })
        if (kind === 'google' && failVision) {
          res.writeHead(503).end()
          return
        }
        if (
          revisitId &&
          !reopened &&
          body.tools?.some((t) => t.function?.name === 'view_chat_image')
        ) {
          reopened = true
          res.setHeader('content-type', 'application/json')
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'tool_calls',
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'review_picture',
                        type: 'function',
                        function: {
                          name: 'view_chat_image',
                          arguments: JSON.stringify({ id: revisitId })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          )
          return
        }
        const content = JSON.stringify({
          script: '她发来一句回复。',
          interaction: {
            seen: true,
            reply: { mode: 'immediate', content: '已收到' }
          },
          alter: 0
        })
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            choices: [
              { finish_reason: 'stop', message: { role: 'assistant', content } }
            ]
          })
        )
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      servers.push(server)
      models.push({
        id: kind,
        label: kind,
        kind,
        model: kind,
        priority: models.length + 1,
        apiKey: 'fixture',
        baseURL: 'http://127.0.0.1:' + server.address().port
      })
    }
    async function start(databaseSchema) {
      return createFamilaServer(
        await startHdsiRuntime(
          {
            dataDirectory: directory,
            model: {
              vendor: 'openai',
              baseURL: models[0].baseURL,
              model: 'fixture',
              modelKey: 'fixture'
            }
          },
          {
            databaseSchema,
            databaseStage: 'test',
            mode: 'native',
            sceneActions: { tools: [] },
            modelPool: models,
            userPortrait: false
          }
        )
      )
    }
    core = await start(schema)
    const bytes = await sharp({
      create: { width: 1600, height: 800, channels: 3, background: 'red' }
    })
      .png()
      .toBuffer()
    async function upload() {
      const r = await core.inject({
        method: 'POST',
        url: '/media/upload',
        headers: { ...owner, 'content-type': 'application/octet-stream' },
        payload: bytes
      })
      assert.equal(r.statusCode, 200, r.body)
      return r.json()
    }
    async function turn(text, attachments) {
      traces.length = 0
      const id = randomUUID()
      const r = await core.inject({
        method: 'POST',
        url: '/events',
        headers: owner,
        payload: {
          events: [
            {
              id,
              type: 'user_message',
              source: 'mobile',
              payload: { text, attachments }
            }
          ]
        }
      })
      assert.equal(r.statusCode, 202, r.body)
      for (let i = 0; i < 180; i++) {
        const { rows } = await db.query(
          'select status,payload from ' + schema + '.inbox where client_id=$1',
          [id]
        )
        if (rows[0]?.status === 'completed') {
          assert.ok(!/base64|img_[a-f0-9]{32}/.test(rows[0].payload))
          return id
        }
        assert.notEqual(rows[0]?.status, 'failed')
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      throw Error('Timed out waiting for media reply')
    }
    const origin = 'https://media-test.example'
    const agentUrl = await core.listen({host:'127.0.0.1',port:0})
    const mobile = mobileServer({origin,agentUrl,agentToken:'fixture',passphrase:'media-test-passphrase',releaseDir:directory})
    let a
    try {
      const login = await mobile.inject({method:'POST',url:'/session',headers:{origin},payload:{password:'media-test-passphrase'}})
      assert.equal(login.statusCode,204)
      const cookie=login.headers['set-cookie'].split(';')[0]
      const uploadRequest = {method:'POST',url:'/api/media/upload',headers:{origin,'content-type':'application/octet-stream'},payload:bytes}
      assert.equal((await mobile.inject(uploadRequest)).statusCode,401)
      const response=await mobile.inject({...uploadRequest,headers:{...uploadRequest.headers,cookie}})
      assert.equal(response.statusCode,200,response.body)
      a=response.json()
      assert.equal((await mobile.inject({url:'/api/media/'+a.mediaId})).statusCode,401)
      assert.equal((await mobile.inject({url:'/api/media/'+a.mediaId,headers:{cookie}})).statusCode,200)
      assert.equal((await mobile.inject({method:'POST',url:'/say',headers:{cookie,origin},payload:{id:randomUUID(),attachments:Array(5).fill(a)}})).statusCode,400)
      const bad=await mobile.inject({...uploadRequest,headers:{...uploadRequest.headers,cookie},payload:Buffer.from('<svg/>')})
      assert.equal(bad.statusCode,415)
      const pending=await upload()
      const msg=await mobile.inject({method:'POST',url:'/say',headers:{cookie,origin},payload:{id:randomUUID(),attachments:[pending]}})
      assert.equal(msg.statusCode,202)
      for(let n=0;n<120;n++){
        const snapshot=(await mobile.inject({url:'/chat/sync',headers:{cookie}})).json()
        if(snapshot.messages.some(m=>m.status==='completed' && m.attachments?.some(p=>p.mediaId===pending.mediaId))) break
        if(n===119) throw Error('Mobile image not delivered')
        await new Promise(resolve=>setTimeout(resolve,500))
      }
      assert.match((await mobile.inject({url:'/',headers:{cookie}})).body,/data-attachments=/)
    } finally {await mobile.close()}
    assert.equal(a.width, 1280)
    const thumb = await core.inject({
      url: '/media/' + a.mediaId + '?thumb=1',
      headers: owner
    })
    assert.equal((await sharp(thumb.rawPayload).metadata()).width, 360)
    await turn('', [a])
    assert.ok(traces.some((t) => t.kind === 'google' && t.images === 1))
    await turn('继续')
    assert.ok(traces.every((t) => !t.images))
    revisitId = a.mediaId
    await turn('重新看一下刚才那张图')
    assert.ok(reopened && traces.some((t) => t.images === 1))
    assert.equal(traces[0].images, 0)
    revisitId = undefined
    await db.query(
      'update ' + schema + '.chat_media set expires=0 where id=$1',
      [a.mediaId]
    )
    reopened = false
    revisitId = a.mediaId
    await turn('再检查之前的照片')
    assert.ok(
      reopened &&
        traces.every((t) => !t.images) &&
        traces.some((t) => t.expired)
    )
    revisitId = undefined
    const b = await upload()
    failVision = true
    const c = await upload()
    await turn('比较这两张图', [b, c])
    assert.ok(traces.some((t) => t.kind === 'google' && t.images === 2))
    assert.ok(
      traces.some((t) => t.kind === 'dashscope' && !t.images && t.fallback)
    )
    await turn('冷却期再看图片', [await upload()])
    assert.ok(!traces.some(t => t.kind === 'google' && t.images))
    assert.ok(traces.some(t => t.kind === 'dashscope' && t.fallback))
    const { rows: degraded } = await db.query("SELECT severity,outcome,acknowledged FROM "+schema+".runtime_incidents WHERE source='vision'")
    assert.equal(degraded.length, 2)
    assert.ok(degraded.every(r => r.severity==='warn' && r.outcome==='recovered' && !r.acknowledged))
    await db.query(
      'update ' + schema + '.chat_media set expires=0 where id=$1',
      [a.mediaId]
    )
    assert.equal(
      (await core.inject({ url: '/media/' + a.mediaId, headers: owner }))
        .statusCode,
      410
    )
    const snap = (
      await core.inject({ url: '/chat/snapshot', headers: owner })
    ).json()
    assert.ok(
      snap.messages.some((m) =>
        m.attachments?.some(
          (p) => p.mediaId === a.mediaId && p.status === 'expired'
        )
      )
    )
    await core.close()
    core = await start(schema + '_b')
    assert.equal(
      (await core.inject({ url: '/media/' + b.mediaId, headers: owner }))
        .statusCode,
      404
    )
    if (process.argv.includes('--live')) {
      await core.close()
      const {
        resolveModelPoolProviders
      } = require('../dist/runtime/hdsi/modelPool')
      const live = resolveModelPoolProviders().find(
        (p) => p.kind === 'google' && p.model === 'gemini-4-hydrogen'
      )
      assert.ok(live, 'Gemini test credentials unavailable')
      const runtime = await startHdsiRuntime(
        {
          dataDirectory: directory,
          model: {
            vendor: 'google',
            baseURL: live.baseURL,
            modelKey: live.apiKey,
            model: live.model
          }
        },
        {
          databaseStage: 'test',
          databaseSchema: schema,
          mode: 'native',
          sceneActions: { tools: [] },
          modelPool: [live],
          userPortrait: false
        }
      )
      core = createFamilaServer(runtime)
      const photo = await upload()
      const requestId = await turn('只回答图片的主要颜色是什么。', [photo])
      const { rows } = await db.query(
        'select o.content from ' +
          schema +
          '.outbox o join ' +
          schema +
          '.inbox i on i.batch_id=o.batch_id where i.client_id=$1',
        [requestId]
      )
      assert.ok(
        rows.some((row) => /红|red/i.test(row.content)),
        'Live model did not identify the image'
      )
      console.log('Live gemini-4-hydrogen correctly identified the red image via HDSI and PostgreSQL.')
    }
    console.log(
      'PostgreSQL image admission, thumbnail, one-turn vision, text fallback, expiry and schema isolation passed.'
    )
  } finally {
    try {
      await core?.close()
    } finally {
      await db.end()
      for (const s of servers) await new Promise((resolve) => s.close(resolve))
      await fs.rm(directory, { recursive: true, force: true })
    }
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
