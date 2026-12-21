-- Slice 11.5: sign-up questions and a setup checklist (owner, 21 Dec 2026; docs/PHASE_11.md "11.5").
-- Every object here is new; no migration in production is edited.
--
-- 1. public.company_setup_answers: the four questions a new company answers on its first day
--    (industry, number of staff, whether it sends invoices from Metalira, whether it runs payroll
--    here), who answered and when. Insert-only (MLSQ6): the latest row is the company's answers.
--    The industry is also the starter-kit choice that slice 11.6 reads; it is stored here, not
--    applied here.
-- 2. public.setup_checklist_dismissals: "Hide this checklist" on Home, one row for each person and
--    company, insert-only (MLSQ7). A person reads only their own row.
-- 3. private.setup_answers_plan: what the answers change, as one immutable function so the app's
--    src/lib/setup/answers.ts and the database give the same result (a test compares every
--    combination): the business type and the three module switches.
-- 4. save_setup_answers(org, company name, head office state, industry, staff band, sends
--    invoices, runs payroll): owners, super admins and admins; once, on the first day (MLSQ5:
--    refused once setup is complete or answers exist, so a second call changes nothing, the
--    company's name included). It stores the answers, saves the company's name (as its trading
--    name too, when the name changed) and head office state, sets the business type and the
--    company's industry, switches Shifts, People and Payroll through
--    private.set_company_modules (so a module Metalira support removed stays off, and the module
--    audit row is written as usual), marks setup complete and writes a
--    company.setup_answers_saved event. All in one transaction. Nothing is deleted.
-- 5. dismiss_setup_checklist(org): the same roles; adds the person's dismissal once.
--
-- Both tables: RLS through private.user_org_ids() (members of the company read the answers; a
-- person reads their own dismissal), no write grants (only the two definers write), CR.4 area
-- Settings (a read-only entry: only the definers write), audited on insert, truncate guards, and
-- 9.2's deletion bypass on the guards (written by hand).
--
-- Refusals: MLSQ0 through Lira; MLSQ1 not an owner, super admin or admin; MLSQ2 an unknown
-- industry; MLSQ3 an unknown staff band; MLSQ4 a yes or no left unanswered; MLSQ5 the questions
-- are answered once, on the first day; MLSQ6 answers are kept as given; MLSQ7 a dismissal is kept;
-- MLSQ8 no company name; MLSQ9 no head office state; MLAR1 a part of the app the role hides.

-- ---------------------------------------------------------------------------------------------
-- 1. company_setup_answers
-- ---------------------------------------------------------------------------------------------

create table public.company_setup_answers (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  industry text not null
    constraint company_setup_answers_industry_value
      check (industry in ('security', 'cleaning', 'facility', 'other')),
  staff_band text not null
    constraint company_setup_answers_staff_band_value
      check (staff_band in ('none', '1_10', '11_50', '51_200', 'over_200')),
  sends_invoices boolean not null,
  runs_payroll boolean not null,
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint company_setup_answers_organisation_id_id_key unique (organisation_id, id)
);

create index company_setup_answers_latest_idx
  on public.company_setup_answers (organisation_id, created_at desc, id desc);

comment on table public.company_setup_answers is
  'A new company''s four first-day answers (slice 11.5): industry (also the starter-kit choice for slice 11.6, stored and not applied here), number of staff, whether it sends invoices from Metalira and whether it runs payroll here. Insert-only; the latest row is in force. Written only by save_setup_answers (owners, super admins, admins), once.';

create function private.company_setup_answers_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Setup answers are kept as given. Change the parts of the app in Settings instead.'
    using errcode = 'MLSQ6';
end;
$$;

revoke all on function private.company_setup_answers_guard() from public, anon, authenticated;

-- 9.2's deletion bypass, written by hand: the guard stands aside only for the deleting company's
-- own rows inside delete_company_data's transaction.
create trigger company_setup_answers_guard before update or delete
  on public.company_setup_answers
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.company_setup_answers_guard();
create trigger company_setup_answers_no_truncate before truncate
  on public.company_setup_answers
  for each statement execute function private.append_only_no_truncate();
alter table public.company_setup_answers enable always trigger company_setup_answers_guard;
alter table public.company_setup_answers enable always trigger company_setup_answers_no_truncate;

create trigger company_setup_answers_audit after insert on public.company_setup_answers
  for each row execute function private.audit_row_change();

alter table public.company_setup_answers enable row level security;

revoke all on table public.company_setup_answers from anon, authenticated, service_role;
revoke truncate on table public.company_setup_answers from public;
grant select on table public.company_setup_answers to authenticated, service_role;

create policy company_setup_answers_select on public.company_setup_answers
  for select to authenticated
  using (organisation_id in (select private.user_org_ids()));

-- Areas (CR.4). A read-only entry: written only through the definer, which checks the Settings
-- area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('company_setup_answers', '{settings}', null, null, false, null);

create policy company_setup_answers_area on public.company_setup_answers as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])));

-- ---------------------------------------------------------------------------------------------
-- 2. setup_checklist_dismissals
-- ---------------------------------------------------------------------------------------------

create table public.setup_checklist_dismissals (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  dismissed_at timestamptz not null default clock_timestamp(),
  constraint setup_checklist_dismissals_organisation_id_id_key unique (organisation_id, id),
  constraint setup_checklist_dismissals_org_user_key unique (organisation_id, user_id)
);

comment on table public.setup_checklist_dismissals is
  'Home''s "Hide this checklist" (slice 11.5): one row for each person and company, insert-only. A person reads only their own row. Written only by dismiss_setup_checklist.';

create function private.setup_checklist_dismissals_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A hidden checklist stays hidden.' using errcode = 'MLSQ7';
end;
$$;

revoke all on function private.setup_checklist_dismissals_guard() from public, anon, authenticated;

create trigger setup_checklist_dismissals_guard before update or delete
  on public.setup_checklist_dismissals
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.setup_checklist_dismissals_guard();
create trigger setup_checklist_dismissals_no_truncate before truncate
  on public.setup_checklist_dismissals
  for each statement execute function private.append_only_no_truncate();
alter table public.setup_checklist_dismissals enable always trigger setup_checklist_dismissals_guard;
alter table public.setup_checklist_dismissals enable always trigger setup_checklist_dismissals_no_truncate;

create trigger setup_checklist_dismissals_audit after insert on public.setup_checklist_dismissals
  for each row execute function private.audit_row_change();

alter table public.setup_checklist_dismissals enable row level security;

revoke all on table public.setup_checklist_dismissals from anon, authenticated, service_role;
revoke truncate on table public.setup_checklist_dismissals from public;
grant select on table public.setup_checklist_dismissals to authenticated, service_role;

-- A person reads only their own dismissal, in a company they belong to.
create policy setup_checklist_dismissals_select on public.setup_checklist_dismissals
  for select to authenticated
  using (
    organisation_id in (select private.user_org_ids())
    and user_id = (select private.session_uid())
  );

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('setup_checklist_dismissals', '{settings}', null, null, false, null);

create policy setup_checklist_dismissals_area on public.setup_checklist_dismissals as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['settings'])));

-- ---------------------------------------------------------------------------------------------
-- 3. What the answers change
-- ---------------------------------------------------------------------------------------------
-- People are switched on when the company has staff or runs payroll (payroll needs People); Shifts
-- when it has staff to roster; Payroll when it runs payroll here. A company is a workforce
-- business when it has People or is in security, cleaning or facility management, otherwise a
-- services business. A module Metalira support removed (`p_locked`) stays off, and People off
-- takes Shifts and Payroll with it. Twin of planSetup in src/lib/setup/answers.ts.
create function private.setup_answers_plan(
  p_industry text,
  p_staff_band text,
  p_runs_payroll boolean,
  p_locked text[]
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'business_type', case when w.wants_people or p_industry <> 'other' then 'workforce' else 'services' end,
    'people', w.people,
    'shifts', w.people and p_staff_band <> 'none' and not ('shifts' = any (w.locked)),
    'payroll', w.people and p_runs_payroll and not ('payroll' = any (w.locked))
  )
  from (
    select
      (p_staff_band <> 'none' or p_runs_payroll) as wants_people,
      coalesce(p_locked, '{}'::text[]) as locked,
      (p_staff_band <> 'none' or p_runs_payroll)
        and not ('people' = any (coalesce(p_locked, '{}'::text[]))) as people
  ) w
$$;

revoke all on function private.setup_answers_plan(text, text, boolean, text[]) from public, anon;
grant execute on function private.setup_answers_plan(text, text, boolean, text[])
  to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. save_setup_answers
-- ---------------------------------------------------------------------------------------------

create function private.save_setup_answers(
  p_organisation_id uuid,
  p_company_name text,
  p_head_office_state text,
  p_industry text,
  p_staff_band text,
  p_sends_invoices boolean,
  p_runs_payroll boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_org public.organisations%rowtype;
  v_plan jsonb;
  v_row public.company_setup_answers%rowtype;
  v_industry text;
  v_name text := btrim(p_company_name);
  v_before jsonb;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The first-day questions are answered on screen, not through Lira.'
      using errcode = 'MLSQ0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin']) then
    raise exception 'Only an owner, a super admin or an admin can answer the setup questions.'
      using errcode = 'MLSQ1';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if v_name is null or v_name = '' then
    raise exception 'Enter your company name.' using errcode = 'MLSQ8';
  end if;
  if p_head_office_state is null or btrim(p_head_office_state) = '' then
    raise exception 'Choose the head office state.' using errcode = 'MLSQ9';
  end if;
  if p_industry is null or p_industry not in ('security', 'cleaning', 'facility', 'other') then
    raise exception 'Choose Security, Cleaning, Facility management or Other.'
      using errcode = 'MLSQ2';
  end if;
  if p_staff_band is null or p_staff_band not in ('none', '1_10', '11_50', '51_200', 'over_200') then
    raise exception 'Choose how many staff you have.' using errcode = 'MLSQ3';
  end if;
  if p_sends_invoices is null or p_runs_payroll is null then
    raise exception 'Answer yes or no to each question.' using errcode = 'MLSQ4';
  end if;

  -- The company row is locked first, so two answers at once queue up and the second is refused.
  select o.* into v_org
  from public.organisations o
  where o.id = p_organisation_id
  for update;
  if v_org.id is null then
    raise exception 'Only an owner, a super admin or an admin can answer the setup questions.'
      using errcode = 'MLSQ1';
  end if;
  if v_org.setup_completed_at is not null
    or exists (
      select 1 from public.company_setup_answers a where a.organisation_id = p_organisation_id
    ) then
    raise exception 'The setup questions are answered once, on the first day.'
      using errcode = 'MLSQ5';
  end if;

  v_plan := private.setup_answers_plan(
    p_industry, p_staff_band, p_runs_payroll, v_org.modules_locked
  );
  v_industry := case p_industry
    when 'security' then 'security_facility'
    when 'facility' then 'security_facility'
    when 'cleaning' then 'cleaning'
    else coalesce(v_org.industry, 'other')
  end;
  v_before := jsonb_build_object(
    'name', v_org.name,
    'head_office_state', v_org.head_office_state,
    'business_type', v_org.business_type,
    'industry', v_org.industry,
    'shifts_enabled', v_org.shifts_enabled,
    'people_enabled', v_org.people_enabled,
    'payroll_enabled', v_org.payroll_enabled
  );

  insert into public.company_setup_answers
    (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
  values
    (p_organisation_id, p_industry, p_staff_band, p_sends_invoices, p_runs_payroll, v_uid)
  returning * into v_row;

  -- The name is the app's display name; the trading name follows it only when the owner changed it
  -- here. The plain-text and head office state checks are the table's own.
  update public.organisations o
  set name = v_name,
      trading_name = case when o.name is distinct from v_name then v_name else o.trading_name end,
      head_office_state = p_head_office_state,
      business_type = v_plan ->> 'business_type',
      industry = v_industry,
      setup_completed_at = now(),
      setup_step = 6
  where o.id = p_organisation_id;

  -- The module switches go through their own function: a module Metalira support removed was
  -- left off above, People off already took Shifts and Payroll with it, and shifts that are
  -- still published refuse the change (MLMO3).
  perform private.set_company_modules(
    p_organisation_id,
    (v_plan ->> 'shifts')::boolean,
    (v_plan ->> 'people')::boolean,
    (v_plan ->> 'payroll')::boolean
  );

  perform private.log_audit_impl(
    p_organisation_id, 'company.setup_answers_saved', 'company_setup_answers', v_row.id,
    v_before,
    jsonb_build_object(
      'name', v_name,
      'head_office_state', p_head_office_state,
      'industry', p_industry,
      'staff_band', p_staff_band,
      'sends_invoices', p_sends_invoices,
      'runs_payroll', p_runs_payroll,
      'business_type', v_plan ->> 'business_type',
      'shifts_enabled', (v_plan ->> 'shifts')::boolean,
      'people_enabled', (v_plan ->> 'people')::boolean,
      'payroll_enabled', (v_plan ->> 'payroll')::boolean
    ),
    null
  );

  return jsonb_build_object(
    'id', v_row.id,
    'business_type', v_plan ->> 'business_type',
    'shifts', (v_plan ->> 'shifts')::boolean,
    'people', (v_plan ->> 'people')::boolean,
    'payroll', (v_plan ->> 'payroll')::boolean
  );
end;
$$;

revoke all on function private.save_setup_answers(uuid, text, text, text, text, boolean, boolean)
  from public, anon;
grant execute on function private.save_setup_answers(uuid, text, text, text, text, boolean, boolean)
  to authenticated;

create function public.save_setup_answers(
  p_organisation_id uuid,
  p_company_name text,
  p_head_office_state text,
  p_industry text,
  p_staff_band text,
  p_sends_invoices boolean,
  p_runs_payroll boolean
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_setup_answers(
    p_organisation_id, p_company_name, p_head_office_state, p_industry, p_staff_band,
    p_sends_invoices, p_runs_payroll
  )
$$;

revoke all on function public.save_setup_answers(uuid, text, text, text, text, boolean, boolean)
  from public, anon;
grant execute on function public.save_setup_answers(uuid, text, text, text, text, boolean, boolean)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. dismiss_setup_checklist
-- ---------------------------------------------------------------------------------------------

create function private.dismiss_setup_checklist(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_row public.setup_checklist_dismissals%rowtype;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The setup checklist is hidden on screen, not through Lira.'
      using errcode = 'MLSQ0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin']) then
    raise exception 'Only an owner, a super admin or an admin can hide the setup checklist.'
      using errcode = 'MLSQ1';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');

  insert into public.setup_checklist_dismissals (organisation_id, user_id)
  values (p_organisation_id, v_uid)
  on conflict (organisation_id, user_id) do nothing
  returning * into v_row;

  return jsonb_build_object('dismissed', true, 'already', v_row.id is null);
end;
$$;

revoke all on function private.dismiss_setup_checklist(uuid) from public, anon;
grant execute on function private.dismiss_setup_checklist(uuid) to authenticated;

create function public.dismiss_setup_checklist(p_organisation_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.dismiss_setup_checklist(p_organisation_id)
$$;

revoke all on function public.dismiss_setup_checklist(uuid) from public, anon;
grant execute on function public.dismiss_setup_checklist(uuid) to authenticated;
