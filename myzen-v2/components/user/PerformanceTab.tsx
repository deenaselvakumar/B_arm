'use client'

import { useMemo } from 'react'
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'
import { ExportButtons } from '@/components/Controls'
import { downloadRows, type ExportFormat } from '@/lib/export'
import { monthOf, monthlySummary, previousMonth, scoreTone, teamRank, type ReportCtx } from '@/lib/userReport'
import { monthTitle } from './MonthNav'
import { Card, InfoTip, NO_DATA, TONE_TEXT, WELLNESS_CHIP, pctText, scoreText } from './ui'

const num = (v: number | null) => (v == null ? '' : +v.toFixed(1))

export default function PerformanceTab({ ctx, team }: { ctx: ReportCtx; team: ReportCtx[] }) {
  const cur = monthOf(ctx.today)
  const months = useMemo(() => { const a = previousMonth(cur); return [cur, a, previousMonth(a)] }, [cur])
  const rows = useMemo(() => monthlySummary(ctx, months), [ctx, months])
  const rank = useMemo(() => teamRank(team, ctx.emp.id, cur), [team, ctx.emp.id, cur])
  const prevRank = useMemo(() => teamRank(team, ctx.emp.id, months[1]), [team, ctx.emp.id, months])
  const [now, before] = rows
  const metrics = [['Capacity', 'capacity'], ['Productivity', 'productivity'], ['Attendance', 'attendance'], ['Performance', 'performance']] as const

  const exportRows = (f: ExportFormat) => downloadRows(
    [['Month', 'Capacity %', 'Productivity %', 'Attendance %', 'Performance %', 'Wellness', 'Change vs previous month (pts)'], ...rows.map((r) => [r.month, num(r.capacity), num(r.productivity), num(r.attendance), num(r.performance), r.wellness, r.delta ?? ''])],
    `performance_${ctx.emp.name.replace(/\W+/g, '_')}`, f, 'Performance')

  return (
    <div className="space-y-6" data-testid="performance-tab">
      <Card title={<span className="flex items-center gap-2">Performance Summary<InfoTip label="Performance">Performance = (Capacity + Productivity) ÷ 2, where Productivity = average of 5-minute scores (no 5-minute data = No data). Capacity = min(100, online hours ÷ expected hours × 100), expected hours = completed working days × shift hours. Same figure as the header.</InfoTip></span>}
        actions={<ExportButtons onExport={exportRows} />}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="performance-table">
            <thead><tr className="text-left text-xs text-gray-500"><th className="pb-2 font-medium">Month</th><th className="pb-2 font-medium">Capacity</th><th className="pb-2 font-medium">Productivity <span className="font-normal">(avg 5-min score)</span></th><th className="pb-2 font-medium">Attendance</th><th className="pb-2 font-medium">Performance</th><th className="pb-2 font-medium">Wellness</th><th className="pb-2 font-medium">5-min data</th><th className="pb-2 font-medium">Change</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => (
                <tr key={r.month} data-testid={`perf-${r.month}`}>
                  <td className="py-2.5 font-medium text-gray-900">{monthTitle(r.month)}{r.month === cur && <span className="ml-2 text-xs text-gray-500">(so far)</span>}</td>
                  {([r.capacity, r.productivity, r.attendance, r.performance] as (number | null)[]).map((v, i) => <td key={i} className={`py-2.5 font-semibold ${v == null ? 'text-gray-400' : TONE_TEXT[scoreTone(v)]}`}>{i === 0 || i === 2 ? pctText(v) : scoreText(v)}</td>)}
                  <td className="py-2.5"><span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${WELLNESS_CHIP[r.wellness]}`}>{r.wellness}</span></td>
                  <td className="py-2.5 text-gray-600">{r.bucketHours > 0 ? `${r.bucketHours.toFixed(1)} h` : NO_DATA}</td>
                  <td className="py-2.5 text-gray-700">{r.delta == null ? '-' : `${r.delta > 0 ? '+' : ''}${r.delta} pts`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid lg:grid-cols-2 gap-6">
        <Card title="Month over month" testId="mom">
          <ul className="space-y-3">
            {metrics.map(([label, key]) => {
              const a = now[key], b = before[key]
              const d = a != null && b != null ? a - b : null
              return (
                <li key={key} className="flex items-center justify-between text-sm">
                  <span className="text-gray-700">{label}</span>
                  <span className="flex items-center gap-3"><span className="text-gray-500">{pctText(b)}</span><span className="text-gray-400">→</span><span className={`font-semibold ${a == null ? 'text-gray-400' : TONE_TEXT[scoreTone(a)]}`}>{pctText(a)}</span>
                    <span className={`flex items-center w-16 justify-end text-xs ${d == null ? 'text-gray-400' : d > 0.05 ? 'text-green-700' : d < -0.05 ? 'text-red-700' : 'text-gray-500'}`}>
                      {d == null ? '-' : d > 0.05 ? <ArrowUpRight className="w-3.5 h-3.5" /> : d < -0.05 ? <ArrowDownRight className="w-3.5 h-3.5" /> : <Minus className="w-3.5 h-3.5" />}{d == null ? '' : `${d > 0 ? '+' : ''}${d.toFixed(1)}`}
                    </span></span>
                </li>
              )
            })}
          </ul>
          <p className="text-xs text-gray-500 mt-3">{monthTitle(months[1])} → {monthTitle(cur)} (so far). Percentage points.</p>
        </Card>

        <Card title={<span className="flex items-center gap-2">Team rank<InfoTip label="Team rank">Rank by Performance among the employees mapped to this manager. Percentile = share of teammates this employee is ahead of.</InfoTip></span>} testId="team-rank">
          {!rank ? <p className="text-sm text-gray-500">Not enough data to rank this month.</p> : (
            <div className="space-y-3 text-sm">
              <p className="text-3xl font-bold text-gray-900" data-testid="rank-value">#{rank.rank} <span className="text-base font-normal text-gray-500">of {rank.of}</span></p>
              <p className="text-gray-700">Percentile <b>{rank.percentile}</b> · team average performance <b>{pctText(rank.teamAvg, 1)}</b></p>
              <div className="h-2 rounded-full bg-gray-100"><div className="h-2 rounded-full bg-indigo-500" style={{ width: `${rank.percentile}%` }} /></div>
              {prevRank && <p className="text-xs text-gray-500">{monthTitle(months[1])}: #{prevRank.rank} of {prevRank.of} (percentile {prevRank.percentile})</p>}
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}
