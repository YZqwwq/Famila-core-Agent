// Gateway-wide observation only. Do not feed sampled analytics into the per-identity ledger.
const api = 'https://api.cloudflare.com/client/v4/'
const dayMs = 86400000
const offset = 8 * 3600000
const day = (t: number) => new Date(t + offset).toISOString().slice(0, 10)
const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + 'Z'
const limit = 1000
const query = `query Usage($account: string!, $gateway: string!, $start: Time!, $end: Time!) {
  viewer { accounts(filter:{accountTag:$account}) {
    rows: aiGatewayRequestsAdaptiveGroups(limit:${limit}, filter:{
      gateway:$gateway, datetime_geq:$start, datetime_leq:$end
    }) {
      count
      dimensions { datetimeHour provider model statusCode cached }
      sum { contextTokens cacheReadTokens cacheWriteTokens tokensOut cost }
    }
  } }
}`
type Settings = { account: string; gateway: string; token: string }
type Row = {
  count: number
  dimensions: { datetimeHour: string; provider: string; model: string; statusCode: number; cached: number }
  sum: { contextTokens: number; cacheReadTokens: number; cacheWriteTokens: number; tokensOut: number; cost: number }
}
const totals = () => ({ requests: 0, errors: 0, cached: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 })
function add(t: ReturnType<typeof totals>, row: Row) {
  t.requests += row.count
  if (row.dimensions.statusCode < 200 || row.dimensions.statusCode >= 300) t.errors += row.count
  if (row.dimensions.cached === 1) t.cached += row.count
  // Gemini prompt_tokens includes cache reads. Cloudflare tokensIn excludes them.
  t.input += row.sum.contextTokens
  t.cacheRead += row.sum.cacheReadTokens
  t.cacheWrite += row.sum.cacheWriteTokens
  t.output += row.sum.tokensOut
  t.usd += row.sum.cost
}
function summarize(rows: Row[], now: number) {
  if (!Array.isArray(rows) || rows.length >= limit) throw Error('Incomplete analytics')
  const days = Array.from({ length: 7 }, (_, i) => ({ date: day(now - (6 - i) * dayMs), ...totals() }))
  const models = new Map<string, ReturnType<typeof totals> & { model: string; provider: string }>()
  const statuses = new Map<number, number>()
  const total = totals()
  for (const row of rows) {
    const { model, provider, statusCode, datetimeHour } = row.dimensions
    const bucket = days.find((d) => d.date === day(Date.parse(datetimeHour)))
    if (
      !bucket ||
      typeof model !== 'string' ||
      typeof provider !== 'string' ||
      ![
        row.count,
        statusCode,
        row.sum.contextTokens,
        row.sum.cacheReadTokens,
        row.sum.cacheWriteTokens,
        row.sum.tokensOut,
        row.sum.cost
      ].every((v) => Number.isFinite(v) && v >= 0)
    )
      throw Error('Invalid analytics')
    const key = JSON.stringify([provider, model])
    const entry = models.get(key) ?? { model: model.slice(0, 100), provider: provider.slice(0, 60), ...totals() }
    add(entry, row)
    models.set(key, entry)
    statuses.set(statusCode, (statuses.get(statusCode) ?? 0) + row.count)
    add(bucket, row)
    add(total, row)
  }
  return {
    days,
    total,
    models: [...models.values()].sort((a, b) => b.requests - a.requests),
    statuses: Array.from(statuses, ([status, count]) => ({ status, count })).sort((a, b) => a.status - b.status)
  }
}
function settings(env: NodeJS.ProcessEnv): Settings | undefined {
  const token = env.CLOUDFLARE_API_TOKEN?.trim()
  if (!token) return
  const match = env.FAMILA_GEMINI_BASE_URL?.match(
    /^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/([a-f0-9]{32})\/([\w-]+)\//i
  )
  const account = env.CLOUDFLARE_ACCOUNT_ID?.trim() || match?.[1]
  const gateway = env.CLOUDFLARE_AI_GATEWAY_ID?.trim() || match?.[2]
  if (!account || !gateway || !/^[a-f\d]{32}$/i.test(account) || !/^[-\w]+$/.test(gateway)) return
  return { account, gateway, token }
}
class Denied extends Error {}
async function readGateway(config: Settings, request: typeof fetch, now: number) {
  const { token, account, gateway } = config
  async function load(path: string, body?: object) {
    const res = await request(api + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      body: body ? JSON.stringify(body) : undefined
    })
    if (res.status === 401 || res.status === 403) throw new Denied()
    if (!res.ok) throw Error('Request failed')
    const value = (await res.json()) as any
    if (value.errors?.length || value.success === false) {
      if (value.errors?.some((e: any) => /permission|access denied|unauthor/i.test(e?.message))) throw new Denied()
      throw Error('Invalid response')
    }
    return value
  }
  const start = Date.parse(day(now - 6 * dayMs) + 'T00:00:00+08:00')
  const analytics = load('graphql', { query, variables: { account, gateway, start: iso(start), end: iso(now) } }).then(
    (j) => {
      const accounts = j.data?.viewer?.accounts
      if (!Array.isArray(accounts) || accounts.length !== 1) throw Error('Missing account')
      return summarize(accounts[0].rows, now)
    }
  )
  // Never cache or relay raw log objects, which may include prompts, URLs and user metadata.
  const recent = load(
    'accounts/' +
      account +
      '/ai-gateway/gateways/' +
      gateway +
      '/logs?order_by=created_at&order_by_direction=desc&per_page=20&page=1'
  ).then((j) => {
    if (!Array.isArray(j.result)) throw Error('Invalid log result')
    const list = j.result
      .slice(0, 20)
      .map((r: any) => ({
        at: Date.parse(r.created_at),
        duration: r.duration,
        status: r.status_code,
        model: typeof r.model === 'string' ? r.model.slice(0, 100) : '—'
      }))
      .filter((r: any) => Number.isFinite(r.at) && Number.isFinite(r.duration) && Number.isInteger(r.status))
    const times = list.map((r: any) => r.duration).sort((a: number, b: number) => a - b)
    return {
      list,
      todaySeen: list.filter((entry: { at: number }) => day(entry.at) === day(now)).length,
      p95: times.length ? times[Math.ceil(times.length * 0.95) - 1] : null
    }
  })
  const [a, b] = await Promise.allSettled([analytics, recent])
  const problem = (r: PromiseRejectedResult) => (r.reason instanceof Denied ? 'denied' : 'unavailable')
  return {
    enabled: true,
    asOf: now,
    analytics: a.status === 'fulfilled' ? a.value : null,
    recent: b.status === 'fulfilled' ? b.value : null,
    analyticsError: a.status === 'rejected' ? problem(a) : null,
    logsError: b.status === 'rejected' ? problem(b) : null
  }
}
export function gatewayReader(env = process.env, request = fetch, clock = Date.now) {
  const config = settings(env)
  let cached: ReturnType<typeof readGateway> | undefined
  let expires = 0
  return async () => {
    if (!config) return { enabled: false }
    const now = clock()
    if (!cached || now >= expires) {
      expires = Math.min(now + 60000, (Math.floor((now + offset) / dayMs) + 1) * dayMs - offset)
      cached = readGateway(config, request, now)
    }
    return cached
  }
}
