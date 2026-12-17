-- =====================================================================================================
-- MyZenV2 migration 006: scroll-wheel notches in the 5-minute buckets + configurable bucket scoring
-- =====================================================================================================
-- Idempotent and non-destructive: safe to run more than once, and safe on a project that already ran 001-004 (and 005).
-- supabase/schema.sql = 001 + 002 + ... + 006 (npm run build:schema), for fresh projects.
--
-- Productivity is the time-weighted average of the 5-minute bucket scores:
--   bucket score = 100 x category factor (productive 1 / neutral 0.5 / unproductive 0) x activity factor
--   activity factor = min(1, (keys typed + mouse events + scroll notches) per minute / score_full_events_per_min)
--   (15 events a minute, i.e. 75 events in a 5-minute bucket, is "fully active"); a bucket with no input at all is idle: 0.
-- The agent computes the score with the weights below (delivered by agent_config_payload, so no function change is needed)
-- and uploads it with the bucket. Old agents keep working: they omit scroll_count (stored as 0; their mouse_events already
-- include scroll ticks) and use the default weights, which match the defaults inserted here.

alter table activity_buckets add column if not exists scroll_count integer not null default 0 check (scroll_count >= 0);  -- wheel NOTCHES (120 wheel units each); a COUNT, never what was scrolled
alter table daily_stats      add column if not exists scroll_count integer not null default 0;

insert into system_config (config_key, config_value, description) values
  ('score_weight_productive',    '1',   'Bucket score: category factor for productive time (0-1).'),
  ('score_weight_neutral',       '0.5', 'Bucket score: category factor for neutral time (0-1).'),
  ('score_weight_unproductive',  '0',   'Bucket score: category factor for unproductive time (0-1).'),
  ('score_full_events_per_min',  '15',  'Bucket score: keys + mouse events + scroll notches per minute that count as fully active (15 = 75 events in 5 minutes).')
on conflict (config_key) do nothing;

-- ------------------------------------------------------------------------------------------ agent_sync (adds scroll_count)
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
            (s->>'idle')::int, (s->>'breaks')::int, 0, true)
    on conflict (employee_id, stat_date) do update set
      online_minutes = excluded.online_minutes, active_minutes = excluded.active_minutes, productive_minutes = excluded.productive_minutes,
      unproductive_minutes = excluded.unproductive_minutes, idle_minutes = excluded.idle_minutes,
      total_breaks_minutes = excluded.total_breaks_minutes, present = true,
      -- productivity % comes only from the 5-minute bucket scores (below); a day without buckets has no percentage
      productivity_percentage = case when daily_stats.bucket_minutes > 0 then daily_stats.productivity_percentage else 0 end;
  end if;

  -- 5-minute activity buckets (idempotent per employee + bucket_start; a later sync of the same bucket replaces it).
  if jsonb_array_length(coalesce(p_payload->'buckets', '[]')) > 0 then
    insert into activity_buckets (employee_id, bucket_start, app_seconds, keystrokes, mouse_events, scroll_count, active_seconds, idle_seconds,
                                  productive_seconds, neutral_seconds, unproductive_seconds, score, input_tracked)
      select emp,
             to_timestamp(floor(extract(epoch from (x->>'bucket_start')::timestamptz) / 300) * 300),
             case when jsonb_typeof(x->'app_seconds') = 'object' and length(x->>'app_seconds') <= 4000 then x->'app_seconds' else '{}'::jsonb end,
             least(greatest(coalesce((x->>'keystrokes')::int, 0), 0), 100000),
             least(greatest(coalesce((x->>'mouse_events')::int, 0), 0), 100000),
             least(greatest(coalesce((x->>'scroll_count')::int, 0), 0), 100000),   -- old agents omit it: their mouse_events already include scroll ticks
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
      app_seconds = excluded.app_seconds, keystrokes = excluded.keystrokes, mouse_events = excluded.mouse_events, scroll_count = excluded.scroll_count,
      active_seconds = excluded.active_seconds, idle_seconds = excluded.idle_seconds, productive_seconds = excluded.productive_seconds,
      neutral_seconds = excluded.neutral_seconds, unproductive_seconds = excluded.unproductive_seconds, score = excluded.score,
      input_tracked = excluded.input_tracked, updated_at = now();

    -- Daily productivity % = time-weighted average of the bucket scores (weights = tracked seconds), per IST day.
    for d in
      select distinct ((to_timestamp(floor(extract(epoch from (x->>'bucket_start')::timestamptz) / 300) * 300) at time zone 'Asia/Kolkata')::date) as day
        from jsonb_array_elements(p_payload->'buckets') x
    loop
      insert into daily_stats (employee_id, stat_date, score_minutes, bucket_minutes, keystrokes, mouse_events, scroll_count, productivity_percentage, present)
        select emp, d.day,
               coalesce(sum(b.score * (b.active_seconds + b.idle_seconds)) / 100 / 60, 0),
               coalesce(sum(b.active_seconds + b.idle_seconds) / 60.0, 0),
               coalesce(sum(b.keystrokes), 0), coalesce(sum(b.mouse_events), 0), coalesce(sum(b.scroll_count), 0),
               case when coalesce(sum(b.active_seconds + b.idle_seconds), 0) > 0
                    then round(sum(b.score * (b.active_seconds + b.idle_seconds)) / sum(b.active_seconds + b.idle_seconds), 2) else 0 end,
               true
          from activity_buckets b
         where b.employee_id = emp
           and b.bucket_start >= (d.day::timestamp at time zone 'Asia/Kolkata')
           and b.bucket_start <  ((d.day + 1)::timestamp at time zone 'Asia/Kolkata')
      on conflict (employee_id, stat_date) do update set
        score_minutes = excluded.score_minutes, bucket_minutes = excluded.bucket_minutes, keystrokes = excluded.keystrokes,
        mouse_events = excluded.mouse_events, scroll_count = excluded.scroll_count,
        productivity_percentage = excluded.productivity_percentage, present = true;
    end loop;
  end if;

  update employees set status = coalesce(nullif(p_payload->>'status', ''), status), last_seen = now(),
         machine_id = coalesce(p_payload->>'machine', machine_id)
   where id = emp and (p_payload->>'status') in ('online', 'away', 'offline');

  return jsonb_build_object('ok', true, 'server_time', now());
end $$;

-- Existing days: the stored percentage of a day that has buckets is always the bucket average (idempotent repair).
update daily_stats set productivity_percentage = round(score_minutes / bucket_minutes * 100, 2)
 where bucket_minutes > 0 and productivity_percentage is distinct from round(score_minutes / bucket_minutes * 100, 2);

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function agent_sync(text, jsonb) from anon;
    grant execute on function agent_sync(text, jsonb) to anon;
  end if;
end $$;
