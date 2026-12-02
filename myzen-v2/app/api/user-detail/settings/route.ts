import { NextRequest, NextResponse } from 'next/server'
import { demoBlocked, isAdmin, requireManager } from '@/lib/admin.server'
import { serviceClient, supabaseConfigured } from '@/lib/data.server'
import { validateEmployeeSettings } from '@/lib/employeeSettings'
import { canManageEmployee } from '@/lib/userDetail.server'

export const dynamic = 'force-dynamic'

// Per-employee settings: shift, week-offs, screenshot switch/interval, productivity target. The manager mapping can only be
// changed by an administrator. The organisation's own screenshot gates are never bypassed by these values.
export async function PUT(req: NextRequest) {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return demoBlocked()
  const b = await req.json().catch(() => ({}))
  if (typeof b.employee !== 'string') return NextResponse.json({ error: 'Pick an employee.' }, { status: 400 })
  if (!(await canManageEmployee(r.manager, b.employee))) return NextResponse.json({ error: 'Not one of your employees' }, { status: 403 })
  const v = validateEmployeeSettings(b, await isAdmin(r.manager))
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: v.error.startsWith('Only an administrator') ? 403 : 400 })
  const sb = serviceClient()
  if (v.value.manager_id) {
    const { data: m } = await sb.from('employees').select('id').eq('id', v.value.manager_id).eq('is_manager', true).maybeSingle()
    if (!m) return NextResponse.json({ error: 'That manager does not exist.' }, { status: 400 })
  }
  const { error } = await sb.from('employees').update({ ...v.value, updated_at: new Date().toISOString() }).eq('id', b.employee)
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  return NextResponse.json({ ok: true, saved: Object.keys(v.value) })
}
