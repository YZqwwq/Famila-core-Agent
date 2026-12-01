const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { Transform } = require('node:stream')

const apkName = /^[a-f0-9]{64}\.apk$/
const maxSize = 128 * 1024 * 1024
function releaseRoutes(app, directory) {
  app.get('/updates/:platform', async (req, res) => {
    const platform = req.params.platform
    if (!['android','ios'].includes(platform)) return res.code(404).send()
    try { return JSON.parse(await fs.promises.readFile(path.join(directory, platform + '.json'), 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return res.code(204).send(); throw error }
  })
  app.get('/updates/packages/:name', async (req, res) => {
    if (!apkName.test(req.params.name)) return res.code(404).send()
    try {
      const file = await fs.promises.open(path.join(directory, req.params.name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      return res.type('application/vnd.android.package-archive').send(file.createReadStream())
    } catch (error) { if (error.code === 'ENOENT') return res.code(404).send(); throw error }
  })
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
module.exports = {releaseRoutes,publish}
if (require.main === module) publish(process.env.FAMILA_MOBILE_RELEASE_DIR || '/srv/famila/mobile-releases', process.argv[2], Number(process.argv[3]), process.argv[4]).then(console.log).catch(e => { console.error(e.message); process.exitCode=1 })
