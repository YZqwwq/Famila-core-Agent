const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { existsSync, readFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { homedir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { checkServerIdentity } = require('node:tls')
const { parseEnv } = require('node:util')
const { Client } = require('pg')

const root = resolve(__dirname, '..')
const host = '127.0.0.1'
const pins = '.famila/tencent-pg-known_hosts'

function settings(env, args) {
  if (args.some(arg => !['--prod', '--check'].includes(arg))) {
    throw Error('用法 npm run pg:tunnel -- [--prod] [--check]')
  }
  const stage = args.includes('--prod') ? 'prod' : 'test'
  const prefix = 'FAMILA_' + stage.toUpperCase() + '_PG_'
  const get = key => env[prefix + key]
  const target = get('SSH_TARGET')
  const port = Number(get('PORT'))
  if (!/^[\w.-]+@[a-z0-9][a-z0-9.-]*$/i.test(target || '') || target.startsWith('-')) {
    throw Error('请配置 ' + prefix + 'SSH_TARGET 为 user@host')
  }
  if (get('HOST') !== host || !Number.isInteger(port) || port < 1 || port > 65535 ||
      Number(env.FAMILA_TEST_PG_PORT) === Number(env.FAMILA_PROD_PG_PORT)) {
    throw Error('本地隧道只使用 127.0.0.1，测试和生产需使用不同端口')
  }
  const database = 'famila_' + stage
  if (get('DATABASE') !== database || get('USER') !== database + '_app') {
    throw Error('数据库名或角色与所选环境不匹配')
  }
  const key = env.FAMILA_PG_SSH_KEY || join(homedir(), '.ssh', 'famila_deploy')
  const ssh = ['-F', 'none', '-N', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12',
    '-o', 'ExitOnForwardFailure=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UserKnownHostsFile=' + pins, '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
    '-i', key, '-L', host + ':' + port + ':127.0.0.1:5432', target]
  return { ssh, key, check: args.includes('--check'), database, port, user: get('USER'), password: get('PASSWORD') }
}

async function verify(config, ca, child) {
  const { database, port, user, password } = config
  const ssl = { ca, rejectUnauthorized: true, checkServerIdentity: (_, cert) => checkServerIdentity(host, cert) }
  for (let attempt = 0; attempt < 65; attempt++) {
    if (child.exitCode !== null || child.signalCode) throw Error('SSH 已退出')
    const client = new Client({ host, port, database, user, password, ssl, connectionTimeoutMillis: 10000,
      options: '-c default_transaction_read_only=on', query_timeout: 8000 })
    try {
      await client.connect()
      const { rows: [row] } = await client.query('SELECT current_database() AS db, current_user AS role')
      if (row.db !== database || row.role !== user) throw Error('远端数据库身份不匹配')
      return
    } catch (error) {
      if (error.code !== 'ECONNREFUSED') throw error
    } finally {
      await client.end()
    }
    await delay(250)
  }
  throw Error('等待 SSH 隧道超时')
}

async function main() {
  process.chdir(root)
  const env = { ...parseEnv(readFileSync('.env', 'utf8')), ...process.env }
  const cfg = settings(env, process.argv.slice(2))
  if (!existsSync(pins)) throw Error('缺少已核验的腾讯云 SSH 主机记录 ' + pins)
  if (!existsSync(cfg.key)) throw Error('找不到部署私钥，请检查 FAMILA_PG_SSH_KEY')
  if (!cfg.password || !env.FAMILA_PG_CA_FILE) throw Error('缺少 PostgreSQL 密码或 CA 文件配置')
  const ca = readFileSync(env.FAMILA_PG_CA_FILE, 'utf8')
  const probe = createServer()
  probe.listen(cfg.port, host)
  await once(probe, 'listening')
  await new Promise(resolve => probe.close(resolve))

  const child = spawn('ssh', cfg.ssh, { stdio: ['ignore', 'ignore', 'inherit'] })
  const stop = () => child.kill()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await once(child, 'spawn')
    await verify(cfg, ca, child)
    console.log(cfg.database + ' SSH + TLS 身份校验通过，本地端口 ' + cfg.port)
    if (!cfg.check) {
      console.log('保持此窗口打开，按 Ctrl+C 关闭隧道')
      if (child.exitCode === null && !child.signalCode) await once(child, 'exit')
      if (!child.killed) throw Error('SSH 隧道意外断开')
    }
  } finally {
    if (child.pid && child.exitCode === null && !child.signalCode) stop()
  }
}

if (require.main === module) main().catch(error => {
  console.error(error.code === 'EADDRINUSE' ? '本地端口被占用，请检查已有隧道' : error.code || error.message)
  process.exitCode = 1
})
module.exports = { settings }
