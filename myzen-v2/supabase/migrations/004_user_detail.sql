-- 004: User Detail page support. Idempotent and additive: keeps all data, never overwrites existing config values.
--   * per-employee settings: week-offs, screenshot on/off + interval, productivity target
--   * timesheet_entries.project (Task Insights groups hours by project)
--   * devices (name, OS, agent version, IP, last sync) filled by the agent through agent_register_device
--   * manager_notes (notes / feedback on an employee) with RLS: a manager sees their mapped employees, admins all
--   * org settings for working days and the wellness rule
--   * agent_config_payload applies the per-employee screenshot overrides (they can only narrow, never bypass org gates)

-- ------------------------------------------------------------------ per-employee settings
alter table employees add column if not exists week_offs smallint[];                       -- weekdays off, 0 = Sunday .. 6 = Saturday; null = org default
alter table employees add column if not exists screenshots_enabled boolean;                -- null = follow the organisation, false = never capture this person
alter table employees add column if not exists screenshot_interval_minutes integer
  check (screenshot_interval_minutes is null or screenshot_interval_minutes between 1 and 120);
alter table employees add column if not exists productivity_target integer
  check (productivity_target is null or productivity_target between 1 and 100);            -- goal line on charts; null = org default

alter table timesheet_entries add column if not exists project text;

-- ------------------------------------------------------------------ org settings (inserted only if missing)
insert into system_config (config_key, config_value, description) values
  ('weekoff_days',                '[0]',  'JSON array of weekly-off weekdays for everyone (0 = Sunday .. 6 = Saturday). Per-employee override: employees.week_offs.'),
  ('saturday_shift_hours',        '7',    'Expected hours on a working Saturday (other days use the shift length, 9 h by default).'),
  ('leave_excluded_from_attendance', 'true', 'true = approved leave days are removed from the attendance % denominator; false = they count as working days.'),
  ('productivity_target',         '75',   'Default productivity goal (%) drawn on charts. Per-employee override: employees.productivity_target.'),
  ('wellness_overwork_pct',       '110',  'Wellness: average online hours above this % of the shift (last 14 days) = OVERWORKED.'),
  ('wellness_overtime_days',      '3',    'Wellness: this many days with overtime above wellness_overtime_hours = OVERWORKED.'),
  ('wellness_overtime_hours',     '2',    'Wellness: overtime hours per day that count towards wellness_overtime_days.'),
  ('wellness_under_pct',          '60',   'Wellness: average online hours below this % of the shift = UNDERUTILIZED.'),
  ('wellness_weekend_days',       '3',    'Wellness: worked week-off days within 14 days that count as frequent weekend work (BURNOUT RISK).')
on conflict (config_key) do nothing;

-- ------------------------------------------------------------------ devices
create table if not exists devices (
  id            uuid primary key default gen_random_uuid(),
  employee_id   uuid not null references employees(id) on delete cascade,
  machine       text not null,
  os            text,
  agent_version text,
  ip            text,
  first_seen    timestamptz not null default now(),
  last_seen     timestamptz not null default now(),
  unique (employee_id, machine)
);
create index if not exists idx_devices_employee on devices (employee_id, last_seen desc);
alter table devices enable row level security;

create or replace function agent_register_device(p_token text, p_machine text, p_os text default null, p_version text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare emp uuid := agent_employee(p_token); ip text;
begin
  if emp is null then return jsonb_build_object('error', 'unauthorized'); end if;
  if coalesce(trim(p_machine), '') = '' then return jsonb_build_object('error', 'machine_required'); end if;
  begin
    ip := nullif(trim(split_part(coalesce((current_setting('request.headers', true))::json ->> 'x-forwarded-for', ''), ',', 1)), '');
  exception when others then ip := null;
  end;
  insert into devices (employee_id, machine, os, agent_version, ip)
    values (emp, left(p_machine, 120), left(p_os, 120), left(p_version, 40), left(ip, 64))
  on conflict (employee_id, machine) do update
    set os = coalesce(excluded.os, devices.os), agent_version = coalesce(excluded.agent_version, devices.agent_version),
        ip = coalesce(excluded.ip, devices.ip), last_seen = now();
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------------ manager notes + RLS
-- The portal reads and writes through the service role and checks the mapping in code. These policies protect the table
-- for any client that connects with a user JWT (sub = the manager's employees.id): mapped employees only, admins all.
create or replace function jwt_employee_id() returns uuid
language sql stable as $$
  select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub')), '')::uuid
$$;

create or replace function can_manage_employee(p_manager uuid, p_employee uuid) returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select p_manager is not null and exists (
    select 1 from employees e
     where e.id = p_employee
       and (e.manager_id = p_manager
            or exists (select 1 from employees a where a.id = p_manager and a.is_manager and a.is_admin)))
$$;

create or replace function is_admin_user(p_user uuid) returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select p_user is not null and exists (select 1 from employees a where a.id = p_user and a.is_manager and a.is_admin)
$$;

create table if not exists manager_notes (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  author_id   uuid references employees(id) on delete set null,
  kind        text not null default 'note' check (kind in ('note', 'feedback')),
  body        text not null check (char_length(body) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index if not exists idx_manager_notes_employee on manager_notes (employee_id, created_at desc);
alter table manager_notes enable row level security;

do $$
begin
  drop policy if exists manager_notes_select on manager_notes;
  drop policy if exists manager_notes_insert on manager_notes;
  drop policy if exists manager_notes_delete on manager_notes;
  create policy manager_notes_select on manager_notes for select
    using (can_manage_employee(jwt_employee_id(), employee_id));
  create policy manager_notes_insert on manager_notes for insert
    with check (author_id = jwt_employee_id() and can_manage_employee(jwt_employee_id(), employee_id));
  create policy manager_notes_delete on manager_notes for delete
    using (can_manage_employee(jwt_employee_id(), employee_id)
           and (author_id = jwt_employee_id() or is_admin_user(jwt_employee_id())));
end $$;

-- ------------------------------------------------------------------ per-employee screenshot overrides for the agent
create or replace function agent_config_payload(p_employee uuid) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'rules', coalesce((select jsonb_agg(jsonb_build_object('type', rule_type, 'pattern', pattern, 'category', category)) from app_category_rules), '[]'::jsonb),
    'config', coalesce((select jsonb_object_agg(config_key, config_value) from system_config), '{}'::jsonb)
      || coalesce((select case when e.screenshots_enabled is false then jsonb_build_object('screenshots_enabled', 'false') else '{}'::jsonb end
                          || case when e.screenshot_interval_minutes is not null then jsonb_build_object('screenshot_interval_minutes', e.screenshot_interval_minutes::text) else '{}'::jsonb end
                     from employees e where e.id = p_employee), '{}'::jsonb),
    'consent', jsonb_build_object(
      'version', coalesce((select config_value from system_config where config_key = 'monitoring_policy_version'), '1'),
      'accepted', has_current_consent(p_employee)),
    'shift', (select jsonb_build_object('start', shift_start, 'end', shift_end) from employees where id = p_employee)
  );
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function agent_register_device(text, text, text, text) from anon;
    grant execute on function agent_register_device(text, text, text, text) to anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function jwt_employee_id() to authenticated;
    grant execute on function can_manage_employee(uuid, uuid) to authenticated;
    grant execute on function is_admin_user(uuid) to authenticated;
  end if;
end $$;
