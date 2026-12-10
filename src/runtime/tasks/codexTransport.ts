import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

type HttpsEndpoint = { origin: URL; ca: Buffer; cert: Buffer; key: Buffer }
export type CodexEndpoint = string | HttpsEndpoint

function parseEndpoint(prefix: 'FAMILA_CODEX_TEST' | 'FAMILA_CODEX', env: NodeJS.ProcessEnv): CodexEndpoint | undefined {
  const url = env[`${prefix}_URL`]?.trim()
  const socket = env[`${prefix}_SOCKET`]?.trim()
  if (!url) return socket || undefined
  if (socket) throw Error(`Configure only one ${prefix} transport`)
  const origin = new URL(url)
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
    throw Error(`${prefix}_URL must be an HTTPS origin`)
  function credential(name: string) {
    const val = env[name]?.trim()
    if (!val) throw Error('Missing ' + name)
    return readFileSync(val)
  }
  return {
    origin,
    ca: credential(`${prefix}_CA_FILE`),
    cert: credential(`${prefix}_CERT_FILE`),
    key: credential(`${prefix}_KEY_FILE`),
  }
}

export function codexEndpoint(env = process.env, stage: 'test' | 'prod' = 'test'): CodexEndpoint | undefined {
  if (stage === 'test' && env.NODE_ENV !== 'production') {
    return parseEndpoint('FAMILA_CODEX_TEST', env) ?? parseEndpoint('FAMILA_CODEX', env)
  }
  // Test endpoints are strictly forbidden in production.
  return parseEndpoint('FAMILA_CODEX', env)
}

export function requestCodex(endpoint: CodexEndpoint, body?: object): Promise<any> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
  const options = { path: payload ? '/sync' : '/health', method: payload ? 'POST' : 'GET',
    headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {},
    signal: AbortSignal.timeout(5000) }
  return new Promise((resolve, reject) => {
    const req = typeof endpoint === 'string' ? httpRequest({ ...options, socketPath: endpoint })
      : httpsRequest(endpoint.origin, { ...options, ca: endpoint.ca, cert: endpoint.cert, key: endpoint.key, rejectUnauthorized: true })
    req.on('error', reject)
    req.on('response', res => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('error', reject)
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 384 * 1024) res.destroy(Error('Oversized Codex response'))
        else chunks.push(chunk)
      })
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw Error('Codex supervisor unavailable: ' + res.statusCode)
          resolve(JSON.parse(Buffer.concat(chunks).toString()))
        } catch (error) { reject(error) }
      })
    })
    req.end(payload)
  })
}
