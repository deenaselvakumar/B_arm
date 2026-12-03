import 'server-only'
import { NextResponse } from 'next/server'
import { getManager, type Manager } from './auth.server'
import { demoIsAdmin, serviceClient, supabaseConfigured } from './data.server'

export const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
export const demoBlocked = () => NextResponse.json({ error: 'Demo mode cannot save changes. Connect Supabase (see README).' }, { status: 501 })

// is_admin is read from the database on every request, never trusted from the session cookie, so removing the flag
// takes effect immediately.
export async function isAdmin(m: Manager): Promise<boolean> {
  if (!supabaseConfigured()) return demoIsAdmin(m.id)
  const { data } = await serviceClient().from('employees').select('is_admin,is_manager').eq('id', m.id).maybeSingle()
  return !!(data?.is_admin && data?.is_manager)
}

export async function requireManager(): Promise<{ manager: Manager } | { response: NextResponse }> {
  const manager = await getManager()
  return manager ? { manager } : { response: unauthorized() }
}

export async function requireAdmin(): Promise<{ manager: Manager } | { response: NextResponse }> {
  const r = await requireManager()
  if ('response' in r) return r
  if (!(await isAdmin(r.manager))) return { response: NextResponse.json({ error: 'Only an administrator can change organisation settings.' }, { status: 403 }) }
  return r
}
