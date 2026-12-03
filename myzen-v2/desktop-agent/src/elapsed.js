// "Current working time" and "All breaks duration", derived from wall-clock timestamps only.
//
// Nothing here counts ticks. The punches and breaks are persisted by the agent (store.js, synced to the portal) and the
// window recomputes both numbers from them on every render, so a reload, a closed window, an agent restart or a laptop
// sleep can never reset or skew the counter. Shared by the agent (Node) and the window (browser); see ui/index.html.
//
// Rules
//   - Working time = time punched in, minus break time, counted from 00:00 (agent timezone) of the CURRENT day.
//   - A session that began on an earlier day (forgot to punch out, or a shift across midnight) therefore shows today's
//     time since 00:00 instead of 0, and `staleSince` tells the UI to prompt for a punch-out and a time log.
//   - Breaks that are still open run until `now`. Break time inside the punched-in span only is subtracted.
;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  if (typeof window !== 'undefined') window.Elapsed = api
})(this, function () {
  const DAY_MS = 86400000

  /** Epoch ms of 00:00 on the calendar day containing `ts` in `tz` (DST days can be off by the DST step). */
  function dayStartMs(ts, tz) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts))
    const g = (type) => Number(parts.find((p) => p.type === type).value)
    return ts - (((g('hour') * 60 + g('minute')) * 60 + g('second')) * 1000) - (((ts % 1000) + 1000) % 1000)
  }

  /**
   * Compact, JSON-friendly clock data from the persisted punches ({ type, time }) and breaks ({ start, end|null }).
   * Only what can matter today is kept: intervals that end after the start of the previous day, plus anything open.
   */
  function buildClock(punches, breaks, tz, nowMs) {
    const keepFrom = dayStartMs(nowMs, tz) - DAY_MS
    const work = []
    let inAt = null
    for (const p of [...punches].sort((a, b) => a.time - b.time)) {
      if (p.type === 'in' && inAt === null) inAt = p.time
      else if (p.type === 'out' && inAt !== null) { work.push([inAt, p.time]); inAt = null }
    }
    if (inAt !== null) work.push([inAt, null])
    const brk = breaks.map((b) => [b.start, b.end ?? null])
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
   * { workedMs, breakMs, punchedIn, openSince, staleSince }
   *   workedMs / breakMs  today (since 00:00), recomputed from timestamps
   *   openSince           punch-in time of the open session, or null
   *   staleSince          same, when that session began on an earlier day (prompt to punch out and log time), else null
   */
  function workingTime(clock, nowMs) {
    const empty = { workedMs: 0, breakMs: 0, punchedIn: false, openSince: null, staleSince: null }
    if (!clock) return empty
    const from = dayStartMs(nowMs, clock.tz)
    const work = merge(clip(clock.work, from, nowMs))
    const brk = merge(clip(clock.breaks, from, nowMs))
    const open = clock.work.find((iv) => iv[1] === null)
    return {
      workedMs: Math.max(0, total(work) - overlap(work, brk)),
      breakMs: total(brk),
      punchedIn: !!open,
      openSince: open ? open[0] : null,
      staleSince: open && open[0] < from ? open[0] : null,
    }
  }

  return { dayStartMs, buildClock, workingTime }
})
