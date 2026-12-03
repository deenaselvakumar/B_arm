'use client'

import { useEffect, useState } from 'react'
import { Loading, useSnapshot } from '@/components/SnapshotProvider'
import { inputCls } from '@/components/Controls'
import { SETTING_DEFS, storageEstimate, teamsToText, type SettingDef } from '@/lib/settings'

type Values = Record<string, string>
const GROUPS = ['Screenshots', 'Retention', 'Monitoring', 'Shifts', 'Working days', 'Productivity score', 'Wellness'] as const

const toForm = (v: Values): Values => Object.fromEntries(SETTING_DEFS.map((d) => [d.key, (d.kind === 'teams' || d.kind === 'weekdays') ? teamsToText(v[d.key] ?? d.default) : v[d.key] ?? d.default]))

export default function SettingsPage() {
  const { snap, refresh } = useSnapshot()
  const [saved, setSaved] = useState<Values | null>(null)
  const [form, setForm] = useState<Values>({})
  const [admin, setAdmin] = useState(false)
  const [mode, setMode] = useState<'demo' | 'supabase'>('demo')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const res = await fetch('/api/settings', { cache: 'no-store' })
    const j = await res.json()
    if (!res.ok) { setMsg({ kind: 'err', text: j.error || `HTTP ${res.status}` }); return }
    setSaved(j.values); setForm(toForm(j.values)); setAdmin(j.admin); setMode(j.mode)
  }
  useEffect(() => { load() }, [])
  if (!snap || !saved) return <Loading />

  const dirty = SETTING_DEFS.filter((d) => form[d.key] !== toForm(saved)[d.key])
  const est = storageEstimate(snap.employees.filter((e) => !e.is_manager).length || 50, Number(form.screenshot_interval_minutes) || 10, Number(form.screenshot_retention_days) || 30)

  async function call(url: string, init: RequestInit, okText: (j: Record<string, unknown>) => string) {
    setBusy(true); setMsg(null)
    try {
      const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || (j.errors?.join?.(' ')) || `HTTP ${res.status}`)
      setMsg({ kind: 'ok', text: okText(j) })
      await load(); refresh()
    } catch (e) { setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Failed' }) } finally { setBusy(false) }
  }

  const save = () => call('/api/settings', { method: 'PUT', body: JSON.stringify(Object.fromEntries(dirty.map((d) => [d.key, form[d.key]]))) }, () => `Saved ${dirty.length} setting${dirty.length === 1 ? '' : 's'}. Agents pick them up within about 10 minutes.`)
  const bumpPolicy = () => call('/api/settings', { method: 'PUT', body: JSON.stringify({ monitoring_policy_version: String(Number(saved.monitoring_policy_version || 1) + 1) }) }, () => 'Policy version raised: every employee will be asked to accept the monitoring notice again.')
  const runRetention = () => call('/api/admin/retention', { method: 'POST' }, (j) => {
    const st = j.storage as { objectsRemoved: number }; const sql = (j.sql ?? {}) as Record<string, number>
    return `Retention done: ${st.objectsRemoved} screenshot images deleted, ${sql.activity_deleted ?? 0} old activity rows deleted, ${sql.screenshot_metadata_deleted ?? 0} metadata-only screenshot rows deleted.`
  })

  function field(d: SettingDef) {
    const common = { id: d.key, disabled: !admin || busy, value: form[d.key] ?? '', className: `${inputCls} w-full`, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [d.key]: e.target.value }) }
    if (d.kind === 'bool') return <select {...common}><option value="true">On</option><option value="false">Off</option></select>
    if (d.kind === 'onoff') return <select {...common}><option value="on">On</option><option value="off">Off</option></select>
    if (d.kind === 'time') return <input type="time" {...common} />
    if (d.kind === 'int' || d.kind === 'version') return <input type="number" min={d.min} max={d.max} {...common} />
    if (d.kind === 'float') return <input type="number" step="0.05" min={d.min} max={d.max} {...common} />
    return <input type="text" placeholder={d.kind === 'weekdays' ? 'e.g. 0 or 0, 6' : 'e.g. Engineering, AI/ML or *'} {...common} />
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Settings</h1>
        <p className="text-gray-600 mt-1">Organisation-wide settings for monitoring, retention and shifts. They apply to every manager&apos;s team.</p>
      </div>

      {!admin && <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800" data-testid="readonly-note">Read-only: only a designated administrator (the <code>is_admin</code> flag on a manager) can change these settings. You are signed in as {snap.manager.name}.</div>}
      {mode === 'demo' && <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">Demo mode: these are the defaults and saving is disabled. Connect Supabase to edit them.</div>}
      {msg && <div className={`rounded-lg px-4 py-3 text-sm ${msg.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`} role="status">{msg.text}</div>}

      {GROUPS.map((g) => (
        <section key={g} className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">{g}</h2>
          <div className="grid md:grid-cols-2 gap-x-6 gap-y-4">
            {SETTING_DEFS.filter((d) => d.group === g).map((d) => (
              <div key={d.key}>
                <label htmlFor={d.key} className="block text-sm font-medium text-gray-700 mb-1">{d.label}{d.unit ? ` (${d.unit})` : ''}</label>
                {field(d)}
                <p className="text-xs text-gray-500 mt-1">{d.help}</p>
              </div>
            ))}
          </div>
          {g === 'Screenshots' && (
            <p className="text-sm text-gray-600 mt-4" data-testid="storage-estimate">
              Storage estimate at ~80 KB per image, 8 h/day, {snap.employees.filter((e) => !e.is_manager).length || 50} employees: about <b>{est.perDayMb.toFixed(0)} MB/day</b>, <b>{est.totalGb.toFixed(1)} GB</b> kept for {form.screenshot_retention_days} days.
            </p>
          )}
        </section>
      ))}

      <div className="flex flex-wrap gap-3">
        <button onClick={save} disabled={!admin || busy || dirty.length === 0 || mode === 'demo'} className="px-5 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 disabled:opacity-50">
          {busy ? 'Working…' : dirty.length ? `Save ${dirty.length} change${dirty.length === 1 ? '' : 's'}` : 'Save'}
        </button>
        <button onClick={() => setForm(toForm(saved))} disabled={dirty.length === 0 || busy} className="px-5 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-50">Discard</button>
        <button onClick={bumpPolicy} disabled={!admin || busy || mode === 'demo'} className="px-5 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-50">Require everyone to re-accept the monitoring notice</button>
        <button onClick={runRetention} disabled={!admin || busy || mode === 'demo'} className="px-5 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-50">Run retention now</button>
      </div>
    </div>
  )
}
