const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { makeCore, makeClock } = require('./helpers')
const { categorize } = require('../src/rules')

const MIN = 60000
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const shotSettings = { screenshots: { enabled: true, teams: ['*'], intervalMinutes: 10 } }

test('consent (demo): login shows the consent screen, punch-in is refused until accepted, then it is remembered', async () => {
  const { core, dir, now } = makeCore({ consent: false, settings: shotSettings })
  core.screenshots.capturer = async () => PNG
  await core.login('deena.s@barm.in', 'x')
  const s = core.state()
  assert.equal(s.consent.required, true)
  assert.ok(s.consent.points.length >= 3 && s.consent.title)
  assert.throws(() => core.punch('in'), /Accept the monitoring policy/)
  assert.equal(core.screenshots.policy().enabled, false)
  assert.match(core.screenshots.policy().reason, /consent/)

  await core.acceptConsent()
  assert.equal(core.state().consent.required, false)
  core.punch('in')
  assert.ok(await core.screenshots.maybeCapture(), 'screenshots allowed only after consent')

  await core.logout()
  await core.login('deena.s@barm.in', 'x')
  assert.equal(core.state().consent.required, false, 'not asked again for the same policy version')
  assert.ok(fs.existsSync(path.join(dir, 'state.json')))
  void now
})

test('consent (demo): a new policy version asks again and stops monitoring until accepted', async () => {
  const ctx = makeCore({ consent: false, settings: { ...shotSettings, policyVersion: '1' } })
  const { core, source } = ctx
  core.screenshots.capturer = async () => PNG
  await core.login('deena.s@barm.in', 'x')
  await core.acceptConsent()
  core.punch('in')
  await core.monitor.tick()
  assert.equal(core.store.isTracking(), true)
  core.settings.policyVersion = '2'
  assert.equal(core.state().consent.required, true)
  assert.equal(core.store.isTracking(), false, 'no tracking while consent is outstanding')
  assert.equal(await core.screenshots.maybeCapture(), null)
  await core.acceptConsent()
  assert.equal(core.store.isTracking(), true)
  void source
})

function liveStub({ accepted = false, version = '1' } = {}) {
  const ctx = makeCore({ consent: false, settings: shotSettings })
  const { core } = ctx
  const calls = { consent: [], config: 0 }
  core.cloud.enabled = true
  core.cloud.login = async () => ({ data: { token: 'tok', employee: { id: 'e1', name: 'E', email: 'e@x.in', department: 'Engineering' }, rules: [], consent: { version, accepted }, config: { screenshots_enabled: 'true', screenshot_teams: '["*"]', monitoring_policy_version: version } } })
  core.cloud.history = async () => ({ data: {} })
  core.cloud.sync = async () => ({ data: { ok: true } })
  core.cloud.acceptConsent = async (token, v, device) => { calls.consent.push({ token, v, device }); return { data: { ok: true, version: v } } }
  core.cloud.config = async () => { calls.config++; return { data: ctx.nextConfig } }
  core.screenshots.capturer = async () => PNG
  const out = { ...ctx, calls }
  core.cloud.config = async () => { calls.config++; return { data: out.nextConfig } }
  return out
}

test('consent (Supabase): recorded with token, policy version and this PC; then screenshots are allowed', async () => {
  const { core, calls } = liveStub()
  await core.login('e@x.in', 'p')
  assert.equal(core.state().consent.required, true)
  assert.throws(() => core.punch('in'), /Accept the monitoring policy/)
  await core.acceptConsent()
  assert.deepEqual(calls.consent, [{ token: 'tok', v: '1', device: 'test-pc' }])
  core.punch('in')
  assert.ok(await core.screenshots.maybeCapture())
})

test('consent (Supabase): a server-side policy bump (config refresh) re-prompts and blocks capture', async () => {
  const ctx = liveStub({ accepted: true })
  const { core } = ctx
  await core.login('e@x.in', 'p')
  core.punch('in')
  assert.equal(core.state().consent.required, false)
  ctx.nextConfig = { rules: [{ type: 'app', pattern: 'Figma', category: 'unproductive' }], config: { screenshots_enabled: 'true', screenshot_teams: '["*"]', monitoring_policy_version: '2' }, consent: { version: '2', accepted: false } }
  assert.deepEqual(await core.refreshConfig(), { ok: true })
  assert.equal(core.state().consent.required, true)
  assert.equal(core.state().consent.version, '2')
  assert.equal(core.screenshots.policy().enabled, false)
  assert.equal(core.store.session.rules[0].pattern, 'Figma', 'manager rule changes reach a running agent')
})

test('consent (Supabase): offline while accepting is a clear error and nothing is marked accepted', async () => {
  const { core } = liveStub()
  await core.login('e@x.in', 'p')
  core.cloud.acceptConsent = async () => ({ error: { code: 'network', message: 'down' } })
  await assert.rejects(core.acceptConsent(), /Cannot reach Supabase/)
  assert.equal(core.state().consent.required, true)
})

test('idle: crossing the threshold flags the prompt once, back-dates the idle session and is dismissed by ack/activity', async () => {
  const { core, source, now } = makeCore({ settings: { idleThresholdSeconds: 300 } })
  await core.login('deena.s@barm.in', 'x')
  const prompts = []
  core.onIdlePrompt((i) => prompts.push(i))
  core.punch('in')
  await core.monitor.tick()
  now.advance(10 * MIN)
  await core.monitor.tick()
  assert.equal(core.state().idle, null)
  source.idle = 301
  now.advance(5 * MIN)
  await core.monitor.tick()
  assert.equal(prompts.length, 1)
  assert.equal(core.state().idle.prompt, true)
  now.advance(MIN); source.idle = 361
  await core.monitor.tick()
  assert.equal(prompts.length, 1, 'only one prompt per idle episode')
  core.ackIdle()
  assert.equal(core.state().idle.prompt, false)
  source.idle = 0
  now.advance(MIN)
  await core.monitor.tick()
  assert.equal(core.state().idle, null)
  core.punch('out')
  const idle = core.store.data.sessions.filter((s) => !s.isActive).reduce((a, s) => a + s.durationMs, 0)
  const active = core.store.data.sessions.filter((s) => s.isActive).reduce((a, s) => a + s.durationMs, 0)
  // Last input was 301 s before the first idle tick (t=15 min): active until 9:59, idle from 9:59 until activity resumed at 17:00.
  assert.ok(Math.abs(idle - (7 * MIN + 1000)) < 2000, `idle ~7 min, got ${idle / MIN}`)
  assert.ok(Math.abs(active - (9 * MIN + 59000)) < 2000, `active ~10 min, got ${active / MIN}`)
  assert.equal(core.monitor.getStats().idle, 7)
})

test('default idle threshold is 5 minutes', () => {
  const { settings } = require('../src/paths')
  delete process.env.IDLE_THRESHOLD_SECONDS
  assert.equal(settings().idleThresholdSeconds, 300)
})

test('reconnect: offline failures back off exponentially, queue everything, and a later sync flushes in batches', async () => {
  const { core, now } = makeCore({ settings: { syncIntervalSeconds: 30, syncMaxBackoffSeconds: 300 } })
  core.cloud.enabled = true
  let online = false
  const received = []
  core.cloud.login = async () => ({ data: { token: 't', employee: { id: 'e', name: 'E', email: 'e@x.in', department: 'Eng' }, rules: [], consent: { version: '1', accepted: true }, config: {} } })
  core.cloud.history = async () => ({ data: {} })
  core.cloud.acceptConsent = async () => ({ data: { ok: true } })
  core.cloud.sync = async (_t, payload) => { if (!online) return { error: { code: 'network', message: 'down' } }; received.push(payload); return { data: { ok: true } } }
  await core.login('e@x.in', 'p')
  core.punch('in')
  for (let i = 0; i < 450; i++) core.store.addSession({ id: `s${i}`, startTime: now() - i * 1000, endTime: now() - i * 1000 + 500, app: 'Code', url: null, category: 'productive', isActive: true, durationMs: 1000 })
  const r1 = await core.syncNow()
  assert.equal(r1.error.code, 'network')
  const s1 = core.state().sync
  assert.equal(s1.offline, true)
  assert.equal(s1.nextRetryAt - now(), 60000, 'first retry after 2x the interval')
  await core.syncNow(); await core.syncNow(); await core.syncNow(); await core.syncNow(); await core.syncNow()
  assert.ok(core.state().sync.nextRetryAt - now() <= 300000, 'capped at SYNC_MAX_BACKOFF_SECONDS')
  assert.ok(core.store.pendingCount() >= 451)
  online = true
  assert.ok((await core.syncNow()).ok)
  assert.equal(core.state().sync.offline, false)
  await new Promise((r) => setTimeout(r, 700))
  assert.equal(core.store.pendingCount(), 0, 'everything delivered once back online')
  assert.ok(received.length >= 1)
  assert.ok(received.every((p) => p.sessions.length <= 500))
})

test('AI tools are productive by default', () => {
  for (const [app, host] of [['ChatGPT', null], ['Claude', null], ['Cursor', null], ['Google Chrome', 'claude.ai'], ['Google Chrome', 'chat.openai.com'], ['Google Chrome', 'gemini.google.com'], ['Google Chrome', 'www.perplexity.ai'.replace('www.', '')]]) {
    assert.equal(categorize([], app, host), 'productive', `${app} ${host}`)
  }
  assert.equal(categorize([], 'Google Chrome', 'youtube.com'), 'unproductive')
})

test('autostart hooks: unsupported headless, reflected in state when Electron provides them', async () => {
  const { core } = makeCore()
  await core.login('deena.s@barm.in', 'x')
  assert.deepEqual(core.state().autoStart, { supported: false, enabled: false })
  let on = true
  core.autoStart.get = () => on
  assert.deepEqual(core.state().autoStart, { supported: true, enabled: true })
  void makeClock
})
