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
-- 2. Who sees project labour (owner answer 3): owner, super admin, Finance, ops manager and the
--    Projects pack; HR is no longer listed. Owner, super admin and Finance with Payroll shown see
--    the labour figure as before (7.0's released employer cost, split as 8.4). Operations
--    managers and the Projects pack (and Finance with Payroll hidden) see it only as a total of 3
--    or more workers with pay above ₦0 and none above half of it, 7.5's `dominant` rule; a
--    correction or one-off run's part counts only on the same rule within the run, else it is
--    left out and the total marked partial (7.5's review M2). Otherwise "Not shown" with the
--    reason. Admins and HR see no labour naira. Restated in private.project_budget.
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
create trigger project_budget_line_decisions_guard before update or delete
  on public.project_budget_line_decisions
  for each row execute function private.project_budget_guard();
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
-- the decider entered (MLBGB). A rejection needs a reason (MLBG9). Never on a cancelled project
-- (MLBG2).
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

-- ---------------------------------------------------------------------------------------------
-- 2. project_budget, restated: approved lines only, waiting versions, and labour by owner answer 3
-- ---------------------------------------------------------------------------------------------

-- As 8.4 (20261211140000), with:
-- - lines in force are the latest approved version of each line, not a removal; the budget
--   total counts only those (owner answer 2);
-- - `waiting`: each line's latest version while undecided, with who entered it, whether the
--   reader approves it, and whether anyone else in the company could;
-- - history: every other version, with its decision;
-- - labour (owner answer 3): `labour_view` full (owner, super admin, Finance with Payroll shown),
--   total (operations manager, the Projects pack, or one of the three with Payroll hidden: shown
--   only as a total of 3 or more workers with pay above ₦0, none above half, with
--   `labour_reason` few_workers or dominant otherwise and `labour_partial` when a correction or
--   one-off run's part was left out) or none (admins, HR: `labour_reason` not_shown). With no
--   released labour at all the total is ₦0 for both views (it names nobody's pay).
--   `seen.labour` is whether the labour figure is returned.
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
  v_labour_partial boolean := false;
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
  v_all bigint;
  v_kept bigint;
  v_workers integer;
  v_top bigint;
  v_parts integer;
  v_left_out boolean;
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
  -- Owner answer 3 (11 Dec 2026): owner, super admin and Finance with Payroll shown see the
  -- figure; operations managers and the Projects pack (and those three with Payroll hidden) see
  -- it only as a total under 7.5's small-group rule; everyone else (admins, HR) doesn't. Never in
  -- the worker's own estimate mode (PE.1).
  if coalesce(current_setting('metalira.own_pay_estimate', true), '') = '' then
    if exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_uid
        and m.packs::text[] && array['owner', 'super_admin', 'finance']
    ) and not private.member_area_hidden(p_organisation_id, v_uid, 'payroll') then
      v_labour_view := 'full';
    elsif exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = v_uid
        and m.packs::text[] && array['owner', 'super_admin', 'finance', 'ops_manager', 'projects']
    ) then
      v_labour_view := 'total';
    end if;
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

  -- Labour minutes for every reader (hours, never pay), as 8.4.
  with pl as (
    select l.id, l.worker_id, l.work_date, (l.worked_minutes + l.ot_minutes)::bigint as m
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
  full_slips as (
    select p.worker_id as w, r.period_start as ps, r.period_end as pe
    from public.payroll_runs r
    join public.payslips p on p.organisation_id = r.organisation_id and p.run_id = r.id
    where r.organisation_id = p_organisation_id and r.status = 'released'
      and r.kind in ('regular', 'off_cycle')
      and (r.kind = 'regular' or r.off_cycle_reason in ('final_pay', 'missed_worker'))
      and p.worker_id in (select pl.worker_id from pl)
  )
  select coalesce(sum(pl.m), 0)::bigint,
    coalesce(sum(pl.m) filter (
      where not exists (
        select 1
        from public.payslip_sources ps
        join public.payroll_runs r on r.organisation_id = ps.organisation_id and r.id = ps.run_id
        where ps.organisation_id = p_organisation_id
          and ps.source_kind = 'timesheet_line'
          and ps.source_id = pl.id
          and ps.stands
          and r.status = 'released'
      )
      and not exists (
        select 1 from full_slips f
        where f.w = pl.worker_id and pl.work_date between f.ps and f.pe
      )
    ), 0)::bigint
  into v_minutes, v_waiting_minutes
  from pl;

  -- Labour naira: each payslip split ONCE over all the worker's approved minutes in its period by
  -- project, as 8.4 (review M1); this project's part counts. For the total view, 7.5's rule.
  if v_labour_view <> 'none' then
    with tl as (
      select l.worker_id, l.work_date, (l.worked_minutes + l.ot_minutes)::bigint as m,
        wu.project_id as pid
      from public.timesheet_lines l
      left join public.work_units wu
        on wu.organisation_id = l.organisation_id and wu.timesheet_line_id = l.id
          and wu.status = 'approved'
      where l.organisation_id = p_organisation_id
        and l.status = 'approved'
        and l.worked_minutes + l.ot_minutes > 0
    ),
    slips as (
      select p.employer_cost_kobo as cost, p.worker_id as w, r.id as rid,
        r.period_start as ps, r.period_end as pe,
        -- 7.0's whole-period runs: a regular run, or a final-pay or missed-worker run. Anything
        -- else (correction, one-off) is a part run (7.5's review M2).
        coalesce(r.kind = 'regular' or r.off_cycle_reason in ('final_pay', 'missed_worker'), false)
          as whole
      from public.payroll_runs r
      join public.payslips p on p.organisation_id = r.organisation_id and p.run_id = r.id
      where r.organisation_id = p_organisation_id and r.status = 'released'
        and r.kind in ('regular', 'off_cycle')
        and r.period_start <= v_end
        and exists (
          select 1 from tl
          where tl.worker_id = p.worker_id and tl.pid = p_project_id
            and tl.work_date between r.period_start and r.period_end
        )
    ),
    parts as (
      select s.w, s.rid, s.whole, x.part
      from slips s
      cross join lateral (
        select u.part
        from (
          select array_agg(k.pid order by k.pid is null, k.pid::text collate "C") as pids,
            array_agg(k.m order by k.pid is null, k.pid::text collate "C") as ms
          from (
            select tl.pid, sum(tl.m)::bigint as m
            from tl
            where tl.worker_id = s.w and tl.work_date between s.ps and s.pe
            group by tl.pid
          ) k
        ) a
        cross join lateral unnest(a.pids, private.allocate_kobo(s.cost, a.ms)) as u(pid, part)
        where u.pid = p_project_id
      ) x
    ),
    -- A part run's share counts for the total view only on the same rule within the run.
    run_kept as (
      select rw.rid, (count(*) filter (where rw.k > 0) >= 3 and max(rw.k) * 2 <= sum(rw.k)) as kept
      from (
        select p.rid, p.w, sum(p.part) as k from parts p where not p.whole group by p.rid, p.w
      ) rw
      group by rw.rid
    ),
    per_worker as (
      select p.w, sum(p.part) as k
      from parts p
      where p.whole or exists (select 1 from run_kept rk where rk.rid = p.rid and rk.kept)
      group by p.w
    )
    select
      (select coalesce(sum(p.part), 0)::bigint from parts p),
      (select count(*)::integer from parts p),
      (select coalesce(sum(pw.k), 0)::bigint from per_worker pw),
      (select count(*)::integer from per_worker pw where pw.k > 0),
      (select coalesce(max(pw.k), 0)::bigint from per_worker pw),
      exists (select 1 from run_kept rk where not rk.kept)
    into v_all, v_parts, v_kept, v_workers, v_top, v_left_out;

    if v_labour_view = 'full' then
      v_labour := v_all;
    elsif v_parts = 0 then
      -- Nothing released for this project: ₦0 names nobody's pay.
      v_labour := 0;
    elsif v_workers < 3 then
      v_labour_reason := 'few_workers';
    elsif v_top * 2 > v_kept then
      v_labour_reason := 'dominant';
    else
      v_labour := v_kept;
      v_labour_partial := v_left_out;
    end if;
  else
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
    'labour_partial', v_labour_partial,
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
    -- Decided already (or withdrawn): nobody needs telling.
    if v_decision.id is not null then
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
