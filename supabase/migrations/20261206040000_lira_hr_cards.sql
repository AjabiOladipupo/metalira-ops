-- Slice L2.15 (docs/LIRA.md "L2.15 HR cards" and "What L2.15 built"): Lira's strictly clean
-- timesheet days and query drafts. Owner decisions 44 and 45 (3 Dec 2026).
--
-- 1. The strict clean test (decision 44: "no flags at all"), the SQL twin of
--    isStrictlyCleanLine (src/lib/timesheets/approval.ts). A day passes only when:
--      - it is pending and not marked for a time check (needs_review false);
--      - it is on a rostered shift that has finished (timesheet_line_running false);
--      - it has a clock-in and a clock-out, both made on the worker's own phone (never a crew
--        clock-in by a supervisor: owner's answer 1, 3 Dec 2026) and both inside the geofence;
--      - it has no overtime minutes and its exceptions list is empty. That rules out every flag,
--        `supervisor`, `corrected`, `near`, `no_location`, `no_selfie` and the device-time flags
--        `clock_drift`, `delayed`, `late_sync` and `time_unverified` included.
--    Stricter than the screen's "Approve N clean" (private.timesheet_line_is_clean, unchanged),
--    which sets `supervisor`, and `no_location` and `no_selfie` on supervisor punches, aside.
--
-- 2. approve_clean_timesheet_lines gains p_strict (default false, so the screen's calls are
--    unchanged). With it, each day is checked again with the strict test as it is decided, under
--    the worker's timesheet lock and after the refresh, and a day that changed since Lira's card
--    (a flag, a punch, a correction) is skipped with the code `changed`. A day in a posted pay
--    period is skipped with `posted` (the pay-period lock would otherwise refuse the whole call).
--    Started from the latest definition (20261201300000_line_manager_any_role.sql); the 3-argument
--    function is replaced (dropped and made again with the new argument), so every existing call
--    keeps working through the default. The audit row gets `strict: true` only on a strict call.
--    public.lira_timesheet_review_days gives the dates in a period whose regular run is in review,
--    so the card can say the run needs recalculating (review L4; those days are still approved).
--
-- 3. public.lira_query_draft_facts: the attendance facts behind a query draft Lira prepares
--    (decision 45, owner's answer 3: "Only HR and the owner may ask Lira to draft one. Line
--    managers ask HR."). Owner and HR packs only (a super admin holds the HR pack); everyone
--    else, line managers included, is refused (42501). Dates and site names of the employee's
--    late days (lateness) or no-show days (absence without leave), pending or approved, and the
--    employee's first name: never a location, a phone number, an email or a personal number.
--    Lira never raises the query: the person opens the New query form prefilled, edits it and
--    sends it themselves (queries.raise stays agent false).
--
-- Error codes: 42501 the role, the session or the area; 22023 a bad kind or range; P0002 the
-- employee wasn't found; MLQY3 the employee has left; MLQY4 the caller's own worker record.

-- ---------------------------------------------------------------------------------------------
-- 1. The strict clean test
-- ---------------------------------------------------------------------------------------------

create function private.timesheet_line_is_strictly_clean(
  p_status text,
  p_exceptions text[],
  p_needs_review boolean,
  p_has_shift boolean,
  p_running boolean,
  p_ot_minutes integer,
  p_in_source text,
  p_in_geofence text,
  p_out_source text,
  p_out_geofence text
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_status = 'pending', false)
    and not coalesce(p_needs_review, true)
    and coalesce(p_has_shift, false)
    and not coalesce(p_running, true)
    and coalesce(p_ot_minutes, 1) = 0
    and cardinality(coalesce(p_exceptions, '{}'::text[])) = 0
    and coalesce(p_in_source = 'self', false)
    and coalesce(p_out_source = 'self', false)
    and coalesce(p_in_geofence = 'inside', false)
    and coalesce(p_out_geofence = 'inside', false)
$$;

comment on function private.timesheet_line_is_strictly_clean(
  text, text[], boolean, boolean, boolean, integer, text, text, text, text
) is
  'Slice L2.15 (owner decision 44): a day with no flag at all. The twin of isStrictlyCleanLine '
  'in src/lib/timesheets/approval.ts; tests/rls/lira-hr-cards.test.ts checks they agree.';

-- The line's own values, read as the definer: its punches' sources and geofence results.
create function private.timesheet_line_strictly_clean(p_organisation_id uuid, p_line_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select private.timesheet_line_is_strictly_clean(
      l.status, l.exceptions, l.needs_review, l.shift_assignment_id is not null,
      private.timesheet_line_running(l.organisation_id, l.id), l.ot_minutes,
      pin.source, pin.geofence_result, pout.source, pout.geofence_result
    )
    from public.timesheet_lines l
    left join public.punches pin on pin.organisation_id = l.organisation_id and pin.id = l.in_punch_id
    left join public.punches pout on pout.organisation_id = l.organisation_id and pout.id = l.out_punch_id
    where l.organisation_id = p_organisation_id and l.id = p_line_id
  ), false)
$$;

revoke all on function private.timesheet_line_is_strictly_clean(
  text, text[], boolean, boolean, boolean, integer, text, text, text, text
) from public, anon, authenticated;
revoke all on function private.timesheet_line_strictly_clean(uuid, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. approve_clean_timesheet_lines with p_strict
-- ---------------------------------------------------------------------------------------------

drop function public.approve_clean_timesheet_lines(uuid, uuid[], boolean);
drop function private.approve_clean_timesheet_lines(uuid, uuid[], boolean);

-- Was 20261201300000_line_manager_any_role.sql. New: p_strict, and with it the `posted` and
-- `changed` skips and the audit row's `strict` (strict calls only; the screen's row is unchanged).
create function private.approve_clean_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_dry_run boolean,
  p_strict boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_all_reader boolean;
  v_strict boolean := coalesce(p_strict, false);
  v_ids uuid[];
  v_workers uuid[];
  v_from date;
  v_to date;
  v_row record;
  v_line public.timesheet_lines;
  v_code text;
  v_result jsonb;
  v_approved jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
  v_out jsonb;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to decide timesheets.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t decide timesheets.' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct u.id), '{}'::uuid[]) into v_ids
  from unnest(coalesce(p_line_ids, '{}'::uuid[])) as u (id)
  where u.id is not null;
  if cardinality(v_ids) = 0 or cardinality(v_ids) > 500 then
    raise exception 'Choose from 1 to 500 days.' using errcode = '22023';
  end if;
  v_all_reader := private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']);

  -- Only the days the caller may decide are locked and refreshed (security review L1), so a line
  -- manager can't refresh or lock other people's days by listing them.
  select coalesce(array_agg(distinct l.worker_id), '{}'::uuid[]), min(l.work_date), max(l.work_date)
  into v_workers, v_from, v_to
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = any (v_ids)
    and private.timesheet_can_decide(p_organisation_id, l.worker_id);
  if v_to - v_from > 62 then
    raise exception 'Choose days within 62 days of each other.' using errcode = '22023';
  end if;

  begin
    if cardinality(v_workers) > 0 then
      perform private.timesheet_lock(p_organisation_id, v_workers);
      perform private.timesheet_refresh(p_organisation_id, v_from, v_to, v_workers);
    end if;

    for v_row in
      select u.id as line_id, l.id as found_id, l.worker_id,
        nullif(btrim(concat_ws(' ', w.first_name, w.last_name)), '') as worker_name,
        l.work_date
      from unnest(v_ids) as u (id)
      left join public.timesheet_lines l
        on l.organisation_id = p_organisation_id and l.id = u.id
      left join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
      order by l.work_date nulls last, worker_name, u.id
    loop
      -- A line the caller may not read is "not found", with no name.
      if v_row.found_id is null or not (
        v_all_reader
        or v_row.worker_id in (select private.my_reportee_ids())
        or v_row.worker_id in (select private.my_worker_ids())
      ) then
        v_refused := v_refused || jsonb_build_object('line_id', v_row.line_id, 'code', 'not_found');
        continue;
      end if;
      select l.* into v_line
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = v_row.line_id
      for update;
      v_code := case
        when v_line.worker_id in (select private.my_worker_ids()) then 'own'
        when not private.timesheet_can_decide(p_organisation_id, v_line.worker_id) then 'not_yours'
        when v_line.status in ('approved', 'rejected') then 'decided'
        when v_line.status = 'disputed' then 'disputed'
        when private.timesheet_line_running(p_organisation_id, v_line.id) then 'running'
        when v_line.needs_review then 'needs_review'
        -- Lira's strictly clean card (L2.15): a day in a posted pay period is skipped, never an
        -- error for the whole card, and a day that is no longer strictly clean is skipped.
        when v_strict and private.timesheet_period_posted(p_organisation_id, v_line.work_date)
          then 'posted'
        when v_strict and not private.timesheet_line_strictly_clean(p_organisation_id, v_line.id)
          then 'changed'
        when not private.timesheet_line_clean(p_organisation_id, v_line.id) then 'flagged'
      end;
      if v_code is not null then
        v_refused := v_refused || jsonb_build_object(
          'line_id', v_line.id, 'code', v_code, 'worker_name', v_row.worker_name,
          'work_date', v_line.work_date, 'exceptions', to_jsonb(v_line.exceptions)
        );
        continue;
      end if;
      v_result := private.timesheet_approve_one(v_line, null, v_uid);
      v_approved := v_approved || jsonb_build_object(
        'line_id', v_line.id, 'worker_name', v_row.worker_name, 'work_date', v_line.work_date,
        'worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes,
        'work_unit_id', v_result -> 'work_unit_id', 'billable', v_result -> 'billable'
      );
    end loop;

    if not coalesce(p_dry_run, false) and jsonb_array_length(v_approved) > 0 then
      perform private.log_audit_impl(
        p_organisation_id, 'timesheet.clean_approved', 'timesheet_lines', null, null,
        jsonb_build_object(
          'approved', jsonb_array_length(v_approved), 'refused', jsonb_array_length(v_refused),
          'from', v_from, 'to', v_to
        )
        -- `strict` only on Lira's strictly clean card: the screen's row stays as it was.
        || case when v_strict then jsonb_build_object('strict', true) else '{}'::jsonb end,
        null
      );
    end if;
    v_out := jsonb_build_object(
      'dry_run', coalesce(p_dry_run, false), 'approved', v_approved, 'refused', v_refused
    );
    if coalesce(p_dry_run, false) then
      -- The preview: undo every write in this block (variables keep their values).
      raise exception 'preview' using errcode = 'MLTAP';
    end if;
  exception when sqlstate 'MLTAP' then
    null;
  end;
  return v_out;
end;
$$;

revoke all on function private.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean)
  from public, anon;
grant execute on function private.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean)
  to authenticated;

create function public.approve_clean_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_dry_run boolean default false,
  p_strict boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.approve_clean_timesheet_lines(p_organisation_id, p_line_ids, p_dry_run, p_strict) $$;

revoke all on function public.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean)
  from public, anon;
grant execute on function public.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean)
  to authenticated;

comment on function public.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean) is
  'Approve N clean (slice 4.3). With p_strict (Lira''s card, slice L2.15) only strictly clean '
  'days, each checked again here; a day that changed is skipped (changed), as is a day in a '
  'posted pay period (posted).';

-- The dates from p_from to p_to in a period whose regular run is in review (review L4). The
-- strictly clean card still approves those days, as the screen does, and adds a row saying the
-- run needs recalculating. Dates only; the same callers as lira_timesheet_posted_days.
create function private.lira_timesheet_review_days(p_organisation_id uuid, p_from date, p_to date)
returns setof date
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not (
      private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager'])
      or private.is_line_manager_in(p_organisation_id)
    ) then
    raise exception 'Your role can''t see timesheets.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose a range of 62 days or fewer.' using errcode = '22023';
  end if;
  return query
    select g.day::date
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as g (day)
    where exists (
      select 1
      from public.payroll_runs r
      where r.organisation_id = p_organisation_id
        and r.kind = 'regular'
        and r.status = 'review'
        and g.day::date between r.period_start and r.period_end
    )
    order by 1;
end;
$$;

comment on function private.lira_timesheet_review_days(uuid, date, date) is
  'Slice L2.15 (review L4): the dates from p_from to p_to (62 days at most) in a period whose '
  'regular payroll run is in review. Dates only. Owner, admin, hr, ops_manager and line managers.';

revoke all on function private.lira_timesheet_review_days(uuid, date, date) from public, anon;
grant execute on function private.lira_timesheet_review_days(uuid, date, date) to authenticated;

create function public.lira_timesheet_review_days(p_organisation_id uuid, p_from date, p_to date)
returns setof date
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.lira_timesheet_review_days(p_organisation_id, p_from, p_to)
$$;

revoke all on function public.lira_timesheet_review_days(uuid, date, date) from public, anon;
grant execute on function public.lira_timesheet_review_days(uuid, date, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. The facts behind a query draft (owner and HR only)
-- ---------------------------------------------------------------------------------------------

create function private.lira_query_draft_facts(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_kind text,
  p_from date,
  p_to date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_status public.worker_status;
  v_first text;
  v_flag text;
  v_days jsonb;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in again to do this.' using errcode = '42501';
  end if;
  -- Decision 45: owner and HR only (a super admin holds the HR pack). Line managers ask HR.
  if not private.has_role(p_organisation_id, array['owner', 'hr']) then
    raise exception 'Only an owner or HR can ask Lira to draft a query.' using errcode = '42501';
  end if;
  -- Queries are People's; the facts come from Timesheets (CR.4).
  perform private.assert_area_visible(p_organisation_id, 'people');
  perform private.assert_area_visible(p_organisation_id, 'timesheets');
  v_flag := case p_kind when 'lateness' then 'late' when 'absence_without_leave' then 'no_show' end;
  if v_flag is null then
    raise exception 'Lira drafts lateness and absence queries only.' using errcode = '22023';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 62 then
    raise exception 'Choose up to 62 days.' using errcode = '22023';
  end if;
  select w.status, w.first_name into v_status, v_first
  from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  if v_status is null then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  if private.staff_query_is_self(p_organisation_id, p_worker_id) then
    raise exception 'You can''t raise a query about yourself.' using errcode = 'MLQY4';
  end if;
  if v_status = 'ended' then
    raise exception 'This employee has left.' using errcode = 'MLQY3';
  end if;
  -- Pending or approved days only: a disputed day is the worker's word against the record, and
  -- a rejected day doesn't count. Dates and site names only.
  select coalesce(jsonb_agg(jsonb_build_object('work_date', d.work_date, 'site_name', d.site_name)
    order by d.work_date, d.site_name), '[]'::jsonb)
  into v_days
  from (
    select distinct l.work_date, s.name as site_name
    from public.timesheet_lines l
    left join public.sites s on s.organisation_id = l.organisation_id and s.id = l.site_id
    where l.organisation_id = p_organisation_id
      and l.worker_id = p_worker_id
      and l.work_date between p_from and p_to
      and l.status in ('pending', 'approved')
      and v_flag = any (l.exceptions)
    order by l.work_date
    limit 62
  ) d;
  return jsonb_build_object('first_name', v_first, 'days', v_days);
end;
$$;

revoke all on function private.lira_query_draft_facts(uuid, uuid, text, date, date)
  from public, anon;
grant execute on function private.lira_query_draft_facts(uuid, uuid, text, date, date)
  to authenticated;

create function public.lira_query_draft_facts(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_kind text,
  p_from date,
  p_to date
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.lira_query_draft_facts(p_organisation_id, p_worker_id, p_kind, p_from, p_to) $$;

revoke all on function public.lira_query_draft_facts(uuid, uuid, text, date, date)
  from public, anon;
grant execute on function public.lira_query_draft_facts(uuid, uuid, text, date, date)
  to authenticated;

comment on function public.lira_query_draft_facts(uuid, uuid, text, date, date) is
  'Slice L2.15 (decision 45): the dates and sites of an employee''s late or no-show days for a '
  'query draft. Owner and HR only; line managers ask HR. No location, contact or personal number.';
