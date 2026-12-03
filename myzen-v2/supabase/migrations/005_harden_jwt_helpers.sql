-- 005: harden helper RPCs from migration 004.
-- Revoke EXECUTE on can_manage_employee and is_admin_user from anon/PUBLIC.
-- Keep authenticated (and service_role) so RLS policies still work for signed-in JWTs.
-- Set a fixed search_path on jwt_employee_id (advisor: function_search_path_mutable).
-- The portal itself uses the service role and does not call these RPCs.

revoke all on function public.can_manage_employee(uuid, uuid) from public, anon;
revoke all on function public.is_admin_user(uuid) from public, anon;
grant execute on function public.can_manage_employee(uuid, uuid) to authenticated, service_role;
grant execute on function public.is_admin_user(uuid) to authenticated, service_role;

create or replace function public.jwt_employee_id() returns uuid
language sql stable
set search_path = public, pg_temp
as $$
  select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub')), '')::uuid
$$;
