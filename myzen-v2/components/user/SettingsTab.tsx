'use client'

import { useEffect, useState } from 'react'
import { shiftFor } from '@/lib/shift'
import { weekOffsOf, type ReportCtx } from '@/lib/userReport'
import type { Snapshot } from '@/lib/types'
import { Card, primaryBtn } from './ui'
import type { Extras } from './useUserReport'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const field = 'border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white text-gray-900'

export default function SettingsTab({ ctx, snap, extras, onSaved }: { ctx: ReportCtx; snap: Snapshot; extras: Extras | null; onSaved: () => void }) {
  const e = ctx.emp
  const org = ctx.config
  const [shiftStart, setShiftStart] = useState((e.shift_start ?? '').slice(0, 5))
  const [shiftEnd, setShiftEnd] = useState((e.shift_end ?? '').slice(0, 5))
  const [ownOffs, setOwnOffs] = useState(!!(e.week_offs && e.week_offs.length))
  const [offs, setOffs] = useState<number[]>(weekOffsOf(e, org))
  const [shots, setShots] = useState<'org' | 'off'>(e.screenshots_enabled === false ? 'off' : 'org')
  const [interval, setIntervalMin] = useState(e.screenshot_interval_minutes?.toString() ?? '')
  const [target, setTarget] = useState(e.productivity_target?.toString() ?? '')
  const [managerId, setManagerId] = useState(e.manager_id ?? '')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => setMsg(null), [e.id])
  const offsKey = JSON.stringify(e.week_offs ?? null)
  useEffect(() => {
    setShiftStart((e.shift_start ?? '').slice(0, 5)); setShiftEnd((e.shift_end ?? '').slice(0, 5)); setOwnOffs(!!(e.week_offs && e.week_offs.length)); setOffs(weekOffsOf(e, org))
    setShots(e.screenshots_enabled === false ? 'off' : 'org'); setIntervalMin(e.screenshot_interval_minutes?.toString() ?? ''); setTarget(e.productivity_target?.toString() ?? ''); setManagerId(e.manager_id ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [e.id, e.shift_start, e.shift_end, offsKey, e.screenshots_enabled, e.screenshot_interval_minutes, e.productivity_target, e.manager_id, JSON.stringify(org.weekOffs)])

  const isAdmin = snap.manager.isAdmin
  const shift = shiftFor(e, org)
  const managers = extras?.managers ?? []
  const managerName = managers.find((m) => m.id === e.manager_id)?.name ?? (e.manager_id === snap.manager.id ? snap.manager.name : 'Not set')

  const save = async () => {
    setBusy(true); setMsg(null)
    const body: Record<string, unknown> = {
      employee: e.id, shift_start: shiftStart || null, shift_end: shiftEnd || null, week_offs: ownOffs ? offs : null,
      screenshots_enabled: shots === 'off' ? false : null, screenshot_interval_minutes: interval === '' ? null : Number(interval), productivity_target: target === '' ? null : Number(target),
    }
    if (isAdmin && managerId && managerId !== e.manager_id) body.manager_id = managerId
    try {
      const res = await fetch('/api/user-detail/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`)
      setMsg({ ok: true, text: 'Saved. The desktop agent picks up screenshot changes on its next config refresh.' }); onSaved()
    } catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not save' }) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-6" data-testid="settings-tab">
      <Card title={`Settings for ${e.name}`}>
        <div className="grid md:grid-cols-2 gap-6">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-900 mb-1">Shift timing</legend>
            <div className="flex gap-3">
              <label className="text-sm text-gray-600">Start<input type="time" value={shiftStart} onChange={(x) => setShiftStart(x.target.value)} className={`${field} block mt-1`} /></label>
              <label className="text-sm text-gray-600">End<input type="time" value={shiftEnd} onChange={(x) => setShiftEnd(x.target.value)} className={`${field} block mt-1`} /></label>
            </div>
            <p className="text-xs text-gray-500">Blank = organisation default ({org.shiftStart} - {org.shiftEnd}). Effective now: {shift.start} - {shift.end}, grace {shift.graceMin} min.</p>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-900 mb-1">Week-offs</legend>
            <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={!ownOffs} onChange={(x) => { setOwnOffs(!x.target.checked); if (x.target.checked) setOffs(org.weekOffs) }} /> Use organisation default ({org.weekOffs.map((d) => DAYS[d]).join(', ') || 'none'})</label>
            <div className="flex flex-wrap gap-2">
              {DAYS.map((d, i) => (
                <label key={d} className={`px-2.5 py-1 rounded-lg border text-sm ${offs.includes(i) ? 'bg-indigo-100 border-indigo-300 text-indigo-700' : 'border-gray-200 text-gray-700'} ${!ownOffs ? 'opacity-50' : ''}`}>
                  <input type="checkbox" className="sr-only" disabled={!ownOffs} checked={offs.includes(i)} onChange={(x) => setOffs(x.target.checked ? [...offs, i].sort() : offs.filter((v) => v !== i))} />{d}
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-900 mb-1">Screenshots</legend>
            <select value={shots} onChange={(x) => setShots(x.target.value as 'org' | 'off')} aria-label="Screenshots" className={field}>
              <option value="org">Follow the organisation ({org.screenshotsEnabled ? 'on' : 'off'}, consent required)</option>
              <option value="off">Off for this employee</option>
            </select>
            <label className="text-sm text-gray-600 block">Interval (minutes)
              <input type="number" min={1} max={120} value={interval} onChange={(x) => setIntervalMin(x.target.value)} placeholder={String(org.screenshotIntervalMinutes)} className={`${field} block mt-1 w-32`} />
            </label>
            <p className="text-xs text-gray-500">A per-employee setting can only narrow what the organisation allows: screenshots stay off unless the organisation setting is on and the employee has consented.</p>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-900 mb-1">Productivity target</legend>
            <label className="text-sm text-gray-600 block">Target (%)
              <input type="number" min={1} max={100} value={target} onChange={(x) => setTarget(x.target.value)} placeholder={String(org.productivityTarget)} className={`${field} block mt-1 w-32`} />
            </label>
            <p className="text-xs text-gray-500">Drawn as the goal line on charts and used for the &quot;benchmark&quot; highlight. Blank = organisation default ({org.productivityTarget}%).</p>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-900 mb-1">Manager mapping</legend>
            {isAdmin && managers.length ? (
              <select value={managerId} onChange={(x) => setManagerId(x.target.value)} aria-label="Manager" className={field}>
                {!managerId && <option value="">Not set</option>}
                {managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            ) : <p className="text-sm text-gray-800">{managerName}</p>}
            <p className="text-xs text-gray-500">{isAdmin ? 'Administrators can reassign the manager. The new manager sees this employee immediately.' : 'Only an administrator can change who manages this employee.'}</p>
          </fieldset>

          <fieldset className="space-y-1">
            <legend className="text-sm font-medium text-gray-900 mb-1">Wellness thresholds (organisation)</legend>
            <ul className="text-sm text-gray-700 space-y-0.5">
              <li>Overworked above {org.wellness.overworkPct}% of shift</li><li>{org.wellness.overtimeDays}+ days with over {org.wellness.overtimeHours}h overtime</li>
              <li>Underutilized below {org.wellness.underPct}% of shift</li><li>Burnout risk at {org.wellness.weekendDays}+ weekend days worked</li>
            </ul>
            <p className="text-xs text-gray-500">Changed by an administrator under Settings &gt; Wellness.</p>
          </fieldset>
        </div>
        <div className="mt-6 flex items-center gap-3">
          <button type="button" onClick={save} disabled={busy} className={primaryBtn}>{busy ? 'Saving…' : 'Save settings'}</button>
          {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-green-700' : 'text-red-600'}`} data-testid="settings-msg">{msg.text}</p>}
        </div>
      </Card>
    </div>
  )
}
