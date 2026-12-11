const assert = require('node:assert/strict')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')

const {
  familaMainPrompt,
  familaStylePrompt,
  familaStoryDefaults,
  testerStoryDefaults
} = require('../dist/runtime/hdsi/persona')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')

async function run() {
  // 1. Static assertions on owner/tester defaults & prompt overrides
  assert.ok(!familaStoryDefaults.characterProfile.includes('仿生身体'))
  assert.ok(!testerStoryDefaults.characterProfile.includes('仿生身体'))
  assert.ok(!testerStoryDefaults.characterProfile.includes('YZ'))
  assert.ok(!testerStoryDefaults.relationship.includes('YZ'))
  assert.ok(familaStylePrompt.includes('高克制微机械信号基线'))
  assert.ok(familaMainPrompt.includes('非人智能心智'))

  // 2. End-to-end worker verification: outbound HDSI system prompt carries familaMainPrompt & familaStylePrompt,
  //    NOT HDSI's default human-life drama stylePrompt ("现实主义生活剧本" / "身体感受").
  const seenSystemPrompts = []
  const mockModel = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    const sys = (body.messages || []).filter(m => m.role === 'system').map(m => m.content).join('\n')
    seenSystemPrompts.push(sys)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      choices: [{
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            script: '信息流切入问候信号。法弥拉给出极简确认：<say id="ack">在。</say>。',
            interaction: { seen: true, reply: { mode: 'immediate', content: '在。' } },
            alter: 0
          })
        }
      }]
    }))
  })
  await new Promise(resolve => mockModel.listen(0, '127.0.0.1', resolve))
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famila-persona-override-'))
  const runtime = await startHdsiRuntime(
    {
      dataDirectory: tmpDir,
      model: {
        vendor: 'openai',
        baseURL: `http://127.0.0.1:${mockModel.address().port}`,
        modelKey: 'mock-key',
        model: 'mock-model'
      }
    },
    {
      isolatedSqlite: true,
      mode: 'native',
      eventBatchWindowMs: 20,
      sceneActions: { tools: [] },
      userPortrait: false
    }
  )
  try {
    let reply = ''
    await runtime.sendMessage({ text: '在吗', requestId: 'persona-override-check-1' }, chunk => {
      if (chunk.type === 'text_delta' && chunk.content) reply += chunk.content
    })
    assert.equal(reply.trim(), '在。')
    assert.ok(seenSystemPrompts.length >= 1)
    assert.ok(seenSystemPrompts[0].includes('高克制微机械信号基线'), 'Expected custom familaStylePrompt in HDSI system prompt')
    assert.ok(seenSystemPrompts[0].includes('非人智能心智'), 'Expected custom familaMainPrompt in HDSI system prompt')
    assert.equal(seenSystemPrompts[0].includes('现实主义生活剧本'), false, 'Default HDSI human-life drama stylePrompt must be overridden')
  } finally {
    await runtime.close()
    await new Promise(resolve => { mockModel.closeAllConnections(); mockModel.close(resolve) })
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  console.log('persona-high-restraint.test.cjs: ALL PASSED')
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
