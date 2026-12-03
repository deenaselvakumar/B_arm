'use client'

import { useCallback, useEffect, useState } from 'react'
import { DateRange, inputCls } from '@/components/Controls'

interface View { id: string; screenshot_id: string; employee: string; kind: 'list' | 'open'; viewed_at: string }

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const istDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

// The signed-in manager's own screenshot views. Every image load is logged server-side (screenshot_views).
export default function AuditLog() {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [kind, setKind] = useState('')
  const [rows, setRows] = useState<View[] | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const qs = new URLSearchParams()
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    if (kind) qs.set('kind', kind)
    try {
      const res = await fetch(`/api/audit?${qs}`, { cache: 'no-store' })
      const j = await res.json()
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`)
      setRows(j.views); setNote(j.note ?? null); setError(null)
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed to load') }
  }, [from, to, kind])
  useEffect(() => { load() }, [load])

  return (
    <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-6 space-y-3" data-testid="audit-log">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">Your screenshot access log</h2>
        <p className="text-sm text-gray-500">Every time you load or open a screenshot it is recorded here (employee, time, and whether it was a thumbnail or opened full-size). Only you can see your own entries; they are kept even after the screenshot itself is deleted.</p>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <DateRange from={from} to={to} max={istDay()} onChange={(f, t) => { setFrom(f); setTo(t) }} />
        <label className="text-sm text-gray-600">Type
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={`${inputCls} block mt-1`}>
            <option value="">All</option><option value="open">Opened full-size</option><option value="list">Thumbnail loads</option>
          </select>
        </label>
        <button onClick={load} className="px-4 py-2 text-sm bg-white border border-gray-200 rounded-lg hover:bg-gray-50">Refresh</button>
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {note && <p className="text-sm text-amber-800">{note}</p>}
      <div className="overflow-x-auto max-h-80 overflow-y-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-gray-500 border-b"><th className="p-2">When (IST)</th><th className="p-2">Employee</th><th className="p-2">Type</th><th className="p-2">Screenshot</th></tr></thead>
          <tbody>
            {rows?.map((v) => (
              <tr key={v.id} className="border-b last:border-0">
                <td className="p-2 whitespace-nowrap">{when(v.viewed_at)}</td><td className="p-2">{v.employee}</td>
                <td className="p-2">{v.kind === 'open' ? 'Opened' : 'Thumbnail'}</td><td className="p-2 text-gray-500 font-mono text-xs">{v.screenshot_id.slice(0, 8)}</td>
              </tr>
            ))}
            {rows && rows.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-gray-500">No views recorded for this filter.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}
