-- Slice 8.8: Phase 8 owner follow-ups (docs/PHASE_8.md "What 8.8 built"). The owner answered the
-- Phase 8 open questions on 11 Dec 2026; merge approved under the standing Phase 8 approval. The
-- merged Phase 8 migrations are in production and are never edited: what changes is restated
-- here, keeping every earlier line.
--
-- 1. Budget approval (owner answer 2: "yes, a second person"). A budget line version entered by
--    one person counts only once a different person approves it: an owner, a super admin,
--    Finance, an operations manager or someone with the Projects pack, with Projects shown, never
--    the person who entered it (MLBGB). Insert-only decisions in
--    public.project_budget_line_decisions (one a version, approved or rejected with a reason),
--    written only through decide_project_budget_line. Until then the version shows as "Waiting
--    for approval" and the line's last approved version stays in force (or, for a new line,
--    nothing). Only a line's latest version is decided (MLBGC). No solo path: a company where
--    nobody else could approve sees that a second person is needed (Claude default under the
--    owner's delegation, 11 Dec 2026). Versions written before this migration count as approved
--    ("before approvals were needed", basis before_approvals, audited by the row trigger). Lira
--    never approves (registry agent: false).
-- 2. Who sees project labour (owner answer 3 and the owner's decision of 11 Dec 2026, "Actual
--    cost, accept risk"): the owner, super admins, Finance (with or without Payroll shown),
--    operations managers and the Projects pack see the actual project labour cost for any month;
--    the owner accepts that on a small project they can work out one person's pay. HR doesn't
--    read projects; admins see no labour naira. Restated in private.project_budget.
-- 3. Notices (owner answer 1): three secret-key reads give the server what an email needs, names
--    and project and KPI names only (no amounts, no personal data), and whom to tell:
--    * project_scope_change_notice(org, change, 'raised'): the people who can decide the request
--      (8.2's private.project_scope_decider), never the person who raised it;
--    * project_scope_change_notice(org, change, 'decided'): the person who raised it, after an
--      approval or a rejection by someone else (a withdrawal tells nobody);
--    * project_kpi_red_notice(org, measurement): the project's manager and the company's owners,
--      only when this reading turned the KPI's reading in force red after it wasn't, never the
--      person who recorded it.
--    The server claims each email with public.claim_manager_email (kinds project_scope_raised,
--    project_scope_decided, project_kpi_red; once a record, inside the shared manager caps;
--    manager_emails rows are audited) and sends it after the change has committed.
--
-- Review fixes (PR #201, 11 Dec 2026), in this migration:
-- H1  (superseded by the owner's decision below: there is no total view any more.)
-- M1  each released payslip is split over the days it paid (its standing timesheet_line sources),
--     so a day approved after a release never re-divides it (also the 8.7 follow-up).
-- M2  project notices have their own claim, `claim_project_notice_email`: 10 emails a company a
--     day and one off-track notice a KPI a day, outside the shared caps (emails_sent_24h and
--     claim_manager_email restated, keeping every line).
-- M3  save_ and remove_project_budget_line restated: a line is removed only once its removal is
--     approved; a waiting or rejected removal leaves it open; a second waiting removal is refused.
-- L3  no "raised" notice on a cancelled project.
--
-- Re-review fixes (11 Dec 2026), in this migration:
-- H-1 a payslip's paid days are its standing timesheet_line sources plus, for a whole-period run,
--     the worker's days that stood approved when the run was approved (the engine names only some
--     days), unless another released payslip pays them (private.payslip_paid_days).
-- H-2 (superseded by the owner's decision below: no estimate, actual cost for the allowed roles.)
-- M-1 a payslip with no paid day of its own (correction, one-off, bonus) is shared over the
--     worker's paid days in its run's period.
-- L-1 a removal copies the version in force; L-2 "nothing changes" after a removal is checked
--     against the version in force; L-3 (superseded: no total view).
--
-- Third review fixes and the owner's decision (11 Dec 2026), in this migration:
-- Owner: "Actual cost, accept risk". The allowed roles see actual labour for any month; the total
--     view, run-average pricing, its rules and reasons are gone.
-- H-A no timing rule: a whole-period run paid every approved day of the worker in its period that
--     no other released payslip sources (a monthly worker's late day joins its period's payslip).
-- L-A shared days counted once per worker; L-B a payslip with no paid day is one "not linked to any
--     day" row, so released cost = tagged + untagged + not linked, to the kobo; L-F the paid days
--     are worked out once per read, for runs starting by the end of the month read.
--
-- Ordering (9.2): this migration sorts after 9.2's 20261212110000_data_export.sql, so the one
-- trigger here that fires on DELETE (project_budget_line_decisions_guard) carries 9.2's deletion
-- bypass written by hand: WHEN (NOT private.deleting_company_row(old.organisation_id)). No
-- function or trigger 9.0 (20261212090000) or 9.2 restated is restated here.
--
-- Refusals: MLBG1 never edited or deleted; MLBG2 a cancelled project; MLBG5 the version wasn't
-- found; MLBG9 a rejection needs a reason; MLBGB nobody approves a version they entered; MLBGC a
-- newer version was entered since; MLBGD already decided; 42501 the wrong role; MLAR1 Projects
-- hidden; 22023 the decision.

-- ---------------------------------------------------------------------------------------------
-- 1. Budget approval decisions
-- ---------------------------------------------------------------------------------------------

create table public.project_budget_line_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  -- The budget line version decided.
  budget_line_id uuid not null,
  decision text not null
    constraint project_budget_line_decisions_decision check (decision in ('approved', 'rejected')),
  -- 'person': decided by a second person; 'before_approvals': a version written before 8.8,
  -- counted as approved by this migration.
  basis text not null default 'person'
    constraint project_budget_line_decisions_basis check (basis in ('person', 'before_approvals')),
  reason text
    constraint project_budget_line_decisions_reason check (
      reason is null
      or (
        reason = btrim(reason)
        and char_length(reason) between 3 and 500
        and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
        and reason !~* '(://|www\.)'
      )
    ),
  decided_by uuid,
  decided_by_membership_id uuid,
  decided_at timestamptz not null default now(),
  constraint project_budget_line_decisions_organisation_id_id_key unique (organisation_id, id),
  constraint project_budget_line_decisions_version_key unique (budget_line_id),
  constraint project_budget_line_decisions_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  -- The version is one of this project's.
  constraint project_budget_line_decisions_line_fkey foreign key (organisation_id, project_id, budget_line_id)
    references public.project_budget_lines (organisation_id, project_id, id),
  constraint project_budget_line_decisions_person check (
    (basis = 'person') = (decided_by is not null)
  ),
  constraint project_budget_line_decisions_reject_reason check (decision <> 'rejected' or reason is not null),
  constraint project_budget_line_decisions_before check (basis = 'person' or decision = 'approved')
);

create index project_budget_line_decisions_org_project_idx
  on public.project_budget_line_decisions (organisation_id, project_id);

comment on table public.project_budget_line_decisions is
  'Budget approval (slice 8.8, owner 11 Dec 2026): one decision a budget line version, approved or rejected (with a reason) by a second person: an owner, a super admin, Finance, an operations manager or the Projects pack, never the person who entered it. A version counts in the budget only once approved; the line''s last approved version stays in force meanwhile. Insert-only; written only through decide_project_budget_line. Rows with basis before_approvals are versions written before 8.8.';

-- Insert-only, whoever writes (MLBG1, 8.4's guard).
-- 9.2's deletion bypass (20261212110000_data_export.sql), written here by hand: the guard stands
-- aside only for the deleting company's own rows inside `delete_company_data`'s transaction.
create trigger project_budget_line_decisions_guard before update or delete
  on public.project_budget_line_decisions
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.project_budget_guard();
create trigger project_budget_line_decisions_no_truncate before truncate
  on public.project_budget_line_decisions
  for each statement execute function private.project_budget_guard();
alter table public.project_budget_line_decisions
  enable always trigger project_budget_line_decisions_guard;
alter table public.project_budget_line_decisions
  enable always trigger project_budget_line_decisions_no_truncate;

create trigger project_budget_line_decisions_audit after insert
  on public.project_budget_line_decisions
  for each row execute function private.audit_row_change();

-- Every version written so far counts as before: approved before approvals were needed. Audited
-- by the row trigger above (no actor).
insert into public.project_budget_line_decisions (
  organisation_id, project_id, budget_line_id, decision, basis, decided_at
)
select b.organisation_id, b.project_id, b.id, 'approved', 'before_approvals', b.created_at
from public.project_budget_lines b;

-- Two people, whoever writes (MLBGB): the decider is never the person who entered the version,
-- and no later row is "before approvals". Enabled always, so the table owner is held to it too.
create function private.project_budget_line_decisions_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.basis <> 'person' then
    raise exception 'A budget line version is approved by a person.' using errcode = 'MLBGB';
  end if;
  if exists (
    select 1 from public.project_budget_lines b
    where b.id = new.budget_line_id and b.created_by = new.decided_by
  ) then
    raise exception 'Nobody approves a budget line they entered. Ask someone else who approves budgets.'
      using errcode = 'MLBGB';
  end if;
  return new;
end;
$$;

revoke all on function private.project_budget_line_decisions_before_insert() from public, anon, authenticated;

create trigger project_budget_line_decisions_before_insert before insert
  on public.project_budget_line_decisions
  for each row execute function private.project_budget_line_decisions_before_insert();
alter table public.project_budget_line_decisions
  enable always trigger project_budget_line_decisions_before_insert;

-- Read as the budget lines are (the project readers); written only by the definer below.
alter table public.project_budget_line_decisions enable row level security;

create policy project_budget_line_decisions_select on public.project_budget_line_decisions
  for select to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );

revoke all on table public.project_budget_line_decisions from anon, authenticated, service_role;
grant select on table public.project_budget_line_decisions to authenticated, service_role;

-- CR.4: the Projects page, as the budget lines.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('project_budget_line_decisions', '{projects}', null, null, false, null);

create policy project_budget_line_decisions_area on public.project_budget_line_decisions
  as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));

-- Who approves budget lines: an owner, a super admin, Finance, an operations manager or the
-- Projects pack, with Projects shown (owner answer 2). Admins enter lines but don't approve.
create function private.project_budget_approver(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null and exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_user_id
      and m.packs::text[] && array['owner', 'super_admin', 'finance', 'ops_manager', 'projects']
  ) and not private.member_area_hidden(p_organisation_id, p_user_id, 'projects')
$$;

revoke all on function private.project_budget_approver(uuid, uuid) from public, anon, authenticated;

-- Each version of a project's budget with where it stands: its decision, whether it is its line's
-- latest, whether it is the line's version in force (the latest approved one, not a removal) and
-- whether it waits (the latest, undecided).
create function private.project_budget_versions(p_organisation_id uuid, p_project_id uuid)
returns table (
  id uuid,
  line_id uuid,
  version integer,
  decision text,
  basis text,
  decided_by uuid,
  decision_reason text,
  decided_at timestamptz,
  latest boolean,
  in_force boolean,
  waiting boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with v as (
    select l.id, l.line_id, l.version, l.removed, d.decision, d.basis, d.decided_by,
      d.reason as decision_reason, d.decided_at,
      l.version = max(l.version) over (partition by l.line_id) as latest,
      max(l.version) filter (where d.decision = 'approved') over (partition by l.line_id)
        as approved_version
    from public.project_budget_lines l
    left join public.project_budget_line_decisions d on d.budget_line_id = l.id
    where l.organisation_id = p_organisation_id and l.project_id = p_project_id
  )
  select v.id, v.line_id, v.version, v.decision, v.basis, v.decided_by, v.decision_reason,
    v.decided_at, v.latest,
    (v.version = v.approved_version and not v.removed) as in_force,
    (v.latest and v.decision is null) as waiting
  from v
$$;

revoke all on function private.project_budget_versions(uuid, uuid) from public, anon, authenticated;

-- Approves or rejects a budget line version (its line's latest, MLBGC; once, MLBGD), never one
-- the decider entered (MLBGB). A rejection needs a reason (MLBG9). A cancelled project is
-- refused by private.project_budget_lock (MLBG2), taken before the version is read.
create function private.decide_project_budget_line(
  p_organisation_id uuid,
  p_project_id uuid,
  p_version_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_row public.project_budget_lines%rowtype;
  v_reason text;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && array['owner', 'super_admin', 'finance', 'ops_manager', 'projects']
  ) then
    raise exception 'Only an owner, a super admin, Finance, an operations manager or someone with Projects approves budget lines.'
      using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, v_uid, 'projects') then
    raise exception 'This part of the app is hidden for your role (projects). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'Choose approve or reject.' using errcode = '22023';
  end if;
  perform private.project_budget_lock(p_organisation_id, p_project_id);

  select b.* into v_row
  from public.project_budget_lines b
  where b.organisation_id = p_organisation_id and b.project_id = p_project_id
    and b.id = p_version_id;
  if v_row.id is null then
    raise exception 'That budget line version wasn''t found.' using errcode = 'MLBG5';
  end if;
  if exists (
    select 1 from public.project_budget_line_decisions d where d.budget_line_id = v_row.id
  ) then
    raise exception 'This version was decided already.' using errcode = 'MLBGD';
  end if;
  if exists (
    select 1 from public.project_budget_lines n
    where n.line_id = v_row.line_id and n.version > v_row.version
  ) then
    raise exception 'A newer version of this line was entered since. Refresh the page and decide that one.'
      using errcode = 'MLBGC';
  end if;
  if v_row.created_by = v_uid then
    raise exception 'Nobody approves a budget line they entered. Ask someone else who approves budgets.'
      using errcode = 'MLBGB';
  end if;
  if p_decision = 'rejected' and nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why the version is rejected.' using errcode = 'MLBG9';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is not null then
    v_reason := private.cost_plain_text(p_reason, 3, 500,
      'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
  end if;

  insert into public.project_budget_line_decisions (
    organisation_id, project_id, budget_line_id, decision, basis, reason, decided_by,
    decided_by_membership_id
  ) values (
    p_organisation_id, p_project_id, v_row.id, p_decision, 'person', v_reason, v_uid,
    private.project_scope_membership(p_organisation_id, v_uid)
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'decision', p_decision, 'line_id', v_row.line_id,
    'version', v_row.version);
end;
$$;

revoke all on function private.decide_project_budget_line(uuid, uuid, uuid, text, text) from public, anon;
grant execute on function private.decide_project_budget_line(uuid, uuid, uuid, text, text) to authenticated;

create function public.decide_project_budget_line(
  p_organisation_id uuid,
  p_project_id uuid,
  p_version_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.decide_project_budget_line(p_organisation_id, p_project_id, p_version_id,
    p_decision, p_reason)
$$;

revoke all on function public.decide_project_budget_line(uuid, uuid, uuid, text, text) from public, anon;
grant execute on function public.decide_project_budget_line(uuid, uuid, uuid, text, text) to authenticated;

-- Review M3: whether a budget line is removed: its latest approved version is a removal. A
-- removal waiting for approval, or rejected, leaves the line as it was.
create function private.project_budget_line_removed(p_line_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select l.removed
    from public.project_budget_lines l
    join public.project_budget_line_decisions d
      on d.budget_line_id = l.id and d.decision = 'approved'
    where l.line_id = p_line_id
    order by l.version desc
    limit 1
  ), false)
$$;

revoke all on function private.project_budget_line_removed(uuid) from public, anon, authenticated;

-- Review M3: save_project_budget_line restated from 8.4 (20261211140000), keeping every line,
-- except that a line counts as removed only when its removal is approved (a waiting or rejected
-- removal leaves the line open to a change), "nothing changes" is checked only against a version
-- that isn't a removal (a change after a removal undoes it), and the 200-line count leaves out
-- only lines whose removal is approved. A new version is still based on the latest version.
create or replace function private.save_project_budget_line(
  p_organisation_id uuid,
  p_project_id uuid,
  p_category text,
  p_description text,
  p_amount_kobo text,
  p_cost_category_id uuid default null,
  p_phase_id uuid default null,
  p_line_id uuid default null,
  p_base_version integer default null,
  p_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_latest public.project_budget_lines%rowtype;
  v_same public.project_budget_lines%rowtype;
  v_description text;
  v_reason text;
  v_id uuid := gen_random_uuid();
  v_version integer := 1;
  v_line uuid;
  v_amount bigint;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  perform private.project_budget_lock(p_organisation_id, p_project_id);

  if p_category is null or p_category not in ('labour', 'materials', 'cost') then
    raise exception 'Choose labour, materials or a cost category.' using errcode = 'MLBG3';
  end if;
  if (p_category = 'cost') <> (p_cost_category_id is not null) then
    raise exception 'Choose the cost category for a cost line, and none for labour or materials.'
      using errcode = 'MLBG3';
  end if;
  -- Whole kobo as text (no number ever holds kobo in the app).
  if p_amount_kobo is null or btrim(p_amount_kobo) !~ '^[0-9]{1,13}$' then
    raise exception 'Enter an amount above ₦0 and at most ₦10,000,000,000.' using errcode = 'MLBG6';
  end if;
  v_amount := btrim(p_amount_kobo)::bigint;
  if v_amount < 1 or v_amount > 1000000000000 then
    raise exception 'Enter an amount above ₦0 and at most ₦10,000,000,000.' using errcode = 'MLBG6';
  end if;
  if p_phase_id is not null and not exists (
    select 1 from public.project_phases ph
    where ph.organisation_id = p_organisation_id and ph.project_id = p_project_id
      and ph.id = p_phase_id
  ) then
    raise exception 'Choose one of this project''s phases, or none.' using errcode = 'MLBG4';
  end if;
  v_description := private.cost_plain_text(p_description, 2, 200,
    'Describe the line in 2 to 200 characters of plain text, without web addresses or personal numbers.');

  if p_line_id is not null then
    select b.* into v_latest
    from public.project_budget_lines b
    where b.organisation_id = p_organisation_id and b.project_id = p_project_id
      and b.line_id = p_line_id
    order by b.version desc
    limit 1;
    if v_latest.id is null then
      raise exception 'That budget line wasn''t found.' using errcode = 'MLBG5';
    end if;
    -- Review M3: removed only once the removal is approved.
    if private.project_budget_line_removed(v_latest.line_id) then
      raise exception 'That budget line was removed. Add a new line instead.' using errcode = 'MLBG5';
    end if;
    if p_base_version is distinct from v_latest.version then
      raise exception 'This line changed since you opened it. Refresh the page and try again.'
        using errcode = 'MLBG5';
    end if;
    if nullif(btrim(coalesce(p_reason, '')), '') is null then
      raise exception 'Say why the line changes.' using errcode = 'MLBG9';
    end if;
    v_reason := private.cost_plain_text(p_reason, 3, 500,
      'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
    -- Re-review L-2: after a removal (waiting or rejected) "nothing changes" is checked against
    -- the version in force (the latest approved one); otherwise against the latest version.
    if v_latest.removed then
      select b.* into v_same
      from public.project_budget_lines b
      join public.project_budget_line_decisions d
        on d.budget_line_id = b.id and d.decision = 'approved'
      where b.organisation_id = p_organisation_id and b.line_id = v_latest.line_id
        and not b.removed
      order by b.version desc
      limit 1;
    else
      v_same := v_latest;
    end if;
    if v_same.id is not null
      and v_same.category = p_category
      and v_same.cost_category_id is not distinct from p_cost_category_id
      and v_same.phase_id is not distinct from p_phase_id
      and v_same.description = v_description
      and v_same.amount_kobo = v_amount then
      raise exception 'Change the amount, the category, the phase or the description.'
        using errcode = 'MLBG7';
    end if;
    v_line := v_latest.line_id;
    v_version := v_latest.version + 1;
  else
    if (
      select count(*) from (
        select distinct b.line_id
        from public.project_budget_lines b
        where b.organisation_id = p_organisation_id and b.project_id = p_project_id
      ) x
      where not private.project_budget_line_removed(x.line_id)
    ) >= 200 then
      raise exception 'A project has at most 200 budget lines. Remove one first.' using errcode = 'MLBG8';
    end if;
    v_line := v_id;
  end if;

  if p_category = 'cost' and not exists (
    select 1 from public.cost_categories c
    where c.organisation_id = p_organisation_id and c.id = p_cost_category_id
      and (c.status = 'active' or c.id is not distinct from v_latest.cost_category_id)
  ) then
    raise exception 'Choose an active cost category of the company.' using errcode = 'MLBG3';
  end if;

  insert into public.project_budget_lines (
    id, organisation_id, project_id, line_id, version, category, cost_category_id, phase_id,
    description, amount_kobo, removed, reason, created_by, created_by_membership_id
  ) values (
    v_id, p_organisation_id, p_project_id, v_line, v_version, p_category, p_cost_category_id,
    p_phase_id, v_description, v_amount, false, v_reason, v_uid,
    private.project_scope_membership(p_organisation_id, v_uid)
  );
  return jsonb_build_object('id', v_id, 'line_id', v_line, 'version', v_version);
end;
$$;

-- Review M3: remove_project_budget_line restated from 8.4, keeping every line, except that a
-- line counts as removed only when its removal is approved, a removal already waiting is refused
-- (MLBG5), and the removal copies the version in force (re-review L-1).
create or replace function private.remove_project_budget_line(
  p_organisation_id uuid,
  p_project_id uuid,
  p_line_id uuid,
  p_base_version integer,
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
  v_latest public.project_budget_lines%rowtype;
  v_values public.project_budget_lines%rowtype;
  v_reason text;
  v_id uuid;
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);
  perform private.project_budget_lock(p_organisation_id, p_project_id);
  select b.* into v_latest
  from public.project_budget_lines b
  where b.organisation_id = p_organisation_id and b.project_id = p_project_id
    and b.line_id = p_line_id
  order by b.version desc
  limit 1;
  if v_latest.id is null or private.project_budget_line_removed(v_latest.line_id) then
    raise exception 'That budget line wasn''t found or was removed already.' using errcode = 'MLBG5';
  end if;
  if v_latest.removed and not exists (
    select 1 from public.project_budget_line_decisions d where d.budget_line_id = v_latest.id
  ) then
    raise exception 'A removal of this line already waits for approval.' using errcode = 'MLBG5';
  end if;
  if p_base_version is distinct from v_latest.version then
    raise exception 'This line changed since you opened it. Refresh the page and try again.'
      using errcode = 'MLBG5';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why the line is removed.' using errcode = 'MLBG9';
  end if;
  v_reason := private.cost_plain_text(p_reason, 3, 500,
    'Give the reason in 3 to 500 characters of plain text, without web addresses or personal numbers.');
  -- Re-review L-1: the removal copies the version in force (the latest approved one that isn't a
  -- removal); a line never approved copies its latest version that isn't a removal.
  select b.* into v_values
  from public.project_budget_lines b
  join public.project_budget_line_decisions d
    on d.budget_line_id = b.id and d.decision = 'approved'
  where b.organisation_id = p_organisation_id and b.line_id = v_latest.line_id and not b.removed
  order by b.version desc
  limit 1;
  if v_values.id is null then
    select b.* into v_values
    from public.project_budget_lines b
    where b.organisation_id = p_organisation_id and b.line_id = v_latest.line_id
      and not b.removed
    order by b.version desc
    limit 1;
  end if;
  insert into public.project_budget_lines (
    organisation_id, project_id, line_id, version, category, cost_category_id, phase_id,
    description, amount_kobo, removed, reason, created_by, created_by_membership_id
  ) values (
    p_organisation_id, p_project_id, v_latest.line_id, v_latest.version + 1, v_values.category,
    v_values.cost_category_id, v_values.phase_id, v_values.description, v_values.amount_kobo,
    true, v_reason, v_uid, private.project_scope_membership(p_organisation_id, v_uid)
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'line_id', v_latest.line_id, 'version', v_latest.version + 1);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. project_budget, restated: approved lines only, waiting versions, and labour by owner answer 3
-- ---------------------------------------------------------------------------------------------

-- The days each released payslip paid, with their minutes and project (re-review H-1, M-1;
-- third review H-A, L-A, L-B, L-F). The payroll engine names some days as `timesheet_line`
-- sources (overtime, off days, holidays, days with no shift, arrears) but not a monthly worker's
-- ordinary rostered day, and it pays a monthly worker's rostered day approved after posting at
-- ₦0 with no source. So, with no engine change, a payslip's paid days are:
--   * its standing `timesheet_line` sources; and
--   * for a run that pays the whole period (a regular run, or a final-pay or missed-worker
--     off-cycle run), every approved day of a MONTHLY worker (the pay-rate version in force on
--     the day is monthly) in the run's period that no OTHER released payslip sources. No timing:
--     a monthly worker's day approved late joins that period's payslip (the salary covered it).
--     A daily or hourly worker's day is always a source of the run that pays it, so a day
--     approved late waits (no payslip paid it) until the arrears run that sources it is
--     released, and from then counts there (final review M1).
-- "Other released payslip" means one whose run's period starts by p_until (final review L2).
-- Minutes are the day's approved minutes (worked plus overtime). A payslip with no paid day of its
-- own (a correction, a one-off or a bonus) is shared over the worker's paid days in its own run's
-- period, each day once (`basis` 'period', as 7.0 and 7.5 share a payslip over its run's
-- period). A payslip with no paid day at all, even then, is one row with no day (`basis` 'none',
-- `line_id` null, 0 minutes): "Not linked to any day", so no payslip ever drops out and the
-- released employer cost always equals tagged plus untagged plus not linked, to the kobo.
-- Only runs whose period starts by p_until (L-F: the budget read's month).
create function private.payslip_paid_days(p_organisation_id uuid, p_until date)
returns table (
  payslip_id uuid,
  run_id uuid,
  worker_id uuid,
  cost_kobo bigint,
  line_id uuid,
  work_date date,
  minutes bigint,
  project_id uuid,
  basis text
)
language sql
stable
security definer
set search_path = ''
as $$
  with slips as (
    select p.id as sid, p.worker_id as w, p.employer_cost_kobo as cost, r.id as rid,
      r.period_start as ps, r.period_end as pe,
      coalesce(r.kind = 'regular' or r.off_cycle_reason in ('final_pay', 'missed_worker'), false)
        as whole
    from public.payroll_runs r
    join public.payslips p on p.organisation_id = r.organisation_id and p.run_id = r.id
    where r.organisation_id = p_organisation_id and r.status = 'released'
      and r.kind in ('regular', 'off_cycle')
      and r.period_start <= p_until
  ),
  -- Every standing day source of a released payslip whose run's period starts by p_until (for
  -- "no other payslip sources it"). Final review L2: a run starting after the month read never
  -- changes that month's read, so an earlier month reads the same after a later release.
  released_sources as (
    select ps.payslip_id as sid, ps.source_id as lid
    from public.payslip_sources ps
    join public.payroll_runs r on r.organisation_id = ps.organisation_id and r.id = ps.run_id
    where ps.organisation_id = p_organisation_id
      and ps.source_kind = 'timesheet_line'
      and ps.stands
      and r.status = 'released'
      and r.period_start <= p_until
  ),
  paid as (
    select rs.sid, rs.lid from released_sources rs join slips s on s.sid = rs.sid
    union
    select s.sid, l.id
    from slips s
    join public.timesheet_lines l
      on l.organisation_id = p_organisation_id and l.worker_id = s.w
        and l.work_date between s.ps and s.pe
    where s.whole
      and l.status = 'approved'
      -- Final review M1: only a monthly worker's day (the pay-rate version in force on the day is
      -- monthly), whose salary covered it. A daily or hourly day is always a source of the run
      -- that pays it (the engine's addTo), so it waits until that run is released.
      and (
        select pr.pay_type from public.pay_rates pr
        where pr.organisation_id = p_organisation_id and pr.worker_id = s.w
          and pr.effective_from <= l.work_date
          and (pr.effective_to is null or pr.effective_to >= l.work_date)
        order by pr.effective_from desc
        limit 1
      ) = 'monthly'
      and not exists (select 1 from released_sources o where o.lid = l.id and o.sid <> s.sid)
  ),
  own as (
    select s.sid, s.rid, s.w, s.cost, l.id as lid, l.work_date,
      (l.worked_minutes + l.ot_minutes)::bigint as m, wu.project_id as pid
    from paid
    join slips s on s.sid = paid.sid
    join public.timesheet_lines l on l.organisation_id = p_organisation_id and l.id = paid.lid
    left join public.work_units wu
      on wu.organisation_id = l.organisation_id and wu.timesheet_line_id = l.id
        and wu.status = 'approved'
    where l.worked_minutes + l.ot_minutes > 0
  ),
  -- L-A: each of a worker's paid days once, however many payslips paid it.
  days as (
    select distinct on (o.w, o.lid) o.w, o.lid, o.work_date, o.m, o.pid
    from own o
    order by o.w, o.lid
  ),
  shared as (
    select s.sid, s.rid, s.w, s.cost, d.lid, d.work_date, d.m, d.pid
    from slips s
    join days d on d.w = s.w and d.work_date between s.ps and s.pe
    where not exists (select 1 from own o where o.sid = s.sid)
  )
  select o.sid, o.rid, o.w, o.cost, o.lid, o.work_date, o.m, o.pid, 'own'::text from own o
  union all
  select x.sid, x.rid, x.w, x.cost, x.lid, x.work_date, x.m, x.pid, 'period'::text from shared x
  union all
  -- L-B: not linked to any day.
  select s.sid, s.rid, s.w, s.cost, null::uuid, null::date, 0::bigint, null::uuid, 'none'::text
  from slips s
  where not exists (select 1 from own o where o.sid = s.sid)
    and not exists (select 1 from shared x where x.sid = s.sid)
$$;

revoke all on function private.payslip_paid_days(uuid, date) from public, anon, authenticated;

-- As 8.4 (20261211140000), with:
-- - lines in force are the latest approved version of each line, not a removal; the budget
--   total counts only those (owner answer 2);
-- - `waiting`: each line's latest version while undecided, with who entered it, whether the
--   reader approves it, and whether anyone else in the company could;
-- - history: every other version, with its decision;
-- - labour (the owner's decision of 11 Dec 2026): `labour_view` full for the owner, super admins,
--   Finance, operations managers and the Projects pack, for any month; none (`labour_reason`
--   not_shown) for everyone else who reads projects (admins). `seen.labour` is whether the labour
--   figure is returned.
-- - each payslip is split over the days it paid (private.payslip_paid_days); a day is waiting
--   until a released payslip of a run starting by the month's end paid it: a monthly worker's
--   day by its period's payslip (approved late too), a daily or hourly worker's day only by the
--   run that sources it, so a day approved late waits until the arrears run is released
--   (final review M1, L2).
create or replace function private.project_budget(
  p_organisation_id uuid,
  p_project_id uuid,
  p_as_of date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_today date;
  v_as_of date;
  v_end date;
  v_costs_seen boolean;
  v_materials_seen boolean;
  v_labour_view text := 'none';
  v_labour_reason text;
  v_lines jsonb;
  v_waiting jsonb;
  v_history jsonb;
  v_history_total integer;
  v_costs jsonb;
  v_cost_total bigint;
  v_materials bigint;
  v_labour bigint;
  v_minutes bigint;
  v_waiting_minutes bigint;
  v_budget bigint;
begin
  perform private.assert_project_reader(p_organisation_id, v_uid);
  if not exists (
    select 1 from public.projects p
    where p.organisation_id = p_organisation_id and p.id = p_project_id
  ) then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  v_today := private.org_today(p_organisation_id);
  v_as_of := date_trunc('month', coalesce(p_as_of, v_today))::date;
  if v_as_of > date_trunc('month', v_today)::date or v_as_of < date '2000-01-01' then
    raise exception 'Choose a month from 2000 to this month.' using errcode = '22023';
  end if;
  -- Every part stops at the end of the month read (8.4 review L1).
  v_end := (v_as_of + interval '1 month')::date - 1;

  -- Who sees which part, as the screens show them (7.5's marginsSeen).
  v_costs_seen := exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && (private.cost_writer_packs() || array['admin'])
  ) and not private.member_area_hidden(p_organisation_id, v_uid, 'costs');
  v_materials_seen := v_costs_seen and exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && array['owner', 'super_admin', 'admin', 'finance', 'ops_manager']
  ) and not private.member_area_hidden(p_organisation_id, v_uid, 'stores');
  -- Owner decision (11 Dec 2026, "Actual cost, accept risk"): the owner, super admins, Finance
  -- (with or without Payroll shown), operations managers and the Projects pack see the actual
  -- project labour cost, for any month; the owner accepts that on a small project these roles
  -- can work out one person's pay. Admins and everyone else see no labour naira (HR doesn't read
  -- projects). Never in the worker's own estimate mode (PE.1).
  if coalesce(current_setting('metalira.own_pay_estimate', true), '') = '' and exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && array['owner', 'super_admin', 'finance', 'ops_manager', 'projects']
  ) then
    v_labour_view := 'full';
  end if;

  -- The lines in force: each line's latest approved version, not a removal (owner answer 2).
  select coalesce(jsonb_agg(x.item order by x.ord, x.created_at, x.line_id), '[]'::jsonb),
    coalesce(sum(x.amount), 0)
  into v_lines, v_budget
  from (
    select b.amount_kobo as amount, b.created_at, b.line_id,
      coalesce(ph.position, 100000) as ord,
      jsonb_build_object(
        'id', b.id,
        'line_id', b.line_id,
        'version', b.version,
        'category', b.category,
        'cost_category_id', b.cost_category_id,
        'cost_category_name', cc.name,
        'phase_id', b.phase_id,
        'phase_name', ph.name,
        'description', b.description,
        'amount_kobo', b.amount_kobo::text,
        'currency', b.currency,
        'reason', b.reason,
        'created_at', b.created_at,
        'created_by_name', coalesce(nullif(btrim(pr.full_name), ''), 'A team member'),
        'approved_by_name', case when s.basis = 'person' then private.project_user_name(s.decided_by) end,
        'approved_at', s.decided_at,
        'before_approvals', s.basis = 'before_approvals'
      ) as item
    from private.project_budget_versions(p_organisation_id, p_project_id) s
    join public.project_budget_lines b on b.id = s.id
    left join public.cost_categories cc
      on cc.organisation_id = b.organisation_id and cc.id = b.cost_category_id
    left join public.project_phases ph
      on ph.project_id = b.project_id and ph.id = b.phase_id
    left join public.profiles pr on pr.user_id = b.created_by
    where s.in_force
  ) x;

  -- Waiting for approval: each line's latest version while undecided. It counts nowhere yet.
  select coalesce(jsonb_agg(x.item order by x.created_at, x.id), '[]'::jsonb) into v_waiting
  from (
    select b.created_at, b.id, jsonb_build_object(
      'id', b.id,
      'line_id', b.line_id,
      'version', b.version,
      'category', b.category,
      'cost_category_id', b.cost_category_id,
      'cost_category_name', cc.name,
      'phase_id', b.phase_id,
      'phase_name', ph.name,
      'description', b.description,
      'amount_kobo', b.amount_kobo::text,
      'removed', b.removed,
      'reason', b.reason,
      'created_at', b.created_at,
      'created_by_name', coalesce(nullif(btrim(pr.full_name), ''), 'A team member'),
      'entered_by_you', b.created_by = v_uid,
      'you_approve', b.created_by <> v_uid
        and private.project_budget_approver(p_organisation_id, v_uid),
      -- Whether anyone in the company other than the person who entered it could approve it:
      -- no solo path (Claude default under the owner's delegation, 11 Dec 2026).
      'someone_else_approves', exists (
        select 1 from public.memberships m
        where m.organisation_id = p_organisation_id and m.user_id <> b.created_by
          and private.project_budget_approver(p_organisation_id, m.user_id)
      )
    ) as item
    from private.project_budget_versions(p_organisation_id, p_project_id) s
    join public.project_budget_lines b on b.id = s.id
    left join public.cost_categories cc
      on cc.organisation_id = b.organisation_id and cc.id = b.cost_category_id
    left join public.project_phases ph on ph.project_id = b.project_id and ph.id = b.phase_id
    left join public.profiles pr on pr.user_id = b.created_by
    where s.waiting
  ) x;

  -- History: every version that is neither in force nor waiting, with its decision.
  select coalesce(jsonb_agg(x.item order by x.created_at desc, x.id), '[]'::jsonb) into v_history
  from (
    select h.created_at, h.id, jsonb_build_object(
      'id', h.id,
      'line_id', h.line_id,
      'version', h.version,
      'category', h.category,
      'cost_category_name', cc.name,
      'phase_name', ph.name,
      'description', h.description,
      'amount_kobo', h.amount_kobo::text,
      'removed', h.removed,
      'reason', h.reason,
      'created_at', h.created_at,
      'created_by_name', coalesce(nullif(btrim(pr.full_name), ''), 'A team member'),
      -- approved, rejected, or none (a version replaced before anyone decided it).
      'decision', s.decision,
      'before_approvals', coalesce(s.basis = 'before_approvals', false),
      'decision_reason', s.decision_reason,
      'decided_by_name', case when s.basis = 'person' then private.project_user_name(s.decided_by) end
    ) as item
    from private.project_budget_versions(p_organisation_id, p_project_id) s
    join public.project_budget_lines h on h.id = s.id
    left join public.cost_categories cc
      on cc.organisation_id = h.organisation_id and cc.id = h.cost_category_id
    left join public.project_phases ph on ph.project_id = h.project_id and ph.id = h.phase_id
    left join public.profiles pr on pr.user_id = h.created_by
    where not s.in_force and not s.waiting
    order by h.created_at desc, h.id
    limit 300
  ) x;
  select count(*)::integer into v_history_total
  from private.project_budget_versions(p_organisation_id, p_project_id) s
  where not s.in_force and not s.waiting;

  -- Costs: each entry's months to the month read, reversals netted, by category.
  if v_costs_seen then
    select coalesce(jsonb_agg(jsonb_build_object(
        'cost_category_id', y.category_id,
        'cost_category_name', y.name,
        'amount_kobo', y.amount::text
      ) order by y.name, y.category_id), '[]'::jsonb),
      coalesce(sum(y.amount), 0)
    into v_costs, v_cost_total
    from (
      select e.category_id, cc.name,
        sum(private.cost_entry_to_month(e.amount_kobo, e.schedule, e.start_month, e.end_month,
          e.spread_months, v_as_of))::bigint as amount
      from public.cost_entries e
      join public.cost_categories cc
        on cc.organisation_id = e.organisation_id and cc.id = e.category_id
      where e.organisation_id = p_organisation_id and e.project_id = p_project_id
      group by e.category_id, cc.name
    ) y;
  end if;

  -- Materials: issues and returns at the ledger's value with its sign turned; an equipment issue
  -- that went to costs counts as that cost, unless the cost was reversed.
  if v_materials_seen then
    select coalesce(-sum(s.value_kobo), 0)::bigint into v_materials
    from public.stock_movements s
    where s.organisation_id = p_organisation_id and s.project_id = p_project_id
      and s.kind in ('issue', 'return')
      and s.movement_date <= v_end
      and (
        s.cost_entry_id is null
        or exists (
          select 1 from public.cost_entries r
          where r.organisation_id = s.organisation_id and r.reverses_id = s.cost_entry_id
            and r.start_month <= v_as_of
        )
      );
  end if;

  -- Labour, in one statement over the paid days of runs starting by the end of the month read
  -- (computed once, L-F): minutes for every reader (hours, never pay), the minutes no released
  -- payslip paid yet, and, for the roles that see it, the actual cost: each released payslip
  -- split ONCE over its paid days by project (project id in "C" order, untagged last), largest
  -- remainder with ties to the earlier part (8.4 review M1); this project's part counts.
  with pd as materialized (
    select * from private.payslip_paid_days(p_organisation_id, v_end)
  ),
  pl as (
    select l.id, (l.worked_minutes + l.ot_minutes)::bigint as m
    from public.timesheet_lines l
    where l.organisation_id = p_organisation_id
      and l.status = 'approved'
      and l.worked_minutes + l.ot_minutes > 0
      and l.work_date <= v_end
      and exists (
        select 1 from public.work_units wu
        where wu.organisation_id = l.organisation_id and wu.timesheet_line_id = l.id
          and wu.status = 'approved' and wu.project_id = p_project_id
      )
  ),
  -- Final review L1: the paid days grouped once by payslip and project, then each payslip
  -- touching this project split in one GROUP BY (no re-scan of pd per payslip).
  by_project as (
    select pd.payslip_id as sid, pd.project_id as pid, min(pd.cost_kobo) as cost,
      sum(pd.minutes)::bigint as m
    from pd
    where v_labour_view = 'full'
    group by pd.payslip_id, pd.project_id
  ),
  parts as (
    select u.part
    from (
      select b.sid, min(b.cost) as cost,
        array_agg(b.pid order by b.pid is null, b.pid::text collate "C") as pids,
        array_agg(b.m order by b.pid is null, b.pid::text collate "C") as ms
      from by_project b
      group by b.sid
      having bool_or(b.pid = p_project_id)
    ) a
    cross join lateral unnest(a.pids, private.allocate_kobo(a.cost, a.ms)) as u(pid, part)
    where u.pid = p_project_id
  )
  select
    (select coalesce(sum(pl.m), 0)::bigint from pl),
    (select coalesce(sum(pl.m), 0)::bigint from pl
      where pl.id not in (select pd.line_id from pd where pd.basis = 'own')),
    (select coalesce(sum(p.part), 0)::bigint from parts p)
  into v_minutes, v_waiting_minutes, v_labour;

  if v_labour_view <> 'full' then
    v_labour := null;
    v_labour_reason := 'not_shown';
  end if;

  return jsonb_build_object(
    'currency', 'NGN',
    'as_of', v_as_of,
    'lines', v_lines,
    'waiting', v_waiting,
    'history', v_history,
    'history_total', v_history_total,
    'seen', jsonb_build_object('costs', v_costs_seen, 'materials', v_materials_seen,
      'labour', v_labour is not null),
    'labour_view', v_labour_view,
    'labour_reason', v_labour_reason,
    'actual', jsonb_build_object(
      'costs', case when v_costs_seen then v_costs end,
      'costs_kobo', case when v_costs_seen then v_cost_total::text end,
      'materials_kobo', case when v_materials_seen then v_materials::text end,
      'labour_kobo', v_labour::text,
      'labour_minutes', v_minutes,
      'labour_minutes_waiting', v_waiting_minutes
    ),
    'totals', jsonb_build_object(
      'budget_kobo', v_budget::text,
      'actual_kobo', case when v_costs_seen and v_materials_seen and v_labour is not null
        then (v_cost_total + v_materials + v_labour)::text end,
      'variance_kobo', case when v_costs_seen and v_materials_seen and v_labour is not null
        then (v_budget - v_cost_total - v_materials - v_labour)::text end
    ),
    -- The company's active cost categories a line may name (names only), for the form.
    'categories', (
      select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'kind', c.kind)
        order by c.name, c.id), '[]'::jsonb)
      from public.cost_categories c
      where c.organisation_id = p_organisation_id and c.status = 'active'
    ),
    'you_run', exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_uid
        and m.packs::text[] && private.project_runner_packs()
    ),
    'you_approve', private.project_budget_approver(p_organisation_id, v_uid)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Notices: what each email needs and whom to tell (secret key only)
-- ---------------------------------------------------------------------------------------------

-- Whether a member reads projects now: a project reader pack and Projects shown.
create function private.project_notice_reader(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null and exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_user_id
      and m.packs::text[] && private.project_reader_packs()
  ) and not private.member_area_hidden(p_organisation_id, p_user_id, 'projects')
$$;

revoke all on function private.project_notice_reader(uuid, uuid) from public, anon, authenticated;

-- A scope change request's notice: p_event 'raised' (to the people who can decide it, never the
-- person who raised it; only while it waits) or 'decided' (to the person who raised it, after an
-- approval or a rejection by someone else). Names and the project's name only; up to 5 people.
-- Null when there is nothing to send.
create function private.project_scope_change_notice(
  p_organisation_id uuid,
  p_change_id uuid,
  p_event text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_change public.project_scope_changes%rowtype;
  v_decision public.project_scope_decisions%rowtype;
  v_project text;
  v_recipients uuid[];
begin
  if p_event is null or p_event not in ('raised', 'decided') then
    raise exception 'Choose raised or decided.' using errcode = '22023';
  end if;
  select c.* into v_change
  from public.project_scope_changes c
  where c.organisation_id = p_organisation_id and c.id = p_change_id;
  if v_change.id is null then
    return null;
  end if;
  select p.name into v_project
  from public.projects p
  where p.organisation_id = p_organisation_id and p.id = v_change.project_id;
  select d.* into v_decision
  from public.project_scope_decisions d
  where d.organisation_id = p_organisation_id and d.change_id = v_change.id;

  if p_event = 'raised' then
    -- Decided already (or withdrawn), or the project is cancelled (review L3): nobody needs
    -- telling.
    if v_decision.id is not null or exists (
      select 1 from public.projects p
      where p.organisation_id = p_organisation_id and p.id = v_change.project_id
        and p.status = 'cancelled'
    ) then
      return null;
    end if;
    select coalesce(array_agg(x.user_id order by x.ord, x.created_at, x.user_id), '{}')
    into v_recipients
    from (
      select m.user_id, m.created_at,
        case when m.id = v_change.manager_at_raise then 0
          when m.packs::text[] && array['owner'] then 1 else 2 end as ord
      from public.memberships m
      where m.organisation_id = p_organisation_id
        and m.user_id <> v_change.raised_by
        and private.project_scope_decider(p_organisation_id, v_change.manager_at_raise, m.user_id)
      order by 3, 2, 1
      limit 5
    ) x;
    return jsonb_build_object(
      'project_id', v_change.project_id,
      'project_name', v_project,
      'actor_name', private.project_user_name(v_change.raised_by),
      'recipients', to_jsonb(v_recipients)
    );
  end if;

  if v_decision.id is null or v_decision.decision not in ('approved', 'rejected')
    or v_decision.decided_by = v_change.raised_by
    or not private.project_notice_reader(p_organisation_id, v_change.raised_by) then
    return null;
  end if;
  return jsonb_build_object(
    'project_id', v_change.project_id,
    'project_name', v_project,
    'actor_name', private.project_user_name(v_decision.decided_by),
    'decision', v_decision.decision,
    'decision_id', v_decision.id,
    'recipients', to_jsonb(array[v_change.raised_by])
  );
end;
$$;

revoke all on function private.project_scope_change_notice(uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.project_scope_change_notice(uuid, uuid, text) to service_role;

create function public.project_scope_change_notice(
  p_organisation_id uuid,
  p_change_id uuid,
  p_event text
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_scope_change_notice(p_organisation_id, p_change_id, p_event)
$$;

revoke all on function public.project_scope_change_notice(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.project_scope_change_notice(uuid, uuid, text) to service_role;

-- The reading in force of a KPI: the newest by date, then by when it was recorded, among the
-- readings no other reading corrects (8.3's rule, as the project page shows it). p_without is
-- left out, and a reading it corrects counts as not corrected: the reading in force just before
-- p_without was recorded.
create function private.project_kpi_reading_in_force(p_kpi_id uuid, p_without uuid default null)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.id
  from public.project_kpi_measurements m
  where m.kpi_id = p_kpi_id
    and m.id is distinct from p_without
    and not exists (
      select 1 from public.project_kpi_measurements c
      where c.corrects_id = m.id and c.id is distinct from p_without
    )
  order by m.measured_on desc, m.recorded_at desc, m.id
  limit 1
$$;

revoke all on function private.project_kpi_reading_in_force(uuid, uuid) from public, anon, authenticated;

-- A KPI going off track: when this reading is the KPI's reading in force, it is red, and the
-- reading in force before it wasn't red (or there was none). Not on every red reading. To the
-- project's manager and the company's owners who read projects, never the person who recorded
-- it; up to 5 people. Names and the project's and KPI's names only. Null otherwise.
create function private.project_kpi_red_notice(p_organisation_id uuid, p_measurement_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_m public.project_kpi_measurements%rowtype;
  v_kpi public.project_kpis%rowtype;
  v_project public.projects%rowtype;
  v_before uuid;
  v_recipients uuid[];
begin
  select m.* into v_m
  from public.project_kpi_measurements m
  where m.organisation_id = p_organisation_id and m.id = p_measurement_id;
  if v_m.id is null or v_m.status <> 'red' then
    return null;
  end if;
  if private.project_kpi_reading_in_force(v_m.kpi_id) is distinct from v_m.id then
    return null;
  end if;
  v_before := private.project_kpi_reading_in_force(v_m.kpi_id, v_m.id);
  if v_before is not null and exists (
    select 1 from public.project_kpi_measurements b where b.id = v_before and b.status = 'red'
  ) then
    return null;
  end if;
  select k.* into v_kpi from public.project_kpis k where k.id = v_m.kpi_id;
  select p.* into v_project
  from public.projects p
  where p.organisation_id = p_organisation_id and p.id = v_m.project_id;
  if v_kpi.retired_at is not null or v_project.status = 'cancelled' then
    return null;
  end if;
  select coalesce(array_agg(x.user_id order by x.ord, x.created_at, x.user_id), '{}')
  into v_recipients
  from (
    select m.user_id, min(m.created_at) as created_at,
      min(case when m.id = v_project.manager_membership_id then 0 else 1 end) as ord
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id <> v_m.recorded_by
      and (m.id = v_project.manager_membership_id or m.packs::text[] && array['owner'])
      and private.project_notice_reader(p_organisation_id, m.user_id)
    group by m.user_id
    order by 3, 2, 1
    limit 5
  ) x;
  return jsonb_build_object(
    'project_id', v_project.id,
    'project_name', v_project.name,
    'kpi_name', v_kpi.name,
    'actor_name', private.project_user_name(v_m.recorded_by),
    'recipients', to_jsonb(v_recipients)
  );
end;
$$;

revoke all on function private.project_kpi_red_notice(uuid, uuid) from public, anon, authenticated;
grant execute on function private.project_kpi_red_notice(uuid, uuid) to service_role;

create function public.project_kpi_red_notice(p_organisation_id uuid, p_measurement_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_kpi_red_notice(p_organisation_id, p_measurement_id)
$$;

revoke all on function public.project_kpi_red_notice(uuid, uuid) from public, anon, authenticated;
grant execute on function public.project_kpi_red_notice(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. Review M2: the project notices' own cap
-- ---------------------------------------------------------------------------------------------

-- Project notice emails (kinds project_scope_raised, project_scope_decided, project_kpi_red)
-- never count against the shared caps that payroll, leave, worker and owner security emails
-- depend on (30 a company and 80 overall a day): restated from the incidents slice
-- (20261205211700), which already leaves out incident_high, keeping every line.
create or replace function private.emails_sent_24h(p_organisation_id uuid)
returns table (company integer, overall integer)
language sql
stable
security definer
set search_path = ''
as $$
  with sent as (
    select i.organisation_id, 1 as n
    from public.inbox_items i
    where i.emailed_at > now() - interval '24 hours'
    union all
    select e.organisation_id, e.recipients
    from public.manager_emails e
    where e.created_at > now() - interval '24 hours'
      and e.kind <> 'incident_high'
      and e.kind not in ('project_scope_raised', 'project_scope_decided', 'project_kpi_red')
  )
  select
    coalesce(sum(n) filter (where organisation_id = p_organisation_id), 0)::integer,
    coalesce(sum(n), 0)::integer
  from sent
$$;

revoke all on function private.emails_sent_24h(uuid) from public, anon, authenticated;
grant execute on function private.emails_sent_24h(uuid) to service_role;

-- The shared claim, restated from the incidents slice keeping every line, except that it also
-- refuses the project notice kinds, which have their own claim below.
create or replace function private.claim_manager_email(
  p_organisation_id uuid,
  p_kind text,
  p_ref_id uuid,
  p_recipients integer,
  p_org_cap integer,
  p_global_cap integer
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sent record;
begin
  if p_org_cap is null or p_org_cap < 0 or p_global_cap is null or p_global_cap < 0 then
    raise exception 'Caps must be zero or more.' using errcode = '22023';
  end if;
  if p_recipients is null or p_recipients not between 1 and 10 then
    raise exception 'Send to 1 to 10 managers.' using errcode = '22023';
  end if;
  if p_kind = 'incident_high' then
    raise exception 'High-severity incident emails have their own claim.' using errcode = '22023';
  end if;
  if p_kind in ('project_scope_raised', 'project_scope_decided', 'project_kpi_red') then
    raise exception 'Project notice emails have their own claim.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('inbox_email_cap', 0));
  if exists (select 1 from public.manager_emails e where e.kind = p_kind and e.ref_id = p_ref_id) then
    return false;
  end if;
  select * into v_sent from private.emails_sent_24h(p_organisation_id);
  if v_sent.company + p_recipients > p_org_cap or v_sent.overall + p_recipients > p_global_cap then
    return false;
  end if;
  insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
  values (p_organisation_id, p_kind, p_ref_id, p_recipients);
  return true;
end;
$$;

-- One claim per record and kind, under the caps' own lock; false when it was claimed already,
-- when the company's project notices in the last 24 hours plus these would pass 10 emails, or
-- (project_kpi_red) when a red notice for the same KPI went in the last 24 hours. The record must
-- be the company's: a scope change request, a scope decision or a KPI reading.
create function private.claim_project_notice_email(
  p_organisation_id uuid,
  p_kind text,
  p_ref_id uuid,
  p_recipients integer
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_kpi uuid;
begin
  if p_organisation_id is null or p_ref_id is null then
    raise exception 'Name the record.' using errcode = '22023';
  end if;
  if p_kind is null or p_kind not in ('project_scope_raised', 'project_scope_decided', 'project_kpi_red') then
    raise exception 'Choose a project notice kind.' using errcode = '22023';
  end if;
  if p_recipients is null or p_recipients not between 1 and 5 then
    raise exception 'Send to 1 to 5 managers.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('inbox_email_cap', 0));
  if p_kind = 'project_scope_raised' and not exists (
    select 1 from public.project_scope_changes c
    where c.organisation_id = p_organisation_id and c.id = p_ref_id
  ) then
    return false;
  end if;
  if p_kind = 'project_scope_decided' and not exists (
    select 1 from public.project_scope_decisions d
    where d.organisation_id = p_organisation_id and d.id = p_ref_id
  ) then
    return false;
  end if;
  if p_kind = 'project_kpi_red' then
    select m.kpi_id into v_kpi
    from public.project_kpi_measurements m
    where m.organisation_id = p_organisation_id and m.id = p_ref_id;
    if v_kpi is null then
      return false;
    end if;
    -- At most one off-track notice a KPI a day.
    if exists (
      select 1
      from public.manager_emails e
      join public.project_kpi_measurements m on m.id = e.ref_id
      where e.kind = 'project_kpi_red' and e.organisation_id = p_organisation_id
        and e.created_at > now() - interval '24 hours'
        and m.kpi_id = v_kpi
    ) then
      return false;
    end if;
  end if;
  if exists (select 1 from public.manager_emails e where e.kind = p_kind and e.ref_id = p_ref_id) then
    return false;
  end if;
  if coalesce((
    select sum(e.recipients) from public.manager_emails e
    where e.organisation_id = p_organisation_id
      and e.kind in ('project_scope_raised', 'project_scope_decided', 'project_kpi_red')
      and e.created_at > now() - interval '24 hours'
  ), 0) + p_recipients > 10 then
    return false;
  end if;
  insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
  values (p_organisation_id, p_kind, p_ref_id, p_recipients);
  return true;
end;
$$;

revoke all on function private.claim_project_notice_email(uuid, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function private.claim_project_notice_email(uuid, text, uuid, integer) to service_role;

create function public.claim_project_notice_email(
  p_organisation_id uuid,
  p_kind text,
  p_ref_id uuid,
  p_recipients integer
)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.claim_project_notice_email(p_organisation_id, p_kind, p_ref_id, p_recipients)
$$;

revoke all on function public.claim_project_notice_email(uuid, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_project_notice_email(uuid, text, uuid, integer) to service_role;
