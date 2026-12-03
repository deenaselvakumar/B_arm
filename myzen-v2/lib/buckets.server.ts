import 'server-only'
import demo from './demoData.json'
import { serviceClient, supabaseConfigured } from './data.server'
import type { Manager } from './auth.server'
import { bucketsFromSessions, summarizeBuckets, type BucketRow, type SessionLike } from './scoring'

export class BucketError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export const MAX_DAYS = 14
// Demo mode has no activity_buckets table: derive them (deterministically) from the demo sessions of the window.
export function demoBuckets(employeeId: string, startMs: number, endMs: number): BucketRow[] {
  const d = demo as unknown as { sessions: Array<SessionLike & { employee_id: string }> }
  const mine = d.sessions.filter((s) => s.employee_id === employeeId && Date.parse(s.end_time ?? s.start_time) >= startMs - 300000 && Date.parse(s.start_time) <= endMs)
  return bucketsFromSessions(employeeId, mine)
}
const COLS = 'employee_id,bucket_start,app_seconds,keystrokes,mouse_events,active_seconds,idle_seconds,productive_seconds,neutral_seconds,unproductive_seconds,score,input_tracked'

/**
 * Pages through one employee's buckets from `fromIso` (and up to `toIso`). Selects scroll_count (migration 006); on a
 * database that has not run it yet, falls back to the older columns (scroll counts then read as 0) and sets `legacy`.
 */
export async function fetchBuckets(sb: ReturnType<typeof serviceClient>, employeeId: string, fromIso: string, toIso: string | null, maxPages: number) {
  const rows: BucketRow[] = []
  let legacy = false
  let error: string | null = null
  for (let page = 0; page < maxPages; page++) {
    const run = (cols: string) => {
      let q = sb.from('activity_buckets').select(cols).eq('employee_id', employeeId).gte('bucket_start', fromIso)
      if (toIso) q = q.lte('bucket_start', toIso)
      return q.order('bucket_start').range(page * 1000, page * 1000 + 999)
    }
    let res = await run(`${COLS},scroll_count`)
    if (res.error && /scroll_count/i.test(res.error.message)) { legacy = true; res = await run(COLS) }
    if (res.error) { error = res.error.message; break }
    const data = (res.data ?? []) as unknown as BucketRow[]
    rows.push(...data.map((r) => ({ ...r, score: Number(r.score), scroll_count: Number(r.scroll_count ?? 0) })))
    if (data.length < 1000) break
  }
  return { rows, legacy, error }
}

const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)

// 5-minute buckets of ONE employee, for IST days [from, to] (at most 14 days). Only employees mapped to the manager.
export async function getBuckets(manager: Manager, employeeId: string | null, from: string | null, to: string | null) {
  if (!employeeId) throw new BucketError('employee is required', 400)
  if (!isDay(from)) throw new BucketError('from must be YYYY-MM-DD', 400)
  const last = isDay(to) ? to : from
  if (last < from) throw new BucketError('to is before from', 400)
  if ((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 >= MAX_DAYS) throw new BucketError(`at most ${MAX_DAYS} days at a time`, 400)
  const start = new Date(`${from}T00:00:00+05:30`).getTime()
  const end = new Date(`${last}T23:59:59.999+05:30`).getTime()

  if (!supabaseConfigured()) {
    const d = demo as unknown as { employees: Array<{ id: string; manager_id: string | null }> }
    if (!d.employees.some((e) => e.id === employeeId && e.manager_id === manager.id)) throw new BucketError('Not one of your employees', 403)
    const rows = demoBuckets(employeeId, start, end).filter((b) => b.employee_id === employeeId && Date.parse(b.bucket_start) >= start && Date.parse(b.bucket_start) <= end)
    return { mode: 'demo' as const, buckets: rows, summary: summarizeBuckets(rows) }
  }

  const sb = serviceClient()
  const own = await sb.from('employees').select('id').eq('id', employeeId).eq('manager_id', manager.id).maybeSingle()
  if (own.error) throw new BucketError(own.error.message, 502)
  if (!own.data) throw new BucketError('Not one of your employees', 403)
  const got = await fetchBuckets(sb, employeeId, new Date(start).toISOString(), new Date(end).toISOString(), 6)
  if (got.error) throw new BucketError(`${got.error}. Have you applied supabase/migrations/003_activity_buckets.sql?`, 502)
  const rows = got.rows
  return { mode: 'supabase' as const, buckets: rows, summary: summarizeBuckets(rows) }
}
