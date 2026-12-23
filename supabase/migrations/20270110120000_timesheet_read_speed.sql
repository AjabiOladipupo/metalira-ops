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
begin
  -- The Timesheets read.
  v_def := pg_get_functiondef('private.timesheet_review_days(uuid, date, date)'::regprocedure);
  for v_part in
    select * from (values
      ($a$      private.timesheet_can_decide(p_organisation_id, l.worker_id),
      v_reopen and private.timesheet_can_decide(p_organisation_id, l.worker_id)
$a$, $b$      decides.worker_id is not null,
      v_reopen and decides.worker_id is not null
$b$),
      ($a$    left join public.sites si on si.organisation_id = l.organisation_id and si.id = l.site_id
$a$, $b$    -- 20270110120000: asked once for everyone, not once a day.
    left join (
      select private.timesheet_decidable_worker_ids(p_organisation_id) as worker_id
    ) decides on decides.worker_id = l.worker_id
    left join public.sites si on si.organisation_id = l.organisation_id and si.id = l.site_id
$b$)
    ) as t (was, now)
  loop
    if (length(v_def) - length(replace(v_def, v_part.was, ''))) / length(v_part.was) <> 1 then
      raise exception 'private.timesheet_review_days is not the definition expected';
    end if;
    v_def := replace(v_def, v_part.was, v_part.now);
  end loop;
  execute v_def;

  -- My team's days.
  v_def := pg_get_functiondef('private.crew_timesheet_days(uuid)'::regprocedure);
  v_part.was := $a$      and private.timesheet_can_decide(p_organisation_id, l.worker_id)
$a$;
  v_part.now := $b$      -- 20270110120000: asked once for everyone, not once a day.
      and l.worker_id in (select private.timesheet_decidable_worker_ids(p_organisation_id))
$b$;
  if (length(v_def) - length(replace(v_def, v_part.was, ''))) / length(v_part.was) <> 1 then
    raise exception 'private.crew_timesheet_days is not the definition expected';
  end if;
  execute replace(v_def, v_part.was, v_part.now);
end;
$$;
