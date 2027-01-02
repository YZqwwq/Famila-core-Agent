function redactErrorText(input: string): string {
  return String(input || '')
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|AIza)[A-Za-z0-9_\-]{12,}\b/g, '[REDACTED]')
}

export const DEFAULT_GEMINI_VOICE_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'
export const DEFAULT_GEMINI_TRANSCRIBE_MODEL = 'gemini-transcribe-1'
export const DEFAULT_GEMINI_AUDIO_FALLBACK_MODEL = 'gemini-helium'
export const DEFAULT_OPENAI_TRANSCRIBE_BASE_URL = 'https://api.openai.com/v1'
export const DEFAULT_OPENAI_TRANSCRIBE_MODEL = 'whisper-1'
export const MAX_VOICE_AUDIO_BYTES = 12 * 1024 * 1024

const FAMILA_CUSTOM_VOCABULARY = [
  'Famila',
  '法弥拉',
  'Codex',
  'GitHub',
  'Windows',
  'MacBook',
  'Antigravity',
  'A股',
  'ETF',
  '科创板',
  '仪表盘',
  '远端设备'
]

export interface VoiceTranscribeResult {
  text: string
  model: string
  provider: 'gemini' | 'openai'
}

export interface VoiceTranscribeOptions {
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

export function normalizeAudioMime(raw?: string): string {
  const base = String(raw || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (base === 'audio/webm' || base === 'video/webm') return 'audio/webm'
  if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a' || base === 'audio/aac') return 'audio/mp4'
  if (base === 'audio/ogg' || base === 'application/ogg') return 'audio/ogg'
  if (base === 'audio/wav' || base === 'audio/x-wav' || base === 'audio/wave') return 'audio/wav'
  if (base === 'audio/mpeg' || base === 'audio/mp3') return 'audio/mp3'
  if (base === 'audio/flac') return 'audio/flac'
  return 'audio/webm'
}

function extForAudioMime(mime: string): string {
  if (mime === 'audio/mp4') return 'm4a'
  if (mime === 'audio/ogg') return 'ogg'
  if (mime === 'audio/wav') return 'wav'
  if (mime === 'audio/mp3') return 'mp3'
  if (mime === 'audio/flac') return 'flac'
  return 'webm'
}

function normalizeGeminiBaseURL(raw?: string): string {
  const cleaned = (raw?.trim() || DEFAULT_GEMINI_VOICE_BASE_URL).replace(/\/+$/, '')
  return cleaned.replace(/\/openai$/i, '')
}

function extractInteractionText(json: any): string {
  if (!json || typeof json !== 'object') return ''
  if (typeof json.output_text === 'string' && json.output_text.trim()) return json.output_text.trim()
  const collectParts = (parts: unknown): string => {
    if (!Array.isArray(parts)) return ''
    return parts
      .map((p: any) => (p && typeof p.text === 'string' ? p.text : ''))
      .filter(Boolean)
      .join('')
      .trim()
  }
  if (Array.isArray(json.steps)) {
    for (let i = json.steps.length - 1; i >= 0; i--) {
      const s = json.steps[i]
      if (!s || (s.type && s.type !== 'model_output')) continue
      const t = collectParts(s.content)
      if (t) return t
    }
  }
  if (Array.isArray(json.outputs)) {
    const t = collectParts(json.outputs)
    if (t) return t
  }
  return ''
}

function cleanTranscript(raw: string): string {
  return raw
    .replace(/^["'“”「」『』]+|["'“”「」『』]+$/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

async function callGeminiInteraction(
  fetchImpl: typeof fetch,
  baseURL: string,
  apiKey: string,
  extraHeaders: Record<string, string>,
  body: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; text: string; errorText: string }> {
  const res = await fetchImpl(`${baseURL}/interactions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
      ...extraHeaders
    },
    body: JSON.stringify(body),
    signal
  })
  const rawText = await res.text()
  if (!res.ok) {
    return { ok: false, status: res.status, text: '', errorText: redactErrorText(rawText).slice(0, 240) }
  }
  let parsed: any = null
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, status: 502, text: '', errorText: 'invalid JSON response' }
  }
  return { ok: true, status: res.status, text: cleanTranscript(extractInteractionText(parsed)), errorText: '' }
}

async function callOpenAiTranscribe(
  fetchImpl: typeof fetch,
  baseURL: string,
  apiKey: string,
  model: string,
  buffer: Buffer,
  mime: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; text: string; errorText: string }> {
  const form = new FormData()
  const ext = extForAudioMime(mime)
  form.append('file', new Blob([new Uint8Array(buffer)], { type: mime }), `voice.${ext}`)
  form.append('model', model)
  form.append('prompt', 'Famila 法弥拉 Codex GitHub Windows MacBook A股 ETF')
  const res = await fetchImpl(`${baseURL}/audio/transcriptions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}` },
    body: form,
    signal
  })
  const rawText = await res.text()
  if (!res.ok) {
    return { ok: false, text: '', errorText: redactErrorText(rawText).slice(0, 240) }
  }
  try {
    const parsed = JSON.parse(rawText)
    return { ok: true, text: cleanTranscript(String(parsed?.text ?? '')), errorText: '' }
  } catch {
    return { ok: true, text: cleanTranscript(rawText), errorText: '' }
  }
}

export async function transcribeAudioBuffer(
  buffer: Buffer,
  rawMime?: string,
  opts: VoiceTranscribeOptions = {}
): Promise<VoiceTranscribeResult> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 256) {
    throw Object.assign(new Error('录音太短，请再试一次'), { statusCode: 400 })
  }
  if (buffer.length > MAX_VOICE_AUDIO_BYTES) {
    throw Object.assign(new Error('音频体积过大（上限 12MB），请缩短单次录音时长'), { statusCode: 413 })
  }

  const env = opts.env ?? process.env
  const fetchImpl = opts.fetchImpl ?? fetch
  const mime = normalizeAudioMime(rawMime)
  const b64 = buffer.toString('base64')

  const geminiKey =
    env.FAMILA_GEMINI_API_KEY?.trim() ||
    env.GEMINI_API_KEY?.trim() ||
    env.GOOGLE_API_KEY?.trim() ||
    ''
  const cfAigToken =
    env.FAMILA_GEMINI_CF_AIG_TOKEN?.trim() ||
    env.CF_AIG_TOKEN?.trim() ||
    env.CLOUDFLARE_AI_GATEWAY_TOKEN?.trim() ||
    ''
  const openaiKey = env.FAMILA_OPENAI_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || ''

  const errors: string[] = []

  if (geminiKey) {
    const baseURL = normalizeGeminiBaseURL(env.FAMILA_GEMINI_VOICE_BASE_URL || env.FAMILA_GEMINI_BASE_URL)
    const extraHeaders: Record<string, string> = cfAigToken
      ? { 'cf-aig-authorization': `Bearer ${cfAigToken}` }
      : {}
    const primaryModel = env.FAMILA_VOICE_MODEL?.trim() || DEFAULT_GEMINI_TRANSCRIBE_MODEL
    const fallbackModel = env.FAMILA_VOICE_FALLBACK_MODEL?.trim() || DEFAULT_GEMINI_AUDIO_FALLBACK_MODEL

    // 1. Dedicated Gemini Transcribe 1 (smart formatting + custom vocabulary)
    const primaryRes = await callGeminiInteraction(
      fetchImpl,
      baseURL,
      geminiKey,
      extraHeaders,
      {
        model: primaryModel,
        store: false,
        input: [{ type: 'audio', data: b64, mime_type: mime }],
        generation_config: {
          transcription_config: {
            mode: { type: 'smart' },
            custom_vocabulary: FAMILA_CUSTOM_VOCABULARY
          }
        }
      },
      opts.signal
    ).catch((e: any) => ({ ok: false, status: 500, text: '', errorText: String(e?.message || e) }))

    if (primaryRes.ok) {
      return { text: primaryRes.text, model: primaryModel, provider: 'gemini' }
    }
    errors.push(`${primaryModel}: ${primaryRes.errorText || primaryRes.status}`)

    // 2. General Gemini multimodal audio transcription fallback (supports webm/opus/mp4/ogg seamlessly)
    if (fallbackModel && fallbackModel !== primaryModel) {
      const fbRes = await callGeminiInteraction(
        fetchImpl,
        baseURL,
        geminiKey,
        extraHeaders,
        {
          model: fallbackModel,
          store: false,
          input: [
            {
              type: 'text',
              text: '请把这段语音精准转写为中文或中英混合文本，自动补充自然标点、去掉无意义口癖，保留专有名词（如 Famila、Codex、GitHub、Windows、MacBook、A股、ETF）。只输出转写后的纯文本，不要添加任何前缀、解释或引号；如果只有静音或噪音，返回空字符串。'
            },
            { type: 'audio', data: b64, mime_type: mime }
          ]
        },
        opts.signal
      ).catch((e: any) => ({ ok: false, status: 500, text: '', errorText: String(e?.message || e) }))

      if (fbRes.ok) {
        return { text: fbRes.text, model: fallbackModel, provider: 'gemini' }
      }
      errors.push(`${fallbackModel}: ${fbRes.errorText || fbRes.status}`)
    }
  }

  if (openaiKey) {
    const oaiBase = (env.FAMILA_OPENAI_BASE_URL?.trim() || DEFAULT_OPENAI_TRANSCRIBE_BASE_URL).replace(/\/+$/, '')
    const oaiModel = env.FAMILA_OPENAI_VOICE_MODEL?.trim() || DEFAULT_OPENAI_TRANSCRIBE_MODEL
    const oaiRes = await callOpenAiTranscribe(fetchImpl, oaiBase, openaiKey, oaiModel, buffer, mime, opts.signal).catch(
      (e: any) => ({ ok: false, text: '', errorText: String(e?.message || e) })
    )
    if (oaiRes.ok) {
      return { text: oaiRes.text, model: oaiModel, provider: 'openai' }
    }
    errors.push(`${oaiModel}: ${oaiRes.errorText}`)
  }

  if (!geminiKey && !openaiKey) {
    throw Object.assign(new Error('服务端尚未配置语音识别密钥'), { statusCode: 503 })
  }
  throw Object.assign(new Error(`语音识别暂时失败，请重试（${errors[0] || '服务不可用'}）`), { statusCode: 502 })
}
