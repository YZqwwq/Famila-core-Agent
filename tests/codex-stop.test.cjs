const assert = require('node:assert/strict')
const test = require('node:test')
const { BackgroundCodex } = require('../dist/runtime/tasks/backgroundCodex')

function cancellation(jobs = []) {
  const db = { all: async () => jobs }
  return new BackgroundCodex(db, {}, '').tools().find(tool => tool.toolId === 'cancel_codex')
}

test('an unsuccessful stop action cannot support a completed-stop reply', () => {
  const tool = cancellation()
  const scene = { userMessage: '把刚才的计时记录停掉', reply: '停了', observations: [] }
  assert.ok(tool.validateReply(scene))
  scene.observations.push({tool: tool.name, result: {ok: false}})
  assert.ok(tool.validateReply(scene))
  scene.observations.push({tool: tool.name, result: {accepted: true}})
  assert.ok(tool.validateReply(scene))
  scene.reply = '我已经发出停止请求。'
  assert.equal(tool.validateReply(scene), undefined)
})

test('a short reference shared by two active jobs cannot stop either', async () => {
  const jobs = ['a','b'].map(suffix => ({id: 'codex-' + 'f'.repeat(12) + suffix.repeat(52)}))
  const result = await cancellation(jobs).execute({编号: 'f'.repeat(12)}, {})
  assert.equal(result.ok, false)
})

test('a stop confirmation requires the original event id and a matching ledger entry', async () => {
  const { taskEventId } = require('../dist/runtime/tasks/taskCoordinator')
  const id = 'codex-' + 'a'.repeat(64)
  const calls = []
  const db = { all: async (_, task, revision) => {
    calls.push([task, revision])
    return revision === 3 ? [{ task_id: task }] : []
  } }
  const codex = new BackgroundCodex(db, {}, '')
  const event = { id: taskEventId(id, 3), type: 'agent_result', source: 'background_tasks',
    payload: { taskId: id, status: 'cancelled', revision: 3 } }
  assert.deepEqual(await codex.confirmedStops([event, { ...event, id: 'other' },
    { ...event, source: 'other' }, { ...event, payload: { ...event.payload, status: 'running' } },
    { ...event, id: taskEventId(id, 4), payload: { ...event.payload, revision: 4 } }]), ['a'.repeat(12)])
  assert.deepEqual(calls, [[id, 3], [id, 4]])
})

test('a confirmed stop revises a silent scene while an ordinary receipt can remain silent', async () => {
  const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
  const http = require('node:http')
  const drafts = []
  const provider = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const messages = JSON.parse(body).messages
    const retry = messages.some(m => m.role === 'assistant')
    const content = '计时那件事已经停下来了。'
    const scene = retry ? { script: '她发来一句：' + content, interaction: { reply: { mode: 'immediate', content } } }
      : { script: '她看了眼屏幕。', interaction: { reply: { mode: 'none' } } }
    drafts.push(scene)
    res.end(JSON.stringify({ choices: [{message: {content: JSON.stringify(scene)}}] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const db = { transaction: async fn => fn(async () => ({rows: []})) }
  const gateway = new SceneGateway({baseURL: 'http://127.0.0.1:' + provider.address().port},
    db, {tools: []}, undefined, async events => events[0].confirmed ? ['abc'] : [])
  try {
    const { baseURL, modelKey } = await gateway.start()
    for (const phase of ['intent-due', 'user-message']) {
      for (const confirmed of [false, true]) {
        const offset = drafts.length
        const context = { authoringWindow: { phase }, incomingEvent: { event: { batch: { events: [{confirmed}] } } } }
        const res = await fetch(baseURL + '/chat/completions', {method:'POST', headers:{authorization:'Bearer ' + modelKey},
          body: JSON.stringify({messages:[{role:'system',content:'living stage script'}, {role:'user',content:JSON.stringify(context)}]})})
        assert.equal(res.status, 200)
        const reply = JSON.parse((await res.json()).choices[0].message.content).interaction.reply
        assert.equal(reply.mode, confirmed ? 'immediate' : 'none')
        assert.equal(drafts.length - offset, confirmed ? 2 : 1)
      }
    }
  } finally {
    await gateway.close()
    await new Promise(resolve => provider.close(resolve))
  }
})

test('a durable stop survives premature prose or a provider failure without a second stop or bubble', async () => {
  const http = require('node:http')
  const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
  let responseMode, executed
  const provider = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const {messages} = JSON.parse(raw)
    const afterTool = messages.some(m => m.role === 'tool')
    if (afterTool && responseMode === 'offline') { res.writeHead(503).end(); return }
    const message = afterTool ? {content: JSON.stringify({script:'她回复已经停了。',
      interaction:{seen:true,reply:{mode:'immediate',content:'停了'}}})}
      : {content:null,tool_calls:[{id:'stop',type:'function',function:{name:'cancel_codex',arguments:'{"编号":"abcd"}'}}]}
    res.end(JSON.stringify({choices:[{message,finish_reason:afterTool?'stop':'tool_calls'}]}))
  })
  await new Promise(resolve => provider.listen(0,'127.0.0.1',resolve))
  const tool = {...cancellation(), execute: async () => { executed++; return {accepted:true,taskId:'codex-abcd'} }}
  const db = {all:async()=>[],run:async()=>({changes:1}),transaction:async fn=>fn(async()=>({rows:[]}))}
  const gateway = new SceneGateway({baseURL:'http://127.0.0.1:'+provider.address().port},db,{tools:[tool]})
  try {
    const {baseURL,modelKey} = await gateway.start()
    for (responseMode of ['premature','offline']) {
      executed = 0
      const context = {authoringWindow:{phase:'user-message'},incomingEvent:{event:{content:'停掉任务'}}}
      const res = await fetch(baseURL+'/chat/completions',{method:'POST',headers:{authorization:'Bearer '+modelKey},
        body:JSON.stringify({messages:[{role:'system',content:'living stage script'},{role:'user',content:JSON.stringify(context)}]})})
      assert.equal(res.status,200)
      const scene = JSON.parse((await res.json()).choices[0].message.content)
      assert.equal(scene.interaction.reply.mode,'none')
      assert.match(scene.script,/停止请求已登记/)
      assert.equal(executed,1)
    }
  } finally { await gateway.close(); await new Promise(resolve=>provider.close(resolve)) }
})

test('describing a Codex assignment as accepted requires a dispatch receipt', () => {
  const dispatch = new BackgroundCodex({}, {}, '').tools().find(t => t.toolId === 'dispatch_codex')
  const scene = {userMessage:'请再让 Codex 做一个独立的后台计时记录。',reply:'好',
    script:'她点下提交。系统回执显示已受理。',observations:[]}
  assert.ok(dispatch.validateReply(scene))
  assert.equal(dispatch.validateReply({...scene,reply:'要记多久？',script:'她想先看看时间。'}),undefined)
  assert.equal(dispatch.validateReply({...scene,observations:[{tool:dispatch.name,result:{accepted:true}}]}),undefined)
})
