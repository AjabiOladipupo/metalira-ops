-- Slice 8.4: budget and costing (docs/PHASE_8.md "What 8.4 built"; CLAUDE.md rules 1 to 5 and
-- 9). Owner decisions of 10 Dec 2026 (decision 1: Finance reads budgets); merge approval for
-- Phase 8 given 11 Dec 2026. Done-when 3: a project's budget versus actual adds up, to the kobo,
-- to its budget lines and to the costs, materials and labour tagged to it
-- (fixtures/projects/budget.json, src/lib/project-budget.ts, tests/rls/project-budget.test.ts).
--
-- 1. public.project_budget_lines: a project's budget as lines of numbered versions, entered by a
--    person only (never Lira, never worked out). A line is labour, materials or a 7.1 cost
--    category, with an optional 8.1 phase, a description and an amount in integer kobo plus a
--    currency. Insert-only (MLBG1): a change is the line's next version with a reason, and a
--    removal is a last version marked removed with a reason. The line in force is its latest
--    version, unless that one is a removal. Version 1 is the line's own id (line_id = id).
-- 2. public.save_project_budget_line / remove_project_budget_line: the only writers, for the
--    project runners (private.assert_project_runner: owner, super admin, admin, ops manager and
--    the Projects pack, Projects shown). A change or a removal names the version the person saw
--    (MLBG5), so an old page never overwrites a newer one.
-- 3. public.project_budget: the read the project page shows (project readers: the runners and
--    Finance). The lines in force, their earlier versions, and the actuals tagged to the
--    project, each part only for the roles that see it on screen, else null ("Not shown",
--    never 0):
--    * costs (cost readers with Costs shown, as 7.5): each cost entry tagged to the project,
--      month by month from its start month to the month read (7.1's month maths: one-off in its
--      month, recurring every month to its end month, spread by largest remainder, so earlier
--      months get the extra kobo), reversals netted, by cost category;
--    * materials (cost readers with Costs and Stores shown, of the packs 7.5 names): 7.2's issues
--      to and returns from the project at the ledger's value with its sign turned; an equipment
--      issue that went to costs counts once, as that cost, unless the cost is reversed (7.5);
--    * labour (pay readers with Payroll shown: private.require_payroll_reader): each released
--      regular or off-cycle payslip's employer cost (7.0's actual: gross plus employer pension,
--      NSITF and ITF) split once by approved minutes (worked plus overtime) in the run's own
--      period over every project the worker has days on (an approved Work Unit's project_id,
--      8.0) and the untagged days, in a fixed order (project id in "C" order, untagged last),
--      largest remainder with ties to the earlier part, so the parts add up to the payslip
--      exactly and no kobo is counted for two projects (review M1); this project's part counts.
--      Approved project minutes not yet paid by a released run are counted apart in minutes
--      (no naira estimate).
--    Every part stops at the end of the month read: costs by month, materials by movement date,
--    minutes by work date, payslips by period start (review L1).
--    Totals: the budget is the lines in force; the actual is costs plus materials plus labour,
--    null when any part is hidden from the reader. History is the latest 300 rows, with the
--    total count (review L3).
--
-- Refusals (SQLSTATE), mapped in src/server/projects/budget.ts:
--   MLBG1 budget lines are never edited or deleted   MLBG2 a cancelled project takes no budget
--   change   MLBG3 the category (labour, materials, or an active cost category of the company)
--   MLBG4 the phase isn't one of this project's   MLBG5 the line changed since, was removed or
--   wasn't found   MLBG6 the amount (more than 0 and at most 10 billion naira)   MLBG7 nothing
--   changes   MLBG8 at most 200 lines in force a project   MLBG9 a change or removal needs a
--   reason   42501 the wrong role; MLAR1 Projects hidden; 22023 invalid text or month; P0002 not
--   found. A phase that has (or had) budget lines is never removed (MLPT1, 8.1's code).

-- ---------------------------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------------------------

create table public.project_budget_lines (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  project_id uuid not null,
  -- Version 1's id; every version of a line shares it.
  line_id uuid not null,
  version integer not null constraint project_budget_lines_version check (version between 1 and 1000),
  category text not null
    constraint project_budget_lines_category_value check (category in ('labour', 'materials', 'cost')),
  -- The 7.1 cost category of a 'cost' line; none for labour and materials.
  cost_category_id uuid,
  -- The 8.1 phase the line is for, or none (the whole project).
  phase_id uuid,
  description text not null
    constraint project_budget_lines_description_text check (
      description = btrim(description)
      and char_length(description) between 2 and 200
      and description !~ '[\x01-\x1f\x7f-\x9f<>]'
      and description !~* '(://|www\.)'
    ),
  -- Integer kobo. A removal keeps the amount it removed.
  amount_kobo bigint not null
    constraint project_budget_lines_amount_range check (amount_kobo between 1 and 1000000000000),
  currency text not null default 'NGN'
    constraint project_budget_lines_currency_value check (currency = 'NGN'),
  -- The line's last version: it no longer counts.
  removed boolean not null default false,
  -- Why the line changed or was removed (versions after the first).
  reason text
    constraint project_budget_lines_reason_text check (
      reason is null
      or (
        reason = btrim(reason)
        and char_length(reason) between 3 and 500
        and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
        and reason !~* '(://|www\.)'
      )
    ),
  created_by uuid not null,
  created_by_membership_id uuid,
  created_at timestamptz not null default now(),
  constraint project_budget_lines_organisation_id_id_key unique (organisation_id, id),
  constraint project_budget_lines_org_project_id_key unique (organisation_id, project_id, id),
  constraint project_budget_lines_line_version_key unique (line_id, version),
  constraint project_budget_lines_project_fkey foreign key (organisation_id, project_id)
    references public.projects (organisation_id, id),
  -- Every version of a line is of the same project as its first.
  constraint project_budget_lines_line_fkey foreign key (organisation_id, project_id, line_id)
    references public.project_budget_lines (organisation_id, project_id, id),
  constraint project_budget_lines_cost_category_fkey foreign key (organisation_id, cost_category_id)
    references public.cost_categories (organisation_id, id),
  -- The phase is one of this project's.
  constraint project_budget_lines_phase_fkey foreign key (project_id, phase_id)
    references public.project_phases (project_id, id),
  constraint project_budget_lines_first check ((version = 1) = (line_id = id)),
  constraint project_budget_lines_first_kept check (version > 1 or (not removed and reason is null)),
  constraint project_budget_lines_reason_needed check (version = 1 or reason is not null),
  constraint project_budget_lines_cost_shape check ((category = 'cost') = (cost_category_id is not null))
);

create index project_budget_lines_org_project_idx
  on public.project_budget_lines (organisation_id, project_id, line_id, version desc);
create index project_budget_lines_phase_idx
  on public.project_budget_lines (project_id, phase_id) where phase_id is not null;

comment on table public.project_budget_lines is
  'A project''s budget (slice 8.4): lines of numbered versions, labour, materials or a cost category, with an optional phase, a description and integer kobo. Insert-only: a change is the next version with a reason; a removal is a last version marked removed. Entered by a person only, through save_project_budget_line and remove_project_budget_line.';

-- Insert-only, whoever writes (MLBG1).
create function private.project_budget_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Budget lines are never edited or deleted. Change or remove a line with a new version.'
    using errcode = 'MLBG1';
end;
$$;

revoke all on function private.project_budget_guard() from public, anon, authenticated;

create trigger project_budget_lines_guard before update or delete on public.project_budget_lines
  for each row execute function private.project_budget_guard();
create trigger project_budget_lines_no_truncate before truncate on public.project_budget_lines
  for each statement execute function private.project_budget_guard();
alter table public.project_budget_lines enable always trigger project_budget_lines_guard;
alter table public.project_budget_lines enable always trigger project_budget_lines_no_truncate;

create trigger project_budget_lines_audit after insert on public.project_budget_lines
  for each row execute function private.audit_row_change();

-- A phase that has (or had) budget lines stays: its lines keep naming it (MLPT1, as a phase with
-- tasks).
create function private.project_phases_budget_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.project_budget_lines b
    where b.project_id = old.project_id and b.phase_id = old.id
  ) then
    raise exception 'This phase has budget lines, so it stays. Its budget history keeps naming it.'
      using errcode = 'MLPT1';
  end if;
  return old;
end;
$$;

revoke all on function private.project_phases_budget_guard() from public, anon, authenticated;

create trigger project_phases_budget_guard before delete on public.project_phases
  for each row execute function private.project_phases_budget_guard();
alter table public.project_phases enable always trigger project_phases_budget_guard;

-- Read by the project readers (the runners and Finance); written only by the definers below.
alter table public.project_budget_lines enable row level security;

create policy project_budget_lines_select on public.project_budget_lines for select
  to authenticated
  using (
    organisation_id in (
      select private.role_org_ids(array['owner', 'super_admin', 'admin', 'ops_manager', 'projects', 'finance'])
    )
  );

revoke all on table public.project_budget_lines from anon, authenticated, service_role;
grant select on table public.project_budget_lines to authenticated, service_role;

-- CR.4: the Projects page; written only by the definers below, which check the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('project_budget_lines', '{projects}', null, null, false, null);

create policy project_budget_lines_area on public.project_budget_lines as restrictive for select
  to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['projects'])));

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- Locks the project for a budget write; refuses a missing (P0002) or cancelled (MLBG2) one.
create function private.project_budget_lock(p_organisation_id uuid, p_project_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  select p.status into v_status
  from public.projects p
  where p.organisation_id = p_organisation_id and p.id = p_project_id
  for update;
  if v_status is null then
    raise exception 'That project wasn''t found.' using errcode = 'P0002';
  end if;
  if v_status = 'cancelled' then
    raise exception 'This project is cancelled. Reopen it to change its budget.' using errcode = 'MLBG2';
  end if;
end;
$$;

revoke all on function private.project_budget_lock(uuid, uuid) from public, anon, authenticated;

-- What a cost entry counts from its start month to p_as_of (a month's first day), both included,
-- as 7.1's month maths (src/lib/revenue/costs.ts costMonthAmounts): one-off in its start month;
-- recurring every month to its end month (or on); a spread shared evenly over its months, the
-- earlier months taking the extra kobo (largest remainder, ties to the earlier month). Signed as
-- the entry, so a reversal nets its original to 0.
create function private.cost_entry_to_month(
  p_amount bigint,
  p_schedule text,
  p_start_month date,
  p_end_month date,
  p_spread_months integer,
  p_as_of date
)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_last date;
  v_k bigint;
  v_abs bigint := abs(p_amount);
  v_part bigint;
begin
  if p_start_month > p_as_of then
    return 0;
  end if;
  if p_schedule = 'one_off' then
    return p_amount;
  end if;
  if p_schedule = 'recurring_monthly' then
    v_last := least(coalesce(p_end_month, p_as_of), p_as_of);
    if v_last < p_start_month then
      return 0;
    end if;
    v_k := (extract(year from v_last)::integer * 12 + extract(month from v_last)::integer)
      - (extract(year from p_start_month)::integer * 12 + extract(month from p_start_month)::integer) + 1;
    return p_amount * v_k;
  end if;
  if p_schedule = 'spread' then
    if p_spread_months is null or p_spread_months < 1 then
      raise exception 'A spread is over 1 to 60 months.' using errcode = '22023';
    end if;
    v_k := least(
      p_spread_months::bigint,
      (extract(year from p_as_of)::integer * 12 + extract(month from p_as_of)::integer)
        - (extract(year from p_start_month)::integer * 12 + extract(month from p_start_month)::integer) + 1
    );
    v_part := (v_abs / p_spread_months) * v_k + least(v_k, v_abs % p_spread_months);
    return case when p_amount < 0 then -v_part else v_part end;
  end if;
  raise exception 'Unknown cost schedule.' using errcode = '22023';
end;
$$;

revoke all on function private.cost_entry_to_month(bigint, text, date, date, integer, date)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. save_project_budget_line: add a line, or change one (its next version)
-- ---------------------------------------------------------------------------------------------

-- Adds a line (p_line_id null) or writes a line's next version (p_line_id and p_base_version, the
-- version the person saw, MLBG5). A change needs a reason (MLBG9) and must change something
-- (MLBG7). The category is labour, materials or cost with an active cost category of the company
-- (a change may keep the archived category it had, MLBG3); the phase is one of this project's
-- (MLBG4); the amount is more than 0 and at most 10 billion naira (MLBG6). At most 200 lines in
-- force a project (MLBG8).
create function private.save_project_budget_line(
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
    if v_latest.removed then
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
    if v_latest.category = p_category
      and v_latest.cost_category_id is not distinct from p_cost_category_id
      and v_latest.phase_id is not distinct from p_phase_id
      and v_latest.description = v_description
      and v_latest.amount_kobo = v_amount then
      raise exception 'Change the amount, the category, the phase or the description.'
        using errcode = 'MLBG7';
    end if;
    v_line := v_latest.line_id;
    v_version := v_latest.version + 1;
  else
    if (
      select count(*) from (
        select distinct on (b.line_id) b.removed
        from public.project_budget_lines b
        where b.organisation_id = p_organisation_id and b.project_id = p_project_id
        order by b.line_id, b.version desc
      ) x
      where not x.removed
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

revoke all on function private.save_project_budget_line(uuid, uuid, text, text, text, uuid, uuid, uuid, integer, text)
  from public, anon;
grant execute on function private.save_project_budget_line(uuid, uuid, text, text, text, uuid, uuid, uuid, integer, text)
  to authenticated;

create function public.save_project_budget_line(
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
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_project_budget_line(p_organisation_id, p_project_id, p_category,
    p_description, p_amount_kobo, p_cost_category_id, p_phase_id, p_line_id, p_base_version,
    p_reason)
$$;

revoke all on function public.save_project_budget_line(uuid, uuid, text, text, text, uuid, uuid, uuid, integer, text)
  from public, anon;
grant execute on function public.save_project_budget_line(uuid, uuid, text, text, text, uuid, uuid, uuid, integer, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. remove_project_budget_line
-- ---------------------------------------------------------------------------------------------

-- Removes a line in force: its last version, a copy of the version the person saw (MLBG5) marked
-- removed, with a reason (MLBG9).
create function private.remove_project_budget_line(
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
  if v_latest.id is null or v_latest.removed then
    raise exception 'That budget line wasn''t found or was removed already.' using errcode = 'MLBG5';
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
  insert into public.project_budget_lines (
    organisation_id, project_id, line_id, version, category, cost_category_id, phase_id,
    description, amount_kobo, removed, reason, created_by, created_by_membership_id
  ) values (
    p_organisation_id, p_project_id, v_latest.line_id, v_latest.version + 1, v_latest.category,
    v_latest.cost_category_id, v_latest.phase_id, v_latest.description, v_latest.amount_kobo,
    true, v_reason, v_uid, private.project_scope_membership(p_organisation_id, v_uid)
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'line_id', v_latest.line_id, 'version', v_latest.version + 1);
end;
$$;

revoke all on function private.remove_project_budget_line(uuid, uuid, uuid, integer, text) from public, anon;
grant execute on function private.remove_project_budget_line(uuid, uuid, uuid, integer, text) to authenticated;

create function public.remove_project_budget_line(
  p_organisation_id uuid,
  p_project_id uuid,
  p_line_id uuid,
  p_base_version integer,
  p_reason text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.remove_project_budget_line(p_organisation_id, p_project_id, p_line_id,
    p_base_version, p_reason)
$$;

revoke all on function public.remove_project_budget_line(uuid, uuid, uuid, integer, text) from public, anon;
grant execute on function public.remove_project_budget_line(uuid, uuid, uuid, integer, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. project_budget: the read the project page shows
-- ---------------------------------------------------------------------------------------------

-- A project's budget lines in force, their earlier versions (newest first, at most 300), and the
-- actuals tagged to it to p_as_of's month (default: this month in the company's time zone; never
-- a later month, 22023). Amounts are returned as text (integer kobo). For project readers (42501,
-- MLAR1). Each actual part is null for a reader who doesn't see it on screen.
create function private.project_budget(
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
  v_labour_seen boolean := false;
  v_lines jsonb;
  v_history jsonb;
  v_history_total integer;
  v_costs jsonb;
  v_cost_total bigint;
  v_materials bigint;
  v_labour bigint;
  v_minutes bigint;
  v_waiting bigint;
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
  -- Every part stops at the end of the month read (review L1).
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
  begin
    perform private.require_payroll_reader(p_organisation_id);
    v_labour_seen := true;
  exception when sqlstate '42501' or sqlstate 'MLAR1' then
    v_labour_seen := false;
  end;

  -- The lines in force.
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
        'created_by_name', coalesce(nullif(btrim(pr.full_name), ''), 'A team member')
      ) as item
    from (
      select distinct on (l.line_id) l.*
      from public.project_budget_lines l
      where l.organisation_id = p_organisation_id and l.project_id = p_project_id
      order by l.line_id, l.version desc
    ) b
    left join public.cost_categories cc
      on cc.organisation_id = b.organisation_id and cc.id = b.cost_category_id
    left join public.project_phases ph
      on ph.project_id = b.project_id and ph.id = b.phase_id
    left join public.profiles pr on pr.user_id = b.created_by
    where not b.removed
  ) x;

  -- Earlier versions and removals: every row that isn't a line in force.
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
      'created_by_name', coalesce(nullif(btrim(pr.full_name), ''), 'A team member')
    ) as item
    from public.project_budget_lines h
    left join public.cost_categories cc
      on cc.organisation_id = h.organisation_id and cc.id = h.cost_category_id
    left join public.project_phases ph on ph.project_id = h.project_id and ph.id = h.phase_id
    left join public.profiles pr on pr.user_id = h.created_by
    where h.organisation_id = p_organisation_id and h.project_id = p_project_id
      and (
        h.removed
        or exists (
          select 1 from public.project_budget_lines n
          where n.line_id = h.line_id and n.version > h.version
        )
      )
    order by h.created_at desc, h.id
    limit 300
  ) x;
  -- How many there are in all, so the screen can say it shows the latest 300 (review L3).
  select count(*)::integer into v_history_total
  from public.project_budget_lines h
  where h.organisation_id = p_organisation_id and h.project_id = p_project_id
    and (
      h.removed
      or exists (
        select 1 from public.project_budget_lines n
        where n.line_id = h.line_id and n.version > h.version
      )
    );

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

  -- Labour: minutes for every reader; naira only for pay readers. Minutes on days to the end of
  -- the month read; payslips whose period starts by then (review L1).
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
  into v_minutes, v_waiting
  from pl;

  -- Each payslip is split ONCE over all the worker's approved minutes in its period, by project
  -- (project id in "C" order, untagged days last), largest remainder with ties to the earlier
  -- part, so every project's share and the untagged share add up to the payslip exactly
  -- (review M1). This project's part is counted. The split uses the whole period's minutes, so a
  -- payslip's share doesn't move with the month read; only payslips whose period starts by the
  -- end of that month count.
  if v_labour_seen then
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
      select p.employer_cost_kobo as cost, p.worker_id as w, r.period_start as ps,
        r.period_end as pe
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
    )
    select coalesce(sum(x.part), 0)::bigint
    into v_labour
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
    ) x;
  end if;

  return jsonb_build_object(
    'currency', 'NGN',
    'as_of', v_as_of,
    'lines', v_lines,
    'history', v_history,
    'history_total', v_history_total,
    'seen', jsonb_build_object('costs', v_costs_seen, 'materials', v_materials_seen,
      'labour', v_labour_seen),
    'actual', jsonb_build_object(
      'costs', case when v_costs_seen then v_costs end,
      'costs_kobo', case when v_costs_seen then v_cost_total::text end,
      'materials_kobo', case when v_materials_seen then v_materials::text end,
      'labour_kobo', case when v_labour_seen then v_labour::text end,
      'labour_minutes', v_minutes,
      'labour_minutes_waiting', v_waiting
    ),
    'totals', jsonb_build_object(
      'budget_kobo', v_budget::text,
      'actual_kobo', case when v_costs_seen and v_materials_seen and v_labour_seen
        then (v_cost_total + v_materials + v_labour)::text end,
      'variance_kobo', case when v_costs_seen and v_materials_seen and v_labour_seen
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
    )
  );
end;
$$;

revoke all on function private.project_budget(uuid, uuid, date) from public, anon;
grant execute on function private.project_budget(uuid, uuid, date) to authenticated;

create function public.project_budget(
  p_organisation_id uuid,
  p_project_id uuid,
  p_as_of date default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.project_budget(p_organisation_id, p_project_id, p_as_of)
$$;

revoke all on function public.project_budget(uuid, uuid, date) from public, anon;
grant execute on function public.project_budget(uuid, uuid, date) to authenticated;
