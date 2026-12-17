'use client'

import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Loading, useSnapshot } from '@/components/SnapshotProvider'
import { SearchBox, inputCls, matches } from '@/components/Controls'
import { addDays, staff } from '@/lib/derive'

const TYPES = ['leave', 'sick', 'casual', 'other']

export default function CalendarPage() {
  const { snap, refresh } = useSnapshot()
  const [month, setMonth] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [hol, setHol] = useState({ date: '', name: '' })
  const [lv, setLv] = useState({ employee_id: '', from: '', to: '', leave_type: 'leave', note: '' })
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  if (!snap) return <Loading />

  const people = staff(snap)
  const m = month ?? snap.today.slice(0, 7)
  const first = `${m}-01`
  const daysIn = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate()
  const dates = Array.from({ length: daysIn }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`)
  const shift = (n: number) => setMonth(addDays(n < 0 ? first : `${m}-${String(daysIn).padStart(2, '0')}`, n < 0 ? -1 : 1).slice(0, 7))
  const label = new Date(`${first}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const holidays = snap.holidays.filter((h) => h.holiday_date.startsWith(m))
  const leaves = snap.leaves.filter((l) => l.leave_date.startsWith(m) && people.some((p) => p.id === l.employee_id))
    .filter((l) => matches(q, people.find((p) => p.id === l.employee_id)?.name, l.leave_type, l.note))
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? 'Unknown'

  async function call(url: string, init: RequestInit, ok: string) {
    setMsg(null)
    const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setMsg({ kind: 'err', text: j.error || `HTTP ${res.status}` }); return false }
    setMsg({ kind: 'ok', text: ok }); refresh(); return true
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Leave &amp; Holidays</h1>
        <p className="text-gray-600 mt-1">Holidays apply to everyone; leave applies to the employees mapped to you. The attendance report does not count either as absent. Sundays are weekly offs.</p>
      </div>
      {snap.mode === 'demo' && <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">Demo mode: sample entries are shown and saving is disabled.</div>}
      {msg && <div className={`rounded-lg px-4 py-3 text-sm ${msg.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`} role="status">{msg.text}</div>}

      <div className="grid lg:grid-cols-2 gap-6">
        <form className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await call('/api/calendar', { method: 'POST', body: JSON.stringify({ kind: 'holiday', ...hol }) }, `Holiday "${hol.name}" added.`)) setHol({ date: '', name: '' }) }}>
          <h2 className="font-semibold text-gray-900">Mark a holiday</h2>
          <label className="block text-sm text-gray-600">Date<input type="date" required value={hol.date} onChange={(e) => setHol({ ...hol, date: e.target.value })} className={`${inputCls} block mt-1 w-full`} /></label>
          <label className="block text-sm text-gray-600">Name<input required maxLength={100} value={hol.name} onChange={(e) => setHol({ ...hol, name: e.target.value })} placeholder="e.g. Diwali" className={`${inputCls} block mt-1 w-full`} /></label>
          <button className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700">Add holiday</button>
        </form>
        <form className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await call('/api/calendar', { method: 'POST', body: JSON.stringify({ kind: 'leave', ...lv }) }, 'Leave saved.')) setLv({ ...lv, from: '', to: '', note: '' }) }}>
          <h2 className="font-semibold text-gray-900">Mark employee leave</h2>
          <label className="block text-sm text-gray-600">Employee
            <select required value={lv.employee_id} onChange={(e) => setLv({ ...lv, employee_id: e.target.value })} className={`${inputCls} block mt-1 w-full`}>
              <option value="">Choose…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm text-gray-600">From<input type="date" required value={lv.from} onChange={(e) => setLv({ ...lv, from: e.target.value, to: lv.to < e.target.value ? e.target.value : lv.to })} className={`${inputCls} block mt-1 w-full`} /></label>
            <label className="block text-sm text-gray-600">To<input type="date" required min={lv.from} value={lv.to} onChange={(e) => setLv({ ...lv, to: e.target.value })} className={`${inputCls} block mt-1 w-full`} /></label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm text-gray-600">Type<select value={lv.leave_type} onChange={(e) => setLv({ ...lv, leave_type: e.target.value })} className={`${inputCls} block mt-1 w-full`}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
            <label className="block text-sm text-gray-600">Note<input maxLength={200} value={lv.note} onChange={(e) => setLv({ ...lv, note: e.target.value })} className={`${inputCls} block mt-1 w-full`} /></label>
          </div>
          <button className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700">Save leave</button>
        </form>
      </div>

      <div className="flex items-center gap-3">
        <button onClick={() => shift(-1)} className="px-3 py-1.5 border border-gray-200 rounded-lg bg-white hover:bg-gray-50" aria-label="Previous month">&larr;</button>
        <h2 className="text-lg font-semibold text-gray-900 w-44 text-center" data-testid="cal-month">{label}</h2>
        <button onClick={() => shift(1)} className="px-3 py-1.5 border border-gray-200 rounded-lg bg-white hover:bg-gray-50" aria-label="Next month">&rarr;</button>
        <SearchBox value={q} onChange={setQ} placeholder="Search leave by name or note" />
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
        <div className="grid grid-cols-7 gap-2">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} className="text-center text-sm font-semibold text-gray-700">{d}</div>)}
          {Array.from({ length: new Date(`${first}T00:00:00Z`).getUTCDay() }, (_, i) => <div key={`p${i}`} />)}
          {dates.map((d) => {
            const h = holidays.find((x) => x.holiday_date === d)
            const ls = leaves.filter((x) => x.leave_date === d)
            const sunday = new Date(`${d}T00:00:00Z`).getUTCDay() === 0
            return (
              <div key={d} className={`min-h-[72px] rounded-lg p-1.5 text-xs ${h ? 'bg-blue-50 text-blue-800' : sunday ? 'bg-gray-100 text-gray-400' : 'bg-gray-50 text-gray-600'} ${d === snap.today ? 'ring-2 ring-blue-500' : ''}`}>
                <div className="font-semibold">{Number(d.slice(8))}</div>
                {h && <div className="truncate" title={h.name}>{h.name}</div>}
                {ls.slice(0, 2).map((l) => <div key={l.id} className="truncate text-purple-700" title={`${nameOf(l.employee_id)} (${l.leave_type})`}>{nameOf(l.employee_id).split(' ')[0]}</div>)}
                {ls.length > 2 && <div className="text-purple-700">+{ls.length - 2} more</div>}
              </div>
            )
          })}
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <h3 className="font-semibold text-gray-900 mb-2">Holidays in {label}</h3>
          <ul className="text-sm divide-y divide-gray-100">
            {holidays.map((h) => (
              <li key={h.id} className="py-2 flex justify-between items-center"><span><b>{h.holiday_date}</b> · {h.name}</span>
                <button disabled={snap.mode === 'demo'} onClick={() => call(`/api/calendar?kind=holiday&id=${h.id}`, { method: 'DELETE' }, 'Holiday removed.')} className="text-red-600 hover:text-red-800 disabled:opacity-40" aria-label={`Remove holiday ${h.name}`}><Trash2 className="w-4 h-4" /></button></li>
            ))}
            {holidays.length === 0 && <li className="py-2 text-gray-500">None this month.</li>}
          </ul>
        </div>
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <h3 className="font-semibold text-gray-900 mb-2">Leave in {label}</h3>
          <ul className="text-sm divide-y divide-gray-100" data-testid="leave-list">
            {leaves.map((l) => (
              <li key={l.id} className="py-2 flex justify-between items-center"><span><b>{l.leave_date}</b> · {nameOf(l.employee_id)} · {l.leave_type}{l.note ? ` · ${l.note}` : ''}</span>
                <button disabled={snap.mode === 'demo'} onClick={() => call(`/api/calendar?kind=leave&id=${l.id}`, { method: 'DELETE' }, 'Leave removed.')} className="text-red-600 hover:text-red-800 disabled:opacity-40" aria-label={`Remove leave ${l.leave_date} ${nameOf(l.employee_id)}`}><Trash2 className="w-4 h-4" /></button></li>
            ))}
            {leaves.length === 0 && <li className="py-2 text-gray-500">None this month.</li>}
          </ul>
        </div>
      </div>
    </div>
  )
}
