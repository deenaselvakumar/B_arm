// Org-level settings that the Settings page may edit (a whitelist: nothing else in system_config is writable from
// the portal). Shared by the API (validation) and the page (form), so limits can never drift apart.
export type SettingKind = 'int' | 'bool' | 'onoff' | 'time' | 'teams' | 'version'
export interface SettingDef {
  key: string
  label: string
  kind: SettingKind
  min?: number
  max?: number
  unit?: string
  group: 'Screenshots' | 'Retention' | 'Monitoring' | 'Shifts'
  help: string
  default: string
}

export const SETTING_DEFS: SettingDef[] = [
  { key: 'screenshots_enabled', label: 'Screenshots enabled', kind: 'bool', group: 'Screenshots', default: 'false', help: 'Master switch. Off means no agent captures anything.' },
  { key: 'screenshot_teams', label: 'Teams allowed to be captured', kind: 'teams', group: 'Screenshots', default: '[]', help: 'Comma-separated departments, or * for everyone. Employees must also have accepted the monitoring notice.' },
  { key: 'screenshot_interval_minutes', label: 'Screenshot interval', kind: 'int', min: 1, max: 120, unit: 'minutes', group: 'Screenshots', default: '10', help: 'One capture per interval while punched in and not on a break.' },
  { key: 'screenshot_quality', label: 'JPEG quality', kind: 'int', min: 30, max: 90, group: 'Screenshots', default: '60', help: 'Lower = smaller files. Agents also lower it automatically to stay under 80 KB.' },
  { key: 'screenshot_max_width', label: 'Maximum width', kind: 'int', min: 640, max: 3840, unit: 'px', group: 'Screenshots', default: '1280', help: 'Wider screens are downscaled to this width before upload.' },
  { key: 'screenshot_blur', label: 'Blur all screenshots', kind: 'onoff', group: 'Screenshots', default: 'off', help: 'On = agents blur every screenshot before it leaves the PC.' },
  { key: 'screenshot_blur_teams', label: 'Always blur these teams', kind: 'teams', group: 'Screenshots', default: '[]', help: 'Comma-separated departments (or *) that are blurred even when the switch above is off.' },
  { key: 'screenshot_retention_days', label: 'Keep screenshots for', kind: 'int', min: 1, max: 365, unit: 'days', group: 'Retention', default: '30', help: 'Older screenshots are deleted (database row and image) by the daily retention job.' },
  { key: 'activity_retention_days', label: 'Keep raw activity for', kind: 'int', min: 7, max: 730, unit: 'days', group: 'Retention', default: '90', help: 'Raw app/site rows only. Daily summaries, timesheets and attendance are kept.' },
  { key: 'idle_threshold_seconds', label: 'Idle after', kind: 'int', min: 60, max: 3600, unit: 'seconds', group: 'Monitoring', default: '300', help: 'No keyboard/mouse input for this long counts as idle and shows an "Are you still working?" prompt.' },
  { key: 'monitoring_policy_version', label: 'Monitoring policy version', kind: 'version', group: 'Monitoring', default: '1', help: 'Raise this number to make every employee read and accept the consent screen again.' },
  { key: 'shift_start', label: 'Shift start (IST)', kind: 'time', group: 'Shifts', default: '09:00', help: 'Default for everyone; per-employee overrides live in employees.shift_start.' },
  { key: 'shift_end', label: 'Shift end (IST)', kind: 'time', group: 'Shifts', default: '18:00', help: 'Overtime = worked time beyond (end - start).' },
  { key: 'grace_minutes', label: 'Grace period', kind: 'int', min: 0, max: 120, unit: 'minutes', group: 'Shifts', default: '10', help: 'Logins up to this many minutes after start (and logouts before end) are not flagged.' },
]

const BY_KEY = new Map(SETTING_DEFS.map((d) => [d.key, d]))
export const isSettingKey = (k: string) => BY_KEY.has(k)

export function validateSetting(key: string, raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const d = BY_KEY.get(key)
  if (!d) return { ok: false, error: `Unknown setting "${key}".` }
  const v = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : ''
  const bad = (msg: string) => ({ ok: false as const, error: `${d.label}: ${msg}` })
  switch (d.kind) {
    case 'int': {
      if (!/^-?\d+$/.test(v)) return bad('must be a whole number.')
      const n = Number(v)
      if (n < d.min! || n > d.max!) return bad(`must be between ${d.min} and ${d.max}.`)
      return { ok: true, value: String(n) }
    }
    case 'bool':
      return v === 'true' || v === 'false' ? { ok: true, value: v } : bad('must be true or false.')
    case 'onoff':
      return v === 'on' || v === 'off' ? { ok: true, value: v } : bad('must be on or off.')
    case 'time':
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? { ok: true, value: v } : bad('use HH:MM, for example 09:00.')
    case 'version':
      return /^\d{1,6}$/.test(v) ? { ok: true, value: String(Number(v)) } : bad('must be a whole number.')
    case 'teams': {
      let list: unknown
      try { list = v.startsWith('[') ? JSON.parse(v) : v.split(',').map((x) => x.trim()).filter(Boolean) } catch { return bad('could not read the list.') }
      if (!Array.isArray(list) || list.some((x) => typeof x !== 'string' || !x.trim() || x.length > 80) || list.length > 50) return bad('must be a list of team names.')
      return { ok: true, value: JSON.stringify([...new Set(list.map((x: string) => x.trim()))]) }
    }
  }
}

export const teamsToText = (json: string) => { try { return (JSON.parse(json) as string[]).join(', ') } catch { return '' } }

// Storage estimate for the Settings page / README (screens x hours x shots-per-hour x average size).
export function storageEstimate(employees: number, intervalMin: number, retentionDays: number, avgKb = 80, hoursPerDay = 8) {
  const perDayMb = (employees * hoursPerDay * (60 / Math.max(1, intervalMin)) * avgKb) / 1024
  return { perDayMb, totalGb: (perDayMb * retentionDays) / 1024 }
}
