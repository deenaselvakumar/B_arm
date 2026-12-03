import 'server-only'
import demo from './demoData.json'
import { demoIsAdmin, serviceClient, supabaseConfigured } from './data.server'
import { isAdmin } from './admin.server'
import type { Manager } from './auth.server'
import { type BucketRow } from './scoring'
import { demoBuckets, fetchBuckets } from './buckets.server'
import { addDays } from './userReport'

export class DetailError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export interface DeviceRow { machine: string; os: string | null; agent_version: string | null; ip: string | null; first_seen: string; last_seen: string }
export interface NoteRow { id: string; employee_id: string; author_id: string | null; author_name: string | null; kind: 'note' | 'feedback'; body: string; created_at: string }
export interface ManagerOption { id: string; name: string; email: string }

export const BUCKET_DAYS = 35
export const DEMO_BUCKET_DAYS = 14 // the seed and the demo keep 14 days of buckets, like supabase/seed.sql
const istDate = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const demoData = demo as unknown as {
  employees: Array<{ id: string; name: string; email: string; manager_id: string | null; is_manager: boolean }>
  dailyStats: Array<{ stat_date: string }>
  devices?: Array<DeviceRow & { employee_id: string }>
  notes?: Array<NoteRow>
}

/** Mapped manager, or an administrator (employees.is_admin) for any employee. */
export async function canManageEmployee(manager: Manager, employeeId: string): Promise<boolean> {
  if (!supabaseConfigured()) return demoData.employees.some((e) => e.id === employeeId && e.manager_id === manager.id) || (demoIsAdmin(manager.id) && demoData.employees.some((e) => e.id === employeeId && !e.is_manager))
  const { data } = await serviceClient().from('employees').select('id,manager_id,is_manager').eq('id', employeeId).maybeSingle()
  if (!data || data.is_manager) return false
  return data.manager_id === manager.id || (await isAdmin(manager))
}

export const demoToday = () => demoData.dailyStats.reduce((m, r) => (r.stat_date > m ? r.stat_date : m), '0000-00-00')

// Everything the User Detail page needs beyond the snapshot: 35 days of 5-minute buckets, devices and notes.
export async function getUserExtras(manager: Manager, employeeId: string | null) {
  if (!employeeId) throw new DetailError('employee is required', 400)
  if (!(await canManageEmployee(manager, employeeId))) throw new DetailError('Not one of your employees', 403)
  const warnings: string[] = []

  if (!supabaseConfigured()) {
    const today = demoToday()
    const from = new Date(`${addDays(today, -(DEMO_BUCKET_DAYS - 1))}T00:00:00+05:30`).getTime()
    return {
      mode: 'demo' as const, today, warnings,
      buckets: demoBuckets(employeeId, from, Date.parse(`${today}T23:59:59.999+05:30`)),
      devices: (demoData.devices ?? []).filter((d) => d.employee_id === employeeId),
      notes: (demoData.notes ?? []).filter((n) => n.employee_id === employeeId),
      managers: demoData.employees.filter((e) => e.is_manager).map(({ id, name, email }) => ({ id, name, email })),
    }
  }

  const sb = serviceClient()
  const today = istDate(new Date())
  const start = new Date(`${addDays(today, -(BUCKET_DAYS - 1))}T00:00:00+05:30`).toISOString()
  const got = await fetchBuckets(sb, employeeId, start, null, 8)
  const buckets: BucketRow[] = got.rows
  if (got.error) warnings.push(`${got.error}. Have you applied supabase/migrations/003_activity_buckets.sql?`)
  else if (got.legacy) warnings.push('Scroll counts are unavailable until supabase/migrations/006_scroll_scoring.sql is applied; mouse events still include scroll ticks from older agents.')
  const dev = await sb.from('devices').select('machine,os,agent_version,ip,first_seen,last_seen').eq('employee_id', employeeId).order('last_seen', { ascending: false })
  if (dev.error) warnings.push(`Devices unavailable (${dev.error.message}). Apply supabase/migrations/004_user_detail.sql.`)
  const notes = await sb.from('manager_notes').select('id,employee_id,author_id,kind,body,created_at').eq('employee_id', employeeId).order('created_at', { ascending: false }).limit(100)
  if (notes.error) warnings.push(`Notes unavailable (${notes.error.message}). Apply supabase/migrations/004_user_detail.sql.`)
  const names = new Map<string, string>()
  const authorIds = [...new Set((notes.data ?? []).map((n: { author_id: string | null }) => n.author_id).filter((x): x is string => !!x))]
  if (authorIds.length) {
    const { data } = await sb.from('employees').select('id,name').in('id', authorIds)
    for (const r of data ?? []) names.set(r.id, r.name)
  }
  const admin = await isAdmin(manager)
  const mgrs = admin ? await sb.from('employees').select('id,name,email').eq('is_manager', true).order('name') : { data: [] as ManagerOption[] }
  return {
    mode: 'supabase' as const, today, warnings, buckets,
    devices: (dev.data ?? []) as DeviceRow[],
    notes: ((notes.data ?? []) as Array<Omit<NoteRow, 'author_name'>>).map((n) => ({ ...n, author_name: n.author_id ? names.get(n.author_id) ?? null : null })),
    managers: (mgrs.data ?? []) as ManagerOption[],
  }
}
