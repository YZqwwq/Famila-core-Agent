#!/usr/bin/env node
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomBytes } = require('node:crypto')

const sha256 = value => createHash('sha256').update(value).digest('hex')
const { assertUniqueSchemas } = require('../src/runtime/hdsi/tenant-schema.cjs')
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function generateCode(prefix) {
  const bytes = randomBytes(12)
  const chars = Array.from(bytes, b => alphabet[b % alphabet.length]).join('')
  return `${prefix}-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`
}

function main() {
  const args = process.argv.slice(2)
  const cmd = args[0] || 'init'
  const file = args[1] || process.env.FAMILA_MOBILE_IDENTITIES_FILE || '/etc/famila-mobile/identities.json'

  if (cmd === 'init') {
    const testerCount = Math.max(1, Math.min(30, Number(args[2] || 5)))
    const ownerCode = generateCode('FML-YZ')
    const users = [{
      userId: 'yz',
      role: 'owner',
      label: 'YZ（主人）',
      codeHash: sha256(ownerCode),
      createdAt: new Date().toISOString()
    }]
    const printed = [{ userId: 'yz', role: 'owner', label: 'YZ（主人）', code: ownerCode }]
    for (let i = 1; i <= testerCount; i++) {
      const num = String(i).padStart(2, '0')
      const userId = `tester-${num}`
      const label = `测试用户 ${num}`
      const code = generateCode(`FML-T${num}`)
      users.push({ userId, role: 'tester', label, codeHash: sha256(code), createdAt: new Date().toISOString() })
      printed.push({ userId, role: 'tester', label, code })
    }
    assertUniqueSchemas(users)
    const payload = {
      version: 1,
      updatedAt: new Date().toISOString(),
      sessionSecret: randomBytes(32).toString('hex'),
      users
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
    console.log(JSON.stringify({ file, generated: printed }, null, 2))
    return
  }

  if (cmd === 'add-tester') {
    const numRaw = args[2]
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const existingNums = data.users
      .map(u => /^tester-(\d+)$/.exec(u.userId))
      .filter(Boolean)
      .map(m => Number(m[1]))
    const nextNum = numRaw ? Number(numRaw) : (existingNums.length ? Math.max(...existingNums) + 1 : 1)
    const num = String(nextNum).padStart(2, '0')
    const userId = `tester-${num}`
    const label = args[3] || `测试用户 ${num}`
    const code = generateCode(`FML-T${num}`)
    data.users = data.users.filter(u => u.userId !== userId)
    data.users.push({ userId, role: 'tester', label, codeHash: sha256(code), createdAt: new Date().toISOString() })
    assertUniqueSchemas(data.users)
    data.updatedAt = new Date().toISOString()
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
    console.log(JSON.stringify({ file, added: { userId, role: 'tester', label, code } }, null, 2))
    return
  }

  console.error('Usage: manage-mobile-identities.cjs init <file> [testerCount] | add-tester <file> [num] [label]')
  process.exit(1)
}

main()
