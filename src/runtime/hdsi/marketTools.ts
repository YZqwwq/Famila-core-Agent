import type { SceneTool } from './sceneActions'

type MarketToolsOptions = { fetch?: typeof fetch }

const EM_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Referer: 'https://quote.eastmoney.com/'
}
const EM_SUGGEST = 'https://searchapi.eastmoney.com/api/suggest/get'
const EM_QUOTE = 'https://push2.eastmoney.com/api/qt/stock/get'
const EM_CLIST = 'https://push2.eastmoney.com/api/qt/clist/get'
const EM_KLINE = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'
const EM_ANN = 'https://np-anotice-stock.eastmoney.com/api/security/ann'
const EM_FASTNEWS = 'https://np-listapi.eastmoney.com/comm/web/getFastNewsList'
const CNINFO_QUERY = 'https://www.cninfo.com.cn/new/hisAnnouncement/query'

const WELL_KNOWN_INDICES: Record<string, { secid: string; code: string; name: string; market: string }> = {
  '上证指数': { secid: '1.000001', code: '000001', name: '上证指数', market: '沪指' },
  '上证': { secid: '1.000001', code: '000001', name: '上证指数', market: '沪指' },
  '大盘': { secid: '1.000001', code: '000001', name: '上证指数', market: '沪指' },
  '深证成指': { secid: '0.399001', code: '399001', name: '深证成指', market: '深指' },
  '创业板指': { secid: '0.399006', code: '399006', name: '创业板指', market: '深指' },
  '沪深300': { secid: '1.000300', code: '000300', name: '沪深300', market: '指数' },
  '科创50': { secid: '1.000688', code: '000688', name: '科创50', market: '沪指' },
  '中证500': { secid: '1.000905', code: '000905', name: '中证500', market: '指数' },
  '北证50': { secid: '0.899050', code: '899050', name: '北证50', market: '北指' }
}

/** Search-term expansion only; all returned sectors, stocks and ETFs still come strictly from live upstream APIs. */
const THEME_EXPANSIONS: Array<{ match: RegExp; sectorTerms: string[]; etfTerms: string[]; note: string }> = [
  {
    match: /网安|网络安全|密码|商密|国密|抗量子|sha/i,
    sectorTerms: ['网络安全', '信创', '数据安全'],
    etfTerms: ['信创ETF', '软件ETF', '大数据ETF', '计算机ETF'],
    note: 'A股暂无纯“网络安全ETF”，已同步检索关联度较高的信创、软件、大数据及计算机主题ETF供核对。'
  },
  {
    match: /算力|大模型|人工智能|\bai\b/i,
    sectorTerms: ['算力概念', '人工智能'],
    etfTerms: ['人工智能ETF', '云计算ETF', '算力ETF', '通信ETF'],
    note: '已检索对应概念板块及相近人工智能/云计算/通信主题ETF。'
  },
  {
    match: /芯片|半导体|光刻/i,
    sectorTerms: ['半导体', '国产芯片'],
    etfTerms: ['半导体ETF', '芯片ETF', '科创芯片ETF'],
    note: '已检索半导体/芯片板块及主流场内ETF。'
  },
  {
    match: /机器人|人形/i,
    sectorTerms: ['人形机器人', '机器人概念'],
    etfTerms: ['机器人ETF'],
    note: '已检索机器人概念板块及主流场内ETF。'
  }
]

const clip = (value: unknown, size: number) => typeof value === 'string' ? value.trim().slice(0, size) : ''
const num = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '' || value === '-') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}
const bjTime = (ms: number | null): string | null => {
  if (!ms || !Number.isFinite(ms)) return null
  return new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })
}
const fail = (errorType: 'invalid_input' | 'not_found' | 'ambiguous' | 'fetch_failed', message: string, extra?: Record<string, unknown>) =>
  ({ ok: false, errorType, message, ...extra })

type SuggestItem = {
  Code: string
  Name: string
  Classify: string
  SecurityTypeName: string
  QuoteID: string
}

/** Host-side read-only A-share market, theme/ETF, official announcement, and telegraph tools. */
export function createMarketTools(options: MarketToolsOptions = {}): SceneTool[] {
  const request = options.fetch ?? fetch

  const fetchJson = async (url: string, signal: AbortSignal, init?: RequestInit): Promise<any> => {
    const response = await request(url, {
      ...init,
      redirect: 'error',
      headers: { ...EM_HEADERS, ...(init?.headers ?? {}) },
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const text = await response.text()
    if (text.length > 500000) throw new Error('Response too large')
    return JSON.parse(text)
  }

  const suggest = async (input: string, count: number, signal: AbortSignal): Promise<SuggestItem[]> => {
    const url = `${EM_SUGGEST}?${new URLSearchParams({ input, type: '14', count: String(count) })}`
    const data = await fetchJson(url, signal)
    const rows = data?.QuotationCodeTable?.Data
    return Array.isArray(rows) ? rows : []
  }

  const fetchQuote = async (secid: string, signal: AbortSignal) => {
    const fields = 'f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f116,f117,f162,f167,f168,f169,f170'
    const url = `${EM_QUOTE}?${new URLSearchParams({ fltt: '2', invt: '2', secid, fields })}`
    const data = await fetchJson(url, signal)
    const d = data?.data
    if (!d || typeof d.f57 !== 'string') return null
    return {
      url,
      code: d.f57,
      name: clip(d.f58, 80),
      price: num(d.f43),
      high: num(d.f44),
      low: num(d.f45),
      open: num(d.f46),
      prevClose: num(d.f60),
      change: num(d.f169),
      changePct: num(d.f170),
      volumeHands: num(d.f47),
      turnoverYuan: num(d.f48),
      turnoverRatePct: num(d.f168),
      peTtm: num(d.f162),
      pb: num(d.f167),
      totalMarketCapYuan: num(d.f116),
      floatMarketCapYuan: num(d.f117),
      quoteTime: bjTime(num(d.f86) ? num(d.f86)! * 1000 : null)
    }
  }

  const fetchRecentKlines = async (secid: string, signal: AbortSignal) => {
    const url = `${EM_KLINE}?${new URLSearchParams({
      secid, fields1: 'f1,f2,f3', fields2: 'f51,f52,f53,f54,f55,f56,f57,f59',
      klt: '101', fqt: '1', end: '20500101', lmt: '5'
    })}`
    const data = await fetchJson(url, signal)
    const lines: unknown = data?.data?.klines
    if (!Array.isArray(lines)) return []
    return lines.map(line => {
      const [date, open, close, high, low, volumeHands, turnoverYuan, changePct] = String(line).split(',')
      return {
        date,
        open: num(open),
        close: num(close),
        high: num(high),
        low: num(low),
        volumeHands: num(volumeHands),
        turnoverYuan: num(turnoverYuan),
        changePct: num(changePct)
      }
    }).filter(row => !!row.date)
  }

  const resolveSymbol = async (raw: string, signal: AbortSignal) => {
    const cleaned = raw.trim()
    const normalized = cleaned.replace(/^(sh|sz|bj)\.?/i, '')
    if (Object.hasOwn(WELL_KNOWN_INDICES, cleaned)) {
      const idx = WELL_KNOWN_INDICES[cleaned]
      return { ok: true as const, item: { secid: idx.secid, code: idx.code, name: idx.name, type: '指数', market: idx.market } }
    }
    const items = await suggest(normalized, 12, signal)
    const valid = items.filter(x =>
      (x.Classify === 'AStock' && /^[01]\.\d{6}$/.test(x.QuoteID)) ||
      (x.Classify === 'Fund' && /^[01]\.\d{6}$/.test(x.QuoteID)) ||
      (x.Classify === 'Index' && /^[01]\.\d{6}$/.test(x.QuoteID))
    )
    if (!valid.length) return { ok: false as const, errorType: 'not_found' as const, candidates: [] as SuggestItem[] }
    const exactCode = valid.find(x => x.Code === normalized)
    const exactName = valid.find(x => x.Name === cleaned || x.Name.toLowerCase() === cleaned.toLowerCase())
    const chosen = exactCode ?? exactName ?? (valid.length === 1 ? valid[0] : undefined)
    if (!chosen) {
      const stocksOrEtfs = valid.slice(0, 5)
      if (stocksOrEtfs.length > 1 && stocksOrEtfs[0].Name !== cleaned) {
        return { ok: false as const, errorType: 'ambiguous' as const, candidates: stocksOrEtfs }
      }
      return {
        ok: true as const,
        item: {
          secid: stocksOrEtfs[0].QuoteID,
          code: stocksOrEtfs[0].Code,
          name: stocksOrEtfs[0].Name,
          type: stocksOrEtfs[0].Classify === 'Fund' ? 'ETF/场内基金' : stocksOrEtfs[0].Classify === 'Index' ? '指数' : 'A股',
          market: stocksOrEtfs[0].SecurityTypeName
        }
      }
    }
    return {
      ok: true as const,
      item: {
        secid: chosen.QuoteID,
        code: chosen.Code,
        name: chosen.Name,
        type: chosen.Classify === 'Fund' ? 'ETF/场内基金' : chosen.Classify === 'Index' ? '指数' : 'A股',
        market: chosen.SecurityTypeName
      }
    }
  }

  const quoteTool: SceneTool = {
    name: '查询A股行情',
    toolId: 'query_ashare_quote',
    readOnly: true,
    fields: ['标的'],
    description: '实时查询沪深北A股个股、场内ETF或主要指数的行情、涨跌幅、成交额、估值及近5个交易日走势。支持6位代码（如 002268、159537）或中文名称（如 电科网安、上证指数）。只在获得成功观察后才可引用具体价格与涨跌幅。',
    validateReply({ userMessage, reply, observations }) {
      if (!/股价|现价|收盘价|涨跌幅|涨了多少|跌了多少|行情|点位/.test(userMessage)) return
      const ok = observations.some(o =>
        (o.tool === '查询A股行情' || o.tool === '查询A股板块ETF') && (o.result as { ok?: boolean } | null)?.ok === true
      )
      if (!ok && /\d+(?:\.\d+)?\s*(?:元|块|%|点)/.test(reply)) {
        return '当前没有成功的A股行情观察，不能编造具体价格、点位或涨跌幅。请先调用查询A股行情或查询A股板块ETF；若查询失败，请如实说明无法确认。'
      }
    },
    async execute(fields, { signal }) {
      const target = clip(fields['标的'], 60)
      if (!target) return fail('invalid_input', '标的不能为空，请提供A股股票/ETF代码或名称。')
      try {
        const resolved = await resolveSymbol(target, signal)
        if (!resolved.ok) {
          if (resolved.errorType === 'ambiguous') {
            return fail('ambiguous', `找到多个与“${target}”相近的A股/ETF标的，请确认具体代码或名称。`, {
              candidates: resolved.candidates.map(c => ({ code: c.Code, name: c.Name, market: c.SecurityTypeName }))
            })
          }
          return fail('not_found', `未在沪深北A股及场内ETF中找到“${target}”。`)
        }
        const [quote, recentDays] = await Promise.all([
          fetchQuote(resolved.item.secid, signal),
          fetchRecentKlines(resolved.item.secid, signal).catch(() => [])
        ])
        if (!quote) return fail('fetch_failed', '行情接口返回数据不完整，未能确认当前价格。')
        const { url, ...quoteData } = quote
        return {
          ok: true,
          provider: 'Eastmoney',
          accessedAt: new Date().toISOString(),
          symbol: { code: quoteData.code, name: quoteData.name, market: resolved.item.market, type: resolved.item.type },
          quote: quoteData,
          recentDays,
          source: url,
          note: '成交量单位为手（1手=100股），成交额与市值单位为人民币元；休市期间返回最近交易日收盘快照。数据仅供讨论与核对，不构成投资建议。'
        }
      } catch {
        return fail('fetch_failed', 'A股行情数据源暂时不可用，未取得报价；请如实说明无法确认，不要凭记忆编造价格。')
      }
    }
  }

  const themeTool: SceneTool = {
    name: '查询A股板块ETF',
    toolId: 'query_ashare_theme',
    readOnly: true,
    fields: ['主题'],
    description: '按行业、概念或催化事件方向（如 网安、密码、信创、算力、半导体、机器人、红利）查询A股对应概念板块涨跌幅、领涨及高成交核心个股、以及可交易的相关场内ETF列表。',
    async execute(fields, { signal }) {
      const topic = clip(fields['主题'], 60)
      if (!topic) return fail('invalid_input', '主题不能为空，请提供行业或概念关键词（如 网安、信创、芯片）。')
      try {
        const expansion = THEME_EXPANSIONS.find(e => e.match.test(topic))
        const sectorQueries = Array.from(new Set([topic, ...(expansion?.sectorTerms ?? [])])).slice(0, 3)
        const etfQueries = Array.from(new Set([
          topic.toUpperCase().includes('ETF') ? topic : `${topic}ETF`,
          topic,
          ...(expansion?.etfTerms ?? [])
        ])).slice(0, 5)

        const [sectorHits, etfHits] = await Promise.all([
          Promise.all(sectorQueries.map(q => suggest(q, 6, signal).catch(() => []))),
          Promise.all(etfQueries.map(q => suggest(q, 8, signal).catch(() => [])))
        ])

        const sectorMap = new Map<string, SuggestItem>()
        for (const list of sectorHits) {
          for (const item of list) {
            if (item.Classify === 'BK' && /^90\.BK\d+$/.test(item.QuoteID) && !sectorMap.has(item.Code)) {
              sectorMap.set(item.Code, item)
            }
          }
        }
        const selectedSectors = [...sectorMap.values()].slice(0, 2)

        const sectors = await Promise.all(selectedSectors.map(async s => {
          const [sq, byGain, byTurnover] = await Promise.all([
            fetchQuote(s.QuoteID, signal).catch(() => null),
            fetchJson(`${EM_CLIST}?${new URLSearchParams({
              pn: '1', pz: '5', po: '1', np: '1', fltt: '2', invt: '2', fid: 'f3',
              fs: `b:${s.Code}`, fields: 'f12,f14,f2,f3,f6'
            })}`, signal).catch(() => null),
            fetchJson(`${EM_CLIST}?${new URLSearchParams({
              pn: '1', pz: '5', po: '1', np: '1', fltt: '2', invt: '2', fid: 'f6',
              fs: `b:${s.Code}`, fields: 'f12,f14,f2,f3,f6'
            })}`, signal).catch(() => null)
          ])
          const mapMember = (r: any) => ({
            code: clip(r.f12, 16), name: clip(r.f14, 40),
            price: num(r.f2), changePct: num(r.f3), turnoverYuan: num(r.f6)
          })
          return {
            code: s.Code,
            name: s.Name,
            changePct: sq?.changePct ?? null,
            turnoverYuan: sq?.turnoverYuan ?? null,
            quoteTime: sq?.quoteTime ?? null,
            memberCount: num(byGain?.data?.total),
            topGainers: Array.isArray(byGain?.data?.diff) ? byGain.data.diff.map(mapMember) : [],
            topTurnover: Array.isArray(byTurnover?.data?.diff) ? byTurnover.data.diff.map(mapMember) : []
          }
        }))

        const etfMap = new Map<string, SuggestItem>()
        for (const list of etfHits) {
          for (const item of list) {
            if (item.Classify === 'Fund' && /^[01]\.\d{6}$/.test(item.QuoteID) && /ETF/i.test(item.Name) && !etfMap.has(item.Code)) {
              etfMap.set(item.Code, item)
            }
          }
        }
        const etfCandidates = [...etfMap.values()].slice(0, 8)
        const etfQuotes = (await Promise.all(etfCandidates.map(async e => {
          const q = await fetchQuote(e.QuoteID, signal).catch(() => null)
          return {
            code: e.Code,
            name: e.Name,
            market: e.SecurityTypeName,
            price: q?.price ?? null,
            changePct: q?.changePct ?? null,
            turnoverYuan: q?.turnoverYuan ?? null,
            quoteTime: q?.quoteTime ?? null
          }
        }))).sort((a, b) => (b.turnoverYuan ?? -1) - (a.turnoverYuan ?? -1)).slice(0, 6)

        if (!sectors.length && !etfQuotes.length) {
          return {
            ok: true,
            found: false,
            provider: 'Eastmoney',
            accessedAt: new Date().toISOString(),
            topic,
            sectors: [],
            etfs: [],
            message: `未检索到与“${topic}”直接匹配的A股概念板块或场内ETF，建议尝试更通用的行业词（如 网络安全、信创、半导体、软件）。`
          }
        }

        return {
          ok: true,
          found: true,
          provider: 'Eastmoney',
          accessedAt: new Date().toISOString(),
          topic,
          sectors,
          etfs: etfQuotes,
          sources: [EM_SUGGEST, EM_CLIST, EM_QUOTE],
          note: `${expansion ? expansion.note + ' ' : ''}ETF已按成交额从高到低排序，优先关注流动性较好的标的。数据仅供讨论参考，不构成投资建议。`
        }
      } catch {
        return fail('fetch_failed', 'A股板块与ETF数据源暂时不可用，未取得实时列表；请如实说明无法确认，不要凭记忆编造股票或ETF代码。')
      }
    }
  }

  const announcementsTool: SceneTool = {
    name: '查询A股公告',
    toolId: 'query_ashare_announcements',
    readOnly: true,
    fields: ['关键词或代码'],
    description: '检索A股官方披露公告（东方财富公告库与巨潮资讯）。输入股票代码/名称可查该股最新公告；输入主题关键词（如 抗量子密码、商密、中标、业绩预告）可查全市场相关公司公告及官方原文链接。',
    async execute(fields, { signal }) {
      const query = clip(fields['关键词或代码'], 80)
      if (!query) return fail('invalid_input', '关键词或代码不能为空。')
      try {
        const cleanCode = query.replace(/^(sh|sz|bj)\.?/i, '')
        let resolvedCode: string | null = /^\d{6}$/.test(cleanCode) ? cleanCode : null
        let resolvedName: string | null = null
        if (!resolvedCode && query.length <= 12) {
          const hits = await suggest(query, 6, signal).catch(() => [])
          const exactStock = hits.find(x => x.Classify === 'AStock' && x.Name === query)
          if (exactStock) {
            resolvedCode = exactStock.Code
            resolvedName = exactStock.Name
          }
        }

        if (resolvedCode) {
          const url = `${EM_ANN}?${new URLSearchParams({
            sr: '-1', page_size: '8', page_index: '1', ann_type: 'A', stock_list: resolvedCode
          })}`
          const data = await fetchJson(url, signal, { headers: { Referer: 'https://data.eastmoney.com/' } })
          const list = Array.isArray(data?.data?.list) ? data.data.list : []
          const items = list.slice(0, 8).map((row: any) => {
            const codeInfo = Array.isArray(row.codes) ? row.codes[0] : undefined
            const col = Array.isArray(row.columns) ? row.columns[0] : undefined
            const artCode = clip(row.art_code, 60)
            const stockCode = clip(codeInfo?.stock_code ?? resolvedCode, 16)
            return {
              stockCode,
              stockName: clip(codeInfo?.short_name ?? resolvedName ?? '', 40),
              title: clip(row.title_ch ?? row.title, 200),
              category: clip(col?.column_name ?? '', 60),
              publishedAt: clip(row.notice_date ?? row.display_time, 32),
              announcementId: artCode,
              url: artCode ? `https://data.eastmoney.com/notices/detail/${stockCode}/${artCode}.html` : null
            }
          })
          return {
            ok: true,
            found: items.length > 0,
            mode: 'stock',
            provider: 'Eastmoney Official Disclosures',
            accessedAt: new Date().toISOString(),
            query,
            stockCode: resolvedCode,
            items,
            source: url,
            note: items.length ? '以上为交易所官方披露公告标题与原文链接。' : `未检索到 ${resolvedCode} 的近期公开公告。`
          }
        }

        const body = new URLSearchParams({
          pageNum: '1', pageSize: '8', column: 'szse', tabName: 'fulltext',
          searchkey: query, seDate: '', isHLtitle: 'false'
        }).toString()
        const data = await fetchJson(CNINFO_QUERY, signal, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://www.cninfo.com.cn/' },
          body
        })
        const list = Array.isArray(data?.announcements) ? data.announcements : []
        const items = list.slice(0, 8).map((row: any) => ({
          stockCode: clip(row.secCode, 16),
          stockName: clip(row.secName, 40),
          title: clip(String(row.announcementTitle ?? '').replace(/<[^>]+>/g, ''), 200),
          publishedAt: bjTime(num(row.announcementTime)),
          announcementId: clip(row.announcementId, 60),
          url: typeof row.adjunctUrl === 'string' && row.adjunctUrl ? `https://static.cninfo.com.cn/${row.adjunctUrl.replace(/^\/+/, '')}` : null
        }))
        return {
          ok: true,
          found: items.length > 0,
          mode: 'keyword',
          provider: 'Cninfo (巨潮资讯)',
          accessedAt: new Date().toISOString(),
          query,
          totalMatched: num(data?.totalAnnouncement) ?? items.length,
          items,
          source: CNINFO_QUERY,
          note: items.length ? '以上来自巨潮资讯官方公告检索，每条均附原文PDF链接。' : `巨潮资讯未检索到包含“${query}”的近期公告。`
        }
      } catch {
        return fail('fetch_failed', '官方公告检索服务暂时不可用，未取得公告列表；请如实说明查询失败，不要编造公告内容。')
      }
    }
  }

  const newsTool: SceneTool = {
    name: '查询A股快讯',
    toolId: 'query_ashare_news',
    readOnly: true,
    fields: ['关键词'],
    description: '查询最新7×24小时A股及全球财经电报快讯。填“最新”或“今日”获取近期头条快讯；填具体关键词（如 密码、网安、芯片、央行、汇率）在近期快讯中筛选相关消息。',
    async execute(fields, { signal }) {
      const raw = clip(fields['关键词'], 60)
      if (!raw) return fail('invalid_input', '关键词不能为空；查最新快讯请填“最新”。')
      try {
        const columns = ['102', '103']
        const pages = await Promise.all(columns.map(fastColumn => {
          const url = `${EM_FASTNEWS}?${new URLSearchParams({
            client: 'web', biz: 'web_724', fastColumn, sortEnd: '', pageSize: '30', req_trace: '1'
          })}`
          return fetchJson(url, signal).catch(() => null)
        }))
        const seen = new Set<string>()
        const all: Array<{ code: string; publishedAt: string; title: string; summary: string; url: string | null }> = []
        for (const p of pages) {
          const rows = p?.data?.fastNewsList
          if (!Array.isArray(rows)) continue
          for (const row of rows) {
            const code = clip(row.code, 40)
            if (!code || seen.has(code)) continue
            seen.add(code)
            const summary = clip(row.summary, 400)
            const title = clip(row.title, 160) || summary.slice(0, 60)
            all.push({
              code,
              publishedAt: clip(row.showTime, 32),
              title,
              summary,
              url: /^\d+$/.test(code) ? `https://finance.eastmoney.com/a/${code}.html` : null
            })
          }
        }
        if (!all.length) return fail('fetch_failed', '7×24快讯接口未返回有效数据，请稍后重试。')
        all.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))

        const isLatest = /^(最新|今日|今天|大盘|快讯|热点|全部)$/i.test(raw)
        const terms = raw.split(/[\s,，、]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
        const matched = isLatest
          ? all.slice(0, 10)
          : all.filter(item => {
              const hay = `${item.title} ${item.summary}`.toLowerCase()
              return terms.some(t => hay.includes(t))
            }).slice(0, 10)

        return {
          ok: true,
          found: matched.length > 0,
          provider: 'Eastmoney 7x24 FastNews',
          accessedAt: new Date().toISOString(),
          query: raw,
          scannedCount: all.length,
          items: matched,
          source: EM_FASTNEWS,
          note: matched.length
            ? `已从最新 ${all.length} 条7×24财经快讯中筛选出 ${matched.length} 条。`
            : `在最新 ${all.length} 条7×24快讯中未命中“${raw}”（不代表全网无此消息，可搭配查询A股公告或搜索公开信息进一步查证）。`
        }
      } catch {
        return fail('fetch_failed', '财经快讯数据源暂时不可用，请如实说明无法获取最新快讯。')
      }
    }
  }

  return [quoteTool, themeTool, announcementsTool, newsTool]
}
