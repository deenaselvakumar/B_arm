const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const SCRIPT_SRC = path.join(__dirname, 'win', 'fg.ps1')

// Runs src/win/fg.ps1 as a long-lived child process (Windows only) and keeps the latest sample plus input counters
// that accumulated since the last time the monitor asked. Nothing here needs a native npm module.
class WindowsHelper {
  // spawnFn / scriptPath / shells are injectable so the protocol can be tested without Windows.
  constructor({ dataDir, spawnFn = spawn, scriptPath = null, shells = null, intervalMs = 1000, startTimeoutMs = 15000, log = () => {}, now = () => Date.now() } = {}) {
    this.dataDir = dataDir
    this.spawnFn = spawnFn
    this.scriptPath = scriptPath
    this.shells = shells || WindowsHelper.defaultShells()
    this.intervalMs = intervalMs
    this.startTimeoutMs = startTimeoutMs
    this.log = log
    this.now = now
    this.child = null
    this.latestSample = null
    this.latestAt = 0
    this.pending = { keys: 0, clicks: 0, scroll: 0, moveSecs: 0 }
    this.hooks = false
    this.shell = null
    this.error = null
    this.stopped = false
    this.restarts = 0
  }

  static defaultShells() {
    const root = process.env.SystemRoot || 'C:\\Windows'
    return [path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), 'powershell.exe', 'pwsh.exe']
  }

  // Electron serves files out of app.asar, but a separate process cannot read from inside it: copy the script to
  // the writable data folder first.
  materialize() {
    if (this.scriptPath) return this.scriptPath
    const dir = this.dataDir || require('os').tmpdir()
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, 'fg.ps1')
    fs.writeFileSync(target, fs.readFileSync(SCRIPT_SRC))
    this.scriptPath = target
    return target
  }

  // Resolves { ok, shell } once the helper has produced its first good sample, or { ok:false, error } if it cannot.
  start() {
    if (this.starting) return this.starting
    this.starting = (async () => {
      let script
      try { script = this.materialize() } catch (e) { this.error = `cannot write helper script: ${e.message}`; return { ok: false, error: this.error } }
      const errors = []
      for (const shell of this.shells) {
        const r = await this._try(shell, script)
        if (r.ok) { this.shell = shell; this.error = null; return { ok: true, shell } }
        errors.push(`${path.basename(shell)}: ${r.error}`)
      }
      this.error = errors.join('; ') || 'no PowerShell found'
      return { ok: false, error: this.error }
    })()
    return this.starting
  }

  _try(shell, script) {
    return new Promise((resolve) => {
      let done = false
      let child
      const finish = (res) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (!res.ok) { try { child?.kill() } catch {} this.child = null }
        resolve(res)
      }
      const timer = setTimeout(() => finish({ ok: false, error: `no sample within ${this.startTimeoutMs} ms` }), this.startTimeoutMs)
      timer.unref?.()
      try {
        child = this.spawnFn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ParentPid', String(process.pid), '-IntervalMs', String(this.intervalMs)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (e) { return finish({ ok: false, error: e.message }) }
      this.child = child
      let buf = ''
      let stderr = ''
      child.stdout.setEncoding?.('utf8')
      child.stdout.on('data', (chunk) => {
        buf += chunk
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (!line) continue
          const r = this._line(line)
          if (r === 'ready') finish({ ok: true })
          else if (r && r.error) finish({ ok: false, error: r.error })
        }
      })
      child.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-500) })
      child.on('error', (e) => finish({ ok: false, error: e.code === 'ENOENT' ? 'not installed' : e.message }))
      child.on('exit', (code) => {
        finish({ ok: false, error: `exited with code ${code}${stderr ? `: ${stderr.trim()}` : ''}` })
        if (done && this.child === child) this._exited(code)
      })
    })
  }

  _line(line) {
    let s
    try { s = JSON.parse(line) } catch { return null }
    if (s.error) return { error: s.error }
    this.latestSample = s
    this.latestAt = this.now()
    this.hooks = !!s.hooks
    for (const k of ['keys', 'clicks', 'scroll', 'moveSecs']) this.pending[k] += Number(s[k]) || 0
    return 'ready'
  }

  _exited(code) {
    this.child = null
    if (this.stopped) return
    this.log(`[agent] foreground helper exited (code ${code})`)
    if (this.restarts >= 3) { this.error = `helper keeps exiting (code ${code})`; return }
    this.restarts++
    this.starting = null
    this.start().catch(() => {})
  }

  // Latest foreground window, or null if the helper is not delivering fresh data.
  window(maxAgeMs = 5000) {
    if (!this.latestSample || this.now() - this.latestAt > maxAgeMs) return null
    const s = this.latestSample
    return { app: s.app || s.exe || '', exe: s.exe || '', title: s.title || '', pid: s.pid || 0, noWindow: !s.pid }
  }

  idleSeconds(maxAgeMs = 5000) {
    if (!this.latestSample || this.now() - this.latestAt > maxAgeMs) return null
    const ms = Number(this.latestSample.idleMs)
    return Number.isFinite(ms) && ms >= 0 ? ms / 1000 : null
  }

  // Counters accumulated since the previous call, or null when the global hooks could not be installed
  // (then the monitor falls back to the idle timer alone).
  takeInput() {
    if (!this.hooks) return null
    const out = { ...this.pending }
    this.pending = { keys: 0, clicks: 0, scroll: 0, moveSecs: 0 }
    return out
  }

  stop() {
    this.stopped = true
    try { this.child?.kill() } catch {}
    this.child = null
  }
}

module.exports = { WindowsHelper, SCRIPT_SRC }
