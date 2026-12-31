import { resolve } from 'node:path'
import { startFamilaRuntime } from './familaRuntime'
import { databaseStage } from './hdsi/postgres'
import { startHdsiRuntime, type HdsiExecutionOptions } from './hdsi/hdsiRuntime'
import { MultiUserRuntimeManager } from './hdsi/tenantManager'
import type { FamilaCoreOptions } from '../index'
import type { AgentRuntime } from './agentRuntime'
import { createLivingTools, livingToolOptions } from './hdsi/livingTools'
import { createMarketToolset } from './hdsi/marketTools'
import { createTravelToolset, hasAnyTravelCredential, travelToolOptions } from './hdsi/travelTools'

export async function startAgentRuntime(options: FamilaCoreOptions, engine = process.env.FAMILA_CHAT_ENGINE ?? 'langgraph'): Promise<AgentRuntime> {
  if (engine === 'hdsi') {
    const stage = databaseStage()
    const marketEnabled = process.env.FAMILA_MARKET_TOOLS !== '0'
    const livingOpts = livingToolOptions(options.model)
    const travelOpts = travelToolOptions(options.model)
    const travelEnabled = process.env.FAMILA_TRAVEL_TOOLS !== '0' && hasAnyTravelCredential(travelOpts)
    const buildExecution = (): HdsiExecutionOptions => ({
      databaseStage: stage,
      mode: (process.env.FAMILA_HDSI_MODE ?? 'direct') as 'direct' | 'native' | 'fast',
      eventBatchWindowMs: Number(process.env.FAMILA_EVENT_BATCH_WINDOW_MS ?? 200),
      ...(process.env.FAMILA_HDSI_ACTIONS === '1'
        ? {
            // Mind holds zero direct web-search tools: only minimal resident daily tools + on-demand toolsets.
            sceneActions: {
              tools: createLivingTools({ ...livingOpts, includeSearch: false }),
              toolsets: [
                ...(marketEnabled ? [createMarketToolset()] : []),
                ...(travelEnabled ? [createTravelToolset(travelOpts)] : [])
              ]
            },
            marketWatchlist: marketEnabled,
            selfPersona: process.env.FAMILA_SELF_PERSONA !== '0',
            selfAwakening: process.env.FAMILA_SELF_AWAKENING !== '0',
            // All external lookups and complex tasks route through the unified BackgroundWorkManager.
            backgroundWork: {
              searchKey: livingOpts.searchKey,
              searchModel: livingOpts.searchModel
            }
          }
        : {})
    })
    const stageCoreOptions: FamilaCoreOptions = { ...options, dataDirectory: resolve(options.dataDirectory, stage) }
    const primary = await startHdsiRuntime(stageCoreOptions, buildExecution())
    if (process.env.FAMILA_MULTI_USER === '0') return primary
    return new MultiUserRuntimeManager(primary, stageCoreOptions, () => buildExecution())
  }
  if (engine === 'langgraph') return startFamilaRuntime(options)
  return Promise.reject(new Error(`Unknown FAMILA_CHAT_ENGINE: ${engine}`))
}
