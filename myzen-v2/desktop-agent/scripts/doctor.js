#!/usr/bin/env node
// "npm run diagnose": shows which foreground-app detection method works on THIS PC, and why the others do not.
// "npm run approve-scripts": on npm 11+, approves the install scripts the agent's dependencies need (npm blocks them by default).
const { spawnSync } = require('child_process')
const os = require('os')
const path = require('path')
const fs = require('fs')

const approve = process.argv.includes('--approve')
const win = process.platform === 'win32'
const npm = win ? 'npm.cmd' : 'npm'
const line = (s = '') => console.log(s)

async function main() {
  line(`MyZen agent diagnostics  (node ${process.version}, ${process.platform} ${os.release()})`)
  const v = spawnSync(npm, ['--version'], { encoding: 'utf8', shell: win })
  const npmVersion = (v.stdout || '').trim()
  line(`npm ${npmVersion || '(not found)'}`)

  if (approve) {
    line('\nApproving install scripts (npm 11+ blocks them unless approved) ...')
    for (const pkg of ['electron', 'active-win', 'ffi-napi', 'ref-napi', 'ref-wchar-napi', 'ref-struct-di', 'screenshot-desktop']) {
      const r = spawnSync(npm, ['install-scripts', 'approve', pkg], { encoding: 'utf8', shell: win, cwd: path.join(__dirname, '..') })
      const out = ((r.stdout || '') + (r.stderr || '')).trim().split('\n')[0] || `exit ${r.status}`
      line(`  ${pkg}: ${r.status === 0 ? 'approved' : out}`)
    }
    line('Now run:  npm rebuild   (then  npm run diagnose)\n')
  }

  const { RealSource } = require('../src/sources')
  const logs = []
  const src = new RealSource({ dataDir: path.join(os.tmpdir(), 'myzen-doctor'), log: (m) => logs.push(m) })
  fs.mkdirSync(path.join(os.tmpdir(), 'myzen-doctor'), { recursive: true })
  const st = await src.init()
  await new Promise((r) => setTimeout(r, 1500))
  line()
  for (const t of st.tried) line(`  ${t.method.padEnd(11)} ${t.ok ? 'OK' : 'FAILED  ' + t.error}`)
  line()
  const w = await src.getActiveWindow()
  line(`Chosen method : ${st.method}`)
  line(`Input counters: ${st.inputCounters ? 'on (keystroke and mouse COUNTS only)' : 'off (activity falls back to the idle timer)'}`)
  line(`Foreground now: ${w ? `${w.app} (${w.exe || '?'})` : 'nothing detected'}   [your window title is read locally, never stored]`)
  src.stop()
  if (st.method === 'none') {
    line('\nNo detection method works, so apps would be recorded as "Unknown". Fix:')
    line('  1. Windows: PowerShell must be allowed to run (Constrained Language Mode / AppLocker block the helper).')
    line('  2. Or enable the native module:  npm run approve-scripts   then   npm rebuild')
    process.exitCode = 1
  }
  process.exit(process.exitCode || 0)
}
main().catch((e) => { console.error(e); process.exit(2) })
