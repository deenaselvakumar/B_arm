const fs = require('fs')
const os = require('os')
const path = require('path')
const { createCore } = require('../src/core')

// Scripted stand-in for the OS: the test decides which app is in front and whether the user is idle.
class FakeSource {
  constructor() { this.idle = 0; this.win = { app: 'Visual Studio Code', url: null } }
  getIdleSeconds() { return this.idle }
  async getActiveWindow() { return this.win }
}

function makeClock(startIso = '2026-10-29T04:00:00Z') {
  let t = Date.parse(startIso)
  const clock = () => t
  clock.advance = (ms) => { t += ms }
  return clock
}

function makeCore(overrides = {}) {
  const dir = overrides.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'myzen-agent-'))
  const source = overrides.source || new FakeSource()
  const now = overrides.now || makeClock()
  const settings = {
    supabaseUrl: '', supabaseAnonKey: '', port: 0, timezone: 'Asia/Kolkata', idleThresholdSeconds: 120,
    checkIntervalSeconds: 5, syncIntervalSeconds: 30, machine: 'test-pc',
    screenshots: { enabled: false, teams: [], intervalMinutes: 10 }, ...overrides.settings,
  }
  const core = createCore({ dir, settings, source, now })
  if (overrides.consent !== false) {
    // Most tests are not about consent: accept the monitoring policy right after login, like an employee would.
    const login = core.login.bind(core)
    core.login = async (...a) => { const r = await login(...a); await core.acceptConsent(); return r }
  }
  return { core, source, now, dir }
}

// Advances the clock in monitor-sized steps (the real tick is every few seconds; a single huge jump is deliberately
// not credited, so a PC that slept is not billed for the night).
async function run(core, now, ms, stepMs = 5000) {
  for (let done = 0; done < ms; done += stepMs) {
    now.advance(Math.min(stepMs, ms - done))
    await core.monitor.tick()
  }
}

module.exports = { FakeSource, makeClock, makeCore, run }
