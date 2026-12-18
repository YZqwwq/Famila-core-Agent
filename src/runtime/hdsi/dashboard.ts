import type { HdsiDatabase } from './hdsiDatabase'

const hour = 3600000
const day = 24 * hour
const midnight = (t: number) => Math.floor((t + 8 * hour) / day) * day - 8 * hour
const dateKey = (t: number) => new Date(t + 8 * hour).toISOString().slice(0, 10)

function median(values: number[]) {
  if (!values.length) return null
  const sorted = values.slice().sort((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
}

// Only read the resolved runtime's connection. No chat text, prompts or document bodies leave this query.
export async function dashboardMetrics(
  db: HdsiDatabase,
  memoryEnabled: boolean,
  dailyCny?: number,
  now = Date.now()
) {
  const today = midnight(now)
  const week = today - 6 * day
  // A receipt-only batch can point to an old user message. It is a turn only if the anchor belongs to this batch.
  const turns = await db.all(
    `SELECT b.created, MIN(o.created) AS sent
    FROM event_batches b JOIN inbox i ON i.id=b.anchor_id AND i.batch_id=b.id AND i.kind='user_message'
    LEFT JOIN outbox o ON o.batch_id=b.id
    WHERE b.status='completed' AND b.created BETWEEN ? AND ?
    GROUP BY b.id,b.created ORDER BY b.created`,
    week,
    now
  )
  const [latest] = await db.all(`SELECT created,status FROM inbox WHERE kind='user_message'
    AND status NOT IN ('dismissed','superseded') ORDER BY rowid DESC LIMIT 1`)
  const memories = memoryEnabled
    ? await db.all(
        `SELECT c.updated, first_version.updated AS initial
    FROM famila_cognition c JOIN famila_cognition first_version ON first_version.id=c.id AND first_version.version=1
    WHERE c.latest=1 AND c.state IN ('当前','有争议') AND c.kind<>'关系' AND c.updated BETWEEN ? AND ?`,
        week,
        now
      )
    : null
  const usage =
    dailyCny === undefined
      ? null
      : await db.all(
          `SELECT CAST(FLOOR(created/3600000.0) AS BIGINT) AS bin,
    scope, SUM(charged_micro) AS charged FROM famila_usage WHERE day_key BETWEEN ? AND ? AND created<=?
    GROUP BY bin,scope`,
          dateKey(week),
          dateKey(today),
          now
        )
  const documents = await db.all(`SELECT id,title,char_count AS "charCount",created FROM chat_documents
    WHERE status='delivered' ORDER BY created DESC LIMIT 12`)

  function period(start: number, step: number, length: number) {
    const talk = Array<number>(length).fill(0)
    const samples = Array.from({ length }, () => [] as number[])
    let lastReply: number | null = null
    for (const turn of turns) {
      if (turn.created < start) continue
      const index = Math.floor((turn.created - start) / step)
      talk[index]++
      if (turn.sent != null && turn.sent >= turn.created) {
        samples[index].push(turn.sent - turn.created)
        lastReply = turn.sent
      }
    }
    const replies = samples.flat()
    const changed = memories?.filter((m) => m.updated >= start)
    const added = changed?.filter((m) => m.initial >= start).length ?? 0
    const cost = Array<number>(length).fill(0)
    const scopes: Record<string, number> = Object.create(null)
    for (const item of usage ?? []) {
      const index = Math.floor((Number(item.bin) * hour - start) / step)
      if (index < 0 || index >= length) continue
      cost[index] += Number(item.charged)
      scopes[item.scope] = (scopes[item.scope] ?? 0) + Number(item.charged)
    }
    return {
      start,
      talk,
      lastReply,
      latency: step === day ? samples.map(median) : replies,
      medianMs: median(replies),
      memory: changed ? { added, updated: changed.length - added } : null,
      ...(usage ? { cost, scopes } : {})
    }
  }
  return {
    at: now,
    today: period(today, hour, Math.floor((now - today) / hour) + 1),
    week: period(week, day, 7),
    ...(dailyCny === undefined ? {} : { budgetMicro: Math.round(dailyCny * 1000000) }),
    failedAt: latest?.status === 'failed' ? latest.created : null,
    documents
  }
}
export type DashboardMetrics = Awaited<ReturnType<typeof dashboardMetrics>>
