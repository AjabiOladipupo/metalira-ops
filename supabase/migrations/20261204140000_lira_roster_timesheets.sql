-- Slice L2.7: Lira's timesheet fill-and-approve card (owner's answers, 3 Dec 2026; docs/LIRA.md
-- "Timesheet fill-and-approve").
--
-- The card skips days in a posted pay period (private.timesheet_period_posted: the period of an
-- approved or released regular payroll run). That hook is private and reads payroll_runs, which
-- ops_manager can't read under RLS. public.lira_timesheet_posted_days(org, from, to) returns the
-- dates in the range that the hook says are posted, and nothing else: no run, amount or worker.
--
-- Who: owner, admin, hr and ops_manager of the company (the roles that read every timesheet day
-- on the screen); anyone else gets 42501. At most 62 days (the screen's own read limit, 22023).
-- Nothing is written, so nothing is audited. No new table, so no new isolation entry.
--
-- Every write the card makes goes through the functions the Timesheets screen already uses
-- (add_timesheet_correction, approve_timesheet_line), which check the caller again.

create function private.lira_timesheet_posted_days(p_organisation_id uuid, p_from date, p_to date)
returns setof date
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
    raise exception 'Your role can''t see timesheets.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose a range of 62 days or fewer.' using errcode = '22023';
  end if;
  return query
    select g.day::date
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as g (day)
    where private.timesheet_period_posted(p_organisation_id, g.day::date)
    order by 1;
end;
$$;

comment on function private.lira_timesheet_posted_days(uuid, date, date) is
  'Slice L2.7: the dates from p_from to p_to (62 days at most) in a posted pay period (private.timesheet_period_posted). Dates only. Owner, admin, hr and ops_manager.';

revoke all on function private.lira_timesheet_posted_days(uuid, date, date) from public, anon;
grant execute on function private.lira_timesheet_posted_days(uuid, date, date) to authenticated;

create function public.lira_timesheet_posted_days(p_organisation_id uuid, p_from date, p_to date)
returns setof date
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.lira_timesheet_posted_days(p_organisation_id, p_from, p_to)
$$;

revoke all on function public.lira_timesheet_posted_days(uuid, date, date) from public, anon;
grant execute on function public.lira_timesheet_posted_days(uuid, date, date) to authenticated;
