const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { createMarketTools } = require('../dist/runtime/hdsi/marketTools')
const { MarketWatchlist } = require('../dist/runtime/hdsi/marketWatchlist')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')

const ctx = () => ({ signal: new AbortController().signal, idempotencyKey: 'test-market' })
const jsonResp = value => new Response(JSON.stringify(value), { status: 200 })

test('market tools: A-share overview returns indices, breadth, limit-up sentiment and top/bottom concepts', async () => {
  const mockFetch = async url => {
    if (url.includes('ulist.np/get')) {
      return jsonResp({ data: { diff: [
        { f12: '000001', f14: '上证指数', f2: 3618.69, f3: -1.24, f4: -45.33, f6: 934160000000, f86: 1796369664, f104: 236, f105: 2113, f106: 8 },
        { f12: '399001', f14: '深证成指', f2: 10701.06, f3: -3.03, f4: -334.14, f6: 1065840000000, f86: 1796369664, f104: 400, f105: 2400, f106: 12 },
        { f12: '899050', f14: '北证50', f2: 1200.0, f3: -2.1, f4: -25.0, f6: 20000000000, f86: 1796369664, f104: 20, f105: 240, f106: 2 }
      ] } })
    }
    if (url.includes('clist/get') && url.includes('po=1')) {
      return jsonResp({ data: { diff: [{ f12: 'BK0477', f14: '酿酒概念', f3: 0.77, f6: 22722000000, f104: 22, f105: 16, f128: '金徽酒', f140: '603919', f136: 9.97 }] } })
    }
    if (url.includes('clist/get') && url.includes('po=0')) {
      return jsonResp({ data: { diff: [{ f12: 'BK0949', f14: '氦气概念', f3: -7.83, f6: 18342000000, f104: 1, f105: 18 }] } })
    }
    if (url.includes('kline/get')) {
      return jsonResp({ data: { klines: ['2026-12-04,3650,3618.69,3660,3610,100000,934160000000,-1.24'] } })
    }
    if (url.includes('getTopicZTPool')) {
      assert.match(url, /date=20261204/)
      return jsonResp({ data: { tc: 37, qdate: 20261204, pool: [
        { c: '000555', n: '神州信息', lbc: 3, hybk: '软件开发', amount: 208107290 }
      ] } })
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const overview = createMarketTools({ fetch: mockFetch }).find(t => t.toolId === 'query_ashare_overview')
  const res = await overview.execute({}, ctx())
  assert.equal(res.ok, true)
  assert.equal(res.breadth.totalTurnoverYi, 20200)
  assert.equal(res.breadth.upCount, 656)
  assert.equal(res.breadth.downCount, 4753)
  assert.equal(res.sentiment.limitUpCount, 37)
  assert.equal(res.sentiment.maxStreak, 3)
  assert.equal(res.sentiment.topStreaks[0].code, '000555')
  assert.equal(res.topConcepts[0].turnoverYi, 227.22)
  assert.equal(res.topConcepts[0].leadStock.name, '金徽酒')
})

test('market tools: A-share quote computes 60-day analytics, turnoverYi, relative strength and reply guard', async () => {
  const mkBars = (count, startClose, step, turnover) => Array.from({ length: count }, (_, i) => {
    const close = +(startClose + i * step).toFixed(2)
    return `2026-10-${String((i % 28) + 1).padStart(2, '0')},${close},${close},${+(close + 0.5).toFixed(2)},${+(close - 0.5).toFixed(2)},100000,${turnover},1.0`
  })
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
      return jsonResp({ data: { f57: '002268', f58: '电科网安', f43: 16.91, f44: 16.91, f45: 16.0, f46: 16.2, f60: 15.37, f47: 159392, f48: 400000000, f168: 1.88, f169: 1.54, f170: 10.02, f162: '-', f167: 2.5, f116: 14299706163, f117: 14290798398, f86: 1796369664 } })
    }
    if (url.includes('kline/get')) {
      const secid = new URL(url).searchParams.get('secid')
      if (secid === '1.000001') return jsonResp({ data: { klines: mkBars(25, 3500, 0, 900000000000) } })
      return jsonResp({ data: { klines: mkBars(60, 11.0, 0.1, 200000000) } })
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const tools = createMarketTools({ fetch: mockFetch })
  const quote = tools.find(t => t.toolId === 'query_ashare_quote')

  const hit = await quote.execute({ '标的': '电科网安' }, ctx())
  assert.equal(hit.ok, true)
  assert.equal(hit.symbol.code, '002268')
  assert.equal(hit.quote.turnoverYi, 4)
  assert.equal(hit.quote.totalMarketCapYi, 143)
  assert.equal(hit.analytics.barsUsed, 60)
  assert.equal(hit.analytics.turnoverRatio5d, 2)
  assert.equal(hit.analytics.aboveMa20, true)
  assert.ok(hit.analytics.return20dPct > 0)
  assert.equal(hit.analytics.relativeToShIndex20dPct, hit.analytics.return20dPct)
  assert.equal(hit.recentDays.length, 5)

  const indexHit = await quote.execute({ '标的': '上证指数' }, ctx())
  assert.equal(indexHit.ok, true)
  assert.equal(indexHit.symbol.type, '指数')
  assert.equal(indexHit.quote.turnoverYi, 4500)

  const ambig = await quote.execute({ '标的': '网安' }, ctx())
  assert.equal(ambig.ok, false)
  assert.equal(ambig.errorType, 'ambiguous')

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

test('market tools: theme/sector & ETF mapping includes turnoverYi, breadth and liquidity sort', async () => {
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
      if (secid === '90.BK0655') return jsonResp({ data: { f57: 'BK0655', f58: '网络安全', f170: -2.47, f48: 143441123824, f104: 25, f105: 112, f86: 1796369664 } })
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
  assert.equal(res.sectors[0].turnoverYi, 1434.41)
  assert.equal(res.sectors[0].upCount, 25)
  assert.equal(res.sectors[0].downCount, 112)
  assert.equal(res.sectors[0].topGainers[0].turnoverYi, 12.97)
  assert.equal(res.etfs[0].code, '562570')
  assert.equal(res.etfs[0].turnoverYi, 1.8)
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

  const kwAnn = await ann.execute({ '关键词或代码': '抗量子密码' }, ctx())
  assert.equal(kwAnn.ok, true)
  assert.equal(kwAnn.items[0].url, 'https://static.cninfo.com.cn/finalpage/2025-12-09/1224857240.PDF')

  const filtered = await news.execute({ '关键词': '密码' }, ctx())
  assert.equal(filtered.items.length, 1)
  const miss = await news.execute({ '关键词': '火星殖民' }, ctx())
  assert.equal(miss.found, false)
})

test('market watchlist: save, upsert, list, remove and persist across database reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'famila-watch-'))
  const dbPath = join(dir, 'watch.sqlite')
  let db = HdsiDatabase.sqlite(dbPath)
  try {
    const wl = new MarketWatchlist(db)
    await wl.initialize()
    const [listTool, saveTool, removeTool] = wl.tools()

    assert.equal((await listTool.execute({}, ctx())).count, 0)
    assert.equal((await saveTool.execute({ 类型: '非法', 名称: 'x', 代码: '无', 风格: '短线', 逻辑: 'a', 证伪条件: 'b' }, ctx())).ok, false)

    const savedStock = await saveTool.execute({
      类型: '个股', 名称: '电科网安', 代码: '002268', 风格: '题材短线',
      逻辑: '抗量子与SHA密码升级催化，板块核心前排', 证伪条件: '放量跌破5日线或板块持续无跟风'
    }, ctx())
    assert.equal(savedStock.ok, true)

    const savedEtf = await saveTool.execute({
      类型: 'ETF', 名称: '软件ETF嘉实', 代码: '159852', 风格: 'ETF波段',
      逻辑: '网安/信创高流动性ETF替代标的，适合回踩低吸', 证伪条件: '跌破20日线且成交持续萎缩'
    }, ctx())
    assert.equal(savedEtf.ok, true)

    // Upsert updates existing code cleanly
    await saveTool.execute({
      类型: '个股', 名称: '电科网安', 代码: '002268', 风格: '题材短线',
      逻辑: '更新逻辑：异动公告后观察分歧承接', 证伪条件: '次日低开闷杀无承接'
    }, ctx())

    await db.close()
    db = HdsiDatabase.sqlite(dbPath)
    const wl2 = new MarketWatchlist(db)
    await wl2.initialize()
    const [listTool2, , removeTool2] = wl2.tools()

    const listed = await listTool2.execute({}, ctx())
    assert.equal(listed.count, 2)
    const dk = listed.items.find(i => i['代码'] === '002268')
    assert.match(dk['逻辑'], /异动公告后/)

    const removed = await removeTool2.execute({ '名称或代码': '002268' }, ctx())
    assert.equal(removed.ok, true)
    assert.equal((await listTool2.execute({}, ctx())).count, 1)
  } finally {
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
