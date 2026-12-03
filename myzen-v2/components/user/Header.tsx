'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronDown, Mail, Users } from 'lucide-react'
import { initials } from '@/lib/derive'
import { shiftFor } from '@/lib/shift'
import { agoText, lastActive, monthOf, monthScores, scoreTone, wellness, wellnessTone, type ReportCtx } from '@/lib/userReport'
import type { BucketRow } from '@/lib/scoring'
import type { Snapshot } from '@/lib/types'
import { InfoTip, NO_DATA, TONE_TEXT, WELLNESS_CHIP, basedOnText, pctText, stampIST } from './ui'

const ring: Record<string, string> = { green: 'border-green-500', amber: 'border-amber-500', red: 'border-red-500', gray: 'border-gray-300' }

function Switcher({ team, current, onSwitch }: { team: ReportCtx[]; current: ReportCtx; onSwitch: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const list = team.filter((c) => !q.trim() || `${c.emp.name} ${c.emp.email}`.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <div className="relative print:hidden" ref={box}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} aria-label="Switch employee" data-testid="employee-switcher"
        className="flex items-center gap-1 text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg px-2 py-1">
        <Users className="w-3.5 h-3.5" /> Switch <ChevronDown className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div className="absolute z-30 mt-2 w-72 rounded-xl border border-gray-200 bg-white shadow-xl p-2">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an employee" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mb-2" />
          <ul role="listbox" className="max-h-64 overflow-auto">
            {list.map((c) => (
              <li key={c.emp.id}>
                <button role="option" aria-selected={c.emp.id === current.emp.id} onClick={() => { setOpen(false); setQ(''); onSwitch(c.emp.id) }}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm hover:bg-indigo-50 ${c.emp.id === current.emp.id ? 'bg-indigo-50 text-indigo-700' : 'text-gray-800'}`}>
                  <span className="block font-medium">{c.emp.name}</span>
                  <span className="block text-xs text-gray-500">{c.emp.department ?? 'No team'} · {c.emp.email}</span>
                </button>
              </li>
            ))}
            {!list.length && <li className="px-3 py-2 text-sm text-gray-500">No match.</li>}
          </ul>
        </div>
      )}
    </div>
  )
}

function Score({ label, value, tone, tip, sub, testId, empty = '-' }: { label: string; value: number | null; tone: 'green' | 'amber' | 'red'; tip: React.ReactNode; sub?: string; testId: string; empty?: string }) {
  return (
    <div className="flex items-center gap-3" data-testid={testId}>
      <div className={`w-14 h-14 rounded-full border-4 ${value == null ? ring.gray : ring[tone]} flex items-center justify-center`}>
        <span className={`${value == null && empty.length > 3 ? 'text-[10px] leading-tight text-center' : 'text-sm'} font-bold ${value == null ? 'text-gray-500' : TONE_TEXT[tone]}`} data-testid={`${testId}-value`}>{value == null ? empty : pctText(value)}</span>
      </div>
      <div>
        <p className="text-sm font-medium text-gray-900 flex items-center gap-1">{label}<InfoTip label={label}>{tip}</InfoTip></p>
        <p className="text-xs text-gray-500">{sub ?? 'This month'}</p>
      </div>
    </div>
  )
}

export default function Header({ snap, ctx, team, buckets, onSwitch, onBack }: { snap: Snapshot; ctx: ReportCtx; team: ReportCtx[]; buckets: BucketRow[]; onSwitch: (id: string) => void; onBack: () => void }) {
  const month = monthOf(ctx.today)
  const sc = useMemo(() => monthScores(ctx, month), [ctx, month])
  const w = useMemo(() => wellness(ctx), [ctx])
  const latest = snap.latest.find((s) => s.employee_id === ctx.emp.id)
  const la = useMemo(() => lastActive(ctx, buckets, latest?.end_time ?? null), [ctx, buckets, latest])
  const shift = shiftFor(ctx.emp, ctx.config)
  const shiftH = shift.lengthMin / 60
  const d = sc.detail
  const cfg = ctx.config.wellness
  const wTone = wellnessTone(w.status)

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5" data-testid="user-header">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-4 min-w-0">
          <button type="button" onClick={onBack} aria-label="Back" className="mt-1 p-2 rounded-lg border border-gray-200 text-gray-600 hover:bg-indigo-50 print:hidden"><ArrowLeft className="w-4 h-4" /></button>
          <div className="w-14 h-14 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 text-white font-bold text-lg flex items-center justify-center shrink-0" aria-hidden>{initials(ctx.emp.name)}</div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-gray-900 uppercase tracking-wide" data-testid="user-name">{ctx.emp.name}</h1>
              <Switcher team={team} current={ctx} onSwitch={onSwitch} />
            </div>
            <p className="text-sm text-gray-600 flex items-center gap-1 mt-0.5"><Mail className="w-3.5 h-3.5" />{ctx.emp.email}</p>
            <p className="text-sm text-gray-500 mt-0.5">{ctx.emp.department ?? 'No team'}{ctx.emp.role ? ` · ${ctx.emp.role}` : ''}</p>
          </div>
        </div>

        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 min-w-[15rem]" data-testid="last-active">
          <p className="text-xs font-medium text-indigo-700 uppercase tracking-wide">Last active</p>
          <p className="flex items-center gap-2 mt-1 font-semibold text-gray-900">
            <span className={`inline-block w-2.5 h-2.5 rounded-full ${la.live ? 'bg-green-500 animate-pulse' : 'bg-gray-400'}`} aria-label={la.live ? 'Live' : 'Not live'} />
            <span data-testid="last-active-ago">{agoText(la.minutesAgo)}</span>
          </p>
          <p className="text-xs text-gray-600 mt-0.5">{la.at ? stampIST(la.at) : 'No activity recorded yet'}</p>
        </div>
      </div>

      <div className="mt-5 pt-4 border-t border-gray-100 flex flex-wrap items-center gap-x-8 gap-y-4">
        <Score testId="score-productivity" label="Productivity" value={sc.productivity} tone={scoreTone(sc.productivity)} empty={NO_DATA}
          sub={`This month · ${basedOnText(sc.bucketHours)}`}
          tip={<>Productivity % = average of 5-minute scores. Each 5-min score = app category x activity (keys typed + mouse events + scroll notches). Idle 5-min blocks score 0.<br />Category: productive {ctx.config.scoring.weights.productive}, neutral {ctx.config.scoring.weights.neutral}, unproductive {ctx.config.scoring.weights.unproductive}. Activity is full at {ctx.config.scoring.fullEventsPerMin} inputs a minute ({ctx.config.scoring.fullEventsPerMin * 5} in 5 minutes). Time-weighted over tracked 5-minute blocks this month.<br /><b>Now: {sc.productivity == null ? 'no 5-minute data' : `${pctText(sc.productivity, 1)} from ${sc.bucketHours.toFixed(1)}h of data`}</b></>} />
        <Score testId="score-attendance" label="Attendance" value={sc.attendance} tone={scoreTone(sc.attendance)}
          tip={<>Attendance % = days present ÷ working days × 100 (this month).<br />Working days exclude week-offs (organisation setting, plus this employee&apos;s own), holidays{ctx.config.leaveExcluded ? ' and approved leave' : ''}. Today only counts once punched in.<br /><b>Now: {d.presentDays} ÷ {d.workingDays}</b></>} />
        <Score testId="score-performance" label="Performance" value={sc.performance} tone={scoreTone(sc.performance)} empty={NO_DATA}
          sub={sc.productivity == null ? 'No 5-minute data' : sc.capacity != null ? `Capacity ${sc.capacity.toFixed(0)}% · Productivity ${pctText(sc.productivity)}` : 'This month'}
          tip={<>Performance = (Capacity score + Productivity score) ÷ 2 (this month); Productivity score = average of 5-minute scores.<br />Capacity score = min(100, online hours ÷ expected hours × 100). Expected hours = completed working days × shift hours ({shiftH}h, Saturday {ctx.config.saturdayHours}h).<br /><b>Now: ({pctText(sc.capacity)} + {pctText(sc.productivity)}) ÷ 2</b> ({d.onlineHours.toFixed(1)}h of {d.expectedHours.toFixed(1)}h expected). Same figure as the Performance Summary tab.</>} />
        <div className="flex items-center gap-2" data-testid="wellness">
          <span className={`px-3 py-1 rounded-full text-xs font-bold tracking-wide ${WELLNESS_CHIP[w.status]}`} data-testid="wellness-badge">{w.status}</span>
          <InfoTip label="Wellness" align="right">
            Wellness looks at the last 14 days (average online hours vs shift of {shiftH}h).<br />
            <b>OVERWORKED</b>: average above {cfg.overworkPct}% of shift, or {cfg.overtimeDays}+ days with more than {cfg.overtimeHours}h overtime, or no breaks taken.<br />
            <b>BURNOUT RISK</b>: overworked in both of the last 2 weeks, or {cfg.weekendDays}+ weekend days worked.<br />
            <b>UNDERUTILIZED</b>: below {cfg.underPct}% of shift. Otherwise <b>HEALTHY</b>.<br />
            Thresholds are in Settings &gt; Wellness.<br />
            <b>Now: {w.avgOnlineHours.toFixed(1)}h avg ({w.avgSharePct.toFixed(0)}% of shift), {w.overtimeDays} overtime day{w.overtimeDays === 1 ? '' : 's'}, {w.weekendDays} weekend day{w.weekendDays === 1 ? '' : 's'}{w.noBreaks ? ', no breaks' : ''}</b>
          </InfoTip>
          <span className={`text-xs ${TONE_TEXT[wTone]} hidden xl:inline`}>{w.reasons[0] ?? ''}</span>
        </div>
      </div>
    </div>
  )
}
