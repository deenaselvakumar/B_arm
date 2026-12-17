// Stands in for fg.ps1: prints one JSON line every few ms. MODE env var: good | nohooks | error | silent
const mode = process.env.MODE || 'good'
if (mode === 'error') { console.log(JSON.stringify({ error: 'Add-Type failed: constrained language mode', mode: 'ConstrainedLanguage' })); process.exit(2) }
if (mode === 'silent') setInterval(() => {}, 1000)
else {
  setInterval(() => {
    console.log(JSON.stringify({ t: Date.now(), pid: 4242, exe: 'chrome.exe', app: 'Google Chrome', title: 'Claude - Google Chrome', idleMs: 1500, keys: 3, clicks: 1, scroll: 2, moveSecs: 1, hooks: mode === 'good', ...(mode === 'nohooks' ? { hookErr: 'SetWindowsHookEx failed (5)' } : {}) }))
  }, 20)
}
