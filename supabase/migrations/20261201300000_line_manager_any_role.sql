-- Slice U.5: a line manager of any manager role (owner decision, option A, 1 Dec 2026).
--
-- workers.line_manager_membership_id accepts any manager membership (owner, admin, hr, finance,
-- ops_manager, line_manager; workers_before_write, MLLM2), and the People list shows that person
-- as the line manager. But private.my_line_manager_keys only returned line_manager memberships,
-- so My team, the team board, leave step 1, timesheet days and queries ignored an owner, admin,
-- hr, finance or ops_manager named as someone's line manager ("No one reports to you yet").
--
-- What changes:
--   1. private.my_line_manager_keys, private.is_line_manager_for and private.leave_has_line_manager
--      count any manager membership named as the line manager. Everything built on them
--      (private.my_reportee_ids, private.my_reportees, private.leave_is_my_reportee and the
--      reportee branch of each policy) follows without being redeclared.
--      private.line_manager_site_ids keeps the caller's own mapped sites for a line_manager login
--      only, so another manager role gains their reportees' sites and nothing else.
--   2. Functions whose line-manager branch is already narrowed to the caller's reportees but was
--      gated on the line_manager role now gate on private.is_line_manager_in: a line_manager
--      login, or any manager role someone reports to. A role that already took a wider branch is
--      unaffected, and a manager role nobody reports to is refused exactly as before.
--   3. Staff queries: finance and ops_manager raise and act on queries for their reportees only.
--   4. Punch rows and selfies stay closed to a finance line manager (the app never shows finance
--      a selfie); their reportees' hours reach them through the definer reads.
--
-- What does not change:
--   * Role-only rules: a line_manager login's restricted menu and People scope, the crew and
--     /m phone pages (record_crew_punch, crew_* reads: role line_manager or worker only),
--     reopening days, cancelling leave, HR step 2.
--   * Nobody decides their own leave or days (MLLQ6, my_worker_ids checks), and step 2 stays
--     owner, admin or hr (private.leave_can_decide_step2). As today, nothing refuses the same
--     person deciding both steps when they hold both rights (an hr line manager, like an owner
--     deciding step 1 for a worker with no line manager).
--   * No new tables, so no new isolation entry. Reads write nothing; the decisions audit as before.
--
-- Every function is redeclared from its latest definition with `create or replace` (privileges
-- carry over; the grants are restated), keeping every check and `search_path = ''`.

-- ---------------------------------------------------------------------------
-- 1. Who may be named a line manager, and who the caller line-manages
-- ---------------------------------------------------------------------------

-- True when the caller is a line manager in the company: a line_manager login (as before, with
-- or without reportees), or any other manager role named as the line manager of at least one of
-- the company's workers. A gate only: what the caller then sees or does through it is narrowed
-- to their own reportees (private.my_reportee_ids). A manager role nobody reports to is refused
-- exactly as before.
create or replace function private.is_line_manager_in(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and p_organisation_id is not null
    and (
      private.has_role(p_organisation_id, array['line_manager'])
      or exists (
        select 1
        from private.my_reportee_ids() r (id)
        join public.workers w on w.id = r.id
        where w.organisation_id = p_organisation_id
      )
    )
$$;

revoke all on function private.is_line_manager_in(uuid) from public, anon, authenticated;

-- The caller's manager memberships (any manager role, not only line_manager): a worker row's
-- line manager is the caller when its line_manager_membership_id is one of these memberships or
-- its line_manager_worker_id is one of their worker records. private.my_reportee_ids,
-- private.my_reportees, private.leave_is_my_reportee, private.line_manager_site_ids and every
-- policy built on them follow.
create or replace function private.my_line_manager_keys()
returns table (organisation_id uuid, membership_id uuid, worker_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select m.organisation_id, m.id, m.worker_id
  from public.memberships m
  where m.user_id = (select private.session_uid())
    and m.role in ('owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager')
$$;

revoke all on function private.my_line_manager_keys() from public, anon;
grant execute on function private.my_line_manager_keys() to authenticated, service_role;

-- private.my_line_manager_keys as a row check (sign-in status and unlock).
create or replace function private.is_line_manager_for(org uuid, lm_worker uuid, lm_membership uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (lm_worker is not null or lm_membership is not null) and exists (
    select 1
    from public.memberships m
    where m.organisation_id = org
      and m.user_id = (select private.session_uid())
      and m.role in ('owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager')
      and (m.id = lm_membership or (m.worker_id is not null and m.worker_id = lm_worker))
  )
$$;

revoke all on function private.is_line_manager_for(uuid, uuid, uuid) from public, anon;
grant execute on function private.is_line_manager_for(uuid, uuid, uuid) to authenticated, service_role;

-- Leave step 1 goes to the named line manager whatever their manager role. The fallback to an
-- owner, admin or ops_manager stays for a worker with no line manager who can sign in.
create or replace function private.leave_has_line_manager(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workers w
    join public.memberships m
      on m.organisation_id = w.organisation_id
     and m.role in ('owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager')
     and (
       m.id = w.line_manager_membership_id
       or (m.worker_id is not null and m.worker_id = w.line_manager_worker_id)
     )
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  )
  or exists (
    select 1
    from public.workers w
    join public.memberships m
      on m.organisation_id = w.organisation_id and m.role = 'worker'
     and m.worker_id = w.line_manager_worker_id
    join public.workers sup
      on sup.organisation_id = w.organisation_id and sup.id = w.line_manager_worker_id
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
      and w.line_manager_worker_id <> w.id
      and sup.status = 'active'
      and (sup.end_date is null or sup.end_date >= private.org_today(p_organisation_id))
  )
$$;

revoke all on function private.leave_has_line_manager(uuid, uuid) from public, anon, authenticated;

-- The sites of the caller's reportees, plus, for a line_manager login only (as before), the
-- sites their own worker record is mapped to. Another manager role named as a line manager gets
-- their reportees' sites only, so a manager with no reportees gains nothing here.
create or replace function private.line_manager_site_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct wa.site_id
  from private.my_line_manager_keys() k
  join public.worker_assignments wa on wa.organisation_id = k.organisation_id
  where wa.site_id is not null
    and (wa.effective_to is null or wa.effective_to >= private.org_today(k.organisation_id))
    and (
      (
        wa.worker_id = k.worker_id
        and exists (
          select 1 from public.memberships lm
          where lm.id = k.membership_id and lm.role = 'line_manager'
        )
      )
      or wa.worker_id in (select private.my_reportee_ids())
    )
$$;

revoke all on function private.line_manager_site_ids() from public, anon;
grant execute on function private.line_manager_site_ids() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Line-manager branches open to any manager role named as a line manager
-- ---------------------------------------------------------------------------
-- Each function below is its latest version, copied exactly except where a line_manager-only
-- role check guarded a branch that is already narrowed to the caller's reportees: that check now
-- admits any manager role that someone reports to (private.is_line_manager_in). Roles that
-- already took a wider branch are unaffected, the branch still returns or allows reportees only,
-- and a manager role nobody reports to gets the same refusal as before.

-- Timesheet days: a line manager of any manager role decides their reportees' days.
create or replace function private.timesheet_can_decide(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and p_organisation_id is not null
    and p_worker_id is not null
    and p_worker_id not in (select private.my_worker_ids())
    and (
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
      or (
        private.is_line_manager_in(p_organisation_id)
        and p_worker_id in (select private.my_reportee_ids())
      )
      or (
        private.has_role(p_organisation_id, array['worker'])
        and private.org_shifts_enabled(p_organisation_id)
        and p_worker_id in (select private.my_supervised_crew_ids())
      )
    )
$$;

revoke all on function private.timesheet_can_decide(uuid, uuid) from public, anon, authenticated;

-- The role gate admits a line manager of any role; private.timesheet_assert_decider still narrows.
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

-- The role gate admits a line manager of any role; private.timesheet_assert_decider still narrows.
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

-- The role gate admits a line manager of any role; days outside the caller's reach are still skipped.
create or replace function private.approve_clean_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_dry_run boolean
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
        ),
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

revoke all on function private.approve_clean_timesheet_lines(uuid, uuid[], boolean) from public, anon;
grant execute on function private.approve_clean_timesheet_lines(uuid, uuid[], boolean) to authenticated;

-- The role gate admits a line manager of any role; only owner, admin and ops_manager correct anyone's days.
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
declare
  v_uid uuid := private.session_uid();
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  v_line public.timesheet_lines;
  v_from timestamptz;
  v_to timestamptz;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to correct a timesheet.' using errcode = '42501';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;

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

  perform private.timesheet_refresh(
    p_organisation_id, v_line.work_date, v_line.work_date, array[v_line.worker_id]
  );

  select l.* into v_line from public.timesheet_lines l where l.id = v_line.id;
  return jsonb_build_object(
    'correction_id', v_id,
    'line_id', v_line.id,
    'worked_minutes', v_line.worked_minutes,
    'ot_minutes', v_line.ot_minutes,
    'exceptions', to_jsonb(v_line.exceptions)
  );
end;
$$;

revoke all on function private.add_timesheet_correction(
  uuid, uuid, text, timestamptz, integer, integer, uuid, text
) from public, anon;
grant execute on function private.add_timesheet_correction(
  uuid, uuid, text, timestamptz, integer, integer, uuid, text
) to authenticated;

-- finance (the one manager role without a wider branch) refreshes their reportees and themselves.
create or replace function private.refresh_timesheet_lines(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_worker_ids uuid[] default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_workers uuid[];
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose a range of 62 days or fewer.' using errcode = '22023';
  end if;
  if p_worker_ids is not null and cardinality(p_worker_ids) > 5000 then
    raise exception 'At most 5,000 employees at a time.' using errcode = '22023';
  end if;
  if coalesce(auth.role(), '') = 'service_role' then
    v_workers := p_worker_ids;
  elsif v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to see timesheets.' using errcode = '42501';
  elsif private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']) then
    v_workers := p_worker_ids;
  elsif private.is_line_manager_in(p_organisation_id) then
    select coalesce(array_agg(w.id), '{}'::uuid[]) into v_workers
    from public.workers w
    where w.organisation_id = p_organisation_id
      and (
        w.id in (select private.my_reportee_ids())
        or w.id in (select private.my_worker_ids())
      )
      and (p_worker_ids is null or w.id = any (p_worker_ids));
  else
    if not exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_uid and m.role = 'worker'
    ) then
      raise exception 'Your role can''t see timesheets.' using errcode = '42501';
    end if;
    -- A worker refreshes at most 35 days (security review L3).
    if p_to - p_from > 35 then
      raise exception 'Choose a range of 35 days or fewer.' using errcode = '22023';
    end if;
    select coalesce(array_agg(w.id), '{}'::uuid[]) into v_workers
    from public.workers w
    where w.organisation_id = p_organisation_id
      and (
        w.id in (
          select m.worker_id from public.memberships m
          where m.organisation_id = p_organisation_id and m.user_id = v_uid
            and m.role = 'worker' and m.worker_id is not null
        )
        -- The crew only while Shifts is on, as for the decisions (security review L3).
        or (
          private.org_shifts_enabled(p_organisation_id)
          and w.id in (select private.my_supervised_crew_ids())
        )
      )
      and (p_worker_ids is null or w.id = any (p_worker_ids));
    -- Never the company-wide lock for a worker login (private.timesheet_lock takes it past 200).
    if cardinality(v_workers) > 200 then
      raise exception 'At most 200 people at a time.' using errcode = '22023';
    end if;
  end if;
  return private.timesheet_refresh(p_organisation_id, p_from, p_to, v_workers);
end;
$$;

revoke all on function private.refresh_timesheet_lines(uuid, date, date, uuid[]) from public, anon;
grant execute on function private.refresh_timesheet_lines(uuid, date, date, uuid[])
  to authenticated, service_role;

-- finance reads their reportees' days, as a line manager does.
create or replace function private.timesheet_review_days(p_organisation_id uuid, p_from date, p_to date)
returns table (
  line_id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  work_date date,
  status text,
  shift_assignment_id uuid,
  site_id uuid,
  site_name text,
  post_name text,
  post_unit text,
  contract_type text,
  billable boolean,
  starts_at timestamptz,
  ends_at timestamptz,
  scheduled_minutes integer,
  worked_minutes integer,
  late_minutes integer,
  early_minutes integer,
  ot_minutes integer,
  exceptions text[],
  needs_review boolean,
  clean boolean,
  running boolean,
  can_decide boolean,
  can_reopen boolean,
  work_unit_id uuid,
  in_punch_id uuid,
  in_recorded_at timestamptz,
  in_device_time timestamptz,
  in_received_at timestamptz,
  in_time_source text,
  in_drift_seconds integer,
  in_distance_m integer,
  in_accuracy_m integer,
  in_geofence text,
  in_source text,
  in_has_selfie boolean,
  out_punch_id uuid,
  out_recorded_at timestamptz,
  out_device_time timestamptz,
  out_received_at timestamptz,
  out_time_source text,
  out_drift_seconds integer,
  out_distance_m integer,
  out_accuracy_m integer,
  out_geofence text,
  out_source text,
  out_has_selfie boolean,
  last_decision text,
  last_decision_reason text,
  last_decision_at timestamptz,
  last_correction_reason text,
  corrections integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_all boolean;
  v_crew boolean;
  v_reopen boolean;
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Your role can''t see timesheets.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose a range of 62 days or fewer.' using errcode = '22023';
  end if;
  v_all := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);
  v_crew := not v_all and private.is_line_manager_in(p_organisation_id);
  if not (v_all or v_crew) then
    raise exception 'Your role can''t see timesheets.' using errcode = '42501';
  end if;
  v_reopen := private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']);

  return query
    select l.id, l.worker_id,
      nullif(btrim(concat_ws(' ', w.first_name, w.last_name)), ''),
      w.staff_id, l.work_date, l.status, l.shift_assignment_id, l.site_id, si.name, po.name,
      po.unit, c.type,
      case when c.type is null then null else private.work_unit_billable(c.type) end,
      sa.starts_at, sa.ends_at,
      l.scheduled_minutes, l.worked_minutes, l.late_minutes, l.early_minutes, l.ot_minutes,
      l.exceptions, l.needs_review,
      private.timesheet_line_is_clean(
        l.status, l.exceptions, l.needs_review, pin.source, pin.flags, pout.source, pout.flags
      ),
      private.timesheet_line_running(p_organisation_id, l.id),
      private.timesheet_can_decide(p_organisation_id, l.worker_id),
      v_reopen and private.timesheet_can_decide(p_organisation_id, l.worker_id)
        and l.status in ('approved', 'rejected')
        and not private.timesheet_period_posted(p_organisation_id, l.work_date),
      l.work_unit_id,
      pin.id, pin.recorded_at, pin.device_time, pin.received_at, pin.time_source,
      pin.clock_drift_seconds, pin.distance_m, pin.accuracy_m, pin.geofence_result, pin.source,
      pin.selfie_path is not null,
      pout.id, pout.recorded_at, pout.device_time, pout.received_at, pout.time_source,
      pout.clock_drift_seconds, pout.distance_m, pout.accuracy_m, pout.geofence_result,
      pout.source, pout.selfie_path is not null,
      d.decision, d.reason, d.created_at,
      x.reason, coalesce(x.n, 0)::integer
    from public.timesheet_lines l
    join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
    left join public.sites si on si.organisation_id = l.organisation_id and si.id = l.site_id
    left join public.posts po on po.organisation_id = l.organisation_id and po.id = l.post_id
    left join public.contracts c on c.organisation_id = po.organisation_id and c.id = po.contract_id
    left join public.shift_assignments sa
      on sa.organisation_id = l.organisation_id and sa.id = l.shift_assignment_id
    left join public.punches pin on pin.organisation_id = l.organisation_id and pin.id = l.in_punch_id
    left join public.punches pout on pout.organisation_id = l.organisation_id and pout.id = l.out_punch_id
    left join lateral (
      select dd.decision, dd.reason, dd.created_at
      from public.timesheet_decisions dd
      where dd.organisation_id = l.organisation_id and dd.line_id = l.id
      order by dd.seq desc
      limit 1
    ) d on true
    left join lateral (
      select
        (select xx.reason from public.timesheet_corrections xx
          where xx.organisation_id = l.organisation_id and xx.line_id = l.id
          order by xx.seq desc limit 1) as reason,
        (select count(*) from public.timesheet_corrections xx
          where xx.organisation_id = l.organisation_id and xx.line_id = l.id) as n
    ) x on true
    where l.organisation_id = p_organisation_id
      and l.work_date between p_from and p_to
      and (v_all or l.worker_id in (select private.my_reportee_ids()))
    order by l.work_date, 3, l.id;
end;
$$;

revoke all on function private.timesheet_review_days(uuid, date, date) from public, anon;
grant execute on function private.timesheet_review_days(uuid, date, date) to authenticated;

-- finance sees their reportees on the live board, as a line manager does.
create or replace function private.attendance_board(p_organisation_id uuid)
returns table (
  assignment_id uuid,
  shift_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  site_id uuid,
  site_name text,
  post_id uuid,
  post_name text,
  worker_id uuid,
  worker_name text,
  staff_id text,
  phone text,
  phone_last4 text,
  published boolean,
  first_in_at timestamptz,
  last_punch_kind text,
  last_punch_at timestamptz,
  punch_flags text[],
  by_supervisor boolean,
  status text,
  late_minutes integer,
  site_last_sync_at timestamptz,
  site_late_syncs integer,
  board_at timestamptz,
  late_grace_minutes integer,
  no_show_after_minutes integer,
  time_zone text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_all boolean;
  v_crew boolean;
  v_phone boolean;
  v_zone text;
  v_grace integer;
  v_no_show integer;
  v_enabled boolean;
  v_day_start timestamptz;
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Your role can''t see live attendance.' using errcode = '42501';
  end if;
  v_all := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);
  v_crew := not v_all and private.is_line_manager_in(p_organisation_id);
  if not (v_all or v_crew) then
    raise exception 'Your role can''t see live attendance.' using errcode = '42501';
  end if;
  -- workers_select: these roles read the phone on the people record; a line manager reads their
  -- reportees', and a line manager's rows are only their reportees.
  v_phone := v_crew or private.has_role(
    p_organisation_id, array['owner', 'admin', 'hr', 'finance', 'ops_manager']
  );

  select coalesce(o.timezone, 'Africa/Lagos'), o.late_grace_minutes, o.no_show_after_minutes,
    o.shifts_enabled
  into v_zone, v_grace, v_no_show, v_enabled
  from public.organisations o
  where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    return;
  end if;
  -- Midnight today on the company's clock.
  v_day_start := ((v_now at time zone v_zone)::date)::timestamp at time zone v_zone;

  return query
  with a as (
    select sa.id, sa.shift_date, sa.starts_at, sa.ends_at, sa.site_id, sa.worker_id, s.post_id
    from public.shift_assignments sa
    join public.shifts s on s.organisation_id = sa.organisation_id and s.id = sa.shift_id
    where sa.organisation_id = p_organisation_id
      and sa.status = 'assigned'
      and s.status = 'open'
      -- A shift is at most 24 hours long, so this bounds the index range on starts_at.
      and sa.starts_at >= v_day_start - interval '24 hours'
      and sa.starts_at <= v_now + interval '2 hours'
      and sa.ends_at > v_day_start
      and (v_all or sa.worker_id in (select private.my_reportee_ids()))
  ),
  p as (
    select pu.shift_assignment_id as assignment_id,
      min(pu.recorded_at) filter (where pu.kind = 'in') as first_in_at,
      (array_agg(pu.kind order by pu.recorded_at desc, pu.created_at desc))[1] as last_kind,
      max(pu.recorded_at) as last_at,
      -- A supervisor punch (slice 3.6) is made on the supervisor's phone, so its no_location is
      -- expected, not a review flag; the flag stays on the punch.
      coalesce(array_agg(distinct f.flag) filter (
        where f.flag is not null and not (pu.source = 'supervisor' and f.flag = 'no_location')
      ), '{}'::text[]) as flags,
      bool_or(pu.source = 'supervisor') as by_supervisor
    from public.punches pu
    left join lateral unnest(pu.flags) as f (flag) on true
    where pu.organisation_id = p_organisation_id
      and pu.shift_assignment_id in (select a.id from a)
      and pu.kind in ('in', 'out')
    group by pu.shift_assignment_id
  ),
  sy as (
    select pu.site_id,
      max(pu.received_at) as last_sync_at,
      (count(*) filter (where 'late_sync' = any (pu.flags) and pu.received_at >= v_day_start))::integer
        as late_syncs
    from public.punches pu
    where pu.organisation_id = p_organisation_id
      and pu.recorded_at >= v_day_start - interval '24 hours'
      and pu.site_id in (select a.site_id from a)
      and (v_all or pu.worker_id in (select private.my_reportee_ids()))
    group by pu.site_id
  ),
  b as (
    select a.*, p.first_in_at, p.last_kind, p.last_at, p.flags, p.by_supervisor,
      private.attendance_status(v_now, a.starts_at, a.ends_at, v_grace, v_no_show, p.last_kind)
        as status
    from a
    left join p on p.assignment_id = a.id
  )
  select r.id, r.shift_date, r.starts_at, r.ends_at, r.site_id, si.name, r.post_id, po.name,
    r.worker_id, btrim(w.first_name || ' ' || w.last_name), w.staff_id,
    case when v_phone then w.phone end,
    case when w.phone is not null then right(w.phone, 4) end,
    coalesce(pub.published, false),
    r.first_in_at, r.last_kind, r.last_at, coalesce(r.flags, '{}'::text[]),
    coalesce(r.by_supervisor, false),
    r.status,
    case
      when r.status in ('late', 'no_show') and r.first_in_at is null and v_now > r.starts_at then
        floor(extract(epoch from (least(v_now, r.ends_at) - r.starts_at)) / 60)::integer
      when r.first_in_at is not null
        and r.first_in_at > r.starts_at + make_interval(mins => v_grace) then
        floor(extract(epoch from (r.first_in_at - r.starts_at)) / 60)::integer
    end,
    sy.last_sync_at, coalesce(sy.late_syncs, 0),
    v_now, v_grace, v_no_show, v_zone
  from b r
  join public.workers w on w.organisation_id = p_organisation_id and w.id = r.worker_id
  join public.sites si on si.organisation_id = p_organisation_id and si.id = r.site_id
  join public.posts po on po.organisation_id = p_organisation_id and po.id = r.post_id
  left join sy on sy.site_id = r.site_id
  left join lateral (
    select rp.snapshot @> jsonb_build_array(jsonb_build_object('a', r.id::text)) as published
    from public.roster_publications rp
    where rp.organisation_id = p_organisation_id
      and rp.site_id = r.site_id
      and rp.week_start = r.shift_date - (extract(isodow from r.shift_date)::integer - 1)
    order by rp.version desc
    limit 1
  ) pub on true
  where w.end_date is null or w.end_date >= r.shift_date
  order by
    case r.status
      when 'no_show' then 1 when 'late' then 2 when 'starting' then 3 when 'on_site' then 4
      else 5
    end,
    r.starts_at, si.name, po.name, btrim(w.first_name || ' ' || w.last_name), r.id;
end;
$$;

revoke all on function private.attendance_board(uuid) from public, anon;
grant execute on function private.attendance_board(uuid) to authenticated;

-- finance and ops_manager read their reportees' balances, as a line manager does.
create or replace function private.leave_balances(
  p_organisation_id uuid,
  p_year integer,
  p_worker_ids uuid[] default null
)
returns table (
  worker_id uuid,
  leave_type_id uuid,
  granted integer,
  carried integer,
  adjusted integer,
  taken integer,
  pending integer,
  balance integer,
  available integer
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_workers uuid[];
  v_own uuid;
  v_may_ensure_past boolean := false;
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Sign in to see leave balances.' using errcode = '42501';
  end if;
  if p_year is null or p_year not between 2000 and 2100 then
    raise exception 'Choose a year between 2000 and 2100.' using errcode = '22023';
  end if;

  select m.worker_id into v_own
  from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = private.session_uid()
    and m.role = 'worker' and m.worker_id is not null;

  if v_own is not null then
    v_workers := array[v_own];
  elsif private.has_role(p_organisation_id, array['owner', 'admin', 'hr']) then
    v_may_ensure_past := true;
    select array_agg(w.id) into v_workers
    from public.workers w
    where w.organisation_id = p_organisation_id
      and (
        (p_worker_ids is null and w.status = 'active')
        or w.id = any (coalesce(p_worker_ids, '{}'::uuid[]))
      );
  elsif private.is_line_manager_in(p_organisation_id) then
    select array_agg(r.id) into v_workers
    from private.my_reportee_ids() r(id)
    join public.workers w on w.id = r.id and w.organisation_id = p_organisation_id
    where (p_worker_ids is null and w.status = 'active')
      or w.id = any (coalesce(p_worker_ids, '{}'::uuid[]));
  else
    raise exception 'Your role can''t see leave balances.' using errcode = '42501';
  end if;

  if v_workers is null or cardinality(v_workers) = 0 then
    return;
  end if;
  -- Workers and line managers ensure only the current year; past years are read-only to them
  -- (owner, admin, hr and the cron may ensure a past year).
  if v_may_ensure_past or p_year = extract(year from private.org_today(p_organisation_id))::integer then
    perform private.leave_ensure_year_core(p_organisation_id, p_year, v_workers);
  end if;

  return query
  select w.id, t.id,
    coalesce(sum(l.days) filter (where l.kind = 'grant'), 0)::integer,
    coalesce(sum(l.days) filter (where l.kind = 'carry_over'), 0)::integer,
    coalesce(sum(l.days) filter (where l.kind = 'adjustment'), 0)::integer,
    (-coalesce(sum(l.days) filter (where l.kind in ('taken', 'returned')), 0))::integer,
    private.leave_pending_days(p_organisation_id, w.id, t.id, p_year, null),
    coalesce(sum(l.days), 0)::integer,
    (coalesce(sum(l.days), 0) - private.leave_pending_days(p_organisation_id, w.id, t.id, p_year, null))::integer
  from public.workers w
  join public.leave_types t on t.organisation_id = w.organisation_id and t.status = 'active'
  left join public.leave_ledger l
    on l.organisation_id = w.organisation_id and l.worker_id = w.id and l.leave_type_id = t.id
   and l.leave_year = p_year
  where w.organisation_id = p_organisation_id and w.id = any (v_workers)
  group by w.id, t.id, t.name
  order by w.id, t.name;
end;
$$;

revoke all on function private.leave_balances(uuid, integer, uuid[]) from public, anon;
grant execute on function private.leave_balances(uuid, integer, uuid[]) to authenticated;

-- finance reads their reportees' requests. The reason and notes show for a reportee's request by
-- row (b.mine) rather than by role, so an ops_manager line manager sees them for their reportees
-- only and dates and type for everyone else, as before. For a line_manager login every row is a
-- reportee's, so nothing changes for them.
create or replace function private.leave_request_list(
  p_organisation_id uuid,
  p_statuses text[] default null,
  p_from date default null,
  p_to date default null,
  p_request_id uuid default null
)
returns table (
  id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  department_name text,
  leave_type_id uuid,
  leave_type_name text,
  counting text,
  needs_certificate boolean,
  start_date date,
  end_date date,
  leave_year integer,
  days integer,
  reason text,
  status text,
  certificate_seen boolean,
  pay_percent integer,
  pay_below_service boolean,
  created_at timestamptz,
  decided_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  line_manager_name text,
  has_line_manager boolean,
  lm_decision text,
  lm_note text,
  lm_decided_at timestamptz,
  lm_actor_name text,
  hr_decision text,
  hr_note text,
  hr_decided_at timestamptz,
  hr_actor_name text,
  can_decide_step1 boolean,
  can_decide_step2 boolean,
  can_cancel boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_full boolean;
  v_ops boolean;
  v_lm boolean;
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Sign in to see leave requests.' using errcode = '42501';
  end if;
  v_full := private.has_role(p_organisation_id, array['owner', 'admin', 'hr']);
  v_ops := private.has_role(p_organisation_id, array['ops_manager']);
  v_lm := private.is_line_manager_in(p_organisation_id);
  if not (v_full or v_ops or v_lm) then
    raise exception 'Your role can''t see leave requests.' using errcode = '42501';
  end if;

  return query
  with base as (
    select r.*, private.leave_can_decide_step1(r.organisation_id, r.worker_id) as step1_ok,
      r.worker_id in (select private.my_reportee_ids()) as mine
    from public.leave_requests r
    where r.organisation_id = p_organisation_id
      and (p_statuses is null or r.status = any (p_statuses))
      and (p_from is null or r.end_date >= p_from)
      and (p_to is null or r.start_date <= p_to)
      and (p_request_id is null or r.id = p_request_id)
      and (
        v_full or v_ops
        or r.worker_id in (select private.my_reportee_ids())
      )
  )
  select
    b.id,
    b.worker_id,
    btrim(w.first_name || ' ' || w.last_name),
    w.staff_id,
    d.name,
    b.leave_type_id,
    t.name,
    t.counting,
    t.needs_certificate,
    b.start_date,
    b.end_date,
    b.leave_year,
    b.days,
    case when v_full or b.mine or b.step1_ok then b.reason end,
    b.status,
    b.certificate_seen,
    case when v_full then coalesce(
      pay.pay_percent,
      case when t.paid then coalesce(ver.pay_percent, 0) else 0 end
    ) end,
    case when v_full then coalesce(
      pay.pay_below_service,
      coalesce(
        ver.pay_min_service_months is not null
          and private.leave_service_months(w.start_date, b.start_date) < ver.pay_min_service_months,
        false
      )
    ) end,
    b.created_at,
    b.decided_at,
    b.cancelled_at,
    case when v_full or b.mine or b.step1_ok then b.cancel_reason end,
    coalesce(
      nullif(btrim(lmw.first_name || ' ' || lmw.last_name), ''),
      nullif(btrim(lmp.full_name), '')
    ),
    private.leave_has_line_manager(b.organisation_id, b.worker_id),
    lmd.decision,
    case when v_full or b.mine or b.step1_ok then lmd.note end,
    lmd.created_at,
    nullif(btrim(lmdp.full_name), ''),
    hrd.decision,
    case when v_full or b.mine or b.step1_ok then hrd.note end,
    hrd.created_at,
    nullif(btrim(hrdp.full_name), ''),
    b.status = 'pending_line_manager' and b.step1_ok,
    b.status = 'pending_hr' and private.leave_can_decide_step2(b.organisation_id, b.worker_id),
    b.status in ('pending_line_manager', 'pending_hr', 'approved') and v_full
      and b.worker_id not in (select private.my_worker_ids())
  from base b
  join public.workers w on w.organisation_id = b.organisation_id and w.id = b.worker_id
  join public.leave_types t on t.organisation_id = b.organisation_id and t.id = b.leave_type_id
  left join public.departments d on d.organisation_id = w.organisation_id and d.id = w.department_id
  left join public.workers lmw
    on lmw.organisation_id = w.organisation_id and lmw.id = w.line_manager_worker_id
  left join public.memberships lmm
    on lmm.organisation_id = w.organisation_id and lmm.id = w.line_manager_membership_id
  left join public.profiles lmp on lmp.user_id = lmm.user_id
  left join public.leave_decisions lmd on lmd.request_id = b.id and lmd.step = 'line_manager'
  left join public.profiles lmdp on lmdp.user_id = lmd.actor
  left join public.leave_decisions hrd on hrd.request_id = b.id and hrd.step = 'hr'
  left join public.profiles hrdp on hrdp.user_id = hrd.actor
  left join public.leave_request_pay pay on v_full and pay.request_id = b.id
  left join lateral (
    select e.pay_percent, e.pay_min_service_months
    from public.leave_entitlements e
    where v_full and e.leave_type_id = b.leave_type_id and e.effective_from <= b.start_date
      and (e.effective_to is null or e.effective_to >= b.start_date)
    limit 1
  ) ver on true
  order by b.start_date, w.last_name, w.first_name, b.id
  limit 500;
end;
$$;

revoke all on function private.leave_request_list(uuid, text[], date, date, uuid) from public, anon;
grant execute on function private.leave_request_list(uuid, text[], date, date, uuid) to authenticated;

-- The role gate admits a line manager of any role; a request outside the caller's reach is still skipped.
create or replace function private.bulk_approve_leave(
  p_organisation_id uuid,
  p_request_ids uuid[],
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_missing integer;
  v_reader boolean;
  v_row record;
  v_code text;
  v_reason text;
  v_step text;
  v_result jsonb;
  v_count integer;
  v_version public.leave_entitlements%rowtype;
  v_state text;
  v_message text;
  v_approved jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_out jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not (
      private.has_role(
        p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager', 'line_manager']
      )
      or private.is_line_manager_in(p_organisation_id)
    ) then
    raise exception 'Your role can''t decide leave.' using errcode = '42501';
  end if;
  v_ids := private.list_bulk_ids(p_request_ids);

  select count(*) into v_missing
  from unnest(v_ids) as x (id)
  where not exists (
    select 1 from public.leave_requests r
    where r.organisation_id = p_organisation_id and r.id = x.id
  );
  if v_missing > 0 then
    raise exception 'Nothing was approved: % of the requests selected aren''t in this company.', v_missing
      using errcode = 'MLLB2';
  end if;

  -- Who may read every request's name (the leave list's own rule); a line manager reads only
  -- their reportees', so a request outside their scope is skipped without its name.
  v_reader := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);

  begin
    for v_row in
      select r.id, r.worker_id, r.status, r.days, r.start_date, r.end_date, r.certificate_seen,
        t.id as type_id, t.name as type_name, t.counting, t.needs_certificate, t.paid,
        nullif(btrim(concat_ws(' ', w.first_name, w.last_name)), '') as worker_name,
        w.staff_id, w.start_date as worker_start
      from unnest(v_ids) as x (id)
      join public.leave_requests r on r.organisation_id = p_organisation_id and r.id = x.id
      join public.leave_types t on t.id = r.leave_type_id
      join public.workers w on w.organisation_id = r.organisation_id and w.id = r.worker_id
      order by r.start_date, worker_name, r.id
    loop
      v_code := null;
      v_reason := null;
      v_step := null;

      -- A request the caller can't read (not a reader role, not their reportee's, not their own)
      -- is "not found", with no details (as approve_clean_timesheet_lines; security review L1).
      if not (
        v_reader
        or v_row.worker_id in (select private.my_reportee_ids())
        or v_row.worker_id in (select private.my_worker_ids())
      ) then
        v_skipped := v_skipped || jsonb_build_object('id', v_row.id, 'code', 'not_found');
        continue;
      end if;

      if v_row.worker_id in (select private.my_worker_ids()) then
        v_code := 'own';
      elsif v_row.status = 'pending_line_manager' then
        v_step := 'line_manager';
        if not private.leave_can_decide_step1(p_organisation_id, v_row.worker_id) then
          v_code := 'not_yours';
        end if;
      elsif v_row.status = 'pending_hr' then
        v_step := 'hr';
        if not private.leave_can_decide_step2(p_organisation_id, v_row.worker_id) then
          v_code := 'not_yours';
        elsif v_row.needs_certificate and not v_row.certificate_seen then
          v_code := 'certificate';
        end if;
      else
        v_code := 'decided';
      end if;

      -- Needs a look first: the working days changed, or paid leave the service doesn't pay.
      if v_code is null then
        select c.days into v_count
        from private.leave_count_days(
          p_organisation_id, v_row.worker_id, v_row.counting, v_row.start_date, v_row.end_date
        ) c;
        if coalesce(v_count, 0) <> v_row.days then
          v_code := 'recount';
          v_reason := format('Now %s working days; the request says %s.', coalesce(v_count, 0), v_row.days);
        end if;
      end if;
      if v_code is null and v_step = 'hr' and v_row.paid then
        v_version := private.leave_version_on(v_row.type_id, v_row.start_date);
        if v_version.pay_min_service_months is not null
          and private.leave_service_months(v_row.worker_start, v_row.start_date)
            < v_version.pay_min_service_months then
          v_code := 'pay_below_service';
        end if;
      end if;

      if v_code is null then
        begin
          if v_step = 'line_manager' then
            v_result := private.decide_leave_line_manager(
              p_organisation_id, v_row.id, 'approved', null, false
            );
          else
            v_result := private.decide_leave_hr(
              p_organisation_id, v_row.id, 'approved', null, false, false
            );
          end if;
        exception when others then
          get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
          v_code := 'refused';
          -- The single decisions' own refusals are plain English; anything else gets a fixed text.
          v_reason := case
            when v_state in ('MLLQ2', 'MLLQ4', 'MLLQ6', 'MLLQ7', 'MLTA5', '22023', '42501', 'P0002')
              then v_message
            else 'This request couldn''t be approved here. Open it to decide.'
          end;
        end;
      end if;

      if v_code is not null then
        v_skipped := v_skipped || jsonb_build_object(
          'id', v_row.id,
          'code', v_code,
          'reason', v_reason,
          'worker_name', case when v_code = 'not_yours' and not v_reader then null else v_row.worker_name end,
          'staff_id', case when v_code = 'not_yours' and not v_reader then null else v_row.staff_id end,
          'leave_type', v_row.type_name,
          'start_date', v_row.start_date,
          'end_date', v_row.end_date
        );
        continue;
      end if;

      v_approved := v_approved || jsonb_build_object(
        'id', v_row.id,
        'worker_id', v_row.worker_id,
        'worker_name', v_row.worker_name,
        'staff_id', v_row.staff_id,
        'leave_type', v_row.type_name,
        'start_date', v_row.start_date,
        'end_date', v_row.end_date,
        'step', v_step,
        'status', v_result ->> 'status',
        'days', coalesce((v_result ->> 'days')::integer, v_row.days),
        'balance_after', case when v_step = 'hr' then (v_result ->> 'balance_after')::integer end,
        'opened_shifts', case
          when v_step = 'hr' then coalesce(jsonb_array_length(v_result -> 'open_shifts'), 0)
          else 0
        end
      );
    end loop;

    if not coalesce(p_dry_run, false) and jsonb_array_length(v_approved) > 0 then
      perform private.log_audit_impl(
        p_organisation_id, 'leave.bulk_approved', 'leave_requests', null, null,
        jsonb_build_object(
          'approved', jsonb_array_length(v_approved),
          'skipped', jsonb_array_length(v_skipped),
          'request_ids', (select coalesce(jsonb_agg(a -> 'id'), '[]'::jsonb)
                          from jsonb_array_elements(v_approved) a)
        ),
        null
      );
    end if;
    v_out := jsonb_build_object(
      'dry_run', coalesce(p_dry_run, false), 'approved', v_approved, 'skipped', v_skipped
    );
    if coalesce(p_dry_run, false) then
      -- The preview: undo every write in this block (variables keep their values).
      raise exception 'preview' using errcode = 'MLLBP';
    end if;
  exception when sqlstate 'MLLBP' then
    null;
  end;
  return v_out;
end;
$$;

revoke all on function private.bulk_approve_leave(uuid, uuid[], boolean) from public, anon;
grant execute on function private.bulk_approve_leave(uuid, uuid[], boolean) to authenticated;

-- My team: any manager role named as a line manager (reportees and their sites only).
create or replace function private.team_shifts(p_organisation_id uuid, p_from date, p_to date)
returns table (
  assignment_id uuid,
  worker_id uuid,
  shift_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  site_id uuid,
  site_name text,
  post_id uuid,
  post_name text,
  can_remove boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Only line managers see their team''s shifts.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 61 then
    raise exception 'Ask for 62 days or fewer at a time.' using errcode = '22023';
  end if;
  return query
  select a.id, a.worker_id, a.shift_date, a.starts_at, a.ends_at, a.site_id, si.name, s.post_id,
    po.name,
    a.site_id in (select private.line_manager_site_ids()) and a.starts_at > now()
  from public.shift_assignments a
  join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
  join public.posts po on po.organisation_id = s.organisation_id and po.id = s.post_id
  join public.sites si on si.organisation_id = a.organisation_id and si.id = a.site_id
  where a.organisation_id = p_organisation_id
    and a.status = 'assigned'
    and a.shift_date between p_from and p_to
    and a.worker_id in (select private.my_reportee_ids())
    and a.worker_id not in (select private.my_worker_ids())
  order by a.starts_at, a.id
  limit 2000;
end;
$$;

revoke all on function private.team_shifts(uuid, date, date) from public, anon;
grant execute on function private.team_shifts(uuid, date, date) to authenticated;

-- My team: any manager role named as a line manager (reportees and their sites only).
create or replace function private.team_open_shifts(p_organisation_id uuid, p_from date, p_to date)
returns table (
  post_id uuid,
  post_name text,
  site_id uuid,
  site_name text,
  shift_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  required_count integer,
  assigned_count integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_from date;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Only line managers see their team''s open shifts.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 30 then
    raise exception 'Ask for 31 days or fewer at a time.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.organisations o where o.id = p_organisation_id and o.shifts_enabled
  ) then
    return;
  end if;
  v_from := greatest(p_from, private.org_today(p_organisation_id));
  if v_from > p_to then
    return;
  end if;
  return query
  select p.id, r.post_name, si.id, si.name, d.day::date, r.starts_at, r.ends_at,
    r.required_count, coalesce(n.assigned, 0)::integer
  from public.posts p
  join public.sites si
    on si.organisation_id = p.organisation_id and si.id = p.site_id and si.status = 'active'
  cross join generate_series(v_from::timestamp, p_to::timestamp, interval '1 day') as d (day)
  cross join lateral private.post_day_requirement(p_organisation_id, p.id, d.day::date) r
  left join public.shifts s
    on s.organisation_id = p.organisation_id and s.post_id = p.id and s.shift_date = d.day::date
  left join lateral (
    select count(*) as assigned
    from public.shift_assignments a
    where a.organisation_id = p.organisation_id and a.shift_id = s.id and a.status = 'assigned'
  ) n on true
  where p.organisation_id = p_organisation_id
    and p.site_id in (select private.line_manager_site_ids())
    and (s.id is null or s.status <> 'cancelled')
    and r.starts_at > now()
    and coalesce(n.assigned, 0) < r.required_count
  order by r.starts_at, r.post_name, p.id
  limit 300;
end;
$$;

revoke all on function private.team_open_shifts(uuid, date, date) from public, anon;
grant execute on function private.team_open_shifts(uuid, date, date) to authenticated;

-- My team: any manager role named as a line manager (reportees and their sites only).
create or replace function private.team_leave_open_shifts(p_organisation_id uuid)
returns table (
  request_id uuid,
  assignment_id uuid,
  shift_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  site_id uuid,
  site_name text,
  post_id uuid,
  post_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Only line managers see their team''s leave cover.' using errcode = '42501';
  end if;
  return query
  select r.id, o.assignment_id, o.shift_date, o.starts_at, o.ends_at, o.site_id, o.site_name,
    o.post_id, o.post_name
  from public.leave_requests r
  cross join lateral private.leave_shifts_to_open(
    r.organisation_id, r.worker_id, r.start_date, r.end_date
  ) o
  where r.organisation_id = p_organisation_id
    and r.status = 'pending_line_manager'
    and r.worker_id in (select private.my_reportee_ids())
    and private.leave_can_decide_step1(r.organisation_id, r.worker_id)
  order by r.id, o.starts_at, o.assignment_id
  limit 2000;
end;
$$;

revoke all on function private.team_leave_open_shifts(uuid) from public, anon;
grant execute on function private.team_leave_open_shifts(uuid) to authenticated;

-- My team's Assign shift: reportees only, never the caller, at the reportees' sites.
create or replace function private.roster_may_assign(p_organisation_id uuid, p_worker_id uuid, p_site_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and p_organisation_id is not null
    and (
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
      or (
        private.is_line_manager_in(p_organisation_id)
        and p_worker_id in (select private.my_reportee_ids())
        and p_worker_id not in (select private.my_worker_ids())
        and p_site_id in (select private.line_manager_site_ids())
      )
    )
$$;

revoke all on function private.roster_may_assign(uuid, uuid, uuid) from public, anon, authenticated;

-- The line manager's refusal text for any manager role without roster rights.
create or replace function private.roster_assert_may_assign(p_organisation_id uuid, p_worker_id uuid, p_site_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  if private.roster_may_assign(p_organisation_id, p_worker_id, p_site_id) then
    return;
  end if;
  if private.is_line_manager_in(p_organisation_id) then
    raise exception 'You can assign only people who report to you, at your team''s sites.'
      using errcode = '42501';
  end if;
  raise exception 'Your role can''t change rosters.' using errcode = '42501';
end;
$$;

revoke all on function private.roster_assert_may_assign(uuid, uuid, uuid) from public, anon, authenticated;

-- The role gate admits a line manager of any role; private.roster_assert_may_assign still narrows to reportees.
create or replace function private.assign_worker_to_shift(
  p_organisation_id uuid,
  p_post_id uuid,
  p_shift_date date,
  p_worker_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_shift_id uuid;
  v_site_id uuid;
  v_id uuid;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not (
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
      or private.is_line_manager_in(p_organisation_id)
    ) then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  if p_shift_date is null then
    raise exception 'Choose a day.' using errcode = '22023';
  end if;
  select p.site_id into v_site_id
  from public.posts p
  where p.id = p_post_id and p.organisation_id = p_organisation_id;
  if v_site_id is null then
    raise exception 'That post wasn''t found.' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.workers w where w.id = p_worker_id and w.organisation_id = p_organisation_id
  ) then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.roster_assert_may_assign(p_organisation_id, p_worker_id, v_site_id);

  -- Shared with other assigns at the site, exclusive with copy_last_week, so a copy and a
  -- hand assignment on one site never interleave.
  perform pg_advisory_xact_lock_shared(hashtextextended('roster_copy:' || v_site_id::text, 0));
  v_shift_id := private.materialise_shift(p_organisation_id, p_post_id, p_shift_date);
  -- The guard fills the site, day and times, and checks everything else (approved leave too).
  insert into public.shift_assignments (
    organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at
  )
  values (
    p_organisation_id, v_shift_id, v_site_id, p_shift_date, p_worker_id,
    now(), now() + interval '1 minute'
  )
  returning id into v_id;

  return jsonb_build_object(
    'assignment_id', v_id,
    'shift_id', v_shift_id,
    'mapped', private.mapped_to_site(p_organisation_id, p_worker_id, v_site_id, p_shift_date)
  );
end;
$$;

revoke all on function private.assign_worker_to_shift(uuid, uuid, date, uuid) from public, anon;
grant execute on function private.assign_worker_to_shift(uuid, uuid, date, uuid) to authenticated;

-- The role gate admits a line manager of any role; private.roster_assert_may_assign still narrows to reportees.
create or replace function private.remove_assignment(
  p_organisation_id uuid,
  p_assignment_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.shift_assignments%rowtype;
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
begin
  if private.session_uid() is null or p_organisation_id is null
    or not (
      private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
      or private.is_line_manager_in(p_organisation_id)
    ) then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  select * into v_row
  from public.shift_assignments a
  where a.id = p_assignment_id and a.organisation_id = p_organisation_id
  for update;
  if not found then
    raise exception 'That assignment wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.roster_assert_may_assign(p_organisation_id, v_row.worker_id, v_row.site_id);
  -- A line manager (not owner, admin or ops_manager) takes people off shifts that haven't
  -- started only, so a started or finished shift (and a no-show on it) can't be hidden.
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
    and v_row.starts_at <= now() then
    raise exception 'This shift has started. Ask ops to change it.' using errcode = 'MLRS6';
  end if;
  if v_row.status = 'removed' then
    raise exception 'This assignment was already removed.' using errcode = 'MLRS8';
  end if;
  if v_reason is not null and (
    char_length(v_reason) > 500 or v_reason ~ '[\x01-\x1f\x7f-\x9f<>]' or v_reason ~* '(://|www\.)'
  ) then
    raise exception 'Keep the reason to 500 characters of plain text, without web addresses.'
      using errcode = 'MLRS0';
  end if;

  update public.shift_assignments a
  set status = 'removed',
    removed_at = now(),
    removed_by = private.session_uid(),
    removed_reason = v_reason
  where a.id = p_assignment_id;

  return jsonb_build_object(
    'assignment_id', p_assignment_id,
    'shift_id', v_row.shift_id,
    'worker_id', v_row.worker_id,
    'shift_date', v_row.shift_date
  );
end;
$$;

revoke all on function private.remove_assignment(uuid, uuid, text) from public, anon;
grant execute on function private.remove_assignment(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Staff queries: a line manager of any manager role
-- ---------------------------------------------------------------------------

-- finance and ops_manager count as managers for queries while someone reports to them;
-- private.staff_query_manager_may and raise_staff_query narrow them to their reportees.
create or replace function private.staff_query_manager_role(p_organisation_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.role::text
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and (
      m.role in ('owner', 'admin', 'hr', 'line_manager')
      or (
        m.role in ('finance', 'ops_manager')
        and private.is_line_manager_in(p_organisation_id)
      )
    )
  order by array_position(
    array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'], m.role::text
  )
  limit 1
$$;

revoke all on function private.staff_query_manager_role(uuid) from public, anon, authenticated;

-- Owner, admin and hr always; any other manager role for their reportees or as the raiser.
create or replace function private.staff_query_manager_may(
  p_role text,
  p_worker_id uuid,
  p_raised_by uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_role is not null and (
    p_role in ('owner', 'admin', 'hr')
    or p_worker_id in (select private.my_reportee_ids())
    or p_raised_by = (select private.session_uid())
  )
$$;

revoke all on function private.staff_query_manager_may(text, uuid, uuid) from public, anon, authenticated;

-- Any manager role other than owner, admin and hr raises queries for their reportees only.
create or replace function private.raise_staff_query(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_kind text,
  p_subject text,
  p_body text,
  p_reply_by date
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_role text;
  v_status public.worker_status;
  v_today date;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in again to raise a query.' using errcode = '42501';
  end if;
  v_role := private.staff_query_manager_role(p_organisation_id);
  if v_role is null then
    raise exception 'Your role can''t raise queries.' using errcode = '42501';
  end if;
  select w.status into v_status
  from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  if v_status is null then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  if v_role not in ('owner', 'admin', 'hr')
    and p_worker_id not in (select private.my_reportee_ids()) then
    raise exception 'You can raise queries only for people who report to you.' using errcode = 'MLQY2';
  end if;
  if private.staff_query_is_self(p_organisation_id, p_worker_id) then
    raise exception 'You can''t raise a query about yourself.' using errcode = 'MLQY4';
  end if;
  if v_status = 'ended' then
    raise exception 'This employee has left.' using errcode = 'MLQY3';
  end if;
  if p_kind is null
    or p_kind not in ('lateness', 'absence_without_leave', 'conduct', 'performance', 'other')
    or not private.staff_query_text_ok(p_subject, 3, 120, false)
    or not private.staff_query_text_ok(p_body, 3, 2000, true) then
    raise exception 'Check the query''s type, subject and text.' using errcode = 'MLQY1';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_reply_by is null or p_reply_by < v_today or p_reply_by > v_today + 60 then
    raise exception 'Choose a reply-by date from today to 60 days ahead.' using errcode = 'MLQY5';
  end if;

  insert into public.staff_queries (
    organisation_id, worker_id, raised_by, raised_by_name, kind, subject, body, reply_by
  )
  values (
    p_organisation_id, p_worker_id, v_uid, private.staff_query_actor_name(p_organisation_id),
    p_kind, p_subject, p_body, p_reply_by
  )
  returning id into v_id;

  perform private.log_audit_impl(
    p_organisation_id,
    'people.query_raised',
    'staff_queries',
    v_id,
    null,
    jsonb_build_object('worker_id', p_worker_id, 'kind', p_kind, 'reply_by', p_reply_by),
    null
  );
  return v_id;
end;
$$;

revoke all on function private.raise_staff_query(uuid, uuid, text, text, text, date) from public, anon;
grant execute on function private.raise_staff_query(uuid, uuid, text, text, text, date) to authenticated;

-- The raiser reads their query while still a manager of any role (as staff_queries_select below).
create or replace function private.my_staff_query_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select q.id
  from public.staff_queries q
  -- Only the caller's own companies are scanned (security review L1), then the read rule.
  where q.organisation_id in (select private.user_org_ids())
    and (
      q.organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
      or q.worker_id in (select private.my_reportee_ids())
      or q.worker_id in (select private.my_worker_ids())
      or (
        q.raised_by = (select private.session_uid())
        and q.organisation_id in (
          select private.role_org_ids(
            array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']
          )
        )
      )
    )
$$;

revoke all on function private.my_staff_query_ids() from public, anon;
grant execute on function private.my_staff_query_ids() to authenticated, service_role;

alter policy staff_queries_select on public.staff_queries
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
    or worker_id in (select private.my_reportee_ids())
    or worker_id in (select private.my_worker_ids())
    or (
      raised_by = (select private.session_uid())
      and organisation_id in (
        select private.role_org_ids(
          array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']
        )
      )
    )
  );

comment on policy staff_queries_select on public.staff_queries is
  'Owner, admin and hr read every query; the worker''s current line manager (any manager role) reads their reportees'' queries; the raiser reads theirs while still a manager in the company; the worker reads their own (slices 4.6, U.5).';

-- ---------------------------------------------------------------------------
-- 4. Punches and selfies: not for a finance line manager (security review M1)
-- ---------------------------------------------------------------------------
-- The reportee branch of these two policies would now admit a finance line manager, though the
-- app never shows finance a selfie (SELFIE_READERS) and the selfie notice names managers who run
-- the work and HR. Finance keeps reading their own punches; their reportees' hours reach them
-- through the definer reads (timesheet days, the live board), which never return a location or
-- a selfie. Everything else is as 20261120190000_punches.sql has it.

alter policy punches_select on public.punches
  using (
    worker_id in (select private.my_worker_ids())
    or organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager', 'hr']))
    or (
      worker_id in (select private.my_reportee_ids())
      and organisation_id not in (select private.role_org_ids(array['finance']))
    )
  );

alter policy punch_photos_select on storage.objects
  using (
    bucket_id = 'punch-photos'
    and exists (
      select 1
      from public.punches p
      where p.selfie_path = objects.name
        and (
          p.organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager', 'hr']))
          or (
            p.worker_id in (select private.my_reportee_ids())
            and p.organisation_id not in (select private.role_org_ids(array['finance']))
          )
        )
    )
  );
