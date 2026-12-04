-- Slice L2.12, security review L2: a per-person limit on report downloads.
--
-- The service report and the accountant pack are built on request (src/server/reports/), which
-- reads a month or a year of rows. Each build first records an attempt here, and is refused when
-- the person already made 5 in the last minute or 30 in the last hour, in any company.
--
-- 1. private.report_download_attempts: who and when; nothing else (no file, no company data).
--    Private schema, no grants: only the definer function below reads or writes it.
-- 2. private.report_download_allowed(p_organisation_id): for the signed-in member of that company
--    only (the secret key or no user is refused), one advisory lock per person so two requests
--    can't both take the last place. Records the attempt when allowed; keeps a day of rows.
-- 3. public.report_download_allowed: the invoker wrapper the server calls as the person.

create table private.report_download_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  at timestamptz not null default now()
);
create index report_download_attempts_user_at_idx
  on private.report_download_attempts (user_id, at);
revoke all on table private.report_download_attempts from public, anon, authenticated, service_role;

create function private.report_download_allowed(p_organisation_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null
     or p_organisation_id is null
     or not (p_organisation_id in (select private.user_org_ids())) then
    raise exception 'not a member of this company' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('report_download:' || v_uid::text, 0));
  if (
    select count(*) from private.report_download_attempts a
    where a.user_id = v_uid and a.at > now() - interval '1 minute'
  ) >= 5
  or (
    select count(*) from private.report_download_attempts a
    where a.user_id = v_uid and a.at > now() - interval '1 hour'
  ) >= 30 then
    return false;
  end if;
  insert into private.report_download_attempts (user_id) values (v_uid);
  delete from private.report_download_attempts a
  where a.user_id = v_uid and a.at < now() - interval '1 day';
  return true;
end;
$$;

revoke all on function private.report_download_allowed(uuid) from public, anon, service_role;
grant execute on function private.report_download_allowed(uuid) to authenticated;

create function public.report_download_allowed(p_organisation_id uuid)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.report_download_allowed(p_organisation_id)
$$;

revoke all on function public.report_download_allowed(uuid) from public, anon, service_role;
grant execute on function public.report_download_allowed(uuid) to authenticated;
