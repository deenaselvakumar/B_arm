'use client'

import { useCallback, useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Loading, useSnapshot } from '@/components/SnapshotProvider'
import { SearchBox, inputCls, matches } from '@/components/Controls'

interface Rule { id: string; rule_type: 'app' | 'domain' | 'title'; pattern: string; category: 'productive' | 'neutral' | 'unproductive' }
const TONE = { productive: 'bg-green-100 text-green-800', neutral: 'bg-gray-100 text-gray-800', unproductive: 'bg-red-100 text-red-700' }

export default function RulesPage() {
  const { snap } = useSnapshot()
  const [rules, setRules] = useState<Rule[] | null>(null)
  const [mode, setMode] = useState<'demo' | 'supabase'>('demo')
  const [q, setQ] = useState('')
  const [type, setType] = useState<'' | 'app' | 'domain' | 'title'>('')
  const [cat, setCat] = useState('')
  const [form, setForm] = useState({ rule_type: 'app', pattern: '', category: 'productive' })
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/rules', { cache: 'no-store' })
    const j = await res.json()
    if (!res.ok) { setMsg({ kind: 'err', text: j.error || `HTTP ${res.status}` }); return }
    setRules(j.rules); setMode(j.mode)
  }, [])
  useEffect(() => { load() }, [load])
  if (!snap || !rules) return <Loading />

  async function act(url: string, init: RequestInit, ok: string) {
    setMsg(null)
    const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setMsg({ kind: 'err', text: j.error || `HTTP ${res.status}` }); return }
    setMsg({ kind: 'ok', text: ok }); await load()
  }
  const add = (e: React.FormEvent) => { e.preventDefault(); act('/api/rules', { method: 'POST', body: JSON.stringify(form) }, `Rule saved. Agents pick it up within about 10 minutes.`).then(() => setForm({ ...form, pattern: '' })) }
  const list = rules.filter((r) => matches(q, r.pattern) && (!type || r.rule_type === type) && (!cat || r.category === cat))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Productivity Rules</h1>
        <p className="text-gray-600 mt-1">Classify applications and websites as productive, neutral or unproductive. Productivity % is a time-weighted average of 5-minute scores (productive 1, neutral 0.5, unproductive 0, scaled by keyboard/mouse activity). AI tools (ChatGPT, Claude, Cursor, Copilot, Gemini…) are productive by default.</p>
        <p className="text-sm text-amber-800 mt-2">These rules are shared by the whole organisation, so a change affects every manager&apos;s team. Applications match by display name or process name such as chrome.exe (partial, case-insensitive); window-title rules match words in the title (read on the PC, never stored). Precedence: website, then title, then application, and the longest pattern wins; websites match the domain and its sub-domains. Existing history is not re-classified.</p>
      </div>
      {mode === 'demo' && <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">Demo mode: showing the default rules; saving is disabled. Connect Supabase to edit.</div>}
      {msg && <div className={`rounded-lg px-4 py-3 text-sm ${msg.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`} role="status">{msg.text}</div>}

      <form onSubmit={add} className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 flex flex-wrap items-end gap-3">
        <label className="text-sm text-gray-600">Type
          <select value={form.rule_type} onChange={(e) => setForm({ ...form, rule_type: e.target.value })} className={`${inputCls} block mt-1`}><option value="app">Application</option><option value="domain">Website (domain)</option><option value="title">Window title contains</option></select>
        </label>
        <label className="text-sm text-gray-600 flex-1 min-w-[200px]">{form.rule_type === 'app' ? 'Application or process name' : form.rule_type === 'title' ? 'Word in window title' : 'Domain'}
          <input value={form.pattern} onChange={(e) => setForm({ ...form, pattern: e.target.value })} placeholder={form.rule_type === 'app' ? 'e.g. Figma or chrome.exe' : form.rule_type === 'title' ? 'e.g. YouTube' : 'e.g. notion.so'} required className={`${inputCls} block mt-1 w-full`} />
        </label>
        <label className="text-sm text-gray-600">Category
          <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className={`${inputCls} block mt-1`}><option value="productive">Productive</option><option value="neutral">Neutral</option><option value="unproductive">Unproductive</option></select>
        </label>
        <button className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700">Add / update rule</button>
      </form>

      <div className="flex flex-wrap items-end gap-3">
        <SearchBox value={q} onChange={setQ} placeholder="Search rules" />
        <select aria-label="Filter by type" value={type} onChange={(e) => setType(e.target.value as typeof type)} className={inputCls}><option value="">All types</option><option value="app">Applications</option><option value="domain">Websites</option><option value="title">Window titles</option></select>
        <select aria-label="Filter by category" value={cat} onChange={(e) => setCat(e.target.value)} className={inputCls}><option value="">All categories</option><option value="productive">Productive</option><option value="neutral">Neutral</option><option value="unproductive">Unproductive</option></select>
        <span className="text-sm text-gray-500 pb-2">{list.length} of {rules.length} rules</span>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-x-auto">
        <table className="w-full text-sm" data-testid="rules-table">
          <thead><tr className="text-left text-gray-500 border-b"><th className="p-3">Type</th><th className="p-3">Pattern</th><th className="p-3">Category</th><th className="p-3 w-24" /></tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id} className="border-b last:border-0">
                <td className="p-3 text-gray-600">{r.rule_type === 'app' ? 'Application' : r.rule_type === 'title' ? 'Window title' : 'Website'}</td>
                <td className="p-3 font-medium text-gray-900">{r.pattern}</td>
                <td className="p-3">
                  <select value={r.category} disabled={mode === 'demo'} aria-label={`Category for ${r.pattern}`} onChange={(e) => act('/api/rules', { method: 'POST', body: JSON.stringify({ rule_type: r.rule_type, pattern: r.pattern, category: e.target.value }) }, `${r.pattern} is now ${e.target.value}.`)} className={`px-2 py-1 rounded-full text-xs border-0 ${TONE[r.category]}`}>
                    <option value="productive">productive</option><option value="neutral">neutral</option><option value="unproductive">unproductive</option>
                  </select>
                </td>
                <td className="p-3 text-right">
                  <button disabled={mode === 'demo'} onClick={() => act(`/api/rules?id=${r.id}`, { method: 'DELETE' }, `Rule for ${r.pattern} removed.`)} className="text-red-600 hover:text-red-800 disabled:opacity-40" aria-label={`Delete rule ${r.pattern}`}><Trash2 className="w-4 h-4" /></button>
                </td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={4} className="p-6 text-center text-gray-500">No rules match.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
