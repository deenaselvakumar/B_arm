// "Current working time" and "All breaks duration", derived from wall-clock timestamps only.
//
// Nothing here counts ticks. The punches and breaks are persisted by the agent (store.js, synced to the portal) and the
// window recomputes both numbers from them on every render, so a reload, a closed window, an agent restart or a laptop
// sleep can never reset or skew the counter. Shared by the agent (Node) and the window (browser); see ui/index.html.
//
// Day rules (the day is the calendar day in the agent timezone, Asia/Kolkata by default; every "day" counter starts
// fresh at its 00:00)
//   - Working time of a day = punched-in time inside [00:00, 24:00) of that day (for today: up to now), minus the
//     breaks inside the same window. A segment that runs across midnight is split there: yesterday's part belongs to
//     yesterday, today's part to today. Punched out, the number is the day's total so far (0 on a fresh day).
//   - A punch that is still open from an EARLIER day (forgot to punch out) is "stale": `staleSince` tells the UI to
//     ask for a punch-out and a time log. Its earlier days are not stretched over every day in between: it is credited
//     to its first day (until midnight) and to today (from 00:00) only.
//   - Breaks only count while punched in; an open break runs until now (or until the punch-out that ended its session).
;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  if (typeof window !== 'undefined') window.Elapsed = api
})(this, function () {
  const DAY_MS = 86400000

  /** Epoch ms of 00:00 on the calendar day containing `ts` in `tz`. */
  function dayStartMs(ts, tz) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts))
    const g = (type) => Number(parts.find((p) => p.type === type).value)
    return ts - (((g('hour') * 60 + g('minute')) * 60 + g('second')) * 1000) - (((ts % 1000) + 1000) % 1000)
  }

  /** Epoch ms of the next local midnight after `ts` (DST-safe: lands inside the next day, then snaps to its start). */
  function nextMidnightMs(ts, tz) {
    return dayStartMs(dayStartMs(ts, tz) + DAY_MS + 3 * 3600000, tz)
  }

  /**
   * Compact, JSON-friendly clock data from the persisted punches ({ type, time }) and breaks ({ start, end|null }).
   * `keepDays` limits how far back intervals are kept (default: yesterday and today, all the live counters need).
   */
  function buildClock(punches, breaks, tz, nowMs, keepDays = 1) {
    const keepFrom = keepDays === Infinity ? -Infinity : dayStartMs(nowMs, tz) - keepDays * DAY_MS
    const work = []
    let inAt = null
    for (const p of [...punches].sort((a, b) => a.time - b.time)) {
      if (p.type === 'in' && inAt !== null && dayStartMs(inAt, tz) !== dayStartMs(p.time, tz)) {
        // Never punched out and punched in again on a later day: the old segment ends at its own midnight.
        work.push([inAt, nextMidnightMs(inAt, tz)])
        inAt = p.time
      } else if (p.type === 'in' && inAt === null) inAt = p.time
      else if (p.type === 'out' && inAt !== null) { work.push([inAt, p.time]); inAt = null }
    }
    if (inAt !== null) work.push([inAt, null])
    const brk = breaks.map((b) => {
      let end = b.end ?? null
      if (end === null) {
        // An open break belongs to the session it started in: it stops at that session's punch-out, and a break with
        // no session around it (stale data) counts for nothing.
        const w = work.find(([s, e]) => b.start >= s && (e === null || b.start < e))
        end = w ? w[1] : b.start
      }
      return [b.start, end]
    })
    const recent = (iv) => iv[1] === null || iv[1] >= keepFrom
    return { tz, work: work.filter(recent), breaks: brk.filter(recent) }
  }

  const clip = (ivs, from, to) => ivs
    .map(([s, e]) => [Math.max(s, from), Math.min(e ?? to, to)])
    .filter(([s, e]) => e > s)

  function merge(ivs) {
    const out = []
    for (const [s, e] of [...ivs].sort((a, b) => a[0] - b[0])) {
      const last = out[out.length - 1]
      if (last && s <= last[1]) last[1] = Math.max(last[1], e)
      else out.push([s, e])
    }
    return out
  }
  const total = (ivs) => ivs.reduce((a, [s, e]) => a + (e - s), 0)
  const overlap = (a, b) => {
    let sum = 0
    for (const [s1, e1] of a) for (const [s2, e2] of b) sum += Math.max(0, Math.min(e1, e2) - Math.max(s1, s2))
    return sum
  }

  /**
   * { workedMs, breakMs, punchedIn, openSince, staleSince } for the calendar day containing `dayMs` (default: now).
   *   workedMs / breakMs  that day only, recomputed from timestamps; for a past day the whole day, for today up to now
   *   openSince           punch-in time of the open session, or null
   *   staleSince          same, when that session began before today (prompt to punch out and log time), else null
   */
  function workingTime(clock, nowMs, dayMs = nowMs) {
    const empty = { workedMs: 0, breakMs: 0, punchedIn: false, openSince: null, staleSince: null }
    if (!clock) return empty
    const today = dayStartMs(nowMs, clock.tz)
    const from = dayStartMs(dayMs, clock.tz)
    const to = Math.min(nowMs, nextMidnightMs(from, clock.tz))
    const open = clock.work.find((iv) => iv[1] === null)
    const firstDay = open ? dayStartMs(open[0], clock.tz) : null
    const ivs = clock.work.filter((iv) => iv[1] !== null || from >= today || from === firstDay)
    const work = merge(clip(ivs, from, to))
    const brk = merge(clip(clock.breaks, from, to))
    return {
      workedMs: Math.max(0, total(work) - overlap(work, brk)),
      breakMs: overlap(work, brk),
      punchedIn: !!open,
      openSince: open ? open[0] : null,
      staleSince: open && open[0] < today ? open[0] : null,
    }
  }

  return { dayStartMs, nextMidnightMs, buildClock, workingTime }
})
