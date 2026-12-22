-- Slice 12.1: organisation types and the first day (docs/PHASE_12.md "12.1", "What 12.1 built").
--
-- - 8 kinds of organisation on the first-day screen: charity, retail, factory and office join
--   security, cleaning, facility and other. organisations.industry gains charity, retail and
--   factory; an office is the existing professional_services.
-- - company_setup_answers.has_clients: whether the company works for other organisations. With
--   sends_invoices it is one question of three answers (we invoice them here; we have their sites
--   and invoice elsewhere; no). Null: answered before 12.1, or not asked. Nothing is backfilled and
--   no company is asked again.
-- - "No" switches Clients and billing, and Projects, off through 12.0's set_company_sections, with
--   its lock, refusals (MLSW1, MLSW2) and audit row. The other two answers leave both as they are:
--   an answer never switches a part on (review L1), so what Metalira support set up without, or an
--   owner has since turned off, stays off.
--
-- setup_answers_plan and save_setup_answers are 20261222100000's definitions with the lines marked
-- 12.1 added; each gains one argument, so the old one is dropped. p_has_clients has a default, so
-- the app version running while this is deployed keeps working.
--
-- New refusal: MLSQB, invoices sent by a company that said it works for nobody.

-- ---------------------------------------------------------------------------------------------
-- 1. The kinds, and the new answer
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  drop constraint organisations_industry_value,
  add constraint organisations_industry_value check (
    industry in (
      'security_facility', 'cleaning', 'staffing', 'field_sales', 'logistics',
      'digital_services', 'professional_services', 'charity', 'retail', 'factory', 'other'
    )
  );

alter table public.company_setup_answers
  drop constraint company_setup_answers_industry_value,
  add constraint company_setup_answers_industry_value check (
    industry in (
      'charity', 'retail', 'factory', 'office', 'security', 'cleaning', 'facility', 'other'
    )
  ),
  add column has_clients boolean,
  -- Null (answered before 12.1) passes.
  add constraint company_setup_answers_invoices_need_clients check (has_clients or not sends_invoices);

comment on column public.company_setup_answers.has_clients is
  'Slice 12.1: whether the company works for other organisations. False switched Clients and billing, and Projects, off on the first day. Null: not asked (answered before 12.1).';

-- ---------------------------------------------------------------------------------------------
-- 2. What the answers change
-- ---------------------------------------------------------------------------------------------
-- As before, and: an office with no staff that runs no payroll here is a services business, like
-- Other; no clients turns Clients and billing, and Projects, off; a part Metalira support locked
-- stays off. Twin of planSetup in src/lib/setup/answers.ts.
drop function public.save_setup_answers(uuid, text, text, text, text, boolean, boolean);
drop function private.save_setup_answers(uuid, text, text, text, text, boolean, boolean);
drop function private.setup_answers_plan(text, text, boolean, text[]);

create function private.setup_answers_plan(
  p_industry text,
  p_staff_band text,
  p_runs_payroll boolean,
  p_has_clients boolean, -- 12.1
  p_locked text[]
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'business_type', case when w.wants_people or p_industry not in ('other', 'office') then -- 12.1
      'workforce' else 'services' end,
    'people', w.people,
    'shifts', w.people and p_staff_band <> 'none' and not ('shifts' = any (w.locked)),
    'payroll', w.people and p_runs_payroll and not ('payroll' = any (w.locked)),
    'billing', coalesce(p_has_clients, true) and not ('billing' = any (w.locked)), -- 12.1
    'projects', coalesce(p_has_clients, true) and not ('projects' = any (w.locked)) -- 12.1
  )
  from (
    select
      (p_staff_band <> 'none' or p_runs_payroll) as wants_people,
      coalesce(p_locked, '{}'::text[]) as locked,
      (p_staff_band <> 'none' or p_runs_payroll)
        and not ('people' = any (coalesce(p_locked, '{}'::text[]))) as people
  ) w
$$;

revoke all on function private.setup_answers_plan(text, text, boolean, boolean, text[]) from public, anon;
grant execute on function private.setup_answers_plan(text, text, boolean, boolean, text[])
  to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. save_setup_answers
-- ---------------------------------------------------------------------------------------------

create function private.save_setup_answers(
  p_organisation_id uuid,
  p_company_name text,
  p_head_office_state text,
  p_industry text,
  p_staff_band text,
  p_sends_invoices boolean,
  p_runs_payroll boolean,
  p_has_clients boolean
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
  if p_industry is null or p_industry not in (
    'charity', 'retail', 'factory', 'office', 'security', 'cleaning', 'facility', 'other' -- 12.1
  ) then
    raise exception 'Choose what kind of organisation you are.'
      using errcode = 'MLSQ2';
  end if;
  if p_staff_band is null or p_staff_band not in ('none', '1_10', '11_50', '51_200', 'over_200') then
    raise exception 'Choose how many staff you have.' using errcode = 'MLSQ3';
  end if;
  if p_sends_invoices is null or p_runs_payroll is null then
    raise exception 'Answer yes or no to each question.' using errcode = 'MLSQ4';
  end if;
  -- 12.1: nobody to invoice.
  if p_has_clients is false and p_sends_invoices then
    raise exception 'You said you don''t work for other organisations, so there is nobody to invoice.'
      using errcode = 'MLSQB';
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
    p_industry, p_staff_band, p_runs_payroll, p_has_clients, v_org.modules_locked
  );
  v_industry := case p_industry
    when 'security' then 'security_facility'
    when 'facility' then 'security_facility'
    when 'cleaning' then 'cleaning'
    -- 12.1
    when 'charity' then 'charity'
    when 'retail' then 'retail'
    when 'factory' then 'factory'
    when 'office' then case when v_org.industry = 'digital_services' then v_org.industry
      else 'professional_services' end
    -- "Other" keeps an industry the first-day list has no answer for, and replaces one it has.
    else case when v_org.industry in ('staffing', 'field_sales', 'logistics', 'digital_services')
      then v_org.industry else 'other' end
  end;
  v_before := jsonb_build_object(
    'name', v_org.name,
    'head_office_state', v_org.head_office_state,
    'business_type', v_org.business_type,
    'industry', v_org.industry,
    'shifts_enabled', v_org.shifts_enabled,
    'people_enabled', v_org.people_enabled,
    'payroll_enabled', v_org.payroll_enabled,
    'billing_enabled', v_org.billing_enabled,
    'projects_enabled', v_org.projects_enabled
  );

  insert into public.company_setup_answers
    (organisation_id, industry, staff_band, has_clients, sends_invoices, runs_payroll, created_by)
  values
    (p_organisation_id, p_industry, p_staff_band, p_has_clients, p_sends_invoices, p_runs_payroll,
     v_uid)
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

  -- 12.1: an answer only ever switches Clients and billing, or Projects, off, never on (review L1),
  -- so each stays as it is unless the answer turns it off. 12.0's own function does it: it takes the same
  -- lock, keeps what Metalira support locked, refuses while a contract is active or an invoice is
  -- unpaid (MLSW1) or while work or money there still waits (MLSW2: the first-day screen doesn't
  -- show that list, so nobody has ticked it), and writes its own audit row. A refusal undoes the
  -- whole save. Null is a caller from before 12.1, whose switches are left alone.
  if p_has_clients is not null then
    perform private.set_company_sections(
      p_organisation_id,
      v_org.billing_enabled and (v_plan ->> 'billing')::boolean,
      v_org.projects_enabled and (v_plan ->> 'projects')::boolean,
      null
    );
  end if;
  select o.billing_enabled, o.projects_enabled into v_org.billing_enabled, v_org.projects_enabled
  from public.organisations o
  where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.setup_answers_saved', 'company_setup_answers', v_row.id,
    v_before,
    jsonb_build_object(
      'name', v_name,
      'head_office_state', p_head_office_state,
      'industry', p_industry,
      'staff_band', p_staff_band,
      'has_clients', p_has_clients,
      'sends_invoices', p_sends_invoices,
      'runs_payroll', p_runs_payroll,
      'business_type', v_plan ->> 'business_type',
      'shifts_enabled', (v_plan ->> 'shifts')::boolean,
      'people_enabled', (v_plan ->> 'people')::boolean,
      'payroll_enabled', (v_plan ->> 'payroll')::boolean,
      'billing_enabled', v_org.billing_enabled,
      'projects_enabled', v_org.projects_enabled
    ),
    null
  );

  return jsonb_build_object(
    'id', v_row.id,
    'business_type', v_plan ->> 'business_type',
    'shifts', (v_plan ->> 'shifts')::boolean,
    'people', (v_plan ->> 'people')::boolean,
    'payroll', (v_plan ->> 'payroll')::boolean,
    'billing', v_org.billing_enabled,
    'projects', v_org.projects_enabled
  );
end;
$$;

revoke all on function private.save_setup_answers(uuid, text, text, text, text, boolean, boolean, boolean)
  from public, anon;
grant execute on function private.save_setup_answers(uuid, text, text, text, text, boolean, boolean, boolean)
  to authenticated;

create function public.save_setup_answers(
  p_organisation_id uuid,
  p_company_name text,
  p_head_office_state text,
  p_industry text,
  p_staff_band text,
  p_sends_invoices boolean,
  p_runs_payroll boolean,
  p_has_clients boolean default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.save_setup_answers(
    p_organisation_id, p_company_name, p_head_office_state, p_industry, p_staff_band,
    p_sends_invoices, p_runs_payroll, p_has_clients
  )
$$;

revoke all on function public.save_setup_answers(uuid, text, text, text, text, boolean, boolean, boolean)
  from public, anon;
grant execute on function public.save_setup_answers(uuid, text, text, text, text, boolean, boolean, boolean)
  to authenticated;
