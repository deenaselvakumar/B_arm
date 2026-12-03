// Rows for the "export user report" CSV / Excel: scores, wellness, daily table and the highlights of the selected month.
import { dayFlags, shiftFor } from './shift.ts'
import { hasBuckets, prodPctOrNull, statDen } from './scoring.ts'
import { dayInfos, dayKind, datesBetween, isPresent, monthEnd, monthScores, monthStart, statByDate, wellness, type ReportCtx } from './userReport.ts'

const ist = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }) : '')
const f1 = (v: number | null) => (v == null ? '' : +v.toFixed(1))

export function userReportRows(ctx: ReportCtx, month: string): (string | number)[][] {
  const sc = monthScores(ctx, month)
  const w = wellness(ctx, month === ctx.today.slice(0, 7) ? ctx.today : monthEnd(month))
  const infos = dayInfos(ctx)
  const stats = statByDate(ctx)
  const shift = shiftFor(ctx.emp, ctx.config)
  const last = month === ctx.today.slice(0, 7) ? ctx.today : monthEnd(month)
  const rows: (string | number)[][] = [
    ['MyZenV2 user report'], ['Employee', ctx.emp.name], ['Email', ctx.emp.email], ['Team', ctx.emp.department ?? ''], ['Month', month], [],
    ['Productivity % (avg 5-min score)', sc.productivity == null ? 'No data' : f1(sc.productivity)], ['5-min data (h)', +sc.bucketHours.toFixed(1)], ['Attendance %', f1(sc.attendance)], ['Capacity %', f1(sc.capacity)], ['Performance %', f1(sc.performance)], ['Wellness', w.status], [],
    ['Date', 'Day type', 'Status', 'Punch in (IST)', 'Punch out (IST)', 'Worked (min)', 'Break (min)', 'Online (min)', '5-min data (min)', 'Productivity % (avg 5-min score)', 'Late (min)', 'Overtime (min)'],
  ]
  for (const date of datesBetween(monthStart(month), last)) {
    const k = dayKind(ctx, date)
    const info = infos.get(date)
    const s = stats.get(date)
    const present = isPresent(ctx, date, stats, infos)
    const fl = info?.firstIn ? dayFlags(info, shift) : null
    const online = s ? (s.active_minutes + s.idle_minutes) || s.online_minutes : 0
    rows.push([date, k.kind, present ? 'present' : k.kind === 'working' && date < ctx.today ? 'absent' : '', ist(info?.firstIn ?? null), ist(info?.lastOut ?? null), info?.workedMin ?? 0, info?.breakMin ?? 0, online, s ? +statDen(s).toFixed(0) : 0, s && hasBuckets(s) ? +prodPctOrNull([s])!.toFixed(1) : 'No data', fl?.lateMin ?? 0, fl?.overtimeMin ?? 0])
  }
  return rows
}
