import { NextRequest, NextResponse } from 'next/server'
import { SETTING_DEFS, validateSetting } from '@/lib/settings'
import { demoBlocked, isAdmin, requireAdmin, requireManager } from '@/lib/admin.server'
import { serviceClient, supabaseConfigured } from '@/lib/data.server'

export const dynamic = 'force-dynamic'

// Any manager may read the organisation settings; only a designated admin (employees.is_admin) may change them.
export async function GET() {
  const r = await requireManager()
  if ('response' in r) return r.response
  const admin = await isAdmin(r.manager)
  if (!supabaseConfigured()) {
    return NextResponse.json({ mode: 'demo', admin, values: Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d.default])) })
  }
  const { data, error } = await serviceClient().from('system_config').select('config_key,config_value').in('config_key', SETTING_DEFS.map((d) => d.key))
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  const stored = Object.fromEntries((data ?? []).map((x: { config_key: string; config_value: string }) => [x.config_key, x.config_value]))
  return NextResponse.json({ mode: 'supabase', admin, values: Object.fromEntries(SETTING_DEFS.map((d) => [d.key, stored[d.key] ?? d.default])) })
}

export async function PUT(req: NextRequest) {
  const r = await requireAdmin()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return demoBlocked()
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'Send a JSON object of settings.' }, { status: 400 })
  const rows: { config_key: string; config_value: string; updated_at: string }[] = []
  const errors: string[] = []
  for (const [k, v] of Object.entries(body)) {
    const res = validateSetting(k, v)
    if (res.ok) rows.push({ config_key: k, config_value: res.value, updated_at: new Date().toISOString() })
    else errors.push(res.error)
  }
  if (errors.length) return NextResponse.json({ error: errors.join(' ') }, { status: 400 })
  if (!rows.length) return NextResponse.json({ error: 'Nothing to save.' }, { status: 400 })
  const { error } = await serviceClient().from('system_config').upsert(rows, { onConflict: 'config_key' })
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  return NextResponse.json({ ok: true, saved: rows.map((x) => x.config_key) })
}
