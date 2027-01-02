const test = require('node:test')
const assert = require('node:assert/strict')

const { transcribeAudioBuffer, normalizeAudioMime } = require('../dist/runtime/hdsi/voiceTranscribe.js')
const { createFamilaServer } = require('../dist/server.js')

const SAMPLE_AUDIO = Buffer.alloc(1024, 0x42)

test('normalizeAudioMime maps browser codec MIME strings cleanly', () => {
  assert.equal(normalizeAudioMime('audio/webm;codecs=opus'), 'audio/webm')
  assert.equal(normalizeAudioMime('audio/mp4; codecs=mp4a.40.2'), 'audio/mp4')
  assert.equal(normalizeAudioMime('audio/ogg;codecs=opus'), 'audio/ogg')
  assert.equal(normalizeAudioMime('audio/wav'), 'audio/wav')
  assert.equal(normalizeAudioMime(''), 'audio/webm')
})

test('transcribeAudioBuffer uses gemini-transcribe-1 interactions API as primary', async () => {
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return new Response(
      JSON.stringify({
        outputs: [{ type: 'text', text: '“帮我查一下今天 A股 ETF 的动向。”' }]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }

  const res = await transcribeAudioBuffer(SAMPLE_AUDIO, 'audio/webm;codecs=opus', {
    env: {
      GEMINI_API_KEY: 'gm-test-key',
      FAMILA_GEMINI_BASE_URL: 'https://gateway.example.com/v1beta/openai',
      FAMILA_GEMINI_CF_AIG_TOKEN: 'cf-test-tok'
    },
    fetchImpl: fakeFetch
  })

  assert.equal(res.provider, 'gemini')
  assert.equal(res.model, 'gemini-transcribe-1')
  assert.equal(res.text, '帮我查一下今天 A股 ETF 的动向。')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://gateway.example.com/v1beta/interactions')
  assert.equal(calls[0].headers['x-goog-api-key'], 'gm-test-key')
  assert.equal(calls[0].headers['cf-aig-authorization'], 'Bearer cf-test-tok')
  assert.equal(calls[0].body.model, 'gemini-transcribe-1')
  assert.equal(calls[0].body.input[0].mime_type, 'audio/webm')
})

test('transcribeAudioBuffer falls back to gemini-helium when primary rejects container', async () => {
  const models = []
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    models.push(body.model)
    if (body.model === 'gemini-transcribe-1') {
      return new Response('unsupported codec', { status: 400 })
    }
    return new Response(
      JSON.stringify({
        steps: [{ type: 'model_output', content: [{ type: 'text', text: '打开远端设备看看 Windows 屏幕' }] }]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }

  const res = await transcribeAudioBuffer(SAMPLE_AUDIO, 'audio/webm', {
    env: { GEMINI_API_KEY: 'gm-test-key' },
    fetchImpl: fakeFetch
  })

  assert.deepEqual(models, ['gemini-transcribe-1', 'gemini-helium'])
  assert.equal(res.provider, 'gemini')
  assert.equal(res.model, 'gemini-helium')
  assert.equal(res.text, '打开远端设备看看 Windows 屏幕')
})

test('transcribeAudioBuffer falls back to OpenAI Whisper when Gemini fails', async () => {
  let calledOpenAi = false
  const fakeFetch = async (url) => {
    if (String(url).includes('/interactions')) {
      return new Response('upstream error', { status: 503 })
    }
    if (String(url).includes('/audio/transcriptions')) {
      calledOpenAi = true
      return new Response(JSON.stringify({ text: '测试语音转文字成功' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const res = await transcribeAudioBuffer(SAMPLE_AUDIO, 'audio/mp4', {
    env: { GEMINI_API_KEY: 'gm-key', FAMILA_OPENAI_API_KEY: 'sk-test-key' },
    fetchImpl: fakeFetch
  })

  assert.equal(calledOpenAi, true)
  assert.equal(res.provider, 'openai')
  assert.equal(res.model, 'whisper-1')
  assert.equal(res.text, '测试语音转文字成功')
})

test('transcribeAudioBuffer rejects too-short audio with 400', async () => {
  await assert.rejects(
    () => transcribeAudioBuffer(Buffer.alloc(32), 'audio/webm', { env: { GEMINI_API_KEY: 'k' } }),
    (err) => err.statusCode === 400
  )
})

test('POST /api/voice/transcribe validates short audio cleanly via Fastify route', async () => {
  const runtime = {
    getStatus: () => ({ accepting: true }),
    drain: async () => {},
    close: async () => {}
  }
  const app = createFamilaServer(runtime, { token: 'secret-tok' })
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/api/voice/transcribe',
      headers: {
        authorization: 'Bearer secret-tok',
        'content-type': 'audio/webm',
        'x-audio-mime': 'audio/webm;codecs=opus'
      },
      payload: Buffer.alloc(64)
    })
    assert.equal(res.statusCode, 400)
    const body = res.json()
    assert.equal(body.ok, false)
    assert.match(body.error, /录音太短/)
  } finally {
    await app.close()
  }
})
