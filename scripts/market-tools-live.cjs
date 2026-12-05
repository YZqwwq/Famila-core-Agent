const { createMarketTools } = require('../dist/runtime/hdsi/marketTools')

async function main() {
  const tools = Object.fromEntries(createMarketTools().map(t => [t.toolId, t]))
  const ctx = () => ({ signal: new AbortController().signal, idempotencyKey: 'live-' + Date.now() })
  const cases = [
    ['query_ashare_theme', { '主题': '网安' }],
    ['query_ashare_quote', { '标的': '电科网安' }],
    ['query_ashare_announcements', { '关键词或代码': '密码' }],
    ['query_ashare_announcements', { '关键词或代码': '002268' }],
    ['query_ashare_news', { '关键词': '最新' }]
  ]
  for (const [id, fields] of cases) {
    const start = Date.now()
    const res = await tools[id].execute(fields, ctx())
    const ms = Date.now() - start
    console.log(`\n=== ${id} (${JSON.stringify(fields)}) [${ms}ms] ok=${res.ok} ===`)
    if (!res.ok) {
      console.log(JSON.stringify(res, null, 2))
      continue
    }
    if (id === 'query_ashare_theme') {
      console.log('sectors:', res.sectors.map(s => ({ code: s.code, name: s.name, changePct: s.changePct, topGainers: s.topGainers.slice(0, 3) })))
      console.log('etfs:', res.etfs.slice(0, 4))
      console.log('note:', res.note)
    } else if (id === 'query_ashare_quote') {
      console.log('symbol:', res.symbol, 'price:', res.quote.price, 'changePct:', res.quote.changePct, 'quoteTime:', res.quote.quoteTime, 'recentDays:', res.recentDays.length)
    } else if (id === 'query_ashare_announcements') {
      console.log('mode:', res.mode, 'provider:', res.provider, 'items:', res.items.slice(0, 3))
    } else if (id === 'query_ashare_news') {
      console.log('scanned:', res.scannedCount, 'items:', res.items.slice(0, 3).map(i => ({ publishedAt: i.publishedAt, title: i.title })))
    }
  }
}

main().catch(err => { console.error(err); process.exitCode = 1 })
