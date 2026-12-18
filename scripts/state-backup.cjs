// Encrypted PostgreSQL data snapshot. No credential is passed to child processes.
const { Client } = require('pg')
const { createCipheriv, createDecipheriv, randomBytes, randomUUID, createHash } = require('node:crypto')
const { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } = require('node:fs')
const { resolve, dirname, join } = require('node:path')
const { gzipSync, gunzipSync } = require('node:zlib')
const { databaseStage, postgresConfig, validateSchemaName } = require('../dist/runtime/hdsi/postgres')

const quote = (s) => '"' + s.replaceAll('"', '""') + '"'
const header = Buffer.from('FAMILA01')
function protect(data, key) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(header)
  const encrypted = Buffer.concat([cipher.update(gzipSync(JSON.stringify(data))), cipher.final()])
  return Buffer.concat([header, iv, cipher.getAuthTag(), encrypted])
}
function open(bytes, key) {
  if (!bytes.subarray(0, 8).equals(header)) throw Error('Unknown archive format')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(8, 20))
  cipher.setAAD(header)
  cipher.setAuthTag(bytes.subarray(20, 36))
  return JSON.parse(gunzipSync(Buffer.concat([cipher.update(bytes.subarray(36)), cipher.final()])).toString())
}
async function main() {
  if (existsSync('.env')) process.loadEnvFile('.env')
  const [action, file] = process.argv.slice(2)
  const stage = databaseStage()
  if (!['backup', 'verify', 'restore', 'checked', 'drill'].includes(action) || (['verify', 'restore'].includes(action) && !file))
    throw Error('Expected backup | checked | verify FILE | restore FILE | drill')
  if (action === 'drill' && stage !== 'test') throw Error('Drill fixture requires test')
  const schema = validateSchemaName(
    action === 'drill' ? 'famila_ops_test' : process.env.FAMILA_BACKUP_SCHEMA || 'famila'
  )
  const dir = resolve(process.env.FAMILA_BACKUP_DIR || '.famila/backups')
  const keyFile = resolve(process.env.FAMILA_BACKUP_KEY_FILE || '.famila/keys/' + stage + '.key')
  if (stage === 'prod' && (!process.env.FAMILA_BACKUP_KEY_FILE || !process.env.FAMILA_BACKUP_DIR))
    throw Error('Configure separate backup storage and key path')
  const writing = ['backup','checked','drill'].includes(action)
  if (writing) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!existsSync(keyFile)) {
      if (stage === 'prod') throw Error('Provision a 32-byte backup key first')
      mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 })
      writeFileSync(keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' })
    }
  }
  const key = readFileSync(keyFile)
  if (key.length !== 32) throw Error('Expected a 32-byte binary key')
  const target = writing
    ? join(dir, stage + '-' + schema + '-' + Date.now() + '-' + randomUUID() + '.fmb')
    : resolve(file)
  const { host, port, user, password, database, ssl } = postgresConfig(stage, schema)
  const db = new Client({ host, port, user, password, database, ssl, connectionTimeoutMillis: 8000 })
  const query = async (s, ...params) => (await db.query(s, params)).rows
  const table = (space, name) => quote(space) + '.' + quote(name)
  const manifest = async () =>
    query(
      `SELECT c.relname AS name,json_agg(json_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum) AS cols
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE n.nspname=$1 AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped GROUP BY c.relname ORDER BY c.relname`,
      schema
    )
  // Text stays in PostgreSQL's representation. Avoid JS number rounding and timestamp conversion.
  const rowsOf = async (name) =>
    (await query('SELECT row_to_json(t)::text AS data FROM ' + name + ' t')).map((r) => r.data)
  const digest = (rows) =>
    createHash('sha256')
      .update(JSON.stringify([...rows].sort()))
      .digest('hex')
  try {
    await db.connect()
    const [info] = await query('SELECT current_database() AS db,current_user AS role')
    if (info.db !== database || info.role !== user) throw Error('Wrong PostgreSQL target')
    await query("SET TIME ZONE 'UTC'")
    await query("SET lock_timeout='5s'")
    await query('SET search_path TO ' + quote(schema) + ',pg_catalog')
    if (writing) {
      await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const layout = await manifest()
      if (!layout.some((t) => t.name === 'inbox') || !layout.some((t) => t.name === 'outbox'))
        throw Error('Missing runtime schema')
      const data = []
      for (const { name } of layout) data.push(await rowsOf(table(schema, name)))
      await query('COMMIT')
      const bytes = protect({ database, schema, layout, data, at: new Date().toISOString() }, key)
      writeFileSync(target + '.part', bytes, { flag: 'wx', mode: 0o600 })
      renameSync(target + '.part', target)
      console.log('Encrypted snapshot saved', target, bytes.length, 'bytes')
      if (action === 'backup') return
    }
    const snap = open(readFileSync(target), key)
    if (snap.database !== database || snap.schema !== schema) throw Error('Archive database or schema mismatch')
    const dest = 'famila_restore_' + randomUUID().replaceAll('-', '')
    await query('BEGIN')
    if (JSON.stringify(snap.layout) !== JSON.stringify(await manifest()))
      throw Error('Schema mismatch. Initialize a matching version before restoring.')
    await query('CREATE SCHEMA ' + quote(dest))
    let total = 0,
      seqNo = 0
    for (const [i, { name, cols }] of snap.layout.entries()) {
      const dst = table(dest, name)
      await query('CREATE TABLE ' + dst + ' (LIKE ' + table(schema, name) + ' INCLUDING ALL)')
      const rows = snap.data[i]
      for (let j = 0; j < rows.length; j += 200) {
        await query(
          'INSERT INTO ' +
            dst +
            ' OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_recordset(NULL::' +
            dst +
            ',$1::json)',
          '[' + rows.slice(j, j + 200).join(',') + ']'
        )
      }
      // LIKE copies serial defaults by reference. Never advance a live sequence.
      for (const [column, , , def] of cols) {
        if (!def?.startsWith('nextval(')) continue
        const seq = table(dest, 'restored_seq_' + seqNo++)
        await query('CREATE SEQUENCE ' + seq + ' OWNED BY ' + dst + '.' + quote(column))
        await query(
          'ALTER TABLE ' + dst + ' ALTER COLUMN ' + quote(column) + " SET DEFAULT nextval('" + seq + "'::regclass)"
        )
        await query(
          'SELECT setval($1::regclass,GREATEST(COALESCE(MAX(' + quote(column) + '),0)+1,1),false) FROM ' + dst,
          seq
        )
      }
      if (digest(await rowsOf(dst)) !== digest(rows)) throw Error('Row verification failed for ' + name)
      total += rows.length
    }
    const fks = await query(
      `SELECT c.relname AS name,k.conname,pg_get_constraintdef(k.oid) AS clause FROM pg_constraint k
      JOIN pg_class c ON c.oid=k.conrelid WHERE k.connamespace=$1::regnamespace AND k.contype='f'`,
      schema
    )
    await query('SET LOCAL search_path TO ' + quote(dest) + ',pg_catalog')
    for (const fk of fks)
      await query('ALTER TABLE ' + table(dest, fk.name) + ' ADD CONSTRAINT ' + quote(fk.conname) + ' ' + fk.clause)
    await query(action === 'restore' ? 'COMMIT' : 'ROLLBACK')
    console.log(
      'Verified',
      snap.layout.length,
      'tables,',
      total,
      'rows;',
      action === 'restore' ? 'restored into ' + dest : 'rehearsal rolled back'
    )
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    await db.end()
  }
}
if (require.main === module)
  main().catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
module.exports = { protect, open }
