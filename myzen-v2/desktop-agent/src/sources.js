// Activity sources. The monitor only ever asks: "which app (and site) is in front?", "how long since the last
// mouse/keyboard input?" and "how many keys / clicks / mouse-active seconds since I last asked?". The answers are
// counts and app names: no key contents, no typed text, no mouse coordinates. Window titles are read only so the
// classification rules can match them on this PC; they are never stored or uploaded.

const { WindowsHelper } = require('./winhelper')

// Foreground detection chain. On Windows the bundled PowerShell helper comes first because it needs no native npm
// module. active-win (which needs ffi-napi on Windows, built by an npm install script) is only a fallback, and the
// default on macOS/Linux. The chain is re-evaluated at runtime: a failure never disables detection for good.
class RealSource {
  constructor({ getIdleSeconds, dataDir, platform = process.platform, log = console.log, helperFactory, activeWinLoader, retryMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
    this.idleFn = getIdleSeconds
    this.dataDir = dataDir
    this.platform = platform
    this.log = log
    this.helperFactory = helperFactory || ((opts) => new WindowsHelper(opts))
    this.activeWinLoader = activeWinLoader || (() => require('active-win'))
    this.retryMs = retryMs
    this.now = now
    this.helper = null
    this.activeWin = null
    this.method = null // 'powershell' | 'active-win' | 'none'
    this.tried = []
    this.misses = 0
    this.lastRetry = 0
    this.ready = null
  }

  order() {
    if (process.env.FORCE_DETECTION === 'active-win') return ['active-win']
    return this.platform === 'win32' ? ['powershell', 'active-win'] : ['active-win']
  }

  // Picks the first method that actually works and logs which one it is. Safe to call repeatedly.
  init() {
    this.ready ??= this._detect().then((r) => r)
    return this.ready
  }

  async _detect(skip = []) {
    this.tried = []
    for (const m of this.order()) {
      if (skip.includes(m)) { this.tried.push({ method: m, ok: false, error: 'skipped (failing)' }); continue }
      const r = await this._probe(m)
      this.tried.push({ method: m, ok: r.ok, error: r.error || null })
      if (r.ok) {
        this.method = m
        this.misses = 0
        this.log(`[agent] foreground detection: ${m}${r.note ? ` (${r.note})` : ''}`)
        return this.status()
      }
      this.log(`[agent] foreground detection via ${m} failed: ${r.error}`)
    }
    this.method = 'none'
    this.log(`[agent] foreground detection: NONE. Apps will be recorded as "Unknown". Tried: ${this.tried.map((t) => `${t.method} (${t.error})`).join('; ')}`)
    return this.status()
  }

  async _probe(method) {
    if (method === 'powershell') {
      this.helper?.stop()
      this.helper = this.helperFactory({ dataDir: this.dataDir, log: this.log })
      const r = await this.helper.start()
      if (!r.ok) { this.helper = null; return { ok: false, error: r.error } }
      return { ok: true, note: `${this.helper.hooks ? 'input counters on' : 'input counters off: ' + (this.helper.latestSample?.hookErr || 'hook unavailable')}` }
    }
    try {
      this.activeWin ??= this.activeWinLoader()
      await this.activeWin()
      return { ok: true }
    } catch (e) {
      this.activeWin = null
      return { ok: false, error: e.message }
    }
  }

  status() {
    return { method: this.method, tried: this.tried, inputCounters: !!(this.method === 'powershell' && this.helper?.hooks) }
  }

  getIdleSeconds() {
    const fromHelper = this.method === 'powershell' ? this.helper?.idleSeconds() : null
    if (fromHelper != null) return fromHelper
    return this.idleFn ? this.idleFn() : 0
  }

  // Keys / clicks / scroll / mouse-active seconds since the last call, or null if this PC cannot count them.
  getInput() {
    return this.method === 'powershell' && this.helper ? this.helper.takeInput() : null
  }

  async getActiveWindow() {
    await this.init()
    if (this.method === 'powershell') {
      const w = this.helper?.window()
      if (w) { this.misses = 0; return w }
      return this._miss()
    }
    if (this.method === 'active-win') {
      try {
        const w = await this.activeWin()
        if (w) { this.misses = 0; return { app: w.owner?.name || '', exe: w.owner?.path ? String(w.owner.path).split(/[\\/]/).pop() : '', title: w.title || '', url: w.url || null } }
        return this._miss()
      } catch (e) {
        return this._miss(e.message)
      }
    }
    return this._miss()
  }

  // Several empty samples in a row mean the current method is broken (a single empty one is normal: lock screen,
  // desktop). Re-run the chain, skipping the broken method, and periodically retry the better ones.
  async _miss() {
    this.misses++
    const t = this.now()
    if (this.method === 'none' && t - this.lastRetry > this.retryMs) {
      this.lastRetry = t
      this.ready = this._detect()
      await this.ready
    } else if (this.method !== 'none' && this.misses >= 6) {
      const broken = this.method
      this.lastRetry = t
      this.ready = this._detect([broken])
      await this.ready
      if (this.method === 'none') this.method = broken
    }
    return null
  }

  stop() { this.helper?.stop() }
}

// Generates plausible work patterns so the agent can be demoed on any OS (including headless Linux).
class SimulatedSource {
  constructor({ fast = false, rand = Math.random } = {}) {
    this.fast = fast
    this.rand = rand
    this.phase = null
    this.until = 0
  }

  static PHASES = [
    { w: 0.34, app: 'Visual Studio Code', url: null },
    { w: 0.1, app: 'Terminal', url: null },
    { w: 0.1, app: 'Google Chrome', url: 'https://github.com/barm/myzen' },
    { w: 0.07, app: 'Google Chrome', url: 'https://stackoverflow.com/questions/1' },
    { w: 0.12, app: 'Slack', url: null },
    { w: 0.05, app: 'Microsoft Teams', url: null },
    { w: 0.06, app: 'Google Chrome', url: 'https://www.youtube.com/watch?v=x' },
    { w: 0.16, app: null, url: null, idle: true },
  ]

  _advance() {
    const now = Date.now()
    if (this.phase && now < this.until) return
    let r = this.rand()
    this.phase = SimulatedSource.PHASES.find((p) => (r -= p.w) < 0) || SimulatedSource.PHASES[0]
    const [lo, hi] = this.fast ? [6, 20] : [3 * 60, 18 * 60]
    this.until = now + (lo + this.rand() * (hi - lo)) * 1000
  }

  // 1x1 placeholder image so the screenshot pipeline can be demoed without a display.
  async captureScreen() {
    return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  }

  getIdleSeconds() {
    this._advance()
    return this.phase.idle ? 9999 : 1
  }

  // Synthetic key/mouse counters so the 5-minute scoring can be demoed: busy in editors, light in chat, none when idle.
  getInput() {
    this._advance()
    const t = Date.now()
    const dt = this.lastInput ? Math.min(30, (t - this.lastInput) / 1000) : 0
    this.lastInput = t
    if (this.phase.idle) return { keys: 0, clicks: 0, scroll: 0, moveSecs: 0 }
    const heavy = /Code|Terminal/.test(this.phase.app || '')
    const j = (rate) => Math.round(dt * rate * (0.6 + this.rand() * 0.8))
    return { keys: j(heavy ? 3 : 1), clicks: j(0.3), scroll: j(0.2), moveSecs: Math.min(Math.round(dt), j(0.5)) }
  }

  async getActiveWindow() {
    this._advance()
    if (this.phase.idle) return { app: 'Visual Studio Code', exe: 'Code.exe', title: '', url: null }
    return { app: this.phase.app, exe: '', title: '', url: this.phase.url }
  }
}

module.exports = { RealSource, SimulatedSource }
