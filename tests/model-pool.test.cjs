const assert = require('node:assert/strict')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')

const {
  ModelProviderPool,
  ModelPoolProxy,
  resolveModelPoolProviders,
  adaptRequestBody,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_GEMINI_MODEL
} = require('../dist/runtime/hdsi/modelPool')
const { SceneGateway } = require('../dist/runtime/hdsi/sceneGateway')
const { readRuntimeConfig } = require('../dist/runtime/config')
const { codexEndpoint } = require('../dist/runtime/tasks/codexTransport')

async function listenJsonServer(handler) {
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    try {
      const result = await handler(req, body)
      res.writeHead(result.status ?? 200, { 'Content-Type': 'application/json', ...(result.headers ?? {}) })
      res.end(JSON.stringify(result.body))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: err.message } }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    baseURL: `http://127.0.0.1:${port}`,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
  }
}

async function run() {
  // 1. Gemini prioritized ahead of Qwen automatically when GEMINI_API_KEY is present.
  {
    const providers = resolveModelPoolProviders(
      {
        vendor: 'openai',
        baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        model: 'qwen-plus',
        modelKey: 'sk-qwen-test-key'
      },
      {
        GEMINI_API_KEY: 'AIzaSyFakeGeminiKeyForUnitTest123456',
        FAMILA_GEMINI_CF_AIG_TOKEN: 'cf-aig-secret-token-123'
      }
    )
    assert.equal(providers.length, 2)
    assert.equal(providers[0].kind, 'google')
    assert.equal(providers[0].priority, 1)
    assert.equal(providers[0].baseURL, DEFAULT_GEMINI_BASE_URL)
    assert.equal(providers[0].model, DEFAULT_GEMINI_MODEL)
    assert.equal(providers[0].headers['cf-aig-authorization'], 'Bearer cf-aig-secret-token-123')
    assert.equal(providers[1].kind, 'dashscope')
    assert.equal(providers[1].priority, 2)
    assert.equal(providers[1].model, 'qwen-plus')
  }

  // 2. Gemini-only config works cleanly in readRuntimeConfig.
  {
    const cfg = readRuntimeConfig({ GEMINI_API_KEY: 'AIzaSyOnlyGeminiKey1234567890' })
    assert.equal(cfg.core.model.vendor, 'google')
    assert.equal(cfg.core.model.model, DEFAULT_GEMINI_MODEL)
    assert.equal(cfg.core.model.baseURL, DEFAULT_GEMINI_BASE_URL)
    assert.equal(cfg.core.model.modelKey, 'AIzaSyOnlyGeminiKey1234567890')
  }

  // 3. Request adaptation strips incompatible fields per provider.
  {
    const raw = {
      model: 'qwen-plus',
      enable_thinking: false,
      parallel_tool_calls: true,
      max_tokens: 2048,
      messages: [
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 't', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' }
      ]
    }
    const geminiReq = adaptRequestBody({
      id: 'gemini-primary',
      label: 'Google Gemini',
      kind: 'google',
      baseURL: DEFAULT_GEMINI_BASE_URL,
      apiKey: 'k',
      model: 'gemini-4-hydrogen',
      priority: 1,
      reasoningEffort: 'low'
    }, raw)
    assert.equal(geminiReq.model, 'gemini-4-hydrogen')
    assert.equal('enable_thinking' in geminiReq, false)
    assert.equal('parallel_tool_calls' in geminiReq, false)
    assert.equal(geminiReq.reasoning_effort, 'low')
    assert.equal(geminiReq.max_tokens, 4096)
    assert.equal(geminiReq.messages[0].content, null)

    const qwenReq = adaptRequestBody({
      id: 'qwen-fallback',
      label: 'Qwen (DashScope)',
      kind: 'dashscope',
      baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'k',
      model: 'qwen-plus',
      priority: 2,
      enableThinking: false
    }, { model: 'gemini-4-hydrogen', reasoning_effort: 'low', messages: [] })
    assert.equal(qwenReq.model, 'qwen-plus')
    assert.equal(qwenReq.enable_thinking, false)
    assert.equal('reasoning_effort' in qwenReq, false)
  }

  // 4. Failover, cooldown, automatic recovery, and secret redaction.
  {
    let clock = 1_000_000
    let geminiMode = 'rate_limit'
    const calls = []
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body)
      calls.push({ url, model: body.model, hasEnableThinking: 'enable_thinking' in body, hasReasoningEffort: 'reasoning_effort' in body })
      if (url.includes('gemini.mock')) {
        if (geminiMode === 'rate_limit') {
          return new Response('quota exceeded AIzaSySecretKey12345678901234', {
            status: 429,
            headers: { 'retry-after': '20' }
          })
        }
        return new Response(JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"ok":"gemini"}' } }]
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"ok":"qwen"}' } }]
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const pool = new ModelProviderPool([
      { id: 'gemini-primary', label: 'Google Gemini', kind: 'google', baseURL: 'https://gemini.mock/v1beta/openai', apiKey: 'AIzaSySecretKey12345678901234', model: 'gemini-4-hydrogen', priority: 1, reasoningEffort: 'low' },
      { id: 'qwen-fallback', label: 'Qwen (DashScope)', kind: 'dashscope', baseURL: 'https://qwen.mock/compatible-mode/v1', apiKey: 'sk-qwen-secret-9876543210', model: 'qwen-plus', priority: 2, enableThinking: false }
    ], { fetch: mockFetch, now: () => clock })

    // Call 1: Gemini returns 429 -> seamlessly fails over to Qwen in the same call.
    const r1 = await pool.request({ model: 'qwen-plus', enable_thinking: false, messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(r1.providerId, 'qwen-fallback')
    assert.equal(r1.failovers, 1)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].hasEnableThinking, false)
    assert.equal(calls[0].hasReasoningEffort, true)
    assert.equal(calls[1].hasEnableThinking, true)

    const statusDuringCooldown = pool.getStatus()
    assert.equal(statusDuringCooldown.activeProviderId, 'qwen-fallback')
    assert.equal(statusDuringCooldown.failoverCount, 1)
    assert.equal(statusDuringCooldown.providers[0].healthy, false)
    assert.ok(statusDuringCooldown.providers[0].lastError.includes('AIza[redacted]'))
    assert.equal(JSON.stringify(statusDuringCooldown).includes('SecretKey'), false)
    assert.equal(JSON.stringify(statusDuringCooldown).includes('sk-qwen-secret'), false)

    // Call 2 (5s later, still inside 20s Retry-After cooldown): skips Gemini directly to Qwen.
    clock += 5_000
    const r2 = await pool.request({ model: 'qwen-plus', messages: [{ role: 'user', content: 'hi2' }] })
    assert.equal(r2.providerId, 'qwen-fallback')
    assert.equal(r2.failovers, 0)
    assert.equal(calls.length, 3)

    // Call 3 (25s later, cooldown expired): recovers back to Priority 1 Gemini!
    clock += 25_000
    geminiMode = 'ok'
    const r3 = await pool.request({ model: 'qwen-plus', enable_thinking: false, messages: [{ role: 'user', content: 'hi3' }] })
    assert.equal(r3.providerId, 'gemini-primary')
    assert.equal(r3.failovers, 0)
    assert.equal(pool.getStatus().activeProviderId, 'gemini-primary')
    assert.equal(pool.getStatus().providers[0].healthy, true)
  }

  // 5. End-to-end SceneGateway + ModelPoolProxy integration over HTTP.
  {
    const seen = []
    let geminiFail = false
    const geminiSrv = await listenJsonServer((_req, body) => {
      seen.push({ target: 'gemini', model: body.model, enable_thinking: body.enable_thinking, parallel_tool_calls: body.parallel_tool_calls })
      if (geminiFail) return { status: 503, body: { error: { message: 'overloaded' } } }
      return {
        status: 200,
        body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ script: 'Gemini 正常续写', interaction: { seen: true, reply: { mode: 'immediate', content: '你好' } }, alter: 0 }) } }] }
      }
    })
    const qwenSrv = await listenJsonServer((_req, body) => {
      seen.push({ target: 'qwen', model: body.model, enable_thinking: body.enable_thinking })
      return {
        status: 200,
        body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ script: 'Qwen 容灾接管', interaction: { seen: true, reply: { mode: 'immediate', content: '切换成功' } }, alter: 0 }) } }] }
      }
    })
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famila-pool-test-'))
    const pool = new ModelProviderPool([
      { id: 'gemini-primary', label: 'Google Gemini', kind: 'google', baseURL: geminiSrv.baseURL, apiKey: 'g-key', model: 'gemini-4-hydrogen', priority: 1, reasoningEffort: 'low' },
      { id: 'qwen-fallback', label: 'Qwen (DashScope)', kind: 'dashscope', baseURL: qwenSrv.baseURL, apiKey: 'q-key', model: 'qwen-plus', priority: 2, enableThinking: false }
    ])
    const gateway = new SceneGateway({}, path.join(tmpDir, 'actions.sqlite'), { tools: [] }, undefined, undefined, undefined, pool)
    const proxy = new ModelPoolProxy(pool)
    try {
      const gwConn = await gateway.start()
      const res1 = await fetch(`${gwConn.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gwConn.modelKey}` },
        body: JSON.stringify({ model: 'qwen-plus', enable_thinking: false, messages: [{ role: 'user', content: 'ping' }] })
      })
      assert.equal(res1.status, 200)
      const data1 = await res1.json()
      assert.ok(data1.choices[0].message.content.includes('Gemini 正常续写'))
      assert.equal(seen[0].target, 'gemini')
      assert.equal(seen[0].model, 'gemini-4-hydrogen')
      assert.equal(seen[0].enable_thinking, undefined)

      // Trigger Gemini 503 -> automatic failover to Qwen inside SceneGateway
      geminiFail = true
      const res2 = await fetch(`${gwConn.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gwConn.modelKey}` },
        body: JSON.stringify({ model: 'qwen-plus', enable_thinking: false, messages: [{ role: 'user', content: 'ping2' }] })
      })
      assert.equal(res2.status, 200)
      const data2 = await res2.json()
      assert.ok(data2.choices[0].message.content.includes('Qwen 容灾接管'))
      assert.equal(pool.getStatus().activeProviderId, 'qwen-fallback')
      assert.equal(pool.getStatus().failoverCount, 1)

      // ModelPoolProxy works identically when SceneActions is disabled
      const proxyConn = await proxy.start()
      const res3 = await fetch(`${proxyConn.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${proxyConn.modelKey}` },
        body: JSON.stringify({ model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'ping3' }] })
      })
      assert.equal(res3.status, 200)
      const data3 = await res3.json()
      assert.ok(data3.choices[0].message.content.includes('Qwen 容灾接管'))
    } finally {
      await proxy.close()
      await gateway.close()
      await geminiSrv.close()
      await qwenSrv.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  // 6. Codex transport production isolation: FAMILA_CODEX_SOCKET works in prod; FAMILA_CODEX_TEST_SOCKET is ignored in prod.
  {
    assert.equal(
      codexEndpoint({ NODE_ENV: 'production', FAMILA_CODEX_TEST_SOCKET: '/run/famila-codex-test/control.sock' }, 'prod'),
      undefined
    )
    assert.equal(
      codexEndpoint({
        NODE_ENV: 'production',
        FAMILA_CODEX_TEST_SOCKET: '/run/famila-codex-test/control.sock',
        FAMILA_CODEX_SOCKET: '/run/famila-codex-prod/control.sock'
      }, 'prod'),
      '/run/famila-codex-prod/control.sock'
    )
  }

  console.log('model-pool.test.cjs: ALL 6 SUITES PASSED')
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
