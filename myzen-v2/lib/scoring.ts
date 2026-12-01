// Productivity scoring for 5-minute buckets. Mirrors desktop-agent/src/buckets.js; tests/score-vectors.json is
// executed against both implementations so they cannot drift apart.
//
//   tracked  = active + idle time in the bucket
//   no input = no keystrokes and no mouse events in the whole bucket -> idle bucket (score 0)
//   category = (productive x 1 + neutral x 0.5 + unproductive x 0) / tracked
//   activity = min(1, (keystrokes + mouse events) per minute / 15)
//   score    = 100 x category x activity          (activity = 1 when the PC cannot count input)
//   day %    = sum(score x tracked) / sum(tracked)   (time-weighted over online time)

export const BUCKET_MS = 5 * 60 * 1000
export const FULL_EVENTS_PER_MIN = 15
export const WEIGHTS = { productive: 1, neutral: 0.5, unproductive: 0 } as const

export interface BucketRow {
  employee_id: string
  bucket_start: string
  app_seconds: Record<string, number>
  keystrokes: number
  mouse_events: number
  active_seconds: number
  idle_seconds: number
  productive_seconds: number
  neutral_seconds: number
  unproductive_seconds: number
  score: number
  input_tracked?: boolean
}

export interface ScoreInput {
  prodMs: number
  neutMs: number
  unprodMs: number
  activeMs: number
  idleMs: number
  keys: number
  mouse: number
  inputTracked: boolean
}

export function scoreParts(b: ScoreInput) {
  const trackedMs = b.activeMs + b.idleMs
  if (trackedMs <= 0) return { score: 0, idleBucket: true, trackedMs: 0 }
  const hasInput = b.inputTracked ? b.keys + b.mouse > 0 : b.activeMs > 0
  if (!hasInput) return { score: 0, idleBucket: true, trackedMs }
  const category = (b.prodMs * WEIGHTS.productive + b.neutMs * WEIGHTS.neutral + b.unprodMs * WEIGHTS.unproductive) / trackedMs
  const epm = (b.keys + b.mouse) / (trackedMs / 60000)
  const activity = b.inputTracked ? Math.min(1, epm / FULL_EVENTS_PER_MIN) : 1
  const score = Math.round(Math.max(0, Math.min(100, 100 * category * activity)) * 100) / 100
  return { score, idleBucket: false, trackedMs }
}

export const trackedSeconds = (b: Pick<BucketRow, 'active_seconds' | 'idle_seconds'>) => b.active_seconds + b.idle_seconds

export function summarizeBuckets(rows: BucketRow[]) {
  let tracked = 0, weighted = 0, prod = 0, neut = 0, unprod = 0, idle = 0, active = 0, keys = 0, mouse = 0, idleBuckets = 0
  for (const b of rows) {
    const t = trackedSeconds(b)
    if (t <= 0) continue
    tracked += t
    weighted += Number(b.score) * t
    prod += b.productive_seconds; neut += b.neutral_seconds; unprod += b.unproductive_seconds
    idle += b.idle_seconds; active += b.active_seconds
    keys += b.keystrokes; mouse += b.mouse_events
    if (b.active_seconds <= 0) idleBuckets++
  }
  return {
    trackedSeconds: tracked,
    pct: tracked > 0 ? Math.round((weighted / tracked) * 100) / 100 : 0,
    productiveSeconds: prod, neutralSeconds: neut, unproductiveSeconds: unprod, idleSeconds: idle, activeSeconds: active,
    keystrokes: keys, mouseEvents: mouse, buckets: rows.length, idleBuckets,
  }
}

export type ScoreBand = 'idle' | 'low' | 'mid' | 'high'
export const scoreBand = (b: Pick<BucketRow, 'score' | 'active_seconds'>): ScoreBand =>
  b.active_seconds <= 0 ? 'idle' : b.score >= 70 ? 'high' : b.score >= 40 ? 'mid' : 'low'
export const BAND_COLOR: Record<ScoreBand, string> = { idle: '#9ca3af', low: '#ef4444', mid: '#f59e0b', high: '#10b981' }
export const BAND_LABEL: Record<ScoreBand, string> = { idle: 'Idle (no input)', low: 'Low (< 40)', mid: 'Medium (40-69)', high: 'High (70+)' }

export function topApps(rows: BucketRow[], limit = 8) {
  const m = new Map<string, number>()
  for (const b of rows) for (const [app, s] of Object.entries(b.app_seconds ?? {})) m.set(app, (m.get(app) ?? 0) + Number(s))
  return [...m.entries()].map(([app, seconds]) => ({ app, seconds })).sort((a, b) => b.seconds - a.seconds).slice(0, limit)
}

// ------------------------------------------------------------------------------------------------ demo data
// Demo buckets are derived from a day's activity sessions with a seeded RNG, so demo mode and seed.sql agree.
export interface SessionLike { start_time: string; end_time: string | null; app_name: string | null; category: string; is_active: boolean }

const hash = (s: string) => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

export function bucketsFromSessions(employeeId: string, sessions: SessionLike[]): BucketRow[] {
  const acc = new Map<number, ScoreInput & { appMs: Record<string, number> }>()
  for (const s of sessions) {
    if (!s.end_time) continue
    let t = Date.parse(s.start_time)
    const end = Date.parse(s.end_time)
    while (t < end) {
      const start = Math.floor(t / BUCKET_MS) * BUCKET_MS
      const upto = Math.min(end, start + BUCKET_MS)
      const ms = upto - t
      const b = acc.get(start) ?? { prodMs: 0, neutMs: 0, unprodMs: 0, activeMs: 0, idleMs: 0, keys: 0, mouse: 0, inputTracked: true, appMs: {} }
      const name = s.is_active ? s.app_name || 'Unknown' : 'Idle'
      b.appMs[name] = (b.appMs[name] ?? 0) + ms
      if (!s.is_active) b.idleMs += ms
      else {
        b.activeMs += ms
        if (s.category === 'productive') b.prodMs += ms
        else if (s.category === 'unproductive') b.unprodMs += ms
        else b.neutMs += ms
      }
      acc.set(start, b)
      t = upto
    }
  }
  const out: BucketRow[] = []
  for (const [start, b] of [...acc.entries()].sort((a, c) => a[0] - c[0])) {
    const rand = rng(hash(`${employeeId}:${start}`))
    const activeMin = b.activeMs / 60000
    // Typing and clicking vary by bucket; roughly 1 in 12 active buckets is "reading", with very little input.
    const reading = rand() < 0.08
    const eventsPerMin = reading ? 2 + rand() * 6 : 12 + rand() * 40
    const events = Math.round(activeMin * eventsPerMin)
    const keys = Math.round(events * (0.45 + rand() * 0.25))
    const mouse = events - keys
    const s = scoreParts({ ...b, keys, mouse })
    const sec = (ms: number) => Math.round(ms / 1000)
    const appSeconds: Record<string, number> = {}
    for (const [k, v] of Object.entries(b.appMs)) appSeconds[k] = sec(v)
    out.push(s.idleBucket
      ? { employee_id: employeeId, bucket_start: new Date(start).toISOString(), app_seconds: { Idle: sec(b.activeMs + b.idleMs) }, keystrokes: 0, mouse_events: 0, active_seconds: 0, idle_seconds: sec(b.activeMs + b.idleMs), productive_seconds: 0, neutral_seconds: 0, unproductive_seconds: 0, score: 0, input_tracked: true }
      : { employee_id: employeeId, bucket_start: new Date(start).toISOString(), app_seconds: appSeconds, keystrokes: keys, mouse_events: mouse, active_seconds: sec(b.activeMs), idle_seconds: sec(b.idleMs), productive_seconds: sec(b.prodMs), neutral_seconds: sec(b.neutMs), unproductive_seconds: sec(b.unprodMs), score: s.score, input_tracked: true })
  }
  return out
}

// ------------------------------------------------------------------------------------------------ daily rows
// Productivity % uses the bucket scores when a day has them (score_minutes / bucket_minutes), and falls back to
// productive / online minutes for days recorded before 5-minute buckets existed.
export type StatLike = { online_minutes: number; productive_minutes: number; score_minutes?: number | null; bucket_minutes?: number | null }
const scored = (r: StatLike) => Number(r.bucket_minutes ?? 0) > 0
export const statNum = (r: StatLike) => (scored(r) ? Number(r.score_minutes ?? 0) : r.productive_minutes)
export const statDen = (r: StatLike) => (scored(r) ? Number(r.bucket_minutes) : r.online_minutes)
export const prodPctOf = (rows: StatLike[]) => {
  const den = rows.reduce((a, r) => a + statDen(r), 0)
  return den > 0 ? (rows.reduce((a, r) => a + statNum(r), 0) / den) * 100 : 0
}

