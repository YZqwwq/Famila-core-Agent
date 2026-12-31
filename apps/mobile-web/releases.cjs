const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { Transform } = require('node:stream')

const apkName = /^[a-f0-9]{64}\.apk$/
const desktopPkgName = /^[a-f0-9]{64}\.(tar\.gz|nsis\.zip|msi\.zip|zip|dmg|exe)$/
const desktopTargetName = /^(darwin|windows|linux)-[a-z0-9_]+$/
const maxSize = 128 * 1024 * 1024
function releaseRoutes(app, directory) {
  app.get('/updates/desktop/latest.json', async (_req, res) => {
    try { return JSON.parse(await fs.promises.readFile(path.join(directory, 'desktop-latest.json'), 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return res.code(204).send(); throw error }
  })
  app.get('/updates/desktop/:target/latest.json', async (req, res) => {
    const target = String(req.params.target || '').trim()
    if (!desktopTargetName.test(target)) return res.code(404).send()
    try {
      return JSON.parse(await fs.promises.readFile(path.join(directory, `desktop-${target}-latest.json`), 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      try {
        return JSON.parse(await fs.promises.readFile(path.join(directory, 'desktop-latest.json'), 'utf8'))
      } catch (err2) {
        if (err2.code === 'ENOENT') return res.code(204).send()
        throw err2
      }
    }
  })
  app.get('/updates/:platform', async (req, res) => {
    const platform = req.params.platform
    if (!['android','ios'].includes(platform)) return res.code(404).send()
    try { return JSON.parse(await fs.promises.readFile(path.join(directory, platform + '.json'), 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return res.code(204).send(); throw error }
  })
  app.get('/updates/packages/:name', async (req, res) => {
    const name = req.params.name
    const isApk = apkName.test(name)
    const isDesktop = desktopPkgName.test(name)
    if (!isApk && !isDesktop) return res.code(404).send()
    try {
      const file = await fs.promises.open(path.join(directory, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      return res.type(isApk ? 'application/vnd.android.package-archive' : 'application/octet-stream').send(file.createReadStream())
    } catch (error) { if (error.code === 'ENOENT') return res.code(404).send(); throw error }
  })
}
async function publishDesktop(directory, version, target, archivePath, signaturePath, origin = 'https://famila.taliaterritory.com', notes = '') {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(String(version || ''))) throw Error('Invalid semver version')
  if (!/^(darwin|windows|linux)-[a-z0-9_]+$/.test(String(target || ''))) throw Error('Invalid desktop target (e.g. darwin-aarch64, windows-x86_64)')
  const extMatch = String(archivePath || '').match(/\.(tar\.gz|nsis\.zip|msi\.zip|zip|dmg|exe)$/)
  if (!extMatch) throw Error('Unsupported desktop updater archive extension')
  const ext = extMatch[1]
  const signature = (await fs.promises.readFile(signaturePath, 'utf8')).trim()
  if (!signature) throw Error('Empty updater signature')
  await fs.promises.mkdir(directory, { recursive: true })
  const temp = path.join(directory, '.' + randomUUID())
  try {
    const hash = createHash('sha256')
    let size = 0
    await pipeline(fs.createReadStream(archivePath), new Transform({ transform(chunk, _, done) {
      size += chunk.length
      if (size > maxSize) return done(Error('Desktop package exceeds 128 MiB'))
      hash.update(chunk)
      done(null, chunk)
    }}), fs.createWriteStream(temp, { flags: 'wx' }))
    if (!size) throw Error('Empty desktop package')
    const sha256 = hash.digest('hex')
    const pkgName = `${sha256}.${ext}`
    await fs.promises.rename(temp, path.join(directory, pkgName))
    const entry = {
      signature,
      url: origin.replace(/\/+$/, '') + '/updates/packages/' + pkgName,
      sha256,
      bytes: size,
    }
    const pubDate = new Date().toISOString()
    const targetManifestPath = path.join(directory, `desktop-${target}-latest.json`)
    const targetManifest = {
      version,
      notes: notes || `Famila 桌面端 v${version}`,
      pub_date: pubDate,
      platforms: { [target]: entry },
    }
    await fs.promises.writeFile(temp, JSON.stringify(targetManifest, null, 2), { flag: 'wx' })
    await fs.promises.rename(temp, targetManifestPath)

    // Keep combined desktop-latest.json updated for macOS (and when no combined manifest exists yet)
    // without overwriting macOS entries when Windows publishes independently.
    const manifestPath = path.join(directory, 'desktop-latest.json')
    let existing = null
    try { existing = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8')) } catch {}
    if (!existing || target.startsWith('darwin-') || existing.version === version) {
      const platforms = existing && existing.version === version && existing.platforms && typeof existing.platforms === 'object'
        ? { ...existing.platforms }
        : {}
      platforms[target] = entry
      const manifest = {
        version,
        notes: notes || (existing && existing.version === version ? existing.notes : '') || `Famila 桌面端 v${version}`,
        pub_date: pubDate,
        platforms,
      }
      await fs.promises.writeFile(temp, JSON.stringify(manifest, null, 2), { flag: 'wx' })
      await fs.promises.rename(temp, manifestPath)
    }
    return targetManifest
  } finally { await fs.promises.rm(temp, { force: true }) }
}
async function publish(directory, platform, build, source) {
  if (!['android','ios'].includes(platform) || !Number.isSafeInteger(build) || build <= 0 || build > 2100000000 || !source) throw Error('Usage: releases.cjs android|ios BUILD APK_PATH|APPLE_URL')
  await fs.promises.mkdir(directory, { recursive:true })
  const manifest = {build}
  const temp = path.join(directory, '.' + randomUUID())
  try {
    if (platform === 'android') {
      const hash = createHash('sha256')
      let size = 0
      await pipeline(fs.createReadStream(source), new Transform({ transform(chunk, _, done) {
        size += chunk.length
        if (size > maxSize) return done(Error('APK exceeds 128 MiB'))
        hash.update(chunk)
        done(null, chunk)
      }}), fs.createWriteStream(temp,{ flags:'wx' }))
      if (!size) throw Error('Empty APK')
      manifest.sha256 = hash.digest('hex')
      manifest.bytes = size
      await fs.promises.rename(temp, path.join(directory, manifest.sha256 + '.apk'))
    } else {
      const url = new URL(source)
      if (url.protocol !== 'https:' || !['apps.apple.com','testflight.apple.com'].includes(url.hostname) || url.username || url.password || url.port) throw Error('Expected an Apple distribution URL')
      manifest.url = url.href
    }
    await fs.promises.writeFile(temp, JSON.stringify(manifest), {flag:'wx'})
    await fs.promises.rename(temp,path.join(directory,platform + '.json'))
    return manifest
  } finally { await fs.promises.rm(temp,{force:true}) }
}
module.exports = {releaseRoutes,publish,publishDesktop}
if (require.main === module) {
  const dir = process.env.FAMILA_MOBILE_RELEASE_DIR || '/srv/famila/mobile-releases'
  if (process.argv[2] === 'desktop') {
    publishDesktop(dir, process.argv[3], process.argv[4], process.argv[5], process.argv[6], process.argv[7] || process.env.FAMILA_MOBILE_ORIGIN || 'https://famila.taliaterritory.com', process.argv[8] || '').then(console.log).catch(e => { console.error(e.message); process.exitCode = 1 })
  } else {
    publish(dir, process.argv[2], Number(process.argv[3]), process.argv[4]).then(console.log).catch(e => { console.error(e.message); process.exitCode=1 })
  }
}
