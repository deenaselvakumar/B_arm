import type { ScoreConfig } from './scoring'

export type Category = 'productive' | 'neutral' | 'unproductive'
export type Presence = 'online' | 'away' | 'offline'

export interface EmployeeRow {
  id: string
  email: string
  name: string
  department: string | null
  role: string | null
  is_manager: boolean
  manager_id: string | null
  status: Presence
  last_seen: string | null
  shift_start?: string | null
  shift_end?: string | null
  /** Migration 004 per-employee settings (null/undefined = follow the organisation). */
  week_offs?: number[] | null
  screenshots_enabled?: boolean | null
  screenshot_interval_minutes?: number | null
  productivity_target?: number | null
}

export interface DailyStatRow {
  employee_id: string
  stat_date: string
  online_minutes: number
  active_minutes: number
  productive_minutes: number
  unproductive_minutes: number
  idle_minutes: number
  total_breaks_minutes: number
  productivity_percentage: number
  present: boolean
  // Bucket-based scoring (migration 003). Absent / 0 on days recorded before buckets existed.
  score_minutes?: number
  bucket_minutes?: number
  keystrokes?: number
  mouse_events?: number
  scroll_count?: number
}

export interface PunchRow {
  id: string
  employee_id: string
  punch_type: 'in' | 'out'
  punch_time: string
}

export interface BreakRow {
  id: string
  employee_id: string
  break_start: string
  break_end: string | null
  duration_minutes: number | null
  break_type: string
}

export interface TimesheetEntryRow {
  id: string
  employee_id: string
  entry_date: string
  start_time: string | null
  end_time: string | null
  hours: number
  description: string | null
  entry_type: string
  approved: boolean
  project?: string | null
}

export interface SessionRow {
  id: string
  employee_id: string
  start_time: string
  end_time: string | null
  app_name: string | null
  url: string | null
  category: Category
  is_active: boolean
  duration_ms: number
}

export interface ConsentRow { employee_id: string; policy_version: string; accepted_at: string; device: string | null }
export interface HolidayRow { id: string; holiday_date: string; name: string }
export type LeaveType = 'leave' | 'sick' | 'casual' | 'other'
export interface LeaveRow { id: string; employee_id: string; leave_date: string; leave_type: LeaveType; note: string | null }

export interface SnapshotConfig {
  screenshotsEnabled: boolean
  idleThresholdSeconds: number
  shiftStart: string // HH:MM IST
  shiftEnd: string
  graceMinutes: number
  policyVersion: string
  screenshotIntervalMinutes: number
  weekOffs: number[] // 0 = Sunday .. 6 = Saturday
  saturdayHours: number
  leaveExcluded: boolean
  productivityTarget: number
  wellness: { overworkPct: number; overtimeDays: number; overtimeHours: number; underPct: number; weekendDays: number }
  /** 5-minute bucket scoring: category weights and the input rate that counts as fully active (migration 006). */
  scoring: ScoreConfig
}

export interface Snapshot {
  mode: 'demo' | 'supabase'
  warning?: string
  generatedAt: string
  now: string
  today: string
  presence: Record<string, Presence>
  config: SnapshotConfig
  manager: { id: string; name: string; email: string; isAdmin: boolean }
  employees: EmployeeRow[]
  dailyStats: DailyStatRow[]
  punches: PunchRow[]
  breaks: BreakRow[]
  timesheet: TimesheetEntryRow[]
  /** Raw sessions (demo) or per employee/day/app rollups (Supabase): enough for app usage, never for per-session UI. */
  sessions: SessionRow[]
  /** Each employee's most recent session, for "what are they doing now". */
  latest: SessionRow[]
  consents: ConsentRow[]
  holidays: HolidayRow[]
  leaves: LeaveRow[]
}
