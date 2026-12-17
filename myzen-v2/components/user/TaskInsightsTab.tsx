'use client'

import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ExportButtons } from '@/components/Controls'
import { downloadRows, type ExportFormat } from '@/lib/export'
import { monthOf, taskGroups, type ReportCtx } from '@/lib/userReport'
import MonthNav from './MonthNav'
import { Card, Empty, dayLabel } from './ui'

const COLORS = ['#4338ca', '#6366f1', '#818cf8', '#a78bfa', '#c084fc', '#f472b6', '#fb923c']

export default function TaskInsightsTab({ ctx }: { ctx: ReportCtx }) {
  const current = monthOf(ctx.today)
  const [month, setMonth] = useState(current)
  const entries = useMemo(() => ctx.timesheet.filter((t) => t.entry_date.startsWith(month)), [ctx, month])
  const groups = useMemo(() => taskGroups(entries), [entries])
  const total = groups.reduce((a, g) => a + g.hours, 0)
  const pending = entries.filter((e) => !e.approved).length
  const exportRows = (f: ExportFormat) => downloadRows(
    [['Project', 'Date', 'Task', 'Hours', 'Approved'], ...groups.flatMap((g) => g.entries.map((e) => [g.project, e.date, e.task, e.hours, e.approved ? 'yes' : 'no']))],
    `tasks_${ctx.emp.name.replace(/\W+/g, '_')}_${month}`, f, 'Tasks')

  return (
    <div className="space-y-6" data-testid="tasks-tab">
      <Card title="Task Insights" actions={<><MonthNav month={month} current={current} onChange={setMonth} /><ExportButtons onExport={exportRows} disabled={!entries.length} /></>}>
        <p className="text-xs text-gray-500 mb-4">Time the employee logged by hand in the desktop app (&quot;Log time&quot;), grouped by project. Automatic tracking is on the Productivity tab.</p>
        {entries.length === 0 ? <Empty>No timesheet entries this month.</Empty> : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
              {[['Logged hours', `${total.toFixed(1)}h`], ['Projects', String(groups.length)], ['Entries', String(entries.length)], ['Awaiting approval', String(pending)]].map(([l, v]) => (
                <div key={l} className="rounded-lg bg-indigo-50 p-3"><p className="text-xs text-indigo-700">{l}</p><p className="text-lg font-bold text-gray-900">{v}</p></div>
              ))}
            </div>
            <div data-testid="tasks-chart">
              <ResponsiveContainer width="100%" height={Math.max(160, groups.length * 44)}>
                <BarChart data={groups} layout="vertical" margin={{ left: 24, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e5e7eb" />
                  <XAxis type="number" unit="h" /><YAxis type="category" dataKey="project" width={130} />
                  <Tooltip formatter={(v: number) => [`${v.toFixed(1)}h`, 'Hours']} />
                  <Bar dataKey="hours" radius={[0, 6, 6, 0]}>{groups.map((g, i) => <Cell key={g.project} fill={COLORS[i % COLORS.length]} />)}</Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </Card>
      {groups.map((g) => (
        <Card key={g.project} title={<span className="flex items-center gap-3">{g.project}<span className="text-sm font-normal text-gray-500">{g.hours.toFixed(1)}h · {total ? ((g.hours / total) * 100).toFixed(0) : 0}% of logged time</span></span>}>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-gray-500"><th className="pb-2 font-medium">Date</th><th className="pb-2 font-medium">Task</th><th className="pb-2 font-medium text-right">Hours</th><th className="pb-2 font-medium text-right">Status</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {g.entries.sort((a, b) => b.date.localeCompare(a.date)).map((e, i) => (
                <tr key={i}><td className="py-2 text-gray-700">{dayLabel(e.date, { weekday: 'short', day: '2-digit', month: 'short' })}</td><td className="py-2 text-gray-900">{e.task}</td><td className="py-2 text-right text-gray-700">{e.hours.toFixed(2)}</td>
                  <td className="py-2 text-right"><span className={`px-2 py-0.5 rounded-full text-xs ${e.approved ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-900'}`}>{e.approved ? 'approved' : 'pending'}</span></td></tr>
              ))}
            </tbody>
          </table>
        </Card>
      ))}
    </div>
  )
}
