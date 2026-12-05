-- Slice TS.1: timesheet bulk adjust and the "Adjust hours" fixes (owner's plan, 5 Dec 2026;
-- docs/PHASE_4.md "TS.1").
--
-- Background: a pilot line manager set a clock-out of 06:00 on a day clocked in at 11:04 (an AM
-- and PM slip) and it was accepted with 0 hours; on a no-show she set only the clock-out and the
-- day stayed at 0 hours. So:
--
-- 1. A clock-out at or before the clock-in is refused (MLTS5), for one day and in bulk. The check
--    runs after the correction is inserted and the day rebuilt, on the day's effective times (the
--    latest set_clock_in / set_clock_out correction, else the punch), so it holds whichever side
--    is corrected. private.add_timesheet_correction keeps its signature and every check it had
--    (20261201300000_line_manager_any_role.sql); its body moves to
--    private.timesheet_correction_apply, which takes whether to check the pair. The screen's
--    preview (private.preview_timesheet_correction) runs add_timesheet_correction, so it
--    refuses the same way.
-- 2. public.add_timesheet_clock_times(org, line, in, out, reason) sets both the clock-in and the
--    clock-out in one go (a no-show day is fixed at once): two insert-only correction rows, a
--    set_clock_in and a set_clock_out, with the same reason and actor, through the same checks;
--    the pair is checked once, after both. public.preview_timesheet_clock_times is its dry run.
--    Both also check the Timesheets area (CR.4, MLAR1).
-- 3. public.bulk_adjust_timesheet_lines(org, lines, mode, ...) adjusts up to 500 days with one
--    reason: mode 'times' sets clock-in and clock-out as times of day on each day's own work date
--    in the company's time zone (a clock-out earlier than the clock-in is the next day); mode
--    'minutes' sets worked and overtime minutes (together at most 1,440). Each day goes through
--    the single correction's own checks (private.timesheet_correction_apply: the caller's scope,
--    never their own day, decided days refused, the reason, the time window) in its own
--    subtransaction; a day that fails a check is SKIPPED with its reason (owner decision: skip
--    and list why, like bulk approve), never an error for the whole run. Days in a posted pay
--    period and days still running are skipped too. With p_approve (owner decision: offered, off
--    by default), each corrected day is then approved through the single approval
--    (private.approve_timesheet_line: never one's own day, a line manager only their reportees);
--    a day that can't be approved stays corrected and says why. p_dry_run is the preview: every
--    write is rolled back. One audit row `timesheet.bulk_adjusted` with the counts; each
--    correction and decision is audited by its row trigger, as on the single path.
--
-- Error codes: MLTS5 a clock-out at or before the clock-in; MLTS3 times or minutes outside their
-- range (as before); MLTS4 the reason; 22023 a bad mode or more than 500 days; 42501 the role;
-- MLAR1 the Timesheets area hidden for the caller's role.
-- Skip codes (bulk): not_found, own, not_yours, decided, posted, running, minutes_set,
-- unchanged, out_of_range, out_before_in, too_long. Approval codes: disputed, needs_review, own,
-- not_yours, decided, running, changed, not_found, refused.
-- 4. Review fixes (5 Dec 2026): the single correction, approve and reject also check the
--    Timesheets area (MLAR1, security review L3); bulk leaves disputed and needs-review days
--    unapproved, skips a day already as asked, marks days whose regular run is in review,
--    refreshes once up front and keeps to 62 days (money review M1, L1 to L4).
--
-- No new table, so no new isolation entry. Lines and corrections keep no write grants.

-- ---------------------------------------------------------------------------------------------
-- 1. The correction's body, with the clock pair check
-- ---------------------------------------------------------------------------------------------

-- Was private.add_timesheet_correction (20261201300000_line_manager_any_role.sql), unchanged but
-- for the Timesheets area check (security review L3), p_check_pair and the MLTS5 check at the
-- end. p_check_pair false means the caller rebuilds the day itself and the pair is known good:
-- a clock-in set together with its clock-out (the clock-out's call follows at once and checks
-- the pair), or bulk adjust (both times set, the clock-out after the clock-in by construction;
-- its days rebuilt together after its loop). Only definer functions call it.
create function private.timesheet_correction_apply(
  p_organisation_id uuid,
  p_line_id uuid,
  p_kind text,
  p_corrected_at timestamptz,
  p_minutes integer,
  p_ot_minutes integer,
  p_punch_id uuid,
  p_reason text,
  p_check_pair boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  v_line public.timesheet_lines;
  v_from timestamptz;
  v_to timestamptz;
  v_id uuid;
  v_in timestamptz;
  v_out timestamptz;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to correct a timesheet.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;
  -- Security review L3 (5 Dec 2026): a role hiding Timesheets corrects nothing (MLAR1).
  perform private.assert_area_visible(p_organisation_id, 'timesheets');

  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if not found then
    raise exception 'That timesheet day wasn''t found.' using errcode = 'P0002';
  end if;
  -- The refresh's lock for this worker, so a correction and a refresh of the same worker queue.
  perform private.timesheet_lock(p_organisation_id, array[v_line.worker_id]);
  select l.* into v_line
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.worker_id in (select private.my_worker_ids()) then
    raise exception 'You can''t correct your own timesheet.' using errcode = 'MLTS1';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
    and v_line.worker_id not in (select private.my_reportee_ids()) then
    raise exception 'You can correct only the timesheets of people who report to you.'
      using errcode = '42501';
  end if;
  if v_line.status not in ('pending', 'disputed') then
    raise exception 'This day is already decided. Reopen it to correct it.' using errcode = 'MLTS2';
  end if;
  if v_reason is null or not private.timesheet_reason_ok(v_reason) then
    raise exception 'Give a reason in plain text, without web addresses or long numbers.'
      using errcode = 'MLTS4';
  end if;

  if p_kind in ('set_clock_in', 'set_clock_out') then
    if v_line.shift_assignment_id is not null then
      select a.starts_at - interval '12 hours', a.ends_at + interval '24 hours' into v_from, v_to
      from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.id = v_line.shift_assignment_id;
    else
      -- A no-shift day spans at most 24 hours (security review M1): 4 hours before the clock-in
      -- that made it to 20 hours after it (its clock-out pairing window).
      select p.recorded_at - interval '4 hours', p.recorded_at + interval '20 hours'
      into v_from, v_to
      from public.punches p
      where p.organisation_id = p_organisation_id and p.id = v_line.no_shift_punch_id;
    end if;
    if p_corrected_at is null or p_corrected_at > now()
      or p_corrected_at < v_from or p_corrected_at > v_to
      or p_minutes is not null or p_ot_minutes is not null or p_punch_id is not null then
      raise exception 'Give a time on the day of this shift (within 24 hours for a day with no shift), not in the future.'
        using errcode = 'MLTS3';
    end if;
  elsif p_kind = 'set_minutes' then
    if p_minutes is null or p_minutes not between 0 and 1440
      or (p_ot_minutes is not null and p_ot_minutes not between 0 and 1440)
      or p_corrected_at is not null or p_punch_id is not null then
      raise exception 'Give the minutes worked, from 0 to 1,440.' using errcode = 'MLTS3';
    end if;
  elsif p_kind = 'void_punch' then
    if p_punch_id is null or p_punch_id not in (
        coalesce(v_line.in_punch_id, '00000000-0000-0000-0000-000000000000'::uuid),
        coalesce(v_line.out_punch_id, '00000000-0000-0000-0000-000000000000'::uuid)
      )
      or p_corrected_at is not null or p_minutes is not null or p_ot_minutes is not null then
      raise exception 'Choose this day''s clock-in or clock-out to set aside.' using errcode = 'MLTS3';
    end if;
  else
    raise exception 'Choose what to correct.' using errcode = 'MLTS3';
  end if;

  insert into public.timesheet_corrections (
    organisation_id, line_id, worker_id, kind, corrected_at, minutes, ot_minutes, punch_id,
    reason, actor_id
  ) values (
    p_organisation_id, v_line.id, v_line.worker_id, p_kind, p_corrected_at, p_minutes,
    case when p_kind = 'set_minutes' then coalesce(p_ot_minutes, 0) end, p_punch_id,
    v_reason, v_uid
  )
  returning id into v_id;

  -- The day is rebuilt from its corrections. A clock-in set together with a clock-out
  -- (p_check_pair false), and bulk adjust, rebuild the day themselves (money L3).
  if coalesce(p_check_pair, true) then
    perform private.timesheet_refresh(
      p_organisation_id, v_line.work_date, v_line.work_date, array[v_line.worker_id]
    );
  end if;

  select l.* into v_line from public.timesheet_lines l where l.id = v_line.id;

  -- TS.1: the day's clock-out must come after its clock-in, whichever side was corrected. The
  -- effective time is the latest correction of that side, else the punch the day uses.
  if coalesce(p_check_pair, true) and p_kind in ('set_clock_in', 'set_clock_out') then
    v_in := private.timesheet_effective_time(p_organisation_id, v_line, 'in');
    v_out := private.timesheet_effective_time(p_organisation_id, v_line, 'out');
    if v_in is not null and v_out is not null and v_out <= v_in then
      raise exception 'The clock-out must be after the clock-in. For a night shift, give a clock-out on the next day.'
        using errcode = 'MLTS5';
    end if;
  end if;

  return jsonb_build_object(
    'correction_id', v_id,
    'line_id', v_line.id,
    'worked_minutes', v_line.worked_minutes,
    'ot_minutes', v_line.ot_minutes,
    'exceptions', to_jsonb(v_line.exceptions)
  );
end;
$$;

-- The day's effective clock-in or clock-out: the latest correction of that side, else the time
-- of the punch the day uses. Null when neither.
create function private.timesheet_effective_time(
  p_organisation_id uuid,
  p_line public.timesheet_lines,
  p_side text
)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select x.corrected_at
     from public.timesheet_corrections x
     where x.organisation_id = p_organisation_id and x.line_id = p_line.id
       and x.kind = case when p_side = 'in' then 'set_clock_in' else 'set_clock_out' end
     order by x.seq desc
     limit 1),
    (select p.recorded_at
     from public.punches p
     where p.organisation_id = p_organisation_id
       and p.id = case when p_side = 'in' then p_line.in_punch_id else p_line.out_punch_id end)
  )
$$;

revoke all on function private.timesheet_correction_apply(
  uuid, uuid, text, timestamptz, integer, integer, uuid, text, boolean
) from public, anon, authenticated;
revoke all on function private.timesheet_effective_time(uuid, public.timesheet_lines, text)
  from public, anon, authenticated;

-- The screen's single correction: unchanged signature and grants; the pair is checked (MLTS5).
create or replace function private.add_timesheet_correction(
  p_organisation_id uuid,
  p_line_id uuid,
  p_kind text,
  p_corrected_at timestamptz,
  p_minutes integer,
  p_ot_minutes integer,
  p_punch_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return private.timesheet_correction_apply(
    p_organisation_id, p_line_id, p_kind, p_corrected_at, p_minutes, p_ot_minutes, p_punch_id,
    p_reason, true
  );
end;
$$;

revoke all on function private.add_timesheet_correction(
  uuid, uuid, text, timestamptz, integer, integer, uuid, text
) from public, anon;
grant execute on function private.add_timesheet_correction(
  uuid, uuid, text, timestamptz, integer, integer, uuid, text
) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Clock-in and clock-out in one go
-- ---------------------------------------------------------------------------------------------

-- Two correction rows (set_clock_in, then set_clock_out), each through the correction's checks;
-- the pair is checked once both are in. Returns the correction's result with both ids.
create function private.add_timesheet_clock_times(
  p_organisation_id uuid,
  p_line_id uuid,
  p_in_at timestamptz,
  p_out_at timestamptz,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_in jsonb;
  v_out jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Sign in to correct a timesheet.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'timesheets');
  if p_in_at is null or p_out_at is null then
    raise exception 'Give the clock-in and the clock-out.' using errcode = 'MLTS3';
  end if;
  if p_out_at <= p_in_at then
    raise exception 'The clock-out must be after the clock-in. For a night shift, give a clock-out on the next day.'
      using errcode = 'MLTS5';
  end if;
  if p_out_at - p_in_at > interval '24 hours' then
    raise exception 'A day is at most 24 hours. Check the clock-in and clock-out.'
      using errcode = 'MLTS3';
  end if;
  v_in := private.timesheet_correction_apply(
    p_organisation_id, p_line_id, 'set_clock_in', p_in_at, null, null, null, p_reason, false
  );
  v_out := private.timesheet_correction_apply(
    p_organisation_id, p_line_id, 'set_clock_out', p_out_at, null, null, null, p_reason, true
  );
  return v_out || jsonb_build_object(
    'correction_ids', jsonb_build_array(v_in -> 'correction_id', v_out -> 'correction_id')
  );
end;
$$;

-- Its preview: the minutes now and after, nothing saved (as preview_timesheet_correction).
create function private.preview_timesheet_clock_times(
  p_organisation_id uuid,
  p_line_id uuid,
  p_in_at timestamptz,
  p_out_at timestamptz,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_before public.timesheet_lines;
  v_after jsonb;
begin
  begin
    v_after := private.add_timesheet_clock_times(
      p_organisation_id, p_line_id, p_in_at, p_out_at, p_reason
    );
    raise exception 'preview' using errcode = 'MLTAP';
  exception when sqlstate 'MLTAP' then
    null;
  end;
  select l.* into v_before
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if v_before.status in ('pending', 'disputed') then
    perform private.timesheet_refresh(
      p_organisation_id, v_before.work_date, v_before.work_date, array[v_before.worker_id]
    );
    select l.* into v_before
    from public.timesheet_lines l
    where l.organisation_id = p_organisation_id and l.id = p_line_id;
  end if;
  return jsonb_build_object(
    'line_id', p_line_id,
    'current', jsonb_build_object(
      'worked_minutes', v_before.worked_minutes, 'ot_minutes', v_before.ot_minutes,
      'exceptions', to_jsonb(v_before.exceptions)
    ),
    'next', jsonb_build_object(
      'worked_minutes', v_after -> 'worked_minutes', 'ot_minutes', v_after -> 'ot_minutes',
      'exceptions', v_after -> 'exceptions'
    )
  );
end;
$$;

revoke all on function private.add_timesheet_clock_times(uuid, uuid, timestamptz, timestamptz, text)
  from public, anon;
grant execute on function private.add_timesheet_clock_times(uuid, uuid, timestamptz, timestamptz, text)
  to authenticated;
revoke all on function private.preview_timesheet_clock_times(uuid, uuid, timestamptz, timestamptz, text)
  from public, anon;
grant execute on function private.preview_timesheet_clock_times(uuid, uuid, timestamptz, timestamptz, text)
  to authenticated;

create function public.add_timesheet_clock_times(
  p_organisation_id uuid,
  p_line_id uuid,
  p_in_at timestamptz,
  p_out_at timestamptz,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.add_timesheet_clock_times(p_organisation_id, p_line_id, p_in_at, p_out_at, p_reason)
$$;

create function public.preview_timesheet_clock_times(
  p_organisation_id uuid,
  p_line_id uuid,
  p_in_at timestamptz,
  p_out_at timestamptz,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.preview_timesheet_clock_times(
    p_organisation_id, p_line_id, p_in_at, p_out_at, p_reason
  )
$$;

revoke all on function public.add_timesheet_clock_times(uuid, uuid, timestamptz, timestamptz, text)
  from public, anon;
grant execute on function public.add_timesheet_clock_times(uuid, uuid, timestamptz, timestamptz, text)
  to authenticated;
revoke all on function public.preview_timesheet_clock_times(uuid, uuid, timestamptz, timestamptz, text)
  from public, anon;
grant execute on function public.preview_timesheet_clock_times(uuid, uuid, timestamptz, timestamptz, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Bulk adjust
-- ---------------------------------------------------------------------------------------------

-- Returns {dry_run, done: [{line_id, worker_name, work_date, worker_id, before: {worked_minutes,
-- ot_minutes}, after: {worked_minutes, ot_minutes, exceptions}, approved, approve_code,
-- run_in_review}], skipped: [{line_id, code, worker_name, work_date}]}. A day the caller can't
-- read is `not_found` with no name or date, listed after every other day in id order (security
-- review L1). worker_id is returned for the server's notice to the worker only.
--
-- Review fixes (5 Dec 2026): with p_approve a day still disputed or needing review after its
-- correction stays corrected and isn't approved (approve_code `disputed`, `needs_review`, money
-- M1); a day already as asked is skipped as `unchanged`, so a repeat adds no rows (money L1);
-- `run_in_review` marks a day whose period's regular run is in review (money L2); the days the
-- caller may correct are refreshed once up front, as approve_clean does, and must lie within 62
-- days of each other (money L3, L4).
create function private.bulk_adjust_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_mode text,
  p_clock_in time,
  p_clock_out time,
  p_minutes integer,
  p_ot_minutes integer,
  p_reason text,
  p_approve boolean,
  p_dry_run boolean,
  p_run_id uuid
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
    and l.worker_id not in (select private.my_worker_ids())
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
            or l.worker_id in (select private.my_worker_ids())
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
        when v_line.worker_id in (select private.my_worker_ids()) then 'own'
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
$$;

comment on function private.bulk_adjust_timesheet_lines(
  uuid, uuid[], text, time, time, integer, integer, text, boolean, boolean, uuid
) is
  'Slice TS.1: adjusts up to 500 timesheet days with one reason (times of day on each day''s own date in the company''s zone, or worked and overtime minutes), each through the single correction''s checks; failing days are skipped with a code. Optional approval through approve_timesheet_line. p_dry_run rolls everything back.';

revoke all on function private.bulk_adjust_timesheet_lines(
  uuid, uuid[], text, time, time, integer, integer, text, boolean, boolean, uuid
) from public, anon;
grant execute on function private.bulk_adjust_timesheet_lines(
  uuid, uuid[], text, time, time, integer, integer, text, boolean, boolean, uuid
) to authenticated;

create function public.bulk_adjust_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_mode text,
  p_reason text,
  p_clock_in time default null,
  p_clock_out time default null,
  p_minutes integer default null,
  p_ot_minutes integer default null,
  p_approve boolean default false,
  p_dry_run boolean default false,
  p_run_id uuid default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.bulk_adjust_timesheet_lines(
    p_organisation_id, p_line_ids, p_mode, p_clock_in, p_clock_out, p_minutes, p_ot_minutes,
    p_reason, p_approve, p_dry_run, p_run_id
  )
$$;

revoke all on function public.bulk_adjust_timesheet_lines(
  uuid, uuid[], text, text, time, time, integer, integer, boolean, boolean, uuid
) from public, anon;
grant execute on function public.bulk_adjust_timesheet_lines(
  uuid, uuid[], text, text, time, time, integer, integer, boolean, boolean, uuid
) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The Timesheets area on the single approve and reject (security review L3, 5 Dec 2026)
-- ---------------------------------------------------------------------------------------------

-- Bodies as in 20261201300000_line_manager_any_role.sql, with private.assert_area_visible(
-- 'timesheets') after the role gate: a custom role hiding Timesheets decides no day (MLAR1). A
-- built-in role (and a crew supervisor) is never refused by it.
create or replace function private.approve_timesheet_line(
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
declare
  v_uid uuid := private.session_uid();
  v_reason text := private.timesheet_clean_reason(p_reason);
  v_before public.timesheet_lines;
  v_line public.timesheet_lines;
  v_result jsonb;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to decide timesheets.' using errcode = '42501';
  end if;
  if not private.has_role(
    p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager', 'worker']
  ) and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t decide timesheets.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'timesheets');
  select l.* into v_before
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if not found then
    raise exception 'That timesheet day wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.timesheet_assert_decider(p_organisation_id, v_before.worker_id);
  if v_reason is not null and not private.timesheet_reason_ok(v_reason) then
    raise exception 'Give a reason in plain text, without web addresses or long numbers.'
      using errcode = 'MLTA4';
  end if;
  v_line := private.timesheet_fresh_line(p_organisation_id, p_line_id);
  if v_line.status not in ('pending', 'disputed') then
    raise exception 'This day is already decided.' using errcode = 'MLTA2';
  end if;
  if private.timesheet_line_running(p_organisation_id, v_line.id) then
    raise exception 'This shift hasn''t finished yet. Approve it once it ends.' using errcode = 'MLTA3';
  end if;
  if (v_line.worked_minutes, v_line.ot_minutes, v_line.exceptions, v_line.needs_review)
    is distinct from
     (v_before.worked_minutes, v_before.ot_minutes, v_before.exceptions, v_before.needs_review) then
    raise exception 'This day changed since you opened it. Check it again.' using errcode = 'MLTA7';
  end if;
  v_result := private.timesheet_approve_one(v_line, v_reason, v_uid);
  return v_result || jsonb_build_object(
    'line_id', v_line.id, 'worked_minutes', v_line.worked_minutes, 'ot_minutes', v_line.ot_minutes
  );
end;
$$;

revoke all on function private.approve_timesheet_line(uuid, uuid, text) from public, anon;
grant execute on function private.approve_timesheet_line(uuid, uuid, text) to authenticated;

create or replace function private.reject_timesheet_line(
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
declare
  v_uid uuid := private.session_uid();
  v_reason text := private.timesheet_clean_reason(p_reason);
  v_line public.timesheet_lines;
  v_decision uuid;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to decide timesheets.' using errcode = '42501';
  end if;
  if not private.has_role(
    p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager', 'worker']
  ) and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t decide timesheets.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'timesheets');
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
  v_line := private.timesheet_fresh_line(p_organisation_id, p_line_id);
  if v_line.status not in ('pending', 'disputed') then
    raise exception 'This day is already decided.' using errcode = 'MLTA2';
  end if;
  if private.timesheet_line_running(p_organisation_id, v_line.id) then
    raise exception 'This shift hasn''t finished yet. Decide it once it ends.' using errcode = 'MLTA3';
  end if;
  v_decision := private.timesheet_record_decision(v_line, 'rejected', v_reason, v_uid);
  update public.timesheet_lines
  set status = 'rejected', work_unit_id = null
  where organisation_id = p_organisation_id and id = v_line.id;
  return jsonb_build_object(
    'line_id', v_line.id, 'decision_id', v_decision, 'worker_id', v_line.worker_id,
    'work_date', v_line.work_date
  );
end;
$$;

revoke all on function private.reject_timesheet_line(uuid, uuid, text) from public, anon;
grant execute on function private.reject_timesheet_line(uuid, uuid, text) to authenticated;
