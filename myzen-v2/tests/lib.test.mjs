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
