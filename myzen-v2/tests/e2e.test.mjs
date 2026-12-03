import { fileURLToPath } from 'node:url'
// End-to-end: real schema.sql/seed.sql (PGlite) + built Next portal (`next start`) + real desktop-agent core.
// Run `npm run build` first, then `npm run e2e`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { startShim, SERVICE_KEY, ANON_KEY } from './pg-shim.mjs'

const require = createRequire(import.meta.url)
const { makeCore, run } = require('../desktop-agent/test/helpers.js')

const PORTAL = 'http://127.0.0.1:3200'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const MIN = 60000

let shim, next
const sql = async (q) => (await fetch(`${shim.url}/__sql`, { method: 'POST', body: q }).then((r) => r.json()))

async function portalLogin(email, password) {
  const res = await fetch(`${PORTAL}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0]
  return { status: res.status, cookie }
}
const get = (path, cookie) => fetch(`${PORTAL}${path}`, { headers: cookie ? { cookie } : {}, redirect: 'manual' })
const post = (path, body, cookie) => fetch(`${PORTAL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })

function agent(extra = {}) {
  return makeCore({ now: () => Date.now(), settings: { supabaseUrl: shim.url, supabaseAnonKey: ANON_KEY, portalUrl: PORTAL, ...extra } })
}

test.before(async () => {
  shim = await startShim({ port: 4020 })
  next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', '3200'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: shim.url, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, SESSION_SECRET: 'e2e-secret', LOGIN_RATE_LIMIT: '1000', CRON_SECRET: 'cron-e2e-secret' },
    stdio: 'ignore',
  })
  for (let i = 0; i < 60; i++) {
    try { await fetch(PORTAL); break } catch { await new Promise((r) => setTimeout(r, 500)) }
  }
})
test.after(async () => { next?.kill(); await shim?.close() })

test('manager login: only managers, and only with the right password', async () => {
  assert.equal((await portalLogin('manager@barm.in', 'wrong')).status, 401)
  assert.equal((await portalLogin('deena.s@barm.in', 'myzen123')).status, 401, 'employees cannot log in to the portal')
  const ok = await portalLogin('manager@barm.in', 'myzen123')
  assert.equal(ok.status, 200)
  assert.ok(ok.cookie.startsWith('myzen_session='))
})

test('portal pages and APIs require a session', async () => {
  for (const p of ['/dashboard', '/screenshots', '/employees']) assert.equal((await get(p)).status, 307, p)
  for (const p of ['/api/snapshot', '/api/screenshots', '/api/screenshots/00000000-0000-4000-8000-000000000001/image']) assert.equal((await get(p)).status, 401, p)
  assert.equal((await post('/api/employees', {})).status, 401)
})

test('managers see only the employees mapped to them', async () => {
  const m1 = await portalLogin('manager@barm.in', 'myzen123')
  const s1 = await (await get('/api/snapshot', m1.cookie)).json()
  assert.equal(s1.mode, 'supabase')
  assert.equal(s1.manager.email, 'manager@barm.in')
  const names1 = s1.employees.map((e) => e.name).sort()
  assert.deepEqual(names1, ['Arun Kumar', 'Chandru P', 'Deena Selvakumar', 'Meera Nair', 'Priya Sharma', 'Riya Menon'])
  const vikram = (await sql(`select id from employees where email = 'vikram.s@barm.in'`))[0].id
  const mine = new Set(s1.employees.map((e) => e.id))
  for (const k of ['dailyStats', 'punches', 'breaks', 'timesheet', 'sessions']) {
    assert.ok(s1[k].length > 0 || k === 'sessions', k)
    assert.ok(s1[k].every((r) => mine.has(r.employee_id)), `${k} only contains mapped employees`)
    assert.ok(!s1[k].some((r) => r.employee_id === vikram), `${k} excludes Vikram`)
  }
  const m2 = await portalLogin('manager2@barm.in', 'myzen123')
  const s2 = await (await get('/api/snapshot', m2.cookie)).json()
  assert.deepEqual(s2.employees.map((e) => e.name), ['Vikram Singh'])
  assert.ok(s2.dailyStats.every((r) => r.employee_id === vikram))
})

test('manager can add an employee; validation and duplicates are enforced', async () => {
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const good = { name: 'Test Hire', email: 'Test.Hire@barm.in', department: 'AI/ML', role: 'Intern', password: 'Passw0rd!x' }
  const r = await post('/api/employees', good, m1)
  assert.equal(r.status, 200, await r.clone().text())
  assert.equal((await post('/api/employees', good, m1)).status, 409)
  assert.equal((await post('/api/employees', { ...good, email: 'x@barm.in', password: 'short' }, m1)).status, 400)
  assert.equal((await post('/api/employees', { ...good, email: 'not-an-email' }, m1)).status, 400)
  const row = (await sql(`select email, is_manager, manager_id is not null as mapped, password_hash <> 'Passw0rd!x' as hashed from employees where email = 'test.hire@barm.in'`))[0]
  assert.deepEqual(row, { email: 'test.hire@barm.in', is_manager: false, mapped: true, hashed: true })
  const snap = await (await get('/api/snapshot', m1)).json()
  assert.ok(snap.employees.some((e) => e.email === 'test.hire@barm.in'), 'appears on the adding manager\'s portal')
  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  assert.ok(!(await (await get('/api/snapshot', m2)).json()).employees.some((e) => e.email === 'test.hire@barm.in'), 'not on the other manager\'s portal')
})

test('new employee logs into the agent; everything they record shows up on their manager\'s portal', async () => {
  const { core, source, now } = agent()
  await assert.rejects(core.login('test.hire@barm.in', 'wrong-pass'), /Invalid email or password/)
  await core.login('test.hire@barm.in', 'Passw0rd!x')
  core.punch('in')
  source.win = { app: 'Visual Studio Code', url: null }
  await core.monitor.tick()
  await new Promise((r) => setTimeout(r, 1200))
  await core.monitor.tick()
  core.startBreak(); core.endBreak()
  core.logTime({ date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), hours: 1.5, description: 'Onboarding workshop' })
  core.monitor.closeCurrent()
  const r = await core.syncNow()
  assert.ok(r.ok, JSON.stringify(r))

  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const snap = await (await get('/api/snapshot', m1)).json()
  const emp = snap.employees.find((e) => e.email === 'test.hire@barm.in')
  assert.ok(emp)
  assert.ok(snap.punches.some((p) => p.employee_id === emp.id && p.punch_type === 'in'), 'punch visible')
  assert.ok(snap.breaks.some((b) => b.employee_id === emp.id), 'break visible')
  assert.ok(snap.timesheet.some((t) => t.employee_id === emp.id && t.description === 'Onboarding workshop'), 'timesheet visible')
  assert.ok(snap.sessions.some((s) => s.employee_id === emp.id && s.app_name === 'Visual Studio Code'), 'app activity visible')
  assert.ok(snap.dailyStats.some((s) => s.employee_id === emp.id), 'daily stats visible')
  assert.equal(snap.presence[emp.id], 'online')

  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  assert.ok(!(await (await get('/api/snapshot', m2)).json()).punches.some((p) => p.employee_id === emp.id), 'other manager cannot see it')
})

test('demo new hire Riya Menon (Welcome@123) can log in on a fresh PC', async () => {
  const { core } = agent()
  await assert.rejects(core.login('riya.menon@barm.in', 'myzen123'), /Invalid email or password/)
  const e = await core.login('riya.menon@barm.in', 'Welcome@123')
  assert.equal(e.name, 'Riya Menon')
  assert.equal(core.state().stats.online, 0)
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const snap = await (await get('/api/snapshot', m1)).json()
  assert.ok(snap.employees.some((x) => x.email === 'riya.menon@barm.in'))
})

test('screenshots: off by default; when enabled the agent uploads and only the mapped manager can view', async () => {
  const riya = agent({ screenshots: { enabled: true, teams: [], intervalMinutes: 10 } })
  riya.core.screenshots.capturer = async () => PNG
  await riya.core.login('riya.menon@barm.in', 'Welcome@123')
  riya.core.punch('in')

  // default: org switch off -> agent will not capture, server refuses uploads
  assert.equal(await riya.core.screenshots.maybeCapture(), null)
  const token = riya.core.store.session.token
  const direct = (body, headers = {}) => fetch(`${PORTAL}/api/agent/screenshot`, {
    method: 'POST', body, headers: { Authorization: `Bearer ${token}`, 'X-Shot-Id': '11111111-1111-4111-8111-111111111111', 'X-Captured-At': new Date().toISOString(), ...headers },
  })
  assert.equal((await direct(PNG)).status, 403, 'server refuses while disabled')

  // org enables screenshots for Engineering only
  await sql(`update system_config set config_value = 'true' where config_key = 'screenshots_enabled'`)
  await sql(`update system_config set config_value = '["Engineering"]' where config_key = 'screenshot_teams'`)
  await riya.core.login('riya.menon@barm.in', 'Welcome@123')
  const file = await riya.core.screenshots.maybeCapture()
  assert.ok(file, 'agent captures once enabled')
  assert.ok((await riya.core.syncNow()).ok)
  const shot = (await sql(`select id, uploaded, storage_path, blurred, size_bytes from screenshots`))[0]
  assert.ok(shot.size_bytes > 0 && shot.size_bytes <= 80 * 1024)
  assert.equal(shot.uploaded, true)
  assert.match(shot.storage_path, /\.jpg$/, 'agent uploads a compressed JPEG')
  assert.ok(shim.objects.has(`screenshots/${shot.storage_path}`), 'bytes are in the (private) bucket')

  // server-side validation
  assert.equal((await direct(Buffer.from('not an image'))).status, 415)
  assert.equal((await direct(PNG, { 'X-Shot-Id': 'nope' })).status, 400)
  assert.equal((await fetch(`${PORTAL}/api/agent/screenshot`, { method: 'POST', body: PNG, headers: { Authorization: 'Bearer bogus', 'X-Shot-Id': '11111111-1111-4111-8111-111111111112', 'X-Captured-At': new Date().toISOString() } })).status, 401)

  // a team that is not allowed is refused by the server even with a valid token
  const priya = agent({ screenshots: { enabled: true, teams: [], intervalMinutes: 10 } })
  await priya.core.login('priya.s@barm.in', 'myzen123')
  const pr = await fetch(`${PORTAL}/api/agent/screenshot`, { method: 'POST', body: PNG, headers: { Authorization: `Bearer ${priya.core.store.session.token}`, 'X-Shot-Id': '22222222-2222-4222-8222-222222222222', 'X-Captured-At': new Date().toISOString() } })
  assert.equal(pr.status, 403)

  // manager 1 (Riya's manager) sees it; manager 2 does not
  const riyaId = (await sql(`select id from employees where email = 'riya.menon@barm.in'`))[0].id
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const list = await (await get(`/api/screenshots?employee=${riyaId}`, m1)).json()
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0].id, shot.id)
  assert.equal(list.enabled, true)
  const img = await get(`/api/screenshots/${shot.id}/image`, m1)
  assert.equal(img.status, 200)
  assert.equal(img.headers.get('content-type'), 'image/jpeg')
  assert.match(img.headers.get('cache-control'), /no-store/)
  const bytes = Buffer.from(await img.arrayBuffer())
  assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xd8])
  assert.deepEqual(bytes, shim.objects.get(`screenshots/${shot.storage_path}`).bytes, 'served bytes are exactly what is in the bucket')
  const all = await (await get('/api/screenshots', m1)).json()
  assert.ok(all.items.every((i) => all.employees.some((e) => e.id === i.employee_id)))

  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  assert.equal((await get(`/api/screenshots?employee=${riyaId}`, m2)).status, 403)
  assert.equal((await (await get('/api/screenshots', m2)).json()).items.length, 0)
  assert.equal((await get(`/api/screenshots/${shot.id}/image`, m2)).status, 404, 'other manager gets 404, not the image')
})

test('portal starts on Node 18/20 without a native WebSocket (supabase-js realtime stubbed)', async () => {
  assert.equal((await get('/api/snapshot', (await portalLogin('manager@barm.in', 'myzen123')).cookie)).status, 200)
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const send = (method, path, body, cookie) => fetch(`${PORTAL}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })

test('new pages and APIs need a session', async () => {
  for (const p of ['/settings', '/rules', '/calendar']) assert.equal((await get(p)).status, 307, p)
  for (const p of ['/api/settings', '/api/rules', '/api/audit']) assert.equal((await get(p)).status, 401, p)
  assert.equal((await send('POST', '/api/calendar', {})).status, 401)
  assert.equal((await send('POST', '/api/admin/retention')).status, 401, 'retention needs a session or the cron secret')
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  for (const p of ['/settings', '/rules', '/calendar', '/dashboard', '/reports', '/employees', '/screenshots', '/user-detail', '/real-time']) assert.equal((await get(p, m1)).status, 200, p)
})

test('snapshot: activity is rolled up per employee/day/app, with the latest session per employee; scoped to the manager', async () => {
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const snap = await (await get('/api/snapshot', m1)).json()
  assert.ok(snap.sessions.length > 0 && snap.sessions.every((x) => x.id.startsWith('rollup-')))
  const keys = snap.sessions.map((x) => `${x.employee_id}|${x.start_time}|${x.app_name}|${x.url}|${x.category}|${x.is_active}`)
  assert.equal(new Set(keys).size, keys.length, 'one row per employee/day/app/site/category')
  assert.ok(snap.latest.length > 0)
  const mine = new Set(snap.employees.map((e) => e.id))
  assert.ok(snap.latest.every((x) => mine.has(x.employee_id)))
  assert.equal(snap.manager.isAdmin, true)
  assert.equal(snap.config.shiftStart, '09:00'); assert.equal(snap.config.graceMinutes, 10)
  assert.ok(snap.holidays.length >= 0 && Array.isArray(snap.leaves) && Array.isArray(snap.consents))
  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  assert.equal((await (await get('/api/snapshot', m2)).json()).manager.isAdmin, false)
})

test('consent: no screenshot data without consent; recorded once accepted; managers see the status', async () => {
  await sql(`update system_config set config_value = 'true' where config_key = 'screenshots_enabled'; update system_config set config_value = '["*"]' where config_key = 'screenshot_teams'`)
  const noConsent = makeCore({ consent: false, now: () => Date.now(), settings: { supabaseUrl: shim.url, supabaseAnonKey: ANON_KEY, portalUrl: PORTAL, screenshots: { enabled: true, teams: [], intervalMinutes: 10 } } })
  noConsent.core.screenshots.capturer = async () => PNG
  await noConsent.core.login('meera.n@barm.in', 'myzen123')
  assert.equal(noConsent.core.state().consent.required, true)
  assert.throws(() => noConsent.core.punch('in'), /Accept the monitoring policy/)
  assert.equal(await noConsent.core.screenshots.maybeCapture(), null)
  const subject = (await sql(`select id from employees where email = 'meera.n@barm.in'`))[0].id
  const token = noConsent.core.store.session.token
  const before = (await sql(`select count(*)::int c from screenshots`))[0].c
  const up = await fetch(`${PORTAL}/api/agent/screenshot`, { method: 'POST', body: PNG, headers: { Authorization: `Bearer ${token}`, 'X-Shot-Id': '33333333-3333-4333-8333-333333333333', 'X-Captured-At': new Date().toISOString() } })
  assert.equal(up.status, 403, 'portal refuses uploads without consent')
  assert.equal((await sql(`select count(*)::int c from screenshots`))[0].c, before)

  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const statusOf = async () => (await (await get('/api/snapshot', m1)).json()).consents.filter((c) => c.employee_id === subject)
  assert.equal((await statusOf()).length, 0)
  await noConsent.core.acceptConsent()
  const rows = await statusOf()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].policy_version, '1'); assert.equal(rows[0].device, 'test-pc')
  noConsent.core.punch('in')
  assert.ok(await noConsent.core.screenshots.maybeCapture(), 'captures after consent')

  await sql(`update system_config set config_value = '2' where config_key = 'monitoring_policy_version'`)
  assert.equal((await (await get('/api/snapshot', m1)).json()).config.policyVersion, '2')
  await noConsent.core.refreshConfig()
  assert.equal(noConsent.core.state().consent.required, true, 'a policy bump asks again')
  assert.equal(noConsent.core.store.isTracking(), false)
  await sql(`update system_config set config_value = '1' where config_key = 'monitoring_policy_version'`)
  await noConsent.core.refreshConfig()
  assert.equal(noConsent.core.state().consent.required, false)
})

test('blur: portal enforces org/team blur on upload; agent blurs when required', async () => {
  const chandruAgent = agent({ screenshots: { enabled: true, teams: [], intervalMinutes: 10 } })
  chandruAgent.core.screenshots.capturer = async () => PNG
  await chandruAgent.core.login('deena.s@barm.in', 'myzen123')
  chandruAgent.core.punch('in')
  await sql(`update system_config set config_value = 'on' where config_key = 'screenshot_blur'`)
  const token = chandruAgent.core.store.session.token
  const raw = Buffer.from(require('node:fs').readFileSync(new URL('./fixture.jpg', import.meta.url)))
  const post1 = (blurred) => fetch(`${PORTAL}/api/agent/screenshot`, { method: 'POST', body: raw, headers: { Authorization: `Bearer ${token}`, 'X-Shot-Id': '44444444-4444-4444-8444-444444444444', 'X-Captured-At': new Date().toISOString(), 'X-Blurred': blurred ? '1' : '0' } })
  assert.equal((await post1(false)).status, 409, 'unblurred upload refused when blur is required')
  assert.equal((await post1(true)).status, 200)
  assert.equal((await sql(`select blurred from screenshots where id = '44444444-4444-4444-8444-444444444444'`))[0].blurred, true)
  await chandruAgent.core.refreshConfig()
  await chandruAgent.core.screenshots.maybeCapture()
  assert.equal(chandruAgent.core.store.data.screenshots.at(-1).blurred, true, 'agent blurs because the org requires it')
  await sql(`update system_config set config_value = 'off' where config_key = 'screenshot_blur'`)
})

test('audit: every image load is logged; managers see only their own views; logging failure blocks the image', async () => {
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  const shot = (await sql(`select id, employee_id from screenshots where uploaded and storage_path is not null order by captured_at limit 1`))[0]
  const mgr = (await sql(`select id from employees where email = 'manager@barm.in'`))[0].id
  await sql(`delete from screenshot_views`)
  assert.equal((await get(`/api/screenshots/${shot.id}/image?kind=list`, m1)).status, 200)
  assert.equal((await get(`/api/screenshots/${shot.id}/image?kind=open`, m1)).status, 200)
  assert.equal((await get(`/api/screenshots/${shot.id}/image`, m2)).status, 404)
  const rows = await sql(`select manager_id, screenshot_id, employee_id, kind from screenshot_views order by viewed_at`)
  assert.deepEqual(rows.map((r) => r.kind), ['list', 'open'], 'denied requests are not logged as views')
  assert.ok(rows.every((r) => r.manager_id === mgr && r.screenshot_id === shot.id && r.employee_id === shot.employee_id))
  const a1 = await (await get('/api/audit', m1)).json()
  assert.equal(a1.views.length, 2)
  assert.ok(a1.views[0].employee.length > 0)
  assert.equal((await (await get('/api/audit?kind=open', m1)).json()).views.length, 1)
  assert.equal((await (await get('/api/audit', m2)).json()).views.length, 0, 'other managers never see these rows')
  await sql(`alter table screenshot_views rename to screenshot_views_x`)
  const blocked = await get(`/api/screenshots/${shot.id}/image`, m1)
  await sql(`alter table screenshot_views_x rename to screenshot_views`)
  assert.equal(blocked.status, 500, 'fails closed when the audit row cannot be written')
  assert.notEqual(blocked.headers.get('content-type'), 'image/jpeg')
})

test('settings: any manager can read, only the admin can write, values are validated', async () => {
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  const r2 = await (await get('/api/settings', m2)).json()
  assert.equal(r2.admin, false); assert.equal(r2.values.screenshot_retention_days, '30')
  assert.equal((await send('PUT', '/api/settings', { screenshot_retention_days: 5 }, m2)).status, 403)
  assert.equal((await get('/api/settings', m1).then((r) => r.json())).admin, true)
  assert.equal((await send('PUT', '/api/settings', { screenshot_retention_days: 0 }, m1)).status, 400)
  assert.equal((await send('PUT', '/api/settings', { screenshot_quality: 'abc' }, m1)).status, 400)
  assert.equal((await send('PUT', '/api/settings', { shift_start: '25:00' }, m1)).status, 400)
  assert.equal((await send('PUT', '/api/settings', { not_a_setting: '1' }, m1)).status, 400)
  assert.equal((await send('PUT', '/api/settings', { service_role_key: 'x' }, m1)).status, 400)
  const ok = await send('PUT', '/api/settings', { screenshot_retention_days: '14', screenshot_blur: 'off', screenshot_blur_teams: 'Design, AI/ML', screenshot_quality: 55, screenshot_interval_minutes: 7, grace_minutes: 15 }, m1)
  assert.equal(ok.status, 200, await ok.clone().text())
  const v = await (await get('/api/settings', m1)).json()
  assert.equal(v.values.screenshot_retention_days, '14'); assert.equal(v.values.screenshot_blur_teams, '["Design","AI/ML"]')
  assert.equal((await sql(`select config_value from system_config where config_key = 'screenshot_interval_minutes'`))[0].config_value, '7')
  const snap = await (await get('/api/snapshot', m1)).json()
  assert.equal(snap.config.graceMinutes, 15)
  await send('PUT', '/api/settings', { screenshot_retention_days: 30, grace_minutes: 10, screenshot_blur_teams: '' }, m1)
  // removing the flag takes effect immediately (not cached in the cookie)
  await sql(`update employees set is_admin = false where email = 'manager@barm.in'`)
  assert.equal((await send('PUT', '/api/settings', { grace_minutes: 20 }, m1)).status, 403)
  await sql(`update employees set is_admin = true where email = 'manager@barm.in'`)
})

test('productivity rules: managers edit, agents receive them, AI apps are productive by default', async () => {
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const rules = (await (await get('/api/rules', m1)).json()).rules
  for (const p of ['ChatGPT', 'Claude', 'Cursor']) assert.equal(rules.find((r) => r.pattern === p && r.rule_type === 'app')?.category, 'productive', p)
  assert.equal(rules.find((r) => r.pattern === 'claude.ai')?.category, 'productive')
  assert.equal((await send('POST', '/api/rules', { rule_type: 'domain', pattern: 'https://www.Notion.so/page?x=1', category: 'productive' }, m1)).status, 200)
  assert.equal((await sql(`select category from app_category_rules where pattern = 'notion.so'`))[0].category, 'productive', 'URL is reduced to a lower-case host')
  assert.equal((await send('POST', '/api/rules', { rule_type: 'domain', pattern: 'notion.so', category: 'unproductive' }, m1)).status, 200)
  assert.equal((await sql(`select count(*)::int c, max(category) category from app_category_rules where pattern = 'notion.so'`))[0].c, 1, 'upsert, not duplicate')
  assert.equal((await send('POST', '/api/rules', { rule_type: 'bogus', pattern: 'x', category: 'productive' }, m1)).status, 400)
  assert.equal((await send('POST', '/api/rules', { rule_type: 'app', pattern: 'x', category: 'great' }, m1)).status, 400)
  assert.equal((await send('POST', '/api/rules', { rule_type: 'domain', pattern: 'bad domain!', category: 'neutral' }, m1)).status, 400)
  const { core } = agent()
  await core.login('priya.s@barm.in', 'myzen123')
  assert.ok(core.store.session.rules.some((r) => r.pattern === 'notion.so' && r.category === 'unproductive'))
  assert.equal((await send('POST', '/api/rules', { rule_type: 'domain', pattern: 'notion.so', category: 'neutral' }, m1)).status, 200)
  await core.refreshConfig()
  assert.equal(core.store.session.rules.find((r) => r.pattern === 'notion.so').category, 'neutral', 'running agents pick up changes')
  const id = (await sql(`select id from app_category_rules where pattern = 'notion.so'`))[0].id
  assert.equal((await send('DELETE', `/api/rules?id=${id}`, undefined, m1)).status, 200)
  assert.equal((await send('DELETE', `/api/rules?id=nope`, undefined, m1)).status, 400)
})

test('calendar: holidays are org-wide, leave only for your own employees; attendance data reaches the snapshot', async () => {
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  const priya = (await sql(`select id from employees where email = 'priya.s@barm.in'`))[0].id
  assert.equal((await send('POST', '/api/calendar', { kind: 'holiday', date: '2026-11-14', name: 'Children\'s Day' }, m1)).status, 200)
  assert.equal((await send('POST', '/api/calendar', { kind: 'holiday', date: 'nope', name: 'x' }, m1)).status, 400)
  assert.equal((await send('POST', '/api/calendar', { kind: 'holiday', date: '2026-11-15', name: '' }, m1)).status, 400)
  const ok = await send('POST', '/api/calendar', { kind: 'leave', employee_id: priya, from: '2026-11-10', to: '2026-11-16', leave_type: 'casual', note: 'trip' }, m1)
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).days, 6, 'the Sunday in the range is skipped')
  assert.equal((await send('POST', '/api/calendar', { kind: 'leave', employee_id: priya, from: '2026-11-10', to: '2026-11-10' }, m2)).status, 403, 'another manager cannot mark leave for my employee')
  assert.equal((await send('POST', '/api/calendar', { kind: 'leave', employee_id: priya, from: '2026-11-10', to: '2026-01-01' }, m1)).status, 400)
  assert.equal((await send('POST', '/api/calendar', { kind: 'leave', employee_id: priya, from: '2026-01-01', to: '2026-06-01' }, m1)).status, 400, 'at most 31 days')
  const snap = await (await get('/api/snapshot', m1)).json()
  assert.ok(snap.holidays.some((h) => h.holiday_date === '2026-11-14'))
  assert.equal(snap.leaves.filter((l) => l.employee_id === priya && l.leave_date.startsWith('2026-11')).length >= 6, true)
  assert.ok(!(await (await get('/api/snapshot', m2)).json()).leaves.some((l) => l.employee_id === priya))
  const leaveId = (await sql(`select id from leaves where employee_id = '${priya}' and leave_date = '2026-11-10'`))[0].id
  assert.equal((await send('DELETE', `/api/calendar?kind=leave&id=${leaveId}`, undefined, m2)).status, 404)
  assert.equal((await send('DELETE', `/api/calendar?kind=leave&id=${leaveId}`, undefined, m1)).status, 200)
  const hid = (await sql(`select id from holidays where holiday_date = '2026-11-14'`))[0].id
  assert.equal((await send('DELETE', `/api/calendar?kind=holiday&id=${hid}`, undefined, m1)).status, 200)
})

test('retention: portal route deletes expired images and rows; protected by session/admin or the cron secret', async () => {
  const empId = (await sql(`select id from employees where email = 'riya.menon@barm.in'`))[0].id
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  await sql(`update system_config set config_value = '30' where config_key = 'screenshot_retention_days'; update system_config set config_value = '90' where config_key = 'activity_retention_days'`)
  const old = '55555555-5555-4555-8555-555555555555'
  shim.objects.set(`screenshots/${empId}/${old}.jpg`, { bytes: Buffer.from('x'), type: 'image/jpeg' })
  await sql(`insert into screenshots (id, employee_id, storage_path, captured_at, uploaded) values ('${old}', '${empId}', '${empId}/${old}.jpg', now() - interval '45 days', true)`)
  await sql(`insert into activity_sessions (id, employee_id, start_time, end_time, app_name, category, is_active, duration_ms) values ('66666666-6666-4666-8666-666666666666', '${empId}', now() - interval '120 days', now() - interval '120 days', 'Ancient', 'neutral', true, 1000)`)
  const fresh = (await sql(`select count(*)::int c from screenshots where captured_at > now() - interval '30 days'`))[0].c
  const daily = (await sql(`select count(*)::int c from daily_stats`))[0].c

  assert.equal((await send('POST', '/api/admin/retention', undefined, m2)).status, 403, 'non-admin manager')
  assert.equal((await fetch(`${PORTAL}/api/admin/retention`, { method: 'POST', headers: { 'x-cron-secret': 'wrong' } })).status, 401)
  const run = await fetch(`${PORTAL}/api/admin/retention`, { method: 'POST', headers: { 'x-cron-secret': 'cron-e2e-secret' } })
  const out = await run.json()
  assert.equal(run.status, 200, JSON.stringify(out))
  assert.equal(out.storage.objectsRemoved, 1)
  assert.equal(shim.objects.has(`screenshots/${empId}/${old}.jpg`), false, 'storage object deleted')
  assert.equal((await sql(`select count(*)::int c from screenshots where id = '${old}'`))[0].c, 0, 'row deleted')
  assert.equal((await sql(`select count(*)::int c from screenshots where captured_at > now() - interval '30 days'`))[0].c, fresh, 'recent screenshots untouched')
  assert.equal((await sql(`select count(*)::int c from activity_sessions where app_name = 'Ancient'`))[0].c, 0, 'old raw activity deleted')
  assert.equal((await sql(`select count(*)::int c from daily_stats`))[0].c, daily, 'daily summaries kept')
  assert.equal(out.sql.activity_deleted >= 1, true)

  const admin = await send('POST', '/api/admin/retention', undefined, m1)
  assert.equal(admin.status, 200, 'an admin session may run it too')
})

test('buckets: the agent syncs 5-minute buckets, the portal serves them to the mapped manager only, the day % derives from them, retention removes old ones', async () => {
  let t = Date.now() - 30 * MIN
  const clock = () => t
  clock.advance = (ms) => { t += ms }
  const { core, source } = makeCore({ now: clock, settings: { supabaseUrl: shim.url, supabaseAnonKey: ANON_KEY, portalUrl: PORTAL } })
  await core.login('priya.s@barm.in', 'myzen123')
  assert.ok(core.store.session.rules.some((r) => r.type === 'title' && /youtube/i.test(r.pattern)), 'title rules from migration 003 reach the agent')
  source.getInput = () => ({ keys: 30, clicks: 5, scroll: 4, moveSecs: 3 })
  core.punch('in')
  await core.monitor.tick()
  source.win = { app: 'Visual Studio Code', exe: 'Code.exe', title: 'app.ts' }
  await run(core, clock, 10 * MIN)
  source.win = { app: 'Windows Explorer', exe: 'explorer.exe', title: 'Downloads' } // unproductive by name
  await run(core, clock, 5 * MIN)
  source.win = { app: 'Google Chrome', exe: 'chrome.exe', title: 'Funny cats - YouTube - Google Chrome' } // title rule beats chrome.exe
  await run(core, clock, 5 * MIN)
  core.punch('out')
  const r = await core.syncNow()
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(core.pendingCount?.() ?? 0, 0)

  const emp = (await sql(`select id from employees where email = 'priya.s@barm.in'`))[0].id
  const b = (await sql(`select count(*)::int n, sum(keystrokes)::int keys, sum(mouse_events)::int mouse, sum(scroll_count)::int scroll, sum(productive_seconds)::int prod, sum(unproductive_seconds)::int unprod, sum(active_seconds)::int active from activity_buckets where employee_id = '${emp}' and bucket_start > now() - interval '2 days'`))[0]
  assert.ok(b.n >= 4 && b.n <= 6, `buckets ${b.n}`)
  assert.ok(Math.abs(b.prod - 600) <= 15, `productive seconds ${b.prod}`)
  assert.ok(Math.abs(b.unprod - 600) <= 15, `unproductive seconds ${b.unprod} (Explorer by process name, Chrome by YouTube title)`)
  assert.ok(b.keys > 3000 && b.mouse > 500, 'counts, not content')
  assert.ok(b.scroll > 300 && b.scroll < b.keys, `scroll notches are stored separately from mouse events: ${b.scroll}`)
  const cols = (await sql(`select column_name from information_schema.columns where table_name = 'activity_buckets'`)).map((x) => x.column_name)
  assert.ok(!cols.some((c) => /title|key_?code|content/i.test(c)), `no column could hold window titles or key contents: ${cols}`)
  const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const day = (await sql(`select * from daily_stats where employee_id = '${emp}' and stat_date = '${todayIst}'`))[0]
  assert.ok(Math.abs(Number(day.bucket_minutes) - 20) < 1.5, `bucket minutes ${day.bucket_minutes}`)
  assert.ok(Math.abs(Number(day.productivity_percentage) - 50) < 3, `day productivity ${day.productivity_percentage} (10 of 20 minutes productive, full activity)`)
  assert.equal(Math.round(Number(day.score_minutes) / Number(day.bucket_minutes) * 100), Math.round(Number(day.productivity_percentage)))
  assert.equal(Number(day.scroll_count), b.scroll, 'daily_stats rolls up the scroll notches')

  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie
  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie
  const apiRes = await get(`/api/buckets?employee=${emp}&from=${todayIst}`, m1)
  const apiText = await apiRes.text()
  assert.equal(apiRes.status, 200, apiText.slice(0, 300))
  const api = JSON.parse(apiText)
  assert.equal(api.buckets.length, b.n)
  assert.ok(Math.abs(api.summary.pct - Number(day.productivity_percentage)) < 0.5, 'timeline summary equals the stored daily %')
  assert.ok(api.buckets.every((x) => x.employee_id === emp && typeof x.score === 'number' && x.app_seconds))
  assert.ok(api.buckets.some((x) => x.app_seconds['Windows Explorer'] > 0))
  assert.ok(api.buckets.every((x) => typeof x.scroll_count === 'number'), 'per bucket')
  assert.equal(api.summary.scrollNotches, b.scroll)
  assert.ok(api.summary.hasData === true, 'the API returns scroll notches per bucket and hours of data')
  assert.ok(api.summary.hours > 0.3 && api.summary.hours < 0.4)
  const snap = await (await get('/api/snapshot', m1)).json()
  assert.ok(snap.dailyStats.some((s) => s.employee_id === emp && s.stat_date === todayIst && Number(s.bucket_minutes) > 15 && s.keystrokes > 0 && s.scroll_count > 0), 'snapshot carries the bucket-derived daily stats')
  assert.deepEqual(snap.config.scoring, { weights: { productive: 1, neutral: 0.5, unproductive: 0 }, fullEventsPerMin: 15 }, 'scoring settings reach the portal')

  assert.equal((await get(`/api/buckets?employee=${emp}&from=${todayIst}`, m2)).status, 403, 'a manager the employee is not mapped to')
  assert.equal((await get(`/api/buckets?employee=${emp}&from=${todayIst}`)).status, 401)
  assert.equal((await get(`/api/buckets?employee=${emp}`, m1)).status, 400)
  assert.equal((await get(`/api/buckets?from=${todayIst}`, m1)).status, 400)
  assert.equal((await get(`/api/buckets?employee=${emp}&from=2026-01-01&to=2026-03-01`, m1)).status, 400, 'at most 14 days')
  assert.equal((await get(`/api/buckets?employee=${emp}&from=${todayIst}`, m1).then((x) => x.headers.get('cache-control'))), 'no-store')

  // an old bucket is removed by the retention sweep, a recent one stays
  await sql(`insert into activity_buckets (employee_id, bucket_start, active_seconds, keystrokes, score) values ('${emp}', date_trunc('hour', now() - interval '150 days'), 100, 5, 50)`)
  const before = (await sql(`select count(*)::int c from activity_buckets where employee_id = '${emp}'`))[0].c
  assert.ok(before > b.n, 'the seeded demo-day buckets are still there')
  const run1 = await fetch(`${PORTAL}/api/admin/retention`, { method: 'POST', headers: { 'x-cron-secret': 'cron-e2e-secret' } })
  const out = await run1.json()
  assert.equal(run1.status, 200, JSON.stringify(out))
  assert.equal(out.sql.buckets_deleted, 1)
  assert.equal((await sql(`select count(*)::int c from activity_buckets where employee_id = '${emp}'`))[0].c, before - 1)
})

test('user detail: device reported by the agent, extras scoped to the mapped manager, notes, per-employee settings and screenshot override', async () => {
  const m1 = (await portalLogin('manager@barm.in', 'myzen123')).cookie // admin, manages everyone except Vikram
  const m2 = (await portalLogin('manager2@barm.in', 'myzen123')).cookie // not an admin, manages Vikram only
  const ids = Object.fromEntries((await sql(`select email, id from employees where email in ('priya.s@barm.in','vikram.s@barm.in','meera.n@barm.in')`)).map((r) => [r.email, r.id]))
  const [priya, vikram, meera] = [ids['priya.s@barm.in'], ids['vikram.s@barm.in'], ids['meera.n@barm.in']]

  // the agent tells the portal which PC this is (no service key involved: anon + token RPC)
  const a = agent()
  await a.core.login('priya.s@barm.in', 'myzen123')
  let device
  for (let i = 0; i < 20 && !device; i++) { device = (await sql(`select machine, os, agent_version, ip from devices where employee_id = '${priya}' and machine = 'test-pc'`))[0]; if (!device) await new Promise((r) => setTimeout(r, 250)) }
  assert.equal(device.machine, 'test-pc'); assert.ok(device.os && device.agent_version)
  assert.equal((await sql(`select count(*)::int c from devices where employee_id = '${priya}' and machine = 'test-pc'`))[0].c, 1, 'one row per employee and machine, re-registering updates it (the seed has her other PC)')
  assert.equal((await a.core.cloud.registerDevice('bogus-token', 'x', 'y', 'z')).data?.error ?? 'unauthorized', 'unauthorized')

  // extras API: session, mapping, validation
  assert.equal((await get(`/api/user-detail?employee=${priya}`)).status, 401)
  assert.equal((await get('/api/user-detail', m1)).status, 400)
  assert.equal((await get(`/api/user-detail?employee=${priya}`, m2)).status, 403, 'not mapped to manager2')
  const ex = await get(`/api/user-detail?employee=${priya}`, m1)
  assert.equal(ex.status, 200); assert.equal(ex.headers.get('cache-control'), 'no-store')
  const extras = await ex.json()
  assert.ok(extras.devices.some((d) => d.machine === 'test-pc')); assert.ok(Array.isArray(extras.buckets) && extras.buckets.length > 0 && extras.buckets.every((b) => b.employee_id === priya))
  assert.ok(extras.managers.length >= 2, 'admins get the manager list for the mapping dropdown')
  assert.equal((await (await get(`/api/user-detail?employee=${vikram}`, m2)).json()).managers.length, 0, 'non-admins do not')
  assert.equal((await get(`/api/user-detail?employee=${vikram}`, m1)).status, 200, 'an administrator may open any employee')

  // notes: mapped manager or admin writes; only the author or an admin deletes
  const note = await send('POST', '/api/user-detail/notes', { employee: priya, body: 'Great sprint demo', kind: 'feedback' }, m1)
  assert.equal(note.status, 200, await note.clone().text())
  const noteId = (await note.json()).id
  assert.equal((await send('POST', '/api/user-detail/notes', { employee: priya, body: 'x' }, m2)).status, 403)
  assert.equal((await send('POST', '/api/user-detail/notes', { employee: priya, body: '   ' }, m1)).status, 400)
  assert.equal((await send('POST', '/api/user-detail/notes', { employee: priya, body: 'y'.repeat(2001) }, m1)).status, 400)
  assert.equal((await send('POST', '/api/user-detail/notes', { employee: 'nope', body: 'x' }, m1)).status, 400)
  assert.equal((await send('POST', '/api/user-detail/notes', { employee: priya, body: 'x' })).status, 401)
  const listed = (await (await get(`/api/user-detail?employee=${priya}`, m1)).json()).notes
  assert.deepEqual(listed.filter((n) => n.id === noteId).map((n) => [n.kind, n.body, n.author_name]), [['feedback', 'Great sprint demo', 'B-Arm Manager']])
  assert.ok(listed.length >= 2, 'the seed note is listed too')
  assert.equal((await send('DELETE', `/api/user-detail/notes?id=${noteId}`, undefined, m2)).status, 403, 'other manager')
  const vNote = await send('POST', '/api/user-detail/notes', { employee: vikram, body: 'Admin note on a team the admin does not manage' }, m1)
  assert.equal(vNote.status, 200, 'admins can write notes for any employee')
  assert.equal((await send('DELETE', `/api/user-detail/notes?id=${(await vNote.json()).id}`, undefined, m2)).status, 403, 'a non-admin manager cannot delete another manager\'s note')
  assert.equal((await send('DELETE', `/api/user-detail/notes?id=${noteId}`, undefined, m1)).status, 200)
  assert.equal((await sql(`select count(*)::int c from manager_notes where id = '${noteId}'`))[0].c, 0)

  // per-employee settings: validation, scoping, admin-only manager mapping
  const put = (body, cookie = m1) => send('PUT', '/api/user-detail/settings', body, cookie)
  assert.equal((await put({ employee: priya, week_offs: [7] })).status, 400)
  assert.equal((await put({ employee: priya, week_offs: [0, 1, 2, 3, 4, 5, 6] })).status, 400)
  assert.equal((await put({ employee: priya, productivity_target: 0 })).status, 400)
  assert.equal((await put({ employee: priya, screenshot_interval_minutes: 500 })).status, 400)
  assert.equal((await put({ employee: priya, shift_start: '25:00' })).status, 400)
  assert.equal((await put({ employee: priya, screenshots_enabled: 'maybe' })).status, 400)
  assert.equal((await put({ employee: priya })).status, 400, 'nothing to save')
  assert.equal((await put({ employee: priya, service_role_key: 'x', is_admin: true })).status, 400, 'unknown fields are never written')
  assert.equal((await put({ employee: priya, productivity_target: 80 }, m2)).status, 403, 'not mapped to manager2')
  assert.equal((await put({ employee: vikram, manager_id: priya }, m2)).status, 403, 'only admins remap')
  assert.equal((await put({ employee: priya, manager_id: priya })).status, 400, 'the new manager must be a manager')
  const ok = await put({ employee: priya, week_offs: [6, 0, 6], productivity_target: 80, shift_start: '10:00', shift_end: '19:00', screenshot_interval_minutes: 5 })
  assert.equal(ok.status, 200, await ok.clone().text())
  const row = (await sql(`select week_offs::text w, productivity_target t, shift_start::text s, screenshot_interval_minutes i from employees where id = '${priya}'`))[0]
  assert.deepEqual([row.w, row.t, row.s.slice(0, 5), row.i], ['{0,6}', 80, '10:00', 5])
  const snap = await (await get('/api/snapshot', m1)).json()
  const pe = snap.employees.find((e) => e.id === priya)
  assert.deepEqual([pe.week_offs, pe.productivity_target, pe.screenshot_interval_minutes], [[0, 6], 80, 5])
  assert.equal((await put({ employee: priya, week_offs: null, productivity_target: null, shift_start: null, shift_end: null, screenshot_interval_minutes: null })).status, 200)
  assert.equal((await sql(`select week_offs is null a, productivity_target is null b from employees where id = '${priya}'`))[0].a, true)
  const mgr2 = (await sql(`select id from employees where email = 'manager2@barm.in'`))[0].id
  assert.equal((await put({ employee: priya, manager_id: mgr2 })).status, 200)
  assert.ok((await (await get('/api/snapshot', m2)).json()).employees.some((e) => e.id === priya), 'the new manager sees the employee at once')
  assert.ok(!(await (await get('/api/snapshot', m1)).json()).employees.some((e) => e.id === priya))
  assert.equal((await put({ employee: priya, manager_id: (await sql(`select id from employees where email = 'manager@barm.in'`))[0].id }, m1)).status, 200, 'admin can still change it back')

  // per-employee screenshot switch: the config the agent gets and the upload route both honour it, but it can never enable what the org forbids
  await sql(`update system_config set config_value = 'true' where config_key = 'screenshots_enabled'; update system_config set config_value = '["*"]' where config_key = 'screenshot_teams'`)
  const mAgent = agent({ screenshots: { enabled: true, teams: [], intervalMinutes: 10 } })
  mAgent.core.screenshots.capturer = async () => PNG
  await mAgent.core.login('meera.n@barm.in', 'myzen123')
  const token = mAgent.core.store.session.token
  const upload = (n) => fetch(`${PORTAL}/api/agent/screenshot`, { method: 'POST', body: PNG, headers: { Authorization: `Bearer ${token}`, 'X-Shot-Id': `44444444-4444-4444-8444-44444444444${n}`, 'X-Captured-At': new Date().toISOString() } })
  assert.equal((await put({ employee: meera, screenshots_enabled: false, screenshot_interval_minutes: 3 })).status, 200)
  assert.equal((await upload(1)).status, 403, 'upload refused for this employee')
  await mAgent.core.refreshConfig()
  assert.equal(mAgent.core.store.session.config.screenshots_enabled, 'false'); assert.equal(mAgent.core.store.session.config.screenshot_interval_minutes, '3')
  assert.equal((await put({ employee: meera, screenshots_enabled: true })).status, 200)
  await mAgent.core.refreshConfig()
  assert.equal(mAgent.core.store.session.config.screenshots_enabled, 'true', 'org value untouched by "true"')
  await sql(`update system_config set config_value = 'false' where config_key = 'screenshots_enabled'`)
  assert.equal((await upload(2)).status, 403, 'a per-employee "on" cannot override an org "off"')
  await put({ employee: meera, screenshots_enabled: null, screenshot_interval_minutes: null })
})
