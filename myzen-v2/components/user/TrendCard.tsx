'use client'

import { useMemo, useRef, useState } from 'react'
import { Download, Image as ImageIcon, Pin, RefreshCw } from 'lucide-react'
import { Area, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { downloadRows } from '@/lib/export'
import { addDays, mondayOf, performanceTrend, teamDayAverages, weekDates, type ReportCtx } from '@/lib/userReport'
import { downloadChartPng } from './png'
import { Card, IconButton, InfoTip, INDIGO, Segmented, dayLabel } from './ui'

const WEEKS = ['Present Week', 'Previous Week'] as const

export default function TrendCard({ ctx, team, pinned, onPin, onRefresh, compact = false }: { ctx: ReportCtx; team: ReportCtx[]; pinned: boolean; onPin: () => void; onRefresh: () => void; compact?: boolean }) {
  const [week, setWeek] = useState<(typeof WEEKS)[number]>('Present Week')
  const [showTeam, setShowTeam] = useState(true)
  const chart = useRef<HTMLDivElement>(null)
  const monday = addDays(mondayOf(ctx.today), week === 'Present Week' ? 0 : -7)
  const data = useMemo(() => {
    const rows = performanceTrend(ctx, monday)
    const avg = teamDayAverages(team, weekDates(monday))
    return rows.map((r) => ({ ...r, team: avg[r.date] ?? null }))
  }, [ctx, team, monday])
  const name = `performance_${ctx.emp.name.replace(/\W+/g, '_')}_${monday}`
  const hasData = data.some((r) => r.performance != null)

  return (
    <Card testId="trend-card" title={<span className="flex items-center gap-2">Performance Trend
      <InfoTip label="Performance Trend">Daily performance = (capacity + productivity) ÷ 2. Capacity = online hours ÷ shift hours (max 100). Productivity = average of the day&apos;s 5-minute scores (app category x keys + mouse events + scroll notches); a day without 5-minute data has no point. The dashed line is the productivity target ({data[0]?.target ?? ctx.config.productivityTarget}%); the pink line is the team average for the same day.</InfoTip></span>}
      actions={<>
        {!compact && <Segmented value={week} options={WEEKS} onChange={setWeek} />}
        <IconButton title={pinned ? 'Unpin chart' : 'Pin chart (keeps it visible on every tab)'} active={pinned} onClick={onPin}><Pin className="w-4 h-4" /></IconButton>
        <IconButton title="Refresh" onClick={onRefresh}><RefreshCw className="w-4 h-4" /></IconButton>
        <IconButton title="Download CSV" onClick={() => downloadRows([['Date', 'Performance %', 'Productivity %', 'Capacity %', 'Online minutes', 'Target %', 'Team average %'], ...data.map((r) => [r.date, r.performance ?? '', r.productivity ?? '', r.capacity ?? '', r.online, r.target, r.team ?? ''])], name, 'csv')}><Download className="w-4 h-4" /></IconButton>
        <IconButton title="Download PNG" onClick={() => downloadChartPng(chart.current, name)}><ImageIcon className="w-4 h-4" /></IconButton>
      </>}>
      <div className="flex items-center justify-between text-xs text-gray-500 mb-2">
        <span>{dayLabel(monday)} - {dayLabel(addDays(monday, 6), { day: '2-digit', month: 'short', year: 'numeric' })}</span>
        <label className="flex items-center gap-1 print:hidden"><input type="checkbox" checked={showTeam} onChange={(e) => setShowTeam(e.target.checked)} /> Team average</label>
      </div>
      <div ref={chart} data-testid="trend-chart">
        {!hasData ? <p className="text-sm text-gray-500 py-10 text-center">No activity recorded in this week.</p> : (
          <ResponsiveContainer width="100%" height={compact ? 150 : 260}>
            <ComposedChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
              <defs>
                <linearGradient id="perfFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={INDIGO} stopOpacity={0.45} /><stop offset="100%" stopColor={INDIGO} stopOpacity={0.03} /></linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
              <XAxis dataKey="label" /><YAxis domain={[0, 100]} unit="%" />
              <Tooltip formatter={(v: number, n: string) => [`${v}%`, n]} />
              {!compact && <Legend />}
              <ReferenceLine y={data[0]?.target} stroke="#16a34a" strokeDasharray="5 4" label={{ value: 'Target', position: 'insideTopRight', fontSize: 11, fill: '#16a34a' }} />
              <Area type="monotone" dataKey="performance" name="Performance" stroke={INDIGO} strokeWidth={2.5} fill="url(#perfFill)" dot={{ r: 3 }} connectNulls />
              <Line type="monotone" dataKey="productivity" name="Productivity" stroke="#8b5cf6" strokeWidth={1.5} dot={false} connectNulls />
              {showTeam && <Line type="monotone" dataKey="team" name="Team average" stroke="#ec4899" strokeDasharray="4 3" strokeWidth={1.5} dot={false} connectNulls />}
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  )
}
