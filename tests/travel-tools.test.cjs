const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')

const { SceneActionStore } = require('../dist/runtime/hdsi/sceneActions')
const { startHdsiRuntime } = require('../dist/runtime/hdsi/hdsiRuntime')
const {
  createTravelToolset,
  createTravelTools,
  TRAVEL_TOOLSET_NAME,
  TRAVEL_TOOLSET_KEYWORDS
} = require('../dist/runtime/hdsi/travelTools')

function makeMockFetch() {
  const seen = []
  const mockFetch = async (rawUrl, init) => {
    const url = String(rawUrl)
    seen.push({ url, method: init?.method || 'GET', body: init?.body ? String(init.body) : '' })

    if (url.startsWith('https://restapi.amap.com/v5/place/text')) {
      const u = new URL(url)
      const kw = u.searchParams.get('keywords') || ''
      if (kw.includes('静安寺')) {
        return new Response(
          JSON.stringify({
            status: '1',
            info: 'OK',
            pois: [
              {
                name: '静安寺',
                type: '风景名胜;寺庙道观',
                address: '南京西路1686号',
                adname: '静安区',
                cityname: '上海市',
                citycode: '021',
                location: '121.445320,31.223505',
                business: { rating: '4.7', cost: '50.00', opentime_today: '07:30-17:00', tag: '古刹,地标' }
              }
            ]
          }),
          { status: 200 }
        )
      }
      if (kw.includes('新天地')) {
        return new Response(
          JSON.stringify({
            status: '1',
            info: 'OK',
            pois: [
              {
                name: '上海新天地',
                type: '购物服务;商圈',
                address: '太仓路181弄',
                adname: '黄浦区',
                cityname: '上海市',
                citycode: '021',
                location: '121.474826,31.219412',
                business: { rating: '4.8', cost: '', opentime_today: '10:00-22:00', tag: '石库门,步行街' }
              }
            ]
          }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({
          status: '1',
          info: 'OK',
          pois: [
            {
              name: '莱莱小笼(静安店)',
              type: '餐饮服务;中餐厅;小笼包',
              address: '万航渡路50号',
              adname: '静安区',
              cityname: '上海市',
              citycode: '021',
              location: '121.446100,31.224800',
              business: {
                rating: '4.7',
                cost: '65.00',
                opentime_today: '08:00-14:00 15:00-20:00',
                tag: '蟹粉鲜肉小笼,鲜肉小馄饨'
              }
            }
          ]
        }),
        { status: 200 }
      )
    }

    if (url.startsWith('https://restapi.amap.com/v5/place/around')) {
      return new Response(
        JSON.stringify({
          status: '1',
          info: 'OK',
          pois: [
            {
              name: '莱莱小笼(静安店)',
              type: '餐饮服务;中餐厅;小笼包',
              address: '万航渡路50号',
              adname: '静安区',
              cityname: '上海市',
              citycode: '021',
              location: '121.446100,31.224800',
              distance: '168',
              business: {
                rating: '4.7',
                cost: '65.00',
                opentime_today: '08:00-14:00 15:00-20:00',
                tag: '蟹粉鲜肉小笼,鲜肉小馄饨'
              }
            },
            {
              name: '人和馆(静安寺店)',
              type: '餐饮服务;中餐厅;本帮菜',
              address: '愚园路142号',
              adname: '静安区',
              cityname: '上海市',
              citycode: '021',
              location: '121.444500,31.223900',
              distance: '100',
              business: {
                rating: '4.7',
                cost: '154.00',
                opentime_today: '11:00-14:00 17:00-21:30',
                tag: '蟹黄拌饭,红烧肉,本帮熏鱼'
              }
            }
          ]
        }),
        { status: 200 }
      )
    }

    if (url.startsWith('https://restapi.amap.com/v5/direction/walking')) {
      return new Response(
        JSON.stringify({
          status: '1',
          route: { paths: [{ distance: '3669', cost: { duration: '2935' } }] }
        }),
        { status: 200 }
      )
    }

    if (url.startsWith('https://restapi.amap.com/v5/direction/driving')) {
      return new Response(
        JSON.stringify({
          status: '1',
          route: { taxi_cost: '16', paths: [{ distance: '3999', cost: { duration: '1225' } }] }
        }),
        { status: 200 }
      )
    }

    if (url.startsWith('https://restapi.amap.com/v5/direction/transit/integrated')) {
      return new Response(
        JSON.stringify({
          status: '1',
          route: {
            transits: [
              {
                distance: '4004',
                walking_distance: '520',
                cost: { duration: '1596', transit_fee: '3.0' },
                segments: [{ bus: { buslines: [{ name: '地铁2号线(徐泾东--浦东国际机场)' }] } }]
              }
            ]
          }
        }),
        { status: 200 }
      )
    }

    if (url === 'https://api.openai.com/v1/responses') {
      return new Response(
        JSON.stringify({
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: '必点蟹粉小笼；槽点是店内信号弱且座位紧凑；饭点通常需排队 20 分钟。[来源](https://example.com/review)',
                  annotations: [
                    { type: 'url_citation', title: '上海探店实测', url: 'https://example.com/review' }
                  ]
                }
              ]
            }
          ]
        }),
        { status: 200 }
      )
    }

    if (url === 'https://externalcallback.ctrip.com/skills/api/crew/workbuddy/searchInfo') {
      return new Response(
        JSON.stringify({
          result: '推荐静安寺-愚园路半日游：上午逛静安寺，中午吃人和馆，下午去愚园路喝咖啡。',
          messages: [{ internal: 'do-not-expose' }],
          state: { token: 'SECRET_SHOULD_NOT_LEAK' },
          error: null
        }),
        { status: 200 }
      )
    }

    if (url === 'https://mcp-open-cater.meituan.com/v1/api/voyage/openapi/query') {
      return new Response(
        JSON.stringify({
          result: 'SUCCESS',
          code: 0,
          msg: 'ok',
          agentHint: 'INTERNAL_AGENT_HINT_DO_NOT_LEAK',
          data: '![酒店图片](http://p0.meituan.net/400.0/demo.jpg)\n[**沪廊·只此江南(静安寺店)**](http://dpurl.cn/demo123) 评分4.8分，有包厢和宝宝椅。'
        }),
        { status: 200 }
      )
    }

    return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 404 })
  }
  return { mockFetch, seen }
}

test('travelTools: AMap POI/route, dual-layer review check, and Ctrip Wendao parse cleanly without leaking secrets', async () => {
  const { mockFetch, seen } = makeMockFetch()
  const tools = createTravelTools({
    amapKey: 'AMAP_SECRET_KEY_123456',
    ctripKey: 'CTRIP_SECRET_KEY_123456',
    meituanKey: 'MEITUAN_SECRET_KEY_123456',
    openAiKey: 'OPENAI_SECRET_KEY_123456',
    fetch: mockFetch
  })
  const byId = Object.fromEntries(tools.map((t) => [t.toolId, t]))
  const ctx = { signal: new AbortController().signal }

  // 1. Around POI search + budget summary + AMap link
  const pRes = await byId.search_places.execute({ 关键词: '美食', 地点: '静安寺', 城市: '上海', 半径: '1500' }, ctx)
  assert.equal(pRes.ok, true)
  assert.equal(pRes.places.length, 2)
  assert.equal(pRes.places[0].name, '莱莱小笼(静安店)')
  assert.equal(pRes.places[0].avgCostYuan, 65)
  assert.equal(pRes.places[0].rating, 4.7)
  assert.match(pRes.places[0].amapLink, /^https:\/\/uri\.amap\.com\/marker\?/)
  assert.deepEqual(pRes.budgetSummary, { pricedCount: 2, minYuan: 65, medianYuan: 154, maxYuan: 154 })

  // 2. Multi-mode route planning + taxi & metro fares
  const rRes = await byId.plan_route.execute({ 起点: '静安寺', 终点: '新天地', 城市: '上海', 方式: '全部' }, ctx)
  assert.equal(rRes.ok, true)
  assert.equal(rRes.walking.durationMinutes, 49)
  assert.equal(rRes.driving.durationMinutes, 20)
  assert.equal(rRes.driving.taxiCostYuan, 16)
  assert.equal(rRes.transit.durationMinutes, 27)
  assert.equal(rRes.transit.fareYuan, 3)
  assert.deepEqual(rRes.transit.lines, ['地铁2号线'])
  assert.match(rRes.amapNavLink, /^https:\/\/uri\.amap\.com\/navigation\?/)

  // 3. Dual-layer review check (AMap ground truth + OpenAI web search)
  const revRes = await byId.check_place_reviews.execute({ 名称: '莱莱小笼(静安店)', 城市: '上海', 关注点: '排队和必点菜' }, ctx)
  assert.equal(revRes.ok, true)
  assert.equal(revRes.amapInfo.openTime, '08:00-14:00 15:00-20:00')
  assert.match(revRes.webReviews.summary, /蟹粉小笼/)
  assert.doesNotMatch(revRes.webReviews.summary, /https?:\/\//)
  assert.equal(revRes.webReviews.sources[0].url, 'https://example.com/review')

  // 4. Ctrip Wendao extracts ONLY result and never exposes internal state/token
  const cRes = await byId.query_ctrip_travel.execute({ 问题: '上海静安寺周末半日游攻略' }, ctx)
  assert.equal(cRes.ok, true)
  assert.match(cRes.content, /愚园路/)
  const serialized = JSON.stringify(cRes)
  assert.doesNotMatch(serialized, /SECRET_SHOULD_NOT_LEAK|do-not-expose|CTRIP_SECRET_KEY/)

  // Verify Ctrip request body passed inputs.token & inputs.query
  const ctripCall = seen.find((s) => s.url.includes('externalcallback.ctrip.com'))
  assert.ok(ctripCall)
  const body = JSON.parse(ctripCall.body)
  assert.equal(body.inputs.token, 'CTRIP_SECRET_KEY_123456')
  assert.equal(body.inputs.query, '上海静安寺周末半日游攻略')

  // 5. Meituan Travel strips raw image tags, preserves dpurl.cn link, and hides internal fields/secrets
  const mRes = await byId.query_meituan_travel.execute({ 城市: '上海', 问题: '静安寺附近带包厢的高分本帮菜' }, ctx)
  assert.equal(mRes.ok, true)
  assert.match(mRes.content, /dpurl\.cn\/demo123/)
  assert.doesNotMatch(mRes.content, /!\[酒店图片\]/)
  assert.doesNotMatch(JSON.stringify(mRes), /INTERNAL_AGENT_HINT_DO_NOT_LEAK|MEITUAN_SECRET_KEY/)
  const mtCall = seen.find((s) => s.url.includes('mcp-open-cater.meituan.com'))
  assert.ok(mtCall)
  assert.deepEqual(JSON.parse(mtCall.body), { city: '上海', query: '静安寺附近带包厢的高分本帮菜' })

  // 6. Missing credentials fail gracefully without throwing
  const emptyTools = Object.fromEntries(createTravelTools({}).map((t) => [t.toolId, t]))
  const noAmap = await emptyTools.search_places.execute({ 关键词: '美食' }, ctx)
  assert.equal(noAmap.ok, false)
  const noCtrip = await emptyTools.query_ctrip_travel.execute({ 问题: '杭州两日游' }, ctx)
  assert.equal(noCtrip.ok, false)
  const noMeituan = await emptyTools.query_meituan_travel.execute({ 问题: '静安寺本帮菜' }, ctx)
  assert.equal(noMeituan.ok, false)
})

test('travelToolset stays collapsed on normal chat and auto-preopens in DirectChatEngine on review/budget/itinerary intent', async () => {
  const { mockFetch } = makeMockFetch()
  const travelToolset = createTravelToolset({
    amapKey: 'k1',
    ctripKey: 'k2',
    meituanKey: 'k4',
    openAiKey: 'k3',
    fetch: mockFetch
  })

  // Confirm SceneActionStore keeps resident surface minimal
  const store = new SceneActionStore(':memory:', [], [travelToolset])
  try {
    await store.ready
    const residentNames = store.toolDefinitions().map((t) => t.function.name)
    assert.equal(residentNames.includes('search_places'), false)
    assert.equal(residentNames.includes('query_ctrip_travel'), false)
    assert.equal(residentNames.includes('open_toolset'), true)
    assert.equal(TRAVEL_TOOLSET_KEYWORDS.test('早安今天天气不错'), false)
    assert.equal(TRAVEL_TOOLSET_KEYWORDS.test('中午吃啥'), false)
    assert.equal(TRAVEL_TOOLSET_KEYWORDS.test('周末去杭州两日游帮我做个行程和预算'), true)
    assert.equal(TRAVEL_TOOLSET_KEYWORDS.test('帮我查一下静安寺莱莱小笼的口碑和排队避雷'), true)
  } finally {
    await store.close()
  }

  // End-to-end check inside DirectChatEngine: normal turn hides travel tools; travel turn auto-preopens & injects prompt
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'famila-travel-direct-'))
  const observed = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    observed.push({
      sys: String(body.messages?.[0]?.content || ''),
      tools: (body.tools || []).map((t) => t.function?.name)
    })
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '好的，帮你看过了。' } }]
      })
    )
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port

  const rt = await startHdsiRuntime(
    { dataDirectory: tmpDir, model: { baseURL: `http://127.0.0.1:${port}/v1`, modelKey: 'k', model: 'm', vendor: 'openai' } },
    {
      isolatedSqlite: true,
      mode: 'direct',
      eventBatchWindowMs: 20,
      userPortrait: false,
      selfPersona: false,
      exploration: false,
      selfAwakening: false,
      sceneActions: { toolsets: [travelToolset] }
    }
  )

  try {
    // 1. Ordinary chat: zero travel tools, zero travel prompt bloat
    await rt.directEngine.runBatch({
      id: 'b-normal',
      events: [
        {
          id: 'e-normal',
          eventId: 'e-normal',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '早安，刚醒' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'b-normal'
        }
      ],
      anchorId: 'e-normal',
      recovering: false
    })
    assert.equal(observed[0].tools.includes('search_places'), false)
    assert.equal(observed[0].sys.includes('出行与吃喝规划指引'), false)

    // 2. Review + itinerary query: auto-preopens all 4 travel tools and injects compact guidance
    await rt.directEngine.runBatch({
      id: 'b-travel',
      events: [
        {
          id: 'e-travel',
          eventId: 'e-travel',
          type: 'user_message',
          source: 'mobile',
          payload: { text: '帮我查一下静安寺附近好吃的口碑，顺便做个消费安排和下午行程' },
          occurredAt: new Date().toISOString(),
          receivedAt: Date.now(),
          status: 'processing',
          batchId: 'b-travel'
        }
      ],
      anchorId: 'e-travel',
      recovering: false
    })
    const travelTurn = observed[observed.length - 1]
    assert.equal(travelTurn.tools.includes('search_places'), true)
    assert.equal(travelTurn.tools.includes('plan_route'), true)
    assert.equal(travelTurn.tools.includes('check_place_reviews'), true)
    assert.equal(travelTurn.tools.includes('query_ctrip_travel'), true)
    assert.equal(travelTurn.tools.includes('query_meituan_travel'), true)
    assert.ok(travelTurn.sys.includes('出行与吃喝规划指引'))
    assert.equal(travelTurn.tools.includes('open_toolset'), true) // 创作文稿 still available
  } finally {
    await rt.close()
    await new Promise((r) => server.close(r))
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
