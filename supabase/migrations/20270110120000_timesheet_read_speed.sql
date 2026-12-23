-- Timesheets open quickly for a big company (docs/PHASE_4.md "Reading a big period"; owner, 23 Dec
-- 2026: "Yes, measure the Timesheets page and fix it").
--
-- private.timesheet_review_days (the Timesheets page, its bulk tools, exports, dashboards and Lira) and
-- private.crew_timesheet_days (a supervisor's My team) asked private.timesheet_can_decide for each day:
-- "may this person decide it?". Each time that checks the session, the role and the person's own
-- records again, about 7 milliseconds a day: 1,100 days took 5 to 8 seconds, and 5,000 never finished.
--
-- 1. private.timesheet_decidable_worker_ids: the same rule for everyone in the company at once. Whose
--    days someone may decide depends on the person, never on the day.
-- 2. The two reads ask it once and look each day up in the answer. Nothing else in them changes: the
--    same rows, columns, order and refusals (tests/rls/timesheet-read-speed.test.ts). Each function's
--    text is checked first, so another version stops the migration.
--
-- timesheet_can_decide stays as it is and still decides every approval, rejection, change and reopening.
-- **Change the two together**; the test compares them for every role.

create function private.timesheet_decidable_worker_ids(p_organisation_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with me as materialized (
    select
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) as every_day,
      private.is_line_manager_in(p_organisation_id) as leads,
      private.has_role(p_organisation_id, array['worker'])
        and private.org_shifts_enabled(p_organisation_id) as has_crew
    where private.session_uid() is not null
  )
  select w.id
  from public.workers w
  cross join me
  where w.organisation_id = p_organisation_id
    and w.id not in (select private.my_identity_worker_ids())
    and (
      me.every_day
      or (me.leads and w.id in (select private.my_reportee_ids()))
      or (me.has_crew and w.id in (select private.my_supervised_crew_ids()))
    )
$$;

revoke all on function private.timesheet_decidable_worker_ids(uuid)
  from public, anon, authenticated, service_role;

comment on function private.timesheet_decidable_worker_ids(uuid) is
  'Everyone whose timesheet days the signed-in person may decide in this company: private.timesheet_can_decide for all of them at once, for reads of many days. Change the two together.';

do $$
declare
  v_def text;
  v_part record;
  -- "Materialized": asked once, however the days are then read.
  v_decides constant text := $c$
  return query
    -- 20270110120000: asked once for everyone, not once a day.
    with decides as materialized (
      select private.timesheet_decidable_worker_ids(p_organisation_id) as worker_id
    )
    select l.id, l.worker_id,
$c$;
begin
  for v_part in
    select * from (values
      (1, 'private.timesheet_review_days(uuid, date, date)', $a$
  return query
    select l.id, l.worker_id,
$a$, v_decides),
      (2, 'private.timesheet_review_days(uuid, date, date)', $a$
      private.timesheet_can_decide(p_organisation_id, l.worker_id),
      v_reopen and private.timesheet_can_decide(p_organisation_id, l.worker_id)
$a$, $b$
      l.worker_id in (select dc.worker_id from decides dc),
      v_reopen and l.worker_id in (select dc.worker_id from decides dc)
$b$),
      (3, 'private.crew_timesheet_days(uuid)', $a$
  return query
    select l.id, l.worker_id,
$a$, v_decides),
      (4, 'private.crew_timesheet_days(uuid)', $a$
      and private.timesheet_can_decide(p_organisation_id, l.worker_id)
$a$, $b$
      and l.worker_id in (select dc.worker_id from decides dc)
$b$)
    ) as t (n, fn, was, now)
    order by t.n
  loop
    v_def := pg_get_functiondef(v_part.fn::regprocedure);
    if (length(v_def) - length(replace(v_def, v_part.was, ''))) / length(v_part.was) <> 1 then
      raise exception '% is not the definition expected', v_part.fn;
    end if;
    execute replace(v_def, v_part.was, v_part.now);
  end loop;
end;
$$;
