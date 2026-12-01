// 5-minute activity buckets and the productivity score.
//
// A bucket is a 5-minute window (aligned to the clock, so IST and UTC buckets coincide). While the employee is
// punched in and not on a break, every monitor tick adds its time to the bucket:
//   - seconds per app (idle time is recorded under the app name "Idle"),
//   - productive / neutral / unproductive seconds (from the rules),
//   - keystroke COUNT, and mouse events = clicks + scroll ticks + seconds in which the mouse moved.
//
// Score (0-100) for a bucket:
//   tracked   = active + idle seconds in the bucket (<= 300)
//   no input  = no keys and no mouse in the whole bucket  -> idle bucket: score 0, all of it counted as idle
//   category  = (productive*1 + neutral*0.5 + unproductive*0) / tracked      (idle seconds weigh 0)
//   activity  = min(1, (keys + mouse events) per minute / FULL_EVENTS_PER_MIN)
//   score     = 100 * category * activity
// When the PC cannot count input (no hook, e.g. macOS/Linux) the OS idle timer decides "no input" instead and the
// activity factor is 1, so the score degrades to the category share.
//
// Daily productivity % = sum(score * tracked) / sum(tracked): a time-weighted average over online time.
// The same formula is mirrored in portal/lib/scoring.ts; tests/score-vectors.json keeps the two in lock-step.

const BUCKET_MS = 5 * 60 * 1000
const FULL_EVENTS_PER_MIN = 15
const WEIGHTS = { productive: 1, neutral: 0.5, unproductive: 0 }

const bucketStart = (ts) => Math.floor(ts / BUCKET_MS) * BUCKET_MS

const emptyBucket = (start) => ({
  start, appMs: {}, keys: 0, mouse: 0, activeMs: 0, idleMs: 0, prodMs: 0, neutMs: 0, unprodMs: 0, inputTracked: true, version: 0, synced: false,
})

// Adds `ms` of one tick to a bucket. `win` = { app, category } when active, null when idle (past the idle threshold).
function addToBucket(b, { ms, app, category, input }) {
  if (ms <= 0) return
  const name = app || 'Unknown'
  b.appMs[name] = (b.appMs[name] || 0) + ms
  if (name === 'Idle') b.idleMs += ms
  else {
    b.activeMs += ms
    if (category === 'productive') b.prodMs += ms
    else if (category === 'unproductive') b.unprodMs += ms
    else b.neutMs += ms
  }
  if (input) {
    b.keys += input.keys || 0
    b.mouse += (input.clicks || 0) + (input.scroll || 0) + (input.moveSecs || 0)
  } else b.inputTracked = false
  b.version++
  b.synced = false
}

// The stored/synced row for a bucket, including the score. Pure function of the accumulated numbers.
function scoreBucket(b) {
  const trackedMs = b.activeMs + b.idleMs
  const sec = (ms) => Math.round(ms / 1000)
  if (trackedMs <= 0) return { score: 0, trackedSeconds: 0, idleBucket: true, row: null }
  const hasInput = b.inputTracked ? b.keys + b.mouse > 0 : b.activeMs > 0
  if (!hasInput) {
    return {
      score: 0, trackedSeconds: sec(trackedMs), idleBucket: true,
      row: { app_seconds: { Idle: sec(trackedMs) }, keystrokes: b.keys, mouse_events: b.mouse, active_seconds: 0, idle_seconds: sec(trackedMs), productive_seconds: 0, neutral_seconds: 0, unproductive_seconds: 0, score: 0 },
    }
  }
  const category = (b.prodMs * WEIGHTS.productive + b.neutMs * WEIGHTS.neutral + b.unprodMs * WEIGHTS.unproductive) / trackedMs
  const epm = (b.keys + b.mouse) / (trackedMs / 60000)
  const activity = b.inputTracked ? Math.min(1, epm / FULL_EVENTS_PER_MIN) : 1
  const score = Math.round(Math.max(0, Math.min(100, 100 * category * activity)) * 100) / 100
  const appSeconds = {}
  for (const [k, v] of Object.entries(b.appMs)) appSeconds[k] = sec(v)
  return {
    score, trackedSeconds: sec(trackedMs), idleBucket: false,
    row: {
      app_seconds: appSeconds, keystrokes: b.keys, mouse_events: b.mouse, active_seconds: sec(b.activeMs), idle_seconds: sec(b.idleMs),
      productive_seconds: sec(b.prodMs), neutral_seconds: sec(b.neutMs), unproductive_seconds: sec(b.unprodMs), score,
    },
  }
}

// Row sent to agent_sync.
function toPayload(b) {
  const s = scoreBucket(b)
  if (!s.row) return null
  return { bucket_start: new Date(b.start).toISOString(), input_tracked: b.inputTracked, ...s.row }
}

// Time-weighted summary over a list of buckets (one day, or any set).
function summarize(buckets) {
  let tracked = 0, weighted = 0, prod = 0, neut = 0, unprod = 0, idle = 0, active = 0, keys = 0, mouse = 0
  for (const b of buckets) {
    const s = scoreBucket(b)
    if (!s.row) continue
    tracked += s.trackedSeconds
    weighted += s.score * s.trackedSeconds
    prod += s.row.productive_seconds; neut += s.row.neutral_seconds; unprod += s.row.unproductive_seconds
    idle += s.row.idle_seconds; active += s.row.active_seconds
    keys += s.row.keystrokes; mouse += s.row.mouse_events
  }
  return {
    trackedSeconds: tracked, scoreSeconds: weighted / 100, pct: tracked > 0 ? Math.round((weighted / tracked) * 100) / 100 : 0,
    productiveSeconds: prod, neutralSeconds: neut, unproductiveSeconds: unprod, idleSeconds: idle, activeSeconds: active, keystrokes: keys, mouseEvents: mouse,
  }
}

module.exports = { BUCKET_MS, FULL_EVENTS_PER_MIN, WEIGHTS, bucketStart, emptyBucket, addToBucket, scoreBucket, toPayload, summarize }
