-- The three bulk timesheet functions as they were before 20270110130000_timesheet_bulk_speed.sql, when each
-- day asked who the person is, under other names. tests/rls/timesheet-bulk-speed.test.ts creates them in
-- a transaction it rolls back, and compares. A later change to the rules changes both.
CREATE OR REPLACE FUNCTION private.approve_clean_timesheet_lines_before(p_organisation_id uuid, p_line_ids uuid[], p_dry_run boolean, p_strict boolean DEFAULT false, p_run_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        or v_row.worker_id in (select private.my_identity_worker_ids())
      ) then
        v_refused := v_refused || jsonb_build_object('line_id', v_row.line_id, 'code', 'not_found');
        continue;
      end if;
      select l.* into v_line
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = v_row.line_id
      for update;
      v_code := case
        when v_line.worker_id in (select private.my_identity_worker_ids()) then 'own'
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
        || case when v_strict then jsonb_build_object('strict', true) else '{}'::jsonb end
        || case when p_run_id is null then '{}'::jsonb else jsonb_build_object('run_id', p_run_id) end,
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
$function$
;
CREATE OR REPLACE FUNCTION private.bulk_adjust_timesheet_lines_before(p_organisation_id uuid, p_line_ids uuid[], p_mode text, p_clock_in time without time zone, p_clock_out time without time zone, p_minutes integer, p_ot_minutes integer, p_reason text, p_approve boolean, p_dry_run boolean, p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
  v_reason text := private.timesheet_clean_reason(p_reason);
  v_reader boolean;
  v_wide boolean;
  v_zone text;
  v_ids uuid[];
  v_workers uuid[];
  v_from date;
  v_to date;
  v_row record;
  v_line public.timesheet_lines;
  v_before public.timesheet_lines;
  v_in timestamptz;
  v_out timestamptz;
  v_code text;
  v_approved boolean;
  v_approve_code text;
  v_done jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_hidden jsonb := '[]'::jsonb;
  v_fixed jsonb := '[]'::jsonb;
  v_fixed_workers uuid[];
  v_fix record;
  v_approved_count integer := 0;
  v_out_json jsonb;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to correct a timesheet.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'timesheets');

  if p_mode = 'times' then
    -- time accepts '24:00'; a time of day here is 00:00 to 23:59 as on the form.
    if p_clock_in is null or p_clock_out is null or p_minutes is not null
      or p_ot_minutes is not null
      or p_clock_in >= time '24:00' or p_clock_out >= time '24:00' then
      raise exception 'Give the clock-in and the clock-out.' using errcode = 'MLTS3';
    end if;
    if p_clock_out = p_clock_in then
      raise exception 'The clock-out must be after the clock-in. For a night shift, give a clock-out on the next day.'
        using errcode = 'MLTS5';
    end if;
  elsif p_mode = 'minutes' then
    if p_minutes is null or p_minutes not between 0 and 1440
      or coalesce(p_ot_minutes, 0) not between 0 and 1440
      or p_minutes + coalesce(p_ot_minutes, 0) > 1440
      or p_clock_in is not null or p_clock_out is not null then
      raise exception 'Give the minutes worked and overtime, together at most 1,440.'
        using errcode = 'MLTS3';
    end if;
  else
    raise exception 'Choose what to adjust.' using errcode = '22023';
  end if;
  if v_reason is null or not private.timesheet_reason_ok(v_reason) then
    raise exception 'Give a reason in plain text, without web addresses or long numbers.'
      using errcode = 'MLTS4';
  end if;

  select coalesce(array_agg(distinct u.id), '{}'::uuid[]) into v_ids
  from unnest(coalesce(p_line_ids, '{}'::uuid[])) as u (id)
  where u.id is not null;
  if cardinality(v_ids) = 0 or cardinality(v_ids) > 500 then
    raise exception 'Choose from 1 to 500 days.' using errcode = '22023';
  end if;

  select coalesce(o.timezone, 'Africa/Lagos') into v_zone
  from public.organisations o
  where o.id = p_organisation_id;
  if v_zone is null then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;

  -- Who reads every day on the screen (public.timesheet_review_days), and who corrects anyone's.
  v_reader := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);
  v_wide := private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']);

  -- Only the days the caller may correct are locked and refreshed (as approve_clean does), so
  -- nobody locks or refreshes other people's days by listing them.
  select coalesce(array_agg(distinct l.worker_id), '{}'::uuid[]), min(l.work_date), max(l.work_date)
  into v_workers, v_from, v_to
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = any (v_ids)
    and l.worker_id not in (select private.my_identity_worker_ids())
    and (v_wide or l.worker_id in (select private.my_reportee_ids()));
  if v_to - v_from > 62 then
    raise exception 'Choose days within 62 days of each other.' using errcode = '22023';
  end if;

  begin
    if cardinality(v_workers) > 0 then
      perform private.timesheet_lock(p_organisation_id, v_workers);
      -- Once for the range, so each day below starts from its punches as they are now.
      perform private.timesheet_refresh(p_organisation_id, v_from, v_to, v_workers);
    end if;

    -- Days the caller may read first, by date and name; the rest after them by id only, so their
    -- order says nothing about them.
    for v_row in
      select q.*
      from (
        select u.id as line_id, l.id as found_id, l.worker_id,
          nullif(btrim(concat_ws(' ', w.first_name, w.last_name)), '') as worker_name,
          l.work_date,
          (l.id is not null and (
            v_reader
            or l.worker_id in (select private.my_reportee_ids())
            or l.worker_id in (select private.my_identity_worker_ids())
          )) as readable
        from unnest(v_ids) as u (id)
        left join public.timesheet_lines l
          on l.organisation_id = p_organisation_id and l.id = u.id
        left join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
      ) q
      order by q.readable desc,
        case when q.readable then q.work_date end,
        case when q.readable then q.worker_name end,
        q.line_id
    loop
      -- A day the caller may not read is "not found", with no name.
      if not v_row.readable then
        v_hidden := v_hidden || jsonb_build_object('line_id', v_row.line_id, 'code', 'not_found');
        continue;
      end if;

      v_code := null;
      select l.* into v_line
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = v_row.line_id;
      v_code := case
        when v_line.worker_id in (select private.my_identity_worker_ids()) then 'own'
        when not v_wide and v_line.worker_id not in (select private.my_reportee_ids())
          then 'not_yours'
        when v_line.status not in ('pending', 'disputed') then 'decided'
        when private.timesheet_period_posted(p_organisation_id, v_line.work_date) then 'posted'
      end;

      if v_code is null then
        begin
          -- The day as refreshed above, locked.
          select l.* into v_before
          from public.timesheet_lines l
          where l.organisation_id = p_organisation_id and l.id = v_line.id
          for update;
          if v_before.status not in ('pending', 'disputed') then
            v_code := 'decided';
          elsif private.timesheet_line_running(p_organisation_id, v_before.id) then
            v_code := 'running';
          elsif p_mode = 'times' then
            v_in := (v_before.work_date + p_clock_in)::timestamp at time zone v_zone;
            v_out := (
              v_before.work_date + case when p_clock_out < p_clock_in then 1 else 0 end
              + p_clock_out
            )::timestamp at time zone v_zone;
            if exists (
              select 1 from public.timesheet_corrections x
              where x.organisation_id = p_organisation_id and x.line_id = v_before.id
                and x.kind = 'set_minutes'
            ) then
              -- A day whose minutes were set keeps them whatever its times say.
              v_code := 'minutes_set';
            elsif private.timesheet_effective_time(p_organisation_id, v_before, 'in') = v_in
              and private.timesheet_effective_time(p_organisation_id, v_before, 'out') = v_out then
              v_code := 'unchanged';
            end if;
          elsif exists (
            select 1
            from (
              select x.minutes, x.ot_minutes
              from public.timesheet_corrections x
              where x.organisation_id = p_organisation_id and x.line_id = v_before.id
                and x.kind = 'set_minutes'
              order by x.seq desc
              limit 1
            ) last
            where last.minutes = p_minutes
              and coalesce(last.ot_minutes, 0) = coalesce(p_ot_minutes, 0)
          ) then
            v_code := 'unchanged';
          end if;

          -- Each row goes through the single correction's checks; the days are rebuilt together
          -- after the loop (money review L3: one rebuild for the run, not one a day). The pair
          -- needs no check here: the clock-out is after the clock-in by construction (the next
          -- day when earlier, equal refused above) and at most 24 hours later.
          if v_code is null then
            if p_mode = 'times' then
              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_clock_in', v_in, null, null, null,
                v_reason, false
              );
              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_clock_out', v_out, null, null, null,
                v_reason, false
              );
            else
              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_minutes', null, p_minutes,
                coalesce(p_ot_minutes, 0), null, v_reason, false
              );
            end if;
          end if;
        exception
          when sqlstate 'MLTS1' then v_code := 'own';
          when sqlstate 'MLTS2' then v_code := 'decided';
          when sqlstate 'MLTS3' then v_code := 'out_of_range';
          when sqlstate 'MLTS5' then v_code := 'out_before_in';
          when sqlstate '42501' then v_code := 'not_yours';
          when sqlstate 'P0002' then v_code := 'not_found';
          when sqlstate '23514' then v_code := 'too_long';
        end;
      end if;

      if v_code is not null then
        v_skipped := v_skipped || jsonb_build_object(
          'line_id', v_row.line_id, 'code', v_code, 'worker_name', v_row.worker_name,
          'work_date', v_row.work_date
        );
        continue;
      end if;

      v_fixed := v_fixed || jsonb_build_object(
        'line_id', v_before.id, 'worker_id', v_before.worker_id,
        'worker_name', v_row.worker_name,
        'worked_minutes', v_before.worked_minutes, 'ot_minutes', v_before.ot_minutes
      );
    end loop;

    -- The corrected days rebuilt once, together.
    select coalesce(array_agg(distinct (f ->> 'worker_id')::uuid), '{}'::uuid[])
    into v_fixed_workers
    from jsonb_array_elements(v_fixed) as f;
    if cardinality(v_fixed_workers) > 0 then
      perform private.timesheet_refresh(p_organisation_id, v_from, v_to, v_fixed_workers);
    end if;

    for v_fix in select f from jsonb_array_elements(v_fixed) as f
    loop
      select l.* into v_line
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = (v_fix.f ->> 'line_id')::uuid;

      v_approved := false;
      v_approve_code := null;
      if coalesce(p_approve, false) then
        -- A dispute or a day needing review stays for a person to look at (money review M1).
        if v_line.status = 'disputed' then
          v_approve_code := 'disputed';
        elsif v_line.needs_review then
          v_approve_code := 'needs_review';
        else
          -- The single approval's checks without its second rebuild of the day (money L3): the
          -- day was rebuilt just now, under this worker's lock, and was checked above as not
          -- one's own, pending, and not running. timesheet_approve_one is what
          -- approve_timesheet_line and approve_clean call to decide and make the Work Unit.
          begin
            if not private.timesheet_can_decide(p_organisation_id, v_line.worker_id) then
              v_approve_code := 'not_yours';
            else
              perform private.timesheet_approve_one(v_line, null, v_uid);
              v_approved := true;
            end if;
          exception
            when sqlstate 'MLTA1' then v_approve_code := 'own';
            when sqlstate 'MLTA2' then v_approve_code := 'decided';
            when sqlstate 'MLTA3' then v_approve_code := 'running';
            when sqlstate 'MLTA7' then v_approve_code := 'changed';
            when sqlstate '42501' then v_approve_code := 'not_yours';
            when sqlstate 'P0002' then v_approve_code := 'not_found';
            when sqlstate 'MLTA4' then v_approve_code := 'refused';
          end;
        end if;
      end if;
      if v_approved then
        v_approved_count := v_approved_count + 1;
      end if;

      v_done := v_done || jsonb_build_object(
        'line_id', v_line.id,
        'worker_id', v_line.worker_id,
        'worker_name', v_fix.f -> 'worker_name',
        'work_date', v_line.work_date,
        'before', jsonb_build_object(
          'worked_minutes', v_fix.f -> 'worked_minutes', 'ot_minutes', v_fix.f -> 'ot_minutes'
        ),
        'after', jsonb_build_object(
          'worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes,
          'exceptions', to_jsonb(v_line.exceptions)
        ),
        'approved', v_approved,
        'approve_code', v_approve_code,
        'run_in_review', exists (
          select 1
          from public.payroll_runs r
          where r.organisation_id = p_organisation_id
            and r.kind = 'regular'
            and r.status = 'review'
            and v_line.work_date between r.period_start and r.period_end
        )
      );
    end loop;

    v_skipped := v_skipped || v_hidden;

    if not coalesce(p_dry_run, false) and jsonb_array_length(v_done) > 0 then
      perform private.log_audit_impl(
        p_organisation_id, 'timesheet.bulk_adjusted', 'timesheet_lines', null, null,
        jsonb_build_object(
          'mode', p_mode,
          'clock_in', p_clock_in, 'clock_out', p_clock_out,
          'minutes', p_minutes,
          'ot_minutes', case when p_mode = 'minutes' then coalesce(p_ot_minutes, 0) end,
          'adjusted', jsonb_array_length(v_done), 'skipped', jsonb_array_length(v_skipped),
          'approve', coalesce(p_approve, false), 'approved', v_approved_count,
          'from', v_from, 'to', v_to,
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
$function$
;
CREATE OR REPLACE FUNCTION private.bulk_reopen_timesheet_lines_before(p_organisation_id uuid, p_line_ids uuid[], p_reason text, p_dry_run boolean, p_run_id uuid, p_pins jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
grant execute on function
  private.approve_clean_timesheet_lines_before(uuid, uuid[], boolean, boolean, uuid),
  private.bulk_adjust_timesheet_lines_before(uuid, uuid[], text, time, time, integer, integer, text, boolean, boolean, uuid),
  private.bulk_reopen_timesheet_lines_before(uuid, uuid[], text, boolean, uuid, jsonb)
to authenticated;
