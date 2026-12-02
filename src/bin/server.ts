#!/usr/bin/env node
import { startAgentRuntime } from '../runtime/startRuntime'
import { loadRuntimeConfig } from '../runtime/config'
import { createFamilaServer } from '../server'

async function main() {
  const config = loadRuntimeConfig()
  const runtime = await startAgentRuntime(config.core)
  const server = createFamilaServer(runtime, { ...config.server, logger: true })
  let stopping = false
  const shutdown = (fatal?: Error) => {
    if (stopping) return
    stopping = true
    if (fatal) {
      process.exitCode = 1
      server.log.error({ err: fatal }, 'Fatal agent runtime failure; exiting for process supervisor recovery.')
      setTimeout(() => process.exit(1), 10000).unref()
    } else {
      server.log.info('Draining accepted agent work before shutdown.')
    }
    void server.close().catch(error => { console.error(error); process.exitCode = 1 })
  }
  runtime.onFatal?.(error => shutdown(error))
  try {
    await server.listen(config.server)
    process.once('SIGINT', () => shutdown())
    process.once('SIGTERM', () => shutdown())
  } catch (error) {
    await server.close()
    throw error
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
