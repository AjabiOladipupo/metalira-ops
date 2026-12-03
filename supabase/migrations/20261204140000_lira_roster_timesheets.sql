-- Slice L2.7: Lira's timesheet fill-and-approve card (owner's answers, 3 Dec 2026; docs/LIRA.md
-- "Timesheet fill-and-approve").
--
-- The card skips days in a posted pay period (private.timesheet_period_posted: the period of an
-- approved or released regular payroll run). That hook is private and reads payroll_runs, which
-- ops_manager can't read under RLS. public.lira_timesheet_posted_days(org, from, to) returns the
-- dates in the range that the hook says are posted, and nothing else: no run, amount or worker.
--
-- Who: owner, admin, hr and ops_manager of the company (the roles that read every timesheet day
-- on the screen), and a line manager of any role (the adjust-day card, owner's decision of
-- 3 Dec 2026: line managers adjust their reportees' days); anyone else gets 42501. At most 62 days (the screen's own read limit, 22023).
-- Nothing is written, so nothing is audited. No new table, so no new isolation entry.
--
-- Every write the cards make goes through public.lira_fill_approve_day (below, one day per
-- transaction), which runs the functions the Timesheets screen already uses
-- (add_timesheet_correction, approve_timesheet_line), so they check the caller again.

create function private.lira_timesheet_posted_days(p_organisation_id uuid, p_from date, p_to date)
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
    where private.timesheet_period_posted(p_organisation_id, g.day::date)
    order by 1;
end;
$$;

comment on function private.lira_timesheet_posted_days(uuid, date, date) is
  'Slice L2.7: the dates from p_from to p_to (62 days at most) in a posted pay period (private.timesheet_period_posted). Dates only. Owner, admin, hr, ops_manager and line managers.';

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

-- ---------------------------------------------------------------------------
-- One day of the card, in one transaction (money and security review of PR #129, 3 Dec 2026)
-- ---------------------------------------------------------------------------
--
-- public.lira_fill_approve_day(org, line, kind, minutes, pinned, reason, approve_reason) does one
-- day of a Lira card. Kinds:
-- - 'fill' (the fill-and-approve card): the screen's own correction
--   (private.add_timesheet_correction, a set_minutes row to the rostered minutes with 0 overtime,
--   reason and actor: rule 4), then the screen's own approval (private.approve_timesheet_line);
-- - 'clean' (the fill-and-approve card): the approval only;
-- - 'adjust' and 'adjust_approve' (the adjust-day card, owner's decision of 3 Dec 2026: a
--   no-show or other day the person names, set to its rostered minutes with 0 overtime and the
--   person's own reason): the correction, and the approval only for 'adjust_approve'.
-- One call is one transaction: when any step refuses, nothing of that day is saved.
--
-- First the person must be allowed the day. For an approval (fill, clean, adjust_approve):
-- private.timesheet_assert_decider (never their own day, MLTA1; a line manager only their
-- reportees). For 'adjust': the correction's own rule (never their own day, MLTS1; owner, admin
-- and ops_manager any day, anyone else only their reportees). Then, before it writes, under the worker's timesheet lock and after the day is rebuilt from its
-- punches (private.timesheet_fresh_line, as the approval does), it checks:
-- - the pay period isn't posted (private.timesheet_period_posted), MLTF2;
-- - the day is exactly what the card showed: status, rostered, worked and overtime minutes, the
--   flags, the review mark, both punch ids, the shift assignment and the post, from p_pinned. An offline punch that synced after
--   Confirm, or any other change, refuses the day (MLTF1), so its overtime is never lost;
-- - 'fill' and the adjust kinds set the rostered minutes, on a rostered day with no overtime;
--   'fill' and 'clean' never on a day with no clock-in (a no-show, owner's decision of
--   3 Dec 2026), MLTF3;
--   'clean' sets nothing and p_minutes is the day's own worked minutes (MLTF3);
-- - 'fill' and 'clean' take pending days only; the adjust kinds pending or disputed days.
-- The screen's functions then check the person again (role, reportees, own day, decided,
-- running, reason), as on the screen. Audit rows come from the same triggers, with the request's
-- channel ('lira' for the card).
--
-- Who: 'fill' and 'clean', owner, hr and ops_manager (the card's roles, owner's answer 4); the
-- adjust kinds, whoever may correct a day on the screen (owner, admin, ops_manager, a line
-- manager of any role). Anyone else gets 42501.
-- Returns {line_id, worker_id, work_date, kind, filled, approved, worked_minutes, ot_minutes,
-- work_unit_id, billable}.

create function private.lira_fill_approve_day(
  p_organisation_id uuid,
  p_line_id uuid,
  p_kind text,
  p_minutes integer,
  p_pinned jsonb,
  p_reason text,
  p_approve_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_line public.timesheet_lines;
  v_worker uuid;
  v_pinned_exceptions text[];
  v_exceptions text[];
  v_approval jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null or p_kind is null then
    raise exception 'Sign in to change timesheets.' using errcode = '42501';
  end if;
  if p_kind in ('fill', 'clean') then
    if not private.has_role(p_organisation_id, array['owner', 'hr', 'ops_manager']) then
      raise exception 'Your role can''t fill and approve timesheets.' using errcode = '42501';
    end if;
  elsif not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;
  if p_line_id is null or p_kind not in ('fill', 'clean', 'adjust', 'adjust_approve')
    or p_minutes is null or p_minutes not between 0 and 1440
    or p_pinned is null or jsonb_typeof(p_pinned) <> 'object'
    or jsonb_typeof(p_pinned -> 'status') is distinct from 'string'
    or jsonb_typeof(p_pinned -> 'scheduled_minutes') is distinct from 'number'
    or jsonb_typeof(p_pinned -> 'worked_minutes') is distinct from 'number'
    or jsonb_typeof(p_pinned -> 'ot_minutes') is distinct from 'number'
    or jsonb_typeof(p_pinned -> 'needs_review') is distinct from 'boolean'
    or jsonb_typeof(p_pinned -> 'exceptions') is distinct from 'array'
    or coalesce(jsonb_typeof(p_pinned -> 'in_punch_id'), 'missing') not in ('string', 'null')
    or coalesce(jsonb_typeof(p_pinned -> 'out_punch_id'), 'missing') not in ('string', 'null')
    or coalesce(jsonb_typeof(p_pinned -> 'shift_assignment_id'), 'missing')
      not in ('string', 'null')
    or coalesce(jsonb_typeof(p_pinned -> 'post_id'), 'missing') not in ('string', 'null') then
    raise exception 'That timesheet day can''t be filled this way.' using errcode = '22023';
  end if;

  select l.worker_id into v_worker
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if not found then
    raise exception 'That timesheet day wasn''t found.' using errcode = 'P0002';
  end if;
  -- Never the person's own day, and only days they may decide or correct (as the screen), before
  -- anything about the day is said or rebuilt.
  if p_kind = 'adjust' then
    if v_worker in (select private.my_worker_ids()) then
      raise exception 'You can''t correct your own timesheet.' using errcode = 'MLTS1';
    end if;
    if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
      and v_worker not in (select private.my_reportee_ids()) then
      raise exception 'You can correct only the timesheets of people who report to you.'
        using errcode = '42501';
    end if;
  else
    perform private.timesheet_assert_decider(p_organisation_id, v_worker);
  end if;
  -- The refresh's lock for this worker: a punch syncing now waits for this day, or this day
  -- waits for it and then sees it.
  perform private.timesheet_lock(p_organisation_id, array[v_worker]);
  v_line := private.timesheet_fresh_line(p_organisation_id, p_line_id);

  if private.timesheet_period_posted(p_organisation_id, v_line.work_date) then
    raise exception 'This day is in a posted pay period. It can''t be filled or approved.'
      using errcode = 'MLTF2';
  end if;

  select coalesce(array_agg(e order by e), '{}'::text[]) into v_pinned_exceptions
  from jsonb_array_elements_text(p_pinned -> 'exceptions') as j (e);
  select coalesce(array_agg(e order by e), '{}'::text[]) into v_exceptions
  from unnest(v_line.exceptions) as u (e);
  if v_line.status is distinct from (p_pinned ->> 'status')
    or v_line.scheduled_minutes is distinct from (p_pinned ->> 'scheduled_minutes')::numeric
    or v_line.worked_minutes is distinct from (p_pinned ->> 'worked_minutes')::numeric
    or v_line.ot_minutes is distinct from (p_pinned ->> 'ot_minutes')::numeric
    or v_line.needs_review is distinct from (p_pinned ->> 'needs_review')::boolean
    or v_exceptions is distinct from v_pinned_exceptions
    or v_line.in_punch_id::text is distinct from (p_pinned ->> 'in_punch_id')
    or v_line.out_punch_id::text is distinct from (p_pinned ->> 'out_punch_id')
    or v_line.shift_assignment_id::text is distinct from (p_pinned ->> 'shift_assignment_id')
    or v_line.post_id::text is distinct from (p_pinned ->> 'post_id') then
    raise exception 'This day changed since the card was made. Ask Lira again.'
      using errcode = 'MLTF1';
  end if;
  if v_line.status <> 'pending'
    and not (p_kind in ('adjust', 'adjust_approve') and v_line.status = 'disputed') then
    raise exception 'This day changed since the card was made. Ask Lira again.'
      using errcode = 'MLTF1';
  end if;

  -- No clock-in is a no-show (owner, 3 Dec 2026): the bulk card never fills or approves it;
  -- only the adjust-day card does, for one day the person names.
  if p_kind in ('fill', 'clean') and v_line.in_punch_id is null then
    raise exception 'A day with no clock-in is a no-show. Ask Lira to adjust that one day.'
      using errcode = 'MLTF3';
  end if;

  if p_kind in ('fill', 'adjust', 'adjust_approve') then
    -- Up to the rostered minutes, never past them, and never on a day with overtime.
    if v_line.shift_assignment_id is null or p_minutes <> v_line.scheduled_minutes
      or p_minutes < 1 or v_line.ot_minutes <> 0 then
      raise exception 'A day is filled only to its rostered minutes, with no overtime.'
        using errcode = 'MLTF3';
    end if;
    perform private.add_timesheet_correction(
      p_organisation_id, p_line_id, 'set_minutes', null, p_minutes, 0, null, p_reason
    );
  elsif p_minutes <> v_line.worked_minutes then
    raise exception 'A clean day is approved as it is.' using errcode = 'MLTF3';
  end if;

  if p_kind <> 'adjust' then
    v_approval := private.approve_timesheet_line(p_organisation_id, p_line_id, p_approve_reason);
  else
    select jsonb_build_object('worked_minutes', l.worked_minutes, 'ot_minutes', l.ot_minutes)
    into v_approval
    from public.timesheet_lines l
    where l.organisation_id = p_organisation_id and l.id = p_line_id;
  end if;
  return jsonb_build_object(
    'line_id', v_line.id,
    'worker_id', v_line.worker_id,
    'work_date', v_line.work_date,
    'kind', p_kind,
    'filled', p_kind <> 'clean',
    'approved', p_kind <> 'adjust',
    'worked_minutes', v_approval -> 'worked_minutes',
    'ot_minutes', v_approval -> 'ot_minutes',
    'work_unit_id', v_approval -> 'work_unit_id',
    'billable', v_approval -> 'billable'
  );
end;
$$;

comment on function private.lira_fill_approve_day(uuid, uuid, text, integer, jsonb, text, text) is
  'Slice L2.7 review: one day of a Lira timesheet card (fill, clean, adjust, adjust_approve) in one transaction. Refuses a posted day (MLTF2) or a day that changed since the card (MLTF1), then runs the screen''s own correction and approval as the person.';

revoke all on function private.lira_fill_approve_day(uuid, uuid, text, integer, jsonb, text, text)
  from public, anon;
grant execute on function private.lira_fill_approve_day(uuid, uuid, text, integer, jsonb, text, text)
  to authenticated;

create function public.lira_fill_approve_day(
  p_organisation_id uuid,
  p_line_id uuid,
  p_kind text,
  p_minutes integer,
  p_pinned jsonb,
  p_reason text,
  p_approve_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_fill_approve_day(
    p_organisation_id, p_line_id, p_kind, p_minutes, p_pinned, p_reason, p_approve_reason
  )
$$;

revoke all on function public.lira_fill_approve_day(uuid, uuid, text, integer, jsonb, text, text)
  from public, anon;
grant execute on function public.lira_fill_approve_day(uuid, uuid, text, integer, jsonb, text, text)
  to authenticated;
