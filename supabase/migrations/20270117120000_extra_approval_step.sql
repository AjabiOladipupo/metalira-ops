-- Slice 4.2a: an extra approval step for leave and expense claims (docs/PHASE_12_WAVE_4.md "What
-- 4.2a built"; owner's answers 9 to 13). Off for every company until an owner or super admin sets it.
--
-- The step is a condition on the LAST existing approval, never a new status:
--   leave    line manager, then the extra approval, then HR (HR's approval is refused without it);
--   claims   above the company's limit: line manager, extra, Finance; otherwise extra, line manager.
-- So everything that reads "approved" (rota, pay, final pay, costs, reports) is unchanged, and every
-- route to an approval (screens, inbox, bulk, Lira, crew supervisor, direct calls) meets the same
-- trigger. Nothing is removed: the existing steps and their rules stay as they were.
--
-- Which rule a request is under is fixed when it is made (answer 12). On a request with the step,
-- every approval is a different person (answer 10). The approver is a role or one named manager;
-- when none of them may give it (left, is the person asking, or already approved another step), an
-- owner or super admin does (answer 11), never their own and never twice.
--
-- Refusals: MLXA0 never through Lira; MLXA1 needs the extra approval first; MLXA2 one person, two
-- steps; MLXA3 not enough people to switch it on; MLXA4 nothing waiting for that; MLXA5 the
-- approver chosen can't be; MLXA6 rows are kept as written.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------
-- 1. The company's rule, as insert-only versions
-- ---------------------------------------------------------------------------------------------

create table public.approval_extra_steps (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  kind text not null constraint approval_extra_steps_kind check (kind in ('leave', 'expense')),
  seq integer not null,
  enabled boolean not null,
  approver_role text constraint approval_extra_steps_role check (
    approver_role in ('owner', 'super_admin', 'admin', 'hr', 'finance', 'ops_manager')
  ),
  -- One named manager instead of a role. No foreign key: they may leave, and the row stays.
  approver_membership_id uuid,
  -- Only requests over this size; null for all.
  over_days numeric(5, 1) constraint approval_extra_steps_days check (over_days between 0 and 366),
  over_kobo bigint constraint approval_extra_steps_kobo check (over_kobo between 0 and 100000000000),
  currency text not null default 'NGN' constraint approval_extra_steps_currency check (currency = 'NGN'),
  set_by uuid not null,
  created_at timestamptz not null default now(),
  -- When every owner was emailed about it (answer 13). The only thing that ever changes.
  notified_at timestamptz,
  constraint approval_extra_steps_seq_key unique (organisation_id, kind, seq),
  constraint approval_extra_steps_approver check (
    not enabled or (approver_role is null) <> (approver_membership_id is null)
  ),
  constraint approval_extra_steps_size check (
    (kind = 'leave' and over_kobo is null) or (kind = 'expense' and over_days is null)
  )
);
comment on table public.approval_extra_steps is
  'Slice 4.2a: the extra approval step for leave and expense claims, as insert-only versions; the latest of each kind wins for new requests. No row: off.';

create function private.approval_extra_steps_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.notified_at is null and new.notified_at is not null
    and (to_jsonb(new) - 'notified_at') = (to_jsonb(old) - 'notified_at') then
    return new;
  end if;
  raise exception 'Approval settings are kept as written. Save them again to change them.'
    using errcode = 'MLXA6';
end;
$$;

revoke all on function private.approval_extra_steps_guard() from public, anon, authenticated, service_role;

create trigger approval_extra_steps_guard_upd before update on public.approval_extra_steps
  for each row execute function private.approval_extra_steps_guard();
create trigger approval_extra_steps_guard_del before delete on public.approval_extra_steps
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.approval_extra_steps_guard();
create trigger approval_extra_steps_no_truncate before truncate on public.approval_extra_steps
  for each statement execute function private.append_only_no_truncate();
create trigger approval_extra_steps_audit after insert on public.approval_extra_steps
  for each row execute function private.cost_audit_insert();
alter table public.approval_extra_steps enable always trigger approval_extra_steps_guard_upd;
alter table public.approval_extra_steps enable always trigger approval_extra_steps_guard_del;
alter table public.approval_extra_steps enable always trigger approval_extra_steps_no_truncate;

alter table public.approval_extra_steps enable row level security;
revoke all on table public.approval_extra_steps from anon, authenticated, service_role;
grant select on table public.approval_extra_steps to authenticated, service_role;
grant update (notified_at) on table public.approval_extra_steps to service_role;
create policy approval_extra_steps_select on public.approval_extra_steps for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin'])));
create policy approval_extra_steps_area on public.approval_extra_steps as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['people'])));

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('approval_extra_steps', '{people}', null, null, false, null);

insert into private.audit_rules (scope, name, areas, admin_reads, kind) values
  ('part', 'approval_extra_steps', '{people}', false, 'company');

-- ---------------------------------------------------------------------------------------------
-- 2. The rule a request is under, fixed when it is made
-- ---------------------------------------------------------------------------------------------

alter table public.leave_requests
  add column extra_step_id uuid,
  -- Over the size on the days first counted (the days are counted again at each approval).
  add column extra_needed boolean not null default false;
alter table public.expense_claims add column extra_step_id uuid;

create function private.extra_rule_now(p_organisation_id uuid, p_kind text)
returns public.approval_extra_steps
language sql
stable
security definer
set search_path = ''
as $$
  select x.* from public.approval_extra_steps x
  where x.enabled and x.id = (
    select e.id from public.approval_extra_steps e
    where e.organisation_id = p_organisation_id and e.kind = p_kind
    order by e.seq desc limit 1
  )
$$;

revoke all on function private.extra_rule_now(uuid, text) from public, anon, authenticated, service_role;

create function private.leave_extra_snapshot()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rule public.approval_extra_steps;
begin
  if tg_op = 'UPDATE' then
    if new.extra_step_id is distinct from old.extra_step_id
      or new.extra_needed is distinct from old.extra_needed then
      raise exception 'The approval steps of a request are fixed when it is made.' using errcode = 'MLXA6';
    end if;
    return new;
  end if;
  v_rule := private.extra_rule_now(new.organisation_id, 'leave');
  new.extra_step_id := v_rule.id;
  new.extra_needed := v_rule.id is not null
    and (v_rule.over_days is null or new.days > v_rule.over_days);
  return new;
end;
$$;

revoke all on function private.leave_extra_snapshot() from public, anon, authenticated, service_role;
create trigger leave_requests_extra_snapshot before insert or update on public.leave_requests
  for each row execute function private.leave_extra_snapshot();
alter table public.leave_requests enable always trigger leave_requests_extra_snapshot;

create function private.expense_extra_snapshot()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rule public.approval_extra_steps;
begin
  v_rule := private.extra_rule_now(new.organisation_id, 'expense');
  new.extra_step_id := case
    when v_rule.over_kobo is null or new.amount_kobo > v_rule.over_kobo then v_rule.id
  end;
  return new;
end;
$$;

revoke all on function private.expense_extra_snapshot() from public, anon, authenticated, service_role;
create trigger expense_claims_extra_snapshot before insert on public.expense_claims
  for each row execute function private.expense_extra_snapshot();
alter table public.expense_claims enable always trigger expense_claims_extra_snapshot;

-- Does this request need the extra approval? A rota change can raise the days after it was asked,
-- so the size is judged on the days asked and on the days counted now.
create function private.leave_extra_required(p_request public.leave_requests)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_request.extra_step_id is not null and (
    p_request.extra_needed
    or exists (
      select 1 from public.approval_extra_steps s
      join public.leave_types t on t.id = p_request.leave_type_id
      where s.id = p_request.extra_step_id
        and (
          s.over_days is null
          or p_request.days > s.over_days
          or (p_request.half is null and (
            select c.days from private.leave_count_days(
              p_request.organisation_id, p_request.worker_id, t.counting,
              p_request.start_date, p_request.end_date
            ) c
          ) > s.over_days)
        )
    )
  )
$$;

revoke all on function private.leave_extra_required(public.leave_requests) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. The extra approval is a line in each kind's own decisions
-- ---------------------------------------------------------------------------------------------

alter table public.leave_decisions drop constraint leave_decisions_step_values;
alter table public.leave_decisions add constraint leave_decisions_step_values
  check (step in ('line_manager', 'hr', 'extra'));

alter table public.expense_claim_decisions
  drop constraint expense_claim_decisions_step_value,
  drop constraint expense_claim_decisions_shape;
alter table public.expense_claim_decisions
  add constraint expense_claim_decisions_step_value check (
    step in ('manager', 'finance', 'extra', 'withdraw', 'cancel', 'costing', 'outside', 'outside_undo')
  ),
  add constraint expense_claim_decisions_shape check (
    case step
      when 'manager' then decision in ('approved', 'rejected')
      when 'finance' then decision in ('approved', 'rejected')
      when 'extra' then decision in ('approved', 'rejected')
      when 'withdraw' then decision = 'withdrawn'
      when 'cancel' then decision = 'cancelled' and reason is not null
      when 'outside' then decision = 'paid_outside' and reason is not null
      when 'outside_undo' then decision = 'paid_outside_undone' and reason is not null
      else decision = 'recorded' and cost_entry_id is not null
    end
    and (decision <> 'rejected' or reason is not null)
    and business_confirmed = (decision = 'approved')
  );

-- The gate: no leave becomes approved without the step it was made under.
create function private.leave_extra_gate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.leave_extra_required(new) and not exists (
    select 1 from public.leave_decisions d
    where d.request_id = new.id and d.step = 'extra' and d.decision = 'approved'
  ) then
    raise exception 'This request needs the extra approval your company set before HR can approve it.'
      using errcode = 'MLXA1';
  end if;
  return new;
end;
$$;

revoke all on function private.leave_extra_gate() from public, anon, authenticated, service_role;
create trigger leave_requests_extra_gate before update of status on public.leave_requests
  for each row when (new.status = 'approved') execute function private.leave_extra_gate();
alter table public.leave_requests enable always trigger leave_requests_extra_gate;

-- On a request with the step, no person approves twice, whichever step comes second.
create function private.leave_extra_people()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.leave_requests%rowtype;
begin
  select r.* into v_request from public.leave_requests r
  where r.organisation_id = new.organisation_id and r.id = new.request_id
  for update;
  v_request.days := greatest(v_request.days, new.days);
  if (new.step = 'extra' or private.leave_extra_required(v_request)) and exists (
    select 1 from public.leave_decisions d
    where d.request_id = new.request_id and d.decision = 'approved' and d.actor = new.actor
  ) then
    raise exception 'You approved another step of this request. A different person gives this one.'
      using errcode = 'MLXA2';
  end if;
  return new;
end;
$$;

revoke all on function private.leave_extra_people() from public, anon, authenticated, service_role;
create trigger leave_decisions_extra_people before insert on public.leave_decisions
  for each row when (new.decision = 'approved') execute function private.leave_extra_people();
alter table public.leave_decisions enable always trigger leave_decisions_extra_people;

-- Claims: the last existing approval is refused without the step; no person approves twice.
create function private.expense_extra_gate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim public.expense_claims;
begin
  select c.* into v_claim from public.expense_claims c
  where c.organisation_id = new.organisation_id and c.id = new.claim_id;
  if v_claim.extra_step_id is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('expense_claim:' || new.claim_id::text, 0));
  if exists (
    select 1 from public.expense_claim_decisions d
    where d.claim_id = new.claim_id and d.decision = 'approved' and d.decided_by = new.decided_by
  ) then
    raise exception 'You approved another step of this claim. A different person gives this one.'
      using errcode = 'MLXA2';
  end if;
  if (new.step = 'finance' or (new.step = 'manager' and not v_claim.needs_finance)) and not exists (
    select 1 from public.expense_claim_decisions d
    where d.claim_id = new.claim_id and d.step = 'extra' and d.decision = 'approved'
  ) then
    raise exception 'This claim needs the extra approval your company set first.' using errcode = 'MLXA1';
  end if;
  return new;
end;
$$;

revoke all on function private.expense_extra_gate() from public, anon, authenticated, service_role;
create trigger expense_claim_decisions_extra_gate before insert on public.expense_claim_decisions
  for each row when (new.decision = 'approved') execute function private.expense_extra_gate();
alter table public.expense_claim_decisions enable always trigger expense_claim_decisions_extra_gate;

-- ---------------------------------------------------------------------------------------------
-- 4. Who may give it
-- ---------------------------------------------------------------------------------------------

-- The logins of the chosen role or named manager, never the person the request is about.
create function private.extra_holders(
  p_organisation_id uuid,
  p_kind text,
  p_role text,
  p_membership_id uuid,
  p_worker_id uuid
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.role <> 'worker'
    and m.packs && private.manager_packs()
    and (
      m.id = p_membership_id
      or (p_role is not null and m.packs::text[] && array[p_role]
        -- Finance access a super admin gave counts once an owner has confirmed it.
        and (p_role <> 'finance' or m.payroll_approver_confirmed_at is not null
          or m.packs && array['owner', 'super_admin']::public.membership_role[]))
    )
    and not private.member_area_hidden(p_organisation_id, m.user_id, 'people')
    and (p_kind <> 'leave' or not private.member_area_hidden(p_organisation_id, m.user_id, 'leave'))
    and (p_worker_id is null or not (
      m.worker_id is not distinct from p_worker_id
      or exists (
        select 1 from public.workers w
        join auth.users u on lower(u.email) = lower(btrim(w.email))
        where w.organisation_id = p_organisation_id and w.id = p_worker_id and u.id = m.user_id
      )
    ))
$$;

revoke all on function private.extra_holders(uuid, text, text, uuid, uuid) from public, anon, authenticated, service_role;

create function private.extra_may_give(
  p_step_id uuid,
  p_worker_id uuid,
  p_subject_id uuid,
  p_creator uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_rule public.approval_extra_steps;
  v_done uuid[];
begin
  select s.* into v_rule from public.approval_extra_steps s where s.id = p_step_id;
  if v_uid is null or v_rule.id is null
    or private.expense_is_own(v_rule.organisation_id, p_worker_id)
    or private.member_area_hidden(v_rule.organisation_id, v_uid, 'people')
    or (v_rule.kind = 'leave' and private.member_area_hidden(v_rule.organisation_id, v_uid, 'leave'))
    or not exists (
      select 1 from public.memberships m
      where m.organisation_id = v_rule.organisation_id and m.user_id = v_uid
        and m.role <> 'worker' and m.packs && private.manager_packs()
    ) then
    return false;
  end if;
  v_done := array(
    select d.actor from public.leave_decisions d
    where v_rule.kind = 'leave' and d.request_id = p_subject_id and d.decision = 'approved'
    union all
    select d.decided_by from public.expense_claim_decisions d
    where v_rule.kind = 'expense' and d.claim_id = p_subject_id and d.decision = 'approved'
  ) || array[p_creator];
  if v_uid = any (v_done) then
    return false;
  end if;
  if exists (
    select 1 from private.extra_holders(v_rule.organisation_id, v_rule.kind, v_rule.approver_role,
      v_rule.approver_membership_id, p_worker_id) h (id)
    where h.id = v_uid
  ) then
    return true;
  end if;
  -- Nobody chosen can: an owner or super admin steps in.
  return private.has_role(v_rule.organisation_id, array['owner', 'super_admin'])
    and not exists (
      select 1 from private.extra_holders(v_rule.organisation_id, v_rule.kind, v_rule.approver_role,
        v_rule.approver_membership_id, p_worker_id) h (id)
      where not (h.id = any (array_remove(v_done, null)))
    );
end;
$$;

revoke all on function private.extra_may_give(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- "Ada Obi", "an HR approver": who a request is waiting for, or whom the setting names.
create function private.extra_label(p_step_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case s.approver_role
    when 'owner' then 'an owner'
    when 'super_admin' then 'a super admin'
    when 'admin' then 'an admin'
    when 'hr' then 'an HR approver'
    when 'finance' then 'a Finance approver'
    when 'ops_manager' then 'an operations manager'
    else coalesce(
      (select nullif(btrim(p.full_name), '') from public.memberships m
       join public.profiles p on p.user_id = m.user_id
       where m.organisation_id = s.organisation_id and m.id = s.approver_membership_id),
      'an owner or super admin')
  end
  from public.approval_extra_steps s where s.id = p_step_id
$$;

revoke all on function private.extra_label(uuid) from public, anon, authenticated, service_role;

-- Would somebody else still be able to give the last approval once p_giver has given the extra one?
-- The last approval is HR's for leave, and for a claim Finance's above the limit, else the manager's.
create function private.extra_leaves_finisher(
  p_organisation_id uuid,
  p_kind text,
  p_worker_id uuid,
  p_subject_id uuid,
  p_needs_finance boolean,
  p_giver uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.workers w on w.organisation_id = m.organisation_id and w.id = p_worker_id
    where m.organisation_id = p_organisation_id
      and m.role <> 'worker'
      and m.packs && private.manager_packs()
      and m.user_id <> p_giver
      and not exists (
        select 1 from public.leave_decisions d
        where p_kind = 'leave' and d.request_id = p_subject_id and d.decision = 'approved'
          and d.actor = m.user_id)
      and not exists (
        select 1 from public.expense_claim_decisions d
        where p_kind = 'expense' and d.claim_id = p_subject_id and d.decision = 'approved'
          and d.decided_by = m.user_id)
      and p_worker_id not in (select private.identity_worker_ids_for(m.user_id))
      and not exists (
        select 1 from auth.users u where u.id = m.user_id and lower(u.email) = lower(btrim(w.email)))
      and case
        when p_kind = 'leave' then
          m.packs && array['owner', 'admin', 'hr']::public.membership_role[]
          and (not private.member_area_hidden(p_organisation_id, m.user_id, 'leave')
            or w.line_manager_membership_id = m.id)
        else
          not private.member_area_hidden(p_organisation_id, m.user_id, 'people')
          and case
            when p_needs_finance then
              m.packs && array['owner', 'super_admin']::public.membership_role[]
              or ('finance' = any (m.packs) and m.payroll_approver_confirmed_at is not null)
            else
              m.packs && array['owner', 'super_admin']::public.membership_role[]
              or w.line_manager_membership_id = m.id
              or (m.worker_id is not null and m.worker_id = w.line_manager_worker_id
                and not private.membership_clock_linked(m.id))
          end
      end
  )
$$;

revoke all on function private.extra_leaves_finisher(uuid, text, uuid, uuid, boolean, uuid) from public, anon, authenticated, service_role;

-- L3: leave_request_list's rule for whose requests the caller reads.
create function private.extra_leave_visible(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
      private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager'])
      and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'leave')
    )
    or p_worker_id in (select private.my_reportee_ids())
$$;

revoke all on function private.extra_leave_visible(uuid, uuid) from public, anon, authenticated, service_role;

-- L5: the extra decision on each request, for the managers' leave pages.
create function private.leave_extra_decisions(p_organisation_id uuid, p_ids uuid[])
returns table (id uuid, decision text, note text, decided_at timestamptz, actor_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if private.session_uid() is null or p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    return;
  end if;
  return query
    select r.id, d.decision,
      case when private.has_role(p_organisation_id, array['owner', 'admin', 'hr'])
        or r.worker_id in (select private.my_reportee_ids())
        or private.leave_can_decide_step1(r.organisation_id, r.worker_id) then d.note end,
      d.created_at, nullif(btrim(p.full_name), '')
    from public.leave_requests r
    join public.leave_decisions d on d.request_id = r.id and d.step = 'extra'
    left join public.profiles p on p.user_id = d.actor
    where r.organisation_id = p_organisation_id and r.id = any (p_ids)
      and private.extra_leave_visible(r.organisation_id, r.worker_id);
end;
$$;

create function public.leave_extra_decisions(p_organisation_id uuid, p_ids uuid[])
returns table (id uuid, decision text, note text, decided_at timestamptz, actor_name text)
language sql stable set search_path = ''
as $$ select * from private.leave_extra_decisions(p_organisation_id, p_ids) $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Setting it
-- ---------------------------------------------------------------------------------------------

create function private.set_approval_extra_step(
  p_organisation_id uuid,
  p_kind text,
  p_enabled boolean,
  p_role text default null,
  p_membership_id uuid default null,
  p_over_days numeric default null,
  p_over_kobo bigint default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_now public.approval_extra_steps;
  v_role text := case when p_enabled then p_role end;
  v_member uuid := case when p_enabled then p_membership_id end;
  v_days numeric(5, 1) := case when p_enabled and p_kind = 'leave' then p_over_days end;
  v_kobo bigint := case when p_enabled and p_kind = 'expense' then p_over_kobo end;
  v_extra uuid[];
  v_final uuid[];
  v_first uuid[];
  v_id uuid;
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Approval steps are changed on screen, not through Lira.' using errcode = 'MLXA0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or super admin changes approval steps.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  perform private.assert_area_visible(p_organisation_id, 'people');
  if p_kind is null or p_kind not in ('leave', 'expense') or p_enabled is null
    or (v_days is not null and (v_days not between 0 and 366 or v_days * 2 <> trunc(v_days * 2)))
    or (v_kobo is not null and v_kobo not between 0 and 100000000000) then
    raise exception 'Check what you entered.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('approval_extra_steps:' || p_organisation_id::text, 0));
  select s.* into v_now from public.approval_extra_steps s
  where s.organisation_id = p_organisation_id and s.kind = p_kind order by s.seq desc limit 1;

  if p_enabled then
    if (v_role is null) = (v_member is null) then
      raise exception 'Choose a role or one person.' using errcode = 'MLXA5';
    end if;
    v_extra := array(select h.id from private.extra_holders(
      p_organisation_id, p_kind, v_role, v_member, null) h (id));
    if cardinality(v_extra) = 0 then
      raise exception 'Nobody can give that approval yet. Choose a role someone holds, or another person.'
        using errcode = 'MLXA5';
    end if;
    -- Who can give the last existing approval, and who the first.
    v_final := array(
      select m.user_id from public.memberships m
      where m.organisation_id = p_organisation_id and m.role <> 'worker'
        and case p_kind
          when 'leave' then m.packs && array['owner', 'admin', 'hr']::public.membership_role[]
          else m.packs && array['owner', 'super_admin']::public.membership_role[]
            or ('finance' = any (m.packs) and m.payroll_approver_confirmed_at is not null)
        end
        and not private.member_area_hidden(p_organisation_id, m.user_id, 'people'));
    v_first := array(
      select m.user_id from public.memberships m
      where m.organisation_id = p_organisation_id and m.role <> 'worker'
        and (
          m.packs && array['owner', 'super_admin', 'admin', 'ops_manager']::public.membership_role[]
          or exists (
            select 1 from public.workers w
            where w.organisation_id = p_organisation_id and w.status = 'active'
              and (w.line_manager_membership_id = m.id or w.line_manager_worker_id = m.worker_id)
          )
        ));
    -- Three different people, and someone besides the extra approver to give the last approval.
    if (select count(distinct u) from unnest(v_extra || v_final || v_first) u) < 3
      or not exists (select 1 from unnest(v_extra) e, unnest(v_final) f where e <> f) then
      raise exception 'Each step is a different person, so you need at least three approvers. Add another manager in Settings > Team first.'
        using errcode = 'MLXA3';
    end if;
  end if;

  if (v_now.id is null and not p_enabled)
    or (v_now.id is not null and v_now.enabled = p_enabled
      and v_now.approver_role is not distinct from v_role
      and v_now.approver_membership_id is not distinct from v_member
      and v_now.over_days is not distinct from v_days
      and v_now.over_kobo is not distinct from v_kobo) then
    return jsonb_build_object('changed', false);
  end if;
  insert into public.approval_extra_steps (
    organisation_id, kind, seq, enabled, approver_role, approver_membership_id, over_days,
    over_kobo, set_by
  ) values (
    p_organisation_id, p_kind, coalesce(v_now.seq, 0) + 1, p_enabled, v_role, v_member, v_days,
    v_kobo, v_uid
  ) returning id into v_id;
  return jsonb_build_object('changed', true, 'id', v_id);
end;
$$;

-- The latest rule of each kind, and the managers who can be named.
create function private.approval_extra_setup(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or super admin changes approval steps.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'rules', coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', s.kind, 'enabled', s.enabled, 'role', s.approver_role,
        'membership_id', s.approver_membership_id, 'over_days', s.over_days,
        'over_kobo', s.over_kobo::text, 'label', private.extra_label(s.id)))
      from (
        select distinct on (e.kind) e.* from public.approval_extra_steps e
        where e.organisation_id = p_organisation_id order by e.kind, e.seq desc
      ) s
    ), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id,
        'name', coalesce(nullif(btrim(p.full_name), ''), 'A manager')) order by p.full_name, m.id)
      from public.memberships m
      left join public.profiles p on p.user_id = m.user_id
      where m.organisation_id = p_organisation_id and m.role <> 'worker'
        and m.packs && private.manager_packs()
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. What waits, and giving it
-- ---------------------------------------------------------------------------------------------

-- Everything waiting for the extra approval that the caller may give.
create function private.extra_approvals_waiting(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'Sign in to your company first.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(x.item order by x.since, x.id)
    from (
      select r.id, r.created_at as since, jsonb_build_object(
        'kind', 'leave', 'id', r.id, 'since', r.created_at,
        'worker_name', w.first_name || ' ' || w.last_name, 'staff_id', w.staff_id,
        'leave_type', t.name, 'start_date', r.start_date, 'end_date', r.end_date,
        'days', r.days, 'half', r.half, 'counting', t.counting,
        -- L2: the reason only for those leave_request_list shows it to.
        'reason', case when private.has_role(p_organisation_id, array['owner', 'admin', 'hr'])
          or r.worker_id in (select private.my_reportee_ids())
          or private.leave_can_decide_step1(r.organisation_id, r.worker_id) then r.reason end
      ) as item
      from public.leave_requests r
      join public.workers w on w.organisation_id = r.organisation_id and w.id = r.worker_id
      join public.leave_types t on t.id = r.leave_type_id
      where r.organisation_id = p_organisation_id and r.status = 'pending_hr'
        and r.extra_step_id is not null
        and not exists (
          select 1 from public.leave_decisions d where d.request_id = r.id and d.step = 'extra')
        and private.extra_may_give(r.extra_step_id, r.worker_id, r.id, r.created_by)
        and private.leave_extra_required(r)
      union all
      select c.id, c.created_at, jsonb_build_object(
        'kind', 'expense', 'id', c.id, 'since', c.created_at,
        'worker_name', w.first_name || ' ' || w.last_name, 'staff_id', w.staff_id,
        'category', c.category, 'amount_kobo', c.amount_kobo::text, 'spent_on', c.spent_on,
        'note', c.note
      )
      from public.expense_claims c
      join public.workers w on w.organisation_id = c.organisation_id and w.id = c.worker_id
      where c.organisation_id = p_organisation_id and c.extra_step_id is not null
        and not exists (
          select 1 from public.expense_claim_decisions d
          where d.claim_id = c.id and d.step = 'extra')
        and private.expense_status(c)
          = case when c.needs_finance then 'waiting_finance' else 'waiting_manager' end
        and private.extra_may_give(c.extra_step_id, c.worker_id, c.id, c.submitted_by)
    ) x
  ), '[]'::jsonb);
end;
$$;

-- For screens that list requests: which of these still wait for the extra approval, and for whom.
create function private.extra_waiting_for(p_organisation_id uuid, p_kind text, p_ids uuid[])
returns table (id uuid, waiting_for text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if private.session_uid() is null or p_organisation_id is null
    or not exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = private.session_uid()
        and m.packs && private.manager_packs()
    ) then
    return;
  end if;
  return query
    select r.id, private.extra_label(r.extra_step_id)
    from public.leave_requests r
    where p_kind = 'leave' and r.organisation_id = p_organisation_id and r.id = any (p_ids)
      and r.status in ('pending_line_manager', 'pending_hr') and r.extra_step_id is not null
      and not exists (
        select 1 from public.leave_decisions d where d.request_id = r.id and d.step = 'extra')
      and private.leave_extra_required(r)
      and private.extra_leave_visible(r.organisation_id, r.worker_id);
end;
$$;

create function private.decide_extra_approval(
  p_organisation_id uuid,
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
  v_request public.leave_requests%rowtype;
  v_claim public.expense_claims;
  v_note text;
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The extra approval is given on screen, not through Lira.' using errcode = 'MLXA0';
  end if;
  if v_uid is null or p_organisation_id is null or p_approve is null or p_id is null
    or p_kind is null or p_kind not in ('leave', 'expense') then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  if p_kind = 'leave' then
    select r.* into v_request from public.leave_requests r
    where r.organisation_id = p_organisation_id and r.id = p_id for update;
    if v_request.id is null or v_request.extra_step_id is null
      or not private.extra_may_give(
        v_request.extra_step_id, v_request.worker_id, v_request.id, v_request.created_by) then
      raise exception 'This isn''t yours to approve.' using errcode = '42501';
    end if;
    if v_request.status <> 'pending_hr' or not private.leave_extra_required(v_request)
      or exists (
        select 1 from public.leave_decisions d where d.request_id = p_id and d.step = 'extra') then
      raise exception 'This request has moved on. Refresh the page.' using errcode = 'MLXA4';
    end if;
    if p_approve and not private.extra_leaves_finisher(
      p_organisation_id, 'leave', v_request.worker_id, p_id, false, v_uid) then
      raise exception 'Nobody else could give HR''s approval after yours. Add another HR person or owner to finish this.'
        using errcode = 'MLXA7';
    end if;
    v_note := private.leave_clean_text(p_reason, 500);
    if not p_approve and v_note is null then
      raise exception 'Say why, so the worker knows.' using errcode = '22023';
    end if;
    insert into public.leave_decisions (
      organisation_id, request_id, worker_id, step, decision, note, certificate_seen, days, actor
    ) values (
      p_organisation_id, p_id, v_request.worker_id, 'extra',
      case when p_approve then 'approved' else 'declined' end, v_note, false, v_request.days, v_uid
    );
    if not p_approve then
      update public.leave_requests r
      set status = 'declined', decided_at = now()
      where r.organisation_id = p_organisation_id and r.id = p_id;
    end if;
    return jsonb_build_object('status', case when p_approve then 'pending_hr' else 'declined' end);
  end if;

  v_claim := private.expense_locked(p_organisation_id, p_id);
  if v_claim.extra_step_id is null
    or not private.extra_may_give(
      v_claim.extra_step_id, v_claim.worker_id, v_claim.id, v_claim.submitted_by) then
    raise exception 'This isn''t yours to approve.' using errcode = '42501';
  end if;
  if private.expense_status(v_claim)
      <> (case when v_claim.needs_finance then 'waiting_finance' else 'waiting_manager' end)
    or exists (
      select 1 from public.expense_claim_decisions d where d.claim_id = p_id and d.step = 'extra') then
    raise exception 'This claim has moved on. Refresh the page.' using errcode = 'MLXA4';
  end if;
  if not p_approve then
    v_note := private.cost_plain_text(p_reason, 3, 300,
      'Say why in 3 to 300 characters of plain text, without web addresses or personal numbers.');
    perform private.expense_line(v_claim, 'extra', 'rejected', v_uid, v_note, null);
    perform private.expense_notice(v_claim, 'Your expense claim was not approved');
    return jsonb_build_object('status', 'rejected');
  end if;
  if p_business is not true then
    raise exception 'Tick to confirm it was a business expense and not more than the receipt.'
      using errcode = 'MLEXE';
  end if;
  if not private.extra_leaves_finisher(
    p_organisation_id, 'expense', v_claim.worker_id, p_id, v_claim.needs_finance, v_uid) then
    raise exception 'Nobody else could finish this claim after you. Add another owner, super admin or Finance person.'
      using errcode = 'MLXA7';
  end if;
  perform private.expense_line(v_claim, 'extra', 'approved', v_uid, null, null);
  return jsonb_build_object('status', private.expense_status(v_claim));
end;
$$;

create function public.set_approval_extra_step(
  p_organisation_id uuid, p_kind text, p_enabled boolean, p_role text default null,
  p_membership_id uuid default null, p_over_days numeric default null, p_over_kobo bigint default null
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.set_approval_extra_step(p_organisation_id, p_kind, p_enabled, p_role,
  p_membership_id, p_over_days, p_over_kobo) $$;

create function public.approval_extra_setup(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.approval_extra_setup(p_organisation_id) $$;

create function public.extra_approvals_waiting(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.extra_approvals_waiting(p_organisation_id) $$;

create function public.extra_waiting_for(p_organisation_id uuid, p_kind text, p_ids uuid[])
returns table (id uuid, waiting_for text) language sql stable set search_path = ''
as $$ select * from private.extra_waiting_for(p_organisation_id, p_kind, p_ids) $$;

create function public.decide_extra_approval(
  p_organisation_id uuid, p_kind text, p_id uuid, p_approve boolean, p_reason text default null,
  p_business boolean default false
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.decide_extra_approval(p_organisation_id, p_kind, p_id, p_approve, p_reason, p_business) $$;

do $grants$
declare
  f text;
begin
  foreach f in array array[
    'set_approval_extra_step(uuid, text, boolean, text, uuid, numeric, bigint)',
    'approval_extra_setup(uuid)',
    'extra_approvals_waiting(uuid)',
    'extra_waiting_for(uuid, text, uuid[])',
    'decide_extra_approval(uuid, text, uuid, boolean, text, boolean)',
    'leave_extra_decisions(uuid, uuid[])'
  ] loop
    execute format('revoke all on function private.%s from public, anon, service_role', f);
    execute format('grant execute on function private.%s to authenticated', f);
    execute format('revoke all on function public.%s from public, anon, service_role', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end;
$grants$;

-- ---------------------------------------------------------------------------------------------
-- 7. The screens and lists that already decide or count these
-- ---------------------------------------------------------------------------------------------

create function private.patch_once(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> 1 then
    raise exception '%: expected this exactly once: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

do $patch$
begin
  -- Bulk approval says why it left a request out.
  perform private.patch_once('private.bulk_approve_leave(uuid, uuid[], boolean)'::regprocedure,
    '''MLLQ2'', ''MLLQ4'', ''MLLQ6'',',
    '''MLLQ2'', ''MLLQ4'', ''MLLQ6'', ''MLXA1'', ''MLXA2'', -- 4.2a
              ');

  -- Home and the inbox don't count a claim whose last approval must wait.
  perform private.patch_once('private.expense_claims_to_decide(uuid)'::regprocedure,
    'and private.expense_next_step(c, private.expense_status(c)) is not null',
    'and private.expense_next_step(c, private.expense_status(c)) is not null
    -- 4.2a: the last approval waits for the extra one.
    and not (c.extra_step_id is not null
      and (c.needs_finance = (private.expense_status(c) = ''waiting_finance''))
      and not exists (
        select 1 from public.expense_claim_decisions x where x.claim_id = c.id and x.step = ''extra''))');

  -- Claim lists say what a claim waits for.
  perform private.patch_once('private.expense_row(public.expense_claims, text)'::regprocedure,
    '''status'', p_status,',
    '''status'', p_status,
    -- 4.2a
    ''extra_waiting'', case
      when p_claim.extra_step_id is not null and p_status in (''waiting_manager'', ''waiting_finance'')
        and not exists (
          select 1 from public.expense_claim_decisions x
          where x.claim_id = p_claim.id and x.step = ''extra'')
      then private.extra_label(p_claim.extra_step_id) end,');

  -- The extra approver sees the receipt they are asked about.
  perform private.patch_once('private.expense_receipt_path(uuid, uuid)'::regprocedure,
    'or private.expense_may_read(p_organisation_id, v_claim.worker_id)',
    'or private.expense_may_read(p_organisation_id, v_claim.worker_id)
    -- 4.2a
    or (v_claim.extra_step_id is not null
      and private.expense_status(v_claim)
        = (case when v_claim.needs_finance then ''waiting_finance'' else ''waiting_manager'' end)
      and not exists (
        select 1 from public.expense_claim_decisions x
        where x.claim_id = v_claim.id and x.step = ''extra'')
      and private.extra_may_give(
        v_claim.extra_step_id, v_claim.worker_id, v_claim.id, v_claim.submitted_by))');
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);
