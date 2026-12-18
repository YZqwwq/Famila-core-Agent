// Run on the host with the original media directory. Preview never calls MediaStore.read
// (it updates last_used), initializes tables, invokes models or advances the scene cursor.
const { createHash } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { loadRuntimeConfig } = require('../dist/runtime/config')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const { MemoryAssets } = require('../dist/runtime/hdsi/memoryAssets')
const { MediaStore } = require('../dist/runtime/hdsi/mediaStore')
const sha = (data) => createHash('sha256').update(data).digest('hex')
const from = Date.parse('2026-12-17T17:00:00+08:00'),
  end = Date.parse('2026-12-18T00:38:00+08:00')
async function main() {
  loadRuntimeConfig()
  const stage = process.env.FAMILA_DB_ENV
  if (!['prod', 'test'].includes(stage) || (stage === 'prod' && process.env.NODE_ENV !== 'production'))
    throw Error('必须明确指定运行环境')
  const root = process.env.FAMILA_MEDIA_ROOT || (stage === 'prod' ? '/srv/famila/media' : null)
  if (!root) throw Error('请指定当前环境独立的 FAMILA_MEDIA_ROOT')
  const db = await HdsiDatabase.postgres(stage, console.error)
  try {
    const [target] = await db.all('SELECT current_database() AS db,current_schema() AS tenant')
    if (target.db !== 'famila_' + stage || target.tenant !== 'famila') throw Error('数据库或主人 schema 不匹配')
    const rows = await db.all(
      `SELECT id,message_id,created,expires,status FROM chat_media
      WHERE created>=? AND created<? AND message_id IS NOT NULL ORDER BY created,id`,
      from,
      end
    )
    if (rows.length !== 8) throw Error('窗口内图片数与历史记录不符，停止')
    const hashes = []
    for (const r of rows) {
      if (!/^img_[a-f0-9]{32}$/.test(r.id) || r.status !== 'active' || r.expires <= Date.now())
        throw Error('源图片失效，停止')
      const file = join(root, 'yz', r.id)
      hashes.push(sha(await readFile(file + '.webp')))
      if (!(await readFile(file + '.thumb.webp')).length) throw Error('源缩略图为空')
    }
    const unique = [...new Set(hashes)]
    if (hashes.map((h) => unique.indexOf(h) + 1).join(',') !== '1,2,3,4,2,5,6,7')
      throw Error('图片顺序或重复关系与核对结果不符，停止')
    const plan = unique.map((h) => {
      const row = rows[hashes.indexOf(h)]
      return {
        source: row.id,
        hash: h,
        label: unique.indexOf(h) >= 4 ? '法弥拉早期形象' : unique.indexOf(h) === 1 ? '塔利娅' : '游戏角色参考'
      }
    })
    const digest = sha(JSON.stringify({ target, plan }))
    console.log(
      target,
      plan.map((p) => [p.label, p.hash.slice(0, 12)]),
      '计划摘要',
      digest
    )
    if (!process.argv.includes('--apply')) return
    if (process.env.FAMILA_APPROVED_MEMORY_PLAN !== digest) throw Error('必须单独确认对应环境的完整计划摘要')
    const media = new MediaStore(db, join(root, 'yz'), true, true)
    const assets = new MemoryAssets(db, media, join(root, 'memories', 'yz'), true)
    const all = await db.all(
      "SELECT kind,id,title,aliases,summary FROM famila_cognition WHERE latest=1 AND state='当前'"
    )
    const find = (kind, pattern) => {
      const matches = all.filter((r) => r.kind === kind && pattern.test([r.title, r.aliases, r.summary].join(' ')))
      if (matches.length !== 1) throw Error('请先核实唯一对应档案：' + kind)
      return matches[0].id
    }
    const project = find('项目', /2\.5D|搜打撤/i),
      person = find('人物', /塔利娅|Talia/i),
      early = find('成长', /形象|模样|外貌/)
    const files = []
    for (const p of plan) {
      const file = await assets.prepare(p.source, p.label, false)
      if (file.sha !== p.hash) throw Error('图片内容有变化，停止')
      files.push(file)
    }
    await assets.transaction(async (q, created) => {
      for (const [i, file] of files.entries()) {
        const id = await assets.persist(q, file, created)
        await assets.link(q, i >= 4 ? early : project, id, i >= 4 ? 'early_design' : 'reference')
        if (i === 1) await assets.link(q, person, id, 'primary')
      }
    })
    await assets.verify()
    console.log('已校验七张独立永久参考图。')
  } finally {
    await db.close()
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
