const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

// With core.symlinks=false the source link contains only its target path.
// Always package the real shared implementation, including on Windows.
fs.copyFileSync(
  path.resolve(__dirname, '../apps/mobile-web/tenant-schema.cjs'),
  path.resolve(__dirname, '../dist/runtime/hdsi/tenant-schema.cjs')
)

// Validate resources/capability-updates.json and sync a dist fallback copy.
const capabilityUpdatesSrc = path.resolve(__dirname, '../resources/capability-updates.json')
const capabilityUpdatesDist = path.resolve(__dirname, '../dist/runtime/hdsi/capability-updates.json')
const { KNOWN_CAPABILITY_KEYS } = require('../dist/runtime/hdsi/capabilityUpdates.js')

if (!fs.existsSync(capabilityUpdatesSrc)) {
  throw new Error(`Missing capability updates manifest: ${capabilityUpdatesSrc}`)
}
const rawUpdates = JSON.parse(fs.readFileSync(capabilityUpdatesSrc, 'utf8'))
if (!Array.isArray(rawUpdates)) {
  throw new Error('resources/capability-updates.json must be a JSON array')
}
const seenIds = new Set()
let latestDate = ''
for (const [idx, item] of rawUpdates.entries()) {
  if (!item || typeof item !== 'object') throw new Error(`capability-updates[${idx}] must be an object`)
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const date = typeof item.date === 'string' ? item.date.trim() : ''
  const capabilityKey = typeof item.capabilityKey === 'string' ? item.capabilityKey.trim() : ''
  const summary = typeof item.summary === 'string' ? item.summary.trim() : ''
  if (!id) throw new Error(`capability-updates[${idx}].id is required`)
  if (seenIds.has(id)) throw new Error(`Duplicate capability-updates id: ${id}`)
  seenIds.add(id)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`capability-updates[${idx}] (${id}) has invalid date: ${date}`)
  if (!KNOWN_CAPABILITY_KEYS.has(capabilityKey)) {
    throw new Error(`capability-updates[${idx}] (${id}) has unknown capabilityKey: ${capabilityKey}`)
  }
  if (typeof item.ownerOnly !== 'boolean') {
    throw new Error(`capability-updates[${idx}] (${id}) ownerOnly must be boolean`)
  }
  if (!summary) throw new Error(`capability-updates[${idx}] (${id}) summary is required`)
  if (!item.ownerOnly && /\bYZ\b/.test(summary)) {
    throw new Error(`capability-updates[${idx}] (${id}) has ownerOnly=false but mentions owner identity "YZ"`)
  }
  if (date > latestDate) latestDate = date
}
fs.mkdirSync(path.dirname(capabilityUpdatesDist), { recursive: true })
fs.copyFileSync(capabilityUpdatesSrc, capabilityUpdatesDist)

// Non-blocking reminder: warn if newer feat commits under src/runtime/hdsi/ exist after latestDate.
if (latestDate) {
  try {
    const out = execFileSync(
      'git',
      [
        'log',
        `--after=${latestDate}T23:59:59+08:00`,
        '--grep=^feat',
        '--format=%h %ad %s',
        '--date=short',
        '--',
        'src/runtime/hdsi'
      ],
      { cwd: path.resolve(__dirname, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim()
    if (out) {
      console.warn(
        `[capability-updates] Detected HDSI feat commits after ${latestDate}. If model-facing, add an entry to resources/capability-updates.json:\n${out}`
      )
    }
  } catch {
    // Ignore when building outside a git checkout.
  }
}

require('esbuild').buildSync({
  entryPoints: [path.resolve(__dirname, '../vendor/hdsi/entry.ts')],
  outfile: path.resolve(__dirname, '../dist/hdsi/upstream.cjs'),
  bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  tsconfigRaw: { compilerOptions: { target: 'ES2022', experimentalDecorators: true } }
})
