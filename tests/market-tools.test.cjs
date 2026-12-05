const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMarketTools } = require('../dist/runtime/hdsi/marketTools')

const ctx = () => ({ signal: new AbortController().signal, idempotencyKey: 'test-market' })
const jsonResp = value => new Response(JSON.stringify(value), { status: 200 })

test('market tools: A-share stock/ETF/index quotes, ambiguity, failure separation and reply guard', async () => {
  const mockFetch = async url => {
    if (url.includes('suggest/get')) {
      const input = new URL(url).searchParams.get('input')
      if (input === '002268' || input === '电科网安') {
        return jsonResp({ QuotationCodeTable: { Data: [{ Code: '002268', Name: '电科网安', Classify: 'AStock', SecurityTypeName: '深A', QuoteID: '0.002268' }] } })
      }
      if (input === '网安') {
        return jsonResp({ QuotationCodeTable: { Data: [
          { Code: '002268', Name: '电科网安', Classify: 'AStock', SecurityTypeName: '深A', QuoteID: '0.002268' },
          { Code: '300454', Name: '深信服', Classify: 'AStock', SecurityTypeName: '深A', QuoteID: '0.300454' }
        ] } })
      }
      return jsonResp({ QuotationCodeTable: { Data: [] } })
    }
    if (url.includes('qt/stock/get')) {
      const secid = new URL(url).searchParams.get('secid')
      if (secid === '1.000001') {
        return jsonResp({ data: { f57: '000001', f58: '上证指数', f43: 3412.5, f170: 0.85, f48: 450000000000, f86: 1796369664 } })
      }
      return jsonResp({ data: { f57: '002268', f58: '电科网安', f43: 16.91, f44: 16.91, f45: 16.0, f46: 16.2, f60: 15.37, f47: 159392, f48: 269531872, f168: 1.88, f169: 1.54, f170: 10.02, f162: '-', f167: 2.5, f116: 14299706163, f117: 14290798398, f86: 1796369664 } })
    }
    if (url.includes('kline/get')) {
      return jsonResp({ data: { klines: ['2026-12-03,15.0,15.37,15.5,14.9,100000,150000000,2.1', '2026-12-04,16.2,16.91,16.91,16.0,159392,269531872,10.02'] } })
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const tools = createMarketTools({ fetch: mockFetch })
  const quote = tools.find(t => t.toolId === 'query_ashare_quote')

  const hit = await quote.execute({ '标的': '电科网安' }, ctx())
  assert.equal(hit.ok, true)
  assert.equal(hit.symbol.code, '002268')
  assert.equal(hit.quote.price, 16.91)
  assert.equal(hit.quote.changePct, 10.02)
  assert.equal(hit.quote.peTtm, null)
  assert.equal(hit.recentDays.length, 2)

  const indexHit = await quote.execute({ '标的': '上证指数' }, ctx())
  assert.equal(indexHit.ok, true)
  assert.equal(indexHit.symbol.type, '指数')
  assert.equal(indexHit.quote.price, 3412.5)

  const ambig = await quote.execute({ '标的': '网安' }, ctx())
  assert.equal(ambig.ok, false)
  assert.equal(ambig.errorType, 'ambiguous')
  assert.equal(ambig.candidates.length, 2)

  const missing = await quote.execute({ '标的': '不存在的股票XYZ' }, ctx())
  assert.equal(missing.ok, false)
  assert.equal(missing.errorType, 'not_found')

  const offline = createMarketTools({ fetch: async () => { throw new Error('network down') } }).find(t => t.toolId === 'query_ashare_quote')
  const err = await offline.execute({ '标的': '002268' }, ctx())
  assert.equal(err.ok, false)
  assert.equal(err.errorType, 'fetch_failed')

  assert.match(quote.validateReply({ userMessage: '帮我看下电科网安现价和涨跌幅', reply: '电科网安现在16.91元，涨了10.02%。', observations: [] }), /没有成功/)
  assert.equal(quote.validateReply({ userMessage: '帮我看下电科网安现价和涨跌幅', reply: '电科网安现在16.91元，涨了10.02%。', observations: [{ tool: '查询A股行情', result: hit }] }), undefined)
})

test('market tools: theme/sector & ETF mapping sorts ETFs by liquidity and surfaces sector leaders', async () => {
  const mockFetch = async url => {
    if (url.includes('suggest/get')) {
      const input = new URL(url).searchParams.get('input')
      if (input === '网络安全') {
        return jsonResp({ QuotationCodeTable: { Data: [{ Code: 'BK0655', Name: '网络安全', Classify: 'BK', SecurityTypeName: '板块', QuoteID: '90.BK0655' }] } })
      }
      if (input === '信创ETF') {
        return jsonResp({ QuotationCodeTable: { Data: [
          { Code: '159537', Name: '信创ETF国泰', Classify: 'Fund', SecurityTypeName: '基金', QuoteID: '0.159537' },
          { Code: '562570', Name: '信创ETF华夏', Classify: 'Fund', SecurityTypeName: '基金', QuoteID: '1.562570' }
        ] } })
      }
      return jsonResp({ QuotationCodeTable: { Data: [] } })
    }
    if (url.includes('qt/stock/get')) {
      const secid = new URL(url).searchParams.get('secid')
      if (secid === '90.BK0655') return jsonResp({ data: { f57: 'BK0655', f58: '网络安全', f170: 3.45, f48: 25000000000, f86: 1796369664 } })
      if (secid === '0.159537') return jsonResp({ data: { f57: '159537', f58: '信创ETF国泰', f43: 1.12, f170: 2.1, f48: 50000000, f86: 1796369664 } })
      if (secid === '1.562570') return jsonResp({ data: { f57: '562570', f58: '信创ETF华夏', f43: 1.05, f170: 2.3, f48: 180000000, f86: 1796369664 } })
    }
    if (url.includes('qt/clist/get')) {
      return jsonResp({ data: { total: 138, diff: [{ f12: '688489', f14: '三未信安', f2: 49.61, f3: 20.0, f6: 1296869180 }] } })
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const theme = createMarketTools({ fetch: mockFetch }).find(t => t.toolId === 'query_ashare_theme')
  const res = await theme.execute({ '主题': 'SHA密码升级网安' }, ctx())
  assert.equal(res.ok, true)
  assert.equal(res.found, true)
  assert.equal(res.sectors[0].code, 'BK0655')
  assert.equal(res.sectors[0].topGainers[0].code, '688489')
  assert.equal(res.etfs[0].code, '562570')
  assert.match(res.note, /信创/)
})

test('market tools: announcements (stock vs Cninfo keyword) and 7x24 fast news filtering', async () => {
  const mockFetch = async url => {
    if (url.includes('np-anotice-stock')) {
      return jsonResp({ data: { list: [{
        art_code: 'AN202612040001',
        codes: [{ stock_code: '002268', short_name: '电科网安' }],
        columns: [{ column_name: '股票交易异常波动' }],
        title_ch: '关于股票交易异常波动的公告',
        notice_date: '2026-12-04 00:00:00'
      }] } })
    }
    if (url.includes('cninfo.com.cn')) {
      return jsonResp({ totalAnnouncement: 13, announcements: [{
        secCode: '688262', secName: '国芯科技', announcementId: '1224857240',
        announcementTitle: '关于合作研发<em>抗量子密码</em>芯片测试成功的公告',
        announcementTime: 1765209600000, adjunctUrl: 'finalpage/2025-12-09/1224857240.PDF'
      }] })
    }
    if (url.includes('getFastNewsList')) {
      return jsonResp({ data: { fastNewsList: [
        { code: '20261205001', showTime: '2026-12-05 09:00:00', title: '密码算法升级推进', summary: '多部门推进商用密码与抗量子密码标准升级。' },
        { code: '20261205002', showTime: '2026-12-05 08:30:00', title: '大宗商品波动', summary: '国际原油期货小幅收涨。' }
      ] } })
    }
    if (url.includes('suggest/get')) return jsonResp({ QuotationCodeTable: { Data: [] } })
    throw new Error('Unexpected URL: ' + url)
  }

  const tools = createMarketTools({ fetch: mockFetch })
  const ann = tools.find(t => t.toolId === 'query_ashare_announcements')
  const news = tools.find(t => t.toolId === 'query_ashare_news')

  const stockAnn = await ann.execute({ '关键词或代码': '002268' }, ctx())
  assert.equal(stockAnn.ok, true)
  assert.equal(stockAnn.mode, 'stock')
  assert.match(stockAnn.items[0].url, /data\.eastmoney\.com\/notices\/detail\/002268\/AN202612040001\.html/)

  const kwAnn = await ann.execute({ '关键词或代码': '抗量子密码' }, ctx())
  assert.equal(kwAnn.ok, true)
  assert.equal(kwAnn.mode, 'keyword')
  assert.equal(kwAnn.items[0].stockCode, '688262')
  assert.ok(!kwAnn.items[0].title.includes('<em>'))
  assert.equal(kwAnn.items[0].url, 'https://static.cninfo.com.cn/finalpage/2025-12-09/1224857240.PDF')

  const filtered = await news.execute({ '关键词': '密码' }, ctx())
  assert.equal(filtered.ok, true)
  assert.equal(filtered.found, true)
  assert.equal(filtered.items.length, 1)
  assert.equal(filtered.items[0].code, '20261205001')

  const latest = await news.execute({ '关键词': '最新' }, ctx())
  assert.equal(latest.ok, true)
  assert.equal(latest.items.length, 2)

  const miss = await news.execute({ '关键词': '火星殖民' }, ctx())
  assert.equal(miss.ok, true)
  assert.equal(miss.found, false)
  assert.equal(miss.items.length, 0)
})
