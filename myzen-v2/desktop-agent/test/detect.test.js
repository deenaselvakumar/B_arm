const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { spawn, spawnSync } = require('child_process')
const { WindowsHelper } = require('../src/winhelper')
const { RealSource } = require('../src/sources')
const { categorize, DEFAULT_RULES } = require('../src/rules')
const { makeCore, run } = require('./helpers')

const FAKE = path.join(__dirname, 'fixtures', 'fake-helper.js')
const helperWith = (mode, extra = {}) => new WindowsHelper({
  scriptPath: 'ignored.ps1', shells: ['fake-shell'], startTimeoutMs: 3000,
  spawnFn: (_shell, _args, opts) => spawn(process.execPath, [FAKE], { ...opts, env: { ...process.env, MODE: mode } }),
  ...extra,
})
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('helper protocol: window, idle time and input counters accumulate between reads', async () => {
  const h = helperWith('good')
  const r = await h.start()
  assert.equal(r.ok, true)
  assert.equal(h.hooks, true)
  await wait(120)
  const w = h.window()
  assert.equal(w.app, 'Google Chrome'); assert.equal(w.exe, 'chrome.exe'); assert.equal(w.title, 'Claude - Google Chrome')
  assert.equal(h.idleSeconds(), 1.5)
  const i1 = h.takeInput()
  assert.ok(i1.keys >= 6 && i1.keys % 3 === 0, `keys accumulate across lines: ${i1.keys}`)
  assert.ok(i1.clicks > 0 && i1.scroll > 0 && i1.moveSecs > 0)
  await wait(100)
  const i2 = h.takeInput()
  assert.ok(i2.keys > 0 && i2.keys <= i1.keys + 30, 'counters were reset by the first read')
  h.stop()
})

test('helper without input hooks still reports windows; input is "unknown" (null)', async () => {
  const h = helperWith('nohooks')
  assert.equal((await h.start()).ok, true)
  await wait(60)
  assert.equal(h.takeInput(), null)
  assert.equal(h.window().app, 'Google Chrome')
  h.stop()
})

test('helper that cannot compile (constrained language mode) fails with the reason', async () => {
  const h = helperWith('error')
  const r = await h.start()
  assert.equal(r.ok, false)
  assert.match(r.error, /constrained language mode/)
})

test('helper that never answers times out and is killed', async () => {
  const h = helperWith('silent', { startTimeoutMs: 200 })
  const r = await h.start()
  assert.equal(r.ok, false)
  assert.match(r.error, /no sample within 200 ms/)
})

test('helper tries the next shell when one is missing', async () => {
  let n = 0
  const h = new WindowsHelper({
    scriptPath: 'x.ps1', shells: ['missing', 'works'], startTimeoutMs: 3000,
    spawnFn: (shell, _a, opts) => { n++; return shell === 'missing' ? spawn('definitely-not-a-real-binary-xyz', [], opts) : spawn(process.execPath, [FAKE], { ...opts, env: { ...process.env, MODE: 'good' } }) },
  })
  const r = await h.start()
  assert.equal(r.ok, true); assert.equal(r.shell, 'works'); assert.equal(n, 2)
  h.stop()
})

const logs = () => { const l = []; const f = (m) => l.push(m); f.lines = l; return f }
const activeWinOk = () => async () => ({ owner: { name: 'Notepad', path: 'C:\\Windows\\System32\\notepad.exe' }, title: 'notes.txt' })

test('Windows chain: PowerShell helper first, and the chosen method is logged at startup', async () => {
  const log = logs()
  const s = new RealSource({ platform: 'win32', log, helperFactory: () => helperWith('good'), activeWinLoader: () => { throw new Error('ffi-napi missing') } })
  const st = await s.init()
  assert.equal(st.method, 'powershell')
  assert.equal(st.inputCounters, true)
  assert.ok(log.lines.some((l) => /foreground detection: powershell/.test(l)), log.lines.join('|'))
  await wait(60)
  const w = await s.getActiveWindow()
  assert.deepEqual([w.app, w.exe, w.title], ['Google Chrome', 'chrome.exe', 'Claude - Google Chrome'])
  assert.equal(s.getIdleSeconds(), 1.5)
  assert.ok(s.getInput().keys > 0)
  s.stop()
})

test('root cause regression: when the native module (active-win/ffi-napi) cannot load, Windows still detects apps via PowerShell', async () => {
  const s = new RealSource({ platform: 'win32', log: logs(), helperFactory: () => helperWith('good'), activeWinLoader: () => { throw new Error("Cannot find module '../build/Release/ffi_bindings.node'") } })
  await s.init()
  await wait(60)
  const w = await s.getActiveWindow()
  assert.notEqual(w, null)
  assert.notEqual(w.app, 'Unknown')
  s.stop()
})

test('falls back to active-win when PowerShell is blocked, and says why', async () => {
  const log = logs()
  const s = new RealSource({ platform: 'win32', log, helperFactory: () => helperWith('error'), activeWinLoader: () => activeWinOk() })
  const st = await s.init()
  assert.equal(st.method, 'active-win')
  assert.equal(st.inputCounters, false)
  assert.ok(log.lines.some((l) => /via powershell failed: .*constrained language/.test(l)))
  assert.ok(log.lines.some((l) => /foreground detection: active-win/.test(l)))
  const w = await s.getActiveWindow()
  assert.deepEqual([w.app, w.exe], ['Notepad', 'notepad.exe'])
  assert.equal(s.getInput(), null, 'no input counters without the helper')
})

test('nothing works: method "none" is logged loudly, then detection recovers by itself later', async () => {
  const log = logs()
  let t = 0
  let mode = 'error'
  const s = new RealSource({ platform: 'win32', log, now: () => t, retryMs: 1000, helperFactory: () => helperWith(mode), activeWinLoader: () => { throw new Error('no ffi') } })
  assert.equal((await s.init()).method, 'none')
  assert.ok(log.lines.some((l) => /foreground detection: NONE/.test(l) && /powershell/.test(l) && /active-win/.test(l)))
  assert.equal(await s.getActiveWindow(), null)
  mode = 'good' // e.g. policy fixed, or the first start raced with a slow antivirus scan
  t = 5000
  await s.getActiveWindow()
  assert.equal(s.method, 'powershell', 'a failure is never latched forever')
  s.stop()
})

test('a helper that goes quiet is replaced by the next method', async () => {
  const log = logs()
  const fake = { hooks: true, started: false, win: { app: 'X', exe: 'x.exe', title: '' }, async start() { this.started = true; return { ok: true } }, window() { return this.win }, idleSeconds: () => 0, takeInput: () => ({ keys: 0, clicks: 0, scroll: 0, moveSecs: 0 }), stop() {} }
  const s = new RealSource({ platform: 'win32', log, helperFactory: () => fake, activeWinLoader: () => activeWinOk() })
  await s.init()
  assert.equal(s.method, 'powershell')
  fake.win = null // helper died / stopped producing samples
  for (let i = 0; i < 7; i++) await s.getActiveWindow()
  assert.equal(s.method, 'active-win')
  assert.equal((await s.getActiveWindow()).app, 'Notepad')
})

test('macOS/Linux use active-win; one failed sample does not disable detection', async () => {
  let fail = false
  const s = new RealSource({ platform: 'linux', log: logs(), activeWinLoader: () => async () => { if (fail) throw new Error('boom'); return { owner: { name: 'Firefox', path: '/usr/bin/firefox' }, title: 't', url: 'https://github.com/x' } } })
  assert.equal((await s.init()).method, 'active-win')
  fail = true
  assert.equal(await s.getActiveWindow(), null)
  fail = false
  assert.equal((await s.getActiveWindow()).app, 'Firefox')
})

test('the monitor records real app names (never "Unknown") when detection works, "Unknown" when it does not', async () => {
  const good = new RealSource({ platform: 'win32', log: logs(), helperFactory: () => helperWith('good'), activeWinLoader: () => { throw new Error('x') } })
  const a = makeCore({ now: () => Date.now(), source: good })
  await a.core.login('deena.s@barm.in', 'x')
  a.core.punch('in')
  await good.init(); await wait(60)
  await a.core.monitor.tick()
  assert.equal(a.core.monitor.currentActivity().app, 'Google Chrome')
  assert.equal(a.core.monitor.currentActivity().category, 'productive', 'chrome.exe / title "Claude" are productive')
  good.stop()

  const none = new RealSource({ platform: 'win32', log: logs(), helperFactory: () => helperWith('error'), activeWinLoader: () => { throw new Error('x') } })
  const b = makeCore({ now: () => Date.now(), source: none })
  await b.core.login('deena.s@barm.in', 'x')
  b.core.punch('in')
  await b.core.monitor.tick()
  assert.equal(b.core.monitor.currentActivity().app, 'Unknown')
  assert.equal(b.core.state().detection.method, 'none')
})

test('state() exposes the detection method for the UI and diagnostics', async () => {
  const s = new RealSource({ platform: 'linux', log: logs(), activeWinLoader: activeWinOk })
  const { core } = makeCore({ source: s })
  await s.init()
  assert.equal(core.state().detection.method, 'active-win')
  assert.equal(makeCore().core.state().detection.method, 'simulated')
})

test('rules: Windows process names (case-insensitive), display names and window titles', () => {
  const c = (w, host) => categorize(DEFAULT_RULES, w, host)
  // unproductive: File Explorer and terminals
  for (const w of [{ app: 'Windows Explorer', exe: 'explorer.exe' }, { app: 'File Explorer' }, { exe: 'EXPLORER.EXE' }, { app: 'Windows Terminal', exe: 'WindowsTerminal.exe' }, { exe: 'cmd.exe' }, { exe: 'CMD.EXE' }, { app: 'Windows PowerShell', exe: 'powershell.exe' }, { exe: 'pwsh.exe' }, { app: 'Terminal' }]) assert.equal(c(w), 'unproductive', JSON.stringify(w))
  // productive
  for (const w of [{ app: 'Google Chrome', exe: 'chrome.exe' }, { exe: 'CHROME.EXE' }, { app: 'Microsoft Excel', exe: 'EXCEL.EXE' }, { exe: 'excel.exe' }, { app: 'Claude', exe: 'claude.exe' }, { app: 'Grok Bot' }, { app: 'Grok', exe: 'grok.exe' }, { app: 'ChatGPT' }, { app: 'Visual Studio Code', exe: 'Code.exe' }]) assert.equal(c(w), 'productive', JSON.stringify(w))
  assert.equal(c({ app: 'Slack', exe: 'slack.exe' }), 'neutral')
  assert.equal(c({ app: 'Unknown' }), 'neutral')
  // titles: a browser tab on claude.ai / grok.com, and distraction sites
  assert.equal(c({ app: 'Microsoft Edge', exe: 'msedge.exe', title: 'Claude - Microsoft Edge' }), 'productive')
  assert.equal(c({ app: 'Microsoft Edge', exe: 'msedge.exe', title: 'Grok / X - Microsoft Edge' }), 'productive')
  assert.equal(c({ app: 'Google Chrome', exe: 'chrome.exe', title: 'Funny cats - YouTube - Google Chrome' }), 'unproductive', 'a title rule beats the app rule')
  assert.equal(c({ app: 'Google Chrome', exe: 'chrome.exe', title: 'Quarterly numbers - Google Chrome' }), 'productive')
  // browser host (macOS) beats everything; domain rules from the portal still work
  assert.equal(c({ app: 'Google Chrome', exe: 'chrome.exe', title: 'x' }, 'claude.ai'), 'productive')
  assert.equal(c({ app: 'Safari' }, 'grok.com'), 'productive')
  assert.equal(c({ app: 'Safari' }, 'example.com'), 'neutral')
  // portal-managed rules: the longest matching pattern wins, and old (app, host) call style still works
  const rules = [{ type: 'app', pattern: 'term', category: 'productive' }, { type: 'app', pattern: 'Windows Terminal', category: 'unproductive' }]
  assert.equal(categorize(rules, { app: 'Windows Terminal' }), 'unproductive')
  assert.equal(categorize(rules, 'Terminal'), 'productive')
  assert.equal(categorize([], 'Visual Studio Code', null), 'productive', 'empty rule list falls back to the defaults')
})

test('fg.ps1 compiles and emits parseable JSON (set PWSH=/path/to/pwsh to run; on Linux the Win32 calls report an error field)', { skip: !process.env.PWSH }, () => {
  const r = spawnSync(process.env.PWSH, ['-NoProfile', '-File', path.join(__dirname, '..', 'src', 'win', 'fg.ps1'), '-Once'], { encoding: 'utf8', env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } })
  const line = r.stdout.trim().split('\n')[0]
  const j = JSON.parse(line)
  for (const k of ['t', 'pid', 'exe', 'app', 'title', 'idleMs', 'keys', 'clicks', 'scroll', 'moveSecs', 'hooks']) assert.ok(k in j, k)
})
