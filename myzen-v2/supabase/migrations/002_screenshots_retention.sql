-- =====================================================================================================
-- MyZenV2 migration 002: screenshots + retention + consent + audit + settings + shifts/leave/holidays
-- =====================================================================================================
-- Idempotent and non-destructive: safe to run on a project that already has migrations/001_initial.sql (the old
-- schema.sql) applied, and safe to run more than once. It only adds columns/tables/functions/config rows and
-- never drops or rewrites existing data (one deliberate exception, see "idle_threshold_seconds" below).
-- supabase/schema.sql = 001 + 002 concatenated (npm run build:schema), for fresh projects.

-- ------------------------------------------------------------------------------------------ employees
alter table employees add column if not exists is_admin    boolean not null default false;
alter table employees add column if not exists shift_start time;   -- optional per-employee override of system_config.shift_start
alter table employees add column if not exists shift_end   time;
-- Designate the first admin once (re-running will not re-promote anyone after you change admins).
update employees set is_admin = true
 where lower(email) = 'manager@barm.in' and is_manager
   and not exists (select 1 from employees where is_admin);

-- ------------------------------------------------------------------------------------------ screenshots
alter table screenshots add column if not exists size_bytes integer;
create index if not exists idx_screenshots_emp_created on screenshots (employee_id, created_at desc);
create index if not exists idx_screenshots_captured    on screenshots (captured_at);

-- ------------------------------------------------------------------------------------------ indexes (50+ employees)
create index if not exists idx_sessions_start      on activity_sessions (start_time);              -- retention sweeps
create index if not exists idx_sessions_start_emp  on activity_sessions (start_time, employee_id); -- date-range rollups
create index if not exists idx_punches_time        on attendance_punches (punch_time);
create index if not exists idx_breaks_start        on breaks (break_start);
create index if not exists idx_employees_status    on employees (status, last_seen);

-- ------------------------------------------------------------------------------------------ consent
create table if not exists monitoring_consents (
  id             uuid primary key default gen_random_uuid(),
  employee_id    uuid not null references employees(id) on delete cascade,
  policy_version text not null,
  accepted_at    timestamptz not null default now(),
  device         text,
  unique (employee_id, policy_version)
);
create index if not exists idx_consents_emp on monitoring_consents (employee_id, accepted_at desc);
alter table monitoring_consents enable row level security;

-- ------------------------------------------------------------------------------------------ screenshot view audit
-- screenshot_id has no foreign key on purpose: the audit trail must survive retention deleting the screenshot.
create table if not exists screenshot_views (
  id            uuid primary key default gen_random_uuid(),
  manager_id    uuid not null references employees(id) on delete cascade,
  screenshot_id uuid not null,
  employee_id   uuid not null,
  kind          text not null default 'list' check (kind in ('list', 'open')),
  viewed_at     timestamptz not null default now()
);
create index if not exists idx_views_manager_time on screenshot_views (manager_id, viewed_at desc);
create index if not exists idx_views_screenshot   on screenshot_views (screenshot_id);
create index if not exists idx_views_employee     on screenshot_views (employee_id, viewed_at desc);
alter table screenshot_views enable row level security;

-- ------------------------------------------------------------------------------------------ holidays + leave
create table if not exists holidays (
  id           uuid primary key default gen_random_uuid(),
  holiday_date date not null unique,
  name         text not null,
  created_by   uuid references employees(id) on delete set null,
  created_at   timestamptz not null default now()
);
create table if not exists leaves (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  leave_date  date not null,
  leave_type  text not null default 'leave' check (leave_type in ('leave', 'sick', 'casual', 'other')),
  note        text,
  created_by  uuid references employees(id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (employee_id, leave_date)
);
create index if not exists idx_leaves_date on leaves (leave_date);
alter table holidays enable row level security;
alter table leaves   enable row level security;

-- ------------------------------------------------------------------------------------------ settings defaults
insert into system_config (config_key, config_value, description) values
  ('screenshot_retention_days', '30',    'Screenshots older than this are deleted (rows + Storage objects) by the retention job.'),
  ('activity_retention_days',   '90',    'Raw activity/app-usage rows older than this are deleted. Daily summaries, timesheets and attendance are kept.'),
  ('screenshot_blur',           'off',   'on = every agent blurs screenshots before upload.'),
  ('screenshot_blur_teams',     '[]',    'JSON array of departments that always blur (use ["*"] for all), even when screenshot_blur is off.'),
  ('screenshot_quality',        '60',    'JPEG quality 30-90 used by agents.'),
  ('screenshot_max_width',      '1280',  'Screenshots are downscaled to at most this many pixels wide.'),
  ('monitoring_policy_version', '1',     'Bump this to make every employee accept the monitoring/consent screen again.'),
  ('shift_start',               '09:00', 'Default shift start (IST, HH:MM). Per-employee override: employees.shift_start.'),
  ('shift_end',                 '18:00', 'Default shift end (IST, HH:MM). Per-employee override: employees.shift_end.'),
  ('grace_minutes',             '10',    'Minutes of grace before a login counts as late / a logout as early.')
on conflict (config_key) do nothing;

-- Idle after 5 minutes (was 2). Only touches the value if it is still the old seeded default.
update system_config set config_value = '300' where config_key = 'idle_threshold_seconds' and config_value = '120';

-- AI tools count as productive by default (does not override rules you already set).
insert into app_category_rules (rule_type, pattern, category) values
  ('app','ChatGPT','productive'), ('app','Claude','productive'), ('app','Cursor','productive'), ('app','Copilot','productive'),
  ('app','Gemini','productive'), ('app','Perplexity','productive'), ('app','Windsurf','productive'),
  ('domain','chatgpt.com','productive'), ('domain','chat.openai.com','productive'), ('domain','openai.com','productive'),
  ('domain','claude.ai','productive'), ('domain','anthropic.com','productive'), ('domain','gemini.google.com','productive'),
  ('domain','perplexity.ai','productive'), ('domain','copilot.microsoft.com','productive'), ('domain','huggingface.co','productive'),
  ('domain','kaggle.com','productive')
on conflict (rule_type, pattern) do nothing;

-- ------------------------------------------------------------------------------------------ helper functions
create or replace function has_current_consent(p_employee uuid) returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists (
    select 1 from monitoring_consents c
     where c.employee_id = p_employee
       and c.policy_version = coalesce((select config_value from system_config where config_key = 'monitoring_policy_version'), '1')
  );
$$;

create or replace function agent_config_payload(p_employee uuid) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'rules', coalesce((select jsonb_agg(jsonb_build_object('type', rule_type, 'pattern', pattern, 'category', category)) from app_category_rules), '[]'::jsonb),
    'config', coalesce((select jsonb_object_agg(config_key, config_value) from system_config), '{}'::jsonb),
    'consent', jsonb_build_object(
      'version', coalesce((select config_value from system_config where config_key = 'monitoring_policy_version'), '1'),
      'accepted', has_current_consent(p_employee)),
    'shift', (select jsonb_build_object('start', shift_start, 'end', shift_end) from employees where id = p_employee)
  );
$$;

create or replace function agent_login(p_email text, p_password text, p_machine text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare e employees; tok text;
begin
  if (select count(*) from login_failures where email = lower(p_email) and at > now() - interval '10 minutes') >= 10 then
    return jsonb_build_object('error', 'too_many_attempts');
  end if;
  select * into e from employees
   where lower(email) = lower(p_email) and password_hash is not null and password_hash = crypt(p_password, password_hash);
  if not found then
    insert into login_failures (email) values (lower(p_email));
    delete from login_failures where at < now() - interval '1 day';
    return jsonb_build_object('error', 'invalid_credentials');
  end if;
  tok := encode(gen_random_bytes(32), 'hex');
  insert into agent_tokens (token_hash, employee_id, machine_id, expires_at)
    values (encode(digest(tok, 'sha256'), 'hex'), e.id, p_machine, now() + interval '30 days');
  delete from agent_tokens where expires_at < now();
  return jsonb_build_object(
    'token', tok,
    'employee', jsonb_build_object('id', e.id, 'name', e.name, 'email', e.email, 'role', e.role, 'department', e.department)
  ) || agent_config_payload(e.id);
end $$;

-- Lets a running agent pick up rule/config/policy changes without logging in again (agent polls every ~10 min).
create or replace function agent_config(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare emp uuid := agent_employee(p_token);
begin
  if emp is null then return jsonb_build_object('error', 'unauthorized'); end if;
  return agent_config_payload(emp);
end $$;

create or replace function agent_accept_consent(p_token text, p_version text, p_device text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare emp uuid := agent_employee(p_token); cur text;
begin
  if emp is null then return jsonb_build_object('error', 'unauthorized'); end if;
  cur := coalesce((select config_value from system_config where config_key = 'monitoring_policy_version'), '1');
  if p_version is distinct from cur then return jsonb_build_object('error', 'policy_version_changed', 'version', cur); end if;
  insert into monitoring_consents (employee_id, policy_version, device) values (emp, cur, left(p_device, 200))
    on conflict (employee_id, policy_version) do nothing;
  return jsonb_build_object('ok', true, 'version', cur);
end $$;

create or replace function agent_sync(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare emp uuid := agent_employee(p_token); s jsonb;
begin
  if emp is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if jsonb_array_length(coalesce(p_payload->'sessions', '[]')) > 1000
     or jsonb_array_length(coalesce(p_payload->'punches', '[]')) > 200
     or jsonb_array_length(coalesce(p_payload->'breaks', '[]')) > 200
     or jsonb_array_length(coalesce(p_payload->'timesheet', '[]')) > 200
     or jsonb_array_length(coalesce(p_payload->'screenshots', '[]')) > 200 then
    return jsonb_build_object('error', 'payload_too_large');
  end if;

  insert into attendance_punches (id, employee_id, punch_type, punch_time)
    select (x->>'id')::uuid, emp, x->>'type', (x->>'time')::timestamptz from jsonb_array_elements(coalesce(p_payload->'punches', '[]')) x
  on conflict (id) do nothing;

  insert into breaks (id, employee_id, break_start, break_end, duration_minutes, break_type)
    select (x->>'id')::uuid, emp, (x->>'start')::timestamptz, (x->>'end')::timestamptz, (x->>'minutes')::int, coalesce(x->>'type', 'regular')
    from jsonb_array_elements(coalesce(p_payload->'breaks', '[]')) x
  on conflict (id) do update set break_end = excluded.break_end, duration_minutes = excluded.duration_minutes
    where breaks.employee_id = emp;

  insert into timesheet_entries (id, employee_id, entry_date, start_time, end_time, hours, description, entry_type)
    select (x->>'id')::uuid, emp, (x->>'date')::date, nullif(x->>'start', '')::time, nullif(x->>'end', '')::time,
           (x->>'hours')::numeric, left(x->>'description', 500), 'manual'
    from jsonb_array_elements(coalesce(p_payload->'timesheet', '[]')) x
  on conflict (id) do nothing;

  insert into activity_sessions (id, employee_id, start_time, end_time, app_name, url, category, is_active, duration_ms)
    select (x->>'id')::uuid, emp, (x->>'start')::timestamptz, (x->>'end')::timestamptz, left(x->>'app', 200), left(x->>'url', 200),
           x->>'category', coalesce((x->>'active')::boolean, true), (x->>'duration_ms')::bigint
    from jsonb_array_elements(coalesce(p_payload->'sessions', '[]')) x
  on conflict (id) do nothing;

  -- Screenshot metadata is accepted only when the org switch is on, the team is allowed AND the employee has
  -- accepted the current monitoring policy. (Images themselves go through the portal upload API.)
  if coalesce((select config_value from system_config where config_key = 'screenshots_enabled'), 'false') = 'true'
     and screenshots_allowed(emp) and has_current_consent(emp) then
    insert into screenshots (id, employee_id, captured_at, app_name, local_file, storage_path, uploaded, blurred, size_bytes)
      select (x->>'id')::uuid, emp, (x->>'time')::timestamptz, left(x->>'app', 200), left(x->>'file', 200), null, false,
             coalesce((x->>'blurred')::boolean, false), nullif(x->>'size', '')::int
      from jsonb_array_elements(coalesce(p_payload->'screenshots', '[]')) x
    on conflict (id) do nothing;
  end if;

  s := p_payload->'stats';
  if s is not null and s ? 'date' then
    insert into daily_stats (employee_id, stat_date, online_minutes, active_minutes, productive_minutes, unproductive_minutes,
                             idle_minutes, total_breaks_minutes, productivity_percentage, present)
    values (emp, (s->>'date')::date, (s->>'online')::int, (s->>'active')::int, (s->>'productive')::int, (s->>'unproductive')::int,
            (s->>'idle')::int, (s->>'breaks')::int, least(100, (s->>'pct')::numeric), true)
    on conflict (employee_id, stat_date) do update set
      online_minutes = excluded.online_minutes, active_minutes = excluded.active_minutes, productive_minutes = excluded.productive_minutes,
      unproductive_minutes = excluded.unproductive_minutes, idle_minutes = excluded.idle_minutes,
      total_breaks_minutes = excluded.total_breaks_minutes, productivity_percentage = excluded.productivity_percentage, present = true;
  end if;

  update employees set status = coalesce(nullif(p_payload->>'status', ''), status), last_seen = now(),
         machine_id = coalesce(p_payload->>'machine', machine_id)
   where id = emp and (p_payload->>'status') in ('online', 'away', 'offline');

  return jsonb_build_object('ok', true, 'server_time', now());
end $$;

-- ------------------------------------------------------------------------------------------ retention
-- run_retention(): SQL-only part of the daily cleanup (activity rows, metadata-only screenshots, stale tokens).
-- Screenshot rows that own a Storage object are NOT deleted here: SQL cannot reliably remove Storage files, so the
-- portal route POST /api/admin/retention (or scripts/purge-retention.mjs) removes the objects first, then the rows.
create or replace function run_retention() returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  act_days  int := greatest(7, coalesce(nullif((select config_value from system_config where config_key = 'activity_retention_days'), '')::int, 90));
  shot_days int := greatest(1, coalesce(nullif((select config_value from system_config where config_key = 'screenshot_retention_days'), '')::int, 30));
  n_act bigint; n_meta bigint; n_pending bigint;
begin
  delete from activity_sessions where start_time < now() - make_interval(days => act_days);
  get diagnostics n_act = row_count;
  delete from screenshots where captured_at < now() - make_interval(days => shot_days) and storage_path is null;
  get diagnostics n_meta = row_count;
  select count(*) into n_pending from screenshots where captured_at < now() - make_interval(days => shot_days) and storage_path is not null;
  delete from agent_tokens where expires_at < now();
  delete from login_failures where at < now() - interval '1 day';
  return jsonb_build_object('activity_deleted', n_act, 'screenshot_metadata_deleted', n_meta,
                            'screenshots_awaiting_storage_purge', n_pending, 'activity_retention_days', act_days, 'screenshot_retention_days', shot_days);
end $$;

create or replace function expired_screenshots(p_limit int default 500) returns table (id uuid, storage_path text)
language sql stable security definer set search_path = public, extensions as $$
  select s.id, s.storage_path from screenshots s
   where s.storage_path is not null
     and s.captured_at < now() - make_interval(days => greatest(1, coalesce(nullif((select config_value from system_config where config_key = 'screenshot_retention_days'), '')::int, 30)))
   order by s.captured_at limit least(greatest(p_limit, 1), 2000);
$$;

create or replace function delete_screenshot_rows(p_ids uuid[]) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  delete from screenshots where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end $$;

-- Rolled-up activity for the portal: one row per employee/day/app/site/category instead of every raw session, so the
-- dashboard stays fast with ~50 employees. `latest` = each employee's most recent session (for "current app").
create or replace function portal_activity(p_ids uuid[], p_from timestamptz) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'rollup', coalesce((
      select jsonb_agg(r) from (
        select employee_id,
               ((start_time at time zone 'Asia/Kolkata')::date)::text as day,
               app_name, url, category, is_active,
               sum(duration_ms)::bigint as duration_ms, count(*)::int as n
          from activity_sessions
         where employee_id = any(p_ids) and start_time >= p_from
         group by 1, 2, 3, 4, 5, 6
      ) r), '[]'::jsonb),
    'latest', coalesce((
      select jsonb_agg(l) from (
        select distinct on (employee_id) id, employee_id, start_time, end_time, app_name, url, category, is_active, duration_ms
          from activity_sessions
         where employee_id = any(p_ids) and start_time >= now() - interval '2 days'
         order by employee_id, start_time desc
      ) l), '[]'::jsonb)
  );
$$;

-- ------------------------------------------------------------------------------------------ grants
do $$
declare f text;
begin
  -- internal helpers: nobody but other security-definer functions / the service role
  foreach f in array array[
    'has_current_consent(uuid)', 'agent_config_payload(uuid)',
    'run_retention()', 'expired_screenshots(int)', 'delete_screenshot_rows(uuid[])', 'portal_activity(uuid[],timestamptz)',
    'agent_config(text)', 'agent_accept_consent(text,text,text)', 'agent_login(text,text,text)', 'agent_sync(text,jsonb)'
  ] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f); end if;
    if f in ('agent_config(text)', 'agent_accept_consent(text,text,text)', 'agent_login(text,text,text)', 'agent_sync(text,jsonb)') then
      if exists (select 1 from pg_roles where rolname = 'anon') then execute format('grant execute on function %s to anon', f); end if;
      if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('grant execute on function %s to authenticated', f); end if;
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------------------------ pg_cron (optional)
-- Daily at 21:30 UTC (03:00 IST). Needs the pg_cron extension (Supabase: Database > Extensions > pg_cron).
-- If it is unavailable this block only prints a notice; use the portal route / script for the Storage part anyway.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
      if exists (select 1 from cron.job where jobname = 'myzen-retention') then perform cron.unschedule('myzen-retention'); end if;
      perform cron.schedule('myzen-retention', '30 21 * * *', 'select public.run_retention()');
    exception when others then
      raise notice 'pg_cron job not scheduled: %', sqlerrm;
    end;
  else
    raise notice 'pg_cron is not available on this database; schedule run_retention() yourself.';
  end if;
end $$;
