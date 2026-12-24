import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import type { HdsiDatabase, Query } from './hdsiDatabase'
import { checkImageSignature, mediaError, mediaLimit, withImageDecoder, type MediaStore } from './mediaStore'
import type { MemoryAssets } from './memoryAssets'
import type { TaskCoordinator } from '../tasks/taskCoordinator'
import type { ActivityLog } from './activityLog'
import { redactText } from './activityLog'
import { ActivitySuspended, type RuntimeOperations } from './runtimeOperations'

export type ImageGenProviderKind = 'openai' | 'gemini'
export type ImageGenTier = '标准' | '精细'
export type ImageGenQuality = 'low' | 'medium' | 'high' | 'auto'
export type ImageGenSize = '1024x1024' | '1536x1024' | '1024x1536' | 'auto'
export type ImageGenFormat = 'webp' | 'png'
export type ImageGenPurpose = 'general' | 'sticker' | 'avatar'

export interface ImageGenConfig {
  provider: ImageGenProviderKind
  apiKey: string
  baseURL: string
  model: string
  precisionModel: string
  quality: ImageGenQuality
  dailyLimit: number
  headers?: Record<string, string>
}

export interface GeneratedImageCard {
  id: string
  width: number
  height: number
  model: string
  quality: string
  size: string
  format?: ImageGenFormat
  purpose?: ImageGenPurpose
  stickerNote?: string
  prompt: string
  note: string
}

export interface OutboundImageMeta {
  id: string
  width: number
  height: number
  model: string
  format?: ImageGenFormat
  note?: string
}

export interface ImageGenProviderRequest {
  model: string
  prompt: string
  size: ImageGenSize
  quality: ImageGenQuality
  tier: ImageGenTier
  transparent?: boolean
  format?: ImageGenFormat
  references: Array<{ id: string; buffer: Buffer }>
  signal: AbortSignal
}

export interface ImageGenProviderResult {
  buffer: Buffer
  usage?: unknown
  revisedPrompt?: string
}

export type ImageGenProviderFn = (req: ImageGenProviderRequest) => Promise<ImageGenProviderResult>

export const DEFAULT_IMAGE_GEN_BASE_URL = 'https://api.openai.com/v1'
export const DEFAULT_IMAGE_GEN_MODEL = 'gpt-image-2.6-flare'
export const DEFAULT_IMAGE_GEN_PRECISION_MODEL = 'gpt-image-2.6-sunburst'
export const DEFAULT_GEMINI_IMAGE_GEN_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'
export const DEFAULT_GEMINI_IMAGE_GEN_MODEL = 'gemini-nano-banana-3'
export const DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL = 'gemini-nano-banana-3'
export const GENERATED_IMAGE_ID_RE = /^genimg_[0-9a-f]{32}$/

const VALID_QUALITIES = new Set<ImageGenQuality>(['low', 'medium', 'high', 'auto'])

function normalizeGeminiInteractionsBaseURL(raw?: string): string {
  const cleaned = (raw?.trim() || DEFAULT_GEMINI_IMAGE_GEN_BASE_URL).replace(/\/+$/, '')
  return cleaned.replace(/\/openai$/i, '')
}

export function resolveImageGenConfig(
  env: NodeJS.ProcessEnv = process.env,
  owner = true
): ImageGenConfig | undefined {
  if (env.FAMILA_IMAGE_GEN_ENABLED === '0') return undefined
  const rawProvider = (env.FAMILA_IMAGE_GEN_PROVIDER ?? 'openai').trim().toLowerCase()
  const rawLimit = owner
    ? Number(env.FAMILA_IMAGE_GEN_DAILY_LIMIT ?? 20)
    : Number(env.FAMILA_IMAGE_GEN_TESTER_DAILY_LIMIT ?? 0)
  const dailyLimit = Number.isFinite(rawLimit) && rawLimit >= 0 ? Math.floor(rawLimit) : (owner ? 20 : 0)
  if (dailyLimit <= 0) return undefined
  const rawQuality = (env.FAMILA_IMAGE_GEN_QUALITY ?? 'medium').trim().toLowerCase() as ImageGenQuality
  const quality: ImageGenQuality = VALID_QUALITIES.has(rawQuality) ? rawQuality : 'medium'

  const openaiKey = env.FAMILA_OPENAI_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || ''
  const geminiKey =
    env.FAMILA_GEMINI_IMAGE_API_KEY?.trim() ||
    env.FAMILA_GEMINI_API_KEY?.trim() ||
    env.GEMINI_API_KEY?.trim() ||
    env.GOOGLE_API_KEY?.trim() ||
    ''

  let provider: ImageGenProviderKind | undefined
  if (rawProvider === 'openai') provider = 'openai'
  else if (rawProvider === 'gemini' || rawProvider === 'google') provider = 'gemini'
  else if (rawProvider === 'auto') provider = openaiKey ? 'openai' : geminiKey ? 'gemini' : undefined
  else return undefined

  if (provider === 'openai') {
    if (!openaiKey) return undefined
    return {
      provider: 'openai',
      apiKey: openaiKey,
      baseURL: (env.FAMILA_OPENAI_BASE_URL?.trim() || DEFAULT_IMAGE_GEN_BASE_URL).replace(/\/+$/, ''),
      model: env.FAMILA_IMAGE_GEN_MODEL?.trim() || DEFAULT_IMAGE_GEN_MODEL,
      precisionModel: env.FAMILA_IMAGE_GEN_PRECISION_MODEL?.trim() || DEFAULT_IMAGE_GEN_PRECISION_MODEL,
      quality,
      dailyLimit
    }
  }

  if (!geminiKey) return undefined
  const cfAigToken =
    env.FAMILA_GEMINI_CF_AIG_TOKEN?.trim() ||
    env.CF_AIG_TOKEN?.trim() ||
    env.CLOUDFLARE_AI_GATEWAY_TOKEN?.trim() ||
    ''
  return {
    provider: 'gemini',
    apiKey: geminiKey,
    baseURL: normalizeGeminiInteractionsBaseURL(env.FAMILA_GEMINI_IMAGE_BASE_URL || env.FAMILA_GEMINI_BASE_URL),
    model: env.FAMILA_IMAGE_GEN_MODEL?.trim() || DEFAULT_GEMINI_IMAGE_GEN_MODEL,
    precisionModel: env.FAMILA_IMAGE_GEN_PRECISION_MODEL?.trim() || DEFAULT_GEMINI_IMAGE_GEN_PRECISION_MODEL,
    quality,
    dailyLimit,
    ...(cfAigToken ? { headers: { 'cf-aig-authorization': `Bearer ${cfAigToken}` } } : {})
  }
}

export function normalizeImageSize(raw?: string): ImageGenSize {
  const s = (raw ?? '').trim().toLowerCase()
  if (!s || s === '方图' || s === 'square' || s === '1024x1024' || s === '1:1') return '1024x1024'
  if (s === '横图' || s === 'landscape' || s === '1536x1024' || s === '3:2' || s === '16:9') return '1536x1024'
  if (s === '竖图' || s === 'portrait' || s === '1024x1536' || s === '2:3' || s === '9:16') return '1024x1536'
  if (s === 'auto' || s === '自动') return 'auto'
  return '1024x1024'
}

export function normalizeImageTier(raw?: string): ImageGenTier {
  const s = (raw ?? '').trim().toLowerCase()
  if (s === '精细' || s === 'precision' || s === 'high' || s === 'sunburst') return '精细'
  return '标准'
}

export function normalizeImageFormat(raw?: string, transparent?: boolean): ImageGenFormat {
  const s = (raw ?? '').trim().toLowerCase()
  if (s === 'png' || transparent) return 'png'
  return 'webp'
}

function shanghaiDayStartMs(now = Date.now()): number {
  const offset = 8 * 3600 * 1000
  return Math.floor((now + offset) / 86400000) * 86400000 - offset
}

function sanitizeProviderError(text: string): string {
  return redactText(text).replace(/\s+/g, ' ').trim().slice(0, 200)
}

function detectImageMime(buf: Buffer): string {
  const sig = buf.subarray(0, 12).toString('hex')
  if (sig.startsWith('ffd8ff')) return 'image/jpeg'
  if (sig.startsWith('89504e470d0a1a0a')) return 'image/png'
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return 'image/png'
}

function geminiAspectRatio(size: ImageGenSize): string | undefined {
  if (size === '1024x1024') return '1:1'
  if (size === '1536x1024') return '3:2'
  if (size === '1024x1536') return '2:3'
  return undefined
}

function geminiImageParams(model: string, quality: ImageGenQuality, tier: ImageGenTier) {
  const isPrecision = tier === '精细' || quality === 'high'
  const imageSize = isPrecision ? '2K' : '1K'
  // Nano Banana 3 only allows minimal | medium | high ("low" returns HTTP 400).
  const thinkingLevel = isPrecision ? 'high' : quality === 'low' ? 'minimal' : 'medium'
  const supportsThinking = /nano-banana-3|3-pro-image/i.test(model)
  return { imageSize, thinkingLevel: supportsThinking ? thinkingLevel : undefined }
}

export function createGeminiImageProvider(
  config: Pick<ImageGenConfig, 'apiKey' | 'baseURL' | 'headers'>
): ImageGenProviderFn {
  const baseURL = normalizeGeminiInteractionsBaseURL(config.baseURL)
  return async ({ model, prompt, size, quality, tier, references, signal }) => {
    const aspectRatio = geminiAspectRatio(size)
    const { imageSize, thinkingLevel } = geminiImageParams(model, quality, tier)
    const input = references.length === 0
      ? prompt
      : [
          { type: 'text', text: prompt },
          ...references.map(ref => ({
            type: 'image',
            mime_type: detectImageMime(ref.buffer),
            data: ref.buffer.toString('base64')
          }))
        ]
    const responseFormat: Record<string, unknown> = {
      type: 'image',
      image_size: imageSize,
      ...(aspectRatio ? { aspect_ratio: aspectRatio } : {})
    }
    const body: Record<string, unknown> = {
      model,
      store: false,
      input,
      response_format: responseFormat,
      ...(thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {})
    }
    const res = await fetch(`${baseURL}/interactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey,
        'Api-Revision': '2026-05-20',
        ...(config.headers ?? {})
      },
      signal,
      body: JSON.stringify(body)
    })
    const rawText = await res.text()
    if (!res.ok) {
      let msg = rawText
      try {
        const parsed = JSON.parse(rawText)
        msg = parsed?.error?.message || rawText
      } catch {}
      throw new Error(`Gemini 生图失败 (HTTP ${res.status}): ${sanitizeProviderError(msg)}`)
    }
    let payload: any
    try {
      payload = JSON.parse(rawText)
    } catch {
      throw new Error('Gemini 生图返回了无效 JSON')
    }
    if (payload?.status === 'failed') {
      const msg = payload?.error?.message || payload?.error || '模型返回失败状态'
      throw new Error(`Gemini 生图失败: ${sanitizeProviderError(String(msg))}`)
    }
    let b64: string | undefined
    const steps = Array.isArray(payload?.steps) ? payload.steps : []
    for (let i = steps.length - 1; i >= 0 && !b64; i--) {
      const step = steps[i]
      if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue
      for (let j = step.content.length - 1; j >= 0; j--) {
        const part = step.content[j]
        if (part?.type === 'image' && typeof part.data === 'string' && part.data) {
          b64 = part.data
          break
        }
      }
    }
    if (!b64 && typeof payload?.output_image?.data === 'string' && payload.output_image.data) {
      b64 = payload.output_image.data
    }
    if (!b64 && Array.isArray(payload?.outputs)) {
      for (let i = payload.outputs.length - 1; i >= 0; i--) {
        const part = payload.outputs[i]
        if (part?.type === 'image' && typeof part.data === 'string' && part.data) {
          b64 = part.data
          break
        }
      }
    }
    if (!b64) throw new Error('Gemini 生图未返回图片数据')
    const buffer = Buffer.from(b64, 'base64')
    if (!buffer.length) throw new Error('Gemini 生图图片数据为空')
    return {
      buffer,
      usage: payload?.usage
    }
  }
}

export function createImageGenProvider(config: ImageGenConfig): ImageGenProviderFn {
  return config.provider === 'gemini' ? createGeminiImageProvider(config) : createOpenAiImageProvider(config)
}

export function createOpenAiImageProvider(config: Pick<ImageGenConfig, 'apiKey' | 'baseURL'>): ImageGenProviderFn {
  return async ({ model, prompt, size, quality, transparent, format, references, signal }) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}` }
    const wantPng = format === 'png' || Boolean(transparent)
    let res: Response
    if (references.length === 0) {
      headers['Content-Type'] = 'application/json'
      res = await fetch(`${config.baseURL}/images/generations`, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model,
          prompt,
          size,
          quality,
          n: 1,
          ...(transparent ? { background: 'transparent' } : {}),
          ...(wantPng ? { output_format: 'png' } : {})
        })
      })
    } else {
      const form = new FormData()
      form.append('model', model)
      form.append('prompt', prompt)
      form.append('size', size)
      form.append('quality', quality)
      form.append('n', '1')
      if (transparent) form.append('background', 'transparent')
      if (wantPng) form.append('output_format', 'png')
      const fieldName = references.length === 1 ? 'image' : 'image[]'
      for (const [idx, ref] of references.entries()) {
        const png = await withImageDecoder(() => sharp(ref.buffer).png().toBuffer())
        const bytes = new Uint8Array(png)
        form.append(fieldName, new Blob([bytes], { type: 'image/png' }), `ref_${idx + 1}.png`)
      }
      res = await fetch(`${config.baseURL}/images/edits`, {
        method: 'POST',
        headers,
        signal,
        body: form
      })
    }
    const rawText = await res.text()
    if (!res.ok) {
      let msg = rawText
      try {
        const parsed = JSON.parse(rawText)
        msg = parsed?.error?.message || rawText
      } catch {}
      throw new Error(`OpenAI 生图失败 (HTTP ${res.status}): ${sanitizeProviderError(msg)}`)
    }
    let payload: any
    try {
      payload = JSON.parse(rawText)
    } catch {
      throw new Error('OpenAI 生图返回了无效 JSON')
    }
    const item = payload?.data?.[0]
    let buffer: Buffer | undefined
    if (typeof item?.b64_json === 'string' && item.b64_json) {
      buffer = Buffer.from(item.b64_json, 'base64')
    } else if (typeof item?.url === 'string' && /^https:\/\//i.test(item.url)) {
      const imgRes = await fetch(item.url, { signal })
      if (!imgRes.ok) throw new Error(`下载生成图片失败 (HTTP ${imgRes.status})`)
      buffer = Buffer.from(await imgRes.arrayBuffer())
    }
    if (!buffer || !buffer.length) throw new Error('OpenAI 生图未返回图片数据')
    return {
      buffer,
      usage: payload?.usage,
      revisedPrompt: typeof item?.revised_prompt === 'string' ? item.revised_prompt : undefined
    }
  }
}

/**
 * Outbound generated-image store (isolated from inbound chat_media and permanent famila_memory_assets).
 * Generated images start in short-term storage (default 30d) and can be explicitly promoted into
 * permanent memory (role='generated') or mind stickers.
 */
export class GeneratedMediaStore {
  private timer?: NodeJS.Timeout
  private cache = new Map<string, { uri: string; time: number }>()

  constructor(
    private readonly db: HdsiDatabase,
    private readonly directory: string,
    readonly owner: boolean,
    private readonly postgres = false
  ) {}

  async initialize() {
    await this.db.run(`CREATE TABLE IF NOT EXISTS generated_media (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      model TEXT NOT NULL,
      quality TEXT NOT NULL,
      size TEXT NOT NULL,
      ref_ids_json TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      path TEXT NOT NULL,
      status TEXT NOT NULL,
      created DOUBLE PRECISION NOT NULL,
      expires DOUBLE PRECISION NOT NULL,
      last_used DOUBLE PRECISION NOT NULL,
      batch_id TEXT,
      reply_text TEXT,
      message_key TEXT,
      note TEXT NOT NULL DEFAULT ''
    )`)
    await this.db.run('CREATE INDEX IF NOT EXISTS generated_media_created ON generated_media(created)')
    this.timer = setInterval(() => void this.clean().catch(console.error), 3600000)
    this.timer.unref()
  }

  close() {
    clearInterval(this.timer)
    this.cache.clear()
  }

  private async purgeFiles(ids: string[]) {
    for (const id of ids) {
      if (!GENERATED_IMAGE_ID_RE.test(id)) continue
      this.cache.delete(id)
      for (const suffix of ['.webp', '.thumb.webp']) {
        await unlink(join(this.directory, id + suffix)).catch(e => {
          if (e.code !== 'ENOENT') throw e
        })
      }
      await this.db.run("UPDATE generated_media SET path='' WHERE id=? AND status IN ('expired','discarded')", id).catch(() => {})
    }
  }

  async clean() {
    const now = Date.now()
    const quota = mediaLimit(
      this.owner ? 'OWNER_GENERATED_BYTES' : 'TESTER_GENERATED_BYTES',
      this.owner ? 1024 ** 3 : 50 * 1024 ** 2
    )
    const toPurge: string[] = []
    await this.db.transaction(async q => {
      if (this.postgres) await q('SELECT pg_advisory_xact_lock(197801, 90211)')
      const rows = (await q("SELECT id, bytes, expires, last_used FROM generated_media WHERE status IN ('ready','delivered') ORDER BY last_used DESC, id DESC")).rows
      let used = 0
      for (const row of rows) {
        if (Number(row.expires) > now && used + Number(row.bytes) <= quota) {
          used += Number(row.bytes)
        } else {
          await q("UPDATE generated_media SET status='expired' WHERE id=?", row.id)
        }
      }
      const stale = (await q("SELECT id FROM generated_media WHERE status IN ('expired','discarded') AND path<>''")).rows
      for (const { id } of stale) {
        if (GENERATED_IMAGE_ID_RE.test(id)) toPurge.push(id)
      }
    })
    // Unlink files only after the DB transaction has committed.
    await this.purgeFiles(toPurge)
    const files = await readdir(this.directory).catch(e => (e.code === 'ENOENT' ? [] : Promise.reject(e)))
    const known = new Set((await this.db.all('SELECT id FROM generated_media')).map(r => r.id))
    for (const name of files) {
      const m = /^(genimg_[a-f0-9]{32})(?:\.thumb)?\.webp$/.exec(name)
      if (!m || known.has(m[1])) continue
      const fp = join(this.directory, name)
      const st = await stat(fp).catch(() => null)
      if (st && st.mtimeMs < now - 3600000) await unlink(fp).catch(() => {})
    }
  }

  async discard(id: string): Promise<boolean> {
    if (!GENERATED_IMAGE_ID_RE.test(id)) return false
    const changed = await this.db.transaction(async q => {
      const res = await q("UPDATE generated_media SET status='discarded' WHERE id=? AND status='ready'", id)
      return res.changes > 0
    })
    if (changed) await this.purgeFiles([id])
    return changed
  }

  async save(
    raw: Buffer,
    meta: {
      taskId: string
      prompt: string
      model: string
      quality: string
      size: string
      format?: ImageGenFormat
      refIds: string[]
      note?: string
    }
  ): Promise<GeneratedImageCard> {
    return withImageDecoder(async () => {
      if (raw.length > 25 * 1024 ** 2) throw mediaError(413, '生成图片体积超过上限')
      checkImageSignature(raw)
      const wantPng = meta.format === 'png'
      const input = sharp(raw, { limitInputPixels: 40000000, failOn: 'error' })
      const convertFull = () => {
        const pipe = input
          .clone()
          .rotate()
          .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
        return wantPng
          ? pipe.png({ compressionLevel: 8 }).toBuffer({ resolveWithObject: true })
          : pipe.webp({ quality: 86 }).toBuffer({ resolveWithObject: true })
      }
      const convertThumb = () =>
        input
          .clone()
          .rotate()
          .resize({ width: 360, height: 360, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 80 })
          .toBuffer({ resolveWithObject: true })
      const [image, thumb] = await Promise.all([convertFull(), convertThumb()])
      const id = 'genimg_' + randomUUID().replace(/-/g, '')
      const now = Date.now()
      const days = mediaLimit(this.owner ? 'OWNER_GENERATED_DAYS' : 'TESTER_GENERATED_DAYS', this.owner ? 30 : 7)
      const path = id + (wantPng ? '.png' : '.webp')
      const safePrompt = redactText(meta.prompt).slice(0, 1500)
      const safeNote = redactText(meta.note ?? '').slice(0, 160)
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      try {
        await writeFile(join(this.directory, path), image.data, { flag: 'wx', mode: 0o600 })
        await writeFile(join(this.directory, id + '.thumb.webp'), thumb.data, { flag: 'wx', mode: 0o600 })
        await this.db.run(
          `INSERT INTO generated_media
            (id, task_id, prompt, model, quality, size, ref_ids_json, width, height, bytes, path, status, created, expires, last_used, note)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,'ready',?,?,?,?)`,
          id,
          meta.taskId,
          safePrompt,
          meta.model,
          meta.quality,
          meta.size,
          JSON.stringify(meta.refIds),
          image.info.width,
          image.info.height,
          image.data.length + thumb.data.length,
          path,
          now,
          now + days * 86400000,
          now,
          safeNote
        )
      } catch (err) {
        await Promise.all([path, id + '.thumb.webp'].map(f => unlink(join(this.directory, f)).catch(() => {})))
        throw err
      }
      await this.clean()
      return {
        id,
        width: image.info.width,
        height: image.info.height,
        model: meta.model,
        quality: meta.quality,
        size: meta.size,
        format: wantPng ? 'png' : 'webp',
        prompt: safePrompt,
        note: safeNote
      }
    })
  }

  async read(id: string, thumb = false): Promise<Buffer> {
    return (await this.readWithMeta(id, thumb)).buffer
  }

  async readWithMeta(id: string, thumb = false, forcePng = false): Promise<{ buffer: Buffer; mime: string; ext: 'png' | 'webp' }> {
    if (!GENERATED_IMAGE_ID_RE.test(id)) throw mediaError(404, '生成图片不存在')
    const [row] = await this.db.all('SELECT status, expires, path FROM generated_media WHERE id=?', id)
    if (!row) throw mediaError(404, '生成图片不存在')
    if (row.status === 'expired' || row.status === 'discarded' || Number(row.expires) <= Date.now() || !row.path) throw mediaError(410, '生成图片已过期')
    await this.db.run('UPDATE generated_media SET last_used=? WHERE id=?', Date.now(), id)
    try {
      const target = thumb ? id + '.thumb.webp' : String(row.path)
      let buffer: Buffer = await readFile(join(this.directory, target))
      let ext: 'png' | 'webp' = !thumb && target.endsWith('.png') ? 'png' : 'webp'
      if (forcePng && !thumb && ext !== 'png') {
        buffer = await withImageDecoder(() => sharp(buffer).png({ compressionLevel: 8 }).toBuffer())
        ext = 'png'
      }
      return { buffer, mime: ext === 'png' ? 'image/png' : 'image/webp', ext }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      this.cache.delete(id)
      await this.db.run("UPDATE generated_media SET status='expired', path='' WHERE id=?", id)
      throw mediaError(410, '生成图片已过期')
    }
  }

  async meta(id: string) {
    if (!GENERATED_IMAGE_ID_RE.test(id)) return undefined
    const [row] = await this.db.all(
      'SELECT id, width, height, model, quality, size, prompt, note, status, expires, created FROM generated_media WHERE id=?',
      id
    )
    return row as {
      id: string
      width: number
      height: number
      model: string
      quality: string
      size: string
      prompt: string
      note: string
      status: string
      expires: number
      created: number
    } | undefined
  }

  async ready(ids: string[]): Promise<GeneratedImageCard[]> {
    const cleanIds = ids.filter(id => GENERATED_IMAGE_ID_RE.test(id))
    if (!cleanIds.length) return []
    const rows = await this.db.all(
      `SELECT id, width, height, model, quality, size, path, prompt, note FROM generated_media
       WHERE status='ready' AND expires>? AND id IN (${cleanIds.map(() => '?').join(',')})`,
      Date.now(),
      ...cleanIds
    )
    return rows.map((r: any) => ({
      id: String(r.id),
      width: Number(r.width),
      height: Number(r.height),
      model: String(r.model),
      quality: String(r.quality),
      size: String(r.size),
      format: String(r.path ?? '').endsWith('.png') ? 'png' : 'webp',
      prompt: String(r.prompt ?? ''),
      note: String(r.note ?? '')
    }))
  }

  async stage(batchId: string, replyText: string, ids: string[]) {
    for (const id of ids) {
      if (!GENERATED_IMAGE_ID_RE.test(id)) continue
      await this.db.run(
        "UPDATE generated_media SET batch_id=?, reply_text=? WHERE id=? AND status='ready'",
        batchId,
        replyText,
        id
      )
    }
  }

  async bind(q: Query, batchId: string, replyText: string, messageKey: string): Promise<OutboundImageMeta[]> {
    const rows = (
      await q(
        "SELECT id, width, height, model, path, note FROM generated_media WHERE batch_id=? AND reply_text=? AND status='ready' ORDER BY created, id",
        batchId,
        replyText
      )
    ).rows
    if (!rows.length) return []
    for (const row of rows) {
      await q("UPDATE generated_media SET status='delivered', message_key=? WHERE id=?", messageKey, row.id)
    }
    return rows.map((r: any) => ({
      id: String(r.id),
      width: Number(r.width),
      height: Number(r.height),
      model: String(r.model),
      format: String(r.path ?? '').endsWith('.png') ? 'png' : 'webp',
      ...(r.note ? { note: String(r.note) } : {})
    }))
  }

  async recent(limit = 16) {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)))
    return this.db.all(
      `SELECT id, created, width, height, model, note,
        CASE WHEN expires<=? THEN 'expired' ELSE status END AS status
       FROM generated_media
       WHERE status IN ('ready','delivered')
       ORDER BY created DESC LIMIT ?`,
      Date.now(),
      safeLimit
    )
  }

  async todayCount(now = Date.now()): Promise<number> {
    const start = shanghaiDayStartMs(now)
    const [row] = await this.db.all('SELECT COUNT(*) AS n FROM generated_media WHERE created>=?', start)
    return Number(row?.n ?? 0)
  }

  async parts(ids: string[]) {
    const parts: any[] = []
    for (const id of ids) {
      if (!GENERATED_IMAGE_ID_RE.test(id)) continue
      let entry = this.cache.get(id)
      if (!entry || entry.time < Date.now() - 300000) {
        const buf = await this.read(id).catch(() => null)
        if (!buf) continue
        entry = { uri: `data:${detectImageMime(buf)};base64,` + buf.toString('base64'), time: Date.now() }
      }
      this.cache.delete(id)
      this.cache.set(id, entry)
      if (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value!)
      parts.push({ type: 'image_url', image_url: { url: entry.uri } })
    }
    return parts
  }
}

export interface BackgroundImageGeneratorOptions {
  config: ImageGenConfig
  tasks: TaskCoordinator
  store: GeneratedMediaStore
  media?: MediaStore
  assets?: MemoryAssets
  resolvePersonaAnchor?: (ref: string) => Promise<{ id: string; buffer: Buffer } | undefined>
  operations?: RuntimeOperations
  activity?: ActivityLog
  provider?: ImageGenProviderFn
  timeoutMs?: number
}

export interface StartImageJobInput {
  requestId: string
  prompt: string
  size?: string
  tier?: string
  transparent?: boolean
  format?: string
  refIds?: string[]
  note?: string
  purpose?: ImageGenPurpose
  stickerNote?: string
}

/**
 * Asynchronous image generator integrated with TaskCoordinator, RuntimeOperations budget ledger,
 * MemoryAssets / MediaStore reference lookup, and GeneratedMediaStore.
 */
export class BackgroundImageGenerator {
  private readonly provider: ImageGenProviderFn
  private readonly active = new Map<string, { controller: AbortController; promise: Promise<void> }>()
  private readonly timeoutMs: number
  private closed = false

  constructor(private readonly opts: BackgroundImageGeneratorOptions) {
    this.provider = opts.provider ?? createImageGenProvider(opts.config)
    this.timeoutMs = opts.timeoutMs ?? (opts.config.provider === 'gemini' ? 240000 : 120000)
  }

  async discardImage(id: string, reason?: string, requestId?: string): Promise<boolean> {
    const ok = await this.opts.store.discard(id)
    if (ok) {
      const safeReason = redactText(reason ?? '').trim().slice(0, 160)
      await this.opts.activity?.record({
        kind: 'tool_action',
        summary: `放弃不满意的生成图${safeReason ? '：' + safeReason.slice(0, 60) : ''}`,
        detail: { imageId: id, ...(safeReason ? { reason: safeReason } : {}) },
        requestId
      }).catch(() => {})
    }
    return ok
  }

  get config() {
    return this.opts.config
  }

  get store() {
    return this.opts.store
  }

  private async resolveReferences(refIds: string[]): Promise<Array<{ id: string; buffer: Buffer }>> {
    const unique = [...new Set(refIds.map(s => String(s ?? '').trim()).filter(Boolean))]
    if (unique.length > 4) throw mediaError(400, '参考图最多支持 4 张')
    const out: Array<{ id: string; buffer: Buffer }> = []
    for (const id of unique) {
      if (this.opts.resolvePersonaAnchor && (/^self_ref_\d{1,2}$/i.test(id) || /^pimg_[0-9a-f]{32}$/i.test(id))) {
        const resolved = await this.opts.resolvePersonaAnchor(id)
        if (!resolved) throw mediaError(404, `未找到对应的人物设定参考图：${id}`)
        out.push(resolved)
      } else if (/^memimg_[0-9a-f]{16,32}$/i.test(id)) {
        if (!this.opts.assets) throw mediaError(404, '当前未启用长期记忆参考图库')
        const buffer = await this.opts.assets.readForScene(id)
        out.push({ id, buffer })
      } else if (/^img_[0-9a-f]{32}$/.test(id)) {
        if (!this.opts.media) throw mediaError(404, '当前未启用聊天图片库')
        const buffer = await this.opts.media.read(id)
        out.push({ id, buffer })
      } else if (GENERATED_IMAGE_ID_RE.test(id)) {
        const buffer = await this.opts.store.read(id)
        out.push({ id, buffer })
      } else {
        throw mediaError(400, `参考图编号无效：${id}`)
      }
    }
    return out
  }

  async startJob(input: StartImageJobInput) {
    if (this.closed) throw mediaError(503, '生图服务正在关闭')
    const prompt = String(input.prompt ?? '').trim()
    if (!prompt || [...prompt].length > 2000) throw mediaError(400, '提示词须为 1 至 2000 字')
    if (this.opts.operations?.networkPaused) throw mediaError(503, '联网已暂停，暂时无法生图')
    if (this.opts.operations?.exhausted) throw mediaError(429, '今日费用预算已达上限，暂时无法生图')

    const usedToday = (await this.opts.store.todayCount()) + this.active.size
    if (usedToday >= this.opts.config.dailyLimit) {
      throw mediaError(429, `今日生图额度已用完（上限 ${this.opts.config.dailyLimit} 张/天）`)
    }

    const tier = normalizeImageTier(input.tier)
    const model = tier === '精细' ? this.opts.config.precisionModel : this.opts.config.model
    const size = normalizeImageSize(input.size)
    const transparent = Boolean(input.transparent)
    const format = normalizeImageFormat(input.format, transparent)
    const quality = this.opts.config.quality
    const note = String(input.note ?? '').trim().slice(0, 120)
    const purpose: ImageGenPurpose =
      input.purpose === 'sticker' || input.purpose === 'avatar' ? input.purpose : 'general'
    const stickerNote = String(input.stickerNote ?? '').trim().slice(0, 60)
    const references = await this.resolveReferences(input.refIds ?? [])
    const taskId = 'imggen-' + randomUUID().replace(/-/g, '').slice(0, 16)
    const label = note || stickerNote || prompt.slice(0, 48)
    const taskInstruction =
      purpose === 'sticker'
        ? `创作表情包（透明底PNG）：${label}`
        : purpose === 'avatar'
          ? `绘制头像（${tier}${transparent ? '·透明底PNG' : ''}）：${label}`
          : `生成图片（${tier}${transparent ? '·透明底PNG' : format === 'png' ? '·PNG' : ''}）：${label}`

    await this.opts.tasks.create({
      id: taskId,
      requestId: input.requestId,
      instruction: taskInstruction
    })
    await this.opts.tasks.update(
      taskId,
      { revision: 0, status: 'running', summary: `正在调用 ${model} 生成图片…` },
      undefined,
      { emitEvent: false }
    )

    const controller = new AbortController()
    const promise = this.runJob(taskId, {
      requestId: input.requestId,
      prompt,
      model,
      quality,
      size,
      tier,
      transparent,
      format,
      note,
      purpose,
      stickerNote,
      references
    }, controller.signal).finally(() => {
      this.active.delete(taskId)
    })
    this.active.set(taskId, { controller, promise })

    return {
      ok: true as const,
      accepted: true as const,
      taskId,
      model,
      tier,
      size,
      quality,
      transparent,
      format,
      purpose,
      referenceCount: references.length
    }
  }

  private async runJob(
    taskId: string,
    job: {
      requestId: string
      prompt: string
      model: string
      quality: ImageGenQuality
      size: ImageGenSize
      tier: ImageGenTier
      transparent: boolean
      format: ImageGenFormat
      note: string
      purpose: ImageGenPurpose
      stickerNote: string
      references: Array<{ id: string; buffer: Buffer }>
    },
    signal: AbortSignal
  ) {
    const startedAt = Date.now()
    const combined = AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
    let endUsage: ((usage: unknown, ok: boolean) => Promise<void>) | undefined
    try {
      endUsage = await this.opts.operations?.begin(job.model, this.opts.config.provider, 'image_gen')
      const generated = await this.provider({
        model: job.model,
        prompt: job.prompt,
        size: job.size,
        quality: job.quality,
        tier: job.tier,
        transparent: job.transparent,
        format: job.format,
        references: job.references,
        signal: combined
      })
      await endUsage?.(generated.usage, true)
      endUsage = undefined

      const saved = await this.opts.store.save(generated.buffer, {
        taskId,
        prompt: job.prompt,
        model: job.model,
        quality: job.quality,
        size: job.size,
        format: job.format,
        refIds: job.references.map(r => r.id),
        note: job.note
      })
      const card: GeneratedImageCard = {
        ...saved,
        ...(job.purpose !== 'general' ? { purpose: job.purpose } : {}),
        ...(job.stickerNote ? { stickerNote: job.stickerNote } : {})
      }
      await this.opts.activity?.record({
        kind: 'tool_action',
        summary: `后台生图完成（${job.model} · ${card.width}×${card.height} · ${Date.now() - startedAt}ms）`,
        detail: {
          taskId,
          imageId: card.id,
          model: job.model,
          tier: job.tier,
          quality: job.quality,
          size: job.size,
          width: card.width,
          height: card.height,
          refIds: job.references.map(r => r.id),
          note: job.note,
          durationMs: Date.now() - startedAt
        },
        requestId: job.requestId
      }).catch(() => {})
      await this.opts.tasks.update(taskId, {
        revision: 1,
        status: 'completed',
        summary: JSON.stringify({
          generatedImages: [card],
          summary: `图片已生成（${job.model}，${card.width}×${card.height}）${job.note ? '：' + job.note : ''}`
        })
      })
    } catch (err) {
      if (endUsage) await endUsage(null, false).catch(() => {})
      const reason = err instanceof ActivitySuspended
        ? '网络或后台活动已暂停，生图任务未执行。'
        : sanitizeProviderError((err as Error)?.message || String(err))
      await this.opts.activity?.record({
        kind: 'tool_action',
        summary: `后台生图失败（${job.model}）：${reason.slice(0, 80)}`,
        detail: { taskId, model: job.model, tier: job.tier, error: reason, durationMs: Date.now() - startedAt },
        requestId: job.requestId
      }).catch(() => {})
      await this.opts.tasks.update(taskId, {
        revision: 1,
        status: 'failed',
        summary: reason || '生图失败'
      }).catch(() => {})
    }
  }

  async close() {
    this.closed = true
    for (const entry of this.active.values()) entry.controller.abort()
    await Promise.allSettled([...this.active.values()].map(e => e.promise))
  }
}
