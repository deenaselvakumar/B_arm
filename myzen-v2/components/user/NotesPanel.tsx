'use client'

import { useState } from 'react'
import { MessageSquare, Trash2 } from 'lucide-react'
import { Card, ghostBtn, primaryBtn, stampIST } from './ui'
import type { Note } from './useUserReport'

export default function NotesPanel({ employeeId, notes, myId, isAdmin, onChanged, warnings }: { employeeId: string; notes: Note[]; myId: string; isAdmin: boolean; onChanged: () => void; warnings: string[] }) {
  const [body, setBody] = useState('')
  const [kind, setKind] = useState<'note' | 'feedback'>('note')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const call = async (init: RequestInit, url = '/api/user-detail/notes') => {
    setBusy(true); setError('')
    try {
      const res = await fetch(url, init)
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`)
      onChanged()
      return true
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed'); return false } finally { setBusy(false) }
  }
  const add = async () => { if (body.trim() && (await call({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employee: employeeId, body, kind }) }))) setBody('') }

  return (
    <Card testId="notes" title={<span className="flex items-center gap-2"><MessageSquare className="w-4 h-4 text-indigo-600" />Notes &amp; feedback</span>}>
      <p className="text-xs text-gray-500 mb-3">Visible to this employee&apos;s manager and administrators only. Not shown to the employee.</p>
      <div className="space-y-2 print:hidden">
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={2000} placeholder="Add a note or feedback…" aria-label="Note text" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
        <div className="flex items-center justify-between gap-2">
          <select value={kind} onChange={(e) => setKind(e.target.value as 'note' | 'feedback')} aria-label="Note type" className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm">
            <option value="note">Note</option><option value="feedback">Feedback</option>
          </select>
          <button type="button" disabled={busy || !body.trim()} onClick={add} className={primaryBtn}>Add</button>
        </div>
        {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      </div>
      {warnings.filter((w) => w.startsWith('Notes')).map((w) => <p key={w} className="text-xs text-amber-700 mt-2">{w}</p>)}
      <ul className="mt-4 space-y-3" data-testid="notes-list">
        {notes.length === 0 && <li className="text-sm text-gray-500">No notes yet.</li>}
        {notes.map((n) => (
          <li key={n.id} className="rounded-lg border border-gray-200 p-3">
            <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
              <span><span className={`px-1.5 py-0.5 rounded ${n.kind === 'feedback' ? 'bg-purple-100 text-purple-700' : 'bg-indigo-100 text-indigo-700'}`}>{n.kind}</span> {n.author_name ?? 'Unknown'} · {stampIST(n.created_at)}</span>
              {(n.author_id === myId || isAdmin) && (
                <button type="button" aria-label="Delete note" disabled={busy} onClick={() => call({ method: 'DELETE' }, `/api/user-detail/notes?id=${n.id}`)} className={`${ghostBtn} p-1`}><Trash2 className="w-3.5 h-3.5" /></button>
              )}
            </div>
            <p className="text-sm text-gray-800 mt-1 whitespace-pre-wrap">{n.body}</p>
          </li>
        ))}
      </ul>
    </Card>
  )
}
