const { app, BrowserWindow, Tray, Menu, nativeImage, powerMonitor, shell, Notification } = require('electron')
const { dataDir, loadEnv, settings } = require('./paths')
const { createCore } = require('./core')
const { listen } = require('./server')
const { RealSource, SimulatedSource } = require('./sources')

process.on('unhandledRejection', (e) => console.error('[agent] unhandled rejection:', e))
// Black/empty window on some GPUs/drivers (and under Device Guard policies): this small status window does not need the GPU.
if (process.env.MYZEN_GPU !== '1') app.disableHardwareAcceleration()
const simulate = process.argv.includes('--simulate')
const startHidden = process.argv.includes('--hidden')
let win = null
let tray = null
let core = null
let server = null
let quitting = false

// Generated at runtime so the repo needs no binary assets: a 16x16 teal disc.
function trayIcon() {
  const size = 16
  const buf = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = (x - 7.5) ** 2 + (y - 7.5) ** 2 <= 49
      const i = (y * size + x) * 4
      buf[i] = 166; buf[i + 1] = 148; buf[i + 2] = 13; buf[i + 3] = inside ? 255 : 0 // BGRA
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size })
}

// Starts the agent when the employee logs in to Windows/macOS (hidden, in the tray). Only for the installed build
// unless AUTO_START=true; AUTO_START=false disables it. The employee can switch it off in the agent's Settings.
function setupAutoStart(cfg) {
  if (!['win32', 'darwin'].includes(process.platform)) return
  const allowed = cfg.autoStart ?? app.isPackaged
  const saved = (() => { try { return require('fs').readFileSync(require('path').join(dataDir(app), 'autostart'), 'utf8').trim() } catch { return null } })()
  const apply = (enabled) => app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] })
  if (cfg.autoStart === false) apply(false)
  else if (allowed && saved === null) apply(true)
  core.autoStart.get = () => app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin
  core.autoStart.set = (enabled) => {
    apply(enabled)
    require('fs').writeFileSync(require('path').join(dataDir(app), 'autostart'), enabled ? 'on' : 'off')
  }
}

function showWindow() {
  if (!win) return
  win.show()
  win.focus()
}

function createWindow(port) {
  win = new BrowserWindow({
    width: 400, height: 680, minWidth: 360, minHeight: 560, title: 'MyZenV2', autoHideMenuBar: true, show: !startHidden,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  const url = `http://127.0.0.1:${port}/ui`
  let tries = 0
  const load = () => win.loadURL(url).catch(() => {})
  win.webContents.on('did-fail-load', (_e, code, _d, _u, isMain) => { if (isMain && code !== -3 && tries++ < 20) setTimeout(load, 500) })
  win.webContents.on('render-process-gone', () => { if (!win.isDestroyed()) setTimeout(load, 500) })
  win.webContents.on('did-finish-load', () => { if (!win.isDestroyed()) win.setBackgroundColor('#1c1c1e') })
  load()
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' } })
  win.on('close', (e) => {
    if (!quitting) { e.preventDefault(); win.hide() }
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()
else {
  app.on('second-instance', showWindow)
  app.whenReady().then(async () => {
    const dir = dataDir(app)
    loadEnv(dir)
    const cfg = settings()
    const source = simulate ? new SimulatedSource({}) : new RealSource({ getIdleSeconds: () => powerMonitor.getSystemIdleTime(), dataDir: dir })
    core = createCore({ dir, settings: cfg, source })
    if (source.init) source.init().catch((e) => console.error('[agent] detection init failed:', e.message))
    try {
      server = await listen(core)
    } catch (e) {
      console.error('[agent] cannot start local server:', e.message)
      app.quit()
      return
    }
    core.start()
    createWindow(cfg.port)
    setupAutoStart(cfg)
    core.onIdlePrompt(() => {
      // "Are you still working?" - a system notification (and the agent window shows a banner with a button).
      if (Notification.isSupported()) {
        const n = new Notification({ title: 'Are you still working?', body: 'No keyboard or mouse activity for a while. This time is counted as idle. Click to confirm you are here.' })
        n.on('click', () => { core.ackIdle(); showWindow() })
        n.show()
      }
    })

    tray = new Tray(trayIcon())
    tray.setToolTip('MyZen Agent')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open MyZen Agent', click: showWindow },
      { type: 'separator' },
      { label: 'Quit (stops tracking)', click: () => app.quit() },
    ]))
    tray.on('click', showWindow)
  })
  app.on('before-quit', (e) => {
    if (quitting) return
    quitting = true
    if (core) {
      e.preventDefault()
      core.stop().finally(() => { server?.close(); app.exit(0) })
    }
  })
  app.on('window-all-closed', () => {})
}
