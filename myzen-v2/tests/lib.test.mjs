// Pure-function tests for shift rules and the XLSX writer. Run: node --test tests/lib.test.mjs (Node 22+).
import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, strFromU8 } from 'fflate'
import { shiftFor, dayFlags, toMin } from '../lib/shift.ts'
import { buildXlsx } from '../lib/xlsx.ts'

const cfg = { shiftStart: '09:00', shiftEnd: '18:00', graceMinutes: 10 }
const shift = shiftFor(undefined, cfg)
const ist = (hhmm) => new Date(`2026-10-05T${hhmm}:00+05:30`).toISOString()
const day = (inT, outT, workedMin, extra = {}) => ({ firstIn: inT && ist(inT), lastOut: outT && ist(outT), workedMin, open: false, missingOut: false, ...extra })

test('shift: defaults, overrides and overnight shifts', () => {
  assert.equal(shift.lengthMin, 540)
  assert.equal(toMin('09:30'), 570)
  const night = shiftFor({ shift_start: '22:00', shift_end: '06:00' }, cfg)
  assert.equal(night.lengthMin, 480)
  assert.equal(shiftFor({ shift_start: '10:00:00', shift_end: '19:00:00' }, cfg).start, '10:00')
})

test('late/early flags respect the grace period', () => {
  assert.equal(dayFlags(day('09:10', '18:00', 480), shift).late, false, 'exactly at the grace limit is on time')
  const late = dayFlags(day('09:11', '18:00', 480), shift)
  assert.equal(late.late, true); assert.equal(late.lateMin, 11)
  assert.equal(dayFlags(day('09:00', '17:50', 480), shift).early, false)
  const early = dayFlags(day('09:00', '17:30', 480), shift)
  assert.equal(early.early, true); assert.equal(early.earlyMin, 30)
})

test('early logout is not flagged while the day is still open or the punch-out is missing', () => {
  assert.equal(dayFlags(day('09:00', '12:00', 180, { open: true }), shift).early, false)
  assert.equal(dayFlags(day('09:00', '12:00', 180, { missingOut: true }), shift).early, false)
  assert.equal(dayFlags(day(null, null, 0), shift).late, false, 'no punch, no flag')
})

test('overtime is worked time beyond the shift length, only for finished days', () => {
  assert.equal(dayFlags(day('09:00', '20:00', 600), shift).overtimeMin, 60)
  assert.equal(dayFlags(day('09:00', '18:00', 540), shift).overtimeMin, 0)
  assert.equal(dayFlags(day('09:00', '18:00', 400), shift).overtimeMin, 0)
  assert.equal(dayFlags(day('09:00', '20:00', 600, { open: true }), shift).overtimeMin, 0)
})

test('xlsx: valid zip with sheet data, bold header, and no executable formulas', () => {
  const bytes = buildXlsx([['Name', 'Hours', 'Note'], ['=HYPERLINK("http://evil")', 7.5, 'a & <b>'], ['+cmd', 8, '']], 'Report')
  const files = unzipSync(bytes)
  assert.ok(files['[Content_Types].xml'] && files['xl/workbook.xml'] && files['xl/worksheets/sheet1.xml'])
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml'])
  assert.ok(!/<f>/.test(sheet), 'no formula cells')
  assert.match(sheet, /t="inlineStr"/)
  assert.ok(sheet.includes('a &amp; &lt;b&gt;'), 'XML-escaped')
  assert.match(sheet, /<v>7\.5<\/v>/, 'numbers stay numeric')
  assert.match(sheet, /<c r="A1" s="1"/, 'header row is styled bold')
  assert.match(sheet, /<t xml:space="preserve">=HYPERLINK/, 'formula-looking text is stored as plain text')
  assert.match(strFromU8(files['xl/workbook.xml']), /name="Report"/)
})

// ------------------------------------------------------------------------------------------------ scoring
import { readFileSync } from 'node:fs'
import { scoreParts, summarizeBuckets, bucketsFromSessions, prodPctOf, scoreBand, topApps, BUCKET_MS } from '../lib/scoring.ts'

const vectors = JSON.parse(readFileSync(new URL('./score-vectors.json', import.meta.url), 'utf8'))

test('scoring: the shared vectors give the same scores as the desktop agent', () => {
  for (const v of vectors.vectors) {
    const r = scoreParts(v.bucket)
    assert.equal(r.score, v.expected.score, v.name)
    assert.equal(r.idleBucket, v.expected.idleBucket, v.name)
  }
})

test('scoring: daily % is the time-weighted average of bucket scores', () => {
  const row = (score, tracked, active = tracked) => ({ employee_id: 'e', bucket_start: 'x', app_seconds: {}, keystrokes: 1, mouse_events: 1, active_seconds: active, idle_seconds: tracked - active, productive_seconds: 0, neutral_seconds: 0, unproductive_seconds: 0, score })
  const s = vectors.day.weightedExample
  assert.equal(summarizeBuckets(s.scores.map((sc, i) => row(sc, s.trackedSeconds[i]))).pct, s.expectedPct)
  assert.equal(summarizeBuckets([]).pct, 0)
  assert.equal(summarizeBuckets([row(80, 0)]).pct, 0, 'a bucket with no tracked time is ignored')
  assert.equal(scoreBand(row(0, 300, 0)), 'idle'); assert.equal(scoreBand(row(30, 300)), 'low'); assert.equal(scoreBand(row(55, 300)), 'mid'); assert.equal(scoreBand(row(90, 300)), 'high')
  assert.deepEqual(topApps([{ ...row(1, 1), app_seconds: { A: 10, B: 30 } }, { ...row(1, 1), app_seconds: { A: 30 } }]), [{ app: 'A', seconds: 40 }, { app: 'B', seconds: 30 }])
})

test('daily rows: bucket-scored days and legacy days combine without mixing up denominators', () => {
  assert.equal(prodPctOf([{ online_minutes: 100, productive_minutes: 50 }]), 50, 'legacy day: productive / online')
  assert.equal(prodPctOf([{ online_minutes: 100, productive_minutes: 90, score_minutes: 30, bucket_minutes: 60 }]), 50, 'bucket day wins over the legacy fields')
  assert.equal(prodPctOf([{ online_minutes: 100, productive_minutes: 50 }, { online_minutes: 100, productive_minutes: 0, score_minutes: 50, bucket_minutes: 100 }]), 50)
  assert.equal(prodPctOf([{ online_minutes: 0, productive_minutes: 0 }]), 0)
  assert.equal(prodPctOf([]), 0)
})

test('demo buckets: derived from sessions, aligned, bounded, deterministic and consistent with the demo daily stats', () => {
  const s = (a, b, app, category, is_active = true) => ({ start_time: `2026-10-29T${a}:00Z`, end_time: `2026-10-29T${b}:00Z`, app_name: app, category, is_active })
  const sessions = [s('04:03', '04:12', 'Visual Studio Code', 'productive'), s('04:12', '04:20', 'Idle', 'neutral', false), s('04:20', '04:25', 'Slack', 'neutral')]
  const a = bucketsFromSessions('emp', sessions)
  assert.deepEqual(a, bucketsFromSessions('emp', sessions))
  assert.equal(a.length, 5)
  assert.ok(a.every((b) => Date.parse(b.bucket_start) % BUCKET_MS === 0))
  assert.ok(a.every((b) => b.active_seconds + b.idle_seconds <= 300 && b.score >= 0 && b.score <= 100))
  assert.equal(a[0].active_seconds + a[0].idle_seconds, 120, 'the first bucket only holds the last two minutes before 04:05')
  assert.ok(a.some((b) => b.active_seconds === 0 && b.app_seconds.Idle), 'an all-idle bucket is reported as idle with score 0')
  assert.equal(a.find((b) => b.active_seconds === 0).score, 0)

  const demo = JSON.parse(readFileSync(new URL('../lib/demoData.json', import.meta.url), 'utf8'))
  const last14 = demo.sessions.filter((x) => x.start_time >= '2026-10-16T00:00:00+05:30')
  const buckets = demo.employees.flatMap((e) => bucketsFromSessions(e.id, last14.filter((x) => x.employee_id === e.id)))
  assert.ok(buckets.length > 500)
  const day = demo.dailyStats.filter((r) => r.bucket_minutes > 0)
  assert.ok(day.length >= 6)
  const ids = new Set(demo.employees.map((e) => e.id))
  for (const r of day) {
    const mine = buckets.filter((b) => b.employee_id === r.employee_id && new Date(b.bucket_start).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === r.stat_date)
    assert.ok(ids.has(r.employee_id))
    const sum = summarizeBuckets(mine)
    assert.ok(Math.abs(sum.pct - r.productivity_percentage) < 0.05, `${r.stat_date}: ${sum.pct} vs ${r.productivity_percentage}`)
    assert.ok(Math.abs(r.bucket_minutes - sum.trackedSeconds / 60) < 0.02)
    assert.equal(r.keystrokes, sum.keystrokes)
  }
})
