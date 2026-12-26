-- Slice 4.2b: stand-ins (docs/PHASE_12_WAVE_4.md "What 4.2b built"; owner's answer 14). A manager
-- names another manager, for up to 30 days, to decide for them: leave, expense claims (line manager
-- and extra steps), timesheet days and shift requests. Never the Finance step, payroll or bank.
-- With no stand-in row nothing behaves differently.
--
-- How it works: the existing decision functions run unchanged, as the stand-in. Inside
-- stand_in_decide a transaction-local mark names the stand-in record; the helpers marked "4.2b" then
-- also say yes when that record is live for this person AND the absent manager could decide it. The
-- mark alone grants nothing. No other function sets it.
--
-- Refusals: MLSN0 never through Lira; MLSN1 who can't be named; MLSN2 dates; MLSN3 already one for
-- those dates; MLSN4 decide it on its own page; MLSN5 one person, two steps; MLSN6 kept as written;
-- MLSN7 not running any more; MLSN8 nobody else could finish it.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.stand_ins (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- No foreign keys to memberships: a manager may leave, and the row stays.
  principal_membership_id uuid not null,
  principal_user_id uuid not null,
  principal_name text not null,
  stand_in_membership_id uuid not null,
  stand_in_user_id uuid not null,
  stand_in_name text not null,
  start_date date not null,
  end_date date not null,
  created_at timestamptz not null default now(),
  -- Ended early by a person, or by a change to either person's role. Set once.
  ended_at timestamptz,
  ended_by uuid,
  end_reason text constraint stand_ins_reason check (end_reason in ('ended', 'role_changed')),
  constraint stand_ins_two_people check (principal_user_id <> stand_in_user_id),
  constraint stand_ins_length check (end_date >= start_date and end_date - start_date < 30),
  constraint stand_ins_ended check ((ended_at is null) = (end_reason is null))
);
create index stand_ins_stand_in on public.stand_ins (stand_in_user_id, organisation_id);
create index stand_ins_principal on public.stand_ins (organisation_id, principal_membership_id);
comment on table public.stand_ins is
  'Slice 4.2b: who decides for an absent manager, and between which dates (company time zone).';

create table public.stand_in_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  stand_in_id uuid not null references public.stand_ins (id),
  kind text not null constraint stand_in_decisions_kind check (
    kind in ('leave_line', 'leave_hr', 'extra_leave', 'extra_expense', 'claim', 'hours', 'shift')
  ),
  -- The request, claim, timesheet day or shift request.
  subject_id uuid not null,
  -- The row the decision was written as (leave, claim or timesheet decisions); null for shifts.
  decision_id uuid,
  approved boolean not null,
  actor uuid not null,
  principal_user_id uuid not null,
  actor_name text not null,
  principal_name text not null,
  created_at timestamptz not null default now()
);
create index stand_in_decisions_subject on public.stand_in_decisions (subject_id);
create index stand_in_decisions_decision on public.stand_in_decisions (decision_id);
create index stand_in_decisions_org on public.stand_in_decisions (organisation_id, created_at);
comment on table public.stand_in_decisions is
  'Slice 4.2b: every decision given as a stand-in, "<actor>, for <principal>". Insert-only.';

create function private.stand_ins_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and tg_table_name = 'stand_ins' and old.ended_at is null
    and new.ended_at is not null
    and (to_jsonb(new) - 'ended_at' - 'ended_by' - 'end_reason')
      = (to_jsonb(old) - 'ended_at' - 'ended_by' - 'end_reason') then
    return new;
  end if;
  raise exception 'Stand-in records are kept as written.' using errcode = 'MLSN6';
end;
$$;
revoke all on function private.stand_ins_guard() from public, anon, authenticated, service_role;

do $tables$
declare
  t text;
begin
  foreach t in array array['stand_ins', 'stand_in_decisions'] loop
    execute format('create trigger %1$s_guard_upd before update on public.%1$s
      for each row execute function private.stand_ins_guard()', t);
    execute format('create trigger %1$s_guard_del before delete on public.%1$s
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.stand_ins_guard()', t);
    execute format('create trigger %1$s_no_truncate before truncate on public.%1$s
      for each statement execute function private.append_only_no_truncate()', t);
    execute format('create trigger %1$s_audit after insert on public.%1$s
      for each row execute function private.cost_audit_insert()', t);
    execute format('alter table public.%1$s enable always trigger %1$s_guard_upd', t);
    execute format('alter table public.%1$s enable always trigger %1$s_guard_del', t);
    execute format('alter table public.%1$s enable always trigger %1$s_no_truncate', t);
    execute format('alter table public.%1$s enable row level security', t);
    execute format('revoke all on table public.%1$s from anon, authenticated, service_role', t);
    execute format('grant select on table public.%1$s to authenticated, service_role', t);
    execute format($p$create policy %1$s_area on public.%1$s as restrictive for select
      to authenticated
      using (organisation_id not in (select private.hidden_all_area_org_ids(array['people'])))$p$, t);
  end loop;
end;
$tables$;

create policy stand_ins_select on public.stand_ins for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'super_admin']))
    or ((principal_user_id = (select private.session_uid())
        or stand_in_user_id = (select private.session_uid()))
      and organisation_id in (select private.user_org_ids()))
  );
create policy stand_in_decisions_select on public.stand_in_decisions for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'super_admin']))
    or ((actor = (select private.session_uid())
        or principal_user_id = (select private.session_uid()))
      and organisation_id in (select private.user_org_ids()))
  );

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('stand_ins', '{people}', null, null, false, null),
  ('stand_in_decisions', '{people}', null, null, false, null);

insert into private.audit_rules (scope, name, areas, admin_reads, kind) values
  ('part', 'stand_ins', '{people}', false, 'company'),
  ('part', 'stand_in_decisions', '{people}', false, 'company');
insert into private.audit_database_events (name) values ('stand_ins.ended');

-- ---------------------------------------------------------------------------------------------
-- 2. Who may be on either side, and whether a record is running
-- ---------------------------------------------------------------------------------------------

-- A manager's login of this company that isn't limited to branches (a limit is never widened:
-- neither side may have one).
create function private.stand_in_member_ok(p_organisation_id uuid, p_membership_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.id = p_membership_id
      and m.user_id = p_user_id and m.role <> 'worker' and not m.branch_limited
      and m.packs && array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']::public.membership_role[]
  )
$$;
revoke all on function private.stand_in_member_ok(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create function private.stand_in_live(p public.stand_ins)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p.ended_at is null
    and private.org_today(p.organisation_id) between p.start_date and p.end_date
    and private.stand_in_member_ok(p.organisation_id, p.principal_membership_id, p.principal_user_id)
    and private.stand_in_member_ok(p.organisation_id, p.stand_in_membership_id, p.stand_in_user_id)
$$;
revoke all on function private.stand_in_live(public.stand_ins) from public, anon, authenticated, service_role;

-- The record the mark names, if it is this person's and running.
create function private.stand_in_marked()
returns public.stand_ins
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_mark text := coalesce(current_setting('metalira.stand_in', true), '');
  v_row public.stand_ins;
begin
  if v_mark = '' then
    return null;
  end if;
  select s.* into v_row from public.stand_ins s where s.id = v_mark::uuid;
  if v_row.id is null or v_row.stand_in_user_id is distinct from private.session_uid()
    or not private.stand_in_live(v_row) then
    return null;
  end if;
  return v_row;
end;
$$;
revoke all on function private.stand_in_marked() from public, anon, authenticated, service_role;

create function private.stand_in_acting(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (private.stand_in_marked()).organisation_id is not distinct from p_organisation_id
    and p_organisation_id is not null
$$;
revoke all on function private.stand_in_acting(uuid) from public, anon, authenticated, service_role;

create function private.stand_in_principal()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$ select (private.stand_in_marked()).principal_user_id $$;
revoke all on function private.stand_in_principal() from public, anon, authenticated, service_role;

-- Is this worker record the login's own (linked, or by address)?
create function private.stand_in_own_record(p_organisation_id uuid, p_user_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_worker_id in (select private.identity_worker_ids_for(p_user_id))
    or exists (
      select 1 from public.workers w
      join auth.users u on lower(u.email) = lower(btrim(w.email))
      where w.organisation_id = p_organisation_id and w.id = p_worker_id and u.id = p_user_id
    )
$$;
revoke all on function private.stand_in_own_record(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. Could the absent manager decide this? (the helpers' rules, for a login that isn't signed in)
-- ---------------------------------------------------------------------------------------------

create function private.stand_in_principal_may(
  p_organisation_id uuid,
  p_membership_id uuid,
  p_worker_id uuid,
  p_kind text,
  p_site_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m public.memberships;
  w public.workers;
  v_key uuid;
  v_reports boolean;
begin
  select x.* into m from public.memberships x
  where x.organisation_id = p_organisation_id and x.id = p_membership_id;
  select x.* into w from public.workers x
  where x.organisation_id = p_organisation_id and x.id = p_worker_id;
  if m.id is null or w.id is null
    or private.stand_in_own_record(p_organisation_id, m.user_id, p_worker_id) then
    return false;
  end if;
  v_key := case when private.membership_clock_linked(m.id) then null else m.worker_id end;
  v_reports := w.line_manager_membership_id is not distinct from m.id
    or (v_key is not null and w.line_manager_worker_id is not distinct from v_key);
  case p_kind
    when 'leave_line' then
      if private.member_area_hidden(p_organisation_id, m.user_id, 'leave') and not v_reports then
        return false;
      end if;
      if private.leave_has_line_manager(p_organisation_id, p_worker_id) then
        return v_reports;
      end if;
      return m.packs && array['owner', 'admin', 'ops_manager']::public.membership_role[]
        and not private.member_area_hidden(p_organisation_id, m.user_id, 'leave');
    when 'leave_hr' then
      return m.packs && array['owner', 'admin', 'hr']::public.membership_role[]
        and (not private.member_area_hidden(p_organisation_id, m.user_id, 'leave') or v_reports);
    when 'claim' then
      return (m.packs && array['owner', 'super_admin']::public.membership_role[] or v_reports)
        and not private.member_area_hidden(p_organisation_id, m.user_id, 'people');
    when 'hours' then
      return (m.packs && array['owner', 'admin', 'ops_manager']::public.membership_role[] or v_reports)
        and not private.member_area_hidden(p_organisation_id, m.user_id, 'timesheets');
    when 'shift' then
      if private.member_area_hidden(p_organisation_id, m.user_id, 'roster')
        and private.member_area_hidden(p_organisation_id, m.user_id, 'team') then
        return false;
      end if;
      return m.packs && array['owner', 'admin', 'ops_manager']::public.membership_role[]
        or ('hr' = any (m.packs) and exists (
          select 1 from public.sites s
          where s.organisation_id = p_organisation_id and s.id = p_site_id and s.kind = 'office'))
        or (v_reports and exists (
          -- private.line_manager_site_ids(), for the absent manager.
          select 1 from public.worker_assignments wa
          join public.workers r on r.organisation_id = wa.organisation_id and r.id = wa.worker_id
          where wa.organisation_id = p_organisation_id and wa.site_id = p_site_id
            and (wa.effective_to is null or wa.effective_to >= private.org_today(p_organisation_id))
            and (
              (wa.worker_id = v_key and 'line_manager' = any (m.packs))
              or r.line_manager_membership_id = m.id
              or (v_key is not null and r.line_manager_worker_id = v_key)
            )));
    else
      return false;
  end case;
end;
$$;
revoke all on function private.stand_in_principal_may(uuid, uuid, uuid, text, uuid) from public, anon, authenticated, service_role;

-- What the marked record adds to a helper. False whenever no mark is set.
create function private.standing_in(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_kind text,
  p_site_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.stand_ins;
begin
  if coalesce(current_setting('metalira.stand_in', true), '') = '' then
    return false;
  end if;
  v := private.stand_in_marked();
  if v.id is null or v.organisation_id is distinct from p_organisation_id or p_worker_id is null
    or private.stand_in_own_record(p_organisation_id, v.stand_in_user_id, p_worker_id) then
    return false;
  end if;
  -- The stand-in's own role must not hide the part either.
  if private.member_area_hidden(p_organisation_id, v.stand_in_user_id,
      case p_kind when 'leave_line' then 'leave' when 'leave_hr' then 'leave'
        when 'claim' then 'people' when 'hours' then 'timesheets' else 'roster' end) then
    return false;
  end if;
  return private.stand_in_principal_may(
    p_organisation_id, v.principal_membership_id, p_worker_id, p_kind, p_site_id);
end;
$$;
revoke all on function private.standing_in(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;

-- The extra approval: only when the absent manager is one of the chosen approvers (never the
-- "owner steps in" fallback), hasn't approved a step, and didn't make the request.
create function private.stand_in_extra(
  p_step public.approval_extra_steps,
  p_worker_id uuid,
  p_done uuid[],
  p_creator uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.stand_ins := private.stand_in_marked();
begin
  if v.id is null or v.organisation_id is distinct from p_step.organisation_id
    or private.stand_in_own_record(v.organisation_id, v.stand_in_user_id, p_worker_id)
    or private.stand_in_own_record(v.organisation_id, v.principal_user_id, p_worker_id)
    or v.principal_user_id = any (p_done)
    or v.principal_user_id is not distinct from p_creator then
    return false;
  end if;
  return exists (
    select 1 from private.extra_holders(v.organisation_id, p_step.kind, p_step.approver_role,
      p_step.approver_membership_id, p_worker_id) h (id)
    where h.id = v.principal_user_id
  );
end;
$$;
revoke all on function private.stand_in_extra(public.approval_extra_steps, uuid, uuid[], uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. The helpers and gates that learn about the mark (every line marked "4.2b")
-- ---------------------------------------------------------------------------------------------

create function pg_temp.stand_patch(p_function regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old) <> 1 then
    raise exception 'Slice 4.2b: % is not as expected: %', p_function, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- The two leave helpers are patched in two halves; the tests run every patched function.
set local check_function_bodies = off;

do $patch$
begin
  -- Leave, first step.
  perform pg_temp.stand_patch('private.leave_can_decide_step1(uuid, uuid)',
    'and case',
    'and (private.standing_in(p_organisation_id, p_worker_id, ''leave_line'') /* 4.2b */ or case');
  perform pg_temp.stand_patch('private.leave_can_decide_step1(uuid, uuid)',
    'or private.branch_acting(p_organisation_id, p_worker_id) -- 4.3c
    end',
    'or private.branch_acting(p_organisation_id, p_worker_id) -- 4.3c
    end)');
  -- Leave, HR.
  perform pg_temp.stand_patch('private.leave_can_decide_step2(uuid, uuid)',
    'and private.has_role(p_organisation_id, array[''owner'', ''admin'', ''hr''])',
    'and (private.standing_in(p_organisation_id, p_worker_id, ''leave_hr'') /* 4.2b */
    or private.has_role(p_organisation_id, array[''owner'', ''admin'', ''hr''])');
  perform pg_temp.stand_patch('private.leave_can_decide_step2(uuid, uuid)',
    'or p_worker_id in (select private.my_reportee_ids())
    )',
    'or p_worker_id in (select private.my_reportee_ids())
    ))');
  -- Expense claims, the line manager's step only. The Finance step is never stood in for.
  perform pg_temp.stand_patch('private.expense_may_read(uuid, uuid)',
    'or private.expense_is_manager(p_organisation_id, p_worker_id)',
    'or private.expense_is_manager(p_organisation_id, p_worker_id)
      or private.standing_in(p_organisation_id, p_worker_id, ''claim'') -- 4.2b
    ');
  perform pg_temp.stand_patch('private.expense_next_step(public.expense_claims, text)',
    'and private.expense_is_manager(p_claim.organisation_id, p_claim.worker_id) then ''manager''',
    'and (private.expense_is_manager(p_claim.organisation_id, p_claim.worker_id)
        or private.standing_in(p_claim.organisation_id, p_claim.worker_id, ''claim'')) /* 4.2b */ then ''manager''');
  -- Timesheet days.
  perform pg_temp.stand_patch('private.timesheet_can_decide(uuid, uuid)',
    'or private.branch_acting(p_organisation_id, p_worker_id) -- 4.3c',
    'or private.branch_acting(p_organisation_id, p_worker_id) -- 4.3c
      or private.standing_in(p_organisation_id, p_worker_id, ''hours'') -- 4.2b');
  perform pg_temp.stand_patch('private.approve_timesheet_line(uuid, uuid, text)',
    'and not private.branch_acting(p_organisation_id) /* 4.3c */ then',
    'and not private.branch_acting(p_organisation_id) /* 4.3c */
    and not private.stand_in_acting(p_organisation_id) /* 4.2b */ then');
  perform pg_temp.stand_patch('private.reject_timesheet_line(uuid, uuid, text)',
    'and not private.branch_acting(p_organisation_id) /* 4.3c */ then',
    'and not private.branch_acting(p_organisation_id) /* 4.3c */
    and not private.stand_in_acting(p_organisation_id) /* 4.2b */ then');
  -- Shift requests.
  perform pg_temp.stand_patch('private.roster_may_assign(uuid, uuid, uuid)',
    'private.has_role(p_organisation_id, array[''owner'', ''admin'', ''ops_manager''])
      or ( -- 4.3c',
    'private.has_role(p_organisation_id, array[''owner'', ''admin'', ''ops_manager''])
      or private.standing_in(p_organisation_id, p_worker_id, ''shift'', p_site_id) -- 4.2b
      or ( -- 4.3c');
  perform pg_temp.stand_patch('private.assign_worker_to_shift(uuid, uuid, date, uuid)',
    'or private.branch_acting(p_organisation_id) -- 4.3c',
    'or private.branch_acting(p_organisation_id) -- 4.3c
      or private.stand_in_acting(p_organisation_id) -- 4.2b');
  perform pg_temp.stand_patch('private.remove_assignment(uuid, uuid, text)',
    'or private.branch_acting(p_organisation_id) -- 4.3c',
    'or private.branch_acting(p_organisation_id) -- 4.3c
      or private.stand_in_acting(p_organisation_id) -- 4.2b');
  -- The extra approval (4.2a): the absent manager's, and they can't finish it afterwards.
  perform pg_temp.stand_patch('private.extra_may_give(uuid, uuid, uuid, uuid)',
    '-- Nobody chosen can: an owner or super admin steps in.',
    'if private.stand_in_extra(v_rule, p_worker_id, v_done, p_creator) then -- 4.2b
    return true;
  end if;
  -- Nobody chosen can: an owner or super admin steps in.');
  perform pg_temp.stand_patch('private.extra_leaves_finisher(uuid, text, uuid, uuid, boolean, uuid)',
    'and m.user_id <> p_giver',
    'and m.user_id <> p_giver
      and m.user_id is distinct from private.stand_in_principal() -- 4.2b
      and not exists ( -- 4.2b
        select 1 from public.stand_in_decisions x
        where x.subject_id = p_subject_id and x.approved
          and m.user_id in (x.actor, x.principal_user_id))');
  -- Bulk leave approval leaves such a request out instead of failing.
  perform pg_temp.stand_patch('private.bulk_approve_leave(uuid, uuid[], boolean)',
    '''MLXA1'', ''MLXA2'', -- 4.2a',
    '''MLXA1'', ''MLXA2'', -- 4.2a
              ''MLSN5'', -- 4.2b');
end;
$patch$;

set local check_function_bodies = on;

-- ---------------------------------------------------------------------------------------------
-- 5. One person, one step: on any request a stand-in touched, by any route
-- ---------------------------------------------------------------------------------------------

create function private.stand_in_one_step()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_subject uuid := coalesce(v_new ->> 'request_id', v_new ->> 'claim_id')::uuid;
  v_actor uuid := coalesce(v_new ->> 'actor', v_new ->> 'decided_by')::uuid;
  v_principal uuid := private.stand_in_principal();
begin
  if exists (
    select 1 from public.stand_in_decisions d
    where d.subject_id = v_subject and d.organisation_id = new.organisation_id and d.approved
      and (d.actor = v_actor or d.principal_user_id = v_actor
        or d.actor = v_principal or d.principal_user_id = v_principal)
  ) or (v_principal is not null and (
    exists (
      select 1 from public.leave_decisions d
      where d.request_id = v_subject and d.decision = 'approved' and d.actor in (v_actor, v_principal))
    or exists (
      select 1 from public.expense_claim_decisions d
      where d.claim_id = v_subject and d.decision = 'approved'
        and d.decided_by in (v_actor, v_principal))
  )) then
    raise exception 'One person can''t approve two steps of a request. A different person gives this one.'
      using errcode = 'MLSN5';
  end if;
  return new;
end;
$$;
revoke all on function private.stand_in_one_step() from public, anon, authenticated, service_role;
create trigger leave_decisions_stand_in before insert on public.leave_decisions
  for each row when (new.decision = 'approved') execute function private.stand_in_one_step();
create trigger expense_claim_decisions_stand_in before insert on public.expense_claim_decisions
  for each row when (new.decision = 'approved') execute function private.stand_in_one_step();
alter table public.leave_decisions enable always trigger leave_decisions_stand_in;
alter table public.expense_claim_decisions enable always trigger expense_claim_decisions_stand_in;

-- ---------------------------------------------------------------------------------------------
-- 6. A change to either person's role ends the record for good
-- ---------------------------------------------------------------------------------------------

create function private.stand_ins_end_on_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  with gone as (
    update public.stand_ins s
    set ended_at = now(), ended_by = auth.uid(), end_reason = 'role_changed'
    where s.organisation_id = old.organisation_id and s.ended_at is null
      and s.end_date >= private.org_today(s.organisation_id)
      and old.id in (s.principal_membership_id, s.stand_in_membership_id)
    returning s.*
  )
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  select g.organisation_id, auth.uid(), 'stand_ins.ended', 'stand_ins', g.id,
    jsonb_build_object('stand_in', g.stand_in_name, 'for', g.principal_name)
  from gone g;
  return null;
end;
$$;
revoke all on function private.stand_ins_end_on_role() from public, anon, authenticated, service_role;
create trigger memberships_end_stand_ins_update after update on public.memberships
  for each row when (
    old.role is distinct from new.role or old.packs is distinct from new.packs
    or old.custom_role_id is distinct from new.custom_role_id
    or old.branch_limited is distinct from new.branch_limited
    or old.user_id is distinct from new.user_id
  ) execute function private.stand_ins_end_on_role();
create trigger memberships_end_stand_ins_delete after delete on public.memberships
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.stand_ins_end_on_role();

-- ---------------------------------------------------------------------------------------------
-- 7. Naming and ending
-- ---------------------------------------------------------------------------------------------

create function private.stand_in_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Stand-ins work on screen, not through Lira.' using errcode = 'MLSN0';
  end if;
end;
$$;
revoke all on function private.stand_in_not_lira() from public, anon, authenticated, service_role;

create function private.stand_in_person_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select nullif(btrim(p.full_name), '') from public.profiles p where p.user_id = p_user_id),
    'A manager')
$$;
revoke all on function private.stand_in_person_name(uuid) from public, anon, authenticated, service_role;

create function private.set_stand_in(
  p_organisation_id uuid,
  p_membership_id uuid,
  p_start date,
  p_end date
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_me public.memberships;
  v_them public.memberships;
  v_today date;
  v_id uuid;
begin
  perform private.stand_in_not_lira();
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select m.* into v_me from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = v_uid;
  if v_me.id is null or not private.stand_in_member_ok(p_organisation_id, v_me.id, v_uid) then
    raise exception 'Your role can''t name a stand-in.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  select m.* into v_them from public.memberships m
  where m.organisation_id = p_organisation_id and m.id = p_membership_id;
  if v_them.id is null or v_them.user_id = v_uid
    or not private.stand_in_member_ok(p_organisation_id, v_them.id, v_them.user_id)
    or exists (
      select 1 from private.identity_worker_ids_for(v_uid) a (id)
      join private.identity_worker_ids_for(v_them.user_id) b (id) on a.id = b.id) then
    raise exception 'Choose another manager of your company who isn''t limited to branches.'
      using errcode = 'MLSN1';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_start is null or p_end is null or p_start < v_today or p_start > v_today + 90
    or p_end < p_start or p_end - p_start >= 30 then
    raise exception 'Choose dates from today, no more than 30 days long and starting within 90 days.'
      using errcode = 'MLSN2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stand_ins:' || v_me.id::text, 0));
  if exists (
    select 1 from public.stand_ins s
    where s.organisation_id = p_organisation_id and s.principal_membership_id = v_me.id
      and s.ended_at is null and s.start_date <= p_end and s.end_date >= p_start
  ) then
    raise exception 'You already have a stand-in for some of those days. End that one first.'
      using errcode = 'MLSN3';
  end if;
  insert into public.stand_ins (
    organisation_id, principal_membership_id, principal_user_id, principal_name,
    stand_in_membership_id, stand_in_user_id, stand_in_name, start_date, end_date
  ) values (
    p_organisation_id, v_me.id, v_uid, private.stand_in_person_name(v_uid),
    v_them.id, v_them.user_id, private.stand_in_person_name(v_them.user_id), p_start, p_end
  ) returning id into v_id;
  return v_id;
end;
$$;

-- The person who named them, or an owner or super admin.
create function private.end_stand_in(p_organisation_id uuid, p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v public.stand_ins;
begin
  perform private.stand_in_not_lira();
  select s.* into v from public.stand_ins s
  where s.organisation_id = p_organisation_id and s.id = p_id for update;
  if v_uid is null or v.id is null
    or p_organisation_id not in (select private.user_org_ids())
    or not (v.principal_user_id = v_uid
      or private.has_role(p_organisation_id, array['owner', 'super_admin'])) then
    raise exception 'Only the person who named them, an owner or a super admin ends this.'
      using errcode = '42501';
  end if;
  if v.ended_at is not null then
    return;
  end if;
  update public.stand_ins set ended_at = now(), ended_by = v_uid, end_reason = 'ended'
  where id = v.id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (p_organisation_id, v_uid, 'stand_ins.ended', 'stand_ins', v.id, null,
    jsonb_build_object('stand_in', v.stand_in_name, 'for', v.principal_name));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. The page: what I have named, what names me, what waits, what was given
-- ---------------------------------------------------------------------------------------------

create function private.stand_in_overview(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_wide boolean;
  v_today date;
  v_me public.memberships;
begin
  if v_uid is null or p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'Sign in to your company first.' using errcode = '42501';
  end if;
  select m.* into v_me from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = v_uid;
  if v_me.role = 'worker' or private.member_area_hidden(p_organisation_id, v_uid, 'people') then
    raise exception 'Your role can''t see stand-ins.' using errcode = '42501';
  end if;
  v_wide := private.has_role(p_organisation_id, array['owner', 'super_admin']);
  v_today := private.org_today(p_organisation_id);
  return jsonb_build_object(
    'today', v_today,
    'can_name', private.stand_in_member_ok(p_organisation_id, v_me.id, v_uid),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'name', private.stand_in_person_name(m.user_id))
        order by private.stand_in_person_name(m.user_id), m.id)
      from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id <> v_uid
        and private.stand_in_member_ok(p_organisation_id, m.id, m.user_id)
    ), '[]'::jsonb),
    'records', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'for', s.principal_name, 'stand_in', s.stand_in_name,
        'mine', s.principal_user_id = v_uid, 'me', s.stand_in_user_id = v_uid,
        'start_date', s.start_date, 'end_date', s.end_date,
        'state', case
          when s.ended_at is not null then s.end_reason
          when s.end_date < v_today then 'over'
          when s.start_date > v_today then 'coming'
          when private.stand_in_live(s) then 'on'
          else 'role_changed' end,
        'can_end', s.ended_at is null and s.end_date >= v_today
          and (s.principal_user_id = v_uid or v_wide)
      ) order by s.start_date desc, s.created_at desc)
      from (
        select x.* from public.stand_ins x
        where x.organisation_id = p_organisation_id
          and (v_wide or x.principal_user_id = v_uid or x.stand_in_user_id = v_uid)
        order by x.start_date desc, x.created_at desc limit 50
      ) s
    ), '[]'::jsonb),
    'given', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'kind', d.kind, 'approved', d.approved, 'at', d.created_at,
        'by', d.actor_name, 'for', d.principal_name, 'worker_name', coalesce(
          (select w.first_name || ' ' || w.last_name from public.workers w
           where w.organisation_id = p_organisation_id and w.id = coalesce(
             (select r.worker_id from public.leave_requests r where r.id = d.subject_id),
             (select c.worker_id from public.expense_claims c where c.id = d.subject_id),
             (select l.worker_id from public.timesheet_lines l where l.id = d.subject_id),
             (select c.worker_id from public.shift_claims c where c.id = d.subject_id))), '')
      ) order by d.created_at desc)
      from (
        select x.* from public.stand_in_decisions x
        where x.organisation_id = p_organisation_id
          and (v_wide or x.actor = v_uid or x.principal_user_id = v_uid)
        order by x.created_at desc limit 100
      ) d
    ), '[]'::jsonb)
  );
end;
$$;

-- Everything the caller may decide only because they are standing in.
create function private.stand_in_waiting(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  s public.stand_ins;
  v_items jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  r record;
begin
  perform private.stand_in_not_lira();
  if v_uid is null or p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'Sign in to your company first.' using errcode = '42501';
  end if;
  for s in
    select x.* from public.stand_ins x
    where x.organisation_id = p_organisation_id and x.stand_in_user_id = v_uid
      and x.ended_at is null
    order by x.start_date, x.id
  loop
    continue when not private.stand_in_live(s);
    for r in select * from private.stand_in_candidates(p_organisation_id, s.principal_membership_id) loop
      continue when (r.kind || r.id::text) = any (v_seen);
      perform set_config('metalira.stand_in', s.id::text, true);
      continue when not private.stand_in_may(p_organisation_id, r.kind, r.id);
      -- What is the caller's own to decide is left to its own page.
      perform set_config('metalira.stand_in', '', true);
      if not private.stand_in_may(p_organisation_id, r.kind, r.id) then
        v_seen := v_seen || (r.kind || r.id::text);
        v_items := v_items || (r.item || jsonb_build_object(
          'kind', r.kind, 'id', r.id, 'stand_in_id', s.id, 'for', s.principal_name));
      end if;
    end loop;
  end loop;
  perform set_config('metalira.stand_in', '', true);
  return v_items;
end;
$$;

-- Everything open that any stand-in could be asked about, before any permission.
create function private.stand_in_candidates(p_organisation_id uuid, p_principal uuid)
returns table (kind text, id uuid, item jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select case r.status when 'pending_line_manager' then 'leave_line' else 'leave_hr' end, r.id,
    jsonb_build_object(
      'worker_name', w.first_name || ' ' || w.last_name, 'staff_id', w.staff_id,
      'leave_type', t.name, 'start_date', r.start_date, 'end_date', r.end_date, 'days', r.days,
      'certificate', t.needs_certificate and not r.certificate_seen and r.status = 'pending_hr')
  from public.leave_requests r
  join public.workers w on w.organisation_id = r.organisation_id and w.id = r.worker_id
  join public.leave_types t on t.id = r.leave_type_id
  where r.organisation_id = p_organisation_id and r.status in ('pending_line_manager', 'pending_hr')
  union all
  select 'extra_leave', r.id,
    jsonb_build_object(
      'worker_name', w.first_name || ' ' || w.last_name, 'staff_id', w.staff_id,
      'leave_type', t.name, 'start_date', r.start_date, 'end_date', r.end_date, 'days', r.days)
  from public.leave_requests r
  join public.workers w on w.organisation_id = r.organisation_id and w.id = r.worker_id
  join public.leave_types t on t.id = r.leave_type_id
  where r.organisation_id = p_organisation_id and r.status = 'pending_hr'
    and r.extra_step_id is not null and private.leave_extra_required(r)
    and not exists (
      select 1 from public.leave_decisions d where d.request_id = r.id and d.step = 'extra')
  union all
  select k.kind, c.id,
    jsonb_build_object(
      'worker_name', w.first_name || ' ' || w.last_name, 'staff_id', w.staff_id,
      'category', c.category, 'amount_kobo', c.amount_kobo::text, 'spent_on', c.spent_on,
      'note', c.note)
  from public.expense_claims c
  join public.workers w on w.organisation_id = c.organisation_id and w.id = c.worker_id
  cross join lateral (
    select 'claim' as kind where private.expense_status(c) = 'waiting_manager'
    union all
    select 'extra_expense' where c.extra_step_id is not null
      and private.expense_status(c)
        = (case when c.needs_finance then 'waiting_finance' else 'waiting_manager' end)
      and not exists (
        select 1 from public.expense_claim_decisions d where d.claim_id = c.id and d.step = 'extra')
  ) k
  where c.organisation_id = p_organisation_id
  union all
  -- Finished days of the last two months. Disputed days and days to check stay on Timesheets.
  select 'hours', l.id,
    jsonb_build_object(
      'worker_name', w.first_name || ' ' || w.last_name, 'staff_id', w.staff_id,
      'work_date', l.work_date, 'worked_minutes', l.worked_minutes, 'ot_minutes', l.ot_minutes,
      'late_minutes', l.late_minutes, 'exceptions', to_jsonb(l.exceptions))
  from public.timesheet_lines l
  join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
  where l.organisation_id = p_organisation_id and l.status = 'pending' and not l.needs_review
    and l.work_date >= private.org_today(p_organisation_id) - 62
    and l.worker_id in (
      select x.id from public.workers x
      where x.organisation_id = p_organisation_id
        and private.stand_in_principal_may(p_organisation_id, p_principal, x.id, 'hours'))
    and not private.timesheet_line_running(p_organisation_id, l.id)
  union all
  select 'shift', c.id,
    jsonb_build_object(
      'worker_name', private.shift_worker_name(c.worker_id), 'shift_date', o.shift_date,
      'starts_at', o.starts_at, 'ends_at', o.ends_at, 'offer', o.kind,
      'from_name', case when o.from_worker_id is not null
        then private.shift_worker_name(o.from_worker_id) end,
      'site_name', (select s.name from public.sites s where s.id = o.site_id))
  from public.shift_claims c
  join public.shift_offers o on o.id = c.offer_id
  join public.organisations g on g.id = c.organisation_id and g.shift_swaps_enabled and g.shifts_enabled
  where c.organisation_id = p_organisation_id and c.status = 'waiting' and o.status = 'open'
    and o.starts_at > now() and private.shift_offer_live(o)
$$;
revoke all on function private.stand_in_candidates(uuid, uuid) from public, anon, authenticated, service_role;

-- May the signed-in person (with whatever mark is set) give this decision?
create function private.stand_in_may(p_organisation_id uuid, p_kind text, p_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  r public.leave_requests%rowtype;
  c public.expense_claims;
  o public.shift_offers;
  s public.shift_claims%rowtype;
  v_worker uuid;
  v_mark public.stand_ins;
begin
  case p_kind
    when 'leave_line', 'leave_hr', 'extra_leave' then
      select x.* into r from public.leave_requests x
      where x.organisation_id = p_organisation_id and x.id = p_id;
      if r.id is null then
        return false;
      end if;
      if p_kind = 'extra_leave' then
        -- The same "still open" tests as decide_extra_approval.
        return r.extra_step_id is not null and r.status = 'pending_hr'
          and private.leave_extra_required(r)
          and not exists (
            select 1 from public.leave_decisions d where d.request_id = r.id and d.step = 'extra')
          and private.extra_may_give(r.extra_step_id, r.worker_id, r.id, r.created_by);
      end if;
      -- A person who already approved a step is not offered the next one.
      if exists (
        select 1 from public.leave_decisions d
        where d.request_id = r.id and d.decision = 'approved'
          and d.actor in (v_uid, private.stand_in_principal())
      ) and private.stand_in_principal() is not null then
        return false;
      end if;
      if p_kind = 'leave_line' then
        return private.leave_can_decide_step1(p_organisation_id, r.worker_id);
      end if;
      return private.leave_can_decide_step2(p_organisation_id, r.worker_id);
    when 'claim', 'extra_expense' then
      select x.* into c from public.expense_claims x
      where x.organisation_id = p_organisation_id and x.id = p_id;
      if c.id is null then
        return false;
      end if;
      if p_kind = 'extra_expense' then
        return c.extra_step_id is not null
          and private.expense_status(c)
            = (case when c.needs_finance then 'waiting_finance' else 'waiting_manager' end)
          and not exists (
            select 1 from public.expense_claim_decisions d
            where d.claim_id = c.id and d.step = 'extra')
          and private.extra_may_give(c.extra_step_id, c.worker_id, c.id, c.submitted_by);
      end if;
      return private.expense_may_read(p_organisation_id, c.worker_id)
        and not private.expense_is_own(p_organisation_id, c.worker_id)
        and private.expense_next_step(c, private.expense_status(c)) is not distinct from 'manager';
    when 'hours' then
      select l.worker_id into v_worker from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.id = p_id;
      return v_worker is not null
        and not private.member_area_hidden(p_organisation_id, v_uid, 'timesheets')
        and private.timesheet_can_decide(p_organisation_id, v_worker);
    when 'shift' then
      select x.* into s from public.shift_claims x
      where x.organisation_id = p_organisation_id and x.id = p_id;
      select x.* into o from public.shift_offers x
      where x.organisation_id = p_organisation_id and x.id = s.offer_id;
      if o.id is null then
        return false;
      end if;
      -- Through a stand-in the absent manager ALONE must cover every person and site that
      -- shift_can_decide asks about; their rights and the stand-in's are never added together.
      v_mark := private.stand_in_marked();
      if v_mark.id is not null and (
        (s.swap_assignment_id is not null and not exists (
          select 1 from public.shift_assignments a
          where a.organisation_id = p_organisation_id and a.id = s.swap_assignment_id))
        or exists (
          select 1
          from (
            select o.site_id as site_id
            union
            select a.site_id from public.shift_assignments a
            where a.organisation_id = p_organisation_id and a.id = s.swap_assignment_id
          ) x
          cross join (select s.worker_id as worker_id union select o.from_worker_id) y
          where y.worker_id is not null and not private.stand_in_principal_may(
            p_organisation_id, v_mark.principal_membership_id, y.worker_id, 'shift', x.site_id)
        )
      ) then
        return false;
      end if;
      return not (private.member_area_hidden(p_organisation_id, v_uid, 'roster')
          and private.member_area_hidden(p_organisation_id, v_uid, 'team'))
        and private.shift_can_decide(p_organisation_id, o, s.worker_id, s.swap_assignment_id);
    else
      return false;
  end case;
end;
$$;
revoke all on function private.stand_in_may(uuid, text, uuid) from public, anon, authenticated, service_role;

-- Before a stand-in approves a first step: could someone other than the stand-in and the absent
-- manager (neither may take another step) still give every step left?
create function private.stand_in_can_finish(
  p_organisation_id uuid,
  p_kind text,
  p_id uuid,
  p_actor uuid,
  p_principal uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.leave_requests%rowtype;
  c public.expense_claims;
  v_rule public.approval_extra_steps;
  v_worker uuid;
  v_finance boolean := false;
  v_extra uuid;
  v_done uuid[];
  v_finishers uuid[];
  v_extras uuid[];
begin
  if p_kind = 'leave_line' then
    select x.* into r from public.leave_requests x
    where x.organisation_id = p_organisation_id and x.id = p_id;
    v_worker := r.worker_id;
    if private.leave_extra_required(r) then
      v_extra := r.extra_step_id;
    end if;
    v_done := array(
      select d.actor from public.leave_decisions d
      where d.request_id = p_id and d.decision = 'approved') || array[r.created_by];
  else
    select x.* into c from public.expense_claims x
    where x.organisation_id = p_organisation_id and x.id = p_id;
    -- The manager's step is the last one unless Finance follows it.
    if not c.needs_finance then
      return true;
    end if;
    v_worker := c.worker_id;
    v_finance := true;
    v_extra := c.extra_step_id;
    v_done := array(
      select d.decided_by from public.expense_claim_decisions d
      where d.claim_id = p_id and d.decision = 'approved') || array[c.submitted_by];
  end if;
  if exists (
    select 1 from public.leave_decisions d
    where d.request_id = p_id and d.step = 'extra' and d.decision = 'approved'
    union all
    select 1 from public.expense_claim_decisions d
    where d.claim_id = p_id and d.step = 'extra' and d.decision = 'approved'
  ) then
    v_extra := null;
  end if;
  v_done := array_remove(v_done, null) || p_actor;

  v_finishers := array(
    select m.user_id
    from public.memberships m
    join public.workers w on w.organisation_id = m.organisation_id and w.id = v_worker
    where m.organisation_id = p_organisation_id
      and m.role <> 'worker'
      and m.packs && private.manager_packs()
      and not (m.user_id = any (v_done || p_principal))
      and not private.stand_in_own_record(p_organisation_id, m.user_id, v_worker)
      and case
        when v_finance then
          not private.member_area_hidden(p_organisation_id, m.user_id, 'people')
          and (m.packs && array['owner', 'super_admin']::public.membership_role[]
            or ('finance' = any (m.packs) and m.payroll_approver_confirmed_at is not null))
        else
          m.packs && array['owner', 'admin', 'hr']::public.membership_role[]
          and (not private.member_area_hidden(p_organisation_id, m.user_id, 'leave')
            or w.line_manager_membership_id = m.id)
      end
  );
  if v_extra is null then
    return cardinality(v_finishers) > 0;
  end if;

  select s.* into v_rule from public.approval_extra_steps s where s.id = v_extra;
  v_extras := array(
    select h.id from private.extra_holders(p_organisation_id, v_rule.kind, v_rule.approver_role,
      v_rule.approver_membership_id, v_worker) h (id)
    where not (h.id = any (v_done))
  );
  -- As extra_may_give: an owner or super admin steps in only when no chosen approver is left.
  if cardinality(v_extras) = 0 then
    v_extras := array(
      select m.user_id from public.memberships m
      where m.organisation_id = p_organisation_id
        and m.packs && array['owner', 'super_admin']::public.membership_role[]
        and not (m.user_id = any (v_done))
        and not private.stand_in_own_record(p_organisation_id, m.user_id, v_worker)
        and not private.member_area_hidden(p_organisation_id, m.user_id, 'people')
        and (v_rule.kind <> 'leave'
          or not private.member_area_hidden(p_organisation_id, m.user_id, 'leave'))
    );
  end if;
  return exists (
    select 1 from unnest(v_finishers) f (id), unnest(v_extras) e (id)
    where f.id <> e.id and e.id <> p_principal
  );
end;
$$;
revoke all on function private.stand_in_can_finish(uuid, text, uuid, uuid, uuid) from public, anon, authenticated, service_role;

create function private.stand_in_decide(
  p_organisation_id uuid,
  p_stand_in_id uuid,
  p_kind text,
  p_id uuid,
  p_approve boolean,
  p_reason text default null,
  p_business boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  s public.stand_ins;
  l public.timesheet_lines;
  v_decision uuid;
  v_status text;
  v_row uuid;
  v_result jsonb;
begin
  perform private.stand_in_not_lira();
  if v_uid is null or p_organisation_id is null or p_id is null or p_approve is null
    or p_kind is null or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select x.* into s from public.stand_ins x
  where x.organisation_id = p_organisation_id and x.id = p_stand_in_id for share;
  if s.id is null or s.stand_in_user_id <> v_uid then
    raise exception 'You aren''t the stand-in for this.' using errcode = '42501';
  end if;
  if not private.stand_in_live(s) then
    raise exception 'You are no longer standing in: the dates have passed or a role has changed.'
      using errcode = 'MLSN7';
  end if;
  perform set_config('metalira.stand_in', '', true);
  if private.stand_in_may(p_organisation_id, p_kind, p_id) then
    raise exception 'You can decide this yourself. Do it on its own page.' using errcode = 'MLSN4';
  end if;
  perform set_config('metalira.stand_in', s.id::text, true);
  if not private.stand_in_may(p_organisation_id, p_kind, p_id) then
    raise exception '% can''t decide this, so you can''t decide it for them.', s.principal_name
      using errcode = '42501';
  end if;
  if p_approve and p_kind in ('leave_line', 'claim')
    and not private.stand_in_can_finish(
      p_organisation_id, p_kind, p_id, v_uid, s.principal_user_id) then
    raise exception 'Nobody else could finish this after you. Add another person who can give the next approval, or leave it for %.',
      s.principal_name
      using errcode = 'MLSN8';
  end if;

  case p_kind
    when 'leave_line' then
      v_result := private.decide_leave_line_manager(p_organisation_id, p_id,
        case when p_approve then 'approved' else 'declined' end, p_reason, false);
      select d.id into v_decision from public.leave_decisions d
      where d.request_id = p_id and d.step = 'line_manager' and d.actor = v_uid;
    when 'leave_hr' then
      v_result := private.decide_leave_hr(p_organisation_id, p_id,
        case when p_approve then 'approved' else 'declined' end, p_reason, false, false);
      select d.id into v_decision from public.leave_decisions d
      where d.request_id = p_id and d.step = 'hr' and d.actor = v_uid;
    when 'extra_leave' then
      v_result := private.decide_extra_approval(p_organisation_id, 'leave', p_id, p_approve, p_reason, false);
      select d.id into v_decision from public.leave_decisions d
      where d.request_id = p_id and d.step = 'extra' and d.actor = v_uid;
    when 'extra_expense' then
      v_result := private.decide_extra_approval(
        p_organisation_id, 'expense', p_id, p_approve, p_reason, p_business);
      select d.id into v_decision from public.expense_claim_decisions d
      where d.claim_id = p_id and d.step = 'extra' and d.decided_by = v_uid;
    when 'claim' then
      -- Where the cost goes is never chosen: it stays on the claim's own site.
      v_result := private.decide_expense_claim(p_organisation_id, p_id, 'manager', p_approve, p_reason,
        null, null, null, false, p_business);
      select d.id into v_decision from public.expense_claim_decisions d
      where d.claim_id = p_id and d.step = 'manager' and d.decided_by = v_uid;
    when 'hours' then
      select x.* into l from public.timesheet_lines x
      where x.organisation_id = p_organisation_id and x.id = p_id;
      if l.status <> 'pending' or l.needs_review then
        raise exception 'This day is decided on Timesheets.' using errcode = '42501';
      end if;
      if p_approve then
        v_result := private.approve_timesheet_line(p_organisation_id, p_id, p_reason);
      else
        v_result := private.reject_timesheet_line(p_organisation_id, p_id, p_reason);
      end if;
      select d.id into v_decision from public.timesheet_decisions d
      where d.line_id = p_id and d.actor_id = v_uid order by d.created_at desc limit 1;
    when 'shift' then
      v_result := private.decide_shift_claim(p_organisation_id, p_id, p_approve, p_reason, false);
  end case;

  insert into public.stand_in_decisions (
    organisation_id, stand_in_id, kind, subject_id, decision_id, approved, actor,
    principal_user_id, actor_name, principal_name
  ) values (
    p_organisation_id, s.id, p_kind, p_id, v_decision, p_approve, v_uid, s.principal_user_id,
    private.stand_in_person_name(v_uid), s.principal_name
  ) returning id into v_row;
  perform set_config('metalira.stand_in', '', true);
  -- The decision's own answer, so the app sends the notices the normal action sends.
  return jsonb_build_object('id', v_row, 'for', s.principal_name, 'result', v_result);
end;
$$;

-- The receipt of a claim the caller is asked about as a stand-in.
create function private.stand_in_receipt_path(p_organisation_id uuid, p_stand_in_id uuid, p_claim_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_path text;
begin
  perform private.stand_in_not_lira();
  perform set_config('metalira.stand_in', coalesce(p_stand_in_id::text, ''), true);
  if not (private.stand_in_may(p_organisation_id, 'claim', p_claim_id)
    or private.stand_in_may(p_organisation_id, 'extra_expense', p_claim_id)) then
    raise exception 'That claim wasn''t found.' using errcode = 'P0002';
  end if;
  v_path := private.expense_receipt_path(p_organisation_id, p_claim_id);
  perform set_config('metalira.stand_in', '', true);
  return v_path;
end;
$$;

-- "Ada, for Tunde" where a screen names who decided.
create function private.stand_in_name(p_decision_id uuid, p_name text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select d.actor_name || ', for ' || d.principal_name from public.stand_in_decisions d
     where d.decision_id = p_decision_id),
    p_name)
$$;
revoke all on function private.stand_in_name(uuid, text) from public, anon, authenticated, service_role;

do $patch$
begin
  perform pg_temp.stand_patch('private.leave_request_list(uuid, text[], date, date, uuid)',
    'nullif(btrim(lmdp.full_name), ''''),', 'private.stand_in_name(lmd.id, nullif(btrim(lmdp.full_name), '''')), -- 4.2b
    ');
  perform pg_temp.stand_patch('private.leave_request_list(uuid, text[], date, date, uuid)',
    'nullif(btrim(hrdp.full_name), ''''),', 'private.stand_in_name(hrd.id, nullif(btrim(hrdp.full_name), '''')), -- 4.2b
    ');
  perform pg_temp.stand_patch('private.leave_extra_decisions(uuid, uuid[])',
    'd.created_at, nullif(btrim(p.full_name), '''')',
    'd.created_at, private.stand_in_name(d.id, nullif(btrim(p.full_name), '''')) /* 4.2b */');
  perform pg_temp.stand_patch('private.expense_row(public.expense_claims, text)',
    '''pay'', private.expense_pay(p_claim.id),',
    '''pay'', private.expense_pay(p_claim.id),
    -- 4.2b
    ''stand_in'', (
      select string_agg(d.actor_name || '', for '' || d.principal_name, ''; '' order by d.created_at)
      from public.stand_in_decisions d
      where d.subject_id = p_claim.id and d.organisation_id = p_claim.organisation_id
    ),');
end;
$patch$;

create function public.set_stand_in(
  p_organisation_id uuid, p_membership_id uuid, p_start date, p_end date)
returns uuid language sql volatile set search_path = ''
as $$ select private.set_stand_in(p_organisation_id, p_membership_id, p_start, p_end) $$;

create function public.end_stand_in(p_organisation_id uuid, p_id uuid)
returns void language sql volatile set search_path = ''
as $$ select private.end_stand_in(p_organisation_id, p_id) $$;

create function public.stand_in_overview(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.stand_in_overview(p_organisation_id) $$;

create function public.stand_in_waiting(p_organisation_id uuid)
returns jsonb language sql volatile set search_path = ''
as $$ select private.stand_in_waiting(p_organisation_id) $$;

create function public.stand_in_decide(
  p_organisation_id uuid, p_stand_in_id uuid, p_kind text, p_id uuid, p_approve boolean,
  p_reason text default null, p_business boolean default false)
returns jsonb language sql volatile set search_path = ''
as $$ select private.stand_in_decide(p_organisation_id, p_stand_in_id, p_kind, p_id, p_approve,
  p_reason, p_business) $$;

create function public.stand_in_receipt_path(p_organisation_id uuid, p_stand_in_id uuid, p_claim_id uuid)
returns text language sql volatile set search_path = ''
as $$ select private.stand_in_receipt_path(p_organisation_id, p_stand_in_id, p_claim_id) $$;

do $grants$
declare
  f text;
begin
  foreach f in array array[
    'set_stand_in(uuid, uuid, date, date)',
    'end_stand_in(uuid, uuid)',
    'stand_in_overview(uuid)',
    'stand_in_waiting(uuid)',
    'stand_in_decide(uuid, uuid, text, uuid, boolean, text, boolean)',
    'stand_in_receipt_path(uuid, uuid, uuid)'
  ] loop
    execute format('revoke all on function private.%s from public, anon, service_role', f);
    execute format('grant execute on function private.%s to authenticated', f);
    execute format('revoke all on function public.%s from public, anon, service_role', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end;
$grants$;
