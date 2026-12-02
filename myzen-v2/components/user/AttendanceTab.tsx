'use client'

import { useMemo, useState } from 'react'
import { downloadRows, type ExportFormat } from '@/lib/export'
import { ExportButtons } from '@/components/Controls'
import { dayFlags, shiftFor } from '@/lib/shift'
import { datesBetween, dayInfos, dayKind, dow, isPresent, monthEnd, monthOf, monthStart, shiftHoursFor, statByDate, type ReportCtx } from '@/lib/userReport'
import MonthNav, { monthTitle } from './MonthNav'
import { Card, dayLabel, hoursText, timeIST } from './ui'

type Status = 'present' | 'late' | 'half' | 'absent' | 'leave' | 'holiday' | 'weekoff' | 'future' | 'pending'
const STYLE: Record<Status, string> = {
  present: 'bg-green-100 text-green-800', late: 'bg-amber-100 text-amber-900', half: 'bg-orange-100 text-orange-800', absent: 'bg-red-100 text-red-700',
  leave: 'bg-blue-100 text-blue-800', holiday: 'bg-purple-100 text-purple-700', weekoff: 'bg-gray-100 text-gray-600', future: 'bg-white text-gray-400', pending: 'bg-white text-gray-500',
}
const LABEL: Record<Status, string> = { present: 'Present', late: 'Late', half: 'Half day', absent: 'Absent', leave: 'Leave', holiday: 'Holiday', weekoff: 'Week off', future: '', pending: 'Not in yet' }

export default function AttendanceTab({ ctx }: { ctx: ReportCtx }) {
  const current = monthOf(ctx.today)
  const [month, setMonth] = useState(current)
  const infos = useMemo(() => dayInfos(ctx), [ctx])
  const stats = useMemo(() => statByDate(ctx), [ctx])
  const shift = shiftFor(ctx.emp, ctx.config)

  const days = useMemo(() => datesBetween(monthStart(month), monthEnd(month)).map((date) => {
    const k = dayKind(ctx, date)
    const info = infos.get(date)
    const present = isPresent(ctx, date, stats, infos)
    const flags = info?.firstIn ? dayFlags(info, shift) : null
    const worked = info?.workedMin ?? Math.round(((stats.get(date)?.online_minutes) ?? 0))
    const half = present && !info?.open && worked > 0 && worked < shiftHoursFor(ctx, date) * 60 * 0.5
    let status: Status
    if (date > ctx.today) status = 'future'
    else if (present) status = flags?.late ? 'late' : half ? 'half' : 'present'
    else if (k.kind === 'weekoff') status = 'weekoff'
    else if (k.kind === 'holiday') status = 'holiday'
    else if (k.kind === 'leave') status = 'leave'
    else status = date === ctx.today ? 'pending' : 'absent'
    return { date, k, info, flags, worked, status, present }
  }), [ctx, infos, stats, month, shift])

  const total = days.reduce((a, d) => a + d.worked, 0)
  const count = (s: Status) => days.filter((d) => d.status === s).length
  const summary = [
    ['Present days', days.filter((d) => d.present).length], ['Absent', count('absent')], ['Leave', count('leave')], ['Late arrivals', days.filter((d) => d.flags?.late).length],
    ['Early logouts', days.filter((d) => d.flags?.early).length], ['Half days', count('half')], ['Overtime', hoursText(days.reduce((a, d) => a + (d.flags?.overtimeMin ?? 0), 0))], ['Total hours', hoursText(total)],
  ] as const

  const exportRows = (f: ExportFormat) => downloadRows(
    [['Date', 'Day', 'Status', 'Punch in (IST)', 'Punch out (IST)', 'Worked (min)', 'Break (min)', 'Late (min)', 'Early (min)', 'Overtime (min)'],
      ...days.filter((d) => d.status !== 'future').map((d) => [d.date, dayLabel(d.date, { weekday: 'short' }), LABEL[d.status] || d.status, d.info?.firstIn ? timeIST(d.info.firstIn) : '', d.info?.lastOut ? timeIST(d.info.lastOut) : '', d.worked, d.info?.breakMin ?? 0, d.flags?.lateMin ?? 0, d.flags?.earlyMin ?? 0, d.flags?.overtimeMin ?? 0])],
    `attendance_${ctx.emp.name.replace(/\W+/g, '_')}_${month}`, f, 'Attendance')

  const lead = (dow(monthStart(month)) + 6) % 7
  return (
    <div className="space-y-6" data-testid="attendance-tab">
      <Card title="Attendance" actions={<><MonthNav month={month} current={current} onChange={setMonth} /><ExportButtons onExport={exportRows} /></>}>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
          {summary.map(([l, v]) => <div key={l} className="rounded-lg bg-indigo-50 p-3"><p className="text-xs text-indigo-700">{l}</p><p className="text-lg font-bold text-gray-900">{v}</p></div>)}
        </div>
        <div className="grid grid-cols-7 gap-1.5 text-center text-xs text-gray-500 mb-1">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <span key={d}>{d}</span>)}</div>
        <div className="grid grid-cols-7 gap-1.5" data-testid="attendance-calendar" aria-label={monthTitle(month)}>
          {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
          {days.map((d) => (
            <div key={d.date} data-status={d.status} title={`${dayLabel(d.date)}: ${LABEL[d.status] || '-'}${d.k.label && d.status !== 'present' ? ` (${d.k.label})` : ''}`}
              className={`rounded-lg border border-gray-200 p-1.5 min-h-[4.5rem] text-left ${STYLE[d.status]}`}>
              <div className="flex justify-between text-xs font-semibold"><span>{Number(d.date.slice(8))}</span><span className="font-normal opacity-80">{d.status === 'future' ? '' : LABEL[d.status]}</span></div>
              {d.present && d.info?.firstIn && (
                <div className="text-[10px] leading-tight mt-1">
                  <div>{timeIST(d.info.firstIn)}</div><div>{d.info.lastOut ? timeIST(d.info.lastOut) : d.info.open ? 'in progress' : 'no out'}</div>
                  <div className="font-medium">{hoursText(d.worked)}</div>
                </div>
              )}
              {!d.present && d.k.label && d.status !== 'absent' && d.status !== 'future' && <div className="text-[10px] mt-1 capitalize truncate">{d.k.label}</div>}
            </div>
          ))}
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 mt-4 text-xs text-gray-600">
          {(['present', 'late', 'half', 'absent', 'leave', 'holiday', 'weekoff'] as Status[]).map((s) => <li key={s} className="flex items-center gap-1"><span className={`inline-block w-3 h-3 rounded-sm border border-gray-200 ${STYLE[s].split(' ')[0]}`} />{LABEL[s]}</li>)}
        </ul>
      </Card>

      <Card title="Daily log">
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="attendance-table">
            <thead><tr className="text-left text-xs text-gray-500"><th className="pb-2 font-medium">Date</th><th className="pb-2 font-medium">Status</th><th className="pb-2 font-medium">In</th><th className="pb-2 font-medium">Out</th><th className="pb-2 font-medium">Worked</th><th className="pb-2 font-medium">Break</th><th className="pb-2 font-medium">Late</th><th className="pb-2 font-medium">Early</th><th className="pb-2 font-medium">Overtime</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {days.filter((d) => d.status !== 'future').reverse().map((d) => (
                <tr key={d.date}>
                  <td className="py-2 text-gray-900">{dayLabel(d.date, { weekday: 'short', day: '2-digit', month: 'short' })}</td>
                  <td className="py-2"><span className={`px-2 py-0.5 rounded-full text-xs ${STYLE[d.status]}`}>{LABEL[d.status]}</span></td>
                  <td className="py-2 text-gray-700">{d.info?.firstIn ? timeIST(d.info.firstIn) : '-'}</td>
                  <td className="py-2 text-gray-700">{d.info?.lastOut ? timeIST(d.info.lastOut) : '-'}</td>
                  <td className="py-2 text-gray-700">{d.worked ? hoursText(d.worked) : '-'}</td>
                  <td className="py-2 text-gray-700">{d.info?.breakMin ? `${d.info.breakMin}m` : '-'}</td>
                  <td className="py-2 text-gray-700">{d.flags?.late ? `${d.flags.lateMin}m` : '-'}</td>
                  <td className="py-2 text-gray-700">{d.flags?.early ? `${d.flags.earlyMin}m` : '-'}</td>
                  <td className="py-2 text-gray-700">{d.flags?.overtimeMin ? hoursText(d.flags.overtimeMin) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
