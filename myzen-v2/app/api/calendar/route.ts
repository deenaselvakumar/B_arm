import { NextRequest, NextResponse } from 'next/server'
import { demoBlocked, requireManager } from '@/lib/admin.server'
import { serviceClient, supabaseConfigured } from '@/lib/data.server'
import { mappedEmployees } from '@/lib/shots.server'

export const dynamic = 'force-dynamic'
const DATE = /^\d{4}-\d{2}-\d{2}$/
const LEAVE_TYPES = ['leave', 'sick', 'casual', 'other']
const MAX_LEAVE_DAYS = 31

const days = (from: string, to: string) => {
  const out: string[] = []
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() !== 0) out.push(d.toISOString().slice(0, 10)) // Sundays are already weekly offs
    if (out.length > MAX_LEAVE_DAYS) break
  }
  return out
}
const validDate = (s: unknown): s is string => typeof s === 'string' && DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))

// Holidays are organisation-wide (any manager may add one). Leave can only be marked for employees mapped to the
// logged-in manager.
export async function POST(req: NextRequest) {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return demoBlocked()
  const b = await req.json().catch(() => ({}))
  const sb = serviceClient()

  if (b.kind === 'holiday') {
    const name = typeof b.name === 'string' ? b.name.trim().slice(0, 100) : ''
    if (!validDate(b.date)) return NextResponse.json({ error: 'Choose a valid date.' }, { status: 400 })
    if (!name) return NextResponse.json({ error: 'Give the holiday a name.' }, { status: 400 })
    const { error } = await sb.from('holidays').upsert({ holiday_date: b.date, name, created_by: r.manager.id }, { onConflict: 'holiday_date' })
    if (error) return NextResponse.json({ error: error.message }, { status: 502 })
    return NextResponse.json({ ok: true })
  }

  if (b.kind === 'leave') {
    const mine = await mappedEmployees(r.manager)
    if (typeof b.employee_id !== 'string' || !mine.some((e) => e.id === b.employee_id)) return NextResponse.json({ error: 'Not one of your employees.' }, { status: 403 })
    const from = b.from ?? b.date
    const to = b.to ?? from
    if (!validDate(from) || !validDate(to) || to < from) return NextResponse.json({ error: 'Choose a valid date range.' }, { status: 400 })
    const list = days(from, to)
    if (list.length === 0) return NextResponse.json({ error: 'That range only contains Sundays.' }, { status: 400 })
    if (list.length > MAX_LEAVE_DAYS) return NextResponse.json({ error: `Mark at most ${MAX_LEAVE_DAYS} days at a time.` }, { status: 400 })
    const type = LEAVE_TYPES.includes(b.leave_type) ? b.leave_type : 'leave'
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : null
    const { error } = await sb.from('leaves').upsert(list.map((d) => ({ employee_id: b.employee_id, leave_date: d, leave_type: type, note, created_by: r.manager.id })), { onConflict: 'employee_id,leave_date' })
    if (error) return NextResponse.json({ error: error.message }, { status: 502 })
    return NextResponse.json({ ok: true, days: list.length })
  }
  return NextResponse.json({ error: 'kind must be holiday or leave.' }, { status: 400 })
}

export async function DELETE(req: NextRequest) {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return demoBlocked()
  const kind = req.nextUrl.searchParams.get('kind')
  const id = req.nextUrl.searchParams.get('id') || ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Bad id.' }, { status: 400 })
  const sb = serviceClient()
  if (kind === 'holiday') {
    const { error } = await sb.from('holidays').delete().eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 502 })
    return NextResponse.json({ ok: true })
  }
  if (kind === 'leave') {
    const { data: row } = await sb.from('leaves').select('id,employee_id').eq('id', id).maybeSingle()
    const mine = await mappedEmployees(r.manager)
    if (!row || !mine.some((e) => e.id === row.employee_id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
    const { error } = await sb.from('leaves').delete().eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 502 })
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: 'kind must be holiday or leave.' }, { status: 400 })
}
