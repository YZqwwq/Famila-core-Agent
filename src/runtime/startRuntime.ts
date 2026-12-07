import { resolve } from 'node:path'
import { startFamilaRuntime } from './familaRuntime'
import { databaseStage } from './hdsi/postgres'
import { startHdsiRuntime } from './hdsi/hdsiRuntime'
import type { FamilaCoreOptions } from '../index'
import type { AgentRuntime } from './agentRuntime'
import { createLivingTools, livingToolOptions } from './hdsi/livingTools'
import { createMarketToolset } from './hdsi/marketTools'

export function startAgentRuntime(options: FamilaCoreOptions, engine = process.env.FAMILA_CHAT_ENGINE ?? 'langgraph'): Promise<AgentRuntime> {
  if (engine === 'hdsi') {
    const stage = databaseStage()
    const marketEnabled = process.env.FAMILA_MARKET_TOOLS !== '0'
    const livingOpts = livingToolOptions(options.model)
    return startHdsiRuntime({ ...options, dataDirectory: resolve(options.dataDirectory, stage) }, {
      databaseStage: stage,
      mode: (process.env.FAMILA_HDSI_MODE ?? 'native') as 'native' | 'fast',
      eventBatchWindowMs: Number(process.env.FAMILA_EVENT_BATCH_WINDOW_MS ?? 200),
      ...(process.env.FAMILA_HDSI_ACTIONS === '1'
        ? {
            // Mind holds zero direct web-search tools: only minimal resident daily tools + on-demand toolsets.
            sceneActions: {
              tools: createLivingTools({ ...livingOpts, includeSearch: false }),
              toolsets: marketEnabled ? [createMarketToolset()] : []
            },
            marketWatchlist: marketEnabled,
            // All external lookups and complex tasks route through the unified BackgroundWorkManager.
            backgroundWork: {
              searchKey: livingOpts.searchKey,
              searchModel: livingOpts.searchModel
            }
          }
        : {})
    })
  }
  if (engine === 'langgraph') return startFamilaRuntime(options)
  return Promise.reject(new Error(`Unknown FAMILA_CHAT_ENGINE: ${engine}`))
}
