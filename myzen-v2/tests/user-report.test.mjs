// Unit tests for the User Detail calculations (lib/userReport.ts). Run: node --test tests/user-report.test.mjs (Node 22+).
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  monthScores, wellness, onTimeStreak, dayTimeline, highlights, alerts, taskGroups, teamRank, idleSpikes, scoreTone, levelOf,
  dayKind, isWorkingDay, mondayOf, performanceTrend, teamDayAverages, monthlySummary, hourly, lastActive, agoText, addDays, datesBetween,
} from '../lib/userReport.ts'

const config = {
  screenshotsEnabled: false, idleThresholdSeconds: 300, shiftStart: '09:00', shiftEnd: '18:00', graceMinutes: 10, policyVersion: '1',
  screenshotIntervalMinutes: 10, weekOffs: [0], saturdayHours: 7, leaveExcluded: true, productivityTarget: 75,
  wellness: { overworkPct: 110, overtimeDays: 3, overtimeHours: 2, underPct: 60, weekendDays: 3 },
  scoring: { weights: { productive: 1, neutral: 0.5, unproductive: 0 }, fullEventsPerMin: 15 },
}
const EMP = 'e1'
// The 5-minute score rollup of a day: `score` = sum(bucket score / 100 x tracked minutes) over `online` tracked minutes (so score / online is the day's average).
const stat = (date, online, score, extra = {}) => ({ employee_id: EMP, stat_date: date, online_minutes: online, active_minutes: online - 30, score_minutes: score, bucket_minutes: online, productive_minutes: 0, unproductive_minutes: 0, idle_minutes: 30, total_breaks_minutes: 0, productivity_percentage: 0, present: true, ...extra })
const punch = (date, hhmm, type) => ({ id: `${date}${hhmm}${type}`, employee_id: EMP, punch_type: type, punch_time: new Date(`${date}T${hhmm}:00+05:30`).toISOString() })
const brk = (date, a, b) => ({ id: `${date}${a}`, employee_id: EMP, break_start: new Date(`${date}T${a}:00+05:30`).toISOString(), break_end: b && new Date(`${date}T${b}:00+05:30`).toISOString(), duration_minutes: null, break_type: 'regular' })
const ctxOf = (o = {}) => ({
  today: '2026-10-08', now: '2026-10-08T05:00:00Z', config, emp: { id: EMP, name: 'E', email: 'e@x', department: 'Eng', role: null, is_manager: false, manager_id: 'm', status: 'online', last_seen: null },
  stats: [], punches: [], breaks: [], timesheet: [], holidays: [], leaves: [], ...o,
})

test('day kinds: Sunday off by default, per-employee week-offs, holidays, leave (excluded or counted by setting)', () => {
  const c = ctxOf({ holidays: [{ id: 'h', holiday_date: '2026-10-02', name: 'Gandhi Jayanti' }], leaves: [{ id: 'l', employee_id: EMP, leave_date: '2026-10-07', leave_type: 'sick', note: null }] })
  assert.equal(dayKind(c, '2026-10-04').kind, 'weekoff')
  assert.equal(dayKind(c, '2026-10-03').kind, 'working', 'Saturday works by default')
  assert.equal(dayKind(c, '2026-10-02').label, 'Gandhi Jayanti')
  assert.equal(isWorkingDay(c, '2026-10-07'), false, 'approved leave leaves the denominator')
  assert.equal(isWorkingDay({ ...c, config: { ...config, leaveExcluded: false } }, '2026-10-07'), true)
  assert.equal(dayKind({ ...c, emp: { ...c.emp, week_offs: [0, 6] } }, '2026-10-03').kind, 'weekoff', 'Saturday off for this employee')
})

test('scores: attendance, capacity, productivity and performance exactly as specified', () => {
  const c = ctxOf({
    holidays: [{ id: 'h', holiday_date: '2026-10-02', name: 'Holiday' }],
    leaves: [{ id: 'l', employee_id: EMP, leave_date: '2026-10-07', leave_type: 'sick', note: null }],
    stats: [stat('2026-10-01', 540, 405), stat('2026-10-03', 420, 210), stat('2026-10-05', 540, 540)],
  })
  const s = monthScores(c, '2026-10')
  // working days up to yesterday: 1, 3, 5, 6 (2 holiday, 4 Sunday, 7 leave, today not present yet) -> 3 of 4 present
  assert.equal(s.detail.workingDays, 4); assert.equal(s.detail.presentDays, 3); assert.equal(s.attendance, 75)
  // expected hours: 9 + 7 (Saturday) + 9 + 9 = 34; online 9 + 7 + 9 = 25
  assert.equal(s.detail.expectedHours, 34); assert.equal(s.detail.onlineHours, 25)
  assert.ok(Math.abs(s.capacity - (25 / 34) * 100) < 1e-9)
  assert.ok(Math.abs(s.productivity - (1155 / 1500) * 100) < 1e-9)
  assert.ok(Math.abs(s.performance - ((25 / 34) * 100 + (1155 / 1500) * 100) / 2) < 1e-9)
  const counted = monthScores({ ...c, config: { ...config, leaveExcluded: false } }, '2026-10')
  assert.equal(counted.detail.workingDays, 5); assert.equal(counted.attendance, 60); assert.equal(counted.detail.expectedHours, 43)
  // today counts for attendance once the employee is present, without lowering capacity
  const withToday = monthScores({ ...c, stats: [...c.stats, stat('2026-10-08', 120, 100)] }, '2026-10')
  assert.equal(withToday.detail.workingDays, 5); assert.equal(withToday.detail.presentDays, 4); assert.equal(withToday.attendance, 80); assert.equal(withToday.detail.expectedHours, 34)
  // online = productive + neutral + unproductive + idle (active + idle), whichever way the row was produced
  assert.equal(monthScores(ctxOf({ stats: [stat('2026-10-01', 600, 300, { active_minutes: 500, idle_minutes: 100 })] }), '2026-10').productivity, 50)
  // productive time is irrelevant: only the 5-minute scores count
  const noisy = monthScores(ctxOf({ stats: [stat('2026-10-01', 540, 100, { productive_minutes: 540 })] }), '2026-10')
  assert.ok(Math.abs(noisy.productivity - (100 / 540) * 100) < 1e-9)
  assert.ok(Math.abs(noisy.bucketHours - 9) < 1e-9, 'hours of data behind the number')
  // a day with presence but no buckets: no productivity and no performance (never productive / online)
  const nobuckets = monthScores(ctxOf({ stats: [stat('2026-10-01', 540, 0, { bucket_minutes: 0, productive_minutes: 540 })] }), '2026-10')
  assert.deepEqual([nobuckets.productivity, nobuckets.performance, nobuckets.bucketHours], [null, null, 0])
  assert.ok(Math.abs(nobuckets.attendance - 100 / 6) < 1e-9, 'attendance does not depend on buckets: 1 of 6 working days')
  // days with buckets are weighted by their tracked time
  const weighted = monthScores(ctxOf({ stats: [stat('2026-10-01', 600, 600), stat('2026-10-03', 200, 0)] }), '2026-10')
  assert.equal(weighted.productivity, 75)
  const empty = monthScores(ctxOf(), '2026-10')
  assert.deepEqual([empty.productivity, empty.capacity, empty.performance, empty.attendance], [null, null, null, null], 'no data is null, not 0')
})

test('score colours: green >= 75, amber 50-75, red < 50', () => {
  assert.deepEqual([80, 75, 74.9, 50, 49.9, 0].map(scoreTone), ['green', 'green', 'amber', 'amber', 'red', 'red'])
})

// 14 days before 2026-10-29 are Oct 15..Oct 28; Sundays are Oct 18 and Oct 25.
const heavy = (perDay, { breaks = true, sundays = false } = {}) => {
  const dates = datesBetween('2026-10-15', '2026-10-28')
  const c = ctxOf({ today: '2026-10-29', now: '2026-10-29T05:00:00Z' })
  c.stats = dates.filter((d) => sundays || ![18, 25].includes(Number(d.slice(8)))).map((d) => stat(d, typeof perDay === 'function' ? perDay(d) : perDay, 100))
  if (breaks) c.breaks = dates.map((d) => brk(d, '13:00', '13:30'))
  return c
}
test('wellness: HEALTHY, UNDERUTILIZED, OVERWORKED, BURNOUT RISK, no breaks, weekend work, NO DATA (thresholds from settings)', () => {
  assert.equal(wellness(heavy(480)).status, 'HEALTHY')
  assert.equal(wellness(heavy(240)).status, 'UNDERUTILIZED')
  const over = wellness(heavy((d) => (d < '2026-10-22' ? 480 : 780)))
  assert.equal(over.status, 'OVERWORKED'); assert.ok(over.avgSharePct > 110)
  assert.equal(wellness(heavy(780)).status, 'BURNOUT RISK', 'overworked in both weeks')
  const nb = wellness(heavy(480, { breaks: false }))
  assert.equal(nb.status, 'OVERWORKED'); assert.equal(nb.noBreaks, true)
  assert.equal(wellness(heavy(480, { sundays: true })).weekendDays, 2)
  const strict = heavy(480, { sundays: true }); strict.config = { ...config, wellness: { ...config.wellness, weekendDays: 2 } }
  assert.equal(wellness(strict).status, 'BURNOUT RISK', 'frequent weekend work')
  const lenient = heavy(480); lenient.config = { ...config, wellness: { ...config.wellness, underPct: 95 } }
  assert.equal(wellness(lenient).status, 'UNDERUTILIZED', 'thresholds are settings')
  assert.equal(wellness(ctxOf({ stats: [stat('2026-10-07', 480, 100)] })).status, 'NO DATA')
  const sat = heavy(480); assert.ok(Math.abs(wellness(sat).avgSharePct - (96 / 104) * 100) < 0.1, '8h a day against 9h weekdays and 7h Saturdays')
})

test('on-time streak counts working days, skips week-offs and leave, and stops at a late login', () => {
  const days = ['2026-10-05', '2026-10-06', '2026-10-07']
  const c = ctxOf({ today: '2026-10-08', now: '2026-10-08T03:00:00Z', punches: days.flatMap((d) => [punch(d, '09:05', 'in'), punch(d, '18:00', 'out')]) })
  assert.equal(onTimeStreak(c), 3, 'today without a punch-in does not break it')
  const late = { ...c, punches: [...c.punches, punch('2026-10-08', '09:30', 'in')] }
  assert.equal(onTimeStreak(late), 0, 'a late login today ends the streak')
  const sunday = ctxOf({ today: '2026-10-05', now: '2026-10-05T05:00:00Z', punches: [punch('2026-10-03', '09:00', 'in'), punch('2026-10-05', '08:55', 'in')] })
  assert.equal(onTimeStreak(sunday), 2, 'Sunday is skipped')
  const leave = { ...c, leaves: [{ id: 'l', employee_id: EMP, leave_date: '2026-10-06', leave_type: 'sick', note: null }], punches: c.punches.filter((p) => !p.id.startsWith('2026-10-06')) }
  assert.equal(onTimeStreak(leave), 2, 'leave neither counts nor breaks')
  assert.equal(onTimeStreak({ ...c, punches: c.punches.filter((p) => !p.id.startsWith('2026-10-06')) }), 1, 'an absent working day breaks it')
})

const bucket = (date, hhmm, score, active = 300, extra = {}) => ({ employee_id: EMP, bucket_start: new Date(`${date}T${hhmm}:00+05:30`).toISOString(), app_seconds: { Code: active }, keystrokes: 50, mouse_events: 20, active_seconds: active, idle_seconds: 300 - active, productive_seconds: active, neutral_seconds: 0, unproductive_seconds: 0, score, ...extra })

test('timeline: activity levels, break, offline gap, manual time and punch markers', () => {
  const d = '2026-10-06'
  const c = ctxOf({
    punches: [punch(d, '09:00', 'in'), punch(d, '12:00', 'out')], breaks: [brk(d, '10:00', '10:15')],
    timesheet: [{ id: 't', employee_id: EMP, entry_date: d, start_time: '11:00:00', end_time: '11:30:00', hours: 0.5, description: 'Call', entry_type: 'manual', approved: true }],
  })
  const buckets = [bucket(d, '09:00', 90), bucket(d, '09:05', 60), bucket(d, '09:10', 30), bucket(d, '09:15', 10), bucket(d, '09:20', 0, 0), ...['09:25', '09:30', '09:35', '09:40', '09:45', '09:50', '09:55'].map((t) => bucket(d, t, 80))]
  const tl = dayTimeline(c, d, buckets)
  const lv = tl.segments.filter((s) => s.type === 'activity').slice(0, 5).map((s) => s.level)
  assert.deepEqual(lv, [4, 3, 2, 1, 0], '>75, 50-75, 25-50, <25, no activity')
  assert.deepEqual(tl.segments.find((s) => s.type === 'activity').detail, { keys: 50, mouse: 20, scroll: 0, activeSeconds: 300, idleSeconds: 0 }, 'hover breakdown; rows without scroll_count read as 0')
  const withScroll = dayTimeline(c, d, [bucket(d, '09:00', 90, 300, { scroll_count: 42 })]).segments.find((s) => s.type === 'activity')
  assert.deepEqual([withScroll.detail.scroll, withScroll.app, withScroll.score], [42, 'Code', 90])
  assert.deepEqual(tl.segments.find((s) => s.type === 'break'), { type: 'break', from: 600, to: 615, label: 'Break' })
  assert.deepEqual(tl.segments.find((s) => s.type === 'manual'), { type: 'manual', from: 660, to: 690, label: 'Call' })
  const off = tl.segments.filter((s) => s.type === 'offline')
  assert.ok(off.length >= 1 && off[0].from === 600 + 15 && off.at(-1).to === 720, `offline from end of break to punch-out: ${JSON.stringify(off)}`)
  assert.ok(!off.some((s) => s.from < 600 && s.to > 600), 'break time is not offline')
  assert.deepEqual(tl.markers.map((m) => [m.type, m.at]), [['in', 540], ['out', 720]])
  assert.equal(levelOf({ score: 75, active_seconds: 300 }), 3); assert.equal(levelOf({ score: 75.01, active_seconds: 300 }), 4)
  const noData = dayTimeline(c, d, [])
  assert.equal(noData.hasBuckets, false); assert.ok(noData.segments.some((s) => s.type === 'worked'), 'days without buckets still show the punched-in span')
  assert.equal(dayTimeline(ctxOf(), '2026-10-04', []).kind, 'weekoff')
})

test('highlights and alerts: late logins, benchmark, early logout, long break, overtime, idle spikes, distracting app', () => {
  const week = ['2026-10-05', '2026-10-06', '2026-10-07']
  const c = ctxOf({
    punches: [punch(week[0], '09:30', 'in'), punch(week[0], '19:30', 'out'), punch(week[1], '09:40', 'in'), punch(week[1], '17:00', 'out'), punch(week[2], '09:00', 'in'), punch(week[2], '18:00', 'out')],
    breaks: [brk(week[1], '13:00', '14:30')],
    stats: week.map((d) => stat(d, 480, 420)),
  })
  const idle = Array.from({ length: 7 }, (_, i) => bucket(week[0], `11:${String(i * 5).padStart(2, '0')}`, 0, 0, { idle_seconds: 300 }))
  const h = highlights(c, week, idle, { app: 'youtube.com', minutes: 90 })
  const by = (t) => h.find((x) => x.title.startsWith(t))
  assert.ok(by('Frequent late logins').detail.includes('05 Oct') && by('Frequent late logins').detail.includes('06 Oct'))
  assert.equal(by('High productivity').tone, 'good'); assert.match(by('High productivity').detail, /88%/)
  assert.ok(by('Early logouts')); assert.ok(by('Long breaks')); assert.ok(by('Overtime')); assert.ok(by('Idle spikes')); assert.ok(by('Top distracting app').detail.includes('youtube.com'))
  assert.equal(highlights(ctxOf(), week, [], null)[0].title, 'Nothing notable yet')
  assert.equal(idleSpikes(idle.slice(0, 5)).length, 0, 'under 30 minutes is not a spike'); assert.equal(idleSpikes(idle)[0].minutes, 35)
  const al = alerts(ctxOf({ today: '2026-10-08', now: '2026-10-08T06:00:00Z', punches: [punch('2026-10-08', '09:30', 'in')], stats: [stat('2026-10-07', 480, 100)] }), [bucket('2026-10-08', '09:30', 80)])
  assert.ok(al.some((a) => a.title === 'Late today')); assert.ok(al.some((a) => /Idle for/.test(a.title))); assert.ok(al.some((a) => a.title === 'Low productivity day'))
})

test('task insights group by project column, [Project] prefix or "Project: task", else General', () => {
  const e = (description, hours, project = null) => ({ id: description, employee_id: EMP, entry_date: '2026-10-05', start_time: null, end_time: null, hours, description, entry_type: 'manual', approved: true, project })
  const g = taskGroups([e('Sprint planning', 2, 'Atlas'), e('[Atlas] Code review', 1), e('Support: Prod incident', 3), e('Misc admin', 0.5)])
  assert.deepEqual(g.map((x) => x.hours), [3, 3, 0.5], 'sorted by hours'); assert.deepEqual(g.map((x) => x.project).sort(), ['Atlas', 'General', 'Support'])
  assert.equal(g.find((x) => x.project === 'Atlas').entries.length, 2)
  assert.equal(g.find((x) => x.project === 'Support').entries[0].task, 'Prod incident')
})

test('team rank, percentile, trend, summary, hourly and last-active helpers', () => {
  const mk = (id, prod) => ({ ...ctxOf({ today: '2026-10-08', stats: [stat('2026-10-05', 540, prod), stat('2026-10-06', 540, prod)] }), emp: { ...ctxOf().emp, id } })
  const team = [mk('a', 500), mk('b', 400), mk('c', 300)].map((c) => ({ ...c, stats: c.stats.map((s) => ({ ...s, employee_id: c.emp.id })) }))
  const r = teamRank(team, 'b', '2026-10')
  assert.deepEqual([r.rank, r.of, r.percentile], [2, 3, 50]); assert.equal(teamRank(team, 'a', '2026-10').percentile, 100); assert.equal(teamRank(team, 'zzz', '2026-10'), null)
  assert.equal(mondayOf('2026-10-08'), '2026-10-05'); assert.equal(mondayOf('2026-10-04'), '2026-09-28')
  const trend = performanceTrend(team[0], '2026-10-05')
  assert.equal(trend.length, 7); assert.equal(trend[0].target, 75); assert.equal(trend[3].performance, null, 'no data = gap, not zero')
  assert.ok(trend[0].performance > 90 && trend[0].capacity === 100)
  assert.ok(teamDayAverages(team, ['2026-10-05', '2026-10-07'])['2026-10-05'] > 0); assert.equal(teamDayAverages(team, ['2026-10-07'])['2026-10-07'], null)
  const rows = monthlySummary(team[0], ['2026-09', '2026-10'])
  assert.deepEqual(rows.map((x) => x.month), ['2026-10', '2026-09'], 'newest first'); assert.equal(rows[1].performance, null); assert.equal(rows[1].attendance, null, 'a month without any data is not 0% attendance')
  const hr = hourly([bucket('2026-10-06', '09:00', 80), bucket('2026-10-06', '09:05', 40), bucket('2026-10-06', '14:00', 100, 300, { keystrokes: 7, mouse_events: 3 })])
  assert.equal(hr.hours[9].keystrokes, 100); assert.equal(hr.hours[9].avgScore, 60); assert.equal(hr.hours[14].keystrokes, 7); assert.equal(hr.matrix[0].scores[9], 60)
  const la = lastActive(ctxOf({ emp: { ...ctxOf().emp, status: 'online' }, now: '2026-10-08T05:00:00Z' }), [bucket('2026-10-08', '10:25', 50, 50)])
  assert.equal(la.minutesAgo, 4, 'last active 10:25:50, now 10:30'); assert.equal(la.live, true)
  assert.equal(lastActive(ctxOf({ emp: { ...ctxOf().emp, status: 'offline' } }), [bucket('2026-10-08', '10:25', 50, 50)]).live, false)
  assert.equal(agoText(0), 'just now'); assert.equal(agoText(1), '1 minute ago'); assert.equal(agoText(75), '1 h 15 min ago'); assert.equal(agoText(3000), '2 days ago'); assert.equal(agoText(null), 'never')
  assert.equal(addDays('2026-10-31', 1), '2026-11-01')
})

import { validateEmployeeSettings } from '../lib/employeeSettings.ts'
import { userReportRows } from '../lib/userExport.ts'

test('per-employee settings validation: shapes, ranges, nulls reset to the org default, manager mapping is admin-only', () => {
  const ok = (b, admin = false) => validateEmployeeSettings(b, admin)
  assert.deepEqual(ok({ week_offs: [6, 0, 6], productivity_target: '80', shift_start: '10:00', screenshots_enabled: false, screenshot_interval_minutes: 5 }).value,
    { week_offs: [0, 6], productivity_target: 80, shift_start: '10:00', screenshots_enabled: false, screenshot_interval_minutes: 5 })
  assert.deepEqual(ok({ week_offs: null, shift_end: '', productivity_target: null, screenshots_enabled: null }).value, { week_offs: null, shift_end: null, productivity_target: null, screenshots_enabled: null })
  for (const bad of [{ week_offs: [7] }, { week_offs: [0, 1, 2, 3, 4, 5, 6] }, { week_offs: 'sun' }, { shift_start: '9:00' }, { shift_end: '24:00' }, { productivity_target: 0 }, { productivity_target: 101 }, { productivity_target: 7.5 }, { screenshot_interval_minutes: 0 }, { screenshot_interval_minutes: 121 }, { screenshots_enabled: 'yes' }, {}, { is_admin: true }])
    assert.equal(ok(bad).ok, false, JSON.stringify(bad))
  assert.equal(ok({ manager_id: '5b1608bc-c8fc-4333-ac47-30cfc0c457f3' }).ok, false, 'non-admin')
  assert.equal(ok({ manager_id: '5b1608bc-c8fc-4333-ac47-30cfc0c457f3' }, true).ok, true)
  assert.equal(ok({ manager_id: 'x' }, true).ok, false)
})

test('user report export: scores, wellness and one row per day of the month', () => {
  const c = ctxOf({ stats: [stat('2026-10-05', 540, 400)], punches: [punch('2026-10-05', '09:30', 'in'), punch('2026-10-05', '18:30', 'out')] })
  const rows = userReportRows(c, '2026-10')
  assert.deepEqual(rows[1], ['Employee', 'E']); assert.ok(rows.some((r) => r[0] === 'Productivity % (avg 5-min score)' && r[1] === +((400 / 540) * 100).toFixed(1)) && rows.some((r) => r[0] === '5-min data (h)' && r[1] === 9))
  const head = rows.findIndex((r) => r[0] === 'Date')
  const days = rows.slice(head + 1)
  assert.equal(days.length, 8, 'Oct 1 to today (Oct 8)')
  const d5 = days.find((r) => r[0] === '2026-10-05')
  assert.deepEqual([d5[2], d5[3], d5[4], d5[10]], ['present', '09:30', '18:30', 30], 'late by 30 minutes')
  assert.deepEqual([d5[8], d5[9]], [540, +((400 / 540) * 100).toFixed(1)], '5-min data minutes and the day average')
  assert.equal(days.find((r) => r[0] === '2026-10-06')[9], 'No data')
  assert.equal(days.find((r) => r[0] === '2026-10-04')[1], 'weekoff'); assert.equal(days.find((r) => r[0] === '2026-10-06')[2], 'absent')
})

// ------------------------------------------------------------------------------------------ midnight (IST)
import { dayInfos } from '../lib/userReport.ts'
import { creditWork, creditBreaks, istDayStart } from '../lib/workSegments.ts'

const at = (s) => new Date(`${s}+05:30`).toISOString()
const pun = (s, type) => ({ id: s + type, employee_id: EMP, punch_type: type, punch_time: at(s) })

test('midnight: a shift across 00:00 is credited to both IST days, never to one', () => {
  const c = ctxOf({ today: '2026-12-04', now: at('2026-12-04T13:47:00'), punches: [pun('2026-12-03T22:00:00', 'in'), pun('2026-12-04T01:30:00', 'out')], breaks: [brk('2026-12-03', '23:30', null)].map((b) => ({ ...b, break_end: at('2026-12-04T00:30:00') })) })
  const d = dayInfos(c)
  assert.equal(d.get('2026-12-03').workedMin + d.get('2026-12-03').breakMin, 120, '22:00-24:00 on 3 Dec')
  assert.equal(d.get('2026-12-04').workedMin + d.get('2026-12-04').breakMin, 90, '00:00-01:30 on 4 Dec')
  assert.equal(d.get('2026-12-03').breakMin, 30); assert.equal(d.get('2026-12-04').breakMin, 30, 'the break is split too')
  assert.equal(d.get('2026-12-03').missingOut, false)
  assert.equal(d.get('2026-12-04').lastOut, at('2026-12-04T01:30:00'))
  assert.equal(d.get('2026-12-04').open, false, 'punched out: nothing is "in progress"')
})

test('midnight: still punched in from yesterday shows as punched in today, with today\'s part open and yesterday flagged', () => {
  const c = ctxOf({ today: '2026-12-04', now: at('2026-12-04T09:00:00'), punches: [pun('2026-12-03T20:00:00', 'in')] })
  const d = dayInfos(c)
  assert.equal(d.get('2026-12-03').missingOut, true)
  assert.equal(d.get('2026-12-03').workedMin, 240, '20:00-24:00')
  assert.deepEqual([d.get('2026-12-04').open, d.get('2026-12-04').workedMin], [true, 540], 'today from 00:00 to now')
})

test('midnight: a forgotten punch-out is not stretched over every day since, and 4 Dec is its own day', () => {
  const credit = creditWork([pun('2026-12-01T20:00:00', 'in')], Date.parse(at('2026-12-04T10:00:00')))
  assert.deepEqual([...credit.keys()], ['2026-12-01', '2026-12-04'])
  assert.equal(credit.get('2026-12-01').workedMs, 4 * 3600000)
  assert.equal(credit.get('2026-12-04').workedMs, 10 * 3600000)
  assert.equal(istDayStart(Date.parse(at('2026-12-04T00:00:00'))), Date.parse(at('2026-12-04T00:00:00')))
  assert.equal(istDayStart(Date.parse(at('2026-12-03T23:59:59'))), Date.parse(at('2026-12-03T00:00:00')))
  const br = creditBreaks([{ break_start: at('2026-12-03T23:00:00'), break_end: null, duration_minutes: null }], Date.parse(at('2026-12-04T09:00:00')))
  assert.deepEqual([...br], [['2026-12-03', 60]], 'an open break from yesterday stops at its midnight')
})
