-- Slice TS.3: bulk reopen of approved and rejected timesheet days (owner, 12 Dec 2026: "Yes, build
-- and merge"; owner, 12 Dec 2026: "make bulk reopen for rejected days too"; docs/PHASE_4.md "TS.3").
--
-- 1. private.reopen_timesheet_line's body moves, line for line, to private.timesheet_reopen_apply,
--    which takes whether to rebuild the day (p_rebuild). Owner, 12 Dec 2026 ("Yes, close it for
--    single reopen too"): the body also refuses a day whose pay a payroll run holds (MLTA8,
--    private.timesheet_day_pay_held): its pay is released (private.work_day_pay_released), it is
--    a payslip source of a run in review, approved or released, or a final-pay or missed-worker
--    run in review or approved with a payslip for the worker covers its date. private.reopen_timesheet_line keeps its
--    signature, grants and every check (latest definition: 20261127110000_unbilled.sql) and calls
--    it with p_rebuild true, so the single Reopen on screen behaves as before but for MLTA8. Only definer
--    functions call timesheet_reopen_apply.
-- 2. public.bulk_reopen_timesheet_lines(org, lines, reason, dry_run, run_id, pins) reopens up to
--    500 approved or rejected days with one reason, the days the single Reopen takes (owner,
--    12 Dec 2026: rejected days too). Each day goes through timesheet_reopen_apply, the single
--    reopen's own code (role, scope, never one's own day, the reason, MLTA2, MLTA5, MLINB, the
--    decision, the Work Unit cancelled), in its own subtransaction; a day that fails a check is
--    SKIPPED with a code, never an error for the whole run. The reopened days are rebuilt once,
--    together, after the loop (as TS.1 does). On top of the single reopen, bulk also skips:
--      not_decided   a day that is neither approved nor rejected (pending, disputed): the single
--                    reopen refuses it too (MLTA2); bulk names it before trying
--      in_run        its period's regular run is in review (bulk only), or a payroll run holds
--                    the day's pay (MLTA8 above, which the single reopen refuses too: the day is
--                    a payslip source of a run in review, approved or released, of any kind; or
--                    its pay is released, which covers a released final-pay or missed-worker
--                    run's payslip of the worker; or such a run in review or approved has a
--                    payslip for the worker and covers the date, as these whole-period runs pay
--                    a monthly worker's days with no source row; review M1, 12 Dec 2026). A
--                    posted period stays `posted` (MLTA5).
--      changed       the day's latest decision isn't the one the preview pinned (p_pins). A real
--                    reopen (p_dry_run false) must carry p_pins (22023 otherwise), and a day with
--                    no pin is `changed` (review L2).
--    Each reopened day carries `was` ('approved' or 'rejected'), its status before the reopen, so
--    the preview counts them apart. A rejected day has no Work Unit, so nothing is cancelled for
--    it; its pin is its latest decision, as for an approved day.
--    `run_in_draft` marks a reopened day whose period's regular run is a draft, which is a
--    payslip source of a draft run, or which a draft final-pay or missed-worker run with a
--    payslip for the worker covers: the run needs recalculating.
--    The rebuild and the audit row's from and to cover the days reopened (review L3).
--    p_dry_run is the preview: every write is rolled back. One audit row
--    `timesheet.bulk_reopened` per call with the counts and the run id (the server sends a run in
--    chunks of 100 days); each decision and Work Unit is audited by its row trigger, as on the
--    single path. No notice: the single reopen tells nobody either.
--
-- Single reopen refusals: MLTA1 own day, MLTA2 not approved or rejected, MLTA4 the reason,
-- MLTA5 posted period, MLTA8 a payroll run holds the day's pay (new), MLINB billed.
-- Error codes for the whole bulk call: 42501 the role (owner, super admin through the packs, admin,
-- ops_manager, as the single reopen); MLAR1 the Timesheets area hidden; MLTA4 the reason; 22023
-- an empty list, more than 500 days or days more than 62 days apart.
-- Skip codes: not_found, own, not_yours, not_decided, posted, in_run, billed, changed.
--
-- No new table and no new trigger. Lines, decisions and Work Units keep no write grants.

-- ---------------------------------------------------------------------------------------------
-- 1. The single reopen's body, with p_rebuild
-- ---------------------------------------------------------------------------------------------

-- Review M1 (12 Dec 2026): a final-pay or missed-worker off-cycle run in one of p_statuses that
-- has a payslip for the worker and whose period covers the date. Such a run pays a monthly
-- worker's days in its period with no payslip source naming them.
create function private.timesheet_whole_period_run_holds(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_work_date date,
  p_statuses text[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.payroll_runs r
    join public.payslips p on p.organisation_id = r.organisation_id and p.run_id = r.id
    where r.organisation_id = p_organisation_id
      and r.kind = 'off_cycle'
      and r.off_cycle_reason in ('final_pay', 'missed_worker')
      and r.status::text = any (p_statuses)
      and p.worker_id = p_worker_id
      and p_work_date between r.period_start and r.period_end
  )
$$;

revoke all on function private.timesheet_whole_period_run_holds(uuid, uuid, date, text[])
  from public, anon, authenticated;

-- Owner, 12 Dec 2026 ("Yes, close it for single reopen too"): a day whose pay a payroll run
-- holds, which neither reopen touches (MLTA8):
--   - its pay is released (private.work_day_pay_released, slice 8.7: a released run's standing
--     source names the day, or a released regular or off-cycle payslip of the worker covers the
--     date); or
--   - it is a payslip source of a run in review, approved or released (any run kind); or
--   - a final-pay or missed-worker run in review or approved has a payslip for the worker and
--     covers the date (these whole-period runs pay a monthly worker's days with no source row).
create function private.timesheet_day_pay_held(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_line_id uuid,
  p_work_date date
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.work_day_pay_released(p_organisation_id, p_worker_id, p_line_id, p_work_date)
    or exists (
      select 1
      from public.payslip_sources s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = p_organisation_id
        and s.source_kind = 'timesheet_line'
        and s.source_id = p_line_id
        and r.status in ('review', 'approved', 'released')
    )
    or private.timesheet_whole_period_run_holds(
      p_organisation_id, p_worker_id, p_work_date, array['review', 'approved']
    )
$$;

revoke all on function private.timesheet_day_pay_held(uuid, uuid, uuid, date)
  from public, anon, authenticated;


-- Was private.reopen_timesheet_line (20261127110000_unbilled.sql), unchanged but for p_rebuild
-- (false means the caller rebuilds the day itself: bulk reopen, once for all its days) and the
-- MLTA8 refusal of a day whose pay a payroll run holds (owner, 12 Dec 2026).
create function private.timesheet_reopen_apply(
  p_organisation_id uuid,
  p_line_id uuid,
  p_reason text,
  p_rebuild boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := private.timesheet_clean_reason(p_reason);
  v_line public.timesheet_lines;
  v_decision uuid;
  v_unit uuid;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to reopen a timesheet.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t reopen timesheets.' using errcode = '42501';
  end if;
  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if not found then
    raise exception 'That timesheet day wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.timesheet_assert_decider(p_organisation_id, v_line.worker_id);
  if v_reason is null or not private.timesheet_reason_ok(v_reason) then
    raise exception 'Give a reason in plain text, without web addresses or long numbers.'
      using errcode = 'MLTA4';
  end if;
  perform private.timesheet_lock(p_organisation_id, array[v_line.worker_id]);
  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.status not in ('approved', 'rejected') then
    raise exception 'Only an approved or rejected day can be reopened.' using errcode = 'MLTA2';
  end if;
  if private.timesheet_period_posted(p_organisation_id, v_line.work_date) then
    raise exception 'Payroll for this period is posted. This day can''t be reopened.'
      using errcode = 'MLTA5';
  end if;
  -- Owner, 12 Dec 2026: never a day whose pay a payroll run holds (review M1).
  if private.timesheet_day_pay_held(
    p_organisation_id, v_line.worker_id, v_line.id, v_line.work_date
  ) then
    raise exception 'This day is in a payroll run that is in review, approved or released. It can''t be reopened.'
      using errcode = 'MLTA8';
  end if;
  -- Slice 6.1: billed work is locked (decision 7).
  if exists (
    select 1 from public.work_units u
    where u.organisation_id = p_organisation_id and u.timesheet_line_id = v_line.id
      and u.status = 'approved' and private.work_unit_billed(p_organisation_id, u.id)
  ) then
    raise exception 'This day is on an invoice. Credit the invoice line first.'
      using errcode = 'MLINB';
  end if;
  v_decision := private.timesheet_record_decision(v_line, 'reopened', v_reason, v_uid);
  update public.work_units
  set status = 'cancelled', cancelled_by_decision_id = v_decision
  where organisation_id = p_organisation_id and timesheet_line_id = v_line.id
    and status = 'approved'
  returning id into v_unit;
  update public.timesheet_lines
  set status = 'pending', work_unit_id = null
  where organisation_id = p_organisation_id and id = v_line.id;
  if coalesce(p_rebuild, true) then
    perform private.timesheet_refresh(
      p_organisation_id, v_line.work_date, v_line.work_date, array[v_line.worker_id]
    );
  end if;
  select l.* into v_line from public.timesheet_lines l where l.id = p_line_id;
  return jsonb_build_object(
    'line_id', v_line.id, 'decision_id', v_decision, 'cancelled_work_unit_id', v_unit,
    'worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes,
    'exceptions', to_jsonb(v_line.exceptions)
  );
end;
$$;

revoke all on function private.timesheet_reopen_apply(uuid, uuid, text, boolean)
  from public, anon, authenticated;

create or replace function private.reopen_timesheet_line(
  p_organisation_id uuid,
  p_line_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- Slice TS.3: the body is private.timesheet_reopen_apply, shared with bulk reopen.
  return private.timesheet_reopen_apply(p_organisation_id, p_line_id, p_reason, true);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Bulk reopen
-- ---------------------------------------------------------------------------------------------

-- Returns {dry_run, done: [{line_id, worker_name, site_name, work_date, was, pin, before:
-- {worked_minutes, ot_minutes}, after: {worked_minutes, ot_minutes, exceptions}, work_unit,
-- billable, run_in_draft}], skipped: [{line_id, code, worker_name, work_date}]}. `pin` is the
-- day's latest decision before the reopen, for the confirm's p_pins ({line_id: decision_id}).
-- A day the caller can't read is `not_found` with no name or date, listed after every other day
-- in id order (as TS.1).
create function private.bulk_reopen_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_reason text,
  p_dry_run boolean,
  p_run_id uuid,
  p_pins jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := private.timesheet_clean_reason(p_reason);
  v_reader boolean;
  v_ids uuid[];
  v_workers uuid[];
  v_from date;
  v_to date;
  v_row record;
  v_line public.timesheet_lines;
  v_pin uuid;
  v_code text;
  v_applied jsonb;
  v_reopened jsonb := '[]'::jsonb;
  v_reopened_workers uuid[];
  v_done_from date;
  v_done_to date;
  v_fix record;
  v_done jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_hidden jsonb := '[]'::jsonb;
  v_cancelled integer := 0;
  v_out_json jsonb;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to reopen a timesheet.' using errcode = '42501';
  end if;
  -- The single reopen's role gate, for the whole call.
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t reopen timesheets.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'timesheets');
  if v_reason is null or not private.timesheet_reason_ok(v_reason) then
    raise exception 'Give a reason in plain text, without web addresses or long numbers.'
      using errcode = 'MLTA4';
  end if;
  if p_pins is not null and jsonb_typeof(p_pins) <> 'object' then
    raise exception 'Check the days again.' using errcode = '22023';
  end if;
  -- Review L2: a real reopen always carries the preview's pins (checked per day below: a day
  -- without its pin is `changed`, never reopened).
  if not coalesce(p_dry_run, false) and p_pins is null then
    raise exception 'Check the days again.' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct u.id), '{}'::uuid[]) into v_ids
  from unnest(coalesce(p_line_ids, '{}'::uuid[])) as u (id)
  where u.id is not null;
  if cardinality(v_ids) = 0 or cardinality(v_ids) > 500 then
    raise exception 'Choose from 1 to 500 days.' using errcode = '22023';
  end if;

  -- Who reads every day on the screen (public.timesheet_review_days).
  v_reader := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);

  -- Only the days the caller may decide are locked and rebuilt, so nobody locks other people's
  -- days by listing them.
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
      -- Every worker's lock up front, in order; the single reopen takes each again (a no-op).
      perform private.timesheet_lock(p_organisation_id, v_workers);
    end if;

    for v_row in
      select q.*
      from (
        select u.id as line_id, l.id as found_id, l.worker_id,
          nullif(btrim(concat_ws(' ', w.first_name, w.last_name)), '') as worker_name,
          si.name as site_name,
          l.work_date,
          (l.id is not null and (
            v_reader
            or l.worker_id in (select private.my_reportee_ids())
            or l.worker_id in (select private.my_worker_ids())
          )) as readable
        from unnest(v_ids) as u (id)
        left join public.timesheet_lines l
          on l.organisation_id = p_organisation_id and l.id = u.id
        left join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
        left join public.sites si on si.organisation_id = l.organisation_id and si.id = l.site_id
      ) q
      order by q.readable desc,
        case when q.readable then q.work_date end,
        case when q.readable then q.worker_name end,
        q.line_id
    loop
      if not v_row.readable then
        v_hidden := v_hidden || jsonb_build_object('line_id', v_row.line_id, 'code', 'not_found');
        continue;
      end if;

      -- Read without a row lock: a day the caller may decide is steady under its worker's lock
      -- taken above (every decision takes it), and the single reopen locks the row itself.
      select l.* into v_line
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = v_row.line_id;
      v_pin := null;
      select d.id into v_pin
      from public.timesheet_decisions d
      where d.organisation_id = p_organisation_id and d.line_id = v_line.id
      order by d.seq desc
      limit 1;

      v_code := case
        when v_line.worker_id in (select private.my_identity_worker_ids()) then 'own'
        when not private.timesheet_can_decide(p_organisation_id, v_line.worker_id) then 'not_yours'
        when v_line.status not in ('approved', 'rejected') then 'not_decided'
        when private.timesheet_period_posted(p_organisation_id, v_line.work_date) then 'posted'
        -- A regular run in review for the period (bulk only: a run being checked never
        -- changes under its approver), or a run holding the day's pay (MLTA8, as the single
        -- reopen refuses it).
        when exists (
          select 1
          from public.payroll_runs r
          where r.organisation_id = p_organisation_id
            and r.kind = 'regular'
            and r.status = 'review'
            and v_line.work_date between r.period_start and r.period_end
        ) or private.timesheet_day_pay_held(
          p_organisation_id, v_line.worker_id, v_line.id, v_line.work_date
        ) then 'in_run'
        when (p_pins is not null or not coalesce(p_dry_run, false))
          and (p_pins ->> v_line.id::text) is distinct from v_pin::text then 'changed'
      end;

      if v_code is null then
        begin
          v_applied := private.timesheet_reopen_apply(
            p_organisation_id, v_line.id, v_reason, false
          );
        exception
          when sqlstate 'MLTA1' then v_code := 'own';
          when sqlstate 'MLTA2' then v_code := 'not_decided';
          when sqlstate 'MLTA5' then v_code := 'posted';
          when sqlstate 'MLTA8' then v_code := 'in_run';
          when sqlstate 'MLINB' then v_code := 'billed';
          when sqlstate '42501' then v_code := 'not_yours';
          when sqlstate 'P0002' then v_code := 'not_found';
        end;
      end if;

      if v_code is not null then
        v_skipped := v_skipped || jsonb_build_object(
          'line_id', v_row.line_id, 'code', v_code, 'worker_name', v_row.worker_name,
          'work_date', v_row.work_date
        );
        continue;
      end if;

      if (v_applied ->> 'cancelled_work_unit_id') is not null then
        v_cancelled := v_cancelled + 1;
      end if;
      v_reopened := v_reopened || jsonb_build_object(
        'line_id', v_line.id, 'worker_id', v_line.worker_id,
        'worker_name', v_row.worker_name, 'site_name', v_row.site_name,
        'work_date', v_line.work_date, 'was', v_line.status, 'pin', v_pin,
        'worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes,
        'work_unit', v_line.work_unit_id is not null,
        'billable', (
          select u.billable from public.work_units u
          where u.organisation_id = p_organisation_id and u.id = v_line.work_unit_id
        )
      );
    end loop;

    -- The reopened days rebuilt once, together (the single reopen rebuilds its one day).
    -- Review L3: the range is the reopened days' own, not every listed day's.
    select coalesce(array_agg(distinct (f ->> 'worker_id')::uuid), '{}'::uuid[]),
      min((f ->> 'work_date')::date), max((f ->> 'work_date')::date)
    into v_reopened_workers, v_done_from, v_done_to
    from jsonb_array_elements(v_reopened) as f;
    if cardinality(v_reopened_workers) > 0 then
      perform private.timesheet_refresh(
        p_organisation_id, v_done_from, v_done_to, v_reopened_workers
      );
    end if;

    for v_fix in select f from jsonb_array_elements(v_reopened) as f
    loop
      select l.* into v_line
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = (v_fix.f ->> 'line_id')::uuid;
      v_done := v_done || jsonb_build_object(
        'line_id', v_line.id,
        'worker_name', v_fix.f -> 'worker_name',
        'site_name', v_fix.f -> 'site_name',
        'work_date', v_line.work_date,
        'was', v_fix.f -> 'was',
        'pin', v_fix.f -> 'pin',
        'before', jsonb_build_object(
          'worked_minutes', v_fix.f -> 'worked_minutes', 'ot_minutes', v_fix.f -> 'ot_minutes'
        ),
        'after', jsonb_build_object(
          'worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes,
          'exceptions', to_jsonb(v_line.exceptions)
        ),
        'work_unit', v_fix.f -> 'work_unit',
        'billable', v_fix.f -> 'billable',
        'run_in_draft', exists (
          select 1
          from public.payroll_runs r
          where r.organisation_id = p_organisation_id
            and r.kind = 'regular'
            and r.status = 'draft'
            and v_line.work_date between r.period_start and r.period_end
        ) or exists (
          select 1
          from public.payslip_sources s
          join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
          where s.organisation_id = p_organisation_id
            and s.source_kind = 'timesheet_line'
            and s.source_id = v_line.id
            and r.status = 'draft'
        ) or private.timesheet_whole_period_run_holds(
          p_organisation_id, v_line.worker_id, v_line.work_date, array['draft']
        )
      );
    end loop;

    v_skipped := v_skipped || v_hidden;

    if not coalesce(p_dry_run, false) and jsonb_array_length(v_done) > 0 then
      perform private.log_audit_impl(
        p_organisation_id, 'timesheet.bulk_reopened', 'timesheet_lines', null, null,
        jsonb_build_object(
          'reopened', jsonb_array_length(v_done), 'skipped', jsonb_array_length(v_skipped),
          'work_units_cancelled', v_cancelled,
          'from', v_done_from, 'to', v_done_to,
          -- The server sends a run in chunks of at most 100 days, each its own call and
          -- transaction; every chunk's row carries the run's id so they join up.
          'run_id', p_run_id
        ),
        v_reason
      );
    end if;
    v_out_json := jsonb_build_object(
      'dry_run', coalesce(p_dry_run, false), 'done', v_done, 'skipped', v_skipped
    );
    if coalesce(p_dry_run, false) then
      -- The preview: undo every write in this block (variables keep their values).
      raise exception 'preview' using errcode = 'MLTAP';
    end if;
  exception when sqlstate 'MLTAP' then
    null;
  end;
  return v_out_json;
end;
$$;

comment on function private.bulk_reopen_timesheet_lines(uuid, uuid[], text, boolean, uuid, jsonb) is
  'Slice TS.3: reopens up to 500 approved or rejected timesheet days with one reason, each through the single reopen''s own code (private.timesheet_reopen_apply); failing days are skipped with a code. p_pins (line id to latest decision id) skips days changed since the preview. p_dry_run rolls everything back.';

revoke all on function private.bulk_reopen_timesheet_lines(uuid, uuid[], text, boolean, uuid, jsonb)
  from public, anon;
grant execute on function private.bulk_reopen_timesheet_lines(uuid, uuid[], text, boolean, uuid, jsonb)
  to authenticated;

create function public.bulk_reopen_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_reason text,
  p_dry_run boolean default false,
  p_run_id uuid default null,
  p_pins jsonb default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.bulk_reopen_timesheet_lines(
    p_organisation_id, p_line_ids, p_reason, p_dry_run, p_run_id, p_pins
  )
$$;

revoke all on function public.bulk_reopen_timesheet_lines(uuid, uuid[], text, boolean, uuid, jsonb)
  from public, anon;
grant execute on function public.bulk_reopen_timesheet_lines(uuid, uuid[], text, boolean, uuid, jsonb)
  to authenticated;
