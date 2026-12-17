const { Store, RuleError } = require('./store')
const { ActivityMonitor } = require('./monitor')
const { Cloud } = require('./cloud')
const { ScreenshotManager } = require('./screenshots')
const { DEMO_ACCOUNTS } = require('./demoAccounts')
const { CONSENT_TEXT } = require('./consent')
const { toPayload, scoringFromConfig } = require('./buckets')

const iso = (ms) => (ms ? new Date(ms).toISOString() : null)

function createCore({ dir, settings, source, now = () => Date.now() }) {
  const store = new Store(dir, { timezone: settings.timezone, now })
  const cloud = new Cloud({ url: settings.supabaseUrl, key: settings.supabaseAnonKey })
  const live = () => cloud.enabled
  const lastSync = { at: null, error: null, nextRetryAt: null }
  const net = { failures: 0, nextTry: 0 }
  const backoffMs = () => Math.min(settings.syncMaxBackoffSeconds * 1000, settings.syncIntervalSeconds * 1000 * 2 ** Math.min(net.failures, 8))

  const policyVersion = () => (live() ? String(store.session?.config?.monitoring_policy_version || store.session?.consent?.version || '1') : settings.policyVersion)
  const consentOk = () => {
    if (!store.employee) return false
    if (live()) return !!store.session?.consent?.accepted && String(store.session.consent.version) === policyVersion()
    return (store.data.demoConsents?.[store.employee.id] || []).includes(policyVersion())
  }
  store.consentOk = consentOk

  const monitor = new ActivityMonitor({
    store, source, now, checkIntervalMs: settings.checkIntervalSeconds * 1000,
    getRules: () => store.session?.rules ?? [],
    getScoring: () => scoringFromConfig(live() ? store.session?.config : null),
    getIdleThreshold: () => (live() && Number(store.session?.config?.idle_threshold_seconds)) || settings.idleThresholdSeconds,
  })
  const screenshots = new ScreenshotManager({
    dir, settings, now, store,
    capturer: source.captureScreen ? () => source.captureScreen() : undefined,
    getApp: () => monitor.currentActivity()?.app ?? null,
    getEmployee: () => store.employee,
    getServerConfig: () => (live() ? store.session?.config ?? null : null),
    isTracking: () => store.isTracking(),
    hasConsent: consentOk,
  })

  const pendingTotal = () => store.pendingCount() + (settings.portalUrl && live() ? screenshots.uploadStatus().waiting : 0)

  let syncing = null
  let syncSoonTimer = null
  let currentStatus = null

  const statusNow = () => {
    const s = store.state()
    return s.punchedIn ? (s.onBreak ? 'away' : 'online') : 'offline'
  }

  async function syncNow(statusOverride) {
    if (!live() || !store.session?.token || store.session.expired) return { skipped: true }
    if (syncing) return syncing
    syncing = (async () => {
      try {
        const p = store.pending()
        // After midnight the previous day's final totals go out first (its row stops changing), then today's start a new row.
        const today = store.dayOf(now())
        const statsDay = store.data.statsDay && store.data.statsDay < today ? store.data.statsDay : today
        // Batches stay under the server caps (agent_sync accepts 1000 sessions / 200 of everything else per call).
        const batch = { punches: p.punches.slice(0, 200), breaks: p.breaks.slice(0, 200), timesheet: p.timesheet.slice(0, 200), sessions: p.sessions.slice(0, 500), screenshots: p.screenshots.slice(0, 100),
          buckets: p.buckets.slice(0, 250).map((b) => ({ start: b.start, version: b.version, payload: toPayload(b, scoringFromConfig(store.session?.config)) })) }
        const payload = {
          status: statusOverride || statusNow(),
          machine: settings.machine,
          version: require('../package.json').version,
          punches: batch.punches.map((x) => ({ id: x.id, type: x.type, time: iso(x.time) })),
          breaks: batch.breaks.map((x) => ({ id: x.id, start: iso(x.start), end: iso(x.end), minutes: x.minutes, type: x.type })),
          timesheet: batch.timesheet.map((x) => ({ id: x.id, date: x.date, start: x.start, end: x.end, hours: x.hours, description: x.description })),
          sessions: batch.sessions.map((x) => ({
            id: x.id, start: iso(x.startTime), end: iso(x.endTime), app: x.app, url: x.url,
            category: x.category, active: x.isActive, duration_ms: Math.round(x.durationMs),
          })),
          screenshots: batch.screenshots.map((x) => ({ id: x.id, time: iso(x.time), app: x.app, file: x.file, blurred: !!x.blurred, size: x.size ?? null })),
          buckets: batch.buckets.map((b) => b.payload).filter(Boolean),
          stats: store.employee ? monitor.getStats(statsDay) : undefined,
        }
        const { error } = await cloud.sync(store.session.token, payload)
        if (error) {
          if (error.code === 'network') {
            net.failures++
            net.nextTry = now() + backoffMs()
            lastSync.nextRetryAt = net.nextTry
          }
          lastSync.error = error.code === 'network' ? 'Offline: your work is saved on this PC and will sync when you are back online' : `Sync failed: ${error.message}`
          if (error.code === 'unauthorized') { store.session.expired = true; store.save(); lastSync.error = 'Session expired: please log in again' }
          return { error }
        }
        if (store.employee && store.data.statsDay !== (statsDay < today ? today : statsDay)) { store.data.statsDay = statsDay < today ? today : statsDay; store.save() }
        store.markSynced(batch)
        if (statsDay < today) setTimeout(() => syncNow().catch(() => {}), 200).unref?.()
        await screenshots.uploadPending(store.session.token).catch(() => {})
        currentStatus = payload.status
        lastSync.at = now()
        lastSync.error = null
        lastSync.nextRetryAt = null
        net.failures = 0
        net.nextTry = 0
        if (store.pendingCount() > 0) setTimeout(() => syncNow().catch(() => {}), 500).unref?.()
        return { ok: true }
      } finally {
        syncing = null
      }
    })()
    return syncing
  }

  const syncSoon = () => {
    if (net.failures > 0 && now() < net.nextTry) return // offline: stay queued until the next backoff retry
    clearTimeout(syncSoonTimer)
    syncSoonTimer = setTimeout(() => syncNow().catch(() => {}), 400)
  }

  store.on('change', () => {
    if (!store.isTracking()) monitor.closeCurrent()
    if (store.employee) syncSoon()
  })

  function osLabel() {
    const os = require('os')
    const rel = os.release()
    if (process.platform === 'win32') { const build = Number(rel.split('.')[2]) || 0; return `Windows ${build >= 22000 ? '11' : '10'} (build ${build})` }
    return process.platform === 'darwin' ? `macOS (Darwin ${rel})` : `${os.type()} ${rel}`
  }
  // Tells the portal which PC this is (name, OS, agent version) so managers see it on User Detail > Devices. Best effort:
  // an older database without the function just answers with an error that is ignored.
  async function registerDevice() {
    if (!live() || !store.session?.token || store.session.expired || !cloud.registerDevice) return
    await cloud.registerDevice(store.session.token, settings.machine, osLabel(), require('../package.json').version).catch(() => {})
  }

  async function refreshConfig() {
    if (!live() || !store.session?.token || store.session.expired) return { skipped: true }
    const { data, error } = await cloud.config(store.session.token)
    if (error) {
      if (error.code === 'unauthorized') { store.session.expired = true; store.save() }
      return { error }
    }
    store.session.rules = data.rules ?? store.session.rules
    store.session.config = data.config ?? store.session.config
    if (data.consent) store.session.consent = data.consent
    store.save()
    registerDevice()
    return { ok: true }
  }

  const publicEmployee = () => store.employee

  const api = {
    store, monitor, cloud, screenshots, settings,

    async login(email, password) {
      email = String(email || '').trim()
      if (!email || !password) throw new RuleError('Enter your email and password.', 400)
      if (live()) {
        const { data, error } = await cloud.login(email, password, settings.machine)
        if (error) {
          if (error.code === 'network') throw new RuleError('Cannot reach Supabase. Check your internet connection.', 503)
          if (error.code === 'too_many_attempts') throw new RuleError('Too many failed attempts. Try again in 10 minutes.', 429)
          if (error.code === 'invalid_credentials') throw new RuleError('Invalid email or password.', 401)
          throw new RuleError(`Login failed: ${error.message}`, 502)
        }
        store.login({ token: data.token, employee: data.employee, rules: data.rules, config: data.config, consent: data.consent || { version: '1', accepted: false }, expired: false })
        registerDevice()
        const h = await cloud.history(data.token, 30)
        if (!h.error) store.mergeRemote(h.data)
        syncSoon()
      } else {
        const acct = DEMO_ACCOUNTS.find((a) => a.email.toLowerCase() === email.toLowerCase())
        if (!acct) throw new RuleError(`Demo mode (Supabase not configured). Use one of: ${DEMO_ACCOUNTS.slice(0, 2).map((a) => a.email).join(', ')}`, 401)
        store.login({ token: null, employee: acct, rules: [], config: {}, expired: false })
      }
      return publicEmployee()
    },

    async logout({ force = false } = {}) {
      monitor.closeCurrent()
      if (live() && store.session?.token && !store.session.expired) {
        await syncNow('offline')
        const pending = pendingTotal()
        if (pending > 0 && !force) {
          const e = new RuleError(`${pending} item(s) have not synced yet. Connect to the internet and try again, or log out anyway and lose them.`, 409)
          e.pending = pending
          throw e
        }
        await cloud.logout(store.session.token)
      }
      store.logout()
    },

    async acceptConsent() {
      if (!store.employee) throw new RuleError('Please log in first.', 401)
      const version = policyVersion()
      if (live()) {
        const { error } = await cloud.acceptConsent(store.session.token, version, settings.machine)
        if (error) {
          if (error.code === 'network') throw new RuleError('Cannot reach Supabase to record your consent. Check your connection.', 503)
          if (error.code === 'policy_version_changed') { await refreshConfig(); throw new RuleError('The monitoring policy was just updated. Please read it again.', 409) }
          if (error.code === 'unauthorized') { store.session.expired = true; store.save(); throw new RuleError('Session expired: please log in again.', 401) }
          throw new RuleError(`Could not record consent: ${error.message}`, 502)
        }
        store.session.consent = { version, accepted: true }
      } else {
        const m = (store.data.demoConsents ||= {})
        m[store.employee.id] = [...new Set([...(m[store.employee.id] || []), version])]
      }
      store.save()
      store.emit('change')
      return api.state()
    },

    // Pulls rules, org settings and the policy version again, so manager changes reach running agents without a re-login.
    refreshConfig,

    ackIdle() { monitor.ackIdle() },
    onIdlePrompt: (fn) => monitor.onIdlePrompt(fn),

    // Electron main wires these; they stay unsupported (null) when running headless.
    autoStart: { get: null, set: null },

    punch: (type) => store.punch(type),
    startBreak: () => store.startBreak(),
    endBreak: () => store.endBreak(),
    logTime: (body) => store.logTime(body),
    history: (days) => store.history(days),
    syncNow,
    logs: (day) => { if (!store.employee) throw new RuleError('Please log in first.', 401); return monitor.getLogs(day) },

    state() {
      const s = store.state()
      return {
        mode: live() ? 'supabase' : 'demo',
        machine: settings.machine,
        idleThresholdSeconds: monitor.getIdleThreshold(),
        employee: store.employee,
        ...s,
        tracking: store.isTracking(),
        stats: store.employee ? monitor.getStats() : null,
        totals: store.employee ? store.dayTotals() : { workedMs: 0, breakMs: 0 },
        clock: store.employee ? store.clockData() : null,
        logCount: store.employee ? monitor.getLogs().count : 0,
        current: store.isTracking() ? monitor.currentActivity() : null,
        pending: pendingTotal(),
        sync: { ...lastSync, expired: !!store.session?.expired, offline: net.failures > 0 },
        consent: store.employee ? { required: !consentOk(), version: policyVersion(), ...CONSENT_TEXT } : null,
        idle: monitor.idle ? { since: monitor.idle.since, prompt: !monitor.idle.acked } : null,
        autoStart: api.autoStart.get ? { supported: true, enabled: api.autoStart.get() } : { supported: false, enabled: false },
        screenshots: screenshots.summary(),
        detection: source.status ? source.status() : { method: 'simulated', tried: [], inputCounters: !!source.getInput },
        serverTime: now(),
        timezone: settings.timezone,
        day: store.dayOf(now()),
      }
    },

    start() {
      monitor.start(settings.checkIntervalSeconds * 1000)
      screenshots.start()
      // Self-scheduling loop: normal cadence while online, exponential backoff (up to SYNC_MAX_BACKOFF_SECONDS) while offline.
      const loop = () => {
        api._syncTimer = setTimeout(async () => {
          await syncNow().catch(() => {})
          if (!api._stopped) loop()
        }, net.failures > 0 ? backoffMs() : settings.syncIntervalSeconds * 1000)
        api._syncTimer.unref?.()
      }
      api._stopped = false
      loop()
      clearInterval(api._configTimer)
      api._configTimer = setInterval(() => refreshConfig().catch(() => {}), settings.configRefreshSeconds * 1000)
      api._configTimer.unref?.()
      refreshConfig().catch(() => {})
      if (live() && store.session?.token) {
        cloud.history(store.session.token, 30).then((h) => { if (!h.error) store.mergeRemote(h.data) }).catch(() => {})
      }
    },

    async stop() {
      api._stopped = true
      clearTimeout(api._syncTimer)
      clearInterval(api._configTimer)
      screenshots.stop()
      monitor.stop()
      store.save()
      source.stop?.()
      await Promise.race([syncNow('offline'), new Promise((r) => setTimeout(r, 4000))])
    },
  }
  return api
}

module.exports = { createCore }
