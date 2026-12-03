'use client'

import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { BucketRow } from '@/lib/scoring'
import { addDays, dayInfos, dayTimeline, LEVEL_LABEL, mondayOf, weekDates, type DayTimeline, type Level, type ReportCtx, type Segment } from '@/lib/userReport'
import { Card, InfoTip, clock12, dayLabel, hhmmText, hoursText } from './ui'

const MAX_WEEKS_BACK = 4
const DAY_NAME = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })

const segClass = (s: Segment) =>
  s.type === 'activity' ? `tl-l${s.level ?? 0}` : s.type === 'break' ? 'tl-break' : s.type === 'offline' ? 'tl-offline' : s.type === 'manual' ? 'tl-manual' : 'tl-worked'

const tip = (s: Segment) => {
  const range = `${hhmmText(s.from)} - ${hhmmText(s.to)}`
  if (s.type === 'activity') {
    const d = s.detail
    return [range, s.app ? `App: ${s.app}` : 'No app',
      ...(d ? [`Keys: ${d.keys} · Mouse: ${d.mouse} · Scroll: ${d.scroll}`] : []),
      `Score: ${Math.round(s.score ?? 0)}% (${LEVEL_LABEL[(s.level ?? 0) as Level]})${d && d.activeSeconds <= 0 ? ' · idle' : ''}`]
  }
  if (s.type === 'break') return [range, 'Break']
  if (s.type === 'offline') return [range, 'Offline (punched in, no agent data)']
  if (s.type === 'manual') return [range, `Manual time: ${s.label ?? ''}`]
  return [range, s.label ?? 'Punched in']
}

export default function WeekTimeline({ ctx, buckets }: { ctx: ReportCtx; buckets: BucketRow[] }) {
  const [back, setBack] = useState(0)
  const [hover, setHover] = useState<{ date: string; left: number; lines: string[] } | null>(null)
  const monday = addDays(mondayOf(ctx.today), -7 * back)
  const dates = useMemo(() => weekDates(monday), [monday])
  const infos = useMemo(() => dayInfos(ctx), [ctx])
  const rows = useMemo(() => dates.map((d) => dayTimeline(ctx, d, buckets, infos)), [ctx, dates, buckets, infos])

  const { from, to } = useMemo(() => {
    let lo = 9 * 60, hi = 20 * 60
    for (const r of rows) {
      for (const s of r.segments) { lo = Math.min(lo, s.from); hi = Math.max(hi, s.to) }
      for (const m of r.markers) { lo = Math.min(lo, m.at); hi = Math.max(hi, m.at) }
    }
    return { from: Math.floor(lo / 60) * 60, to: Math.min(24 * 60, Math.ceil(hi / 60) * 60) }
  }, [rows])
  const span = to - from
  const pos = (m: number) => `${Math.max(0, Math.min(100, ((m - from) / span) * 100))}%`
  const width = (a: number, b: number) => `${Math.max(0.3, ((Math.min(b, to) - Math.max(a, from)) / span) * 100)}%`
  const ticks = Array.from({ length: (to - from) / 60 + 1 }, (_, i) => from + i * 60)
  const range = `${dayLabel(monday)} - ${dayLabel(addDays(monday, 6), { day: '2-digit', month: 'short', year: 'numeric' })}`
  const worked = (r: DayTimeline) => infos.get(r.date)?.workedMin ?? 0

  return (
    <Card testId="week-timeline" title={<span className="flex items-center gap-2">Daily Timeline
      <InfoTip label="Daily Timeline">Each bar is a 5-minute bucket coloured by its 5-minute score (app category x keys + mouse events + scroll notches); hover for the breakdown. Triangles mark punch-in (green) and punch-out (red). Hatched orange = break, hatched pink = punched in but no agent data, solid orange = manual time.</InfoTip></span>}
      actions={<>
        <button type="button" aria-label="Previous week" disabled={back >= MAX_WEEKS_BACK} onClick={() => setBack(back + 1)} className="p-1.5 rounded-lg border border-gray-200 hover:bg-indigo-50 disabled:opacity-40"><ChevronLeft className="w-4 h-4" /></button>
        <span className="text-sm text-gray-700 px-2" data-testid="timeline-range">{range}</span>
        <button type="button" aria-label="Next week" disabled={back === 0} onClick={() => setBack(back - 1)} className="p-1.5 rounded-lg border border-gray-200 hover:bg-indigo-50 disabled:opacity-40"><ChevronRight className="w-4 h-4" /></button>
      </>}>
      <div className="overflow-x-auto">
        <div className="min-w-[520px]">
          <div className="grid grid-cols-[72px_1fr_56px] gap-x-3 text-[11px] text-gray-500 mb-1">
            <span />
            <div className="relative h-4">{ticks.map((t) => <span key={t} className="absolute -translate-x-1/2" style={{ left: pos(t) }}>{clock12(t)}</span>)}</div>
            <span className="text-right">Worked</span>
          </div>
          <div className="space-y-1.5">
            {rows.map((r) => {
              const off = r.kind !== 'working'
              const future = r.date > ctx.today
              return (
                <div key={r.date} className="grid grid-cols-[72px_1fr_56px] gap-x-3 items-center" data-testid={`tl-row-${r.date}`}>
                  <div className="text-sm"><span className="font-medium text-gray-900">{DAY_NAME(r.date)}</span> <span className="text-gray-500">{dayLabel(r.date, { day: '2-digit' })}</span></div>
                  <div className={`relative h-7 rounded-md overflow-visible ${off || future ? 'bg-gray-50' : 'bg-gray-100'} border border-gray-200`}
                    onMouseLeave={() => setHover(null)}>
                    {ticks.map((t) => <span key={t} className="absolute top-0 bottom-0 border-l border-gray-200/70" style={{ left: pos(t) }} />)}
                    {r.segments.filter((s) => s.to > from && s.from < to).map((s, i) => (
                      <span key={i} data-seg={s.type} data-level={s.level} className={`absolute top-0 bottom-0 ${segClass(s)} ${s.type === 'manual' ? 'top-1/2' : ''}`}
                        style={{ left: pos(s.from), width: width(s.from, s.to) }}
                        onMouseEnter={() => setHover({ date: r.date, left: Math.min(80, ((s.from - from) / span) * 100), lines: tip(s) })} />
                    ))}
                    {r.markers.map((m, i) => (
                      <span key={i} data-marker={m.type} title={`${m.type === 'in' ? 'Punch in' : 'Punch out'} ${hhmmText(m.at)}`} aria-label={`${m.type === 'in' ? 'Punch in' : 'Punch out'} at ${hhmmText(m.at)}`}
                        className={`absolute -top-2 -translate-x-1/2 text-[11px] leading-none ${m.type === 'in' ? 'text-green-600' : 'text-red-600'}`} style={{ left: pos(m.at) }}>▼</span>
                    ))}
                    {off && <span className="absolute inset-0 flex items-center justify-center text-xs text-gray-500 capitalize">{r.label || r.kind}</span>}
                    {!off && !future && r.segments.length === 0 && <span className="absolute inset-0 flex items-center justify-center text-xs text-gray-400">No activity</span>}
                    {hover?.date === r.date && (
                      <div className="absolute z-20 bottom-full mb-1 rounded-md bg-gray-900 text-gray-100 text-xs px-2 py-1 shadow-lg whitespace-nowrap pointer-events-none" style={{ left: `${hover.left}%` }} role="tooltip">
                        {hover.lines.map((l, i) => <div key={i} className={i === 0 ? 'font-semibold' : ''}>{l}</div>)}
                      </div>
                    )}
                  </div>
                  <span className="text-xs text-gray-600 text-right">{worked(r) > 0 ? hoursText(worked(r)) : '-'}</span>
                </div>
              )
            })}
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 mt-4 text-xs text-gray-600" aria-label="Legend" data-testid="timeline-legend">
            {([4, 3, 2, 1, 0] as Level[]).map((l) => <li key={l} className="flex items-center gap-1"><span className={`inline-block w-4 h-3 rounded-sm tl-l${l}`} />{LEVEL_LABEL[l]}</li>)}
            <li className="flex items-center gap-1"><span className="inline-block w-4 h-3 rounded-sm tl-break" />Break</li>
            <li className="flex items-center gap-1"><span className="inline-block w-4 h-3 rounded-sm tl-offline" />Offline</li>
            <li className="flex items-center gap-1"><span className="inline-block w-4 h-3 rounded-sm tl-manual" />Manual time</li>
            <li className="flex items-center gap-1"><span className="text-green-600 text-[11px]">▼</span>Punch in</li>
            <li className="flex items-center gap-1"><span className="text-red-600 text-[11px]">▼</span>Punch out</li>
          </ul>
        </div>
      </div>
    </Card>
  )
}
