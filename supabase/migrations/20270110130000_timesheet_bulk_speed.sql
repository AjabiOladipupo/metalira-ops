-- Approving, adjusting and reopening many timesheet days (docs/PHASE_4.md "Bulk decisions in one
-- check"; owner, 23 Dec 2026: "Yes, build the lasting speed fix and merge").
--
-- approve_clean_timesheet_lines, bulk_adjust_timesheet_lines and bulk_reopen_timesheet_lines asked who
-- the person is and whose days they may decide 8 to 17 times for every day. The answer is the same for
-- all of a call's days, so it is now worked out once, after the people's locks are taken and their days
-- brought up to date, and kept while nothing behind it changes: each day asks once whether the session
-- still counts and whether the rows behind the answer are the same ones, and works it out again when
-- not. A role, a line manager or a session that ends in the middle of a call ends it for the days left,
-- as before. What depends on the day (its status, its punches, the pay period, the payroll run, the
-- invoice, the preview's pin) is still checked for each day, in the same order and with the same codes.
--
-- What is written doesn't change: timesheet_approve_one, timesheet_record_decision and every trigger's
-- effect are as they were. The single approve, reject, adjust and reopen keep their own functions,
-- untouched: the two bodies the bulk functions shared with them are copied here without the questions
-- about the person, and tests/rls/timesheet-bulk-speed.test.ts holds each copy to the single's text.
--
-- Every function is made from its current text, which is checked part by part, so another version stops
-- the migration.

create function private.patched_function(p_function regprocedure, p_parts text[])
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_def text := pg_get_functiondef(p_function);
begin
  for i in 1 .. array_length(p_parts, 1) loop
    if (length(v_def) - length(replace(v_def, p_parts[i][1], ''))) / length(p_parts[i][1]) <> 1 then
      raise exception '% is not the definition expected (part %)', p_function, i;
    end if;
    v_def := replace(v_def, p_parts[i][1], p_parts[i][2]);
  end loop;
  return v_def;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Who did it, on a decision and a correction
-- ---------------------------------------------------------------------------------------------

-- private.session_uid() is auth.uid(), or null when the session doesn't count (revoked, banned). The
-- guards then took auth.uid() next, so coalesce(session_uid(), auth.uid(), x) has always been
-- coalesce(auth.uid(), x): the same actor, whatever the session. The test writes with both.
do $$
declare
  v_part constant text[] := array[array[
    'coalesce(private.session_uid(), auth.uid(), new.actor_id)', 'coalesce(auth.uid(), new.actor_id)'
  ]];
begin
  execute private.patched_function('private.timesheet_decisions_guard()', v_part);
  execute private.patched_function('private.timesheet_corrections_guard()', v_part);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. The single correction's and reopen's bodies, for a caller already checked
-- ---------------------------------------------------------------------------------------------

do $$
begin
  execute private.patched_function(
    'private.timesheet_correction_apply(uuid, uuid, text, timestamptz, integer, integer, uuid, text, boolean)',
    array[
      array['FUNCTION private.timesheet_correction_apply(', 'FUNCTION private.timesheet_correction_apply_checked('],
      array['p_check_pair boolean)', 'p_check_pair boolean, p_uid uuid)'],
      array['v_uid uuid := private.session_uid();', 'v_uid uuid := p_uid;'],
      array[$a$  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;
  -- Security review L3 (5 Dec 2026): a role hiding Timesheets corrects nothing (MLAR1).
  perform private.assert_area_visible(p_organisation_id, 'timesheets');
$a$, ''],
      array[$a$  if v_line.worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'You can''t correct your own timesheet.' using errcode = 'MLTS1';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
    and v_line.worker_id not in (select private.my_reportee_ids()) then
    raise exception 'You can correct only the timesheets of people who report to you.'
      using errcode = '42501';
  end if;
$a$, '']
    ]
  );
  execute private.patched_function(
    'private.timesheet_reopen_apply(uuid, uuid, text, boolean)',
    array[
      array['FUNCTION private.timesheet_reopen_apply(', 'FUNCTION private.timesheet_reopen_apply_checked('],
      array['p_rebuild boolean)', 'p_rebuild boolean, p_uid uuid)'],
      array['v_uid uuid := private.session_uid();', 'v_uid uuid := p_uid;'],
      array[$a$  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t reopen timesheets.' using errcode = '42501';
  end if;
$a$, ''],
      array[$a$  perform private.timesheet_assert_decider(p_organisation_id, v_line.worker_id);
$a$, '']
    ]
  );
end;
$$;

revoke all on function private.timesheet_correction_apply_checked(
  uuid, uuid, text, timestamptz, integer, integer, uuid, text, boolean, uuid
) from public, anon, authenticated, service_role;
revoke all on function private.timesheet_reopen_apply_checked(uuid, uuid, text, boolean, uuid)
  from public, anon, authenticated, service_role;

comment on function private.timesheet_correction_apply_checked(
  uuid, uuid, text, timestamptz, integer, integer, uuid, text, boolean, uuid
) is
  'private.timesheet_correction_apply without its questions about the person: only for bulk_adjust_timesheet_lines, which asks them once a call. Change the two together.';
comment on function private.timesheet_reopen_apply_checked(uuid, uuid, text, boolean, uuid) is
  'private.timesheet_reopen_apply without its questions about the person: only for bulk_reopen_timesheet_lines, which asks them once a call. Change the two together.';

-- ---------------------------------------------------------------------------------------------
-- 3. Who the person is and whose days these are to them
-- ---------------------------------------------------------------------------------------------

-- Changes when anything about the person changes that timesheet_asked reads: the session (asked as every
-- policy asks it), their memberships and custom roles, their own worker records, their clock-in links
-- and the company's switches. xmin is the row's version. plpgsql, to keep its plan from day to day.
create function private.timesheet_asker_mark(p_organisation_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return concat_ws('|',
    coalesce(private.session_uid()::text, 'none'),
    (select o.xmin::text from public.organisations o where o.id = p_organisation_id),
    (select string_agg(concat_ws(':', m.id, m.xmin, r.xmin, w.xmin), ',' order by m.id)
     from public.memberships m
     left join public.custom_roles r
       on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
     left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
     where m.user_id = auth.uid()),
    (select string_agg(concat_ws(':', l.id, l.xmin), ',' order by l.id)
     from public.manager_clock_links l where l.manager_user_id = auth.uid())
  );
end;
$$;

-- One statement, so the answers and the marks they stand on are of the same moment.
create function private.timesheet_asked(
  p_organisation_id uuid,
  p_worker_ids uuid[],
  out mark text,
  -- Each worker's row version: a new line manager changes it.
  out workers jsonb,
  -- Owner, admin or operations manager: everyone's days.
  out everyone boolean,
  -- The role hides Timesheets, or the company switched it off.
  out hidden boolean,
  out own uuid[],
  out reports uuid[],
  out decides uuid[]
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    private.timesheet_asker_mark(p_organisation_id),
    (select coalesce(jsonb_object_agg(w.id, w.xmin::text), '{}'::jsonb)
     from public.workers w where w.id = any (p_worker_ids)),
    private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']),
    private.member_area_hidden(p_organisation_id, private.session_uid(), 'timesheets'),
    array(select private.my_identity_worker_ids()),
    array(select private.my_reportee_ids()),
    array(
      select d.id from private.timesheet_decidable_worker_ids(p_organisation_id) as d (id)
      where d.id = any (p_worker_ids)
    )
$$;

create function private.timesheet_asked_still(
  p_organisation_id uuid, p_worker_id uuid, p_mark text, p_workers jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return private.timesheet_asker_mark(p_organisation_id) = p_mark
    and (select w.xmin::text from public.workers w where w.id = p_worker_id)
      is not distinct from (p_workers ->> p_worker_id::text);
end;
$$;

revoke all on function private.timesheet_asker_mark(uuid) from public, anon, authenticated, service_role;
revoke all on function private.timesheet_asked(uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function private.timesheet_asked_still(uuid, uuid, text, jsonb)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. The three bulk functions
-- ---------------------------------------------------------------------------------------------

do $$
begin
  execute private.patched_function(
    'private.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean, uuid)',
    array[
      array[$a$  v_workers uuid[];
$a$, $b$  v_workers uuid[];
  v_listed uuid[];
  v_asked record;
$b$],
      array[$a$    and private.timesheet_can_decide(p_organisation_id, l.worker_id);
$a$, $b$    and l.worker_id in (select private.timesheet_decidable_worker_ids(p_organisation_id));
$b$],
      array[$a$    for v_row in
      select u.id as line_id,$a$, $b$    -- Whose days these are to the person, under the locks.
    v_listed := array(
      select distinct l.worker_id from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = any (v_ids)
    );
    select * into v_asked from private.timesheet_asked(p_organisation_id, v_listed);

    for v_row in
      select u.id as line_id,$b$],
      array['v_row.worker_id in (select private.my_reportee_ids())', 'v_row.worker_id = any (v_asked.reports)'],
      array['v_row.worker_id in (select private.my_identity_worker_ids())', 'v_row.worker_id = any (v_asked.own)'],
      array[$a$      v_code := case
        when v_line.worker_id in (select private.my_identity_worker_ids()) then$a$, $b$      if not private.timesheet_asked_still(
        p_organisation_id, v_line.worker_id, v_asked.mark, v_asked.workers
      ) then
        select * into v_asked from private.timesheet_asked(p_organisation_id, v_listed);
      end if;
      v_code := case
        when v_line.worker_id = any (v_asked.own) then$b$],
      array['when not private.timesheet_can_decide(p_organisation_id, v_line.worker_id) then',
        'when v_line.worker_id <> all (v_asked.decides) then']
    ]
  );

  execute private.patched_function(
    'private.bulk_adjust_timesheet_lines(uuid, uuid[], text, time, time, integer, integer, text, boolean, boolean, uuid)',
    array[
      array[$a$  v_workers uuid[];
$a$, $b$  v_workers uuid[];
  v_listed uuid[];
  v_asked record;
$b$],
      array[$a$    -- Days the caller may read first,$a$, $b$    -- Who the person is and whose days these are to them, under the locks.
    v_listed := array(
      select distinct l.worker_id from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = any (v_ids)
    );
    select * into v_asked from private.timesheet_asked(p_organisation_id, v_listed);

    -- Days the caller may read first,$b$],
      array['when v_line.worker_id in (select private.my_identity_worker_ids()) then', 'when v_line.worker_id = any (v_asked.own) then'],
      array['when not v_wide and v_line.worker_id not in (select private.my_reportee_ids())', 'when not v_wide and v_line.worker_id <> all (v_asked.reports)'],
      array[$a$          -- Each row goes through the single correction's checks;$a$, $b$          -- As it is now that the day is locked, where the single correction asks it.
          if v_code is null then
            if not private.timesheet_asked_still(
              p_organisation_id, v_before.worker_id, v_asked.mark, v_asked.workers
            ) then
              select * into v_asked from private.timesheet_asked(p_organisation_id, v_listed);
            end if;
            if v_asked.hidden then
              perform private.assert_area_visible(p_organisation_id, 'timesheets');
            end if;
            v_code := case
              when v_before.worker_id = any (v_asked.own) then 'own'
              when not v_asked.everyone and v_before.worker_id <> all (v_asked.reports)
                then 'not_yours'
            end;
          end if;

          -- Each row goes through the single correction's checks;$b$],
      array[$a$              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_clock_in', v_in, null, null, null,
                v_reason, false
              );$a$, $b$              perform private.timesheet_correction_apply_checked(
                p_organisation_id, v_before.id, 'set_clock_in', v_in, null, null, null,
                v_reason, false, v_uid
              );$b$],
      array[$a$              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_clock_out', v_out, null, null, null,
                v_reason, false
              );$a$, $b$              perform private.timesheet_correction_apply_checked(
                p_organisation_id, v_before.id, 'set_clock_out', v_out, null, null, null,
                v_reason, false, v_uid
              );$b$],
      array[$a$              perform private.timesheet_correction_apply(
                p_organisation_id, v_before.id, 'set_minutes', null, p_minutes,
                coalesce(p_ot_minutes, 0), null, v_reason, false
              );$a$, $b$              perform private.timesheet_correction_apply_checked(
                p_organisation_id, v_before.id, 'set_minutes', null, p_minutes,
                coalesce(p_ot_minutes, 0), null, v_reason, false, v_uid
              );$b$],
      array[$a$            if not private.timesheet_can_decide(p_organisation_id, v_line.worker_id) then$a$, $b$            if not private.timesheet_asked_still(
              p_organisation_id, v_line.worker_id, v_asked.mark, v_asked.workers
            ) then
              select * into v_asked from private.timesheet_asked(p_organisation_id, v_listed);
            end if;
            if v_line.worker_id <> all (v_asked.decides) then$b$]
    ]
  );

  execute private.patched_function(
    'private.bulk_reopen_timesheet_lines(uuid, uuid[], text, boolean, uuid, jsonb)',
    array[
      array[$a$  v_workers uuid[];
$a$, $b$  v_workers uuid[];
  v_listed uuid[];
  v_asked record;
$b$],
      array[$a$    and private.timesheet_can_decide(p_organisation_id, l.worker_id);
$a$, $b$    and l.worker_id in (select private.timesheet_decidable_worker_ids(p_organisation_id));
$b$],
      array[$a$    for v_row in
      select q.*$a$, $b$    -- Who the person is and whose days these are to them, under the locks.
    v_listed := array(
      select distinct l.worker_id from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = any (v_ids)
    );
    select * into v_asked from private.timesheet_asked(p_organisation_id, v_listed);

    for v_row in
      select q.*$b$],
      array[$a$      v_code := case
        when v_line.worker_id in (select private.my_identity_worker_ids()) then$a$, $b$      if not private.timesheet_asked_still(
        p_organisation_id, v_line.worker_id, v_asked.mark, v_asked.workers
      ) then
        select * into v_asked from private.timesheet_asked(p_organisation_id, v_listed);
      end if;
      v_code := case
        when v_line.worker_id = any (v_asked.own) then$b$],
      array['when not private.timesheet_can_decide(p_organisation_id, v_line.worker_id) then', 'when v_line.worker_id <> all (v_asked.decides) then'],
      array[$a$      if v_code is null then
        begin
          v_applied := private.timesheet_reopen_apply(
            p_organisation_id, v_line.id, v_reason, false
          );$a$, $b$      -- The single reopen's own role check.
      if v_code is null and not v_asked.everyone then
        v_code := 'not_yours';
      end if;

      if v_code is null then
        begin
          v_applied := private.timesheet_reopen_apply_checked(
            p_organisation_id, v_line.id, v_reason, false, v_uid
          );$b$]
    ]
  );
end;
$$;

drop function private.patched_function(regprocedure, text[]);
