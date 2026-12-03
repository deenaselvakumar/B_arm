import { fileURLToPath } from 'node:url'
// Applies the real SQL files in PGlite: upgrade path (001 -> 002 on a populated DB), idempotency, fresh schema.sql,
// retention functions, consent, privileges.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

const sqlDir = fileURLToPath(new URL('../supabase/', import.meta.url))
const read = (f) => readFileSync(sqlDir + f, 'utf8')

async function newDb() {
  const db = new PGlite({ extensions: { pgcrypto } })
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`)
  return db
}
const q = async (db, sql, p) => (await db.query(sql, p)).rows
const as = async (db, role, fn) => { await db.exec(`set role ${role}`); try { return await fn() } finally { await db.exec('reset role') } }

test('schema.sql is in sync with the migrations', () => {
  execFileSync(process.execPath, ['scripts/build-schema.mjs', '--check'], { cwd: fileURLToPath(new URL('..', import.meta.url)) })
})

test('upgrade: 002 on a populated 001 database keeps every row, and re-running changes nothing', async () => {
  const db = await newDb()
  await db.exec(read('migrations/001_initial.sql'))
  await db.exec(`
    insert into employees (id, email, name, department, is_manager) values
      ('00000000-0000-4000-8000-000000000001', 'manager@barm.in', 'Mgr', 'Management', true),
      ('00000000-0000-4000-8000-000000000002', 'e@barm.in', 'Emp', 'Engineering', false);
    update employees set manager_id = '00000000-0000-4000-8000-000000000001' where email = 'e@barm.in';
    insert into attendance_punches (id, employee_id, punch_type, punch_time) values ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000002', 'in', now());
    insert into activity_sessions (id, employee_id, start_time, end_time, app_name, category, is_active, duration_ms) values
      ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000002', now(), now(), 'Code', 'productive', true, 1000);
    insert into screenshots (id, employee_id, storage_path, captured_at) values ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000002', 'x/y.png', now());
    update system_config set config_value = 'true' where config_key = 'screenshots_enabled';`)
  const counts = async () => (await q(db, `select (select count(*)::int from employees) e, (select count(*)::int from attendance_punches) p, (select count(*)::int from activity_sessions) a, (select count(*)::int from screenshots) s, (select count(*)::int from app_category_rules) r`))[0]
  const before = await counts()
  await db.exec(read('migrations/002_screenshots_retention.sql'))
  const after = await counts()
  assert.equal(after.e, before.e); assert.equal(after.p, before.p); assert.equal(after.a, before.a); assert.equal(after.s, before.s)
  assert.ok(after.r > before.r, 'AI rules added')
  assert.equal((await q(db, `select config_value from system_config where config_key = 'screenshots_enabled'`))[0].config_value, 'true', 'existing config untouched')
  assert.equal((await q(db, `select config_value from system_config where config_key = 'idle_threshold_seconds'`))[0].config_value, '300')
  assert.equal((await q(db, `select is_admin from employees where email = 'manager@barm.in'`))[0].is_admin, true)
  assert.equal((await q(db, `select manager_id is not null m from employees where email = 'e@barm.in'`))[0].m, true)
  for (const k of ['screenshot_retention_days', 'activity_retention_days', 'screenshot_blur', 'shift_start', 'monitoring_policy_version']) {
    assert.equal((await q(db, `select count(*)::int c from system_config where config_key = $1`, [k]))[0].c, 1, k)
  }
  await db.exec(`update employees set is_admin = false where email = 'manager@barm.in'`)
  await db.exec(read('migrations/002_screenshots_retention.sql'))
  assert.deepEqual(await counts(), after, 're-run is a no-op')
  assert.equal((await q(db, `select is_admin from employees where email = 'manager@barm.in'`))[0].is_admin, true, 'promotes only when no admin exists')
  await db.close()
})

test('fresh install from schema.sql, then seed.sql, twice', async () => {
  const db = await newDb()
  await db.exec(read('schema.sql'))
  await db.exec(read('seed.sql'))
  await db.exec(read('schema.sql'))
  assert.equal((await q(db, `select count(*)::int c from employees where is_admin`))[0].c, 1)
  assert.ok((await q(db, `select count(*)::int c from holidays`))[0].c >= 2)
  await db.close()
})

test('consent gating, retention and privileges', async () => {
  const db = await newDb()
  await db.exec(read('schema.sql'))
  await db.exec(`insert into employees (id, email, name, department, password_hash) values ('00000000-0000-4000-8000-000000000002', 'e@barm.in', 'Emp', 'Engineering', crypt('password1', gen_salt('bf', 4)))`)
  await db.exec(`update system_config set config_value = 'true' where config_key = 'screenshots_enabled'; update system_config set config_value = '["*"]' where config_key = 'screenshot_teams'`)
  const call = (sql, p) => as(db, 'anon', async () => (await db.query(sql, p)).rows[0].r)
  const login = await call(`select agent_login('e@barm.in', 'password1', 'pc') r`)
  assert.deepEqual(login.consent, { version: '1', accepted: false })
  const tok = login.token
  const shot = (id) => ({ id, time: new Date().toISOString(), app: 'x', file: 'f.jpg', blurred: true })
  const ID1 = '00000000-0000-4000-8000-0000000000d1', ID2 = '00000000-0000-4000-8000-0000000000d2'
  await call(`select agent_sync($1, $2::jsonb) r`, [tok, JSON.stringify({ status: 'online', screenshots: [shot(ID1)] })])
  assert.equal((await q(db, `select count(*)::int c from screenshots`))[0].c, 0, 'no consent -> screenshot metadata ignored')
  assert.deepEqual(await call(`select agent_accept_consent($1, '99', 'PC-1') r`, [tok]), { error: 'policy_version_changed', version: '1' })
  assert.deepEqual(await call(`select agent_accept_consent($1, '1', 'PC-1') r`, [tok]), { ok: true, version: '1' })
  await call(`select agent_accept_consent($1, '1', 'PC-2') r`, [tok])
  const rows = await q(db, `select policy_version, device from monitoring_consents`)
  assert.deepEqual(rows, [{ policy_version: '1', device: 'PC-1' }], 'recorded once with employee, version, device')
  await call(`select agent_sync($1, $2::jsonb) r`, [tok, JSON.stringify({ status: 'online', screenshots: [shot(ID2)] })])
  const kept = await q(db, `select blurred from screenshots`)
  assert.deepEqual(kept, [{ blurred: true }], 'with consent the metadata is stored, including the blur flag')
  const cfg = await call(`select agent_config($1) r`, [tok])
  assert.equal(cfg.consent.accepted, true)
  await db.exec(`update system_config set config_value = '2' where config_key = 'monitoring_policy_version'`)
  assert.equal((await call(`select agent_config($1) r`, [tok])).consent.accepted, false, 'policy bump requires re-consent')
  assert.equal((await call(`select agent_config('bad') r`)).error, 'unauthorized')

  // retention
  const E = '00000000-0000-4000-8000-000000000002'
  await db.exec(`
    insert into activity_sessions (id, employee_id, start_time, end_time, app_name, category, is_active, duration_ms) values
      ('00000000-0000-4000-8000-0000000000e1', '${E}', now() - interval '100 days', now() - interval '100 days', 'Old', 'neutral', true, 1000),
      ('00000000-0000-4000-8000-0000000000e2', '${E}', now() - interval '10 days', now() - interval '10 days', 'New', 'neutral', true, 1000);
    insert into daily_stats (employee_id, stat_date, online_minutes) values ('${E}', current_date - 100, 60);
    insert into screenshots (id, employee_id, storage_path, captured_at, uploaded) values
      ('00000000-0000-4000-8000-0000000000f1', '${E}', '${E}/old.jpg', now() - interval '40 days', true),
      ('00000000-0000-4000-8000-0000000000f2', '${E}', '${E}/new.jpg', now() - interval '2 days', true);
    insert into screenshots (id, employee_id, storage_path, captured_at) values ('00000000-0000-4000-8000-0000000000f3', '${E}', null, now() - interval '40 days');`)
  await as(db, 'service_role', async () => {
    const r = (await db.query('select run_retention() r')).rows[0].r
    assert.equal(r.activity_deleted, 1)
    assert.equal(r.screenshot_metadata_deleted, 1)
    assert.equal(r.screenshots_awaiting_storage_purge, 1)
    const exp = (await db.query('select * from expired_screenshots(10)')).rows
    assert.deepEqual(exp.map((x) => x.storage_path), [`${E}/old.jpg`])
    assert.equal((await db.query('select delete_screenshot_rows($1::uuid[]) r', [exp.map((x) => x.id)])).rows[0].r, 1)
  })
  assert.deepEqual((await q(db, `select app_name from activity_sessions`)).map((x) => x.app_name), ['New'])
  assert.equal((await q(db, `select count(*)::int c from daily_stats`))[0].c, 1, 'daily summaries are kept')
  assert.deepEqual((await q(db, `select id from screenshots order by id`)).map((x) => x.id.slice(-2)), ['d2', 'f2'])

  // privileges: retention + portal helpers are not callable with the public key
  await as(db, 'anon', async () => {
    for (const fn of ['run_retention()', 'expired_screenshots(5)', "delete_screenshot_rows('{}'::uuid[])", "portal_activity('{}'::uuid[], now())", "agent_config_payload('00000000-0000-4000-8000-000000000002')", "has_current_consent('00000000-0000-4000-8000-000000000002')"]) {
      await assert.rejects(db.query(`select ${fn}`), /permission denied/, fn)
    }
  })
  await db.close()
})

test('portal_activity rolls sessions up per employee/day/app', async () => {
  const db = await newDb()
  await db.exec(read('schema.sql'))
  const E = '00000000-0000-4000-8000-000000000002'
  await db.exec(`insert into employees (id, email, name) values ('${E}', 'e@barm.in', 'E')`)
  await db.exec(`insert into activity_sessions (id, employee_id, start_time, end_time, app_name, category, is_active, duration_ms) values
    (gen_random_uuid(), '${E}', now() - interval '1 hour', now(), 'Code', 'productive', true, 60000),
    (gen_random_uuid(), '${E}', now() - interval '2 hour', now(), 'Code', 'productive', true, 120000),
    (gen_random_uuid(), '${E}', now() - interval '3 hour', now(), 'Idle', 'neutral', false, 30000)`)
  const r = await as(db, 'service_role', async () => (await db.query(`select portal_activity(array['${E}']::uuid[], now() - interval '31 days') r`)).rows[0].r)
  const code = r.rollup.find((x) => x.app_name === 'Code')
  assert.equal(code.duration_ms, 180000); assert.equal(code.n, 2)
  assert.equal(r.latest.length, 1)
  assert.equal(r.latest[0].app_name, 'Code')
  await db.close()
})

test('upgrade: 003 on a 001+002 database updates the listed rules in place, keeps custom rules, and is idempotent', async () => {
  const db = await newDb()
  await db.exec(read('migrations/001_initial.sql'))
  await db.exec(read('migrations/002_screenshots_retention.sql'))
  await db.exec(`insert into app_category_rules (rule_type, pattern, category) values ('app', 'MyCustomTool', 'unproductive'), ('app', 'excel', 'unproductive')`)
  assert.equal((await q(db, `select category from app_category_rules where pattern = 'Terminal'`))[0].category, 'productive', 'v1 default')
  await db.exec(read('migrations/003_activity_buckets.sql'))
  const cat = async (type, p) => (await q(db, `select category from app_category_rules where rule_type = $1 and lower(pattern) = lower($2)`, [type, p]))
  assert.equal((await cat('app', 'Terminal'))[0].category, 'unproductive', 'existing row updated')
  for (const p of ['explorer.exe', 'File Explorer', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'WindowsTerminal.exe', 'Windows Terminal']) assert.equal((await cat('app', p))[0].category, 'unproductive', p)
  for (const p of ['chrome.exe', 'Google Chrome', 'EXCEL.EXE', 'Microsoft Excel', 'Claude', 'Grok', 'Grok Bot']) assert.equal((await cat('app', p))[0].category, 'productive', p)
  assert.equal((await cat('domain', 'claude.ai'))[0].category, 'productive')
  assert.equal((await cat('domain', 'grok.com'))[0].category, 'productive')
  assert.equal((await cat('title', 'Claude'))[0].category, 'productive')
  assert.equal((await cat('app', 'MyCustomTool'))[0].category, 'unproductive', 'custom rules untouched')
  assert.equal((await cat('app', 'excel')).length, 2, 'only the two rows that already existed (Excel, excel): nothing new inserted')
  assert.ok((await cat('app', 'excel')).every((r) => r.category === 'productive'), 'matched ignoring case')
  const n = (await q(db, `select count(*)::int c from app_category_rules`))[0].c
  await db.exec(read('migrations/003_activity_buckets.sql'))
  assert.equal((await q(db, `select count(*)::int c from app_category_rules`))[0].c, n, 're-run adds nothing')
  await assert.rejects(db.query(`insert into app_category_rules (rule_type, pattern, category) values ('bogus', 'x', 'neutral')`), /check/)
  await db.close()
})

test('agent_sync stores 5-minute buckets, clamps them, replaces on re-sync and derives the daily productivity', async () => {
  const db = await newDb()
  await db.exec(read('schema.sql'))
  const E = '00000000-0000-4000-8000-000000000002'
  await db.exec(`insert into employees (id, email, name, department, password_hash) values ('${E}', 'e@barm.in', 'Emp', 'Engineering', crypt('password1', gen_salt('bf', 4)))`)
  const call = (sql, p) => as(db, 'anon', async () => (await db.query(sql, p)).rows[0].r)
  const tok = (await call(`select agent_login('e@barm.in', 'password1', 'pc') r`)).token
  const base = Date.parse('2026-10-29T04:00:00Z') // 09:30 IST
  const b = (i, o) => ({ bucket_start: new Date(base + i * 300000 + 7000).toISOString(), app_seconds: { Code: 300 }, keystrokes: 200, mouse_events: 30, active_seconds: 300, idle_seconds: 0, productive_seconds: 300, neutral_seconds: 0, unproductive_seconds: 0, score: 100, input_tracked: true, ...o })
  const sync = (buckets, extra = {}) => call(`select agent_sync($1, $2::jsonb) r`, [tok, JSON.stringify({ status: 'online', buckets, ...extra })])
  assert.equal((await sync([b(0), b(1, { score: 50 }), b(2, { score: 0, active_seconds: 0, idle_seconds: 300, productive_seconds: 0, app_seconds: { Idle: 300 }, keystrokes: 0, mouse_events: 0 })])).ok, true)
  const rows = await q(db, `select bucket_start, score::float s, keystrokes from activity_buckets order by bucket_start`)
  assert.equal(rows.length, 3)
  assert.equal(new Date(rows[0].bucket_start).getTime(), base, 'aligned to 5 minutes')
  let d = (await q(db, `select stat_date::text d, productivity_percentage::float p, score_minutes::float sm, bucket_minutes::float bm, keystrokes k from daily_stats`))[0]
  assert.equal(d.d, '2026-10-29'); assert.equal(d.p, 50, '(100 + 50 + 0) / 3 time-weighted'); assert.equal(d.bm, 15); assert.equal(d.sm, 7.5); assert.equal(d.k, 400)

  await sync([b(1, { score: 90 })])
  assert.equal((await q(db, `select count(*)::int c from activity_buckets`))[0].c, 3, 'unique per bucket: replaced, not duplicated')
  assert.equal((await q(db, `select score::float s from activity_buckets where keystrokes = 200 order by bucket_start offset 1 limit 1`))[0].s, 90)
  await sync([], { stats: { date: '2026-10-29', online: 15, active: 10, productive: 10, unproductive: 0, idle: 5, breaks: 0, pct: 12 } })
  d = (await q(db, `select productivity_percentage::float p from daily_stats`))[0]
  assert.equal(d.p, Math.round(((100 + 90 + 0) / 3) * 100) / 100, 'once buckets exist, the agent-sent pct does not overwrite the bucket-derived one')

  await sync([b(5, { score: 500, keystrokes: -4, active_seconds: 9999, app_seconds: 'nope' })])
  const c = (await q(db, `select score::float s, keystrokes k, active_seconds a, app_seconds from activity_buckets order by bucket_start desc limit 1`))[0]
  assert.deepEqual([c.s, c.k, c.a, c.app_seconds], [100, 0, 300, {}], 'clamped and sanitised')
  assert.equal((await sync(Array.from({ length: 301 }, (_, i) => b(i)))).error, 'payload_too_large')
  assert.equal((await call(`select agent_sync('bad', '{}'::jsonb) r`)).error, 'unauthorized')

  await db.exec(`insert into activity_buckets (employee_id, bucket_start, score) values ('${E}', now() - interval '100 days', 10)`)
  const r = await as(db, 'service_role', async () => (await db.query('select run_retention() r')).rows[0].r)
  assert.equal(r.buckets_deleted, 1)
  assert.equal((await q(db, `select count(*)::int c from daily_stats`))[0].c, 1, 'daily summary kept')
  await as(db, 'anon', async () => { assert.equal((await db.query('select * from activity_buckets')).rows.length, 0, 'RLS: the public key sees no buckets') })
  await db.close()
})

test('004: upgrade is idempotent; devices, per-employee overrides and manager_notes RLS (mapped manager, other manager, admin)', async () => {
  const db = await newDb()
  for (const f of ['001_initial', '002_screenshots_retention', '003_activity_buckets']) await db.exec(read(`migrations/${f}.sql`))
  const M1 = '00000000-0000-4000-8000-000000000001', M2 = '00000000-0000-4000-8000-000000000003', ADM = '00000000-0000-4000-8000-000000000004', E1 = '00000000-0000-4000-8000-000000000002'
  await db.exec(`
    insert into employees (id, email, name, department, is_manager, is_admin, password_hash) values
      ('${M1}', 'm1@barm.in', 'M1', 'Management', true, false, null), ('${M2}', 'm2@barm.in', 'M2', 'Management', true, false, null),
      ('${ADM}', 'adm@barm.in', 'Adm', 'Management', true, true, null), ('${E1}', 'e@barm.in', 'Emp', 'Engineering', false, false, crypt('pw12345678', gen_salt('bf')));
    update employees set manager_id = '${M1}' where id = '${E1}';
    update system_config set config_value = '15' where config_key = 'grace_minutes';
    insert into timesheet_entries (employee_id, entry_date, hours, description) values ('${E1}', '2026-10-05', 1, 'old row');`)
  await db.exec(read('migrations/004_user_detail.sql'))
  await db.exec(read('migrations/004_user_detail.sql'))
  assert.equal((await q(db, `select config_value v from system_config where config_key = 'grace_minutes'`))[0].v, '15', 'existing config untouched')
  assert.equal((await q(db, `select config_value v from system_config where config_key = 'wellness_overwork_pct'`))[0].v, '110')
  assert.equal((await q(db, `select count(*)::int c from timesheet_entries where project is null`))[0].c, 1, 'old timesheet rows survive, project is optional')
  assert.equal((await q(db, `select week_offs, screenshots_enabled, productivity_target from employees where id = '${E1}'`))[0].week_offs, null)
  await assert.rejects(db.query(`update employees set productivity_target = 150 where id = '${E1}'`), /check/)
  await assert.rejects(db.query(`update employees set screenshot_interval_minutes = 0 where id = '${E1}'`), /check/)

  // devices: registered through the agent token, upserted per machine
  const login = (await q(db, `select agent_login('e@barm.in', 'pw12345678', 'PC-1') j`))[0].j
  const reg = async (os, v, machine = 'PC-1') => as(db, 'anon', async () => (await q(db, `select agent_register_device($1, $2, $3, $4) j`, [login.token, machine, os, v]))[0].j)
  assert.deepEqual(await reg('Windows 11', '0.2.0'), { ok: true })
  assert.deepEqual(await reg(null, '0.3.0'), { ok: true })
  await reg('macOS', '0.3.0', 'MAC-2')
  const dev = await q(db, `select machine, os, agent_version from devices where employee_id = '${E1}' order by machine`)
  assert.deepEqual(dev, [{ machine: 'MAC-2', os: 'macOS', agent_version: '0.3.0' }, { machine: 'PC-1', os: 'Windows 11', agent_version: '0.3.0' }], 'a null value keeps the known OS')
  assert.deepEqual(await as(db, 'anon', async () => (await q(db, `select agent_register_device('bad', 'x') j`))[0].j), { error: 'unauthorized' })

  // per-employee screenshot overrides reach the agent, and can only narrow
  await db.exec(`update system_config set config_value = 'true' where config_key = 'screenshots_enabled'`)
  let cfg = (await q(db, `select agent_config_payload('${E1}') j`))[0].j.config
  assert.equal(cfg.screenshots_enabled, 'true'); assert.equal(cfg.screenshot_interval_minutes, '10')
  await db.exec(`update employees set screenshot_interval_minutes = 20, screenshots_enabled = true where id = '${E1}'`)
  cfg = (await q(db, `select agent_config_payload('${E1}') j`))[0].j.config
  assert.equal(cfg.screenshot_interval_minutes, '20'); assert.equal(cfg.screenshots_enabled, 'true', 'true cannot bypass the org gates; it just does not narrow')
  await db.exec(`update employees set screenshots_enabled = false where id = '${E1}'`)
  assert.equal((await q(db, `select agent_config_payload('${E1}') j`))[0].j.config.screenshots_enabled, 'false')

  // manager_notes RLS for JWT clients
  await db.exec(`insert into manager_notes (employee_id, author_id, body) values ('${E1}', '${M1}', 'Great sprint')`)
  const as_ = async (sub, fn) => as(db, 'authenticated', async () => { await db.exec(`select set_config('request.jwt.claims', '{"sub":"${sub}"}', false)`); return fn() })
  const count = (sub) => as_(sub, async () => (await q(db, 'select count(*)::int c from manager_notes'))[0].c)
  assert.equal(await count(M1), 1, 'the mapped manager sees the note')
  assert.equal(await count(M2), 0, 'another manager does not')
  assert.equal(await count(ADM), 1, 'an admin sees everything')
  await as_(M1, async () => { await db.exec(`insert into manager_notes (employee_id, author_id, body, kind) values ('${E1}', '${M1}', 'Please log time daily', 'feedback')`) })
  await as_(M2, async () => { await assert.rejects(db.exec(`insert into manager_notes (employee_id, author_id, body) values ('${E1}', '${M2}', 'sneaky')`), /row-level security/) })
  await as_(M1, async () => { await assert.rejects(db.exec(`insert into manager_notes (employee_id, author_id, body) values ('${E1}', '${ADM}', 'forged author')`), /row-level security/) })
  await as_(M2, async () => { await db.exec(`delete from manager_notes`) })
  assert.equal((await q(db, 'select count(*)::int c from manager_notes'))[0].c, 2, 'M2 cannot delete')
  await as_(ADM, async () => { await db.exec(`delete from manager_notes where kind = 'feedback'`) })
  assert.equal((await q(db, 'select count(*)::int c from manager_notes'))[0].c, 1, 'an admin can delete')
  await db.exec(`select set_config('request.jwt.claims', '', false); set role anon`)
  assert.equal((await q(db, 'select count(*)::int c from manager_notes'))[0].c, 0, 'no JWT, no rows')
  await db.exec('reset role')
})

test('006: scroll_count + scoring settings; upgrade from 001-004 with data is idempotent; old agents (no scroll_count) keep working', async () => {
  const db = await newDb()
  for (const f of ['001_initial', '002_screenshots_retention', '003_activity_buckets', '004_user_detail']) await db.exec(read(`migrations/${f}.sql`))
  const E = '00000000-0000-4000-8000-000000000002'
  await db.exec(`insert into employees (id, email, name, department, password_hash) values ('${E}', 'e@barm.in', 'Emp', 'Engineering', crypt('pw12345678', gen_salt('bf', 4)));
    update system_config set config_value = '12' where config_key = 'idle_threshold_seconds';
    insert into activity_buckets (employee_id, bucket_start, active_seconds, keystrokes, mouse_events, score) values ('${E}', '2026-10-29T04:00:00Z', 300, 100, 40, 80);
    insert into daily_stats (employee_id, stat_date, online_minutes, active_minutes, productive_minutes, idle_minutes, productivity_percentage, score_minutes, bucket_minutes, present)
      values ('${E}', '2026-10-29', 100, 90, 70, 10, 99, 4, 5, true), ('${E}', '2026-10-28', 100, 90, 70, 10, 70, 0, 0, true)`)
  await db.exec(read('migrations/006_scroll_scoring.sql'))
  await db.exec(read('migrations/006_scroll_scoring.sql'))
  const cfg = Object.fromEntries((await q(db, `select config_key k, config_value v from system_config where config_key like 'score_%'`)).map((r) => [r.k, r.v]))
  assert.deepEqual(cfg, { score_weight_productive: '1', score_weight_neutral: '0.5', score_weight_unproductive: '0', score_full_events_per_min: '15' })
  await db.exec(`update system_config set config_value = '0.4' where config_key = 'score_weight_neutral'; select 1`)
  await db.exec(read('migrations/006_scroll_scoring.sql'))
  assert.equal((await q(db, `select config_value v from system_config where config_key = 'score_weight_neutral'`))[0].v, '0.4', 're-running keeps an edited setting')
  assert.equal((await q(db, `select config_value v from system_config where config_key = 'idle_threshold_seconds'`))[0].v, '12', 'other settings untouched')
  const old = (await q(db, `select scroll_count s, keystrokes k from activity_buckets`))[0]
  assert.deepEqual([old.s, old.k], [0, 100], 'existing buckets get scroll_count 0')
  const ds = await q(db, `select stat_date::text d, productivity_percentage::float p from daily_stats order by stat_date`)
  assert.deepEqual(ds, [{ d: '2026-10-28', p: 70 }, { d: '2026-10-29', p: 80 }], 'a day with buckets is repaired to score / tracked; a day without is left alone')
  const scores = (await q(db, `select agent_config_payload('${E}') j`))[0].j.config
  assert.equal(scores.score_weight_neutral, '0.4'); assert.equal(scores.score_full_events_per_min, '15', 'the agent receives the scoring settings')

  const call = (sql, p) => as(db, 'anon', async () => (await db.query(sql, p)).rows[0].r)
  const tok = (await call(`select agent_login('e@barm.in', 'pw12345678', 'pc') r`)).token
  const base = Date.parse('2026-10-30T04:00:00Z')
  const sync = (buckets, extra = {}) => call(`select agent_sync($1, $2::jsonb) r`, [tok, JSON.stringify({ status: 'online', buckets, ...extra })])
  const b = (i, o) => ({ bucket_start: new Date(base + i * 300000).toISOString(), app_seconds: { Code: 300 }, keystrokes: 20, mouse_events: 10, active_seconds: 300, idle_seconds: 0, productive_seconds: 300, neutral_seconds: 0, unproductive_seconds: 0, score: 40, input_tracked: true, ...o })
  assert.equal((await sync([b(0), b(1, { scroll_count: 45, score: 100 }), b(2, { scroll_count: -3 }), b(3, { scroll_count: 9999999 })])).ok, true)
  const rows = await q(db, `select scroll_count s from activity_buckets where bucket_start >= '2026-10-30' order by bucket_start`)
  assert.deepEqual(rows.map((r) => r.s), [0, 45, 0, 100000], 'old agents omit it (0); negative and absurd values are clamped')
  const day = (await q(db, `select scroll_count sc, keystrokes k, mouse_events m, productivity_percentage::float p, bucket_minutes::float bm from daily_stats where stat_date = '2026-10-30'`))[0]
  assert.deepEqual([day.sc, day.k, day.m, day.bm], [100045, 80, 40, 20])
  assert.equal(day.p, 55, '(40 + 100 + 40 + 40) / 4: the bucket average, as uploaded')

  await sync([], { stats: { date: '2026-10-31', online: 60, active: 50, productive: 45, unproductive: 0, idle: 10, breaks: 0, pct: 75 } })
  const legacy = (await q(db, `select productivity_percentage::float p, bucket_minutes::float bm, online_minutes o from daily_stats where stat_date = '2026-10-31'`))[0]
  assert.deepEqual([legacy.p, legacy.bm, legacy.o], [0, 0, 60], 'a day with minutes but no buckets has no percentage (the agent-sent productive/online ratio is ignored)')
  await db.close()
})
