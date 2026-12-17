-- =====================================================================================================
-- MyZenV2 migration 003: 5-minute activity buckets + productivity score, Windows productivity rules
-- =====================================================================================================
-- Idempotent and non-destructive: safe on a project that already ran 001 + 002, and safe to run more than once.
-- (Re-running resets the category of the rules listed below to the values in this file.)
-- supabase/schema.sql = 001 + 002 + 003 (npm run build:schema), for fresh projects.

-- ------------------------------------------------------------------------------------------ rule types
-- 'title' rules match the window title (evaluated on the employee's PC; titles are never uploaded).
do $$
declare c record;
begin
  for c in
    select con.conname from pg_constraint con
     where con.conrelid = 'app_category_rules'::regclass and con.contype = 'c' and pg_get_constraintdef(con.oid) ilike '%rule_type%'
  loop
    execute format('alter table app_category_rules drop constraint %I', c.conname);
  end loop;
  alter table app_category_rules add constraint app_category_rules_rule_type_check check (rule_type in ('app', 'domain', 'title'));
end $$;

-- ------------------------------------------------------------------------------------------ productivity rules
-- 'app' rules match the app's display name OR its process name, case-insensitively (substring). Existing rows with the
-- same (type, pattern) ignoring case are updated; missing ones are inserted. Everything else is left alone.
do $$
declare r record;
begin
  for r in select * from (values
    -- productive
    ('app', 'Google Chrome', 'productive'), ('app', 'chrome.exe', 'productive'),
    ('app', 'Microsoft Excel', 'productive'), ('app', 'EXCEL.EXE', 'productive'), ('app', 'Excel', 'productive'),
    ('app', 'Claude', 'productive'), ('app', 'claude.exe', 'productive'),
    ('app', 'Grok', 'productive'), ('app', 'Grok Bot', 'productive'), ('app', 'grok.exe', 'productive'),
    ('domain', 'claude.ai', 'productive'), ('domain', 'grok.com', 'productive'),
    ('title', 'Claude', 'productive'), ('title', 'Grok', 'productive'), ('title', 'ChatGPT', 'productive'),
    ('title', 'Gemini', 'productive'), ('title', 'Perplexity', 'productive'), ('title', 'Copilot', 'productive'),
    -- unproductive: file manager and terminals
    ('app', 'File Explorer', 'unproductive'), ('app', 'Windows Explorer', 'unproductive'), ('app', 'explorer.exe', 'unproductive'),
    ('app', 'Terminal', 'unproductive'), ('app', 'Windows Terminal', 'unproductive'), ('app', 'WindowsTerminal.exe', 'unproductive'),
    ('app', 'cmd.exe', 'unproductive'), ('app', 'Command Prompt', 'unproductive'),
    ('app', 'powershell.exe', 'unproductive'), ('app', 'Windows PowerShell', 'unproductive'),
    ('app', 'pwsh.exe', 'unproductive'), ('app', 'PowerShell 7', 'unproductive'),
    -- the domain rules for these sites cannot fire on Windows (no browser URL), so match the tab title too
    ('title', 'YouTube', 'unproductive'), ('title', 'Facebook', 'unproductive'), ('title', 'Instagram', 'unproductive'),
    ('title', 'Netflix', 'unproductive'), ('title', 'Reddit', 'unproductive')
  ) as v(rule_type, pattern, category)
  loop
    update app_category_rules set category = r.category
     where rule_type = r.rule_type and lower(pattern) = lower(r.pattern) and category <> r.category;
    insert into app_category_rules (rule_type, pattern, category)
      select r.rule_type, r.pattern, r.category
       where not exists (select 1 from app_category_rules where rule_type = r.rule_type and lower(pattern) = lower(r.pattern));
  end loop;
end $$;

-- ------------------------------------------------------------------------------------------ activity buckets
create table if not exists activity_buckets (
  id                   uuid primary key default gen_random_uuid(),
  employee_id          uuid not null references employees(id) on delete cascade,
  bucket_start         timestamptz not null,                       -- aligned to 5 minutes
  app_seconds          jsonb not null default '{}'::jsonb,         -- { "Google Chrome": 180, "Idle": 60 }
  keystrokes           integer not null default 0 check (keystrokes >= 0),     -- COUNT only, never which keys
  mouse_events         integer not null default 0 check (mouse_events >= 0),   -- clicks + scroll ticks + seconds with movement
  active_seconds       integer not null default 0 check (active_seconds between 0 and 300),
  idle_seconds         integer not null default 0 check (idle_seconds between 0 and 300),
  productive_seconds   integer not null default 0 check (productive_seconds between 0 and 300),
  neutral_seconds      integer not null default 0 check (neutral_seconds between 0 and 300),
  unproductive_seconds integer not null default 0 check (unproductive_seconds between 0 and 300),
  score                numeric(5,2) not null default 0 check (score between 0 and 100),
  input_tracked        boolean not null default true,              -- false: the PC could not count keys/mouse (idle timer only)
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (employee_id, bucket_start)
);
create index if not exists idx_buckets_start on activity_buckets (bucket_start);   -- retention sweeps + range scans
alter table activity_buckets enable row level security;

alter table daily_stats add column if not exists score_minutes  numeric(10,2) not null default 0;  -- sum(score/100 * tracked minutes)
alter table daily_stats add column if not exists bucket_minutes numeric(10,2) not null default 0;  -- sum(tracked minutes) over buckets
alter table daily_stats add column if not exists keystrokes     integer not null default 0;
alter table daily_stats add column if not exists mouse_events   integer not null default 0;

-- ------------------------------------------------------------------------------------------ agent_sync (adds buckets)
create or replace function agent_sync(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare emp uuid := agent_employee(p_token); s jsonb; d record;
begin
  if emp is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if jsonb_array_length(coalesce(p_payload->'sessions', '[]')) > 1000
     or jsonb_array_length(coalesce(p_payload->'punches', '[]')) > 200
     or jsonb_array_length(coalesce(p_payload->'breaks', '[]')) > 200
     or jsonb_array_length(coalesce(p_payload->'timesheet', '[]')) > 200
     or jsonb_array_length(coalesce(p_payload->'screenshots', '[]')) > 200
     or jsonb_array_length(coalesce(p_payload->'buckets', '[]')) > 300 then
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
      total_breaks_minutes = excluded.total_breaks_minutes, present = true,
      -- once a day has 5-minute buckets, the bucket-derived percentage (below) is authoritative
      productivity_percentage = case when daily_stats.bucket_minutes > 0 then daily_stats.productivity_percentage else excluded.productivity_percentage end;
  end if;

  -- 5-minute activity buckets (idempotent per employee + bucket_start; a later sync of the same bucket replaces it).
  if jsonb_array_length(coalesce(p_payload->'buckets', '[]')) > 0 then
    insert into activity_buckets (employee_id, bucket_start, app_seconds, keystrokes, mouse_events, active_seconds, idle_seconds,
                                  productive_seconds, neutral_seconds, unproductive_seconds, score, input_tracked)
      select emp,
             to_timestamp(floor(extract(epoch from (x->>'bucket_start')::timestamptz) / 300) * 300),
             case when jsonb_typeof(x->'app_seconds') = 'object' and length(x->>'app_seconds') <= 4000 then x->'app_seconds' else '{}'::jsonb end,
             least(greatest(coalesce((x->>'keystrokes')::int, 0), 0), 100000),
             least(greatest(coalesce((x->>'mouse_events')::int, 0), 0), 100000),
             least(greatest(coalesce((x->>'active_seconds')::int, 0), 0), 300),
             least(greatest(coalesce((x->>'idle_seconds')::int, 0), 0), 300),
             least(greatest(coalesce((x->>'productive_seconds')::int, 0), 0), 300),
             least(greatest(coalesce((x->>'neutral_seconds')::int, 0), 0), 300),
             least(greatest(coalesce((x->>'unproductive_seconds')::int, 0), 0), 300),
             least(greatest(coalesce((x->>'score')::numeric, 0), 0), 100),
             coalesce((x->>'input_tracked')::boolean, true)
        from jsonb_array_elements(p_payload->'buckets') x
       where (x->>'bucket_start')::timestamptz between now() - interval '400 days' and now() + interval '1 day'
    on conflict (employee_id, bucket_start) do update set
      app_seconds = excluded.app_seconds, keystrokes = excluded.keystrokes, mouse_events = excluded.mouse_events,
      active_seconds = excluded.active_seconds, idle_seconds = excluded.idle_seconds, productive_seconds = excluded.productive_seconds,
      neutral_seconds = excluded.neutral_seconds, unproductive_seconds = excluded.unproductive_seconds, score = excluded.score,
      input_tracked = excluded.input_tracked, updated_at = now();

    -- Daily productivity % = time-weighted average of the bucket scores (weights = tracked seconds), per IST day.
    for d in
      select distinct ((to_timestamp(floor(extract(epoch from (x->>'bucket_start')::timestamptz) / 300) * 300) at time zone 'Asia/Kolkata')::date) as day
        from jsonb_array_elements(p_payload->'buckets') x
    loop
      insert into daily_stats (employee_id, stat_date, score_minutes, bucket_minutes, keystrokes, mouse_events, productivity_percentage, present)
        select emp, d.day,
               coalesce(sum(b.score * (b.active_seconds + b.idle_seconds)) / 100 / 60, 0),
               coalesce(sum(b.active_seconds + b.idle_seconds) / 60.0, 0),
               coalesce(sum(b.keystrokes), 0), coalesce(sum(b.mouse_events), 0),
               case when coalesce(sum(b.active_seconds + b.idle_seconds), 0) > 0
                    then round(sum(b.score * (b.active_seconds + b.idle_seconds)) / sum(b.active_seconds + b.idle_seconds), 2) else 0 end,
               true
          from activity_buckets b
         where b.employee_id = emp
           and b.bucket_start >= (d.day::timestamp at time zone 'Asia/Kolkata')
           and b.bucket_start <  ((d.day + 1)::timestamp at time zone 'Asia/Kolkata')
      on conflict (employee_id, stat_date) do update set
        score_minutes = excluded.score_minutes, bucket_minutes = excluded.bucket_minutes, keystrokes = excluded.keystrokes,
        mouse_events = excluded.mouse_events, productivity_percentage = excluded.productivity_percentage, present = true;
    end loop;
  end if;

  update employees set status = coalesce(nullif(p_payload->>'status', ''), status), last_seen = now(),
         machine_id = coalesce(p_payload->>'machine', machine_id)
   where id = emp and (p_payload->>'status') in ('online', 'away', 'offline');

  return jsonb_build_object('ok', true, 'server_time', now());
end $$;

-- ------------------------------------------------------------------------------------------ retention (adds buckets)
-- Buckets contain per-app seconds, so they follow activity_retention_days; daily_stats keeps the daily summary.
create or replace function run_retention() returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  act_days  int := greatest(7, coalesce(nullif((select config_value from system_config where config_key = 'activity_retention_days'), '')::int, 90));
  shot_days int := greatest(1, coalesce(nullif((select config_value from system_config where config_key = 'screenshot_retention_days'), '')::int, 30));
  n_act bigint; n_meta bigint; n_pending bigint; n_buckets bigint;
begin
  delete from activity_sessions where start_time < now() - make_interval(days => act_days);
  get diagnostics n_act = row_count;
  delete from activity_buckets where bucket_start < now() - make_interval(days => act_days);
  get diagnostics n_buckets = row_count;
  delete from screenshots where captured_at < now() - make_interval(days => shot_days) and storage_path is null;
  get diagnostics n_meta = row_count;
  select count(*) into n_pending from screenshots where captured_at < now() - make_interval(days => shot_days) and storage_path is not null;
  delete from agent_tokens where expires_at < now();
  delete from login_failures where at < now() - interval '1 day';
  return jsonb_build_object('activity_deleted', n_act, 'buckets_deleted', n_buckets, 'screenshot_metadata_deleted', n_meta,
                            'screenshots_awaiting_storage_purge', n_pending, 'activity_retention_days', act_days, 'screenshot_retention_days', shot_days);
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function agent_sync(text, jsonb) from anon;
    grant execute on function agent_sync(text, jsonb) to anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function run_retention() to service_role;
  end if;
end $$;
