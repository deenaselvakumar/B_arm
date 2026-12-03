// Pure calculations behind the User Detail page (no I/O, so they are unit-tested with node --test).
//
//   Productivity % = average of the 5-minute scores, time-weighted over tracked buckets            (this month)
//                    5-minute score = 100 x app category factor x activity factor (keys + mouse events + scroll notches)
//                    No buckets = no number (null), never productive time / online time
//   Attendance %   = days present / working days x 100        (working days exclude week-offs, holidays and, by setting, approved leave)
//   Capacity       = min(100, online hours / expected hours x 100)   expected = completed working days x shift hours (Saturday: setting)
//   Performance    = (Capacity + Productivity) / 2
//   Wellness       = HEALTHY | OVERWORKED | UNDERUTILIZED | BURNOUT RISK from the last 14 days (thresholds are settings)
// All dates are IST calendar days (YYYY-MM-DD).

import { dayFlags, istMinuteOfDay, shiftFor, toMin } from './shift.ts'
import { hasBuckets, prodPctOrNull, statDen, statNum, type BucketRow } from './scoring.ts'
import type { BreakRow, DailyStatRow, EmployeeRow, HolidayRow, LeaveRow, PunchRow, SnapshotConfig, TimesheetEntryRow } from './types.ts'

export interface ReportCtx {
  today: string
  now: string // ISO instant
  config: SnapshotConfig
  emp: EmployeeRow
  stats: DailyStatRow[]
  punches: PunchRow[]
  breaks: BreakRow[]
  timesheet: TimesheetEntryRow[]
  holidays: HolidayRow[]
  leaves: LeaveRow[]
}

// ------------------------------------------------------------------------------------------------ dates
export const istDay = (iso: string | Date) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
export const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export const dow = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()
export const mondayOf = (date: string) => addDays(date, -((dow(date) + 6) % 7))
export const weekDates = (monday: string) => Array.from({ length: 7 }, (_, i) => addDays(monday, i))
export const monthOf = (date: string) => date.slice(0, 7)
export const monthStart = (month: string) => `${month}-01`
export const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}
export const datesBetween = (from: string, to: string) => {
  const out: string[] = []
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d)
  return out
}
export const previousMonth = (month: string) => monthOf(addDays(monthStart(month), -1))

// ------------------------------------------------------------------------------------------------ day types
export type DayKind = 'working' | 'weekoff' | 'holiday' | 'leave'

export const weekOffsOf = (emp: Pick<EmployeeRow, 'week_offs'>, cfg: Pick<SnapshotConfig, 'weekOffs'>) =>
  emp.week_offs && emp.week_offs.length ? emp.week_offs : cfg.weekOffs

export function dayKind(ctx: ReportCtx, date: string): { kind: DayKind; label: string } {
  if (weekOffsOf(ctx.emp, ctx.config).includes(dow(date))) return { kind: 'weekoff', label: 'Weekly off' }
  const h = ctx.holidays.find((x) => x.holiday_date === date)
  if (h) return { kind: 'holiday', label: h.name }
  const l = ctx.leaves.find((x) => x.leave_date === date)
  if (l) return { kind: 'leave', label: l.leave_type }
  return { kind: 'working', label: '' }
}

/** A day counts towards "working days" unless it is a week-off or holiday, or (setting) approved leave. */
export const isWorkingDay = (ctx: ReportCtx, date: string) => {
  const k = dayKind(ctx, date).kind
  return k === 'working' || (k === 'leave' && !ctx.config.leaveExcluded)
}

export function shiftHoursFor(ctx: ReportCtx, date: string) {
  if (dow(date) === 6) return ctx.config.saturdayHours
  return shiftFor(ctx.emp, ctx.config).lengthMin / 60
}

// ------------------------------------------------------------------------------------------------ per-day facts
export interface DayInfo {
  date: string
  firstIn: string | null
  lastOut: string | null
  workedMin: number
  breakMin: number
  open: boolean
  missingOut: boolean
  punches: PunchRow[]
}

export function dayInfos(ctx: ReportCtx): Map<string, DayInfo> {
  const nowMs = Date.parse(ctx.now)
  const days = new Map<string, DayInfo>()
  const row = (date: string) => {
    if (!days.has(date)) days.set(date, { date, firstIn: null, lastOut: null, workedMin: 0, breakMin: 0, open: false, missingOut: false, punches: [] })
    return days.get(date)!
  }
  const sorted = [...ctx.punches].sort((a, b) => a.punch_time.localeCompare(b.punch_time))
  const by = new Map<string, PunchRow[]>()
  for (const p of sorted) by.set(istDay(p.punch_time), [...(by.get(istDay(p.punch_time)) ?? []), p])
  for (const [date, list] of by) {
    const r = row(date)
    r.punches = list
    let inAt: number | null = null
    let worked = 0
    for (const p of list) {
      const t = Date.parse(p.punch_time)
      if (p.punch_type === 'in') {
        if (inAt === null) { inAt = t; r.firstIn ??= p.punch_time }
      } else if (inAt !== null) { worked += t - inAt; inAt = null; r.lastOut = p.punch_time }
    }
    if (inAt !== null) {
      if (date === istDay(ctx.now)) { worked += nowMs - inAt; r.open = true } else r.missingOut = true
    }
    r.workedMin = Math.round(worked / 60000)
  }
  for (const b of ctx.breaks) {
    const end = b.break_end ? Date.parse(b.break_end) : nowMs
    row(istDay(b.break_start)).breakMin += b.duration_minutes ?? Math.max(0, Math.round((end - Date.parse(b.break_start)) / 60000))
  }
  for (const r of days.values()) r.workedMin = Math.max(0, r.workedMin - r.breakMin)
  return days
}

export const statByDate = (ctx: ReportCtx) => new Map(ctx.stats.map((s) => [s.stat_date, s]))
const onlineMin = (s: Pick<DailyStatRow, 'active_minutes' | 'idle_minutes' | 'online_minutes'>) => (s.active_minutes + s.idle_minutes) || s.online_minutes

export function isPresent(ctx: ReportCtx, date: string, stats = statByDate(ctx), infos = dayInfos(ctx)) {
  const s = stats.get(date)
  return !!(s && s.present && s.online_minutes > 0) || !!infos.get(date)?.firstIn
}

// ------------------------------------------------------------------------------------------------ scores
export type Tone = 'green' | 'amber' | 'red'
export const scoreTone = (v: number | null | undefined): Tone => (v == null ? 'red' : v >= 75 ? 'green' : v >= 50 ? 'amber' : 'red')

export interface MonthScores {
  month: string
  productivity: number | null
  attendance: number | null
  capacity: number | null
  performance: number | null
  /** Hours of 5-minute buckets the productivity figure is based on (0 = no data). */
  bucketHours: number
  detail: {
    scoreMin: number; bucketMin: number; onlineMin: number
    presentDays: number; workingDays: number
    onlineHours: number; expectedHours: number
  }
}

export function monthScores(ctx: ReportCtx, month: string): MonthScores {
  const stats = statByDate(ctx)
  const infos = dayInfos(ctx)
  const isCurrent = month === monthOf(ctx.today)
  const last = isCurrent ? ctx.today : monthEnd(month)
  const all = datesBetween(monthStart(month), last)

  const monthStats = all.map((d) => stats.get(d)).filter((s): s is DailyStatRow => !!s && hasBuckets(s))
  const scoreMin = monthStats.reduce((a, s) => a + statNum(s), 0)
  const bucketMin = monthStats.reduce((a, s) => a + statDen(s), 0)
  const online = all.reduce((a, d) => { const s = stats.get(d); return a + (s?.present ? onlineMin(s) : 0) }, 0)

  // Attendance: today only counts when the employee is already present, so mornings are not scored as absences.
  const denomDates = all.filter((d) => isWorkingDay(ctx, d) && (d < ctx.today || isPresent(ctx, d, stats, infos)))
  const presentDays = denomDates.filter((d) => isPresent(ctx, d, stats, infos)).length

  // Capacity: completed working days only (today excluded while the month is running).
  const completed = all.filter((d) => d < ctx.today && isWorkingDay(ctx, d))
  const expected = completed.reduce((a, d) => a + shiftHoursFor(ctx, d), 0)
  const onlineH = all.filter((d) => d < ctx.today).reduce((a, d) => { const s = stats.get(d); return a + (s?.present ? onlineMin(s) / 60 : 0) }, 0)

  const productivity = prodPctOrNull(monthStats)
  const hasData = all.some((d) => stats.has(d) || infos.has(d))
  const attendance = hasData && denomDates.length ? Math.min(100, (presentDays / denomDates.length) * 100) : null
  const capacity = expected > 0 && (online > 0 || onlineH > 0) ? Math.min(100, (onlineH / expected) * 100) : null
  // Performance = (capacity + productivity) / 2; without bucket data there is no productivity and so no performance.
  const performance = productivity == null ? null : capacity == null ? productivity : (capacity + productivity) / 2
  return {
    month, productivity, attendance, capacity, performance,
    bucketHours: bucketMin / 60,
    detail: { scoreMin, bucketMin, onlineMin: online, presentDays, workingDays: denomDates.length, onlineHours: onlineH, expectedHours: expected },
  }
}

// ------------------------------------------------------------------------------------------------ wellness
export type WellnessStatus = 'HEALTHY' | 'OVERWORKED' | 'UNDERUTILIZED' | 'BURNOUT RISK' | 'NO DATA'
export interface Wellness {
  status: WellnessStatus
  avgOnlineHours: number
  avgSharePct: number
  overtimeDays: number
  weekendDays: number
  noBreaks: boolean
  presentDays: number
  reasons: string[]
}

/** Last 14 days up to (not including) `asOf` when `asOf` is today, else up to and including `asOf`. */
export function wellness(ctx: ReportCtx, asOf: string = ctx.today): Wellness {
  const end = asOf === ctx.today ? addDays(asOf, -1) : asOf
  const dates = datesBetween(addDays(end, -13), end)
  const stats = statByDate(ctx)
  const infos = dayInfos(ctx)
  const w = ctx.config.wellness
  const days = dates.map((date) => {
    const s = stats.get(date)
    const min = s?.present ? onlineMin(s) : 0
    const k = dayKind(ctx, date).kind
    const shiftH = shiftHoursFor(ctx, date)
    return { date, min, shiftH, offDay: k === 'weekoff' || k === 'holiday', breakMin: infos.get(date)?.breakMin ?? 0 }
  })
  const present = days.filter((d) => d.min > 0)
  const base: Wellness = { status: 'NO DATA', avgOnlineHours: 0, avgSharePct: 0, overtimeDays: 0, weekendDays: 0, noBreaks: false, presentDays: present.length, reasons: [] }
  if (present.length < 3) return { ...base, reasons: ['Fewer than 3 days with activity in the last 14 days.'] }

  const workingPresent = present.filter((d) => !d.offDay)
  const sample = workingPresent.length ? workingPresent : present
  const share = (list: typeof present) => {
    const hours = list.reduce((a, d) => a + d.min / 60, 0)
    const shift = list.reduce((a, d) => a + d.shiftH, 0)
    return shift ? (hours / shift) * 100 : 0
  }
  const sharePct = share(sample)
  const otDays = (list: typeof present) => list.filter((d) => d.min / 60 - d.shiftH > w.overtimeHours).length
  const weekendDays = present.filter((d) => d.offDay).length
  const noBreaks = present.length >= 3 && present.every((d) => d.breakMin === 0)

  const overworked = sharePct > w.overworkPct || otDays(sample) >= w.overtimeDays || noBreaks
  const weekOver = (list: typeof present) => list.length >= 2 && (share(list) > w.overworkPct || otDays(list) >= Math.max(1, Math.ceil(w.overtimeDays / 2)))
  const firstWeek = sample.filter((d) => d.date <= addDays(end, -7))
  const secondWeek = sample.filter((d) => d.date > addDays(end, -7))
  const twoWeeks = weekOver(firstWeek) && weekOver(secondWeek)
  const reasons: string[] = []
  if (sharePct > w.overworkPct) reasons.push(`Average online time is ${sharePct.toFixed(0)}% of the shift (limit ${w.overworkPct}%).`)
  if (otDays(sample) >= w.overtimeDays) reasons.push(`${otDays(sample)} days with more than ${w.overtimeHours} h overtime (limit ${w.overtimeDays}).`)
  if (noBreaks) reasons.push('No breaks recorded on any working day.')
  if (twoWeeks) reasons.push('Overworked in both of the last two weeks.')
  if (weekendDays >= w.weekendDays) reasons.push(`Worked ${weekendDays} week-off/holiday days (limit ${w.weekendDays}).`)

  let status: WellnessStatus = 'HEALTHY'
  if ((overworked && twoWeeks) || weekendDays >= w.weekendDays) status = 'BURNOUT RISK'
  else if (overworked) status = 'OVERWORKED'
  else if (sharePct < w.underPct) { status = 'UNDERUTILIZED'; reasons.push(`Average online time is ${sharePct.toFixed(0)}% of the shift (limit ${w.underPct}%).`) }
  return { status, avgOnlineHours: sample.reduce((a, d) => a + d.min / 60, 0) / sample.length, avgSharePct: sharePct, overtimeDays: otDays(sample), weekendDays, noBreaks, presentDays: present.length, reasons }
}

export const wellnessTone = (s: WellnessStatus): 'green' | 'amber' | 'red' | 'gray' | 'blue' =>
  s === 'HEALTHY' ? 'green' : s === 'OVERWORKED' ? 'amber' : s === 'BURNOUT RISK' ? 'red' : s === 'UNDERUTILIZED' ? 'blue' : 'gray'

// ------------------------------------------------------------------------------------------------ streak, last active
/** Consecutive working days (ending yesterday, or today once present) whose first punch-in was within shift start + grace. */
export function onTimeStreak(ctx: ReportCtx): number {
  const infos = dayInfos(ctx)
  const shift = shiftFor(ctx.emp, ctx.config)
  let n = 0
  for (let d = ctx.today, guard = 0; guard < 120; d = addDays(d, -1), guard++) {
    if (dayKind(ctx, d).kind !== 'working') continue // week-offs, holidays and leave neither extend nor break the streak
    const info = infos.get(d)
    if (!info?.firstIn) { if (d === ctx.today) continue; break }
    if (istMinuteOfDay(info.firstIn) > shift.startMin + shift.graceMin) break
    n++
  }
  return n
}

export function lastActive(ctx: ReportCtx, buckets: BucketRow[], latestSessionEnd?: string | null): { at: string | null; minutesAgo: number | null; live: boolean } {
  let at: number | null = null
  for (const b of buckets) if (b.active_seconds > 0) at = Math.max(at ?? 0, Date.parse(b.bucket_start) + b.active_seconds * 1000)
  if (latestSessionEnd) at = Math.max(at ?? 0, Date.parse(latestSessionEnd))
  for (const p of ctx.punches) at = Math.max(at ?? 0, Date.parse(p.punch_time))
  if (ctx.emp.last_seen) at = Math.max(at ?? 0, Date.parse(ctx.emp.last_seen))
  if (at == null) return { at: null, minutesAgo: null, live: false }
  const minutesAgo = Math.max(0, Math.round((Date.parse(ctx.now) - at) / 60000))
  return { at: new Date(at).toISOString(), minutesAgo, live: minutesAgo <= 5 && ctx.emp.status !== 'offline' }
}

export const agoText = (minutes: number | null) =>
  minutes == null ? 'never' : minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} minute${minutes === 1 ? '' : 's'} ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min ago` : `${Math.floor(minutes / 1440)} day${Math.floor(minutes / 1440) === 1 ? '' : 's'} ago`

// ------------------------------------------------------------------------------------------------ trend
export interface TrendPoint { date: string; label: string; performance: number | null; productivity: number | null; capacity: number | null; online: number; target: number; team?: number | null }

export function dayScore(s: DailyStatRow | undefined, shiftHours: number) {
  if (!s || !s.present) return null
  const online = onlineMin(s)
  const productivity = prodPctOrNull([s])
  if (online <= 0 || productivity == null) return null
  const capacity = shiftHours > 0 ? Math.min(100, (online / 60 / shiftHours) * 100) : productivity
  return { productivity, capacity, performance: (productivity + capacity) / 2, online }
}

export function performanceTrend(ctx: ReportCtx, monday: string): TrendPoint[] {
  const stats = statByDate(ctx)
  const target = ctx.emp.productivity_target ?? ctx.config.productivityTarget
  return weekDates(monday).map((date) => {
    const r = dayScore(stats.get(date), shiftHoursFor(ctx, date))
    return {
      date, label: new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', timeZone: 'UTC' }),
      performance: r ? +r.performance.toFixed(1) : null, productivity: r ? +r.productivity.toFixed(1) : null, capacity: r ? +r.capacity.toFixed(1) : null,
      online: r?.online ?? 0, target,
    }
  })
}

/** Average of every teammate's daily performance, for the team comparison line. */
export function teamDayAverages(ctxs: ReportCtx[], dates: string[]): Record<string, number | null> {
  const out: Record<string, number | null> = {}
  for (const d of dates) {
    const vals = ctxs.map((c) => dayScore(statByDate(c).get(d), shiftHoursFor(c, d))?.performance).filter((x): x is number => x != null)
    out[d] = vals.length ? +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : null
  }
  return out
}

// ------------------------------------------------------------------------------------------------ timeline
export type Level = 0 | 1 | 2 | 3 | 4
export const levelOf = (b: Pick<BucketRow, 'score' | 'active_seconds'>): Level =>
  b.active_seconds <= 0 ? 0 : Number(b.score) > 75 ? 4 : Number(b.score) >= 50 ? 3 : Number(b.score) >= 25 ? 2 : 1
export const LEVEL_LABEL: Record<Level, string> = { 4: 'Above 75%', 3: '50-75%', 2: '25-50%', 1: 'Below 25%', 0: 'No activity' }

export interface BucketDetail { keys: number; mouse: number; scroll: number; activeSeconds: number; idleSeconds: number }
export interface Segment { type: 'activity' | 'break' | 'offline' | 'manual' | 'worked'; from: number; to: number; level?: Level; score?: number; app?: string; label?: string; detail?: BucketDetail }
export interface DayTimeline { date: string; kind: DayKind; label: string; segments: Segment[]; markers: { at: number; type: 'in' | 'out'; time: string }[]; hasBuckets: boolean }

const minuteOfDay = (iso: string) => istMinuteOfDay(iso)
const topApp = (b: BucketRow) => Object.entries(b.app_seconds ?? {}).sort((a, c) => c[1] - a[1])[0]?.[0]

export function dayTimeline(ctx: ReportCtx, date: string, buckets: BucketRow[], infos = dayInfos(ctx)): DayTimeline {
  const k = dayKind(ctx, date)
  const info = infos.get(date)
  const mine = buckets.filter((b) => istDay(b.bucket_start) === date)
  const segments: Segment[] = []
  const covered = new Set<number>()
  for (const b of mine) {
    const from = minuteOfDay(b.bucket_start)
    covered.add(Math.floor(from / 5))
    segments.push({ type: 'activity', from, to: from + 5, level: levelOf(b), score: Number(b.score), app: topApp(b), detail: { keys: b.keystrokes, mouse: b.mouse_events, scroll: b.scroll_count ?? 0, activeSeconds: b.active_seconds, idleSeconds: b.idle_seconds } })
  }
  const nowMin = date === istDay(ctx.now) ? minuteOfDay(ctx.now) : null
  const breaks = ctx.breaks.filter((b) => istDay(b.break_start) === date).map((b) => ({ from: minuteOfDay(b.break_start), to: b.break_end ? minuteOfDay(b.break_end) : (nowMin ?? minuteOfDay(b.break_start) + 1) }))
  for (const b of breaks) if (b.to > b.from) segments.push({ type: 'break', from: b.from, to: b.to, label: 'Break' })
  const inBreak = (m: number) => breaks.some((b) => m >= b.from && m < b.to)

  if (info?.firstIn) {
    const first = minuteOfDay(info.firstIn)
    const last = info.lastOut ? minuteOfDay(info.lastOut) : (nowMin ?? first)
    if (mine.length) {
      let runStart: number | null = null
      for (let m = Math.floor(first / 5) * 5; m <= Math.floor(last / 5) * 5; m += 5) {
        const gap = !covered.has(m / 5) && !inBreak(m) && m < last
        if (gap && runStart === null) runStart = m
        if ((!gap || m + 5 > last) && runStart !== null) { segments.push({ type: 'offline', from: runStart, to: gap ? Math.min(m + 5, last) : m, label: 'Offline' }); runStart = null }
      }
    } else if (last > first) segments.push({ type: 'worked', from: first, to: last, label: 'Punched in (no 5-minute data for this day)' })
  }
  for (const t of ctx.timesheet.filter((x) => x.entry_date === date && x.start_time && x.end_time)) {
    const from = toMin(t.start_time!), to = toMin(t.end_time!)
    if (to > from) segments.push({ type: 'manual', from, to, label: t.description || 'Manual time' })
  }
  const markers = (info?.punches ?? []).map((p) => ({ at: minuteOfDay(p.punch_time), type: p.punch_type, time: p.punch_time }))
  return { date, kind: k.kind, label: k.label, segments, markers, hasBuckets: mine.length > 0 }
}

// ------------------------------------------------------------------------------------------------ highlights and alerts
export interface Insight { tone: 'good' | 'warn' | 'bad' | 'info'; title: string; detail: string }

const fmtH = (min: number) => `${(min / 60).toFixed(1)}h`
const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })

/** Runs of idle 5-minute buckets (no input) that last at least `minMinutes`. */
export function idleSpikes(buckets: BucketRow[], minMinutes = 30) {
  const out: { date: string; from: string; minutes: number }[] = []
  const sorted = [...buckets].sort((a, b) => a.bucket_start.localeCompare(b.bucket_start))
  let run: BucketRow[] = []
  const flush = () => { if (run.length * 5 >= minMinutes) out.push({ date: istDay(run[0].bucket_start), from: run[0].bucket_start, minutes: run.length * 5 }); run = [] }
  for (const b of sorted) {
    const contiguous = run.length && Date.parse(b.bucket_start) - Date.parse(run[run.length - 1].bucket_start) === 300000
    if (b.active_seconds <= 0 && b.idle_seconds > 0) { if (run.length && !contiguous) flush(); run.push(b) } else flush()
  }
  flush()
  return out
}

export function highlights(ctx: ReportCtx, dates: string[], buckets: BucketRow[], distracting?: { app: string; minutes: number } | null): Insight[] {
  const infos = dayInfos(ctx)
  const stats = statByDate(ctx)
  const shift = shiftFor(ctx.emp, ctx.config)
  const target = ctx.emp.productivity_target ?? ctx.config.productivityTarget
  const worked = dates.filter((d) => infos.get(d)?.firstIn && d <= ctx.today)
  const flags = worked.map((d) => ({ d, f: dayFlags(infos.get(d)!, shift), info: infos.get(d)! }))
  const out: Insight[] = []

  const late = flags.filter((x) => x.f.late)
  if (late.length >= 2) out.push({ tone: 'bad', title: 'Frequent late logins', detail: `${late.length} late logins: ${late.map((x) => `${shortDate(x.d)} (+${x.f.lateMin}m)`).join(', ')}` })
  else if (late.length === 1) out.push({ tone: 'warn', title: 'Late login', detail: `${shortDate(late[0].d)}: ${late[0].f.lateMin} min after the shift start` })

  const weekStats = dates.map((d) => stats.get(d)).filter((s): s is DailyStatRow => !!s && hasBuckets(s))
  const pct = prodPctOrNull(weekStats)
  if (pct != null) {
    const based = `average 5-minute score ${pct.toFixed(0)}% over ${fmtH(weekStats.reduce((a, s) => a + statDen(s), 0))} of tracked data`
    out.push(pct >= target
      ? { tone: 'good', title: `High productivity vs ${target}% benchmark`, detail: based }
      : { tone: pct >= target - 15 ? 'warn' : 'bad', title: `Below the ${target}% benchmark`, detail: based })
  }

  const early = flags.filter((x) => x.f.early)
  if (early.length) out.push({ tone: 'warn', title: 'Early logouts', detail: early.map((x) => `${shortDate(x.d)} (-${x.f.earlyMin}m)`).join(', ') })
  const longBreaks = worked.filter((d) => (infos.get(d)?.breakMin ?? 0) > 60)
  if (longBreaks.length) out.push({ tone: 'warn', title: 'Long breaks', detail: longBreaks.map((d) => `${shortDate(d)} (${infos.get(d)!.breakMin}m)`).join(', ') })
  const ot = flags.filter((x) => x.f.overtimeMin > 0)
  if (ot.length) out.push({ tone: 'info', title: 'Overtime', detail: `${ot.length} day${ot.length === 1 ? '' : 's'}: ${ot.map((x) => `${shortDate(x.d)} (+${fmtH(x.f.overtimeMin)})`).join(', ')}` })
  const spikes = idleSpikes(buckets.filter((b) => dates.includes(istDay(b.bucket_start))))
  if (spikes.length) out.push({ tone: 'warn', title: 'Idle spikes', detail: spikes.map((x) => `${shortDate(x.date)} (${x.minutes} min)`).join(', ') })
  if (distracting && distracting.minutes >= 5) out.push({ tone: 'bad', title: 'Top distracting app', detail: `${distracting.app} - ${fmtH(distracting.minutes)} unproductive` })
  if (!out.length) out.push({ tone: 'info', title: 'Nothing notable yet', detail: 'No activity recorded for this week.' })
  return out
}

export function alerts(ctx: ReportCtx, buckets: BucketRow[]): Insight[] {
  const out: Insight[] = []
  const infos = dayInfos(ctx)
  const shift = shiftFor(ctx.emp, ctx.config)
  const today = infos.get(ctx.today)
  if (today?.firstIn) {
    const f = dayFlags(today, shift)
    if (f.late) out.push({ tone: 'warn', title: 'Late today', detail: `Punched in ${f.lateMin} min after the shift start.` })
  }
  const la = lastActive(ctx, buckets)
  if (today?.open && la.minutesAgo != null && la.minutesAgo > 30) {
    const onBreak = ctx.breaks.some((b) => !b.break_end && istDay(b.break_start) === ctx.today)
    if (!onBreak) out.push({ tone: 'bad', title: `Idle for ${agoText(la.minutesAgo).replace(' ago', '')}`, detail: 'Punched in with no activity for more than 30 minutes.' })
  }
  const stats = statByDate(ctx)
  for (const d of datesBetween(addDays(ctx.today, -7), addDays(ctx.today, -1)).reverse()) {
    const s = stats.get(d)
    const dayPct = s && statDen(s) >= 120 ? prodPctOrNull([s]) : null
    if (dayPct != null && dayPct < 50) out.push({ tone: 'warn', title: 'Low productivity day', detail: `${shortDate(d)}: average 5-minute score ${dayPct.toFixed(0)}% over ${fmtH(statDen(s!))} of tracked data.` })
    if (infos.get(d)?.missingOut) out.push({ tone: 'warn', title: 'Missing punch-out', detail: `${shortDate(d)}: no punch-out was recorded.` })
  }
  return out
}

// ------------------------------------------------------------------------------------------------ summary, ranking
export interface SummaryRow extends MonthScores { wellness: WellnessStatus; delta: number | null }

export function monthlySummary(ctx: ReportCtx, months: string[]): SummaryRow[] {
  const asc = [...months].sort()
  const rows = asc.map((m) => {
    const sc = monthScores(ctx, m)
    return { ...sc, wellness: wellness(ctx, m === monthOf(ctx.today) ? ctx.today : monthEnd(m)).status, delta: null as number | null }
  })
  rows.forEach((r, i) => { const prev = rows[i - 1]; r.delta = prev && prev.performance != null && r.performance != null ? +(r.performance - prev.performance).toFixed(1) : null })
  return rows.reverse()
}

/** Rank (1 = best) and percentile of an employee's performance among a team for one month. */
export function teamRank(ctxs: ReportCtx[], empId: string, month: string) {
  const scored = ctxs.map((c) => ({ id: c.emp.id, v: monthScores(c, month).performance })).filter((x): x is { id: string; v: number } => x.v != null).sort((a, b) => b.v - a.v)
  const idx = scored.findIndex((x) => x.id === empId)
  if (idx < 0) return null
  const below = scored.filter((x) => x.v < scored[idx].v).length
  return { rank: idx + 1, of: scored.length, percentile: scored.length > 1 ? Math.round((below / (scored.length - 1)) * 100) : 100, teamAvg: +(scored.reduce((a, x) => a + x.v, 0) / scored.length).toFixed(1) }
}

// ------------------------------------------------------------------------------------------------ productivity tab helpers
export function hourly(buckets: BucketRow[]) {
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, keystrokes: 0, mouse: 0, scroll: 0, activeMin: 0, idleMin: 0, scoreSum: 0, tracked: 0 }))
  const heat = new Map<string, number[]>()
  const cnt = new Map<string, number[]>()
  for (const b of buckets) {
    const m = minuteOfDay(b.bucket_start)
    const h = Math.floor(m / 60)
    const row = hours[h]
    row.keystrokes += b.keystrokes; row.mouse += b.mouse_events; row.scroll += b.scroll_count ?? 0
    row.activeMin += b.active_seconds / 60; row.idleMin += b.idle_seconds / 60
    const t = b.active_seconds + b.idle_seconds
    row.scoreSum += Number(b.score) * t; row.tracked += t
    const day = istDay(b.bucket_start)
    if (!heat.has(day)) { heat.set(day, Array(24).fill(0)); cnt.set(day, Array(24).fill(0)) }
    heat.get(day)![h] += Number(b.score) * t; cnt.get(day)![h] += t
  }
  const matrix = [...heat.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, v]) => ({ date, scores: v.map((x, i) => (cnt.get(date)![i] ? x / cnt.get(date)![i] : null)) }))
  return { hours: hours.map((h) => ({ ...h, avgScore: h.tracked ? h.scoreSum / h.tracked : null })), matrix }
}

export interface TaskGroup { project: string; hours: number; entries: { date: string; hours: number; task: string; approved: boolean }[] }
export function taskGroups(entries: TimesheetEntryRow[]): TaskGroup[] {
  const groups = new Map<string, TaskGroup>()
  for (const e of entries) {
    const desc = (e.description ?? '').trim()
    const m = /^\[([^\]]{1,60})\]\s*(.*)$/.exec(desc) ?? /^([^:]{1,40}):\s+(.+)$/.exec(desc)
    const project = (e.project?.trim() || (m ? m[1].trim() : '')) || 'General'
    const task = (m && !e.project ? m[2] : desc) || 'Untitled'
    const g = groups.get(project) ?? { project, hours: 0, entries: [] }
    g.hours += Number(e.hours); g.entries.push({ date: e.entry_date, hours: Number(e.hours), task, approved: e.approved })
    groups.set(project, g)
  }
  return [...groups.values()].sort((a, b) => b.hours - a.hours)
}
