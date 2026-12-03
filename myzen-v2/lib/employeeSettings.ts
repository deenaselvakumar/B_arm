// Validation for per-employee settings (User Detail > Settings). Shared by the API and its tests.
export interface EmployeeSettingsInput {
  shift_start: string | null
  shift_end: string | null
  week_offs: number[] | null
  screenshots_enabled: boolean | null
  screenshot_interval_minutes: number | null
  productivity_target: number | null
  manager_id?: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function validateEmployeeSettings(b: Record<string, unknown>, isAdmin: boolean): { ok: true; value: Partial<EmployeeSettingsInput> } | { ok: false; error: string } {
  const out: Partial<EmployeeSettingsInput> = {}
  const nullable = (v: unknown) => v === null || v === ''
  for (const k of ['shift_start', 'shift_end'] as const) {
    if (!(k in b)) continue
    if (nullable(b[k])) out[k] = null
    else if (typeof b[k] === 'string' && TIME.test(b[k] as string)) out[k] = b[k] as string
    else return { ok: false, error: `${k === 'shift_start' ? 'Shift start' : 'Shift end'} must be HH:MM (24 hour).` }
  }
  if ('week_offs' in b) {
    const w = b.week_offs
    if (w === null) out.week_offs = null
    else if (Array.isArray(w) && w.length <= 6 && w.every((x) => Number.isInteger(x) && x >= 0 && x <= 6)) out.week_offs = [...new Set(w as number[])].sort()
    else return { ok: false, error: 'Week-offs must be weekday numbers 0-6 (0 = Sunday), at most six.' }
  }
  if ('screenshots_enabled' in b) {
    if (nullable(b.screenshots_enabled)) out.screenshots_enabled = null
    else if (typeof b.screenshots_enabled === 'boolean') out.screenshots_enabled = b.screenshots_enabled
    else return { ok: false, error: 'Screenshots must be default, on or off.' }
  }
  for (const [k, lo, hi, label] of [['screenshot_interval_minutes', 1, 120, 'Screenshot interval'], ['productivity_target', 1, 100, 'Productivity target']] as const) {
    if (!(k in b)) continue
    if (nullable(b[k])) out[k] = null
    else if (Number.isInteger(Number(b[k])) && Number(b[k]) >= lo && Number(b[k]) <= hi) out[k] = Number(b[k])
    else return { ok: false, error: `${label} must be a whole number from ${lo} to ${hi}.` }
  }
  if ('manager_id' in b) {
    if (!isAdmin) return { ok: false, error: 'Only an administrator can change the manager mapping.' }
    if (typeof b.manager_id !== 'string' || !UUID.test(b.manager_id)) return { ok: false, error: 'Pick a manager.' }
    out.manager_id = b.manager_id
  }
  if (!Object.keys(out).length) return { ok: false, error: 'Nothing to save.' }
  return { ok: true, value: out }
}
