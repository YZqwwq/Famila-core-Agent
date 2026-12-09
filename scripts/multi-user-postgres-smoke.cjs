'use strict'
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createServer } = require('node:http')
const { Client } = require('pg')
const { postgresConfig } = require('../dist/runtime/hdsi/postgres')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const { schemaForUser } = require('../dist/runtime/hdsi/tenantManager')

async function main() {
  process.loadEnvFile('.env')
  const { host, port, database, user, password, ssl } = postgresConfig('test')
  const client = new Client({ host, port, database, user, password, ssl, connectionTimeoutMillis: 8000 })
  const accounts = ['tester-01', 'tester_01'].map(userId => ({
    schema: schemaForUser(userId), requestId: randomUUID(), text: '隔离验收 ' + randomUUID()
  }))
  const schemas = accounts.map(account => account.schema)
  assert.equal(new Set(schemas).size, 2)
  const directory = await mkdtemp(join(tmpdir(), 'famila-isolation-'))
  const provider = createServer((req, res) => {
    req.resume()
    res.setHeader('Content-Type', 'application/json')
    const content = JSON.stringify({ script: '她发了一条回复。', alter: 0,
      interaction: { seen: true, reply: { mode: 'immediate', content: '已收到' } } })
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] }))
  })
  try {
    await client.connect()
    assert.equal((await client.query('SELECT current_database() AS name')).rows[0].name, 'famila_test')
    await new Promise((resolve, reject) => provider.once('error', reject).listen(0, '127.0.0.1', resolve))
    for (const { schema, requestId, text } of accounts) {
      const runtime = await startHdsiRuntime({ dataDirectory: join(directory, schema),
        model: { vendor: 'openai', baseURL: 'http://127.0.0.1:' + provider.address().port, model: 'fixture', modelKey: 'fixture' }
      }, { mode: 'native', databaseStage: 'test', databaseSchema: schema, userPortrait: false })
      try { await runtime.sendMessage({ requestId, text }) } finally { await runtime.close() }
    }
    const catalog = await client.query('SELECT schema_name FROM information_schema.schemata WHERE schema_name=ANY($1)', [schemas])
    assert.deepEqual(catalog.rows.map(row => row.schema_name).sort(), [...schemas].sort())
    for (const schema of [...schemas, 'famila']) {
      const rows = await client.query('SELECT client_id, text FROM "' + schema + '".inbox WHERE client_id=ANY($1) OR text=ANY($2)',
        [accounts.map(a => a.requestId), accounts.map(a => a.text)])
      assert.deepEqual(rows.rows, accounts.filter(a => a.schema === schema).map(a => ({ client_id: a.requestId, text: a.text })))
      console.log(schema, rows.rowCount, 'matching messages')
    }
  } finally {
    await client.end()
    if (provider.listening) await new Promise(resolve => provider.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
