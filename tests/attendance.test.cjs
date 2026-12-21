const assert = require('node:assert/strict')
const { test } = require('node:test')
const { HdsiDatabase } = require('../dist/runtime/hdsi/hdsiDatabase')
const {
  AttendanceStore,
  attendanceDayKey,
  defaultDayTypeForKey,
  computeDurations
} = require('../dist/runtime/hdsi/attendance')
const { createFamilaServer } = require('../dist/server')
const { mobileServer } = require('../apps/mobile-web/server.cjs')

test('attendance day cutoff (04:00 BJ), workday 17:45 overtime, and weekend full overtime', () => {
  // 2026-12-21 is Monday; 01:30 on Dec 22 belongs to Dec 21 attendance day
  const lateNight = Date.parse('2026-12-22T01:30:00+08:00')
  assert.equal(attendanceDayKey(lateNight, 4), '2026-12-21')
  assert.equal(attendanceDayKey(Date.parse('2026-12-22T04:01:00+08:00'), 4), '2026-12-22')

  assert.equal(defaultDayTypeForKey('2026-12-21'), 'workday')
  assert.equal(defaultDayTypeForKey('2026-12-19'), 'overtime_day') // Saturday
  assert.equal(defaultDayTypeForKey('2026-12-20'), 'overtime_day') // Sunday

  const cfg = { overtimeStartMinute: 17 * 60 + 45, weekendDeductMinutes: 0 }
  // Leave before 17:45 -> 0 overtime
  assert.deepEqual(
    computeDurations(
      '2026-12-21',
      'workday',
      Date.parse('2026-12-21T09:18:00+08:00'),
      Date.parse('2026-12-21T17:40:00+08:00'),
      cfg
    ),
    { workMinutes: 502, overtimeMinutes: 0 }
  )
  // Leave at 20:32 -> 167 min overtime (2h47m)
  assert.deepEqual(
    computeDurations(
      '2026-12-21',
      'workday',
      Date.parse('2026-12-21T09:18:00+08:00'),
      Date.parse('2026-12-21T20:32:00+08:00'),
      cfg
    ),
    { workMinutes: 674, overtimeMinutes: 167 }
  )
  // Cross-midnight leave at 01:30 next day -> 17:45 to 01:30 = 465 min overtime (7h45m)
  assert.deepEqual(
    computeDurations(
      '2026-12-21',
      'workday',
      Date.parse('2026-12-21T09:30:00+08:00'),
      lateNight,
      cfg
    ),
    { workMinutes: 960, overtimeMinutes: 465 }
  )
  // Saturday 10:00 to 15:30 -> full 330 min overtime
  assert.deepEqual(
    computeDurations(
      '2026-12-19',
      'overtime_day',
      Date.parse('2026-12-19T10:00:00+08:00'),
      Date.parse('2026-12-19T15:30:00+08:00'),
      cfg
    ),
    { workMinutes: 330, overtimeMinutes: 330 }
  )
})

test('40-minute leave debounce ignores dinner break, settles real departure with wallet calibration, and supports override', async (t) => {
  const db = HdsiDatabase.sqlite(':memory:')
  t.after(() => db.close())
  let clock = Date.parse('2026-12-21T09:19:40+08:00')
  const store = new AttendanceStore(db, true, () => clock)
  await store.initialize()
  assert.equal(store.getConfig().leaveDebounceMinutes, 40)

  // Arrival at 09:19:40 calibrated to 09:18:12 by wallet launch
  const enterAt = Date.parse('2026-12-21T09:18:12+08:00')
  const r1 = await store.recordEvent({
    id: 'evt-enter-1',
    kind: 'enter',
    source: 'wifi+wallet',
    eventAt: enterAt,
    rawAt: clock,
    calibratedAt: enterAt
  })
  assert.equal(r1.duplicate, false)
  assert.equal(r1.day.presenceState, 'at_office')
  assert.equal(r1.day.clockIn, enterAt)
  assert.equal(r1.day.clockInSource, 'wifi+wallet')

  // Duplicate idempotency check
  const dup = await store.recordEvent({ id: 'evt-enter-1', kind: 'enter', source: 'wifi+wallet', eventAt: enterAt })
  assert.equal(dup.duplicate, true)

  // Step out for dinner at 18:10 -> enters leaving state (not settled yet)
  clock = Date.parse('2026-12-21T18:10:00+08:00')
  const dinnerOut = await store.recordEvent({ kind: 'leave', source: 'wifi', eventAt: clock })
  assert.equal(dinnerOut.day.presenceState, 'leaving')
  assert.equal(dinnerOut.day.clockOut, null)

  // Return 35 minutes later (18:45 < 40m debounce) -> cancels pending leave, stays at_office!
  clock = Date.parse('2026-12-21T18:45:00+08:00')
  const dinnerBack = await store.recordEvent({ kind: 'enter', source: 'wifi', eventAt: clock })
  assert.equal(dinnerBack.day.presenceState, 'at_office')
  assert.equal(dinnerBack.day.pendingLeaveAt, null)
  assert.equal(dinnerBack.day.clockIn, enterAt) // earliest arrival preserved!

  // Real departure at 20:32:08 (wallet calibrated)
  clock = Date.parse('2026-12-21T20:33:15+08:00')
  const leaveCal = Date.parse('2026-12-21T20:32:08+08:00')
  await store.recordEvent({
    kind: 'leave',
    source: 'geofence+wallet',
    eventAt: leaveCal,
    rawAt: clock,
    calibratedAt: leaveCal
  })

  // 30 minutes later (21:02) -> still leaving (under 40m debounce)
  clock = Date.parse('2026-12-21T21:02:00+08:00')
  let ov = await store.overview(10)
  assert.equal(ov.today.presenceState, 'leaving')
  assert.equal(ov.today.clockOut, null)

  // 41 minutes after departure (21:13:08) -> settled!
  clock = Date.parse('2026-12-21T21:13:08+08:00')
  ov = await store.overview(10)
  assert.equal(ov.today.presenceState, 'left')
  assert.equal(ov.today.clockOut, leaveCal)
  assert.equal(ov.today.clockOutSource, 'geofence+wallet')
  assert.equal(ov.today.overtimeMinutes, 167) // 17:45 -> 20:32
  assert.equal(ov.weekOvertimeMinutes, 167)

  // Lightweight Famila context line works when shareWithFamila=true and hides when false
  const line = await store.contextLine()
  assert.match(line, /09:18.*20:32.*已下班/)
  await store.updateConfig({ shareWithFamila: false })
  assert.equal(await store.contextLine(), undefined)

  // Override Monday as statutory holiday (overtime_day) -> full duration becomes overtime
  const updated = await store.updateDay('2026-12-21', { dayTypeOverride: 'overtime_day' })
  assert.equal(updated.effectiveDayType, 'overtime_day')
  assert.equal(updated.overtimeMinutes, updated.workMinutes)
})

test('attendance HTTP routes strictly isolate owner and reject testers and unauthenticated requests', async (t) => {
  const db = HdsiDatabase.sqlite(':memory:')
  t.after(() => db.close())
  const attendance = new AttendanceStore(db, true)
  await attendance.initialize()
  const core = createFamilaServer({
    getStatus: () => ({ accepting: true }),
    drain: async () => {},
    close: async () => {},
    attendance,
    resolveRuntime: async (identity) =>
      identity.role === 'owner'
        ? { getStatus: () => ({ accepting: true }), drain: async () => {}, close: async () => {}, attendance }
        : { getStatus: () => ({ accepting: true }), drain: async () => {}, close: async () => {} }
  })
  const agentUrl = await core.listen({ host: '127.0.0.1', port: 0 })
  const origin = 'https://attendance.test'
  const identities = [
    { userId: 'yz', role: 'owner', code: 'owner-secret-code' },
    { userId: 'tester-01', role: 'tester', code: 'tester-secret-code' }
  ]
  const mobile = mobileServer({ origin, agentUrl, agentToken: 'fixture', identities })
  t.after(async () => {
    await mobile.close()
    await core.close()
  })

  // Unauthenticated rejected
  assert.equal((await mobile.inject('/api/attendance')).statusCode, 401)
  assert.equal((await mobile.inject('/attendance.js')).statusCode, 401)

  // Tester rejected with 403 on all attendance endpoints
  const testerSession = await mobile.inject({
    method: 'POST',
    url: '/session',
    headers: { origin },
    payload: { password: 'tester-secret-code' }
  })
  const testerCookie = testerSession.headers['set-cookie'].split(';')[0]
  assert.equal((await mobile.inject({ url: '/api/attendance', headers: { cookie: testerCookie } })).statusCode, 403)
  assert.equal(
    (
      await mobile.inject({
        url: '/api/attendance/event',
        method: 'POST',
        headers: { cookie: testerCookie, origin },
        payload: { kind: 'manual_in' }
      })
    ).statusCode,
    403
  )

  // Owner succeeds end-to-end
  const ownerSession = await mobile.inject({
    method: 'POST',
    url: '/session',
    headers: { origin },
    payload: { password: 'owner-secret-code' }
  })
  const ownerCookie = ownerSession.headers['set-cookie'].split(';')[0]
  const cfgRes = await mobile.inject({
    url: '/api/attendance/config',
    method: 'POST',
    headers: { cookie: ownerCookie, origin },
    payload: { enabled: true, officeWifiSsids: ['Corp-5G'], leaveDebounceMinutes: 40 }
  })
  assert.equal(cfgRes.statusCode, 200)
  assert.deepEqual(cfgRes.json().officeWifiSsids, ['Corp-5G'])

  const evtRes = await mobile.inject({
    url: '/api/attendance/event',
    method: 'POST',
    headers: { cookie: ownerCookie, origin },
    payload: { kind: 'manual_in', eventAt: Date.now() - 60000 }
  })
  assert.equal(evtRes.statusCode, 200)
  assert.equal(evtRes.json().day.presenceState, 'at_office')

  const ovRes = await mobile.inject({ url: '/api/attendance', headers: { cookie: ownerCookie } })
  assert.equal(ovRes.statusCode, 200)
  assert.equal(ovRes.json().today.presenceState, 'at_office')
})
