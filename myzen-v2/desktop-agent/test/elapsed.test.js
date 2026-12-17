const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { dayStartMs, nextMidnightMs, buildClock, workingTime } = require('../src/elapsed')
const { makeCore, makeClock, run } = require('./helpers')

const TZ = 'Asia/Kolkata'
const ist = (s) => Date.parse(`${s}+05:30`)
const MIN = 60000, HOUR = 3600000
const clockOf = (punches, breaks = [], now) => buildClock(punches.map(([type, at]) => ({ type, time: ist(at) })), breaks.map(([a, b]) => ({ start: ist(a), end: b ? ist(b) : null })), TZ, now)

test('day start is 00:00 in the agent timezone, independent of the machine zone', () => {
  assert.equal(dayStartMs(ist('2026-10-29T13:07:41.250'), TZ), ist('2026-10-29T00:00:00'))
  assert.equal(dayStartMs(ist('2026-10-29T00:00:00'), TZ), ist('2026-10-29T00:00:00'))
  assert.equal(dayStartMs(ist('2026-10-29T23:59:59.999'), TZ), ist('2026-10-29T00:00:00'))
})

test('elapsed = now - punch-in, derived from timestamps only (same input, same answer, no hidden counter)', () => {
  const now = ist('2026-10-29T10:30:00')
  const c = clockOf([['in', '2026-10-29T09:00:00']], [], now)
  const a = workingTime(c, now)
  assert.deepEqual([a.workedMs, a.breakMs, a.punchedIn, a.staleSince], [90 * MIN, 0, true, null])
  assert.deepEqual(workingTime(c, now), a, 'pure: asking twice changes nothing')
  assert.equal(workingTime(c, now + 5000).workedMs, 90 * MIN + 5000)
})

test('a break in the middle is subtracted and counted in "All breaks duration"; an open break keeps growing', () => {
  const closed = clockOf([['in', '2026-10-29T09:00:00']], [['2026-10-29T10:00:00', '2026-10-29T10:15:00']], ist('2026-10-29T11:00:00'))
  let w = workingTime(closed, ist('2026-10-29T11:00:00'))
  assert.deepEqual([w.workedMs, w.breakMs], [105 * MIN, 15 * MIN])
  const open = clockOf([['in', '2026-10-29T09:00:00']], [['2026-10-29T10:00:00', null]], ist('2026-10-29T10:20:00'))
  w = workingTime(open, ist('2026-10-29T10:20:00'))
  assert.deepEqual([w.workedMs, w.breakMs], [60 * MIN, 20 * MIN], 'the work counter is frozen while on break')
  w = workingTime(open, ist('2026-10-29T10:50:00'))
  assert.deepEqual([w.workedMs, w.breakMs], [60 * MIN, 50 * MIN])
  const two = clockOf([['in', '2026-10-29T09:00:00'], ['out', '2026-10-29T13:00:00'], ['in', '2026-10-29T14:00:00']], [['2026-10-29T10:00:00', '2026-10-29T10:10:00'], ['2026-10-29T11:00:00', '2026-10-29T11:20:00']], ist('2026-10-29T15:00:00'))
  w = workingTime(two, ist('2026-10-29T15:00:00'))
  assert.deepEqual([w.workedMs, w.breakMs], [(240 + 60 - 30) * MIN, 30 * MIN], 'punch out and back in, two breaks')
})

test('laptop sleep: the wall clock decides, so a 3 hour gap with no ticks is counted', () => {
  const t0 = ist('2026-10-29T09:00:00')
  const c = clockOf([['in', '2026-10-29T09:00:00']], [], t0)
  assert.equal(workingTime(c, t0 + 10 * MIN).workedMs, 10 * MIN)
  assert.equal(workingTime(c, t0 + 10 * MIN + 3 * HOUR).workedMs, 3 * HOUR + 10 * MIN, 'nothing ran in between, the number is still right')
})

test('midnight crossing: still punched in from yesterday shows today\'s time since 00:00 and flags it, never 0', () => {
  const c = clockOf([['in', '2026-10-28T22:00:00']], [], ist('2026-10-29T01:00:00'))
  let w = workingTime(c, ist('2026-10-29T01:00:00'))
  assert.equal(w.workedMs, HOUR, 'one hour since 00:00')
  assert.equal(w.staleSince, ist('2026-10-28T22:00:00'))
  assert.equal(w.openSince, ist('2026-10-28T22:00:00'))
  w = workingTime(c, ist('2026-10-29T09:30:00'))
  assert.equal(w.workedMs, 9.5 * HOUR)
  // the window stays open across midnight: before 00:00 it counts the evening, after it restarts from 00:00 (not from 0 of nothing)
  const before = workingTime(c, ist('2026-10-28T23:30:00'))
  assert.equal(before.workedMs, 90 * MIN); assert.equal(before.staleSince, null)
  // a closed overnight shift is split at midnight; breaks are clipped too
  const night = clockOf([['in', '2026-10-28T22:00:00'], ['out', '2026-10-29T01:30:00']], [['2026-10-28T23:50:00', '2026-10-29T00:20:00']], ist('2026-10-29T02:00:00'))
  w = workingTime(night, ist('2026-10-29T02:00:00'))
  assert.deepEqual([w.workedMs, w.breakMs, w.punchedIn], [70 * MIN, 20 * MIN, false], '00:00-01:30 punched in minus the 20 break minutes after midnight')
  const yesterdayOnly = workingTime(clockOf([['in', '2026-10-28T09:00:00'], ['out', '2026-10-28T18:00:00']], [], ist('2026-10-29T08:00:00')), ist('2026-10-29T08:00:00'))
  assert.deepEqual([yesterdayOnly.workedMs, yesterdayOnly.punchedIn], [0, false], 'a finished earlier day is not today')
})

test('odd data does not break the counter: duplicate punches, a stray punch-out, a break outside the session', () => {
  const now = ist('2026-10-29T12:00:00')
  const c = clockOf([['out', '2026-10-29T08:00:00'], ['in', '2026-10-29T09:00:00'], ['in', '2026-10-29T09:05:00']], [['2026-10-29T07:00:00', '2026-10-29T07:30:00']], now)
  const w = workingTime(c, now)
  assert.equal(w.workedMs, 3 * HOUR, 'the first punch-in wins')
  assert.equal(w.breakMs, 0, 'a break while punched out counts as neither work nor break time')
  assert.deepEqual(workingTime(null, now), { workedMs: 0, breakMs: 0, punchedIn: false, openSince: null, staleSince: null })
  const orphan = clockOf([['in', '2026-10-29T09:00:00'], ['out', '2026-10-29T10:00:00']], [['2026-10-29T09:50:00', null]], now)
  assert.deepEqual(orphan.breaks, [[ist('2026-10-29T09:50:00'), ist('2026-10-29T10:00:00')]], 'an open break stops at the punch-out of its session')
})

test('day boundaries: next local midnight, also exactly at 00:00 and just before it', () => {
  assert.equal(nextMidnightMs(ist('2026-12-03T23:59:59.900'), TZ), ist('2026-12-04T00:00:00'))
  assert.equal(nextMidnightMs(ist('2026-12-04T00:00:00'), TZ), ist('2026-12-05T00:00:00'))
  assert.equal(nextMidnightMs(ist('2026-12-04T13:47:04'), TZ), ist('2026-12-05T00:00:00'))
})

test('running across midnight: the counter restarts at 00:00 on its own, yesterday keeps its part', () => {
  const c = clockOf([['in', '2026-12-03T22:00:00']], [['2026-12-03T23:00:00', '2026-12-03T23:30:00']], ist('2026-12-04T02:00:00'))
  const at = (t) => workingTime(c, ist(t))
  assert.equal(at('2026-12-03T23:59:59').workedMs, 90 * MIN - 1000, '22:00-23:59:59 minus the 30 min break')
  assert.equal(at('2026-12-04T00:00:01').workedMs, 1000, 'one second into the new day')
  assert.equal(at('2026-12-04T00:00:01').breakMs, 0, 'yesterday\'s break is not in today\'s total')
  assert.equal(at('2026-12-04T01:30:00').workedMs, 90 * MIN)
  // yesterday as seen from today: 22:00-24:00 minus the 30 minute break
  const y = workingTime(c, ist('2026-12-04T01:30:00'), ist('2026-12-03T12:00:00'))
  assert.deepEqual([y.workedMs, y.breakMs], [90 * MIN, 30 * MIN])
  assert.equal(at('2026-12-04T00:00:01').staleSince, ist('2026-12-03T22:00:00'), 'open punch older than today is flagged')
})

test('punched out across midnight: today shows today\'s part, a fresh day shows 0h 0m 0s', () => {
  const c = clockOf([['in', '2026-12-03T22:00:00'], ['out', '2026-12-04T01:30:00']], [], ist('2026-12-04T13:47:04'))
  const w = workingTime(c, ist('2026-12-04T13:47:04'))
  assert.deepEqual([w.workedMs, w.breakMs, w.punchedIn, w.staleSince], [90 * MIN, 0, false, null], 'punched out at 13:47: still today\'s total, no carried time')
  const next = workingTime(c, ist('2026-12-05T00:00:00'))
  assert.deepEqual([next.workedMs, next.breakMs], [0, 0], 'the day after: fresh')
  const all = clockOf([['in', '2026-12-03T09:00:00'], ['out', '2026-12-03T18:00:00']], [['2026-12-03T13:00:00', '2026-12-03T14:00:00']], ist('2026-12-04T00:00:00'))
  assert.deepEqual([workingTime(all, ist('2026-12-04T00:00:00')).workedMs, workingTime(all, ist('2026-12-04T00:00:00')).breakMs], [0, 0], 'first moment of 4 Dec')
  assert.deepEqual([workingTime(all, ist('2026-12-04T00:00:00'), ist('2026-12-03T10:00:00')).workedMs], [8 * HOUR], 'and 3 Dec keeps its day')
})

test('an open punch from several days ago is credited to its first day and today, not to every day in between', () => {
  const now = ist('2026-12-04T10:00:00')
  const c = buildClock([{ type: 'in', time: ist('2026-12-01T20:00:00') }], [], TZ, now, Infinity)
  assert.equal(workingTime(c, now).workedMs, 10 * HOUR)
  assert.equal(workingTime(c, now).staleSince, ist('2026-12-01T20:00:00'))
  assert.equal(workingTime(c, now, ist('2026-12-01T12:00:00')).workedMs, 4 * HOUR)
  assert.equal(workingTime(c, now, ist('2026-12-02T12:00:00')).workedMs, 0)
  assert.equal(workingTime(c, now, ist('2026-12-03T12:00:00')).workedMs, 0)
  // punched in again on a later day without ever punching out: the old segment ends at its own midnight
  const again = buildClock([{ type: 'in', time: ist('2026-12-01T20:00:00') }, { type: 'in', time: ist('2026-12-03T09:00:00') }], [], TZ, now, Infinity)
  assert.equal(workingTime(again, now, ist('2026-12-01T12:00:00')).workedMs, 4 * HOUR)
  assert.equal(workingTime(again, now).workedMs, 10 * HOUR)
  assert.equal(workingTime(again, now).staleSince, ist('2026-12-03T09:00:00'))
})

test('reload / agent restart mid-session: the persisted store gives the same numbers, including an open break', async () => {
  const now = makeClock('2026-10-29T04:00:00Z') // 09:30 IST
  const a = makeCore({ now })
  await a.core.login('deena.s@barm.in', 'x')
  a.core.punch('in')
  await run(a.core, now, 20 * MIN)
  a.core.startBreak()
  now.advance(7 * MIN)
  a.core.store.save()
  const before = a.core.state()
  assert.deepEqual([before.totals.workedMs, before.totals.breakMs], [20 * MIN, 7 * MIN])
  assert.equal(before.onBreak, true)

  // "restart": a brand new agent process reading the same data directory, 4 minutes later (window closed meanwhile)
  now.advance(4 * MIN)
  const b = makeCore({ dir: a.dir, now })
  const after = b.core.state()
  assert.deepEqual([after.totals.workedMs, after.totals.breakMs], [20 * MIN, 11 * MIN], 'work frozen at 20 min, the open break kept running')
  const w = workingTime(after.clock, now())
  assert.deepEqual([w.workedMs, w.breakMs], [after.totals.workedMs, after.totals.breakMs], 'the window derives the same numbers from the clock data')
  b.core.endBreak()
  now.advance(5 * MIN)
  assert.deepEqual([b.core.state().totals.workedMs, b.core.state().totals.breakMs], [25 * MIN, 11 * MIN])
  b.core.punch('out')
  now.advance(60 * MIN)
  const c = makeCore({ dir: a.dir, now })
  assert.equal(c.core.state().totals.workedMs, 25 * MIN, 'punched out: the day total stays, it does not reset')
  assert.equal(c.core.state().clock.work.length, 1)
})

test('still punched in from an earlier day: the agent state flags it and shows today\'s time instead of 0', async () => {
  const now = makeClock('2026-10-28T16:30:00Z') // 22:00 IST
  const a = makeCore({ now })
  await a.core.login('deena.s@barm.in', 'x')
  a.core.punch('in')
  a.core.store.save()
  now.advance(3 * HOUR) // 01:00 IST next day, agent was restarted
  const b = makeCore({ dir: a.dir, now })
  const s = b.core.state()
  assert.equal(s.stale, true)
  assert.equal(s.totals.workedMs, HOUR)
  assert.equal(workingTime(s.clock, now()).staleSince, ist('2026-10-28T22:00:00'))
})

test('the window runs the same code: elapsed.js evaluated as a browser script exposes Elapsed', () => {
  const sandbox = { window: {}, Intl }
  vm.createContext(sandbox)
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'elapsed.js'), 'utf8'), sandbox)
  const now = ist('2026-10-29T10:30:00')
  const r = sandbox.window.Elapsed.workingTime(clockOf([['in', '2026-10-29T09:00:00']], [], now), now)
  assert.equal(r.workedMs, 90 * MIN)
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'index.html'), 'utf8')
  assert.ok(html.includes('<!--ELAPSED-->'), 'the page has the slot the server fills with elapsed.js')
  assert.ok(!/base\.workedMs|st\.tracking\) w \+=/.test(html), 'no in-memory incrementing counter is left in the window')
})
