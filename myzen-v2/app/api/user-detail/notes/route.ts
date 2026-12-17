import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { demoBlocked, isAdmin, requireManager } from '@/lib/admin.server'
import { serviceClient, supabaseConfigured } from '@/lib/data.server'
import { canManageEmployee } from '@/lib/userDetail.server'

export const dynamic = 'force-dynamic'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Notes and feedback on an employee. Only the mapped manager (or an admin) may add; the author or an admin may delete.
export async function POST(req: NextRequest) {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return demoBlocked()
  const b = await req.json().catch(() => ({}))
  const body = typeof b.body === 'string' ? b.body.trim() : ''
  if (!UUID.test(String(b.employee))) return NextResponse.json({ error: 'Pick an employee.' }, { status: 400 })
  if (!body || body.length > 2000) return NextResponse.json({ error: 'Write a note of 1-2000 characters.' }, { status: 400 })
  const kind = b.kind === 'feedback' ? 'feedback' : 'note'
  if (!(await canManageEmployee(r.manager, b.employee))) return NextResponse.json({ error: 'Not one of your employees' }, { status: 403 })
  const id = randomUUID()
  const { error } = await serviceClient().from('manager_notes').insert({ id, employee_id: b.employee, author_id: r.manager.id, kind, body })
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  return NextResponse.json({ ok: true, id })
}

export async function DELETE(req: NextRequest) {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return demoBlocked()
  const id = req.nextUrl.searchParams.get('id') || ''
  if (!UUID.test(id)) return NextResponse.json({ error: 'Bad id.' }, { status: 400 })
  const sb = serviceClient()
  const { data: note } = await sb.from('manager_notes').select('id,employee_id,author_id').eq('id', id).maybeSingle()
  if (!note) return NextResponse.json({ error: 'Note not found.' }, { status: 404 })
  if (!(await canManageEmployee(r.manager, note.employee_id))) return NextResponse.json({ error: 'Not one of your employees' }, { status: 403 })
  if (note.author_id !== r.manager.id && !(await isAdmin(r.manager))) return NextResponse.json({ error: 'Only the author or an administrator can delete a note.' }, { status: 403 })
  const { error } = await sb.from('manager_notes').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  return NextResponse.json({ ok: true })
}
