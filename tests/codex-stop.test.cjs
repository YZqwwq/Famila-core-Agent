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
