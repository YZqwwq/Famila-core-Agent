const test = require('node:test')
const assert = require('node:assert/strict')
const { createMarketTools } = require('../dist/runtime/hdsi/marketTools')

function makeMockFetch() {
  return async (url) => {
    const href = String(url)
    if (href.includes('push2.eastmoney.com') || href.includes('push2his.eastmoney.com') || href.includes('push2ex.eastmoney.com')) {
      return new Response('<html>502 Bad Gateway</html>', { status: 502 })
    }
    if (href.includes('searchapi.eastmoney.com')) {
      return new Response(JSON.stringify({
        QuotationCodeTable: {
          Data: [{ Code: '600519', Name: '贵州茅台', Classify: 'AStock', SecurityTypeName: '沪A', QuoteID: '1.600519' }]
        }
      }), { status: 200 })
    }
    if (href.startsWith('https://qt.gtimg.cn/q=')) {
      const payload = [
        'v_sh000001="1~上证指数~000001~3652.71~3635.07~3646.83~473409966~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~~20261210161427~17.64~0.49~3679.27~3628.20~3652.71/473409966/803781366934~473409966~80378137~0.97~16.66~~3679.27~3628.20~1.41~574112.47~641340.51~0.00";',
        'v_sz399001="51~深证成指~399001~10795.10~10667.45~10726.52~579522111~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~~20261210161430~127.65~1.20~10942.02~10688.91~10795.10/579522111/863494508115~579522111~86349451~2.34~33.63~~10942.02~10688.91~2.37~308742.52~362621.72~0.00";',
        'v_bj899050="62~北证50~899050~823.76~815.79~821.20~6170459~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~~20261210153432~7.97~0.98~840.48~814.55~823.76/6170459/11502870325~6170459~1150287.03~1.43~35.75~~840.48~814.55~3.18~1761.32~2570.86~0.00";',
        'v_sh600519="1~贵州茅台~600519~1525.52~1523.00~1520.00~28976~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~~20261210161451~2.52~0.17~1533.00~1510.80~1525.52/28976/4424914467~28976~442491~0.23~23.21~~1533.00~1510.80~1.46~19070.24~19070.24~7.03";'
      ].join('\n')
      return new Response(Buffer.from(payload, 'utf8'), { status: 200 })
    }
    if (href.includes('web.ifzq.gtimg.cn')) {
      const sym = new URL(href).searchParams.get('param').split(',')[0]
      return new Response(JSON.stringify({
        code: 0,
        data: {
          [sym]: {
            qfqday: [
              ['2026-12-08', '1500', '1502', '1535', '1500', '40000'],
              ['2026-12-09', '1510', '1523', '1529', '1503', '31000'],
              ['2026-12-10', '1520', '1525.52', '1533', '1510.8', '28976']
            ]
          }
        }
      }), { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }
}

test('overview and quote tools seamlessly fall back to Tencent Finance when Eastmoney returns 502', async () => {
  const tools = createMarketTools({ fetch: makeMockFetch() })
  const overview = tools.find(t => t.toolId === 'query_ashare_overview')
  const quote = tools.find(t => t.toolId === 'query_ashare_quote')
  const signal = new AbortController().signal

  const ov = await overview.execute({}, { signal, idempotencyKey: 'k1' })
  assert.equal(ov.ok, true)
  assert.equal(ov.provider, 'Tencent Finance (fallback)')
  assert.equal(ov.indices[0].code, '000001')
  assert.equal(ov.indices[0].price, 3652.71)
  assert.equal(ov.breadth.totalTurnoverYi, 16787.79)
  assert.equal(ov.tradeDate, '2026-12-10')

  const q = await quote.execute({ 标的: '贵州茅台' }, { signal, idempotencyKey: 'k2' })
  assert.equal(q.ok, true)
  assert.equal(q.provider, 'Tencent Finance')
  assert.equal(q.quote.code, '600519')
  assert.equal(q.quote.price, 1525.52)
  assert.equal(q.quote.turnoverYi, 44.25)
  assert.equal(q.quote.totalMarketCapYi, 19070.24)
  assert.equal(q.recentDays.length, 3)
  assert.ok(q.analytics)
})
