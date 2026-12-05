import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

type HttpsEndpoint = { origin: URL; ca: Buffer; cert: Buffer; key: Buffer }
export type CodexEndpoint = string | HttpsEndpoint

export function codexEndpoint(env = process.env): CodexEndpoint | undefined {
  const url = env.FAMILA_CODEX_TEST_URL
  if (!url) return env.FAMILA_CODEX_TEST_SOCKET
  if (env.FAMILA_CODEX_TEST_SOCKET) throw Error('Configure only one Codex test transport')
  const origin = new URL(url)
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
    throw Error('FAMILA_CODEX_TEST_URL must be an HTTPS origin')
  function credential(name: string) {
    if (!env[name]) throw Error('Missing ' + name)
    return readFileSync(env[name]!)
  }
  return { origin, ca: credential('FAMILA_CODEX_TEST_CA_FILE'), cert: credential('FAMILA_CODEX_TEST_CERT_FILE'),
    key: credential('FAMILA_CODEX_TEST_KEY_FILE') }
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
        if (size > 65536) res.destroy(Error('Oversized Codex response'))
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
