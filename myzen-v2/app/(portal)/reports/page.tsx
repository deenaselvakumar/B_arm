'use client'

import { useMemo, useState } from 'react'
import { FileText } from 'lucide-react'
import { Loading, useSnapshot } from '@/components/SnapshotProvider'
import { DateRange, ExportButtons, SearchBox, matches } from '@/components/Controls'
import { downloadRows, type ExportFormat } from '@/lib/export'
import {
  addDays, appUsage, attendanceCells, attendanceTotals, buildTimesheet, dateRange, istTime, prodPctOrNull, bucketHoursOf, shiftOf, staff,
} from '@/lib/derive'
import { dayFlags } from '@/lib/shift'
import type { Snapshot } from '@/lib/types'

type Report = 'summary' | 'attendance' | 'productivity' | 'apps' | 'timesheet'
// Cells are strings or numbers: numbers stay numeric in the Excel export so they can be summed.
type Cell = string | number
type Table = { title: string; file: string; head: string[]; rows: Cell[][]; note?: string }

const hours = (m: number) => +(m / 60).toFixed(2)

const PRODUCTIVITY_NOTE = 'Productivity % = time-weighted average of 5-minute scores. 5-minute score = app category (productive 1, neutral 0.5, unproductive 0; configurable in Settings) x activity (keys typed + mouse events + scroll notches per minute, full at 15 a minute); a 5-minute block with no input is idle and scores 0. Days without 5-minute data show No data. Only counts are stored, never what was typed or scrolled.'

function build(snap: Snapshot, kind: Report, from: string, to: string, q: string): Table {
  const people = staff(snap).filter((e) => matches(q, e.name, e.email, e.department, e.role))
  const range = `${from} to ${to}`
  const dates = dateRange(from, to)
  const names = new Map(people.map((e) => [e.id, e.name]))

  if (kind === 'summary') {
    return {
      title: `Summary Report (${range})`, file: `summary_${from}_${to}`,
      head: ['Employee', 'Present Days', 'Online (h)', 'Active (h)', 'Productive (h)', 'Idle (h)', 'Productivity % (avg 5-min score)', '5-min data (h)', 'Keystrokes', 'Mouse events', 'Scroll notches'],
      note: PRODUCTIVITY_NOTE,
      rows: people.map((e) => {
        const r = snap.dailyStats.filter((x) => x.employee_id === e.id && x.present && x.stat_date >= from && x.stat_date <= to)
        const sum = (k: 'online_minutes' | 'active_minutes' | 'productive_minutes' | 'idle_minutes') => r.reduce((a, x) => a + x[k], 0)
        return [e.name, r.length, hours(sum('online_minutes')), hours(sum('active_minutes')), hours(sum('productive_minutes')), hours(sum('idle_minutes')), prodPctOrNull(r) == null ? 'No data' : +prodPctOrNull(r)!.toFixed(2), +bucketHoursOf(r).toFixed(1), r.reduce((a, x) => a + (x.keystrokes ?? 0), 0), r.reduce((a, x) => a + (x.mouse_events ?? 0), 0), r.reduce((a, x) => a + (x.scroll_count ?? 0), 0)]
      }),
    }
  }

  if (kind === 'attendance') {
    return {
      title: `Attendance (${range})`, file: `attendance_${from}_${to}`,
      head: ['Employee', ...dates.map((d) => String(Number(d.slice(8)))), 'Present', 'Absent', 'Holidays', 'Leave', 'Late', 'Early out', 'Overtime (h)'],
      note: 'P = worked time, H = holiday, L = leave, A = absent, - = weekly off. Late/early use each employee\'s shift (default 09:00-18:00, grace 10 min); see Settings.',
      rows: people.map((e) => {
        const cells = attendanceCells(snap, e, dates)
        const t = attendanceTotals(cells)
        const text = cells.map((c) => {
          if (c.status === 'present') return `${c.label}${c.flags?.late ? ' (late)' : ''}${c.flags?.early ? ' (early)' : ''}`
          if (c.status === 'holiday') return 'H'
          if (c.status === 'leave') return 'L'
          if (c.status === 'weekoff') return '-'
          return c.status === 'absent' ? 'A' : ''
        })
        return [e.name, ...text, t.present, t.absent, t.holiday, t.leave, t.late, t.early, hours(t.overtimeMin)]
      }),
    }
  }

  if (kind === 'productivity') {
    return {
      title: `Productivity Report (${range}, daily)`, file: `productivity_${from}_${to}`,
      head: ['Employee', 'Date', 'Online (h)', 'Active (h)', 'Productive (h)', 'Idle (h)', 'Productivity % (avg 5-min score)', 'Keystrokes', 'Mouse events', 'Scroll notches'],
      note: PRODUCTIVITY_NOTE,
      rows: snap.dailyStats.filter((r) => names.has(r.employee_id) && r.present && r.stat_date >= from && r.stat_date <= to)
        .sort((a, b) => a.stat_date.localeCompare(b.stat_date) || names.get(a.employee_id)!.localeCompare(names.get(b.employee_id)!))
        .map((r) => [names.get(r.employee_id)!, r.stat_date, hours(r.online_minutes), hours(r.active_minutes), hours(r.productive_minutes), hours(r.idle_minutes), prodPctOrNull([r]) == null ? 'No data' : +prodPctOrNull([r])!.toFixed(2), r.keystrokes ?? 0, r.mouse_events ?? 0, r.scroll_count ?? 0]),
    }
  }

  if (kind === 'timesheet') {
    const rows: Cell[][] = []
    for (const e of people) {
      const shift = shiftOf(snap, e)
      for (const d of buildTimesheet(snap, e.id).filter((x) => x.date >= from && x.date <= to).sort((a, b) => a.date.localeCompare(b.date))) {
        const f = dayFlags(d, shift)
        rows.push([
          e.name, d.date, d.firstIn ? istTime(d.firstIn) : '', d.lastOut ? istTime(d.lastOut) : d.open ? 'in progress' : d.missingOut ? 'missing' : '',
          hours(d.breakMin), hours(d.workedMin), hours(f.overtimeMin), f.late ? `${f.lateMin}m late` : '', f.early ? `${f.earlyMin}m early` : '', d.manualHours,
          d.manual.map((m) => m.description ?? '').filter(Boolean).join('; '),
        ])
      }
    }
    return {
      title: `Timesheet (${range})`, file: `timesheet_${from}_${to}`,
      head: ['Employee', 'Date', 'Punch in', 'Punch out', 'Breaks (h)', 'Worked (h)', 'Overtime (h)', 'Late', 'Early out', 'Manual (h)', 'Manual entries'],
      note: 'Overtime = worked time (punched in minus breaks) beyond the shift length.',
      rows,
    }
  }

  const days = Math.min(14, dates.length)
  const appFrom = from > addDays(to, -13) ? from : addDays(to, -13)
  return {
    title: `Apps & URLs (${appFrom} to ${to}, active time)`, file: `apps_urls_${appFrom}_${to}`,
    head: ['Employee', 'Application', 'URL', 'Category', 'Time (min)'],
    note: days < dates.length || appFrom !== from ? 'App usage is kept for 14 days in the dashboard; older detail is in the raw tables until the retention job removes it.' : undefined,
    rows: people.flatMap((e) => appUsage(snap, e.id, appFrom, to).map((a): Cell[] => [e.name, a.app, a.url ?? '', a.category, Math.round(a.minutes)])),
  }
}

const LABELS: Record<Report, string> = { summary: 'Summary', attendance: 'Attendance', timesheet: 'Timesheet', productivity: 'Productivity', apps: 'Apps & URLs' }

export default function ReportsPage() {
  const { snap } = useSnapshot()
  const [kind, setKind] = useState<Report>('summary')
  const [range, setRange] = useState<{ from: string; to: string } | null>(null)
  const [q, setQ] = useState('')
  const today = snap?.today ?? ''
  const from = range?.from ?? (today ? `${today.slice(0, 7)}-01` : '')
  const to = range?.to ?? today
  const table = useMemo(() => (snap && from && to ? build(snap, kind, from, to, q) : null), [snap, kind, from, to, q])
  if (!snap || !table) return <Loading />

  const exportAs = (f: ExportFormat) => downloadRows([table.head, ...table.rows], table.file, f, LABELS[kind])
  const preset = (label: string, f: string, t: string) => (
    <button key={label} onClick={() => setRange({ from: f, to: t })} className="px-3 py-1.5 text-sm rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700">{label}</button>
  )
  const monthStart = `${today.slice(0, 7)}-01`
  const prevMonthEnd = addDays(monthStart, -1)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Reports</h1>
          <p className="text-gray-600 mt-1">Pick a report and a date range, search, then export as CSV or Excel.</p>
        </div>
        <ExportButtons onExport={exportAs} disabled={table.rows.length === 0} />
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {(Object.keys(LABELS) as Report[]).map((k) => (
          <button key={k} onClick={() => setKind(k)}
            className={`p-4 rounded-xl border-2 text-left ${kind === k ? 'border-blue-500 bg-blue-50' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
            <FileText className={`w-6 h-6 mb-2 ${kind === k ? 'text-blue-600' : 'text-gray-400'}`} />
            <h3 className="font-semibold text-gray-900">{LABELS[k]}</h3>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <DateRange from={from} to={to} max={today} onChange={(f, t) => setRange({ from: f, to: t })} />
        <div className="flex gap-2 pb-0.5">
          {preset('This month', monthStart, today)}
          {preset('Last 7 days', addDays(today, -6), today)}
          {preset('Last month', `${prevMonthEnd.slice(0, 7)}-01`, prevMonthEnd)}
        </div>
        <SearchBox value={q} onChange={setQ} placeholder="Search employee, team, role" />
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
        <h2 className="text-xl font-semibold text-gray-900 mb-1">{table.title}</h2>
        {table.note && <p className="text-xs text-gray-500 mb-3">{table.note}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="report-table">
            <thead>
              <tr className="border-b border-gray-200 text-left font-semibold text-gray-700">
                {table.head.map((h, i) => <th key={i} className={`py-2 px-2 whitespace-nowrap ${i === 0 ? 'sticky left-0 bg-white' : ''}`}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r, i) => (
                <tr key={i} className="border-b border-gray-100">
                  {r.map((c, j) => <td key={j} className={`py-2 px-2 whitespace-nowrap ${j === 0 ? 'font-medium text-gray-900 sticky left-0 bg-white' : 'text-gray-700'}`}>{c}</td>)}
                </tr>
              ))}
              {table.rows.length === 0 && <tr><td colSpan={table.head.length} className="py-6 text-center text-gray-500">No data for this range.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
