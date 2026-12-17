import { NextRequest, NextResponse } from 'next/server'
import { requireManager } from '@/lib/admin.server'
import { serviceClient, supabaseConfigured } from '@/lib/data.server'
import { mappedEmployees } from '@/lib/shots.server'

export const dynamic = 'force-dynamic'
const DATE = /^\d{4}-\d{2}-\d{2}$/

// The logged-in manager's OWN screenshot views (who they looked at and when). A manager never sees another
// manager's audit rows.
export async function GET(req: NextRequest) {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return NextResponse.json({ mode: 'demo', views: [], note: 'Demo mode has no screenshots, so there is nothing to audit.' })
  const p = req.nextUrl.searchParams
  let q = serviceClient().from('screenshot_views').select('id,screenshot_id,employee_id,kind,viewed_at').eq('manager_id', r.manager.id).order('viewed_at', { ascending: false }).limit(500)
  const from = p.get('from'), to = p.get('to'), kind = p.get('kind')
  if (from && DATE.test(from)) q = q.gte('viewed_at', `${from}T00:00:00+05:30`)
  if (to && DATE.test(to)) q = q.lte('viewed_at', `${to}T23:59:59.999+05:30`)
  if (kind === 'open' || kind === 'list') q = q.eq('kind', kind)
  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  const mine = await mappedEmployees(r.manager)
  const names = new Map(mine.map((e) => [e.id, e.name]))
  return NextResponse.json({
    mode: 'supabase',
    views: (data ?? []).map((v: { id: string; screenshot_id: string; employee_id: string; kind: string; viewed_at: string }) => ({ ...v, employee: names.get(v.employee_id) ?? 'Former report' })),
  }, { headers: { 'Cache-Control': 'no-store' } })
}
