const { randomUUID } = require('crypto')
const { categorize, toHost } = require('./rules')
const { dayStartMs } = require('./elapsed')
const { bucketStart, BUCKET_MS, summarize, addToBucket, scoreBucket, DEFAULT_SCORING } = require('./buckets')

const ROTATE_MS = 5 * 60 * 1000 // close/reopen long sessions so they sync to the portal while still in progress
const MIN_SESSION_MS = 1000

// Samples the foreground app + idle timer. It records only while the employee is punched in and not on a
// break, so nothing is observed off the clock.
class ActivityMonitor {
  constructor({ store, source, getRules, getIdleThreshold, getScoring = () => DEFAULT_SCORING, now = () => Date.now(), checkIntervalMs = 5000 }) {
    this.store = store
    this.source = source
    this.getRules = getRules
    this.getIdleThreshold = getIdleThreshold
    this.getScoring = getScoring
    this.now = now
    this.current = null
    this.timer = null
    this.busy = false
    this.idle = null // { since, acked } while the employee has been idle past the threshold
    this.idleListeners = []
    this.lastTickAt = null
    this.maxGapMs = Math.max(3 * checkIntervalMs, 15000) // a longer gap (sleep, suspended process) is not credited
  }

  onIdlePrompt(fn) { this.idleListeners.push(fn) }

  // Called when the employee says "Yes, I'm still working" (dismisses the prompt; the idle time stays recorded).
  ackIdle() { if (this.idle) this.idle.acked = true }

  // Adds the time since the previous tick to the 5-minute bucket(s) it covers. A tick that straddles a boundary is
  // split by time; the input counters go to the bucket that contains "now".
  account(t, dt, app, category, input) {
    if (dt <= 0) return
    let from = t - dt
    while (from < t) {
      const bs = bucketStart(from)
      const end = Math.min(t, bs + BUCKET_MS)
      const last = end >= t
      addToBucket(this.store.bucketFor(bs), { ms: end - from, app, category, input: last ? input : input ? { keys: 0, clicks: 0, scroll: 0, moveSecs: 0 } : null })
      from = end
    }
    this.store.saveSoon(t)
  }

  async tick() {
    if (this.busy) return
    this.busy = true
    try {
      // Always drain the input counters so keys typed while off the clock are never credited to the next stretch.
      const input = this.source.getInput?.() ?? null
      if (!this.store.isTracking()) { this.idle = null; this.lastTickAt = null; return this.closeCurrent() }
      const idleFor = this.source.getIdleSeconds()
      const active = idleFor < this.getIdleThreshold()
      if (!active && !this.idle) {
        this.idle = { since: this.now() - idleFor * 1000, acked: false }
        for (const fn of this.idleListeners) { try { fn(this.idle) } catch {} }
      } else if (active) this.idle = null
      let app = 'Idle', host = null, category = 'neutral'
      if (active) {
        const w = (await this.source.getActiveWindow()) || null
        app = w?.app || w?.exe || 'Unknown'
        host = toHost(w?.url)
        category = categorize(this.getRules(), { app: w?.app, exe: w?.exe, title: w?.title }, host)
      }
      const t = this.now()
      const dt = this.lastTickAt == null ? 0 : Math.min(Math.max(0, t - this.lastTickAt), this.maxGapMs)
      this.lastTickAt = t
      this.account(t, dt, app, category, input)
      const key = `${active}|${app}|${host ?? ''}|${category}`
      // A session never spans local midnight: it is closed at 00:00 and a new one starts, so each day's logs are its own.
      const midnight = this.current && this.store.dayOf(this.current.startTime) !== this.store.dayOf(t) ? dayStartMs(t, this.store.tz) : null
      if (this.current && midnight === null && this.current.key === key && t - this.current.startTime < ROTATE_MS) return
      // The idle clock started `idleFor` seconds ago, so the switch to idle is back-dated to that moment
      // (never before the previous session began): the quiet minutes are not credited to the last app.
      const prev = this.current
      const at = !active && prev?.isActive ? Math.max(prev.startTime, t - idleFor * 1000) : t
      if (midnight !== null && at > midnight) { this.closeCurrent(midnight); this.current = { key: prev.key, id: randomUUID(), startTime: midnight, app: prev.app, url: prev.url, isActive: prev.isActive, category: prev.category } }
      this.closeCurrent(at)
      this.current = {
        key, id: randomUUID(), startTime: midnight !== null ? Math.max(at, midnight) : at, app, url: host, isActive: active,
        category: active ? category : 'neutral',
      }
    } finally {
      this.busy = false
    }
  }

  closeCurrent(at = this.now()) {
    const c = this.current
    this.current = null
    if (!c || at - c.startTime < MIN_SESSION_MS) return
    this.store.addSession({
      id: c.id, startTime: c.startTime, endTime: at, app: c.app, url: c.url,
      category: c.category, isActive: c.isActive, durationMs: at - c.startTime,
    })
  }

  start(intervalMs) {
    this.stop()
    this.timer = setInterval(() => this.tick().catch((e) => console.error('[agent] tick failed:', e)), intervalMs)
    this.tick().catch(() => {})
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.closeCurrent()
  }

  currentActivity() {
    const c = this.current
    if (!c) return null
    return { app: c.app, url: c.url, category: c.category, isActive: c.isActive, since: c.startTime }
  }

  // Today's activity logs (closed sessions plus the one in progress), newest first, with summaries for the UI.
  getLogs(day = this.store.dayOf(this.now())) {
    const rows = this.store.data.sessions
      .filter((s) => this.store.dayOf(s.startTime) === day)
      .map((s) => ({ id: s.id, start: s.startTime, end: s.endTime, app: s.app, host: s.url, category: s.category, active: s.isActive, ms: s.durationMs, live: false }))
    const c = this.current
    if (c && this.store.dayOf(c.startTime) === day) {
      rows.push({ id: c.id, start: c.startTime, end: null, app: c.app, host: c.url, category: c.category, active: c.isActive, ms: this.now() - c.startTime, live: true })
    }
    rows.sort((a, b) => b.start - a.start)
    const byCategory = { productive: 0, neutral: 0, unproductive: 0, idle: 0 }
    const apps = new Map()
    for (const r of rows) {
      byCategory[r.active ? r.category : 'idle'] += r.ms
      if (r.active) apps.set(r.app, (apps.get(r.app) || 0) + r.ms)
    }
    const topApps = [...apps].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([app, ms]) => ({ app, ms }))
    return { day, count: rows.length, byCategory, topApps, logs: rows }
  }

  // Minutes for one day. Productivity is the time-weighted average of the 5-minute bucket scores (see buckets.js);
  // a day without buckets has minutes but no percentage (pct = null).
  getStats(day = this.store.dayOf(this.now())) {
    const r = Math.round
    const breaks = this.store.dayTotals(day).breakMs / 60000
    const buckets = this.store.bucketsForDay(day)
    if (buckets.length) {
      const m = summarize(buckets, this.getScoring())
      return {
        date: day, online: r(m.trackedSeconds / 60), active: r(m.activeSeconds / 60), productive: r(m.productiveSeconds / 60),
        unproductive: r(m.unproductiveSeconds / 60), idle: r(m.idleSeconds / 60), breaks: r(breaks), pct: m.pct,
        scored: true, bucketMinutes: +(m.trackedSeconds / 60).toFixed(2), scoreMinutes: +(m.scoreSeconds / 60).toFixed(2),
        keystrokes: m.keystrokes, mouseEvents: m.mouseEvents, scrollCount: m.scrollCount,
      }
    }
    const rows = this.store.data.sessions
      .filter((s) => this.store.dayOf(s.startTime) === day)
      .map((s) => ({ ms: s.durationMs, active: s.isActive, cat: s.category }))
    const c = this.current
    if (c && this.store.dayOf(c.startTime) === day) rows.push({ ms: this.now() - c.startTime, active: c.isActive, cat: c.category })
    const min = (f) => rows.filter(f).reduce((a, x) => a + x.ms, 0) / 60000
    const online = min(() => true)
    const active = min((x) => x.active)
    const productive = min((x) => x.active && x.cat === 'productive')
    const unproductive = min((x) => x.active && x.cat === 'unproductive')
    return {
      date: day, online: r(online), active: r(active), productive: r(productive), unproductive: r(unproductive),
      idle: r(online - active), breaks: r(breaks), pct: null, // no 5-minute buckets recorded: there is no score (never productive / online)
      scored: false,
    }
  }

  // 5-minute timeline for the agent window / diagnostics: [{ start, score, keys, mouse, idle }].
  getTimeline(day = this.store.dayOf(this.now())) {
    return this.store.bucketsForDay(day).map((b) => {
      const s = scoreBucket(b, this.getScoring())
      return { start: b.start, score: s.score, tracked: s.trackedSeconds, keys: b.keys, mouse: b.mouse, scroll: b.scroll || 0, idle: s.idleBucket }
    })
  }
}

module.exports = { ActivityMonitor }
