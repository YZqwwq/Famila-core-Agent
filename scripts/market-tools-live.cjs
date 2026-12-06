const { createMarketTools } = require('../dist/runtime/hdsi/marketTools')

async function main() {
  const tools = Object.fromEntries(createMarketTools().map(t => [t.toolId, t]))
  const ctx = () => ({ signal: new AbortController().signal, idempotencyKey: 'live-' + Date.now() })
  const cases = [
    ['query_ashare_overview', {}],
    ['query_ashare_theme', { '主题': '网安' }],
    ['query_ashare_quote', { '标的': '电科网安' }],
    ['query_ashare_quote', { '标的': '159852' }],
    ['query_ashare_announcements', { '关键词或代码': '密码' }],
    ['query_ashare_news', { '关键词': '最新' }]
  ]
  for (const [id, fields] of cases) {
    const start = Date.now()
    const res = await tools[id].execute(fields, ctx())
    const ms = Date.now() - start
    console.log(`\n=== ${id} (${JSON.stringify(fields)}) [${ms}ms] ok=${res.ok} ===`)
    if (!res.ok) { console.log(JSON.stringify(res, null, 2)); continue }
    if (id === 'query_ashare_overview') {
      console.log('breadth:', res.breadth, 'sentiment:', res.sentiment)
      console.log('topConcepts:', res.topConcepts.slice(0, 3))
    } else if (id === 'query_ashare_theme') {
      console.log('sectors:', res.sectors.map(s => ({ code: s.code, name: s.name, changePct: s.changePct, turnoverYi: s.turnoverYi, up: s.upCount, down: s.downCount })))
      console.log('etfs:', res.etfs.slice(0, 4))
    } else if (id === 'query_ashare_quote') {
      console.log('symbol:', res.symbol, 'price:', res.quote.price, 'changePct:', res.quote.changePct, 'turnoverYi:', res.quote.turnoverYi, 'analytics:', res.analytics)
    } else if (id === 'query_ashare_announcements') {
      console.log('mode:', res.mode, 'items:', res.items.slice(0, 2))
    } else if (id === 'query_ashare_news') {
      console.log('scanned:', res.scannedCount, 'items:', res.items.slice(0, 2).map(i => ({ publishedAt: i.publishedAt, title: i.title })))
    }
  }
}

main().catch(err => { console.error(err); process.exitCode = 1 })
