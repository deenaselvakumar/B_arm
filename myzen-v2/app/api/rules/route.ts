import { NextRequest, NextResponse } from 'next/server'
import { demoBlocked, requireManager } from '@/lib/admin.server'
import { serviceClient, supabaseConfigured } from '@/lib/data.server'
import { CATEGORIES, DEFAULT_RULES, RULE_TYPES, cleanPattern } from '@/lib/rules'

export const dynamic = 'force-dynamic'

const DEMO_RULES = DEFAULT_RULES.map((r, i) => ({ id: `demo-${i}`, ...r }))

// Rules are organisation-wide (agents download them), so any manager may edit them; the page says so.
export async function GET() {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return NextResponse.json({ mode: 'demo', rules: DEMO_RULES })
  const { data, error } = await serviceClient().from('app_category_rules').select('id,rule_type,pattern,category').order('rule_type').order('pattern')
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  return NextResponse.json({ mode: 'supabase', rules: data })
}

export async function POST(req: NextRequest) {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return demoBlocked()
  const b = await req.json().catch(() => ({}))
  if (!(RULE_TYPES as readonly string[]).includes(b.rule_type)) return NextResponse.json({ error: 'Type must be app, domain or title.' }, { status: 400 })
  if (!(CATEGORIES as readonly string[]).includes(b.category)) return NextResponse.json({ error: 'Category must be productive, neutral or unproductive.' }, { status: 400 })
  const pattern = cleanPattern(b.rule_type, b.pattern)
  if (!pattern) return NextResponse.json({ error: b.rule_type === 'domain' ? 'Enter a domain such as example.com.' : b.rule_type === 'title' ? 'Enter a word or phrase from the window title (1-100 characters).' : 'Enter an application or process name such as chrome.exe (1-100 characters).' }, { status: 400 })
  const { error } = await serviceClient().from('app_category_rules').upsert({ rule_type: b.rule_type, pattern, category: b.category }, { onConflict: 'rule_type,pattern' })
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  return NextResponse.json({ ok: true })
}

export async function DELETE(req: NextRequest) {
  const r = await requireManager()
  if ('response' in r) return r.response
  if (!supabaseConfigured()) return demoBlocked()
  const id = req.nextUrl.searchParams.get('id') || ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Bad id.' }, { status: 400 })
  const { error } = await serviceClient().from('app_category_rules').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 502 })
  return NextResponse.json({ ok: true })
}
