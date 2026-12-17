const fs = require('fs')
const os = require('os')
const path = require('path')

// Packaged apps live in a read-only folder, so mutable state goes to a per-user data dir.
function dataDir(electronApp) {
  const dir =
    process.env.MYZEN_DATA_DIR ||
    (electronApp ? path.join(electronApp.getPath('userData'), 'data') : path.join(__dirname, '..', 'data'))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function loadEnv(dir) {
  const dotenv = require('dotenv')
  // dotenv never overrides a variable that is already set, so the first file listed wins. The installer ships a
  // public-config .env (URL + anon key only) in the app's resources folder; it is the lowest priority, so an .env in the
  // data folder (or a real environment variable) can still override it.
  const shipped = process.resourcesPath ? [path.join(process.resourcesPath, '.env')] : []
  for (const p of [path.join(process.cwd(), '.env'), path.join(dir, '..', '.env'), path.join(dir, '.env'), ...shipped]) {
    if (fs.existsSync(p)) dotenv.config({ path: p })
  }
}

const env = (...names) => names.map((n) => process.env[n]).find(Boolean) || ''

function settings() {
  return {
    supabaseUrl: env('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL'),
    supabaseAnonKey: env('SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'),
    portalUrl: (process.env.MYZEN_PORTAL_URL || '').replace(/\/+$/, ''),
    port: Number(process.env.AGENT_PORT || 3001),
    timezone: process.env.AGENT_TIMEZONE || 'Asia/Kolkata',
    idleThresholdSeconds: Number(process.env.IDLE_THRESHOLD_SECONDS || 300),
    checkIntervalSeconds: Number(process.env.CHECK_INTERVAL_SECONDS || 5),
    syncIntervalSeconds: Number(process.env.SYNC_INTERVAL_SECONDS || 30),
    screenshots: {
      enabled: process.env.ENABLE_SCREENSHOTS === 'true',
      teams: (process.env.SCREENSHOT_TEAMS || '').split(',').map((s) => s.trim()).filter(Boolean),
      intervalMinutes: Number(process.env.SCREENSHOT_INTERVAL_MINUTES) || null,
      // Env values override the org settings (system_config.screenshot_quality / screenshot_max_width / screenshot_blur).
      quality: Number(process.env.SCREENSHOT_QUALITY) || null,
      maxWidth: Number(process.env.SCREENSHOT_MAX_WIDTH) || null,
      maxKb: Number(process.env.SCREENSHOT_MAX_KB) || 80,
      blur: process.env.SCREENSHOT_BLUR === 'true' ? true : process.env.SCREENSHOT_BLUR === 'false' ? false : null,
    },
    // Registers the agent to start at Windows/macOS login. AUTO_START=false turns it off; packaged builds only unless AUTO_START=true.
    autoStart: process.env.AUTO_START === 'false' ? false : process.env.AUTO_START === 'true' ? true : null,
    policyVersion: process.env.MONITORING_POLICY_VERSION || '1', // demo mode only; Supabase mode uses system_config
    configRefreshSeconds: Number(process.env.CONFIG_REFRESH_SECONDS || 600),
    syncMaxBackoffSeconds: Number(process.env.SYNC_MAX_BACKOFF_SECONDS || 300),
    machine: os.hostname(),
  }
}

module.exports = { dataDir, loadEnv, settings }
