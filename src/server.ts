import { gatewayReader } from './runtime/cloudflareUsage'
import Fastify from 'fastify'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { PassThrough, Readable } from 'node:stream'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import type { AgentRuntime, RuntimeIdentity } from './runtime/agentRuntime'
import type { EventInput } from './runtime/events/types'
import { normalizeIdentity } from './runtime/hdsi/tenantManager'
import { MAX_VOICE_AUDIO_BYTES, transcribeAudioBuffer } from './runtime/hdsi/voiceTranscribe'

const identityHeaders = ['x-famila-user', 'x-famila-role', 'x-famila-auth-mode', 'x-famila-proxy']
function hasIdentityHeaders(headers: Record<string, unknown>) {
  return identityHeaders.some(key => key in headers)
}

function identityFromRequest(request: { headers: Record<string, unknown> }): RuntimeIdentity {
  const userId = typeof request.headers['x-famila-user'] === 'string' ? request.headers['x-famila-user'] : undefined
  const role = typeof request.headers['x-famila-role'] === 'string' ? request.headers['x-famila-role'] : undefined
  if (!hasIdentityHeaders(request.headers) && process.env.FAMILA_REQUIRE_EXPLICIT_IDENTITY !== '1') return normalizeIdentity()
  return normalizeIdentity({ userId, role })
}

export function createFamilaServer(runtime: AgentRuntime, options: { token?: string; logger?: boolean } = {}) {
  const app = Fastify({
    logger: options.logger ? { redact: ['req.headers.authorization', 'req.headers["x-famila-device-token"]'] } : false,
    bodyLimit: 256 * 1024,
    keepAliveTimeout: 5000,
    pluginTimeout: 120000,
    // Reject extra fields rather than silently accepting an application workspace/file contract.
    ajv: { customOptions: { removeAdditional: false } }
  })
  app.addHook('onRequest', async (request, reply) => {
    if (runtime.workbench && request.method === 'GET' && request.routeOptions.url === '/workbench') return
    if (options.token) {
      const expected = Buffer.from(`Bearer ${options.token}`)
      const actual = Buffer.from(request.headers.authorization ?? '')
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        return reply.code(401).send({ error: 'Unauthorized' })
      }
    }
    if (!runtime.getStatus().accepting) {
      const failed=(runtime.getStatus() as {database?:string}).database==='unavailable'
      return reply.code(503).send({ error: failed?'Database unavailable':'Agent is shutting down' })
    }
  })

  const runtimeFor = async (request: { headers: Record<string, unknown> }): Promise<{ target: AgentRuntime; identity: RuntimeIdentity }> => {
    const identity = identityFromRequest(request)
    if (identity.role === 'tester' && !runtime.resolveRuntime) {
      throw Object.assign(new Error('Multi-user isolation is disabled on core runtime.'), { statusCode: 503 })
    }
    const target = runtime.resolveRuntime ? await runtime.resolveRuntime(identity) : runtime
    return { target, identity }
  }

  app.addContentTypeParser('application/octet-stream',{parseAs:'buffer'},(_req,body,done)=>done(null,body))
  app.addContentTypeParser('image/jpeg',{parseAs:'buffer'},(_req,body,done)=>done(null,body))
  app.addContentTypeParser(/^audio\//i,{parseAs:'buffer'},(_req,body,done)=>done(null,body))
  async function stickerStore(req: Parameters<typeof runtimeFor>[0]) {
    if(req.headers['x-famila-user']!=='yz' || req.headers['x-famila-role']!=='owner')throw Object.assign(Error('Owner only'),{statusCode:403})
    const {target}=await runtimeFor(req)
    if(!target.stickers)throw Object.assign(Error('Stickers unavailable'),{statusCode:503})
    return target.stickers
  }
  for(const lib of ['owner','mind'] as const){
    app.get('/stickers/'+lib,async req=>(await stickerStore(req)).list(lib))
    app.get<{Params:{id:string};Querystring:{thumb?:string}}>('/stickers/'+lib+'/:id',async(req,res)=>{
      const store=await stickerStore(req)
      return res.type('image/webp').header('Cache-Control','private, max-age=3600').send(await store.read(lib,req.params.id,req.query.thumb==='1'))
    })
  }
  app.post('/stickers/owner',{bodyLimit:12*1024**2},async(req,res)=>{
    const store=await stickerStore(req)
    if(!Buffer.isBuffer(req.body))return res.code(415).send()
    return store.upload(req.body)
  })
  app.delete<{Params:{id:string}}>('/stickers/owner/:id',async(req,res)=>{
    await (await stickerStore(req)).remove('owner',req.params.id)
    return res.code(204).send()
  })
  app.delete<{Params:{id:string}}>('/stickers/mind/:id',async(req,res)=>{
    await (await stickerStore(req)).remove('mind',req.params.id)
    return res.code(204).send()
  })
  const memoryFor = async (req:Parameters<typeof runtimeFor>[0],write=false)=>{
    if(!hasIdentityHeaders(req.headers))throw Object.assign(Error('Explicit identity required'),{statusCode:400})
    const {identity,target}=await runtimeFor(req)
    if(write && identity.role!=='owner')throw Object.assign(Error('Owner only'),{statusCode:403})
    if(!target.memory || target.memory.store.assets?.owner!==(identity.role==='owner'))
      throw Object.assign(Error('Memory unavailable'),{statusCode:503})
    return target.memory
  }
  app.get('/api/memory',async(req,res)=>{
    res.header('Cache-Control','private, no-store')
    return (await memoryFor(req)).overview()
  })
  app.get<{Params:{id:string}}>('/api/memory/:id',async(req,res)=>{
    res.header('Cache-Control','private, no-store')
    return (await memoryFor(req)).store.get(req.params.id)
  })
  app.get<{Params:{id:string};Querystring:{thumb?:string}}>('/api/memory/images/:id',async(req,res)=>{
    const memory=await memoryFor(req)
    return res.type('image/webp').header('Cache-Control','private, no-store').send(await memory.store.assets!.read(req.params.id,req.query.thumb==='1'))
  })
  app.post<{Body:{action:string;id:string;version:number;value:string}}>('/api/memory',async(req,res)=>{
    const memory=await memoryFor(req,true)
    const {action,id,version,value}=req.body??{}
    res.header('Cache-Control','private, no-store')
    if(action==='reflect')return memory.run(true)
    return memory.store.manage(action,id,version,value)
  })
  const attendanceFor = async (req: Parameters<typeof runtimeFor>[0]) => {
    if (!hasIdentityHeaders(req.headers)) throw Object.assign(Error('Explicit identity required'), { statusCode: 400 })
    const { identity, target } = await runtimeFor(req)
    if (identity.role !== 'owner' || identity.userId !== 'yz') throw Object.assign(Error('Owner only'), { statusCode: 403 })
    if (!target.attendance || !target.attendance.owner) throw Object.assign(Error('Attendance unavailable'), { statusCode: 503 })
    return target.attendance
  }
  app.get<{ Querystring: { days?: string } }>('/api/attendance', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const days = req.query?.days ? Number(req.query.days) : 31
    return (await attendanceFor(req)).overview(days)
  })
  app.post<{ Body: import('./runtime/hdsi/attendance').AttendanceEventInput }>('/api/attendance/event', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await attendanceFor(req)).recordEvent(req.body)
  })
  app.patch<{ Body: Partial<import('./runtime/hdsi/attendance').AttendanceConfig> }>('/api/attendance/config', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await attendanceFor(req)).updateConfig(req.body ?? {})
  })
  app.patch<{ Params: { dayKey: string }; Body: { clockIn?: number | null; clockOut?: number | null; dayTypeOverride?: 'workday' | 'overtime_day' | null; note?: string } }>('/api/attendance/days/:dayKey', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await attendanceFor(req)).updateDay(req.params.dayKey, req.body ?? {})
  })
  const personaFor = async (req: Parameters<typeof runtimeFor>[0]) => {
    if (!hasIdentityHeaders(req.headers)) throw Object.assign(Error('Explicit identity required'), { statusCode: 400 })
    const { identity, target } = await runtimeFor(req)
    if (identity.role !== 'owner' || identity.userId !== 'yz') throw Object.assign(Error('Owner only'), { statusCode: 403 })
    if (!target.characterCard) throw Object.assign(Error('Character card unavailable'), { statusCode: 503 })
    return target.characterCard
  }
  app.get('/api/persona', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await personaFor(req)).snapshot(true)
  })
  app.patch<{ Body: Partial<Omit<import('./runtime/hdsi/characterCard').CharacterCardFields, 'updatedAt'>> }>('/api/persona', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const store = await personaFor(req)
    await store.update(req.body ?? {})
    return store.snapshot(true)
  })
  app.post<{ Body: { sourceId: string; label?: string; description?: string } }>('/api/persona/anchors', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const store = await personaFor(req)
    const body = req.body ?? ({} as any)
    return store.addAnchorFromExisting(String(body.sourceId ?? ''), body.label, body.description)
  })
  app.post('/api/persona/anchors/upload', { bodyLimit: 12 * 1024 ** 2 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const store = await personaFor(req)
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: '需要二进制图片内容' })
    const decodeHeader = (raw: string | string[] | undefined) => {
      const s = Array.isArray(raw) ? raw[0] : raw
      if (!s) return ''
      try { return decodeURIComponent(s) } catch { return s }
    }
    const label = decodeHeader(req.headers['x-anchor-label']) || '形象参考'
    const description = decodeHeader(req.headers['x-anchor-description'])
    return store.addAnchorFromUpload(req.body, label, description)
  })
  app.patch<{ Params: { id: string }; Body: { label?: string; description?: string; sortOrder?: number } }>('/api/persona/anchors/:id', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await personaFor(req)).updateAnchor(req.params.id, req.body ?? {})
  })
  app.delete<{ Params: { id: string } }>('/api/persona/anchors/:id', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await personaFor(req)).removeAnchor(req.params.id)
  })
  app.get<{ Params: { id: string }; Querystring: { thumb?: string } }>('/api/persona/anchors/:id/image', async (req, reply) => {
    const store = await personaFor(req)
    const { buffer } = await store.readAnchorImage(req.params.id, req.query.thumb === '1')
    return reply.type('image/webp').header('Cache-Control', 'private, no-store').send(buffer)
  })
  app.get<{ Querystring: { thumb?: string } }>('/avatar', async (req, reply) => {
    if (!hasIdentityHeaders(req.headers)) return reply.code(400).send({ error: 'Explicit identity required' })
    const { target } = await runtimeFor(req)
    if (!target.characterCard) return reply.code(404).send()
    const img = await target.characterCard.readAvatarImage(req.query?.thumb === '1')
    if (!img) return reply.code(404).send()
    return reply.type(img.mime).header('Cache-Control', 'private, no-store').send(img.buffer)
  })
  app.post<{ Body: { sourceType?: string; sourceRef?: string; note?: string } }>('/api/persona/avatar', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const store = await personaFor(req)
    const body = req.body ?? ({} as any)
    await store.setAvatarFromSource(
      String(body.sourceType ?? 'persona_anchor') as import('./runtime/hdsi/characterCard').AvatarSourceType,
      String(body.sourceRef ?? ''),
      typeof body.note === 'string' ? body.note : '法弥拉头像'
    )
    return store.snapshot(true)
  })
  app.post('/api/persona/avatar/upload', { bodyLimit: 12 * 1024 ** 2 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const store = await personaFor(req)
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: '需要二进制图片内容' })
    await store.setAvatarFromUpload(req.body, '法弥拉头像')
    return store.snapshot(true)
  })
  app.delete('/api/persona/avatar', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const store = await personaFor(req)
    await store.setAvatarFromSource('reset')
    return store.snapshot(true)
  })
  const remoteDevicesFor = async (req: Parameters<typeof runtimeFor>[0]) => {
    if (!hasIdentityHeaders(req.headers)) throw Object.assign(Error('Explicit identity required'), { statusCode: 400 })
    const preIdentity = identityFromRequest(req)
    if (preIdentity.role !== 'owner' || preIdentity.userId !== 'yz') throw Object.assign(Error('Owner only'), { statusCode: 403 })
    const { identity, target } = await runtimeFor(req)
    if (identity.role !== 'owner' || identity.userId !== 'yz') throw Object.assign(Error('Owner only'), { statusCode: 403 })
    if (!target.remoteDevices) throw Object.assign(Error('Remote devices unavailable'), { statusCode: 503 })
    return target.remoteDevices
  }
  app.get('/api/devices', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).overview()
  })
  app.post<{ Body: import('./runtime/hdsi/remoteDevices').DeviceRegisterInput }>('/api/devices/register', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).registerOrUpdate(req.body ?? {})
  })
  app.patch<{ Body: { enabled?: boolean; apps?: string[]; titleKeywords?: string[]; resetDefaults?: boolean } }>('/api/devices/privacy', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).updatePrivacyConfig(req.body ?? {})
  })
  app.patch<{ Params: { id: string }; Body: { name?: string; allowRemoteView?: boolean; allowRemoteControl?: boolean; allowLocalCodex?: boolean } }>('/api/devices/:id', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).updateDevice(req.params.id, req.body ?? {})
  })
  app.delete<{ Params: { id: string } }>('/api/devices/:id', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).revokeDevice(req.params.id)
  })
  app.post<{ Body?: { platform?: string; version?: string; notes?: string } }>('/api/devices/notify-update', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).notifyDesktopUpdate(req.body ?? {})
  })
  app.post<{ Params: { id: string }; Body: { actions?: unknown[]; reason?: string; captureAfter?: boolean; monitorIndex?: number } }>('/api/devices/:id/control', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const hub = await remoteDevicesFor(req)
    return hub.requestDesktopControl(req.params.id, req.body?.actions ?? [], {
      reason: typeof req.body?.reason === 'string' ? req.body.reason : '远端设备页接管操作',
      captureAfter: req.body?.captureAfter === true,
      auditLog: req.body?.captureAfter === true,
      monitorIndex: typeof req.body?.monitorIndex === 'number' ? req.body.monitorIndex : 0
    })
  })
  app.post<{ Params: { id: string }; Body?: { fps?: number; maxDim?: number; quality?: number; codec?: string; bitrateKbps?: number; monitorIndex?: number } }>('/api/devices/:id/live/start', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).startLiveSession(req.params.id, req.body ?? {})
  })
  app.post<{ Params: { id: string }; Body?: { sessionId?: string } }>('/api/devices/:id/live/stop', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).stopLiveSession(req.params.id, req.body?.sessionId)
  })
  app.get<{ Params: { id: string }; Querystring: { sessionId?: string } }>('/api/devices/:id/live/status', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).getLiveSessionStatus(req.params.id, String(req.query?.sessionId ?? ''))
  })
  app.get<{ Params: { id: string }; Querystring: { sessionId?: string } }>('/api/devices/:id/live/stream', async (req, reply) => {
    const hub = await remoteDevicesFor(req)
    const sessionId = String(req.query?.sessionId ?? '')
    const st = await hub.getLiveSessionStatus(req.params.id, sessionId)
    if (!st.active) return reply.code(404).send({ error: '实时画面会话已结束' })
    const controller = new AbortController()
    reply.raw.once('close', () => controller.abort())
    async function* frames() {
      for await (const frame of hub.subscribeLiveFrames(req.params.id, sessionId, controller.signal)) {
        if (!frame.buffer || frame.blocked) continue
        yield Buffer.from(`--familaframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.buffer.length}\r\n\r\n`)
        yield frame.buffer
        yield Buffer.from('\r\n--familaframe\r\n')
      }
    }
    return reply
      .header('Content-Type', 'multipart/x-mixed-replace; boundary=familaframe')
      .header('Cache-Control', 'private, no-cache, no-store, no-transform')
      .header('X-Accel-Buffering', 'no')
      .send(Readable.from(frames()))
  })
  app.get<{ Querystring: { allow?: string; control?: string; app?: string; title?: string; version?: string; waitMs?: string } }>('/api/devices/poll', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const hub = await remoteDevicesFor(req)
    const controller = new AbortController()
    req.raw.once('close', () => controller.abort())
    return hub.pollNextCommand(
      req.headers['x-famila-device-token'] ?? req.headers.authorization,
      {
        localViewEnabled: req.query?.allow === undefined ? undefined : req.query.allow !== '0' && req.query.allow !== 'false',
        localControlEnabled: req.query?.control === undefined ? undefined : req.query.control !== '0' && req.query.control !== 'false',
        activeApp: typeof req.query?.app === 'string' ? req.query.app : undefined,
        activeWindowTitle: typeof req.query?.title === 'string' ? req.query.title : undefined,
        appVersion: typeof req.query?.version === 'string' ? req.query.version : undefined,
        waitMs: req.query?.waitMs !== undefined ? Number(req.query.waitMs) : undefined
      },
      controller.signal
    )
  })
  app.post<{ Body: import('./runtime/hdsi/remoteDevices').DeviceCaptureSubmission }>('/api/devices/result', { bodyLimit: 8 * 1024 ** 2 }, async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const hub = await remoteDevicesFor(req)
    return hub.submitCaptureResult(req.headers['x-famila-device-token'] ?? req.headers.authorization, req.body ?? ({} as any))
  })
  app.post<{ Body: import('./runtime/hdsi/remoteDevices').DeviceControlSubmission }>('/api/devices/control-result', { bodyLimit: 8 * 1024 ** 2 }, async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const hub = await remoteDevicesFor(req)
    return hub.submitControlResult(req.headers['x-famila-device-token'] ?? req.headers.authorization, req.body ?? ({} as any))
  })
  app.post<{ Querystring: { sessionId?: string; blocked?: string; w?: string; h?: string; app?: string; title?: string } }>('/api/devices/live-frame', { bodyLimit: 4 * 1024 ** 2 }, async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const hub = await remoteDevicesFor(req)
    return hub.submitLiveFrame(req.headers['x-famila-device-token'] ?? req.headers.authorization, {
      sessionId: String(req.query?.sessionId ?? ''),
      buffer: Buffer.isBuffer(req.body) ? req.body : undefined,
      blocked: req.query?.blocked === '1' || req.query?.blocked === 'true',
      width: req.query?.w ? Number(req.query.w) : undefined,
      height: req.query?.h ? Number(req.query.h) : undefined,
      activeApp: typeof req.query?.app === 'string' ? req.query.app : undefined,
      activeWindowTitle: typeof req.query?.title === 'string' ? req.query.title : undefined
    })
  })
  app.post<{ Params: { jobId: string } }>('/api/devices/codex-jobs/:jobId/cancel', async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    return (await remoteDevicesFor(req)).cancelLocalCodexJob(req.params.jobId)
  })
  app.post<{ Body: import('./runtime/hdsi/remoteDevices').DeviceCodexSyncInput }>('/api/devices/codex-sync', { bodyLimit: 256 * 1024 }, async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const hub = await remoteDevicesFor(req)
    return hub.submitCodexSync(req.headers['x-famila-device-token'] ?? req.headers.authorization, req.body ?? {})
  })
  app.post<{ Body: import('./runtime/hdsi/remoteDevices').DeviceCodexEventSubmission }>('/api/devices/codex-event', { bodyLimit: 512 * 1024 }, async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const hub = await remoteDevicesFor(req)
    return hub.submitCodexEvent(req.headers['x-famila-device-token'] ?? req.headers.authorization, req.body ?? ({} as any))
  })
  app.post<{ Body: import('./runtime/hdsi/remoteDevices').DeviceCodexSessionSubmission }>('/api/devices/codex-session-result', { bodyLimit: 512 * 1024 }, async (req, res) => {
    res.header('Cache-Control', 'private, no-store')
    const hub = await remoteDevicesFor(req)
    return hub.submitCodexSessionResult(req.headers['x-famila-device-token'] ?? req.headers.authorization, req.body ?? ({} as any))
  })
  app.post('/media/upload',{bodyLimit:12*1024**2},async(req,reply)=>{
    if(!hasIdentityHeaders(req.headers)) return reply.code(400).send({error:'Explicit identity required'})
    const {target}=await runtimeFor(req)
    if(!target.media) return reply.code(503).send({error:'Media unavailable'})
    if(!Buffer.isBuffer(req.body)) return reply.code(415).send()
    return target.media.upload(req.body)
  })
  app.post('/api/voice/transcribe', { bodyLimit: MAX_VOICE_AUDIO_BYTES }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: '需要音频二进制内容' })
    const rawMime = typeof req.headers['x-audio-mime'] === 'string' && req.headers['x-audio-mime'].trim()
      ? req.headers['x-audio-mime'].trim()
      : (typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : 'audio/webm')
    const ctrl = new AbortController()
    reply.raw.once('close', () => {
      if (!reply.raw.writableEnded) ctrl.abort()
    })
    try {
      const result = await transcribeAudioBuffer(req.body, rawMime, {
        signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(45000)])
      })
      return { ok: true, ...result }
    } catch (err: any) {
      const code = Number(err?.statusCode)
      const status = code >= 400 && code < 600 ? code : 502
      return reply.code(status).send({ ok: false, error: err?.message || '语音识别失败' })
    }
  })
  app.get<{Params:{id:string}}>('/api/documents/:id',async(req,reply)=>{
    if (!hasIdentityHeaders(req.headers)) return reply.code(400).send()
    const { target } = await runtimeFor(req)
    const doc = await target.documents?.read(req.params.id)
    if (!doc) return reply.code(404).send()
    return reply.header('Cache-Control','private, no-store').send(doc)
  })
  app.get<{Params:{id:string};Querystring:{thumb?:string}}>('/media/:id',async(req,reply)=>{
    if(!hasIdentityHeaders(req.headers)) return reply.code(400).send()
    const {target}=await runtimeFor(req)
    if(!target.media || !/^img_[0-9a-f]{32}$/.test(req.params.id)) return reply.code(404).send()
    return reply.type('image/webp').header('Cache-Control','private, no-store').send(await target.media.read(req.params.id,req.query.thumb==='1'))
  })
  app.get<{Params:{id:string};Querystring:{thumb?:string;format?:string;download?:string}}>('/generated/:id',async(req,reply)=>{
    if(!hasIdentityHeaders(req.headers)) return reply.code(400).send()
    const {target}=await runtimeFor(req)
    if(!target.generatedMedia || !/^genimg_[0-9a-f]{32}$/.test(req.params.id)) return reply.code(404).send()
    const thumb = req.query.thumb === '1'
    const forcePng = req.query.format === 'png'
    const { buffer, mime, ext } = await target.generatedMedia.readWithMeta(req.params.id, thumb, forcePng)
    if (req.query.download === '1' && !thumb) {
      reply.header('Content-Disposition', `attachment; filename="famila-${req.params.id}.${ext}"`)
    }
    return reply.type(mime).header('Cache-Control','private, max-age=3600').send(buffer)
  })

  if (runtime.listTasks) app.get('/tasks', async (req, reply) => {
    const { target } = await runtimeFor(req)
    return reply.header('Cache-Control', 'no-store').send({ tasks: target.listTasks ? await target.listTasks() : [] })
  })
  if (runtime.recentScenes) app.get<{ Querystring: { limit?: string } }>('/scenes/recent', async (req, reply) => {
    if (identityFromRequest(req).role !== 'owner') return reply.code(403).send({ error: 'Scenes require owner identity.' })
    const rawLimit = Number(req.query?.limit ?? 3)
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(10, Math.floor(rawLimit))) : 3
    return reply.header('Cache-Control', 'no-store').send({ scenes: await runtime.recentScenes!(limit) })
  })
  if (runtime.getTask) app.get<{ Params: { id: string } }>('/tasks/:id', async req => {
    const { target } = await runtimeFor(req)
    return target.getTask!(req.params.id)
  })
  if (runtime.reannounceTask) app.post<{ Params: { id: string } }>('/tasks/:id/reannounce', async req => {
    const { target } = await runtimeFor(req)
    if (!target.reannounceTask) throw Object.assign(new Error('Task reannounce unavailable.'), { statusCode: 503 })
    return target.reannounceTask(req.params.id)
  })
  if (runtime.listIncidents) app.get('/incidents', async (req, reply) => {
    if (identityFromRequest(req).role !== 'owner') return reply.code(403).send({ error: 'Incidents require owner identity.' })
    return reply.header('Cache-Control', 'no-store').send(await runtime.listIncidents!(30))
  })
  if (runtime.acknowledgeIncidents) app.post('/incidents/ack', async (req, reply) => {
    if (identityFromRequest(req).role !== 'owner') return reply.code(403).send({ error: 'Incidents require owner identity.' })
    return reply.header('Cache-Control', 'no-store').send(await runtime.acknowledgeIncidents!())
  })
  if (runtime.resolveFailedUserMessage) app.post<{ Params: { id: string }; Body: { resolution?: 'superseded' | 'dismissed' } }>(
    '/messages/:id/resolve-failed',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            resolution: { type: 'string', enum: ['superseded', 'dismissed'] }
          }
        }
      }
    },
    async req => {
      const { target } = await runtimeFor(req)
      if (!target.resolveFailedUserMessage) throw Object.assign(new Error('Failed message resolution unavailable.'), { statusCode: 503 })
      return target.resolveFailedUserMessage(req.params.id, req.body?.resolution ?? 'dismissed')
    }
  )
  app.get('/dashboard/metrics', async (req, reply) => {
    if (!hasIdentityHeaders(req.headers)) return reply.code(400).send({ error: 'Explicit identity required' })
    const { target, identity } = await runtimeFor(req)
    if (!target.dashboardMetrics) return reply.code(503).send({ error: 'Dashboard unavailable' })
    return reply.header('Cache-Control', 'no-store').send(await target.dashboardMetrics(identity))
  })
  app.get('/health', async req => {
    if (req.headers['x-famila-health-scope'] === 'public' &&
        !hasIdentityHeaders(req.headers)) return { accepting: runtime.getStatus().accepting }
    const { target, identity } = await runtimeFor(req)
    const statusObj: Record<string, unknown> = { ...(target.getStatus() as Record<string, unknown>) }
    if (identity.role !== 'owner') {
      delete statusObj.incidents
    }
    return { status: 'ok', identity, ...statusObj }
  })
  if (runtime.workbench) {
    const requireOwner = (req: { headers: Record<string, unknown> }, reply: any) => {
      if (identityFromRequest(req).role !== 'owner') {
        reply.code(403).send({ error: 'Workbench requires owner identity.' })
        return false
      }
      return true
    }
    app.get('/workbench', async (_, reply) => reply.type('text/html; charset=utf-8')
      .header('Referrer-Policy', 'no-referrer')
      .send((await readFile(resolve(__dirname, '../resources/workbench.html'), 'utf8'))
        .replace('/* memory-ui */',await readFile(resolve(__dirname,'../apps/mobile-web/memory.js'),'utf8'))))
    if(runtime.setRuntimeControls){
      app.patch<{Body:Partial<import('./runtime/hdsi/runtimeOperations').RuntimeControls>}>('/workbench/controls',{
        schema:{body:{type:'object',minProperties:1,additionalProperties:false,properties:{
          pausedExploration:{type:'boolean'},pausedNetwork:{type:'boolean'},pausedContact:{type:'boolean'},
          dailyCny:{type:'number',minimum:0,maximum:100000}
        }}}
      },async(req,reply)=>{
        if(!requireOwner(req,reply))return
        return reply.header('Cache-Control','no-store').send(await runtime.setRuntimeControls!(req.body))
      })
    }
    const readGateway = gatewayReader()
    app.get('/workbench/gateway', async (req, reply) => {
      if (!requireOwner(req, reply)) return
      return reply.header('Cache-Control', 'no-store').send(await readGateway())
    })
    app.get('/workbench/data', async (req, reply) => {
      if (!requireOwner(req, reply)) return
      return reply.header('Cache-Control', 'no-store').send(await runtime.workbench!())
    })
    app.patch<{ Body: Record<string, string> }>('/workbench/story', { schema: { body: {
      type: 'object', minProperties: 1, additionalProperties: false,
      properties: {
        ...Object.fromEntries(['name','profile','world','location','supportingCast','perspective','relationship','style']
          .map(key => [key, { type: 'string', maxLength: key === 'name' ? 100 : 4000, ...(key === 'name' ? { pattern: '\\S' } : {}) }])),
        mindStance: { type: 'string', enum: ['grounded', 'balanced', 'casual'] }
      }
    } } }, async (req, reply) => {
      if (!requireOwner(req, reply)) return
      return reply.header('Cache-Control', 'no-store').send(await runtime.workbench!(req.body))
    })
    if (runtime.updateUserPortrait) {
      app.patch<{ Body: Record<string, unknown> }>('/workbench/portrait', { schema: { body: {
        type: 'object', minProperties: 1, additionalProperties: false,
        properties: {
          summary: { type: 'string', maxLength: 300 },
          chatPreferences: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 100 } },
          livingHabits: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 100 } },
          interestsAndFocus: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 100 } },
          boundariesAndTaboos: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 100 } }
        }
      } } }, async (req, reply) => {
        if (!requireOwner(req, reply)) return
        return reply.header('Cache-Control', 'no-store').send({ userPortrait: await runtime.updateUserPortrait!(req.body) })
      })
    }
    if (runtime.reflectUserPortrait) {
      app.post('/workbench/portrait/reflect', async (req, reply) => {
        if (!requireOwner(req, reply)) return
        return reply.header('Cache-Control', 'no-store').send({ userPortrait: await runtime.reflectUserPortrait!(true) })
      })
    }
    if (runtime.rollbackSelfPersona) {
      app.post<{ Body: { revision: number; mode?: 'before' | 'after'; note?: string } }>(
        '/workbench/persona/rollback',
        {
          schema: {
            body: {
              type: 'object',
              required: ['revision'],
              additionalProperties: false,
              properties: {
                revision: { type: 'integer', minimum: 1 },
                mode: { type: 'string', enum: ['before', 'after'] },
                note: { type: 'string', maxLength: 200 }
              }
            }
          }
        },
        async (req, reply) => {
          if (!requireOwner(req, reply)) return
          const rollback = await runtime.rollbackSelfPersona!(req.body.revision, req.body.mode ?? 'before', req.body.note ?? '')
          return reply.header('Cache-Control', 'no-store').send({ rollback, workbench: await runtime.workbench!() })
        }
      )
    }
    if (runtime.triggerSelfAwakening) {
      app.post<{ Body?: { seedTopic?: string } }>(
        '/workbench/awakening/trigger',
        {
          schema: {
            body: {
              type: 'object',
              additionalProperties: false,
              properties: {
                seedTopic: { type: 'string', maxLength: 200 }
              }
            }
          }
        },
        async (req, reply) => {
          if (!requireOwner(req, reply)) return
          const triggered = await runtime.triggerSelfAwakening!(req.body?.seedTopic)
          return reply.header('Cache-Control', 'no-store').send({ triggered })
        }
      )
    }
    if (runtime.listActivityLogs) {
      app.get<{ Querystring: { limit?: string; kind?: string } }>('/workbench/activity', async (req, reply) => {
        if (!requireOwner(req, reply)) return
        const limit = req.query.limit ? Math.max(1, Math.min(200, Number(req.query.limit) || 50)) : 50
        const logs = await runtime.listActivityLogs!(limit, req.query.kind)
        return reply.header('Cache-Control', 'no-store').send({ logs })
      })
    }
  }
  function publicBubble<T extends { meta?: unknown }>({ meta, ...bubble }: T) {
    const m = meta as { documents?: unknown[]; images?: unknown[] } | undefined
    const safe: Record<string, unknown> = {}
    if (m?.documents?.length) safe.documents = m.documents
    if (m?.images?.length) safe.images = m.images
    return Object.keys(safe).length ? { ...bubble, meta: safe } : bubble
  }
  const feeds = new Set<AbortController>()
  if (runtime.deliveries) {
    app.get<{ Querystring: { after?: string } }>('/deliveries', async (request, reply) => {
      const raw = request.headers['last-event-id'] ?? request.query.after ?? '0'
      if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
        return reply.code(400).send({ error: 'Invalid delivery cursor' })
      }
      const { target, identity } = await runtimeFor(request)
      const controller = new AbortController()
      feeds.add(controller)
      const stop = () => { controller.abort(); feeds.delete(controller) }
      reply.raw.once('close', stop)
      async function* events() {
        try {
          yield ': connected\n\n'
          for await (const bubble of target.deliveries!(Number(raw), controller.signal)) {
            const payload = identity.role === 'owner' ? bubble : publicBubble(bubble)
            yield `id: ${bubble.cursor}\nevent: bubble\ndata: ${JSON.stringify(payload)}\n\n`
          }
        } finally { stop() }
      }
      return reply.header('Content-Type', 'text/event-stream; charset=utf-8')
        .header('Cache-Control', 'no-cache, no-transform').header('X-Accel-Buffering', 'no')
        .send(Readable.from(events()))
    })
  }
  if (runtime.getChatSnapshot) app.get('/chat/snapshot', async (req, reply) => {
    const { target, identity } = await runtimeFor(req)
    const snap = await target.getChatSnapshot!() as { cursor?: number; messages?: Array<Record<string, unknown>> }
    if (identity.role !== 'owner' && Array.isArray(snap?.messages)) {
      return reply.header('Cache-Control', 'no-store').send({
        ...snap,
        messages: snap.messages.map(publicBubble),
      })
    }
    return reply.header('Cache-Control', 'no-store').send(snap)
  })
  app.get('/history', async req => {
    const { target } = await runtimeFor(req)
    return target.getHistory()
  })
  if (runtime.publishEvents && runtime.getEvents) {
    app.get('/events', async req => {
      const { target } = await runtimeFor(req)
      return target.getEvents!()
    })
    app.post<{ Body: { events: EventInput[] } }>('/events', { schema: { body: {
      type: 'object', additionalProperties: false, required: ['events'], properties: { events: {
        type: 'array', minItems: 1, maxItems: 64, items: { type: 'object', additionalProperties: false,
          required: ['id', 'type', 'source', 'payload'], properties: {
            id: { type: 'string', minLength: 1, maxLength: 128, pattern: '\\S' },
            type: { type: 'string', enum: ['user_message', 'tool_result', 'agent_result'] },
            source: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' }, payload: {},
            occurredAt: { type: 'string', maxLength: 100 }, correlationId: { type: 'string', minLength: 1, maxLength: 128, pattern: '\\S' },
          } },
      } },
    } } }, async (request, reply) => {
      const { target, identity } = await runtimeFor(request)
      try {
        if(request.body.events.some(e=>e.payload && typeof e.payload==='object' && 'stickerId' in e.payload) &&
          (request.headers['x-famila-user']!=='yz' || request.headers['x-famila-role']!=='owner')) return reply.code(403).send()
        if (runtime.checkUserQuota && request.body.events.some(e => e.type === 'user_message')) {
          const quota = runtime.checkUserQuota(identity, true)
          if (!quota.allowed) return reply.code(429).send({ error: `测试账号今日消息额度已达上限（${quota.limit} 条/天）。` })
        }
        await target.publishEvents!(request.body.events)
        return reply.code(202).send({ eventIds: request.body.events.map(event => event.id.trim()), status: 'accepted' })
      } catch (error) {
        request.log.error({ err: error }, 'Event admission failed')
        const code = (error as {statusCode?:number})?.statusCode
        return reply.code(code && [400,404,409,503].includes(code) ? code : 400).send({error:'Event admission failed'})
      }
    })
  }
  app.post('/interrupt', async req => {
    const { target } = await runtimeFor(req)
    return target.interrupt()
  })
  app.post<{ Body: { text: string; requestId?: string } }>('/messages', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['text'],
        properties: {
          text: { type: 'string', minLength: 1, maxLength: 64000, pattern: '\\S' },
          requestId: { type: 'string', minLength: 1, maxLength: 128, pattern: '\\S' }
        }
      }
    }
  }, async (request, reply) => {
    const { target, identity } = await runtimeFor(request)
    if (runtime.checkUserQuota) {
      const quota = runtime.checkUserQuota(identity, true)
      if (!quota.allowed) return reply.code(429).send({ error: `测试账号今日消息额度已达上限（${quota.limit} 条/天）。` })
    }
    const requestId = request.body.requestId?.trim() || randomUUID()
    const stream = new PassThrough()
    const write = (event: string, payload: unknown) => {
      if (stream.destroyed || stream.writableEnded) return
      // Callback-based kernel streams cannot await HTTP backpressure. Disconnect slow consumers
      // at a fixed bound; the durable turn continues and remains available in history.
      if (stream.writableLength + stream.readableLength > 1024 * 1024) {
        stream.destroy()
        return
      }
      stream.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
    }
    reply.raw.once('close', () => stream.destroy())
    reply.header('Content-Type', 'text/event-stream; charset=utf-8')
      .header('Cache-Control', 'no-cache, no-transform')
      .header('X-Accel-Buffering', 'no')
      .header('X-Request-Id', requestId)
    write('request', { requestId })
    const heartbeat = setInterval(() => {
      if (!stream.destroyed) write('heartbeat', { requestId })
    }, 15000)
    heartbeat.unref()
    stream.once('close', () => clearInterval(heartbeat))
    void target.sendMessage({ text: request.body.text, requestId }, chunk => write('chunk', chunk))
      .then(() => write('complete', { requestId }), error => {
        request.log.error({ err: error, requestId }, 'Agent turn failed')
        write('error', { requestId, message: 'Agent turn failed. Inspect local logs for details.' })
      })
      .finally(() => { clearInterval(heartbeat); stream.end() })
    return reply.send(stream)
  })
  // WebSocket zero-copy H.264 live stream relay (producer ingest + owner viewer)
  const liveWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 })
  app.server.on('upgrade', async (req, socket, head) => {
    const reject = (code: number, msg: string) => {
      try { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`) } catch {}
      socket.destroy()
    }
    try {
      if (options.token) {
        const expected = Buffer.from(`Bearer ${options.token}`)
        const actual = Buffer.from(String(req.headers.authorization ?? ''))
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
          return reject(401, 'Unauthorized')
        }
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const pathname = url.pathname
      const sessionId = url.searchParams.get('sessionId') || ''
      const ingestMatch = pathname === '/api/devices/live-ingest'
      const viewerMatch = /^\/api\/devices\/([^/]+)\/live\/ws$/.exec(pathname)
      if (!ingestMatch && !viewerMatch) return reject(404, 'Not Found')

      const hub = await remoteDevicesFor({ headers: req.headers as Record<string, unknown> })
      ;(socket as unknown as { setNoDelay?: (b: boolean) => void }).setNoDelay?.(true)

      if (ingestMatch) {
        const deviceToken = req.headers['x-famila-device-token'] ?? req.headers.authorization
        liveWss.handleUpgrade(req, socket, head, async (ws) => {
          const endpoint = {
            sendBinary: (buf: Buffer) => { if (ws.readyState === WebSocket.OPEN) ws.send(buf, { binary: true }) },
            sendText: (text: string) => { if (ws.readyState === WebSocket.OPEN) ws.send(text) },
            close: () => { try { ws.close() } catch {} }
          }
          try {
            const attached = await hub.attachLiveProducerWs(deviceToken, sessionId, endpoint)
            ws.on('message', (data, isBinary) => {
              if (isBinary) {
                const buf = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data as ArrayBuffer)])
                attached.onBinary(buf)
              } else {
                attached.onText(String(data))
              }
            })
            ws.on('close', () => attached.onClose())
            ws.on('error', () => attached.onClose())
          } catch {
            try { ws.close(1008, 'Unauthorized or expired') } catch {}
          }
        })
        return
      }

      if (viewerMatch) {
        const deviceId = decodeURIComponent(viewerMatch[1])
        liveWss.handleUpgrade(req, socket, head, (ws) => {
          const endpoint = {
            sendBinary: (buf: Buffer) => {
              if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 2 * 1024 * 1024) {
                ws.send(buf, { binary: true })
              }
            },
            sendText: (text: string) => { if (ws.readyState === WebSocket.OPEN) ws.send(text) },
            close: () => { try { ws.close() } catch {} }
          }
          try {
            const attached = hub.attachLiveViewerWs(deviceId, sessionId, endpoint)
            ws.on('message', (data, isBinary) => {
              if (!isBinary) attached.onText(String(data))
            })
            ws.on('close', () => attached.onClose())
            ws.on('error', () => attached.onClose())
          } catch {
            try { ws.close(1008, 'Session unavailable') } catch {}
          }
        })
      }
    } catch {
      reject(403, 'Forbidden')
    }
  })

  // Drain durable work before Fastify waits for open streaming responses to finish.
  app.addHook('preClose', async () => {
    try { liveWss.close() } catch {}
    await runtime.drain()
    for (const feed of feeds) feed.abort()
  })
  app.addHook('onClose', async () => { await runtime.close() })
  return app
}
