const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime.js')

test('HdsiRuntime triggers onFatal once when worker exits unexpectedly, and stays silent on clean close', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'famila-fatal-'))
  const model = { model: 'fixture', modelKey: 'fixture', baseURL: 'http://127.0.0.1:1' }
  const runtime1 = await startHdsiRuntime({ dataDirectory: dir + '-clean', model }, { isolatedSqlite: true, mode: 'native' })
  let cleanFatal = 0
  runtime1.onFatal(() => { cleanFatal++ })
  await runtime1.close()
  assert.equal(cleanFatal, 0)

  const runtime2 = await startHdsiRuntime({ dataDirectory: dir + '-crash', model }, { isolatedSqlite: true, mode: 'native' })
  const errors = []
  const triggered = new Promise(resolve => {
    runtime2.onFatal(error => {
      errors.push(error)
      resolve()
    })
  })
  runtime2.child.kill('SIGKILL')
  await triggered
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(errors.length, 1)
  assert.equal(runtime2.getStatus().accepting, false)
  await runtime2.close()
  rmSync(dir + '-clean', { recursive: true, force: true })
  rmSync(dir + '-crash', { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
})
