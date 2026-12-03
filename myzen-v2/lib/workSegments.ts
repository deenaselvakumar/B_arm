// Punch pairs and breaks split at local midnight (Asia/Kolkata, UTC+05:30 all year, no DST).
//
// A punch segment that runs across midnight is credited to each calendar day it covers: yesterday's part belongs to
// yesterday, today's part to today. The agent's working-time counter (desktop-agent/src/elapsed.js) follows the same
// rule, so the window and the portal agree.
//
// A segment that is still open from an EARLIER day (a forgotten punch-out) is not stretched over every day since: its
// first day is credited up to midnight and flagged `missingOut`, today is credited from 00:00 and flagged `open`, and
// the days in between get nothing.

const IST_OFFSET_MS = 5.5 * 3600000
const DAY_MS = 86400000

export interface PunchLike { punch_type: string; punch_time: string }
export interface Segment { start: number; end: number | null; startIso: string; endIso: string | null; abandoned?: boolean }
export interface DayCredit { workedMs: number; open: boolean; missingOut: boolean }

/** Epoch ms of 00:00 IST on the day containing `ms`. */
export const istDayStart = (ms: number) => Math.floor((ms + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS
const dayKey = (startMs: number) => new Date(startMs + IST_OFFSET_MS).toISOString().slice(0, 10)

/** in/out pairs in time order; a repeated in and a stray out are ignored; the last segment may be open. */
export function workSegments(punches: PunchLike[]): Segment[] {
  const out: Segment[] = []
  let inAt: PunchLike | null = null
  for (const p of [...punches].sort((a, b) => a.punch_time.localeCompare(b.punch_time))) {
    if (p.punch_type === 'in' && inAt !== null && dayKey(istDayStart(Date.parse(inAt.punch_time))) !== dayKey(istDayStart(Date.parse(p.punch_time)))) {
      // Never punched out and punched in again on a later day: the old segment is abandoned (missing punch-out).
      out.push({ start: Date.parse(inAt.punch_time), end: null, startIso: inAt.punch_time, endIso: null, abandoned: true })
      inAt = p
    } else if (p.punch_type === 'in' && inAt === null) inAt = p
    else if (p.punch_type === 'out' && inAt !== null) { out.push({ start: Date.parse(inAt.punch_time), end: Date.parse(p.punch_time), startIso: inAt.punch_time, endIso: p.punch_time }); inAt = null }
  }
  if (inAt !== null) out.push({ start: Date.parse(inAt.punch_time), end: null, startIso: inAt.punch_time, endIso: null })
  return out
}

/** Calls `add(day, ms)` for every IST day the interval touches. */
export function splitByDay(start: number, end: number, add: (day: string, ms: number) => void) {
  for (let d = istDayStart(start); d < end; d += DAY_MS) {
    const ms = Math.min(end, d + DAY_MS) - Math.max(start, d)
    if (ms > 0) add(dayKey(d), ms)
  }
}

export function creditWork(punches: PunchLike[], nowMs: number): Map<string, DayCredit> {
  const days = new Map<string, DayCredit>()
  const row = (day: string) => { if (!days.has(day)) days.set(day, { workedMs: 0, open: false, missingOut: false }); return days.get(day)! }
  const today = istDayStart(nowMs)
  for (const seg of workSegments(punches)) {
    if (seg.abandoned) {
      const firstDay = istDayStart(seg.start)
      row(dayKey(firstDay)).workedMs += firstDay + DAY_MS - seg.start
      row(dayKey(firstDay)).missingOut = true
      continue
    }
    if (seg.end === null && seg.start < today) {
      const firstDay = istDayStart(seg.start)
      row(dayKey(firstDay)).workedMs += firstDay + DAY_MS - seg.start
      row(dayKey(firstDay)).missingOut = true
      const t = row(dayKey(today))
      t.workedMs += nowMs - today
      t.open = true
      continue
    }
    const end = seg.end ?? nowMs
    splitByDay(seg.start, end, (day, ms) => { row(day).workedMs += ms })
    if (seg.end === null) row(dayKey(istDayStart(nowMs))).open = true
  }
  return days
}

/** Break minutes per IST day; a break that crosses midnight is split. An open break counts up to `nowMs`. */
export function creditBreaks(breaks: { break_start: string; break_end: string | null; duration_minutes?: number | null }[], nowMs: number): Map<string, number> {
  const days = new Map<string, number>()
  const today = istDayStart(nowMs)
  for (const b of breaks) {
    const start = Date.parse(b.break_start)
    let end = b.break_end ? Date.parse(b.break_end) : nowMs
    if (!b.break_end && start < today) end = istDayStart(start) + DAY_MS // an open break from an earlier day stops at its midnight
    const add = (day: string, min: number) => days.set(day, (days.get(day) ?? 0) + min)
    if (b.duration_minutes != null && istDayStart(start) === istDayStart(Math.max(start, end - 1))) add(dayKey(istDayStart(start)), b.duration_minutes)
    else splitByDay(start, Math.max(start, end), (day, ms) => add(day, ms / 60000))
  }
  return days
}
