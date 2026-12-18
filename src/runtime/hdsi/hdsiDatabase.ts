import { postgresConfig, validateSchemaName, type DatabaseStage } from './postgres'

type Result = { rows: any[]; changes: number }
export type Query = (sql: string, ...values: any[]) => Promise<Result>

/** All work on a connection, including a whole transaction, runs in submission order. */
export class HdsiDatabase {
  private tail: Promise<unknown> = Promise.resolve()
  private constructor(private readonly query: Query, private readonly disconnect: () => Promise<void>, readonly isPostgres = false) {}

  static sqlite(file: string) {
    const db = new (require('better-sqlite3'))(file)
    db.pragma('journal_mode = WAL')
    return new HdsiDatabase(async (sql, ...values) => {
      const statement = db.prepare(sql)
      return statement.reader ? { rows: statement.all(...values), changes: 0 } : { rows: [], changes: statement.run(...values).changes }
    }, async () => db.close())
  }

  static async postgres(stage: DatabaseStage, onError: (e: Error) => void, options?: { heartbeatMs?: number; schema?: string }) {
    const schema = validateSchemaName(options?.schema ?? 'famila')
    const { connection, connect_timeout, keep_alive: _ka, idle_timeout: _it, max_lifetime: _ml, ...config } = postgresConfig(stage, schema)
    const client = new (require('pg').Client)({
      ...config,
      options: '-c search_path=' + connection.search_path,
      connectionTimeoutMillis: connect_timeout * 1000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 30000,
    })
    let closed = false
    let failed = false
    let heartbeat: ReturnType<typeof setInterval> | undefined
    const reportFailure = (error: unknown) => {
      if (closed || failed) return
      failed = true
      if (heartbeat) { clearInterval(heartbeat); heartbeat = undefined }
      onError(error instanceof Error ? error : new Error(String(error)))
    }
    client.on('error', reportFailure)
    client.on('end', () => reportFailure(new Error('PostgreSQL connection ended unexpectedly.')))
    await client.connect()
    if (schema !== 'famila') {
      await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)
      await client.query(`SET search_path TO "${schema}"`)
    }
    const db = new HdsiDatabase(async (sql, ...values) => {
      let n = 0
      const result = await client.query(sql.replace(/\?/g, () => '$' + ++n), values)
      return { rows: result.rows, changes: result.rowCount }
    }, async () => {
      closed = true
      if (heartbeat) { clearInterval(heartbeat); heartbeat = undefined }
      try { await client.end() } catch {}
    }, true)
    const intervalMs = options?.heartbeatMs ?? 45000
    if (intervalMs > 0) {
      let probing = false
      heartbeat = setInterval(() => {
        if (closed || failed || probing) return
        probing = true
        void db.run('SELECT 1').catch(reportFailure).finally(() => { probing = false })
      }, intervalMs)
      heartbeat.unref()
    }
    return db
  }

  private serial<T>(action: () => Promise<T>) {
    const result = this.tail.then(action)
    this.tail = result.catch(() => {})
    return result
  }
  run(sql: string, ...values: any[]) { return this.serial(() => this.query(sql, ...values)) }
  async all(sql: string, ...values: any[]) { return (await this.run(sql, ...values)).rows }
  transaction<T>(action: (query: Query) => Promise<T>) {
    return this.serial(async () => {
      await this.query('BEGIN')
      try {
        const result = await action(this.query)
        await this.query('COMMIT')
        return result
      } catch (error) { await this.query('ROLLBACK'); throw error }
    })
  }
  close() { return this.serial(this.disconnect) }
}
