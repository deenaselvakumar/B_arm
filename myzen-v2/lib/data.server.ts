import 'server-only'
import { createClient, SupabaseClient } from '@supabase/supabase-js'
import demo from './demoData.json'
import type { Snapshot, EmployeeRow, Presence, SessionRow, SnapshotConfig } from './types'
import type { Manager } from './auth.server'
import { parseWeekdays } from './settings'
import { DEFAULT_SCORE_CONFIG, scoreConfigFrom } from './scoring'

const ONLINE_WINDOW_MS = 3 * 60 * 1000
const HISTORY_DAYS = 62
// Activity is served as per employee/day/app rollups (portal_activity), so 14 days stays small even for 50 employees.
const SESSION_DAYS = 14
const ROW_CAP = 30000

export function supabaseConfigured() {
  return !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)
}

// supabase-js builds a Realtime client at construction, which throws on Node < 22 when no native WebSocket
// exists. The portal never uses Realtime, so give it an inert transport that is never instantiated.
class NoRealtimeTransport {}

export function serviceClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: NoRealtimeTransport as never },
    // Next.js caches server-side fetch() by default, which would freeze the dashboard on the first result.
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
  })
}

const istDate = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const daysBefore = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

// PostgREST caps responses at 1000 rows, so page through larger tables.
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const out: T[] = []
  for (let from = 0; from < ROW_CAP; from += 1000) {
    const { data, error } = await build(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

function presenceFor(employees: EmployeeRow[], live: boolean): Record<string, Presence> {
  const now = Date.now()
  return Object.fromEntries(
    employees.map((e) => {
      if (!live) return [e.id, e.status]
      const fresh = e.last_seen && now - Date.parse(e.last_seen) < ONLINE_WINDOW_MS
      return [e.id, fresh ? e.status : 'offline']
    }),
  )
}

const demoEmployees = () => (demo as unknown as { employees: EmployeeRow[] }).employees

// Demo mode accepts any credentials; the typed email picks which demo manager you are (default: manager@barm.in).
export function demoManagerFor(email: string): Manager {
  const mgrs = demoEmployees().filter((e) => e.is_manager)
  const m = mgrs.find((e) => e.email.toLowerCase() === email.trim().toLowerCase()) ?? mgrs.find((e) => e.email === 'manager@barm.in') ?? mgrs[0]
  return { id: m.id, email: m.email, name: m.name }
}

export function demoIsAdmin(managerId: string) {
  return demoEmployees().some((e) => e.id === managerId && (e as unknown as { is_admin?: boolean }).is_admin)
}

export const DEFAULT_CONFIG: SnapshotConfig = {
  screenshotsEnabled: false, idleThresholdSeconds: 300, shiftStart: '09:00', shiftEnd: '18:00', graceMinutes: 10, policyVersion: '1',
  screenshotIntervalMinutes: 10, weekOffs: [0], saturdayHours: 7, leaveExcluded: true, productivityTarget: 75,
  wellness: { overworkPct: 110, overtimeDays: 3, overtimeHours: 2, underPct: 60, weekendDays: 3 },
  scoring: DEFAULT_SCORE_CONFIG,
}

export function configFrom(c: Record<string, string>): SnapshotConfig {
  const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d)
  const hhmm = (v: string | undefined, d: string) => (v && /^([01]\d|2[0-3]):[0-5]\d/.test(v) ? v.slice(0, 5) : d)
  return {
    screenshotsEnabled: c.screenshots_enabled === 'true',
    idleThresholdSeconds: num(c.idle_threshold_seconds, DEFAULT_CONFIG.idleThresholdSeconds),
    shiftStart: hhmm(c.shift_start, DEFAULT_CONFIG.shiftStart),
    shiftEnd: hhmm(c.shift_end, DEFAULT_CONFIG.shiftEnd),
    graceMinutes: num(c.grace_minutes, DEFAULT_CONFIG.graceMinutes),
    policyVersion: c.monitoring_policy_version || DEFAULT_CONFIG.policyVersion,
    screenshotIntervalMinutes: num(c.screenshot_interval_minutes, DEFAULT_CONFIG.screenshotIntervalMinutes),
    weekOffs: parseWeekdays(c.weekoff_days, DEFAULT_CONFIG.weekOffs),
    saturdayHours: num(c.saturday_shift_hours, DEFAULT_CONFIG.saturdayHours),
    leaveExcluded: c.leave_excluded_from_attendance !== 'false',
    productivityTarget: num(c.productivity_target, DEFAULT_CONFIG.productivityTarget),
    wellness: {
      overworkPct: num(c.wellness_overwork_pct, DEFAULT_CONFIG.wellness.overworkPct),
      overtimeDays: num(c.wellness_overtime_days, DEFAULT_CONFIG.wellness.overtimeDays),
      overtimeHours: num(c.wellness_overtime_hours, DEFAULT_CONFIG.wellness.overtimeHours),
      underPct: num(c.wellness_under_pct, DEFAULT_CONFIG.wellness.underPct),
      weekendDays: num(c.wellness_weekend_days, DEFAULT_CONFIG.wellness.weekendDays),
    },
    scoring: scoreConfigFrom(c),
  }
}

const latestPer = (rows: SessionRow[]) => {
  const m = new Map<string, SessionRow>()
  for (const r of rows) {
    const cur = m.get(r.employee_id)
    if (!cur || r.start_time > cur.start_time) m.set(r.employee_id, r)
  }
  return [...m.values()]
}

function demoSnapshot(manager: Manager, warning?: string): Snapshot {
  const d = demo as unknown as Pick<Snapshot, 'employees' | 'dailyStats' | 'punches' | 'breaks' | 'timesheet' | 'sessions' | 'consents' | 'holidays' | 'leaves'>
  const mine = new Set(d.employees.filter((e) => e.manager_id === manager.id).map((e) => e.id))
  const own = <T extends { employee_id: string }>(rows: T[] = []) => rows.filter((r) => mine.has(r.employee_id))
  const today = d.dailyStats.reduce((m, r) => (r.stat_date > m ? r.stat_date : m), '0000-00-00')
  const sessionFrom = daysBefore(today, SESSION_DAYS)
  const employees = d.employees.filter((e) => mine.has(e.id)).map((e) => ({ ...e, last_seen: e.status === 'offline' ? null : `${today}T12:58:00+05:30` }))
  const sessions = own(d.sessions).filter((s) => istDate(new Date(s.start_time)) >= sessionFrom)
  return {
    mode: 'demo',
    manager: { ...manager, isAdmin: demoIsAdmin(manager.id) },
    warning,
    generatedAt: new Date().toISOString(),
    // Demo clock is frozen at the CSV export time (29-10-2026 1pm IST) so the partial "today" row makes sense.
    now: `${today}T13:00:00+05:30`,
    today,
    presence: presenceFor(employees, false),
    config: DEFAULT_CONFIG,
    employees,
    dailyStats: own(d.dailyStats),
    punches: own(d.punches),
    breaks: own(d.breaks),
    timesheet: own(d.timesheet),
    sessions,
    latest: latestPer(sessions),
    consents: own(d.consents),
    holidays: d.holidays ?? [],
    leaves: own(d.leaves),
  }
}

// A manager's snapshot contains ONLY employees whose manager_id is theirs, and only those employees' rows.
export async function getSnapshot(manager: Manager): Promise<Snapshot> {
  if (!supabaseConfigured()) return demoSnapshot(manager)
  try {
    const sb = serviceClient()
    const today = istDate(new Date())
    const since = daysBefore(today, HISTORY_DAYS)
    const sinceTs = `${since}T00:00:00+05:30`
    const sessionTs = `${daysBefore(today, SESSION_DAYS)}T00:00:00+05:30`

    const employees = await fetchAll<EmployeeRow>((a, b) =>
      sb.from('employees').select('id,email,name,department,role,is_manager,manager_id,status,last_seen,shift_start,shift_end,week_offs,screenshots_enabled,screenshot_interval_minutes,productivity_target').eq('manager_id', manager.id).order('name').range(a, b))
    const ids = employees.map((e) => e.id)
    const none = <T,>() => Promise.resolve([] as T[])
    const [dailyStats, punches, breaks, timesheet, activity, cfg, consents, holidays, leaves, me] = await Promise.all([
      ids.length ? fetchAll<Snapshot['dailyStats'][number]>((a, b) => sb.from('daily_stats').select('*').in('employee_id', ids).gte('stat_date', since).order('stat_date').range(a, b)) : none<Snapshot['dailyStats'][number]>(),
      ids.length ? fetchAll<Snapshot['punches'][number]>((a, b) => sb.from('attendance_punches').select('id,employee_id,punch_type,punch_time').in('employee_id', ids).gte('punch_time', sinceTs).order('punch_time').range(a, b)) : none<Snapshot['punches'][number]>(),
      ids.length ? fetchAll<Snapshot['breaks'][number]>((a, b) => sb.from('breaks').select('*').in('employee_id', ids).gte('break_start', sinceTs).order('break_start').range(a, b)) : none<Snapshot['breaks'][number]>(),
      ids.length ? fetchAll<Snapshot['timesheet'][number]>((a, b) => sb.from('timesheet_entries').select('*').in('employee_id', ids).gte('entry_date', since).order('entry_date').range(a, b)) : none<Snapshot['timesheet'][number]>(),
      ids.length ? sb.rpc('portal_activity', { p_ids: ids, p_from: sessionTs }) : Promise.resolve({ data: { rollup: [], latest: [] }, error: null }),
      sb.from('system_config').select('config_key,config_value'),
      ids.length ? fetchAll<Snapshot['consents'][number]>((a, b) => sb.from('monitoring_consents').select('employee_id,policy_version,accepted_at,device').in('employee_id', ids).order('accepted_at', { ascending: false }).range(a, b)) : none<Snapshot['consents'][number]>(),
      fetchAll<Snapshot['holidays'][number]>((a, b) => sb.from('holidays').select('id,holiday_date,name').gte('holiday_date', since).order('holiday_date').range(a, b)),
      ids.length ? fetchAll<Snapshot['leaves'][number]>((a, b) => sb.from('leaves').select('id,employee_id,leave_date,leave_type,note').in('employee_id', ids).gte('leave_date', since).order('leave_date').range(a, b)) : none<Snapshot['leaves'][number]>(),
      sb.from('employees').select('is_admin').eq('id', manager.id).maybeSingle(),
    ])
    if (activity.error) throw new Error(activity.error.message)
    const act = (activity.data ?? { rollup: [], latest: [] }) as { rollup: Array<{ employee_id: string; day: string; app_name: string | null; url: string | null; category: SessionRow['category']; is_active: boolean; duration_ms: number }>; latest: SessionRow[] }
    // One synthetic row per employee/day/app. It starts at 00:00 IST, so it always sorts before that day's real sessions.
    const sessions: SessionRow[] = act.rollup.map((r, i) => ({
      id: `rollup-${i}`, employee_id: r.employee_id, start_time: `${r.day}T00:00:00+05:30`, end_time: null,
      app_name: r.app_name, url: r.url, category: r.category, is_active: r.is_active, duration_ms: Number(r.duration_ms),
    }))
    const c = Object.fromEntries((cfg.data ?? []).map((r: { config_key: string; config_value: string }) => [r.config_key, r.config_value]))
    return {
      mode: 'supabase',
      manager: { ...manager, isAdmin: !!me.data?.is_admin },
      generatedAt: new Date().toISOString(),
      now: new Date().toISOString(),
      today,
      presence: presenceFor(employees, true),
      config: configFrom(c),
      employees,
      dailyStats: dailyStats.map((r) => ({ ...r, productivity_percentage: Number(r.productivity_percentage) })),
      punches,
      breaks,
      timesheet: timesheet.map((r) => ({ ...r, hours: Number(r.hours) })),
      sessions,
      latest: act.latest,
      consents,
      holidays,
      leaves,
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return demoSnapshot(manager, `Supabase is configured but could not be read (${msg}). Showing demo data instead. Have you applied the migrations up to supabase/migrations/006_scroll_scoring.sql (or schema.sql)?`)
  }
}
