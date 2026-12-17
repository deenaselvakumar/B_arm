'use client'

import { useMemo, useState } from 'react'
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import { LEVEL_LABEL, agoText, alerts, dayInfos, lastActive, onTimeStreak, statByDate, type Insight, type Level, type ReportCtx } from '@/lib/userReport'
import { bucketHoursOf, hasBuckets, prodPctOrNull, type BucketRow } from '@/lib/scoring'
import type { Category } from '@/lib/types'
import { Card, InfoTip, Segmented, basedOnText, hoursText, scoreText, stampIST } from './ui'

const DOT: Record<Insight['tone'], string> = { good: 'bg-green-500', warn: 'bg-amber-500', bad: 'bg-red-500', info: 'bg-indigo-500' }
const onlineOf = (s: { active_minutes: number; idle_minutes: number; online_minutes: number }) => (s.active_minutes + s.idle_minutes) || s.online_minutes

export function InsightList({ items, empty }: { items: Insight[]; empty?: string }) {
  if (!items.length) return <p className="text-sm text-gray-500">{empty ?? 'Nothing to show.'}</p>
  return (
    <ul className="space-y-3">
      {items.map((h, i) => (
        <li key={i} className="flex gap-3">
          <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${DOT[h.tone]}`} />
          <div><p className="text-sm font-medium text-gray-900">{h.title}</p><p className="text-xs text-gray-600">{h.detail}</p></div>
        </li>
      ))}
    </ul>
  )
}

export function HighlightsCard({ items, range }: { items: Insight[]; range: string }) {
  return <Card testId="highlights" title={<span className="flex items-center gap-2">Highlights <span className="text-xs font-normal text-gray-500">{range}</span></span>}><InsightList items={items} /></Card>
}

export function AlertsCard({ ctx, buckets }: { ctx: ReportCtx; buckets: BucketRow[] }) {
  const items = useMemo(() => alerts(ctx, buckets), [ctx, buckets])
  return <Card testId="alerts" title={<span className="flex items-center gap-2">Alerts<InfoTip label="Alerts">Late today, idle for more than 30 minutes while punched in, low-productivity days (average 5-minute score below 50% over 2h+ of tracked data) and missing punch-outs from the last 7 days.</InfoTip></span>}><InsightList items={items} empty="No alerts. All good." /></Card>
}

export function TodaySummary({ ctx, buckets, latestEnd, onReport }: { ctx: ReportCtx; buckets: BucketRow[]; latestEnd: string | null; onReport: () => void }) {
  const infos = useMemo(() => dayInfos(ctx), [ctx])
  const stat = statByDate(ctx).get(ctx.today)
  const info = infos.get(ctx.today)
  const online = stat ? onlineOf(stat) : 0
  const todayScore = stat && hasBuckets(stat) ? prodPctOrNull([stat]) : null
  const todayHours = stat ? bucketHoursOf([stat]) : 0
  const unprod = stat?.unproductive_minutes ?? 0
  const idle = stat?.idle_minutes ?? 0
  const prod = stat?.productive_minutes ?? 0
  const neutral = Math.max(0, online - prod - unprod - idle)
  const share = (v: number) => (online > 0 ? (v / online) * 100 : 0)
  const la = lastActive(ctx, buckets, latestEnd)
  const lastOut = [...ctx.punches].filter((p) => p.punch_type === 'out').sort((a, b) => b.punch_time.localeCompare(a.punch_time))[0]
  const streak = useMemo(() => onTimeStreak(ctx), [ctx])
  return (
    <Card testId="today-summary" title="Today's Summary" actions={<button type="button" onClick={onReport} className="text-sm text-indigo-600 hover:underline">View Full Report</button>}>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-xs text-gray-500">Work time today</dt><dd className="font-semibold text-gray-900" data-testid="work-today">{info ? hoursText(info.workedMin) : '0h 00m'}</dd></div>
        <div className="col-span-2" data-testid="today-productivity">
          <dt className="text-xs text-gray-500 flex items-center gap-1">Productivity today<InfoTip label="Productivity today">Productivity % = average of 5-minute scores. Each 5-min score = app category x activity (keys typed + mouse events + scroll notches). Idle 5-min blocks score 0.</InfoTip></dt>
          <dd className="font-semibold text-gray-900"><span data-testid="today-productivity-value">{scoreText(todayScore, 1)}</span> <span className="text-xs font-normal text-gray-500" data-testid="today-productivity-basis">{basedOnText(todayHours)}</span></dd>
        </div>
        <div><dt className="text-xs text-gray-500">On-time streak</dt><dd className="font-semibold text-gray-900" data-testid="streak">{streak} day{streak === 1 ? '' : 's'}</dd></div>
        <div><dt className="text-xs text-gray-500">Last active</dt><dd className="text-gray-900">{agoText(la.minutesAgo)}</dd></div>
        <div><dt className="text-xs text-gray-500">Last logout</dt><dd className="text-gray-900">{lastOut ? stampIST(lastOut.punch_time) : 'None yet'}</dd></div>
      </dl>
      <div className="mt-4">
        <div className="flex h-3 rounded-full overflow-hidden bg-gray-100" role="img" aria-label={`Productive ${share(prod).toFixed(0)}%, idle ${share(idle).toFixed(0)}%, unproductive ${share(unprod).toFixed(0)}%`}>
          <span style={{ width: `${share(prod)}%`, background: '#16a34a' }} />
          <span style={{ width: `${share(neutral)}%`, background: '#9ca3af' }} />
          <span style={{ width: `${share(unprod)}%`, background: '#dc2626' }} />
          <span style={{ width: `${share(idle)}%`, background: '#f59e0b' }} />
        </div>
        <p className="text-[11px] text-gray-500 mt-1">Time by app category</p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 mt-1 text-xs text-gray-600">
          <li><span className="inline-block w-2 h-2 rounded-full bg-green-600 mr-1" />Productive {share(prod).toFixed(0)}%</li>
          <li><span className="inline-block w-2 h-2 rounded-full bg-amber-500 mr-1" />Idle {share(idle).toFixed(0)}%</li>
          <li><span className="inline-block w-2 h-2 rounded-full bg-red-600 mr-1" />Unproductive {share(unprod).toFixed(0)}%</li>
          <li><span className="inline-block w-2 h-2 rounded-full bg-gray-400 mr-1" />Neutral {share(neutral).toFixed(0)}%</li>
        </ul>
        {online === 0 && <p className="text-xs text-gray-500 mt-2">No tracked time yet today.</p>}
      </div>
    </Card>
  )
}

export function ProductivityDonut({ ctx, month }: { ctx: ReportCtx; month: string }) {
  const t = ctx.stats.filter((s) => s.stat_date.startsWith(month) && s.present).reduce((a, s) => {
    const on = onlineOf(s)
    a.prod += s.productive_minutes; a.unprod += s.unproductive_minutes; a.idle += s.idle_minutes; a.online += on
    return a
  }, { prod: 0, unprod: 0, idle: 0, online: 0 })
  const neutral = Math.max(0, t.online - t.prod - t.unprod - t.idle)
  const data = [{ name: 'Productive', value: t.prod, color: '#16a34a' }, { name: 'Neutral', value: neutral, color: '#9ca3af' }, { name: 'Unproductive', value: t.unprod, color: '#dc2626' }, { name: 'Idle', value: t.idle, color: '#f59e0b' }].filter((d) => d.value > 0)
  const monthStats = ctx.stats.filter((s) => s.stat_date.startsWith(month) && hasBuckets(s))
  const productivity = prodPctOrNull(monthStats)
  const hours = bucketHoursOf(monthStats)
  return (
    <Card testId="productivity-donut" title={<span className="flex items-center gap-2">Productivity Analysis<InfoTip label="Productivity Analysis">Productivity % = average of 5-minute scores. Each 5-min score = app category x activity (keys typed + mouse events + scroll notches). Idle 5-min blocks score 0. The ring splits tracked time by app category.</InfoTip></span>}>
      {t.online === 0 ? <p className="text-sm text-gray-500 py-8 text-center">No tracked time this month.</p> : (
        <div className="flex flex-wrap items-center gap-6">
          <div className="relative w-44 h-44">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart><Pie data={data} dataKey="value" innerRadius={55} outerRadius={80} paddingAngle={2} stroke="none">{data.map((d) => <Cell key={d.name} fill={d.color} />)}</Pie>
                <Tooltip formatter={(v: number, n: string) => [hoursText(v), n]} /></PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className={`${productivity == null ? 'text-base' : 'text-2xl'} font-bold text-gray-900`} data-testid="donut-value">{scoreText(productivity)}</span>
              <span className="text-xs text-gray-500" data-testid="donut-basis">{productivity == null ? 'avg 5-min score' : basedOnText(hours).replace('Based on ', '')}</span>
            </div>
          </div>
          <ul className="text-sm space-y-1">
            {data.map((d) => <li key={d.name} className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full" style={{ background: d.color }} />{d.name}<span className="text-gray-500">{hoursText(d.value)}</span></li>)}
          </ul>
        </div>
      )}
      <div className="mt-4 pt-3 border-t border-gray-100">
        <p className="text-xs font-medium text-gray-600 mb-1">Activity level (5-minute score)</p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600">
          {([4, 3, 2, 1, 0] as Level[]).map((l) => <li key={l} className="flex items-center gap-1"><span className={`inline-block w-4 h-3 rounded-sm tl-l${l}`} />{LEVEL_LABEL[l]}</li>)}
        </ul>
      </div>
    </Card>
  )
}

export interface UsageRow { app: string; url: string | null; category: Category; minutes: number }
const CAT: Record<Category, string> = { productive: 'bg-green-100 text-green-800', neutral: 'bg-gray-100 text-gray-700', unproductive: 'bg-red-100 text-red-700' }

export function AppsCard({ rows, subtitle, limit = 10 }: { rows: UsageRow[]; subtitle: string; limit?: number }) {
  const [kind, setKind] = useState<'All' | 'Apps' | 'Websites'>('All')
  const filtered = rows.filter((r) => (kind === 'All' ? true : kind === 'Websites' ? !!r.url : !r.url))
  const total = filtered.reduce((a, r) => a + r.minutes, 0)
  return (
    <Card testId="apps-card" title={<span className="flex items-center gap-2">Apps &amp; Websites <span className="text-xs font-normal text-gray-500">{subtitle}</span></span>} actions={<Segmented value={kind} options={['All', 'Apps', 'Websites'] as const} onChange={setKind} />}>
      {filtered.length === 0 ? <p className="text-sm text-gray-500 py-6 text-center">No app usage recorded.</p> : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-gray-500"><th className="pb-2 font-medium">Name</th><th className="pb-2 font-medium">Category</th><th className="pb-2 font-medium text-right">Time</th><th className="pb-2 font-medium text-right w-24">Share</th></tr></thead>
          <tbody className="divide-y divide-gray-100">
            {filtered.slice(0, limit).map((r) => (
              <tr key={`${r.app}|${r.url}|${r.category}`}>
                <td className="py-2 text-gray-900">{r.url ?? r.app}{r.url && <span className="text-xs text-gray-500"> · {r.app}</span>}</td>
                <td className="py-2"><span className={`px-2 py-0.5 rounded-full text-xs ${CAT[r.category]}`}>{r.category}</span></td>
                <td className="py-2 text-right text-gray-700">{hoursText(r.minutes)}</td>
                <td className="py-2 text-right text-gray-700">{total ? ((r.minutes / total) * 100).toFixed(0) : 0}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  )
}
