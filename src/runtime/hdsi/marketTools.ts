import type { SceneTool, SceneToolset } from './sceneActions'

export const ASHARE_TOOLSET_NAME = 'A股投研'
export const ASHARE_TOOLSET_KEYWORDS = /A股|沪深|大盘|沪指|深证|深成指|创业板|科创50|北证50|涨停|跌停|连板|板块|概念股|个股|股票|股价|现价|收盘价|涨跌|行情|点位|成交额|量比|均线|分位|回撤|观察本|自选股|证伪|巨潮|公告|快讯|电报|ETF|(?:^|\D)(?:00|30|60|68|15|51|56|58|83|87)\d{4}(?:\D|$)/i

type MarketToolsOptions = { fetch?: typeof fetch }

const EM_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Referer: 'https://quote.eastmoney.com/'
}
const EM_SUGGEST = 'https://searchapi.eastmoney.com/api/suggest/get'
const EM_QUOTE = 'https://push2.eastmoney.com/api/qt/stock/get'
const EM_ULIST = 'https://push2.eastmoney.com/api/qt/ulist.np/get'
const EM_CLIST = 'https://push2.eastmoney.com/api/qt/clist/get'
const EM_KLINE = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'
const EM_ZTPOOL = 'https://push2ex.eastmoney.com/getTopicZTPool'
const EM_ANN = 'https://np-anotice-stock.eastmoney.com/api/security/ann'
const EM_FASTNEWS = 'https://np-listapi.eastmoney.com/comm/web/getFastNewsList'
const CNINFO_QUERY = 'https://www.cninfo.com.cn/new/hisAnnouncement/query'
const TX_QUOTE = 'https://qt.gtimg.cn/q='
const TX_KLINE = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get'

function secidToTencentSymbol(secid: string): string | null {
  const m = /^([01])\.(\d{6})$/.exec(secid.trim())
  if (!m) return null
  const [, market, code] = m
  if (market === '1') return `sh${code}`
  if (/^[489]/.test(code)) return `bj${code}`
  return `sz${code}`
}

function inferSecidFromCode(code: string): { secid: string; code: string; market: string; type: string } | null {
  if (!/^\d{6}$/.test(code)) return null
  if (/^(?:60|68|51|56|58|50)/.test(code)) {
    const isFund = /^(?:50|51|56|58)/.test(code)
    return { secid: `1.${code}`, code, market: '沪A', type: isFund ? 'ETF/场内基金' : 'A股' }
  }
  if (/^(?:00|30|15|16)/.test(code)) {
    const isFund = /^(?:15|16)/.test(code)
    return { secid: `0.${code}`, code, market: '深A', type: isFund ? 'ETF/场内基金' : 'A股' }
  }
  if (/^(?:43|83|87|88|89|92)/.test(code)) {
    return { secid: `0.${code}`, code, market: '北A', type: code === '899050' ? '指数' : 'A股' }
  }
  return null
}

function formatTencentTime(raw: string | undefined): string | null {
  const s = (raw ?? '').trim()
  if (/^\d{14}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}`
  }
  return null
}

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
const round = (value: number | null, digits = 2): number | null => {
  if (value === null || !Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
/** Convert RMB yuan to 亿元 (1e8) with 2 decimals to prevent LLM mental-math unit errors. */
const toYi = (yuan: number | null): number | null => yuan === null ? null : round(yuan / 1e8, 2)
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

type KlineBar = {
  date: string
  open: number | null
  close: number | null
  high: number | null
  low: number | null
  volumeHands: number | null
  turnoverYuan: number | null
  turnoverYi: number | null
  changePct: number | null
}

function periodReturnPct(bars: KlineBar[], lookback: number): number | null {
  if (bars.length < 2) return null
  const last = bars[bars.length - 1]?.close
  const baseIdx = Math.max(0, bars.length - 1 - lookback)
  const base = bars[baseIdx]?.close
  if (last === null || base === null || base <= 0) return null
  return round(((last - base) / base) * 100, 2)
}

function computeAnalytics(bars: KlineBar[], shBars: KlineBar[], currentPrice: number | null, currentTurnoverYuan: number | null) {
  if (!bars.length) return null
  const closes = bars.map(b => b.close).filter((v): v is number => v !== null && v > 0)
  const highs = bars.map(b => b.high).filter((v): v is number => v !== null && v > 0)
  const lows = bars.map(b => b.low).filter((v): v is number => v !== null && v > 0)
  const latestClose = currentPrice ?? closes[closes.length - 1] ?? null
  const high60d = highs.length ? Math.max(...highs) : null
  const low60d = lows.length ? Math.min(...lows) : null
  const position60dPct = (latestClose !== null && high60d !== null && low60d !== null && high60d > low60d)
    ? round(((latestClose - low60d) / (high60d - low60d)) * 100, 1)
    : null
  const drawdownFrom60dHighPct = (latestClose !== null && high60d !== null && high60d > 0)
    ? round(((latestClose - high60d) / high60d) * 100, 2)
    : null
  const ma = (n: number) => {
    if (closes.length < n) return null
    const slice = closes.slice(-n)
    return round(slice.reduce((a, b) => a + b, 0) / slice.length, 3)
  }
  const ma5 = ma(5), ma20 = ma(20), ma60 = ma(60)

  // Compare latest turnover vs prior 5 sessions average turnover
  const priorTurnovers = bars.slice(-6, -1).map(b => b.turnoverYuan).filter((v): v is number => v !== null && v > 0)
  const latestTurnover = currentTurnoverYuan ?? bars[bars.length - 1]?.turnoverYuan ?? null
  const avg5dTurnover = priorTurnovers.length ? priorTurnovers.reduce((a, b) => a + b, 0) / priorTurnovers.length : null
  const turnoverRatio5d = (latestTurnover !== null && avg5dTurnover !== null && avg5dTurnover > 0)
    ? round(latestTurnover / avg5dTurnover, 2)
    : null

  const return5dPct = periodReturnPct(bars, 5)
  const return20dPct = periodReturnPct(bars, 20)
  const return60dPct = periodReturnPct(bars, 59)
  const sh5d = periodReturnPct(shBars, 5)
  const sh20d = periodReturnPct(shBars, 20)

  return {
    barsUsed: bars.length,
    return5dPct,
    return20dPct,
    return60dPct,
    high60d,
    low60d,
    position60dPct,
    drawdownFrom60dHighPct,
    ma5,
    ma20,
    ma60,
    aboveMa20: latestClose !== null && ma20 !== null ? latestClose >= ma20 : null,
    turnoverRatio5d,
    relativeToShIndex5dPct: return5dPct !== null && sh5d !== null ? round(return5dPct - sh5d, 2) : null,
    relativeToShIndex20dPct: return20dPct !== null && sh20d !== null ? round(return20dPct - sh20d, 2) : null
  }
}

/** Host-side read-only A-share market overview, quote analytics, theme/ETF, official announcement, and telegraph tools. */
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

  const fetchTencentQuotes = async (secids: string[], signal: AbortSignal) => {
    const pairs = secids
      .map(secid => ({ secid, sym: secidToTencentSymbol(secid) }))
      .filter((x): x is { secid: string; sym: string } => !!x.sym)
    const result = new Map<string, {
      url: string
      provider: 'Tencent Finance'
      code: string
      name: string
      price: number | null
      high: number | null
      low: number | null
      open: number | null
      prevClose: number | null
      change: number | null
      changePct: number | null
      volumeHands: number | null
      turnoverYuan: number | null
      turnoverYi: number | null
      turnoverRatePct: number | null
      peTtm: number | null
      pb: number | null
      totalMarketCapYi: number | null
      floatMarketCapYi: number | null
      upCount: number | null
      downCount: number | null
      quoteTime: string | null
    }>()
    if (!pairs.length) return result
    const url = `${TX_QUOTE}${pairs.map(p => p.sym).join(',')}`
    const response = await request(url, {
      redirect: 'error',
      headers: { 'User-Agent': EM_HEADERS['User-Agent'] },
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const buf = await response.arrayBuffer()
    if (buf.byteLength > 500000) throw new Error('Response too large')
    const text = new TextDecoder('gb18030').decode(buf)
    const symToSecid = new Map(pairs.map(p => [p.sym, p.secid]))
    for (const line of text.split(';').map(s => s.trim()).filter(Boolean)) {
      const m = /^v_([a-z0-9]+)="(.*)"$/.exec(line)
      if (!m) continue
      const secid = symToSecid.get(m[1])
      if (!secid) continue
      const f = m[2].split('~')
      if (f.length < 38 || !f[2]) continue
      const p35Parts = (f[35] ?? '').split('/')
      const yuanFromP35 = p35Parts.length >= 3 ? num(p35Parts[2]) : null
      const amtWan = num(f[37])
      const turnoverYuan = yuanFromP35 ?? (amtWan !== null ? amtWan * 10000 : null)
      const rawPb = num(f[46])
      result.set(secid, {
        url,
        provider: 'Tencent Finance',
        code: clip(f[2], 16),
        name: clip(f[1], 80),
        price: num(f[3]),
        prevClose: num(f[4]),
        open: num(f[5]),
        volumeHands: num(f[6]),
        quoteTime: formatTencentTime(f[30]),
        change: num(f[31]),
        changePct: num(f[32]),
        high: num(f[33]),
        low: num(f[34]),
        turnoverYuan,
        turnoverYi: toYi(turnoverYuan),
        turnoverRatePct: num(f[38]),
        peTtm: num(f[39]),
        floatMarketCapYi: num(f[44]),
        totalMarketCapYi: num(f[45]),
        pb: rawPb !== null && rawPb > 0 ? rawPb : null,
        upCount: null,
        downCount: null
      })
    }
    return result
  }

  const fetchTencentKlines = async (secid: string, limit: number, signal: AbortSignal): Promise<KlineBar[]> => {
    const sym = secidToTencentSymbol(secid)
    if (!sym) return []
    const url = `${TX_KLINE}?${new URLSearchParams({ param: `${sym},day,,,${limit},qfq` })}`
    const data = await fetchJson(url, signal, { headers: { Referer: 'https://gu.qq.com/' } })
    const node = data?.data?.[sym]
    const rawBars: unknown = node?.qfqday ?? node?.day
    if (!Array.isArray(rawBars)) return []
    const bars: KlineBar[] = []
    let prevClose: number | null = null
    for (const row of rawBars) {
      if (!Array.isArray(row) || row.length < 6) continue
      const date = clip(row[0], 16)
      const open = num(row[1])
      const close = num(row[2])
      const high = num(row[3])
      const low = num(row[4])
      const volumeHands = num(row[5])
      const changePct = prevClose !== null && prevClose > 0 && close !== null
        ? round(((close - prevClose) / prevClose) * 100, 2)
        : null
      if (close !== null) prevClose = close
      if (!date) continue
      bars.push({ date, open, close, high, low, volumeHands, turnoverYuan: null, turnoverYi: null, changePct })
    }
    return bars
  }

  const fetchQuote = async (secid: string, signal: AbortSignal) => {
    try {
      const fields = 'f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f104,f105,f116,f117,f162,f167,f168,f169,f170'
      const url = `${EM_QUOTE}?${new URLSearchParams({ fltt: '2', invt: '2', secid, fields })}`
      const data = await fetchJson(url, signal)
      const d = data?.data
      if (d && typeof d.f57 === 'string') {
        const turnoverYuan = num(d.f48)
        const totalMarketCapYuan = num(d.f116)
        const floatMarketCapYuan = num(d.f117)
        return {
          url,
          provider: 'Eastmoney' as const,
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
          turnoverYuan,
          turnoverYi: toYi(turnoverYuan),
          turnoverRatePct: num(d.f168),
          peTtm: num(d.f162),
          pb: num(d.f167),
          totalMarketCapYi: toYi(totalMarketCapYuan),
          floatMarketCapYi: toYi(floatMarketCapYuan),
          upCount: num(d.f104),
          downCount: num(d.f105),
          quoteTime: bjTime(num(d.f86) ? num(d.f86)! * 1000 : null)
        }
      }
    } catch {}
    const txMap = await fetchTencentQuotes([secid], signal).catch(() => null)
    return txMap?.get(secid) ?? null
  }

  const fetchKlines = async (secid: string, limit: number, signal: AbortSignal): Promise<KlineBar[]> => {
    try {
      const url = `${EM_KLINE}?${new URLSearchParams({
        secid, fields1: 'f1,f2,f3', fields2: 'f51,f52,f53,f54,f55,f56,f57,f59',
        klt: '101', fqt: '1', end: '20500101', lmt: String(limit)
      })}`
      const data = await fetchJson(url, signal)
      const lines: unknown = data?.data?.klines
      if (Array.isArray(lines) && lines.length) {
        return lines.map(line => {
          const [date, open, close, high, low, volumeHands, turnoverYuan, changePct] = String(line).split(',')
          const tYuan = num(turnoverYuan)
          return {
            date,
            open: num(open),
            close: num(close),
            high: num(high),
            low: num(low),
            volumeHands: num(volumeHands),
            turnoverYuan: tYuan,
            turnoverYi: toYi(tYuan),
            changePct: num(changePct)
          }
        }).filter(row => !!row.date)
      }
    } catch {}
    return fetchTencentKlines(secid, limit, signal).catch(() => [])
  }

  const resolveSymbol = async (raw: string, signal: AbortSignal) => {
    const cleaned = raw.trim()
    const normalized = cleaned.replace(/^(sh|sz|bj)\.?/i, '')
    if (Object.hasOwn(WELL_KNOWN_INDICES, cleaned)) {
      const idx = WELL_KNOWN_INDICES[cleaned]
      return { ok: true as const, item: { secid: idx.secid, code: idx.code, name: idx.name, type: '指数', market: idx.market } }
    }
    const items = await suggest(normalized, 12, signal).catch(() => [])
    const valid = items.filter(x =>
      (x.Classify === 'AStock' && /^[01]\.\d{6}$/.test(x.QuoteID)) ||
      (x.Classify === 'Fund' && /^[01]\.\d{6}$/.test(x.QuoteID)) ||
      (x.Classify === 'Index' && /^[01]\.\d{6}$/.test(x.QuoteID))
    )
    if (!valid.length) {
      const inferred = inferSecidFromCode(normalized)
      if (inferred) {
        return { ok: true as const, item: { ...inferred, name: inferred.code } }
      }
      return { ok: false as const, errorType: 'not_found' as const, candidates: [] as SuggestItem[] }
    }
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

  const overviewTool: SceneTool = {
    name: '查询A股大盘概览',
    toolId: 'query_ashare_overview',
    brief: 'A股指数、成交额与涨停情绪',
    readOnly: true,
    fields: [],
    description: '查询A股市场全貌：主要指数（上证/深证/创业板/科创50/北证50）、沪深北总成交额（亿元）、全市场涨跌家数、领涨/领跌前5概念板块及最新交易日涨停池情绪与最高连板梯队。适合聊大盘温度、市场风格与题材情绪时调用。',
    async execute(_fields, { signal }) {
      try {
        const indexSecids = ['1.000001', '0.399001', '0.399006', '1.000688', '0.899050']
        const indexUrl = `${EM_ULIST}?${new URLSearchParams({
          fltt: '2', invt: '2',
          fields: 'f2,f3,f4,f6,f12,f14,f104,f105,f106',
          secids: indexSecids.join(',')
        })}`
        const topConceptUrl = `${EM_CLIST}?${new URLSearchParams({
          pn: '1', pz: '5', po: '1', np: '1', fltt: '2', invt: '2', fid: 'f3',
          fs: 'm:90+t:3', fields: 'f12,f14,f3,f6,f104,f105,f128,f136,f140'
        })}`
        const botConceptUrl = `${EM_CLIST}?${new URLSearchParams({
          pn: '1', pz: '5', po: '0', np: '1', fltt: '2', invt: '2', fid: 'f3',
          fs: 'm:90+t:3', fields: 'f12,f14,f3,f6,f104,f105'
        })}`

        const [idxData, topData, botData, shLatest] = await Promise.all([
          fetchJson(indexUrl, signal).catch(() => null),
          fetchJson(topConceptUrl, signal).catch(() => null),
          fetchJson(botConceptUrl, signal).catch(() => null),
          fetchKlines('1.000001', 1, signal).catch(() => [])
        ])
        const diff = Array.isArray(idxData?.data?.diff) ? idxData.data.diff : []
        let usedTencentFallback = false
        let indices: Array<{
          code: string
          name: string
          price: number | null
          changePct: number | null
          change: number | null
          turnoverYi: number | null
          upCount: number | null
          downCount: number | null
          flatCount: number | null
        }> = []
        let totalTurnoverYuan = 0
        let upCount: number | null = 0
        let downCount: number | null = 0
        let flatCount: number | null = 0
        let upRatioPct: number | null = null
        const sources: string[] = []

        if (diff.length) {
          indices = diff.map((r: any) => ({
            code: clip(r.f12, 16),
            name: clip(r.f14, 32),
            price: num(r.f2),
            changePct: num(r.f3),
            change: num(r.f4),
            turnoverYi: toYi(num(r.f6)),
            upCount: num(r.f104),
            downCount: num(r.f105),
            flatCount: num(r.f106)
          }))
          // Sum SH + SZ + BJ breadth & turnover (000001 + 399001 + 899050)
          const marketRoots = diff.filter((r: any) => ['000001', '399001', '899050'].includes(String(r.f12)))
          totalTurnoverYuan = marketRoots.reduce((sum: number, r: any) => sum + (num(r.f6) ?? 0), 0)
          const up = marketRoots.reduce((sum: number, r: any) => sum + (num(r.f104) ?? 0), 0)
          const down = marketRoots.reduce((sum: number, r: any) => sum + (num(r.f105) ?? 0), 0)
          const flat = marketRoots.reduce((sum: number, r: any) => sum + (num(r.f106) ?? 0), 0)
          upCount = up
          downCount = down
          flatCount = flat
          const totalStocks = up + down + flat
          upRatioPct = totalStocks > 0 ? round((up / totalStocks) * 100, 1) : null
          sources.push(indexUrl, topConceptUrl)
        } else {
          const txQuotes = await fetchTencentQuotes(indexSecids, signal)
          if (!txQuotes.size) return fail('fetch_failed', '大盘指数接口未返回有效数据。')
          usedTencentFallback = true
          indices = indexSecids
            .map(secid => txQuotes.get(secid))
            .filter((q): q is NonNullable<typeof q> => !!q)
            .map(q => ({
              code: q.code,
              name: q.name,
              price: q.price,
              changePct: q.changePct,
              change: q.change,
              turnoverYi: q.turnoverYi,
              upCount: null,
              downCount: null,
              flatCount: null
            }))
          const marketRoots = ['1.000001', '0.399001', '0.899050']
            .map(secid => txQuotes.get(secid))
            .filter((q): q is NonNullable<typeof q> => !!q)
          totalTurnoverYuan = marketRoots.reduce((sum, q) => sum + (q.turnoverYuan ?? 0), 0)
          upCount = null
          downCount = null
          flatCount = null
          upRatioPct = null
          const firstUrl = txQuotes.values().next().value?.url
          if (firstUrl) sources.push(firstUrl)
        }

        const tradeDateIso = shLatest[shLatest.length - 1]?.date ?? new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })

        // Derive latest trading date (YYYYMMDD) for limit-up pool
        const ztDate = tradeDateIso.replace(/-/g, '')
        let sentiment: Record<string, unknown> | null = null
        if (/^\d{8}$/.test(ztDate)) {
          const ztUrl = `${EM_ZTPOOL}?${new URLSearchParams({
            ut: '7eea3edcaed734bea9cbfc24409ed989', dpt: 'wz.ztzt',
            Pageindex: '0', pagesize: '100', sort: 'fbt:asc', date: ztDate
          })}`
          const zt = await fetchJson(ztUrl, signal).catch(() => null)
          if (zt?.data) {
            const pool = (Array.isArray(zt.data.pool) ? [...zt.data.pool] : [])
              .sort((a: any, b: any) => (num(b.lbc) ?? 0) - (num(a.lbc) ?? 0) || (num(b.amount) ?? 0) - (num(a.amount) ?? 0))
            const maxStreak = pool.reduce((m: number, p: any) => Math.max(m, num(p.lbc) ?? 0), 0)
            sentiment = {
              tradeDate: String(zt.data.qdate ?? ztDate),
              limitUpCount: num(zt.data.tc) ?? pool.length,
              maxStreak,
              topStreaks: pool.slice(0, 5).map((p: any) => ({
                code: clip(p.c, 16),
                name: clip(p.n, 32),
                streak: num(p.lbc),
                industry: clip(p.hybk, 32),
                turnoverYi: toYi(num(p.amount))
              }))
            }
          }
        }

        const mapConcept = (r: any) => ({
          code: clip(r.f12, 16),
          name: clip(r.f14, 40),
          changePct: num(r.f3),
          turnoverYi: toYi(num(r.f6)),
          upCount: num(r.f104),
          downCount: num(r.f105),
          ...(r.f128 ? { leadStock: { code: clip(r.f140, 16), name: clip(r.f128, 32), changePct: num(r.f136) } } : {})
        })

        return {
          ok: true,
          provider: usedTencentFallback ? 'Tencent Finance (fallback)' : 'Eastmoney',
          accessedAt: new Date().toISOString(),
          tradeDate: tradeDateIso,
          indices,
          breadth: {
            totalTurnoverYi: toYi(totalTurnoverYuan),
            upCount,
            downCount,
            flatCount,
            upRatioPct
          },
          sentiment,
          topConcepts: Array.isArray(topData?.data?.diff) ? topData.data.diff.map(mapConcept) : [],
          bottomConcepts: Array.isArray(botData?.data?.diff) ? botData.data.diff.map(mapConcept) : [],
          sources,
          note: usedTencentFallback
            ? '东财主行情通道暂不可用，已自动切换腾讯财经获取主要指数与沪深北总成交额（亿元）；涨跌家数、板块排行与涨停池暂缺，请勿编造。'
            : '成交额已统一换算为“亿元”（turnoverYi）。休市期间展示最近交易日收盘盘面。'
        }
      } catch {
        return fail('fetch_failed', 'A股大盘概览数据源暂时不可用，请如实说明无法获取当前大盘数据。')
      }
    }
  }

  const quoteTool: SceneTool = {
    name: '查询A股行情',
    toolId: 'query_ashare_quote',
    brief: '个股/ETF/指数行情与60日指标',
    readOnly: true,
    fields: ['标的'],
    description: '实时查询沪深北A股个股、场内ETF或主要指数的行情、涨跌幅、成交额（亿元）、市值（亿元）、估值，并自动计算近5/20/60日涨跌幅、60日价格分位、MA5/20/60、5日量比及相对上证指数强弱。支持6位代码或中文名称。只在获得成功观察后才可引用具体价格与涨跌幅。',
    validateReply({ userMessage, reply, observations }) {
      if (!/股价|现价|收盘价|涨跌幅|涨了多少|跌了多少|行情|点位/.test(userMessage)) return
      const ok = observations.some(o =>
        ['查询A股行情', '查询A股板块ETF', '查询A股大盘概览'].includes(o.tool) && (o.result as { ok?: boolean } | null)?.ok === true
      )
      if (!ok && /\d+(?:\.\d+)?\s*(?:元|块|%|点)/.test(reply)) {
        return '当前没有成功的A股行情观察，不能编造具体价格、点位或涨跌幅。请先调用查询A股行情、查询A股板块ETF或查询A股大盘概览；若查询失败，请如实说明无法确认。'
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
        const [quote, klines60, shKlines] = await Promise.all([
          fetchQuote(resolved.item.secid, signal),
          fetchKlines(resolved.item.secid, 60, signal).catch(() => []),
          resolved.item.secid === '1.000001'
            ? Promise.resolve<KlineBar[]>([])
            : fetchKlines('1.000001', 25, signal).catch(() => [])
        ])
        if (!quote) return fail('fetch_failed', '行情接口返回数据不完整，未能确认当前价格。')
        const { url, provider, upCount: _u, downCount: _d, ...quoteData } = quote
        const analytics = computeAnalytics(klines60, shKlines, quoteData.price, quoteData.turnoverYuan)
        return {
          ok: true,
          provider,
          accessedAt: new Date().toISOString(),
          symbol: { code: quoteData.code, name: quoteData.name, market: resolved.item.market, type: resolved.item.type },
          quote: quoteData,
          analytics,
          recentDays: klines60.slice(-5).map(d => ({
            date: d.date, open: d.open, close: d.close, high: d.high, low: d.low,
            turnoverYi: d.turnoverYi, changePct: d.changePct
          })),
          source: url,
          note: '成交额与市值已直接换算为亿元（turnoverYi / totalMarketCapYi / floatMarketCapYi），引用大数时请直接使用亿元字段。position60dPct表示近60日区间分位（0%最低，100%最高），turnoverRatio5d表示当日成交额与前5日均额之比。休市期间返回最近交易日收盘快照。数据仅供讨论与核对，不构成投资建议。'
        }
      } catch {
        return fail('fetch_failed', 'A股行情数据源暂时不可用，未取得报价；请如实说明无法确认，不要凭记忆编造价格。')
      }
    }
  }

  const themeTool: SceneTool = {
    name: '查询A股板块ETF',
    toolId: 'query_ashare_theme',
    brief: '概念板块、核心股与场内ETF',
    readOnly: true,
    fields: ['主题'],
    description: '按行业、概念或催化事件方向（如 网安、密码、信创、算力、半导体、机器人、红利）查询A股对应概念板块涨跌幅、涨跌家数（判断普涨还是分化）、成交额（亿元）、领涨及高成交核心个股、以及可交易的相关场内ETF列表。',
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
            price: num(r.f2), changePct: num(r.f3), turnoverYi: toYi(num(r.f6))
          })
          return {
            code: s.Code,
            name: s.Name,
            changePct: sq?.changePct ?? null,
            turnoverYi: sq?.turnoverYi ?? null,
            upCount: sq?.upCount ?? null,
            downCount: sq?.downCount ?? null,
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
            turnoverYi: q?.turnoverYi ?? null,
            turnoverYuan: q?.turnoverYuan ?? null,
            quoteTime: q?.quoteTime ?? null
          }
        }))).sort((a, b) => (b.turnoverYuan ?? -1) - (a.turnoverYuan ?? -1))
          .slice(0, 6)
          .map(({ turnoverYuan: _raw, ...rest }) => rest)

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
          note: `${expansion ? expansion.note + ' ' : ''}成交额已直接换算为亿元（turnoverYi）；ETF已按成交额从高到低排序，优先关注流动性较好的标的。数据仅供讨论参考，不构成投资建议。`
        }
      } catch {
        return fail('fetch_failed', 'A股板块与ETF数据源暂时不可用，未取得实时列表；请如实说明无法确认，不要凭记忆编造股票或ETF代码。')
      }
    }
  }

  const announcementsTool: SceneTool = {
    name: '查询A股公告',
    toolId: 'query_ashare_announcements',
    brief: '查个股或关键词官方公告',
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
    brief: '查7x24财经电报快讯',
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

  return [overviewTool, quoteTool, themeTool, announcementsTool, newsTool]
}

export function createMarketToolset(options: MarketToolsOptions = {}, extraTools: SceneTool[] = []): SceneToolset {
  return {
    name: ASHARE_TOOLSET_NAME,
    brief: 'A股大盘、行情指标、板块ETF、公告快讯与观察本',
    keywords: ASHARE_TOOLSET_KEYWORDS,
    tools: [...createMarketTools(options), ...extraTools]
  }
}
