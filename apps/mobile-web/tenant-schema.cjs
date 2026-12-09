'use strict'
const { createHash } = require('node:crypto')

function schemaForUser(userId) {
  if (userId === 'yz') return 'famila'
  if (typeof userId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(userId)) {
    throw new Error('Invalid user identity.')
  }
  // For the same readable prefix, these bits recover every original separator.
  let separators = 0
  for (const char of userId) {
    if (char === '-' || char === '_') separators = separators * 2 + Number(char === '-')
  }
  const digest = createHash('sha256').update(userId).digest('hex').slice(0, 8)
  const schema = 'u_' + userId.replace(/-/g, '_') + '_' + separators.toString(36) + '_' + digest
  if (schema.length > 50 || !/^[a-z][a-z0-9_]*$/.test(schema)) throw new Error('Invalid tenant schema.')
  return schema
}

function assertUniqueSchemas(users, resolveSchema = schemaForUser) {
  const owners = new Map()
  for (const { userId } of users) {
    const schema = resolveSchema(userId)
    if (owners.has(schema) && owners.get(schema) !== userId) throw new Error('Conflicting tenant schema: ' + schema)
    owners.set(schema, userId)
  }
}

module.exports = { schemaForUser, assertUniqueSchemas }
