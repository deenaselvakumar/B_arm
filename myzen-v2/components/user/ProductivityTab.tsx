'use client'

import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Legend, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { BucketRow } from '@/lib/scoring'
import { datesBetween, hourly, istDay, monthEnd, monthOf, monthStart, scoreTone, statByDate, type ReportCtx } from '@/lib/userReport'
import MonthNav from './MonthNav'
import { AppsCard, ProductivityDonut, type UsageRow } from './Panels'
import { Card, Empty, INDIGO, TONE_BAR, dayLabel, hoursText } from './ui'

const heat = (v: number | null) => (v == null ? 'heat-0' : v >= 75 ? 'heat-4' : v >= 50 ? 'heat-3' : v >= 25 ? 'heat-2' : 'heat-1')

export default function ProductivityTab({ ctx, buckets, usage }: { ctx: ReportCtx; buckets: BucketRow[]; usage: UsageRow[] }) {
  const current = monthOf(ctx.today)
  const [month, setMonth] = useState(current)
  const stats = useMemo(() => statByDate(ctx), [ctx])
  const target = ctx.emp.productivity_target ?? ctx.config.productivityTarget
  const days = useMemo(() => datesBetween(monthStart(month), month === current ? ctx.today : monthEnd(month)).map((date) => {
    const s = stats.get(date)
    const online = s?.present ? (s.active_minutes + s.idle_minutes) || s.online_minutes : 0
    const productivity = online > 0 ? +(((s?.productive_minutes ?? 0) / online) * 100).toFixed(1) : null
    return { date, label: date.slice(8), productivity }
  }), [month, current, ctx.today, stats])
  const monthBuckets = useMemo(() => buckets.filter((b) => istDay(b.bucket_start).startsWith(month)), [buckets, month])
  const h = useMemo(() => hourly(monthBuckets), [monthBuckets])
  const hoursUsed = h.hours.filter((x) => x.tracked > 0).map((x) => x.hour)
  const hFrom = hoursUsed.length ? Math.min(...hoursUsed, 9) : 9, hTo = hoursUsed.length ? Math.max(...hoursUsed, 18) : 18
  const cols = Array.from({ length: hTo - hFrom + 1 }, (_, i) => hFrom + i)

  const totals = days.reduce((a, d) => { const s = stats.get(d.date); if (s?.present) { a.prod += s.productive_minutes; a.unprod += s.unproductive_minutes; a.idle += s.idle_minutes; a.online += (s.active_minutes + s.idle_minutes) || s.online_minutes } return a }, { prod: 0, unprod: 0, idle: 0, online: 0 })
  const neutral = Math.max(0, totals.online - totals.prod - totals.unprod - totals.idle)
  const split = [['Productive', totals.prod, 'text-green-700'], ['Neutral', neutral, 'text-gray-600'], ['Unproductive', totals.unprod, 'text-red-700'], ['Idle', totals.idle, 'text-amber-700']] as const

  return (
    <div className="space-y-6" data-testid="productivity-tab">
      <Card title="Daily productivity" actions={<MonthNav month={month} current={current} onChange={setMonth} />}>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5" data-testid="productivity-split">
          {split.map(([l, v, c]) => <div key={l} className="rounded-lg bg-indigo-50 p-3"><p className="text-xs text-indigo-700">{l}</p><p className={`text-lg font-bold ${c}`}>{hoursText(v)}</p><p className="text-xs text-gray-500">{totals.online ? ((v / totals.online) * 100).toFixed(0) : 0}% of online</p></div>)}
        </div>
        {days.every((d) => d.productivity == null) ? <Empty>No tracked days in this month.</Empty> : (
          <div data-testid="daily-productivity-chart">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={days} margin={{ left: -12, right: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis dataKey="label" /><YAxis domain={[0, 100]} unit="%" />
                <Tooltip formatter={(v: number) => [`${v}%`, 'Productivity']} labelFormatter={(l) => `${dayLabel(`${month}-${l}`)}`} />
                <ReferenceLine y={target} stroke="#16a34a" strokeDasharray="5 4" label={{ value: `Target ${target}%`, position: 'insideTopRight', fontSize: 11, fill: '#16a34a' }} />
                <Bar dataKey="productivity" radius={[4, 4, 0, 0]}>{days.map((d) => <Cell key={d.date} fill={d.productivity == null ? 'transparent' : TONE_BAR[scoreTone(d.productivity)]} />)}</Bar>
              </BarChart>
            </ResponsiveContainer>
            <p className="text-xs text-gray-500">Bars: green at or above 75%, amber 50-75%, red below 50%. Productivity = productive ÷ online time.</p>
          </div>
        )}
      </Card>

      <div className="grid lg:grid-cols-2 gap-6">
        <ProductivityDonut ctx={ctx} month={month} />
        <AppsCard rows={usage} subtitle="Last 14 days" />
      </div>

      <Card title="Hourly activity heatmap" testId="heatmap">
        {h.matrix.length === 0 ? <Empty>No 5-minute activity in this month yet.</Empty> : (
          <div className="overflow-x-auto">
            <table className="text-xs border-separate border-spacing-1">
              <thead><tr><th />{cols.map((c) => <th key={c} className="font-normal text-gray-500 w-8">{String(c).padStart(2, '0')}</th>)}</tr></thead>
              <tbody>
                {h.matrix.map((r) => (
                  <tr key={r.date}><th className="font-normal text-gray-600 pr-2 text-right whitespace-nowrap">{dayLabel(r.date, { weekday: 'short', day: '2-digit' })}</th>
                    {cols.map((c) => <td key={c} title={r.scores[c] == null ? 'No data' : `${dayLabel(r.date)} ${String(c).padStart(2, '0')}:00 - score ${Math.round(r.scores[c]!)}%`} className={`h-6 w-8 rounded ${heat(r.scores[c])}`} />)}</tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-gray-500 mt-2">Average 5-minute activity score per hour (IST), from the 5-minute data kept for this employee. Darker = more productive activity.</p>
          </div>
        )}
      </Card>

      <Card title="Keystrokes & mouse events per hour" testId="input-chart">
        {h.matrix.length === 0 ? <Empty>No input counts yet. Only counts are stored, never what was typed.</Empty> : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={h.hours.filter((x) => x.hour >= hFrom && x.hour <= hTo).map((x) => ({ hour: `${String(x.hour).padStart(2, '0')}h`, Keystrokes: x.keystrokes, 'Mouse events': x.mouse }))} margin={{ left: -4, right: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis dataKey="hour" /><YAxis /><Tooltip /><Legend />
              <Bar dataKey="Keystrokes" fill={INDIGO} radius={[3, 3, 0, 0]} /><Bar dataKey="Mouse events" fill="#f472b6" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </Card>
    </div>
  )
}
