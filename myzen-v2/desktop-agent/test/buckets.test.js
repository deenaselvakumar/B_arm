const test = require('node:test')
const assert = require('node:assert/strict')
const { scoreBucket, summarize, emptyBucket, addToBucket, bucketStart, toPayload, scoringFromConfig, DEFAULT_SCORING, BUCKET_MS } = require('../src/buckets')
const vectors = require('../../tests/score-vectors.json')
const { makeCore, run } = require('./helpers')

const MIN = 60000

test('scoring: shared vectors (the portal checks the same file)', () => {
  for (const v of vectors.vectors) {
    const r = scoreBucket({ ...v.bucket, start: 0 }, v.config)
    assert.equal(r.score, v.expected.score, v.name)
    assert.equal(r.idleBucket, v.expected.idleBucket, v.name)
  }
  const sum = summarize(vectors.day.scores.map((s, i) => ({ start: i, appMs: {}, keys: 100, mouse: 20, inputTracked: true, activeMs: vectors.day.trackedSeconds[i] * 1000, idleMs: 0, prodMs: s === 100 ? 300000 : s === 50 ? 0 : 0, neutMs: s === 50 ? 300000 : 0, unprodMs: s === 0 ? 300000 : 0 })))
  assert.equal(sum.pct, vectors.day.expectedPct)
})

test('an idle bucket is reported as idle, with no productive credit and app "Idle"', () => {
  const b = emptyBucket(0)
  addToBucket(b, { ms: 300000, app: 'Visual Studio Code', category: 'productive', input: { keys: 0, clicks: 0, scroll: 0, moveSecs: 0 } })
  const p = toPayload(b)
  assert.equal(p.score, 0)
  assert.equal(p.idle_seconds, 300); assert.equal(p.active_seconds, 0); assert.equal(p.productive_seconds, 0)
  assert.deepEqual(p.app_seconds, { Idle: 300 })
})

test('daily percentage is the time-weighted average, so a short bucket counts for less', () => {
  const mk = (start, prodMs, tracked) => ({ ...emptyBucket(start), activeMs: tracked, prodMs, keys: 500, mouse: 50 })
  const s = summarize([mk(0, 300000, 300000), mk(1, 0, 100000)])
  assert.equal(s.pct, 75)
})

test('bucket boundaries: a tick that straddles two buckets is split by time and input goes to the newer one', async () => {
  const clock = (() => { let t = Date.parse('2026-10-29T04:04:00Z'); const f = () => t; f.advance = (ms) => { t += ms }; return f })()
  const { core, source, now } = makeCore({ now: clock })
  await core.login('chandru.p@barm.in', 'x')
  core.punch('in')
  core.store.session.rules = [{ type: 'app', pattern: 'visual studio code', category: 'productive' }]
  source.getInput = () => ({ keys: 5, clicks: 1, scroll: 0, moveSecs: 1 })
  await core.monitor.tick() // dt = 0: starts the clock
  await run(core, now, 2 * MIN) // 04:04:00 -> 04:06:00, crossing the 04:05 boundary
  const b = core.store.bucketsForDay('2026-10-29')
  assert.equal(b.length, 2)
  assert.equal(b[0].start, Date.parse('2026-10-29T04:00:00Z'))
  assert.equal(b[1].start, Date.parse('2026-10-29T04:05:00Z'))
  assert.equal(b[0].activeMs, 60000, 'one minute before the boundary')
  assert.equal(b[1].activeMs, 60000, 'one minute after it')
  assert.ok(b[0].keys > 0 && b[1].keys > 0)
})

test('monitor: keys, mouse and category seconds accumulate per bucket; a break pauses and does not leak input', async () => {
  const { core, source, now } = makeCore()
  await core.login('deena.s@barm.in', 'x')
  core.store.session.rules = [
    { type: 'app', pattern: 'Visual Studio Code', category: 'productive' },
    { type: 'app', pattern: 'explorer.exe', category: 'unproductive' },
  ]
  let pendingKeys = 0
  source.getInput = () => { const k = pendingKeys; pendingKeys = 0; return { keys: k, clicks: 0, scroll: 0, moveSecs: k ? 1 : 0 } }
  core.punch('in')
  await core.monitor.tick()
  // 4 minutes in VS Code typing, 1 minute in Explorer typing
  for (let i = 0; i < 48; i++) { pendingKeys = 20; await run(core, now, 5000) }
  source.win = { app: 'Windows Explorer', exe: 'explorer.exe', title: 'Downloads', url: null }
  for (let i = 0; i < 12; i++) { pendingKeys = 20; await run(core, now, 5000) }
  core.startBreak()
  pendingKeys = 999 // typed on break: must not be credited
  await run(core, now, 30000)
  core.endBreak()
  await run(core, now, 5000)
  const buckets = core.store.bucketsForDay(core.store.dayOf(now()))
  const keys = buckets.reduce((a, b) => a + b.keys, 0)
  assert.ok(keys >= 48 * 20 + 12 * 20 - 40 && keys < 48 * 20 + 12 * 20 + 100, `keys ${keys}`)
  const prod = buckets.reduce((a, b) => a + b.prodMs, 0), unprod = buckets.reduce((a, b) => a + b.unprodMs, 0)
  assert.ok(Math.abs(prod - 4 * MIN) < 15000, `productive ${prod / 1000}s`)
  assert.ok(Math.abs(unprod - 1 * MIN) < 15000, `unproductive ${unprod / 1000}s`)
  const stats = core.monitor.getStats()
  assert.equal(stats.scored, true)
  assert.ok(stats.pct > 50 && stats.pct < 90, `pct ${stats.pct}`)
  assert.ok(stats.keystrokes >= 48 * 20)
  assert.equal(stats.mouseEvents > 0, true)
  assert.ok(buckets.every((b) => !('title' in b) && JSON.stringify(b).indexOf('Downloads') === -1), 'window titles are never stored in buckets')
})

test('sync: closed buckets queue and sync, the open bucket is sent but never blocks logout; a changed bucket is re-sent', async () => {
  const { core, source, now } = makeCore({ now: (() => { let t = Date.parse('2026-10-29T04:00:00Z'); const f = () => t; f.advance = (ms) => { t += ms }; return f })(), settings: { supabaseUrl: 'http://x', supabaseAnonKey: 'k' } })
  const sent = []
  core.cloud.sync = async (token, payload) => { sent.push(payload); return { data: { ok: true } } }
  core.cloud.login = async () => ({ data: { token: 't', employee: { id: 'e1', name: 'E', email: 'e@x', department: 'Eng' }, rules: [], config: {}, consent: { version: '1', accepted: true } } })
  core.cloud.history = async () => ({ data: {} })
  core.cloud.acceptConsent = async () => ({ data: { ok: true } })
  core.cloud.logout = async () => ({ data: {} })
  source.getInput = () => ({ keys: 10, clicks: 1, scroll: 0, moveSecs: 1 })
  await core.login('e@x', 'p')
  core.punch('in')
  await core.monitor.tick()
  await run(core, now, 7 * MIN) // one closed bucket + one open
  assert.equal(core.store.pendingBuckets(false).length, 1, 'only the closed bucket is a backlog item while tracking')
  await core.syncNow()
  const p = sent.at(-1)
  assert.equal(p.buckets.length, 2, 'the open bucket rides along')
  assert.ok(p.buckets.every((b) => b.bucket_start && typeof b.score === 'number' && b.keystrokes > 0 && b.app_seconds && b.input_tracked === true))
  assert.equal(core.store.pendingBuckets(false).length, 0)
  await run(core, now, MIN)
  await core.syncNow()
  assert.equal(sent.at(-1).buckets.length, 1, 'only the bucket that changed is re-sent')
  assert.equal(sent.at(-1).stats.scored, true)
  core.punch('out')
  await core.syncNow()
  assert.equal(core.store.pendingBuckets(true).length, 0, 'everything is synced after punch-out')
  await core.logout()
})

test('buckets survive a restart and offline backlog stays queued', async () => {
  const a = makeCore()
  await a.core.login('arun.k@barm.in', 'x')
  a.source.getInput = () => ({ keys: 3, clicks: 0, scroll: 0, moveSecs: 1 })
  a.core.punch('in')
  await a.core.monitor.tick()
  await run(a.core, a.now, 3 * MIN)
  a.core.store.save()
  const b = makeCore({ dir: a.dir, now: a.now })
  assert.equal(b.core.store.bucketsForDay(b.core.store.dayOf(a.now())).length > 0, true)
})

test('scroll-wheel notches are counted on their own, are part of the activity factor and alone make a bucket non-idle', () => {
  const b = emptyBucket(0)
  addToBucket(b, { ms: 300000, app: 'Google Chrome', category: 'productive', input: { keys: 0, clicks: 0, scroll: 75, moveSecs: 0 } })
  assert.equal(b.scroll, 75); assert.equal(b.mouse, 0)
  const p = toPayload(b)
  assert.equal(p.scroll_count, 75); assert.equal(p.mouse_events, 0); assert.equal(p.keystrokes, 0)
  assert.equal(p.score, 100, '75 notches in 5 minutes = 15 a minute = fully active')
  assert.equal(p.active_seconds, 300, 'not an idle bucket')

  const mixed = emptyBucket(0)
  addToBucket(mixed, { ms: 300000, app: 'Google Chrome', category: 'productive', input: { keys: 20, clicks: 10, scroll: 10, moveSecs: 5 } })
  assert.deepEqual([mixed.keys, mixed.mouse, mixed.scroll], [20, 15, 10], 'mouse = clicks + seconds with movement; scroll is separate')
  assert.equal(toPayload(mixed).score, 60, '(20 + 15 + 10) / 75')
  const unproductive = emptyBucket(0)
  addToBucket(unproductive, { ms: 300000, app: 'File Explorer', category: 'unproductive', input: { keys: 0, clicks: 0, scroll: 500, moveSecs: 0 } })
  assert.equal(toPayload(unproductive).score, 0)

  const legacy = { ...emptyBucket(0), activeMs: 300000, prodMs: 300000, keys: 30, mouse: 45 }
  delete legacy.scroll
  assert.equal(scoreBucket(legacy).score, 100, 'a bucket saved by an older agent (no scroll field; mouse already includes scroll ticks) still scores')
  assert.equal(toPayload(legacy).scroll_count, 0)
})

test('scoring settings from the server: weights and the full-activity threshold, with safe fallbacks', () => {
  assert.deepEqual(scoringFromConfig(null), DEFAULT_SCORING)
  assert.deepEqual(scoringFromConfig({}), DEFAULT_SCORING)
  const cfg = scoringFromConfig({ score_weight_productive: '0.9', score_weight_neutral: '0.25', score_weight_unproductive: '0.1', score_full_events_per_min: '30' })
  assert.deepEqual(cfg, { weights: { productive: 0.9, neutral: 0.25, unproductive: 0.1 }, fullEventsPerMin: 30 })
  assert.deepEqual(scoringFromConfig({ score_weight_productive: '5', score_weight_neutral: 'x', score_full_events_per_min: '0' }), DEFAULT_SCORING, 'out of range or invalid = default')
  const b = { ...emptyBucket(0), activeMs: 300000, neutMs: 300000, keys: 75 }
  assert.equal(scoreBucket(b).score, 50)
  assert.equal(scoreBucket(b, cfg).score, 12.5, '0.25 x (15/min of 30)')
  assert.equal(toPayload(b, cfg).score, 12.5)
})

test('end to end: the score sent to the portal uses the settings the server gave this agent', async () => {
  const { core, source, now } = makeCore({ now: (() => { let t = Date.parse('2026-10-29T04:00:00Z'); const f = () => t; f.advance = (ms) => { t += ms }; return f })(), settings: { supabaseUrl: 'http://x', supabaseAnonKey: 'k' } })
  const sent = []
  core.cloud.sync = async (token, payload) => { sent.push(payload); return { data: { ok: true } } }
  core.cloud.login = async () => ({ data: { token: 't', employee: { id: 'e1', name: 'E', email: 'e@x', department: 'Eng' }, rules: [{ type: 'app', pattern: 'Visual Studio Code', category: 'productive' }], config: { score_full_events_per_min: '30' }, consent: { version: '1', accepted: true } } })
  core.cloud.history = async () => ({ data: {} })
  core.cloud.acceptConsent = async () => ({ data: { ok: true } })
  core.cloud.logout = async () => ({ data: {} })
  source.getInput = () => ({ keys: 0, clicks: 0, scroll: 1, moveSecs: 0 }) // 1 notch per 5 s tick = 12 a minute
  await core.login('e@x', 'p')
  core.punch('in')
  await core.monitor.tick()
  await run(core, now, 5 * MIN)
  await core.syncNow()
  const full = sent.at(-1).buckets.find((b) => b.active_seconds >= 290)
  assert.ok(full, 'a full bucket was sent')
  assert.ok(full.scroll_count >= 55 && full.scroll_count <= 61, `scroll notches ${full.scroll_count}`)
  assert.equal(full.keystrokes, 0)
  assert.ok(Math.abs(full.score - (full.scroll_count / 5 / 30) * 100) < 1, `threshold 30/min from the server: ${full.score}`)
  core.punch('out')
  await core.syncNow()
  await core.logout()
})

test('a day with minutes but no 5-minute buckets has no productivity percentage (never productive / online)', async () => {
  const { core, now } = makeCore()
  await core.login('deena.s@barm.in', 'x')
  core.store.session.rules = [{ type: 'app', pattern: 'Visual Studio Code', category: 'productive' }]
  core.punch('in')
  await core.monitor.tick()
  await run(core, now, 2 * MIN)
  core.store.data.buckets = {}
  const st = core.monitor.getStats()
  assert.equal(st.scored, false); assert.equal(st.pct, null)
  assert.ok(st.productive >= 1, 'minutes are still reported')
})
