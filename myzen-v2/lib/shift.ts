// Shift, late/early and overtime rules. Pure functions (no I/O) so they are easy to test.
//   late     = first punch-in is later than shift start + grace
//   early    = last punch-out (of a finished day) is earlier than shift end - grace
//   overtime = worked time (punched in minus breaks) beyond the shift length (end - start)
// All clock times are IST wall-clock minutes since midnight.

export const toMin = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm)
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0
}

export interface Shift { start: string; end: string; startMin: number; endMin: number; lengthMin: number; graceMin: number }

export function shiftFor(
  emp: { shift_start?: string | null; shift_end?: string | null } | undefined,
  cfg: { shiftStart: string; shiftEnd: string; graceMinutes: number },
): Shift {
  const start = (emp?.shift_start || cfg.shiftStart).slice(0, 5)
  const end = (emp?.shift_end || cfg.shiftEnd).slice(0, 5)
  const startMin = toMin(start)
  let endMin = toMin(end)
  if (endMin <= startMin) endMin += 24 * 60 // overnight shift
  return { start, end, startMin, endMin, lengthMin: endMin - startMin, graceMin: Math.max(0, cfg.graceMinutes) }
}

export const istMinuteOfDay = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso))
  const h = Number(parts.find((p) => p.type === 'hour')!.value) % 24
  return h * 60 + Number(parts.find((p) => p.type === 'minute')!.value)
}

export interface DayFlags { lateMin: number; earlyMin: number; overtimeMin: number; late: boolean; early: boolean }

export function dayFlags(
  d: { firstIn: string | null; lastOut: string | null; workedMin: number; open: boolean; missingOut: boolean },
  shift: Shift,
): DayFlags {
  let lateMin = 0
  let earlyMin = 0
  if (d.firstIn) {
    const m = istMinuteOfDay(d.firstIn)
    if (m > shift.startMin + shift.graceMin) lateMin = m - shift.startMin
  }
  if (d.firstIn && d.lastOut && !d.open && !d.missingOut) {
    let m = istMinuteOfDay(d.lastOut)
    if (shift.endMin > 24 * 60 && m < shift.startMin) m += 24 * 60
    if (m < shift.endMin - shift.graceMin) earlyMin = shift.endMin - m
  }
  const overtimeMin = d.firstIn && !d.open ? Math.max(0, d.workedMin - shift.lengthMin) : 0
  return { lateMin, earlyMin, overtimeMin, late: lateMin > 0, early: earlyMin > 0 }
}
