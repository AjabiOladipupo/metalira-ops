-- Slice 12.0: a company switches off Clients and billing, or Projects, for itself
-- (docs/PHASE_12.md "12.0", "What 12.0 built").
--
-- - organisations.billing_enabled (on for every company, so nothing changes for anyone today).
--   projects_enabled (AP.3) becomes a switch the company can use too.
-- - set_company_sections: owner, super admin or admin, audited, refused while Metalira support has
--   the part locked, and refused for billing while a contract is active or a posted invoice is
--   unpaid (MLSW1). Nothing is deleted: switching back on shows everything again.
-- - Off means refused as well as hidden: private.section_tables names every table of the two parts;
--   their rows are neither read nor written through a signed-in session, new clients, contracts,
--   invoices, payments and projects are refused for every writer, the secret key included, and the
--   security-definer reads that don't pass a table policy check the switch themselves.
-- - Offices, rosters, clock-in, timesheets and payroll don't depend on either part. Statement upload
--   and salary matching move under Payroll while billing is off (owner decision 10).
--
-- Every function restated here is its latest definition with the lines marked 12.0 added.

-- ---------------------------------------------------------------------------------------------
-- 1. The switch
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  add column billing_enabled boolean not null default true;

comment on column public.organisations.billing_enabled is
  'Slice 12.0: Clients and billing (Clients, Ready to bill, Invoices, Money in, Revenue) for the whole company. Changed by set_company_sections (owner, super admin, admin) or Metalira support (platform_admin_set_module). Turning it off deletes nothing.';
comment on column public.organisations.projects_enabled is
  'Slice AP.3: the Projects area for the whole company. Changed by set_company_sections (slice 12.0) or Metalira support (platform_admin_set_module); turning it off deletes nothing.';

revoke update (billing_enabled) on table public.organisations from anon, authenticated;

alter table public.organisations drop constraint organisations_modules_locked_value;
alter table public.organisations add constraint organisations_modules_locked_value check (
  modules_locked <@ array[
    'shifts', 'people', 'payroll', 'lira', 'billing', 'projects', 'revenue', 'costs', 'stores'
  ]
);

-- ---------------------------------------------------------------------------------------------
-- 2. What is off, and whose switch it is
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.company_areas_off(p_organisation_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce((
    select array_remove(array[
      -- Slice 12.0: Clients and billing is these areas together.
      case when not o.billing_enabled then 'clients' end,
      case when not o.billing_enabled then 'unbilled' end,
      case when not o.billing_enabled then 'invoices' end,
      case when not o.billing_enabled then 'collections' end,
      case when not o.projects_enabled then 'projects' end,
      case when not (o.revenue_enabled and o.billing_enabled) then 'revenue' end,
      case when not o.costs_enabled then 'costs' end,
      case when not o.stores_enabled then 'stores' end
    ], null)
    from public.organisations o where o.id = p_organisation_id
  ), '{}'::text[])
$function$;

CREATE OR REPLACE FUNCTION private.hidden_area_org_ids(p_areas text[])
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select m.organisation_id
  from public.memberships m
  join public.custom_roles r
    on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
  where m.user_id = (select private.session_uid())
    and m.custom_role_id is not null
    and not (r.areas @> p_areas)
  union
  select m.organisation_id
  from public.memberships m
  join public.organisations o on o.id = m.organisation_id
  where m.user_id = (select private.session_uid())
    and (
      -- Slice 12.0.
      (not o.billing_enabled
        and array['clients', 'unbilled', 'invoices', 'collections', 'revenue'] && p_areas)
      or (not o.projects_enabled and 'projects' = any (p_areas))
      or (not o.revenue_enabled and 'revenue' = any (p_areas))
      or (not o.costs_enabled and 'costs' = any (p_areas))
      or (not o.stores_enabled and 'stores' = any (p_areas))
    )
$function$;

-- Whether a part ('billing' or 'projects') is switched off for a company, by whoever.
create function private.section_off(p_organisation_id uuid, p_section text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organisations o
    where o.id = p_organisation_id
      and ((p_section = 'billing' and not o.billing_enabled)
        or (p_section = 'projects' and not o.projects_enabled))
  )
$$;

-- The caller's companies with one of the parts off (for the policies below).
create function private.section_off_org_ids(p_sections text[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organisation_id
  from public.memberships m
  join public.organisations o on o.id = m.organisation_id
  where m.user_id = (select private.session_uid())
    and ((not o.billing_enabled and 'billing' = any (p_sections))
      or (not o.projects_enabled and 'projects' = any (p_sections)))
$$;

-- What a refusal says: the company's own switch and Metalira support's lock read differently.
create function private.areas_off_message(p_organisation_id uuid, p_areas text[])
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not o.billing_enabled and not ('billing' = any (o.modules_locked))
      and array['billing', 'clients', 'unbilled', 'invoices', 'collections', 'revenue'] && p_areas
      and not (p_areas <@ array['revenue'] and not o.revenue_enabled)
      then 'Clients and billing is switched off for your company. An owner or an admin can switch it on in Settings, Company.'
    when not o.projects_enabled and not ('projects' = any (o.modules_locked))
      and 'projects' = any (p_areas)
      then 'Projects is switched off for your company. An owner or an admin can switch it on in Settings, Company.'
    else 'This part of the app is switched off for your company ('
      || array_to_string(p_areas, ' or ') || '). Contact Metalira support.'
  end
  from public.organisations o
  where o.id = p_organisation_id
$$;

create function private.assert_section_on(p_organisation_id uuid, p_section text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.section_off(p_organisation_id, p_section) then
    raise exception '%', private.areas_off_message(p_organisation_id, array[p_section])
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.section_off(uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.section_off_org_ids(text[]) from public, anon, authenticated, service_role;
revoke all on function private.areas_off_message(uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function private.assert_section_on(uuid, text) from public, anon, authenticated, service_role;
-- Read by row-level security policies; answers about the caller's own companies only.
grant execute on function private.section_off_org_ids(text[]) to authenticated;

CREATE OR REPLACE FUNCTION private.assert_area_visible(p_organisation_id uuid, p_area text)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_organisation_id is not null
    and p_area = any (private.company_areas_off(p_organisation_id)) then
    raise exception '%', private.areas_off_message(p_organisation_id, array[p_area]) -- 12.0
      using errcode = 'MLAR1';
  end if;
  if p_organisation_id is not null
    and private.member_area_hidden(p_organisation_id, private.session_uid(), p_area) then
    raise exception 'This part of the app is hidden for your role (%). Ask an owner to show it in Settings, Team.',
      p_area
      using errcode = 'MLAR1';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.assert_any_area_visible(p_organisation_id uuid, p_areas text[])
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := coalesce(private.session_uid(), auth.uid());
begin
  if p_organisation_id is null or v_uid is null then
    return;
  end if;
  if private.company_areas_off(p_organisation_id) @> p_areas then
    raise exception '%', private.areas_off_message(p_organisation_id, p_areas) -- 12.0
      using errcode = 'MLAR1';
  end if;
  if exists (
    select 1
    from public.memberships m
    join public.custom_roles r
      on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
    where m.organisation_id = p_organisation_id
      and m.user_id = v_uid
      and m.custom_role_id is not null
      and not (r.areas && p_areas)
  ) then
    raise exception 'This part of the app is hidden for your role (%). Ask an owner to show it in Settings, Team.',
      array_to_string(p_areas, ' or ')
      using errcode = 'MLAR1';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.assert_project_reader(p_organisation_id uuid, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_actor is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs::text[] && private.project_reader_packs()
  ) then
    raise exception 'Your role can''t see projects.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'projects'); -- 12.0
  if private.member_area_hidden(p_organisation_id, p_actor, 'projects') then
    raise exception 'This part of the app is hidden for your role (projects). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.assert_project_runner(p_organisation_id uuid, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_actor is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_actor
      and m.packs::text[] && private.project_runner_packs()
  ) then
    raise exception 'Your role can''t run projects.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'projects'); -- 12.0
  if private.member_area_hidden(p_organisation_id, p_actor, 'projects') then
    raise exception 'This part of the app is hidden for your role (projects). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 3. The switch itself
-- ---------------------------------------------------------------------------------------------

-- What stops Clients and billing being switched off, in words the person can act on.
create function private.assert_billing_can_be_switched_off(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_contracts integer;
  v_invoices integer;
  v_parts text[] := '{}';
begin
  select count(*) into v_contracts
  from public.contracts c
  where c.organisation_id = p_organisation_id and c.status = 'active';
  select count(*) into v_invoices
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.lifecycle = 'posted'
    and private.invoice_outstanding(i.organisation_id, i.id) > 0;

  if v_contracts > 0 then
    v_parts := v_parts || case when v_contracts = 1 then '1 contract is active. End it first.'
      else v_contracts || ' contracts are active. End them first.' end;
  end if;
  if v_invoices > 0 then
    v_parts := v_parts || case when v_invoices = 1 then '1 invoice is unpaid. Collect or credit it first.'
      else v_invoices || ' invoices are unpaid. Collect or credit them first.' end;
  end if;
  if cardinality(v_parts) > 0 then
    raise exception 'Clients and billing can''t be switched off yet. %', array_to_string(v_parts, ' ')
      using errcode = 'MLSW1';
  end if;
end;
$$;

revoke all on function private.assert_billing_can_be_switched_off(uuid) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.assert_module_not_locked(p_org organisations, p_module text, p_enabled boolean)
 RETURNS void
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
begin
  if p_enabled and p_module = any (p_org.modules_locked) then
    raise exception 'Metalira support turned % off for your company. Contact Metalira support to turn it back on.',
      case p_module when 'billing' then 'Clients and billing' else initcap(p_module) end -- 12.0
      using errcode = 'MLMO5';
  end if;
end;
$function$;

create function private.set_company_sections(
  p_organisation_id uuid,
  p_billing_enabled boolean,
  p_projects_enabled boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org public.organisations%rowtype;
  v_before jsonb;
  v_after jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin']) then
    raise exception 'Only an owner or an admin can switch parts of the app on or off.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_billing_enabled is null or p_projects_enabled is null then
    raise exception 'Choose on or off for each part.' using errcode = '22023';
  end if;

  -- The company row is locked first. A contract starting or an invoice being posted takes a key
  -- share lock on it (private.section_new_row_guard), so neither slips past the checks below.
  select o.* into v_org
  from public.organisations o
  where o.id = p_organisation_id
  for update;

  perform private.assert_module_not_locked(v_org, 'billing', p_billing_enabled);
  perform private.assert_module_not_locked(v_org, 'projects', p_projects_enabled);

  v_before := jsonb_build_object(
    'billing_enabled', v_org.billing_enabled, 'projects_enabled', v_org.projects_enabled
  );
  v_after := jsonb_build_object(
    'billing_enabled', p_billing_enabled, 'projects_enabled', p_projects_enabled
  );
  if v_before = v_after then
    return v_after || jsonb_build_object('changed', false);
  end if;

  if v_org.billing_enabled and not p_billing_enabled then
    perform private.assert_billing_can_be_switched_off(p_organisation_id);
  end if;

  -- Only the switches change. No client, invoice or project is touched.
  update public.organisations o
  set billing_enabled = p_billing_enabled,
      projects_enabled = p_projects_enabled
  where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.sections_changed', 'organisations', p_organisation_id,
    v_before, v_after, null
  );
  return v_after || jsonb_build_object('changed', true);
end;
$$;

create function public.set_company_sections(
  p_organisation_id uuid,
  p_billing_enabled boolean,
  p_projects_enabled boolean
)
returns jsonb
language sql
set search_path = ''
as $$
  select private.set_company_sections(p_organisation_id, p_billing_enabled, p_projects_enabled)
$$;

revoke all on function private.set_company_sections(uuid, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.set_company_sections(uuid, boolean, boolean) from public, anon, authenticated, service_role;
grant execute on function private.set_company_sections(uuid, boolean, boolean) to authenticated;
grant execute on function public.set_company_sections(uuid, boolean, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Every table of the two parts
-- ---------------------------------------------------------------------------------------------

-- The tables that belong to a part. A row is refused while any of its parts is off. site_kind and
-- checkpoint_site_kind (private.area_tables.split) are decided row by row: a client's site belongs
-- to billing, an office to nobody.
create table private.section_tables (
  table_name text primary key,
  sections text[] not null check (
    cardinality(sections) > 0 and sections <@ array['billing', 'projects']
  )
);
revoke all on table private.section_tables from public, anon, authenticated, service_role;
comment on table private.section_tables is
  'Slice 12.0: which tables belong to Clients and billing or Projects. Read by area_write_guard. A new table of either part gets a row here (tests/rls/company-sections.test.ts checks it).';

insert into private.section_tables (table_name, sections)
select a.table_name, array['billing']
from private.area_tables a
where a.table_name in (
  'clients', 'client_contacts', 'contracts', 'contract_sites', 'contract_changes', 'contract_documents',
  'contract_rebill_terms', 'rate_cards', 'rate_card_lines', 'invoices', 'invoice_lines',
  'invoice_line_sources', 'invoice_documents', 'invoice_sends', 'credit_notes', 'credit_note_lines',
  'credit_note_documents', 'payments', 'payment_allocations', 'receipts', 'receipt_lines',
  'receipt_documents', 'receipt_cancellations', 'client_credit_entries', 'client_credit_refunds',
  'credit_refund_matches', 'match_proposals', 'wht_credit_notes', 'wht_credit_note_items',
  'wht_credit_note_voids', 'vat_withholding_proofs', 'vat_withholding_proof_items',
  'vat_withholding_proof_voids', 'reminder_pauses', 'billing_settings', 'small_business_declarations',
  'bank_verifications', 'bank_verification_files', 'bank_verification_uploads',
  'bank_verification_decisions'
)
union all
select a.table_name, array['projects']
from private.area_tables a
where a.table_name = 'projects' or a.table_name like 'project\_%'
order by 1;

-- A milestone is a project's and is billed: it needs both parts.
update private.section_tables set sections = array['billing', 'projects']
where table_name in ('project_milestones', 'project_milestone_billing_stops');

-- Reads. A table read only through switched-off areas is hidden by its CR.4 policy already; one also
-- read through People, Roster, Timesheets, Settings or the other part needs this one.
do $policies$
declare
  v_table text;
  v_sections text[];
begin
  for v_table, v_sections in
    select s.table_name, s.sections
    from private.section_tables s
    join private.area_tables a on a.table_name = s.table_name
    where not (a.read_areas <@ case
      when s.sections = array['billing'] then array['clients', 'unbilled', 'invoices', 'collections', 'revenue']
      when s.sections = array['projects'] then array['projects']
      else '{}'::text[] end)
    order by s.table_name
  loop
    execute format(
      'create policy %I on public.%I as restrictive for select to authenticated using (
         organisation_id not in (select private.section_off_org_ids(array[%s])))',
      v_table || '_section', v_table,
      (select string_agg(quote_literal(x), ', ') from unnest(v_sections) as x));
  end loop;
end;
$policies$;

create policy reminder_send_invoices_section on public.reminder_send_invoices
  as restrictive for select to authenticated
  using (organisation_id not in (select private.section_off_org_ids(array['billing'])));

-- Which parts a row belongs to.
create function private.row_sections(p_split text, p_sections text[], p_row jsonb)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select case p_split
    when 'site_kind' then
      case when p_row ->> 'kind' = 'office' then '{}'::text[] else array['billing'] end
    when 'checkpoint_site_kind' then coalesce(
      (select case when s.kind = 'office' then '{}'::text[] else array['billing'] end
       from public.sites s where s.id = (p_row ->> 'site_id')::uuid),
      '{}'::text[])
    else coalesce(p_sections, '{}'::text[])
  end
$$;
revoke all on function private.row_sections(text, text[], jsonb) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.area_row_write_areas(p_split text, p_default text[], p_row jsonb)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case p_split
    when 'site_kind' then
      case when p_row ->> 'kind' = 'office' then array['settings']
        else array['clients', 'people'] end
    when 'checkpoint_site_kind' then coalesce(
      (select case when s.kind = 'office' then array['settings'] else array['clients'] end
       from public.sites s
       where s.id = (p_row ->> 'site_id')::uuid),
      array['clients', 'settings'])
    -- Slice 12.0: bank statements belong to Payroll while Clients and billing is off, so salaries can
    -- still be matched (owner decision 10).
    when 'statement' then
      case when private.section_off((p_row ->> 'organisation_id')::uuid, 'billing')
        then array['payroll'] else p_default end
    else p_default
  end
$function$;

CREATE OR REPLACE FUNCTION private.area_write_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := coalesce(private.session_uid(), auth.uid());
  v_write text[];
  v_own text;
  v_split text;
  v_rows jsonb[];
  v_hit text[];
  v_sections text[]; -- 12.0
  v_off record;
begin
  if v_uid is null then
    return null;
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.user_id = v_uid and m.custom_role_id is not null
  ) and not exists (
    select 1 from public.memberships m
    join public.organisations o on o.id = m.organisation_id
    where m.user_id = v_uid
      and not (o.billing_enabled and o.projects_enabled and o.revenue_enabled and o.costs_enabled and o.stores_enabled)
  ) then
    return null;
  end if;
  select a.write_areas, case when a.own_write then a.own_column end, a.split
  into v_write, v_own, v_split
  from private.area_tables a
  where a.table_name = tg_table_name;
  if tg_op = 'DELETE' then
    select array_agg(to_jsonb(r)) into v_rows from old_rows r;
  elsif tg_op = 'INSERT' then
    select array_agg(to_jsonb(r)) into v_rows from new_rows r;
  else
    select array_agg(j) into v_rows
    from (
      select to_jsonb(r) as j from old_rows r
      union all
      select to_jsonb(r) as j from new_rows r
    ) b;
  end if;
  -- Slice 12.0: a part the company switched off takes no change from anyone signed in, whichever other
  -- area would let them write it.
  select s.sections into v_sections from private.section_tables s where s.table_name = tg_table_name;
  if v_sections is not null or v_split in ('site_kind', 'checkpoint_site_kind') then
    select (g.j ->> 'organisation_id')::uuid as organisation_id, k.section into v_off
    from unnest(coalesce(v_rows, '{}')) as g(j)
    cross join lateral unnest(private.row_sections(v_split, v_sections, g.j)) as k(section)
    where private.section_off((g.j ->> 'organisation_id')::uuid, k.section)
    limit 1;
    if v_off.section is not null then
      raise exception '%', private.areas_off_message(v_off.organisation_id, array[v_off.section])
        using errcode = 'MLAR1';
    end if;
  end if;
  select x.areas into v_hit
  from (
    select g.j, private.area_row_write_areas(v_split, v_write, g.j) as areas
    from unnest(coalesce(v_rows, '{}')) as g(j)
  ) x
  join public.memberships m
    on m.organisation_id = (x.j ->> 'organisation_id')::uuid and m.user_id = v_uid
  left join public.custom_roles c
    on c.organisation_id = m.organisation_id and c.id = m.custom_role_id
  where (m.custom_role_id is null or c.id is not null)
    and not (
      array(
        select a.area
        from unnest(coalesce(c.areas, private.app_areas())) as a(area)
        where not (a.area = any (private.company_areas_off(m.organisation_id)))
      ) && x.areas
    )
    and not coalesce(
      v_own is not null and (x.j ->> v_own)::uuid in (select private.my_worker_ids()), false)
  limit 1;
  if v_hit is not null then
    raise exception 'This part of the app is hidden for your role or switched off for your company (%).',
      array_to_string(v_hit, ' or ')
      using errcode = 'MLAR1';
  end if;
  return null;
end;
$function$;

-- Tables written only through functions that check Settings or Invoices, not the part itself.
do $guards$
declare
  v_table text;
begin
  foreach v_table in array array[
    'bank_verifications', 'bank_verification_files', 'bank_verification_uploads',
    'bank_verification_decisions', 'contract_rebill_terms'
  ] loop
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', v_table || '_section_ins', v_table);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', v_table || '_section_upd', v_table);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      v_table || '_section_del', v_table);
    execute format('alter table public.%I enable always trigger %I', v_table, v_table || '_section_ins');
    execute format('alter table public.%I enable always trigger %I', v_table, v_table || '_section_upd');
    execute format('alter table public.%I enable always trigger %I', v_table, v_table || '_section_del');
  end loop;
end;
$guards$;

-- A new record of a part, for every writer, the secret key included: refused while the part is off.
-- It takes a key share lock on the company, so set_company_sections and it take turns.
create function private.section_new_row_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.organisations o where o.id = new.organisation_id for key share;
  perform private.assert_section_on(new.organisation_id, tg_argv[0]);
  return new;
end;
$$;
revoke all on function private.section_new_row_guard() from public, anon, authenticated, service_role;

create trigger clients_section_new before insert on public.clients
  for each row execute function private.section_new_row_guard('billing');
create trigger contracts_section_new before insert on public.contracts
  for each row execute function private.section_new_row_guard('billing');
create trigger contracts_section_start before update of status on public.contracts
  for each row when (new.status = 'active' and old.status is distinct from 'active')
  execute function private.section_new_row_guard('billing');
create trigger invoices_section_new before insert on public.invoices
  for each row execute function private.section_new_row_guard('billing');
create trigger invoices_section_post before update of lifecycle on public.invoices
  for each row when (new.lifecycle = 'posted' and old.lifecycle is distinct from 'posted')
  execute function private.section_new_row_guard('billing');
create trigger credit_notes_section_new before insert on public.credit_notes
  for each row execute function private.section_new_row_guard('billing');
create trigger payments_section_new before insert on public.payments
  for each row execute function private.section_new_row_guard('billing');
create trigger bank_verifications_section_new before insert on public.bank_verifications
  for each row execute function private.section_new_row_guard('billing');
create trigger projects_section_new before insert on public.projects
  for each row execute function private.section_new_row_guard('projects');
create trigger projects_section_new_client before insert on public.projects
  for each row when (new.client_id is not null)
  execute function private.section_new_row_guard('billing');
create trigger project_milestones_section_new before insert on public.project_milestones
  for each row execute function private.section_new_row_guard('billing');
create trigger project_phase_review_decisions_section_new before insert on public.project_phase_review_decisions
  for each row execute function private.section_new_row_guard('projects');

-- A cost, a stock movement or an incident may still name a branch while a part is off, never a client,
-- a contract or a project. Reversing an earlier cost is left open: the history must stay correct.
create trigger cost_entries_section_new_billing before insert on public.cost_entries
  for each row when (new.reverses_id is null
    and (new.client_id is not null or new.contract_id is not null or new.rebillable))
  execute function private.section_new_row_guard('billing');
create trigger cost_entries_section_new_projects before insert on public.cost_entries
  for each row when (new.reverses_id is null and new.project_id is not null)
  execute function private.section_new_row_guard('projects');
create trigger stock_movements_section_new before insert on public.stock_movements
  for each row when (new.project_id is not null)
  execute function private.section_new_row_guard('projects');
create trigger incidents_section_share before update of client_visible on public.incidents
  for each row when (new.client_visible and not old.client_visible)
  execute function private.section_new_row_guard('billing');

alter table public.clients enable always trigger clients_section_new;
alter table public.cost_entries enable always trigger cost_entries_section_new_billing;
alter table public.cost_entries enable always trigger cost_entries_section_new_projects;
alter table public.stock_movements enable always trigger stock_movements_section_new;
alter table public.incidents enable always trigger incidents_section_share;
alter table public.contracts enable always trigger contracts_section_new;
alter table public.contracts enable always trigger contracts_section_start;
alter table public.invoices enable always trigger invoices_section_new;
alter table public.invoices enable always trigger invoices_section_post;
alter table public.credit_notes enable always trigger credit_notes_section_new;
alter table public.payments enable always trigger payments_section_new;
alter table public.bank_verifications enable always trigger bank_verifications_section_new;
alter table public.projects enable always trigger projects_section_new;
alter table public.projects enable always trigger projects_section_new_client;
alter table public.project_milestones enable always trigger project_milestones_section_new;
alter table public.project_phase_review_decisions enable always trigger project_phase_review_decisions_section_new;

-- ---------------------------------------------------------------------------------------------
-- 5. Bank statements and salary matching while billing is off (owner decision 10)
-- ---------------------------------------------------------------------------------------------

-- With billing on, statements are Money in's, as before. With it off they are Payroll's: the company
-- needs Payroll on, and a custom role still needs to show both Money in and Payroll.
create function private.statement_hidden_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organisation_id
  from public.memberships m
  join public.organisations o on o.id = m.organisation_id
  left join public.custom_roles r
    on r.organisation_id = m.organisation_id and r.id = m.custom_role_id
  where m.user_id = (select private.session_uid())
    and (
      (m.custom_role_id is not null and not coalesce('collections' = any (r.areas), false))
      or (not o.billing_enabled and (
        not o.payroll_enabled
        or (m.custom_role_id is not null and not coalesce('payroll' = any (r.areas), false))
      ))
    )
$$;

create function private.assert_statements_visible(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.section_off(p_organisation_id, 'billing') then
    perform private.assert_any_area_visible(p_organisation_id, array['collections']);
    return;
  end if;
  if not (select o.payroll_enabled from public.organisations o where o.id = p_organisation_id) then
    raise exception '%', private.areas_off_message(p_organisation_id, array['billing'])
      using errcode = 'MLAR1';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
  if p_organisation_id in (select private.statement_hidden_org_ids()) then
    raise exception 'This part of the app is hidden for your role (collections). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.statement_hidden_org_ids() from public, anon, authenticated, service_role;
revoke all on function private.assert_statements_visible(uuid) from public, anon, authenticated, service_role;
grant execute on function private.statement_hidden_org_ids() to authenticated;

alter table private.area_tables drop constraint area_tables_split;
alter table private.area_tables add constraint area_tables_split check (
  split in ('site_kind', 'checkpoint_site_kind', 'statement')
);
update private.area_tables set split = 'statement'
where table_name in ('bank_statement_imports', 'bank_statement_lines', 'statement_formats');

alter policy bank_statement_imports_area on public.bank_statement_imports
  using (organisation_id not in (select private.statement_hidden_org_ids()));
alter policy bank_statement_lines_area on public.bank_statement_lines
  using (organisation_id not in (select private.statement_hidden_org_ids()));
alter policy statement_formats_area on public.statement_formats
  using (organisation_id not in (select private.statement_hidden_org_ids()));

CREATE OR REPLACE FUNCTION private.require_statement_editor(p_organisation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only the owner or Finance can import bank statements.' using errcode = '42501';
  end if;
  perform private.assert_statements_visible(p_organisation_id); -- 12.0
  return v_uid;
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 6. Reads that don't pass a table policy
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.client_billing(p_organisation_id uuid, p_client_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(client_id uuid, legal_name text, rc_number text, tin text, billing_address text, state text, billing_terms_days integer, notes text, deducts_wht text, withholds_vat boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select c.id, c.legal_name, c.rc_number, c.tin, c.billing_address, c.state,
    c.billing_terms_days, c.notes, c.deducts_wht, c.withholds_vat
  from public.clients c
  where c.organisation_id = p_organisation_id
    and (p_client_id is null or c.id = p_client_id)
    and private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager'])
    and not private.section_off(p_organisation_id, 'billing') -- 12.0
$function$;

CREATE OR REPLACE FUNCTION private.invoice_balance_rows()
 RETURNS TABLE(organisation_id uuid, invoice_id uuid, client_id uuid, number text, number_value bigint, issue_date date, due_date date, total_kobo bigint, expected_wht_kobo bigint, expected_vat_withheld_kobo bigint, client_deducts_wht text, client_withholds_vat boolean, paid_kobo bigint, cash_paid_kobo bigint, wht_recorded_kobo bigint, vat_withheld_kobo bigint, credited_kobo bigint, released_kobo bigint, outstanding_kobo bigint, currency text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select i.organisation_id,
         i.id,
         i.client_id,
         i.number,
         i.number_value,
         i.issue_date,
         i.due_date,
         i.total_kobo,
         (i.expected_wht_kobo + coalesce(c.wht, 0) + coalesce(c.wht_kept, 0))::bigint,
         (i.expected_vat_withheld_kobo + coalesce(c.vat_withheld, 0) + coalesce(c.vat_kept, 0))::bigint,
         i.client_deducts_wht,
         i.client_withholds_vat,
         coalesce(a.paid, 0)::bigint,
         coalesce(a.cash, 0)::bigint,
         coalesce(a.wht, 0)::bigint,
         coalesce(a.vat, 0)::bigint,
         coalesce(c.credited, 0)::bigint,
         coalesce(c.released, 0)::bigint,
         (i.total_kobo - coalesce(a.paid, 0) - coalesce(a.wht, 0) - coalesce(a.vat, 0)
           - coalesce(c.credited, 0) + coalesce(c.released, 0))::bigint,
         i.currency
  from public.invoices i
  left join lateral (
    select sum(pa.amount_kobo) as paid,
           sum(pa.amount_kobo) filter (where pa.source = 'payment') as cash,
           sum(pa.wht_kobo) as wht,
           sum(pa.vat_withheld_kobo) as vat
    from public.payment_allocations pa
    where pa.organisation_id = i.organisation_id and pa.invoice_id = i.id
  ) a on true
  left join lateral (
    select sum(-cn.total_kobo) as credited,
           sum(cn.wht_kept_kobo + cn.vat_kept_kobo + cn.to_credit_kobo) as released,
           sum(cn.expected_wht_kobo) as wht,
           sum(cn.expected_vat_withheld_kobo) as vat_withheld,
           sum(cn.wht_kept_kobo) as wht_kept,
           sum(cn.vat_kept_kobo) as vat_kept
    from public.credit_notes cn
    where cn.organisation_id = i.organisation_id and cn.invoice_id = i.id
  ) c on true
  where i.lifecycle = 'posted'
    and i.organisation_id not in (select private.section_off_org_ids(array['billing'])) -- 12.0
    and i.organisation_id in (
      select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
    )
$function$;

CREATE OR REPLACE FUNCTION private.invoice_draft_inputs(p_organisation_id uuid, p_contract_id uuid, p_period_from date, p_period_to date, p_issue_date date, p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date;
  v_contract public.contracts%rowtype;
  v_vat_id uuid;
  v_vat_bps integer;
  v_bank record;
  v_result jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see invoices.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'billing'); -- 12.0
  v_today := private.org_today(p_organisation_id);
  if p_period_from is null or p_period_to is null or p_period_from > p_period_to
    or p_period_to > v_today or p_period_to - p_period_from > 400 then
    raise exception 'Choose a period that has started, up to today.' using errcode = '22023';
  end if;
  if p_issue_date is null or p_issue_date > v_today or p_issue_date < v_today - 7 then
    raise exception 'Choose an issue date from 7 days back up to today.' using errcode = '22023';
  end if;
  select c.* into v_contract
  from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id;
  if not found then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if p_invoice_id is not null and not exists (
    select 1 from public.invoices i
    where i.organisation_id = p_organisation_id and i.id = p_invoice_id
      and i.contract_id = p_contract_id
  ) then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;

  select v.id, v.rate_bps into v_vat_id, v_vat_bps
  from public.vat_rates v
  where v.organisation_id = p_organisation_id
    and v.effective_from <= p_issue_date
    and (v.effective_to is null or v.effective_to >= p_issue_date);
  if v_vat_bps is null and not exists (
    select 1 from public.vat_rates v where v.organisation_id = p_organisation_id
  ) then
    select t.rate_bps into v_vat_bps
    from private.vat_rate_template() t
    where t.effective_from <= p_issue_date;
  end if;

  select a.bank_name, a.bank_account_last4 into v_bank
  from private.org_bank_account_in_force(
    p_organisation_id, private.invoice_bank_moment(p_organisation_id, p_issue_date)
  ) a;

  select jsonb_build_object(
    'today', v_today,
    'vat_registered', o.vat_registered,
    'vat_registered_from', o.vat_registered_from,
    'vat_rate_bps', coalesce(v_vat_bps, 0),
    'vat_rate_found', v_vat_bps is not null,
    'vat_rate_id', v_vat_id,
    'vat_reference', v_contract.vat_reference,
    'contracts', jsonb_build_array(jsonb_build_object(
      'id', v_contract.id,
      'client_id', v_contract.client_id,
      'client_name', cl.name,
      'client_deducts_wht', cl.deducts_wht,
      'client_withholds_vat', cl.withholds_vat,
      'reference', v_contract.reference,
      'name', v_contract.name,
      'type', v_contract.type,
      'billing_frequency', v_contract.billing_frequency,
      'start_date', v_contract.start_date,
      'go_live_date', coalesce(v_contract.go_live_date, v_contract.start_date),
      'end_date', v_contract.end_date,
      'vat_applies', v_contract.vat_applies,
      'vat_treatment', v_contract.vat_treatment,
      'billed_ranges', coalesce((
        select jsonb_agg(jsonb_build_object('from', s.period_from, 'to', s.period_to)
          order by s.period_from)
        from public.invoice_line_sources s
        where s.organisation_id = p_organisation_id and s.contract_id = p_contract_id
          and s.kind = 'fixed_period' and s.stands
          and s.invoice_id is distinct from p_invoice_id
      ), '[]'::jsonb),
      'sites', coalesce((
        select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name, s.id)
        from public.contract_sites cs
        join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
        where cs.organisation_id = p_organisation_id and cs.contract_id = p_contract_id
          and s.kind = 'client'
      ), '[]'::jsonb)
    )),
    'rate_cards', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', rc.id,
        'contract_id', rc.contract_id,
        'effective_from', rc.effective_from,
        'effective_to', rc.effective_to,
        'lines', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', l.id,
            'role', l.role,
            'band', l.band,
            'unit', l.unit,
            'rate_kobo', l.rate_kobo::text,
            'ot_rate_kobo', l.ot_rate_kobo::text,
            'currency', l.currency,
            'service_type', l.service_type,
            'wht_rate_bps', l.wht_rate_bps
          ) order by l.role, l.band, l.unit, l.id)
          from public.rate_card_lines l
          where l.organisation_id = rc.organisation_id and l.rate_card_id = rc.id
        ), '[]'::jsonb)
      ) order by rc.effective_from)
      from public.rate_cards rc
      where rc.organisation_id = p_organisation_id and rc.contract_id = p_contract_id
    ), '[]'::jsonb),
    'units', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', u.id,
        'contract_id', u.contract_id,
        'site_id', u.site_id,
        'kind', u.kind,
        'work_date', u.work_date,
        'unit', u.unit,
        'quantity_minutes', u.quantity_minutes,
        'ot_minutes', u.ot_minutes,
        'quantity', u.quantity,
        'role', coalesce(p.role, u.rate_role),
        'band', coalesce(p.band, u.rate_band),
        'description', u.description
      ) order by u.work_date, u.id)
      from public.work_units u
      join public.sites s on s.organisation_id = u.organisation_id and s.id = u.site_id
      left join public.posts p on p.organisation_id = u.organisation_id and p.id = u.post_id
      where u.organisation_id = p_organisation_id
        and u.contract_id = p_contract_id
        and u.status = 'approved'
        and u.billable
        and u.work_date between p_period_from and p_period_to
        and s.kind = 'client'
        and (u.kind = 'job' or p.id is not null)
        and not exists (
          select 1 from public.invoice_line_sources x
          where x.organisation_id = p_organisation_id and x.work_unit_id = u.id
            and x.kind = 'work_unit' and x.stands
            and x.invoice_id is distinct from p_invoice_id
        )
    ), '[]'::jsonb),
    'pending', '[]'::jsonb,
    'posting', jsonb_build_object(
      'has_tin', o.tin is not null,
      'supplier_name', coalesce(o.trading_name, o.legal_name, o.name),
      'billing_contacts', (
        select count(*)::integer from public.client_contacts cc
        where cc.organisation_id = p_organisation_id and cc.client_id = v_contract.client_id
          and cc.status = 'active' and cc.role = 'billing'
      ),
      'ops_contacts', (
        select count(*)::integer from public.client_contacts cc
        where cc.organisation_id = p_organisation_id and cc.client_id = v_contract.client_id
          and cc.status = 'active' and cc.role = 'ops'
      ),
      'terms_days', coalesce(v_contract.billing_terms_days, cl.billing_terms_days, o.payment_terms_days),
      -- The account itself, masked, only for those who may read it (2.3: owner, admin, finance).
      'bank_known', v_bank.bank_name is not null,
      'bank_name', case when private.has_role(p_organisation_id, array['owner', 'admin', 'finance'])
        then v_bank.bank_name end,
      'bank_last4', case when private.has_role(p_organisation_id, array['owner', 'admin', 'finance'])
        then v_bank.bank_account_last4 end,
      'latest_issue_date', (
        select max(i.issue_date) from public.invoices i
        where i.organisation_id = p_organisation_id and i.lifecycle = 'posted'
      ),
      'next_number', coalesce(
        (select s.next_value from public.billing_sequences s
         where s.organisation_id = p_organisation_id and s.kind = 'invoice'),
        o.invoice_number_start
      )
    )
  ) into v_result
  from public.organisations o
  join public.clients cl on cl.organisation_id = o.id and cl.id = v_contract.client_id
  where o.id = p_organisation_id;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.unbilled_inputs(p_organisation_id uuid, p_up_to date, p_client_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date;
  v_contracts uuid[];
  v_result jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see unbilled work.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'billing'); -- 12.0
  v_today := private.org_today(p_organisation_id);
  if p_up_to is null or p_up_to > v_today then
    raise exception 'Choose a day up to today.' using errcode = '22023';
  end if;
  if p_client_ids is not null and cardinality(p_client_ids) > 500 then
    raise exception 'Choose up to 500 clients.' using errcode = '22023';
  end if;

  select coalesce(array_agg(c.id), '{}') into v_contracts
  from public.contracts c
  where c.organisation_id = p_organisation_id
    and c.status in ('active', 'ended')
    and c.go_live_date is not null
    and c.go_live_date <= p_up_to
    and (p_client_ids is null or c.client_id = any (p_client_ids));

  select jsonb_build_object(
    'today', v_today,
    'vat_registered', o.vat_registered,
    'vat_registered_from', o.vat_registered_from,
    'vat_rate_bps', coalesce(
      (
        select v.rate_bps from public.vat_rates v
        where v.organisation_id = p_organisation_id
          and v.effective_from <= v_today
          and (v.effective_to is null or v.effective_to >= v_today)
        limit 1
      ),
      (
        select t.rate_bps from private.vat_rate_template() t
        where t.effective_from <= v_today
        order by t.effective_from desc
        limit 1
      )
    ),
    -- Slice 6.2: drafts waiting to be posted (their work isn't unbilled any more).
    'open_drafts', (
      select count(*)::integer from public.invoices i
      where i.organisation_id = p_organisation_id and i.lifecycle = 'draft'
        and (p_client_ids is null or i.client_id = any (p_client_ids))
    ),
    'contracts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'client_id', c.client_id,
        'client_name', cl.name,
        'client_deducts_wht', cl.deducts_wht,
        'client_withholds_vat', cl.withholds_vat,
        'reference', c.reference,
        'name', c.name,
        'type', c.type,
        'billing_frequency', c.billing_frequency,
        'start_date', c.start_date,
        'go_live_date', c.go_live_date,
        'end_date', c.end_date,
        'vat_applies', c.vat_applies,
        'vat_treatment', c.vat_treatment,
        'billed_ranges', case when c.type = 'fixed_monthly' then coalesce((
          select jsonb_agg(jsonb_build_object(
            'from', lower(r.range),
            'to', coalesce(upper(r.range) - 1, c.end_date, p_up_to)
          ) order by lower(r.range))
          from private.fixed_period_billed_ranges(p_organisation_id, c.id) as r (range)
          where not isempty(r.range)
        ), '[]'::jsonb) else '[]'::jsonb end,
        'sites', coalesce((
          select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name, s.id)
          from public.contract_sites cs
          join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
          where cs.organisation_id = c.organisation_id and cs.contract_id = c.id
            and s.kind = 'client'
        ), '[]'::jsonb)
      ) order by cl.name, c.reference)
      from public.contracts c
      join public.clients cl on cl.organisation_id = c.organisation_id and cl.id = c.client_id
      where c.organisation_id = p_organisation_id and c.id = any (v_contracts)
    ), '[]'::jsonb),
    'rate_cards', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', rc.id,
        'contract_id', rc.contract_id,
        'effective_from', rc.effective_from,
        'effective_to', rc.effective_to,
        'lines', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', l.id,
            'role', l.role,
            'band', l.band,
            'unit', l.unit,
            'rate_kobo', l.rate_kobo::text,
            'ot_rate_kobo', l.ot_rate_kobo::text,
            'currency', l.currency,
            'service_type', l.service_type,
            'wht_rate_bps', l.wht_rate_bps
          ) order by l.role, l.band, l.unit, l.id)
          from public.rate_card_lines l
          where l.organisation_id = rc.organisation_id and l.rate_card_id = rc.id
        ), '[]'::jsonb)
      ) order by rc.contract_id, rc.effective_from)
      from public.rate_cards rc
      where rc.organisation_id = p_organisation_id and rc.contract_id = any (v_contracts)
    ), '[]'::jsonb),
    'units', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', u.id,
        'contract_id', u.contract_id,
        'site_id', u.site_id,
        'kind', u.kind,
        'work_date', u.work_date,
        'unit', u.unit,
        'quantity_minutes', u.quantity_minutes,
        'ot_minutes', u.ot_minutes,
        'quantity', u.quantity,
        'role', coalesce(p.role, u.rate_role),
        'band', coalesce(p.band, u.rate_band),
        'description', u.description
      ) order by u.work_date, u.id)
      from public.work_units u
      join public.sites s on s.organisation_id = u.organisation_id and s.id = u.site_id
      left join public.posts p on p.organisation_id = u.organisation_id and p.id = u.post_id
      where u.organisation_id = p_organisation_id
        and u.contract_id = any (v_contracts)
        and u.status = 'approved'
        and u.billable
        and u.work_date <= p_up_to
        and s.kind = 'client'
        and (u.kind = 'job' or p.id is not null)
        -- Slice 6.2: on a draft or a posted invoice, it isn't unbilled.
        and not private.work_unit_on_invoice(p_organisation_id, u.id)
    ), '[]'::jsonb),
    'pending', coalesce((
      select jsonb_agg(jsonb_build_object(
        'contract_id', g.contract_id,
        'site_id', g.site_id,
        'role', g.role,
        'band', g.band,
        'unit', g.unit,
        'days', g.days,
        'days_with_minutes', g.days_with_minutes,
        'worked_minutes', g.worked_minutes,
        'ot_minutes', g.ot_minutes
      ) order by g.contract_id, g.site_id, g.role, g.band, g.unit)
      from (
        select p.contract_id, p.site_id, p.role, p.band, p.unit,
          count(*)::integer as days,
          (count(*) filter (where l.worked_minutes > 0))::integer as days_with_minutes,
          sum(l.worked_minutes)::bigint as worked_minutes,
          sum(l.ot_minutes)::bigint as ot_minutes
        from public.timesheet_lines l
        join public.posts p on p.organisation_id = l.organisation_id and p.id = l.post_id
        join public.contracts c on c.organisation_id = p.organisation_id and c.id = p.contract_id
        join public.sites s on s.organisation_id = p.organisation_id and s.id = p.site_id
        where l.organisation_id = p_organisation_id
          and l.status in ('pending', 'disputed')
          and l.shift_assignment_id is not null
          and (l.worked_minutes > 0 or l.ot_minutes > 0)
          and l.work_date <= p_up_to
          and l.work_date >= c.go_live_date
          and (c.end_date is null or l.work_date <= c.end_date)
          and p.contract_id = any (v_contracts)
          and private.work_unit_billable(c.type)
          and s.kind = 'client'
        group by p.contract_id, p.site_id, p.role, p.band, p.unit
      ) g
    ), '[]'::jsonb)
  ) into v_result
  from public.organisations o
  where o.id = p_organisation_id;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.open_invoice_document(p_organisation_id uuid, p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
  v_inv record;
  v_doc public.invoice_documents%rowtype;
begin
  if v_uid is null or p_organisation_id is null or p_invoice_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance', 'ops_manager']) then
    raise exception 'Only an owner, Finance or an operations manager downloads invoice PDFs.'
      using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'billing'); -- 12.0
  select i.lifecycle, i.number into v_inv
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  if v_inv.lifecycle is null then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'posted' then
    raise exception 'A PDF is made once the invoice is posted.' using errcode = 'MLINJ';
  end if;
  select d.* into v_doc
  from public.invoice_documents d
  where d.organisation_id = p_organisation_id and d.invoice_id = p_invoice_id
  order by d.made_at desc, d.id desc
  limit 1;
  if v_doc.id is null then
    raise exception 'The PDF isn''t made yet. Try again in a minute.' using errcode = 'MLINK';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'invoice.pdf_downloaded', 'invoices', p_invoice_id, null,
    jsonb_build_object('document_id', v_doc.id)
  );
  return jsonb_build_object(
    'document_id', v_doc.id,
    'storage_path', v_doc.storage_path,
    'number', v_inv.number
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.open_receipt_document(p_organisation_id uuid, p_receipt_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
  v_number text;
  v_doc public.receipt_documents%rowtype;
begin
  if v_uid is null or p_organisation_id is null or p_receipt_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only an owner or Finance downloads receipt PDFs.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'billing'); -- 12.0
  select r.number into v_number
  from public.receipts r
  where r.organisation_id = p_organisation_id and r.id = p_receipt_id;
  if v_number is null then
    raise exception 'That receipt wasn''t found.' using errcode = 'P0002';
  end if;
  select d.* into v_doc
  from public.receipt_documents d
  where d.organisation_id = p_organisation_id and d.receipt_id = p_receipt_id
  order by d.made_at desc, d.id desc
  limit 1;
  if v_doc.id is null then
    raise exception 'The PDF isn''t made yet. Try again in a minute.' using errcode = 'MLRT5';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'receipt.pdf_downloaded', 'receipts', p_receipt_id, null,
    jsonb_build_object('document_id', v_doc.id)
  );
  return jsonb_build_object(
    'document_id', v_doc.id,
    'storage_path', v_doc.storage_path,
    'number', v_number
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.rate_card_earliest_start_for_user(p_organisation_id uuid, p_contract_id uuid)
 RETURNS date
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see rate cards.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'billing'); -- 12.0
  if not exists (
    select 1 from public.contracts c
    where c.organisation_id = p_organisation_id and c.id = p_contract_id
  ) then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  return private.rate_card_earliest_start(p_organisation_id, p_contract_id);
end;
$function$;

CREATE OR REPLACE FUNCTION private.project_stage_billing(p_organisation_id uuid, p_project_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform private.assert_project_reader(p_organisation_id, private.session_uid());
  -- 12.0: nothing to say about invoices while Clients and billing is off.
  if private.section_off(p_organisation_id, 'billing') then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('phase_id', r.phase_id, 'review_id', r.id, 'state',
      case
        when exists (
          select 1 from public.project_milestone_billing_stops b
          where b.organisation_id = r.organisation_id and b.review_id = r.id
        ) then 'stopped'
        when exists (
          select 1 from public.invoice_line_sources s
          join public.invoices i on i.organisation_id = s.organisation_id and i.id = s.invoice_id
          where s.organisation_id = r.organisation_id and s.kind = 'project_milestone'
            and s.phase_review_id = r.id and s.stands and i.lifecycle = 'draft'
        ) then 'drafted'
        when exists (
          select 1 from public.invoice_line_sources s
          where s.organisation_id = r.organisation_id and s.kind = 'project_milestone'
            and s.phase_review_id = r.id and s.stands
        ) then 'billed'
        when private.project_milestone_returned(r.organisation_id, r.id) then 'returned'
        else 'unbilled'
      end))
    from public.project_phase_reviews r
    join public.project_phase_review_decisions d on d.review_id = r.id and d.decision = 'approved'
    join public.project_milestones m on m.organisation_id = r.organisation_id and m.id = r.milestone_id
    where r.organisation_id = p_organisation_id and r.project_id = p_project_id and not m.removed
  ), '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION private.contract_welcome_allowed(p_organisation_id uuid, p_contract_id uuid, p_contact_ids uuid[])
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_sent integer;
  v_left integer;
begin
  if p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    return;
  end if;
  -- AP.4 review M1: paused by Metalira support, or the company held.
  if private.feature_killed(p_organisation_id, 'client_emails')
    or private.company_hold(p_organisation_id) is not null
    or private.section_off(p_organisation_id, 'billing') then -- 12.0
    return;
  end if;
  select coalesce(sum(
    case when (a.after ->> 'recipients') ~ '^[0-9]{1,4}$' then (a.after ->> 'recipients')::integer else 0 end
  ), 0)
  into v_sent
  from public.audit_log a
  where a.organisation_id = p_organisation_id
    and a.action = 'contract.welcome_sent'
    and a.at > now() - interval '24 hours';
  v_left := greatest(20 - v_sent, 0);
  if v_left = 0 then
    return;
  end if;
  return query
  select k.id
  from public.client_contacts k
  join public.contracts c on c.client_id = k.client_id and c.organisation_id = k.organisation_id
  where c.id = p_contract_id
    and k.organisation_id = p_organisation_id
    and k.status = 'active'
    and k.id = any (coalesce(p_contact_ids, '{}'))
    and not exists (
      select 1 from public.audit_log a
      where a.organisation_id = p_organisation_id
        and a.action = 'contract.welcome_sent'
        and a.at > now() - interval '24 hours'
        and (a.after -> 'contact_ids') ? k.id::text
    )
  order by array_position(p_contact_ids, k.id)
  limit v_left;
end;
$function$;

CREATE OR REPLACE FUNCTION private.crew_day_clients(p_organisation_id uuid)
 RETURNS TABLE(line_id uuid, client_name text, posted boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if private.session_uid() is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = private.session_uid()
      and m.role = 'worker'
      and m.worker_id is not null
  ) or not private.lira_is_supervisor(p_organisation_id, private.session_uid()) then
    raise exception 'Only a crew supervisor can read the crew.' using errcode = 'MLCR1';
  end if;
  return query
    with lines as (
      select l.id, l.site_id, l.work_date
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id
        and l.work_date >= private.org_today(p_organisation_id) - 35
        and l.worker_id in (select private.my_supervised_crew_ids())
      limit 2000
    ), dates as (
      select d.work_date, private.timesheet_period_posted(p_organisation_id, d.work_date) as posted
      from (select distinct work_date from lines) d
    )
    select l.id, c.name, coalesce(d.posted, false)
    from lines l
    join dates d on d.work_date = l.work_date
    left join public.sites s on s.organisation_id = p_organisation_id and s.id = l.site_id
    left join public.clients c on c.organisation_id = s.organisation_id and c.id = s.client_id
      and not private.section_off(p_organisation_id, 'billing'); -- 12.0
end;
$function$;

CREATE OR REPLACE FUNCTION private.roster_manageable_sites(p_organisation_id uuid)
 RETURNS TABLE(site_id uuid, site_name text, kind text, client_name text, archived boolean, scope text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_since date;
begin
  if private.session_uid() is null or p_organisation_id is null then
    return;
  end if;
  v_since := private.org_today(p_organisation_id) - 60;
  return query
  select s.id, s.name, s.kind, c.name, s.status = 'archived', sc.scope
  from public.sites s
  left join public.clients c on c.organisation_id = s.organisation_id and c.id = s.client_id
  cross join lateral (select private.roster_site_scope(p_organisation_id, s.id) as scope) sc
  where s.organisation_id = p_organisation_id
    and not s.is_placeholder
    -- 12.0: offices only while Clients and billing is off.
    and (s.kind = 'office' or not private.section_off(p_organisation_id, 'billing'))
    and sc.scope is not null
    -- Offices as client sites: only with a post open now or in the last 60 days, so a company
    -- that hasn't set up office posts sees the Roster's empty state, not an empty office week.
    and exists (
      select 1 from public.posts p
      where p.organisation_id = s.organisation_id and p.site_id = s.id
        and (p.closed_on is null or p.closed_on >= v_since)
    )
  order by (s.kind = 'office') desc, c.name nulls first, s.name, s.id
  limit 500;
end;
$function$;

CREATE OR REPLACE FUNCTION private.my_project_names(p_organisation_id uuid)
 RETURNS TABLE(id uuid, name text, client_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p.id, p.name, p.client_id
  from public.projects p
  where p.organisation_id = p_organisation_id
    and not private.section_off(p_organisation_id, 'projects') -- 12.0
    and p.id in (select private.my_assignment_target_ids())
  order by p.name, p.id
$function$;

CREATE OR REPLACE FUNCTION private.my_project_tasks(p_organisation_id uuid)
 RETURNS TABLE(task_id uuid, project_id uuid, project_name text, phase_name text, title text, notes text, start_date date, due_date date, priority text, status text, done_at timestamp with time zone, as_worker boolean, waiting_on integer, checklist jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
  v_uid uuid := private.session_uid();
  v_membership uuid;
begin
  if v_uid is null or private.section_off(p_organisation_id, 'projects') then -- 12.0
    return;
  end if;
  if not private.member_area_hidden(p_organisation_id, v_uid, 'projects') then
    select m.id into v_membership
    from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid and m.role <> 'worker';
  end if;
  return query
    select t.id, t.project_id, p.name, ph.name, t.title, t.notes, t.start_date, t.due_date,
      t.priority, t.status, t.done_at,
      t.assignee_worker_id is not null,
      (select count(*)::integer
       from public.project_task_dependencies d
       join public.project_tasks o on o.id = d.depends_on_task_id
       where d.task_id = t.id and o.status not in ('done', 'cancelled')),
      coalesce((
        select jsonb_agg(jsonb_build_object('id', i.id, 'label', i.label, 'done', i.done_at is not null)
          order by i.position, i.id)
        from public.project_task_checklist_items i
        where i.task_id = t.id
      ), '[]'::jsonb)
    from public.project_tasks t
    join public.projects p on p.id = t.project_id
    left join public.project_phases ph on ph.id = t.phase_id
    where t.organisation_id = p_organisation_id
      and p.status <> 'cancelled'
      and t.status <> 'cancelled'
      and (t.status <> 'done' or t.done_at > now() - interval '30 days')
      and (
        (v_membership is not null and t.assignee_membership_id = v_membership
          and private.project_task_manager_ok(t.project_id, v_membership))
        or t.assignee_worker_id in (
          select w from private.my_working_worker_ids() w
        )
      )
    order by (t.status = 'done'), t.due_date nulls last, t.created_at, t.id
    limit 300;
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 7. Emails, daily jobs and the signed-out client link
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.reminder_candidates(p_organisation_id uuid)
 RETURNS TABLE(organisation_id uuid, timezone text, reminders_enabled boolean, reminder_days_before_due integer, reminder_days_after_due integer[], reminder_repeat_days integer, reminder_cap integer, invoice_id uuid, client_id uuid, number text, number_value bigint, issue_date date, due_date date, terms_days integer, total_kobo text, outstanding_kobo text, currency text, client_paused boolean, invoice_paused boolean, steps_answered date[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform private.invoice_send_server_only();
  return query
  select i.organisation_id,
         o.timezone,
         coalesce(s.reminders_enabled, true),
         coalesce(s.reminder_days_before_due, 3),
         coalesce(s.reminder_days_after_due, '{1,7,14,30}'::integer[]),
         coalesce(s.reminder_repeat_days, 30),
         coalesce(s.reminder_cap, 6),
         i.id,
         i.client_id,
         i.number,
         i.number_value,
         i.issue_date,
         i.due_date,
         i.terms_days,
         i.total_kobo::text,
         b.outstanding::text,
         i.currency,
         private.reminder_target_paused(i.organisation_id, i.client_id, null),
         private.reminder_target_paused(i.organisation_id, i.client_id, i.id),
         private.reminder_steps_answered(i.organisation_id, i.id)
  from public.invoices i
  join public.organisations o on o.id = i.organisation_id
  left join public.billing_settings s on s.organisation_id = i.organisation_id
  cross join lateral (
    select private.invoice_outstanding(i.organisation_id, i.id) as outstanding
  ) b
  where i.lifecycle = 'posted'
    and (p_organisation_id is null or i.organisation_id = p_organisation_id)
    and coalesce(s.reminders_enabled, true)
    -- AP.3 review H1: a suspended or banned company sends its clients nothing.
    and private.company_hold(i.organisation_id) is null
    -- AP.4: paused by Metalira support.
    and not private.feature_killed(i.organisation_id, 'client_emails')
    and not private.feature_killed(i.organisation_id, 'payment_reminders')
    and o.billing_enabled -- 12.0
    and b.outstanding > 0
  order by i.organisation_id, i.client_id, i.number_value
  limit 20000;
end;
$function$;

CREATE OR REPLACE FUNCTION private.record_receipt_off_read_only(p_organisation_id uuid, p_receipt_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_client uuid;
  v_invoice uuid;
begin
  if private.subscription_status_of(p_organisation_id) is distinct from 'read_only'
    and private.company_hold(p_organisation_id) is null -- AP.3 (review H1: any hold)
    -- AP.4 review L1: client emails paused by Metalira support record the receipt as not emailed.
    and not private.feature_killed(p_organisation_id, 'client_emails')
    and not private.section_off(p_organisation_id, 'billing') -- 12.0: nor while billing is off
  then
    return false;
  end if;
  -- Re-review L-C: the same lock every receipt send takes, so two runs record it once.
  perform pg_advisory_xact_lock(hashtextextended('receipt_send:' || p_receipt_id::text, 0));
  select r.client_id into v_client
  from public.receipts r
  where r.organisation_id = p_organisation_id and r.id = p_receipt_id;
  if v_client is null or exists (
    select 1 from public.receipt_cancellations c
    where c.organisation_id = p_organisation_id and c.receipt_id = p_receipt_id
  ) then
    return false;
  end if;
  select rl.invoice_id into v_invoice
  from public.receipt_lines rl
  where rl.organisation_id = p_organisation_id and rl.receipt_id = p_receipt_id
  order by rl.position
  limit 1;
  if v_invoice is null or exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.receipt_id = p_receipt_id
      and s.status in ('sent', 'not_configured', 'off', 'pending')
  ) then
    return false;
  end if;
  perform set_config('metalira.receipt_send', p_receipt_id::text, true);
  insert into public.invoice_sends (
    organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
    status, sent_by
  ) values (
    p_organisation_id, v_invoice, v_client, 'receipt', '{}'::uuid[], false, 0, 'off', null
  );
  perform set_config('metalira.receipt_send', '', true);
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.project_review_link_usable(p_link_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.project_review_links l
    join public.project_phase_reviews r on r.organisation_id = l.organisation_id and r.id = l.review_id
    join public.projects p on p.organisation_id = r.organisation_id and p.id = r.project_id
    where l.id = p_link_id
      and p.status <> 'cancelled'
      and not private.company_banned(l.organisation_id) -- AP.3 review H1
      -- 12.0: the link needs both parts.
      and not private.section_off(l.organisation_id, 'projects')
      and not private.section_off(l.organisation_id, 'billing')
      and l.expires_at > now()
      and not exists (select 1 from public.project_phase_review_decisions d where d.review_id = r.id)
      and not exists (
        select 1 from public.project_review_links n
        where n.organisation_id = l.organisation_id and n.review_id = l.review_id
          and n.created_at > l.created_at
      )
      and not private.project_review_contract_changed(l.organisation_id, r.id)
      and private.project_scope_decider(l.organisation_id, r.manager_at_request, l.created_by)
      and r.requested_by <> l.created_by
  )
$function$;

-- ---------------------------------------------------------------------------------------------
-- 8. Mapping people while a part is off
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.save_worker_mapping(p_organisation_id uuid, p_worker_id uuid, p_department_id uuid DEFAULT NULL::uuid, p_line_manager_worker_id uuid DEFAULT NULL::uuid, p_line_manager_membership_id uuid DEFAULT NULL::uuid, p_site_id uuid DEFAULT NULL::uuid, p_project_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_today date := private.org_today(p_organisation_id);
  v_worker record;
  v_from date;
  v_projects uuid[];
  v_before jsonb;
  v_row record;
  v_kept_sites uuid[] := '{}';
  v_kept_projects uuid[] := '{}';
  v_department_changed boolean;
  v_line_manager_changed boolean;
  v_assignments_changed boolean := false;
  v_inserted integer;
  v_released jsonb := '[]'::jsonb;
begin
  if p_line_manager_worker_id is not null and p_line_manager_membership_id is not null then
    raise exception 'Choose one line manager.' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x.id), '{}')
  into v_projects
  from unnest(coalesce(p_project_ids, '{}')) as x (id)
  where x.id is not null;

  -- Locks the worker row: one mapping change for a worker at a time. A caller who can't
  -- update workers (no role, or another organisation) finds nothing.
  select w.id, w.status, w.start_date, w.department_id, w.line_manager_worker_id,
         w.line_manager_membership_id
  into v_worker
  from public.workers w
  where w.id = p_worker_id
    and w.organisation_id = p_organisation_id
  for update;
  if not found then
    raise exception 'That employee wasn''t found.' using errcode = 'P0002';
  end if;
  if v_worker.status <> 'active' then
    raise exception 'This employee has left, so their mapping can''t change.' using errcode = 'MLAS2';
  end if;

  -- Slice 12.0: with Projects off nobody sees or picks projects, so the person's own stay as they are
  -- (switching back on shows them again), except on a move to an office, which has none. With Clients
  -- and billing off, nobody newly goes to a client's site.
  if private.section_off(p_organisation_id, 'projects') then
    select coalesce(array_agg(distinct a.project_id), '{}') into v_projects
    from public.worker_assignments a
    where a.worker_id = p_worker_id and a.organisation_id = p_organisation_id
      and a.project_id is not null
      and (a.effective_to is null or a.effective_to > v_today)
      and not exists (
        select 1 from public.sites s
        where s.id = p_site_id and s.organisation_id = p_organisation_id and s.kind = 'office'
      );
  end if;
  if p_site_id is not null and private.section_off(p_organisation_id, 'billing')
    and exists (
      select 1 from public.sites s
      where s.id = p_site_id and s.organisation_id = p_organisation_id and s.kind <> 'office'
    )
    and not exists (
      select 1 from public.worker_assignments a
      where a.worker_id = p_worker_id and a.organisation_id = p_organisation_id
        and a.site_id = p_site_id and (a.effective_to is null or a.effective_to > v_today)
    ) then
    raise exception 'Clients and billing is switched off for your company, so choose one of your own branches or offices.'
      using errcode = 'MLAS4';
  end if;

  if p_site_id is not null and not exists (
    select 1 from public.sites s where s.id = p_site_id and s.organisation_id = p_organisation_id
  ) then
    raise exception 'That site wasn''t found.' using errcode = 'MLAS4';
  end if;
  if exists (
    select 1
    from unnest(v_projects) as x (id)
    where not private.section_off(p_organisation_id, 'projects') and not exists ( -- 12.0
      select 1 from public.projects p where p.id = x.id and p.organisation_id = p_organisation_id
    )
  ) then
    raise exception 'That project wasn''t found.' using errcode = 'MLAS5';
  end if;
  -- Slice 6.11: an office has no client, so no projects.
  if p_site_id is not null and cardinality(v_projects) > 0 and exists (
    select 1 from public.sites s
    where s.id = p_site_id and s.organisation_id = p_organisation_id and s.kind = 'office'
  ) then
    raise exception 'An office has no projects. Choose the office alone, or a client''s site for project work.'
      using errcode = 'MLHO5';
  end if;

  v_before := private.worker_mapping_snapshot(p_worker_id, v_today);

  -- Department and line manager: at once. The workers triggers check the line manager (a
  -- manager in this company, no loops) and the row audit keeps the before and after.
  v_department_changed := v_worker.department_id is distinct from p_department_id;
  v_line_manager_changed :=
    (v_worker.line_manager_worker_id, v_worker.line_manager_membership_id)
    is distinct from (p_line_manager_worker_id, p_line_manager_membership_id);
  if v_department_changed or v_line_manager_changed then
    update public.workers w
    set department_id = p_department_id,
        line_manager_worker_id = p_line_manager_worker_id,
        line_manager_membership_id = p_line_manager_membership_id
    where w.id = p_worker_id
      and w.organisation_id = p_organisation_id;
  end if;

  -- Site and projects: from the next shift, and not before the worker starts.
  v_from := greatest(v_today + 1, v_worker.start_date);

  for v_row in
    select a.id, a.site_id, a.project_id, a.effective_from
    from public.worker_assignments a
    where a.worker_id = p_worker_id
      and a.organisation_id = p_organisation_id
      and (a.effective_to is null or a.effective_to > v_today)
      and (a.site_id is not null or a.project_id is not null)
    order by a.effective_from, a.id
    for update
  loop
    if (v_row.site_id is null or v_row.site_id = p_site_id)
      and (v_row.project_id is null or v_row.project_id = any (v_projects)) then
      if v_row.site_id is not null then
        v_kept_sites := v_kept_sites || v_row.site_id;
      end if;
      if v_row.project_id is not null then
        v_kept_projects := v_kept_projects || v_row.project_id;
      end if;
    else
      v_assignments_changed := true;
      if v_row.effective_from <= v_from - 1 then
        update public.worker_assignments a
        set effective_to = v_from - 1
        where a.id = v_row.id;
      else
        delete from public.worker_assignments a where a.id = v_row.id;
      end if;
    end if;
  end loop;

  if p_site_id is not null and not (p_site_id = any (v_kept_sites)) then
    insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
    values (p_organisation_id, p_worker_id, p_site_id, v_from);
    v_assignments_changed := true;
    -- Slice 6.11: newly at an office from v_from, so off clients' shifts from then (money review
    -- round 2, M1-a: only when this save moves them onto the office, never on a later edit).
    if exists (
      select 1 from public.sites s
      where s.id = p_site_id and s.organisation_id = p_organisation_id and s.kind = 'office'
    ) then
      v_released := private.release_shifts_for_office(p_organisation_id, p_worker_id, v_from);
    end if;
  end if;

  insert into public.worker_assignments (organisation_id, worker_id, project_id, effective_from)
  select p_organisation_id, p_worker_id, x.id, v_from
  from unnest(v_projects) as x (id)
  where not (x.id = any (v_kept_projects))
  order by x.id;
  get diagnostics v_inserted = row_count;
  if v_inserted > 0 then
    v_assignments_changed := true;
  end if;

  return jsonb_build_object(
    'released_shifts', v_released,
    'changed', v_department_changed or v_line_manager_changed or v_assignments_changed,
    'department_changed', v_department_changed,
    'line_manager_changed', v_line_manager_changed,
    'assignments_changed', v_assignments_changed,
    'effective_from', v_from,
    'before', v_before,
    'after', private.worker_mapping_snapshot(p_worker_id, v_today)
  );
end;
$function$;

-- save_worker_mapping runs as the caller, so it may ask whether a part is off.
grant execute on function private.section_off(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 9. Metalira support (the admin portal)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.platform_admin_set_module(p_organisation_id uuid, p_module text, p_enabled boolean, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me uuid := private.platform_admin_assert('modules');
  v_reason text := private.platform_admin_clean_reason(p_reason);
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_on boolean;
  v_locked boolean;
  v_after public.organisations;
begin
  if p_module is null or p_module not in ('shifts', 'people', 'payroll', 'lira', 'billing', 'projects', 'revenue', 'costs', 'stores') -- 12.0: billing
    or p_enabled is null then
    raise exception 'Choose a module and add or remove.' using errcode = 'MLPAM';
  end if;
  if private.company_banned(p_organisation_id) then
    raise exception 'The company is banned.' using errcode = 'MLPAN';
  end if;
  v_on := case p_module
    when 'shifts' then v_org.shifts_enabled when 'people' then v_org.people_enabled
    when 'payroll' then v_org.payroll_enabled when 'lira' then v_org.lira_enabled
    when 'billing' then v_org.billing_enabled
    when 'projects' then v_org.projects_enabled when 'revenue' then v_org.revenue_enabled
    when 'costs' then v_org.costs_enabled else v_org.stores_enabled end;
  v_locked := p_module = any (v_org.modules_locked);

  if p_enabled then
    if (p_module = 'lira' and not v_locked) or (p_module <> 'lira' and v_on and not v_locked) then
      raise exception 'That module is already on (Lira: already available to the company''s owner).'
        using errcode = 'MLPAM';
    end if;
    if p_module in ('shifts', 'payroll') and not v_org.people_enabled then
      raise exception 'Shifts and Payroll need People: add People first.' using errcode = 'MLPAM';
    end if;
  else
    if not v_on and v_locked then
      raise exception 'That module is already removed.' using errcode = 'MLPAM';
    end if;
    if p_module = 'people' and (v_org.shifts_enabled or v_org.payroll_enabled) then
      raise exception 'Shifts and Payroll need People: remove them first.' using errcode = 'MLPAM';
    end if;
    if p_module = 'shifts' and v_org.shifts_enabled then
      perform private.assert_shifts_can_be_switched_off(p_organisation_id);
    end if;
    if p_module = 'billing' and v_org.billing_enabled then -- 12.0
      perform private.assert_billing_can_be_switched_off(p_organisation_id);
    end if;
  end if;

  update public.organisations o
  set shifts_enabled = case when p_module = 'shifts' then p_enabled else o.shifts_enabled end,
      people_enabled = case when p_module = 'people' then p_enabled else o.people_enabled end,
      payroll_enabled = case when p_module = 'payroll' then p_enabled else o.payroll_enabled end,
      lira_enabled = case when p_module = 'lira' and not p_enabled then false else o.lira_enabled end,
      billing_enabled = case when p_module = 'billing' then p_enabled else o.billing_enabled end,
      projects_enabled = case when p_module = 'projects' then p_enabled else o.projects_enabled end,
      revenue_enabled = case when p_module = 'revenue' then p_enabled else o.revenue_enabled end,
      costs_enabled = case when p_module = 'costs' then p_enabled else o.costs_enabled end,
      stores_enabled = case when p_module = 'stores' then p_enabled else o.stores_enabled end,
      modules_locked = case
        when p_enabled then array_remove(o.modules_locked, p_module)
        when p_module = any (o.modules_locked) then o.modules_locked
        else o.modules_locked || p_module
      end
  where o.id = p_organisation_id
  returning * into v_after;

  perform private.platform_admin_company_audit(p_organisation_id,
    case when p_enabled then 'metalira_support.module_added' else 'metalira_support.module_removed' end,
    jsonb_build_object('module', p_module, 'on', v_on, 'locked', v_locked),
    jsonb_build_object('module', p_module,
      'on', case when p_module = 'lira' then v_after.lira_enabled else p_enabled end,
      'locked', not p_enabled));
  perform private.platform_admin_log(
    case when p_enabled then 'company.module_added' else 'company.module_removed' end,
    null, v_org.name,
    jsonb_build_object('module', p_module, 'on', v_on, 'locked', v_locked),
    jsonb_build_object('module', p_module,
      'on', case when p_module = 'lira' then v_after.lira_enabled else p_enabled end,
      'locked', not p_enabled),
    v_reason, p_organisation_id);
  return jsonb_build_object('module', p_module, 'enabled', p_enabled,
    'modules_locked', to_jsonb(v_after.modules_locked));
end;
$function$;

CREATE OR REPLACE FUNCTION private.platform_admin_provision_company(p_name text, p_business_type text, p_owner_name text, p_owner_email text, p_trial_days integer DEFAULT NULL::integer, p_plan_code text DEFAULT NULL::text, p_cycle text DEFAULT NULL::text, p_committed_workers integer DEFAULT NULL::integer, p_modules text[] DEFAULT NULL::text[], p_test boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me uuid := private.platform_admin_assert('provision');
  v_name text := btrim(coalesce(p_name, ''));
  v_owner_name text := btrim(coalesce(p_owner_name, ''));
  v_email text;
  v_days integer := coalesce(p_trial_days, 30);
  v_modules text[];
  v_plan public.subscription_plans;
  v_org uuid;
  v_invite uuid;
  v_login uuid;
begin
  perform set_config('metalira.platform_support', 'on', true);
  perform pg_advisory_xact_lock(hashtextextended('platform_provision:' || v_me::text, 0));
  if (select count(*) from private.platform_company_provisions p
      where p.provisioned_by = v_me and p.created_at > now() - interval '24 hours') >= 20 then
    raise exception 'You set up 20 companies in the last 24 hours. Try again tomorrow.' using errcode = 'MLPAL';
  end if;
  if char_length(v_name) not between 1 and 200 or v_name ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v_name ~* '(://|www\.)' then
    raise exception 'Give the company''s name: plain text, 1 to 200 characters, no web address.'
      using errcode = 'MLPAS';
  end if;
  if p_business_type is null or p_business_type not in ('workforce', 'services') then
    raise exception 'Choose what the business does.' using errcode = 'MLPAS';
  end if;
  if char_length(v_owner_name) not between 1 and 120 or v_owner_name ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v_owner_name ~* '(://|www\.)' or private.has_personal_number(v_owner_name) then
    raise exception 'Give the owner''s name: plain text, 1 to 120 characters.' using errcode = 'MLPAS';
  end if;
  v_email := private.platform_admin_clean_email(p_owner_email);
  v_login := private.platform_admin_login_of(v_email);
  if v_email like '%.invalid' or (v_login is not null and private.platform_admin_is_worker_login(v_login)) then
    raise exception 'That address is a worker app login and can''t own a company.' using errcode = 'MLPA2';
  end if;
  if v_days not between 1 and 90 then
    raise exception 'A trial is 1 to 90 days.' using errcode = 'MLPAS';
  end if;
  if p_plan_code is not null then
    v_plan := private.subscription_plan_on(p_plan_code, private.subscription_today());
    if v_plan.id is null or p_cycle is null or p_cycle not in ('monthly', 'annual') then
      raise exception 'Choose one of the plans and monthly or annual billing.' using errcode = 'MLSUA';
    end if;
    if p_cycle = 'annual' and v_plan.includes_workers
      and (p_committed_workers is null or p_committed_workers not between 0 and 1000000) then
      raise exception 'Annual billing needs the number of workers committed to.' using errcode = 'MLSUA';
    end if;
    if p_cycle = 'monthly' and p_committed_workers is not null then
      raise exception 'Monthly billing counts active workers each month; no commitment.' using errcode = 'MLSUA';
    end if;
  elsif p_cycle is not null or p_committed_workers is not null then
    raise exception 'Choose a plan first.' using errcode = 'MLSUA';
  end if;
  v_modules := coalesce(p_modules, case when p_business_type = 'workforce'
    then array['shifts', 'people', 'payroll', 'billing', 'projects', 'revenue', 'costs', 'stores']
    else array['billing', 'projects', 'revenue', 'costs', 'stores'] end);
  if array_position(v_modules, null) is not null
    or not (v_modules <@ array['shifts', 'people', 'payroll', 'billing', 'projects', 'revenue', 'costs', 'stores']) then
    raise exception 'Choose modules from the list (Lira is turned on by the company''s owner).' using errcode = 'MLPAS';
  end if;
  if ('payroll' = any (v_modules) or 'shifts' = any (v_modules)) and not ('people' = any (v_modules)) then
    raise exception 'Shifts and Payroll need People.' using errcode = 'MLPAS';
  end if;

  insert into public.organisations (
    name, created_by, business_type, shifts_enabled, people_enabled, payroll_enabled,
    billing_enabled, projects_enabled, revenue_enabled, costs_enabled, stores_enabled
  ) values (
    v_name, null, p_business_type, 'shifts' = any (v_modules), 'people' = any (v_modules),
    'payroll' = any (v_modules), 'billing' = any (v_modules), 'projects' = any (v_modules), 'revenue' = any (v_modules),
    'costs' = any (v_modules), 'stores' = any (v_modules)
  )
  returning id into v_org;

  -- The trial 9.4's trigger started today, at the length asked; a plan given waits for its end.
  update public.company_subscriptions s
  set trial_ends_on = s.trial_started_on + v_days,
      chosen_plan_code = p_plan_code,
      chosen_cycle = case when p_plan_code is not null then p_cycle end,
      chosen_committed_workers = case
        when p_plan_code is not null and p_cycle = 'annual'
          then case when v_plan.includes_workers then p_committed_workers else 0 end
      end,
      chosen_at = case when p_plan_code is not null then now() end,
      chosen_by = null,
      updated_at = now()
  where s.organisation_id = v_org;

  if coalesce(p_test, false) then
    insert into private.platform_company_labels (subject_organisation_id, kind, added_by)
    values (v_org, 'test', v_me);
  end if;

  insert into public.membership_invites (organisation_id, email, role, token_hash, created_by, provisioned)
  values (v_org, v_email, 'owner',
    encode(extensions.digest(extensions.gen_random_bytes(32), 'sha256'), 'hex'), null, true)
  returning id into v_invite;

  insert into private.platform_company_provisions (
    subject_organisation_id, provisioned_by, owner_email, owner_name, trial_days, plan_code, cycle,
    test_account
  ) values (v_org, v_me, v_email, v_owner_name, v_days, p_plan_code, p_cycle, coalesce(p_test, false));

  perform private.platform_admin_company_audit(v_org, 'metalira_support.company_provisioned', null,
    jsonb_build_object('business_type', p_business_type, 'modules', to_jsonb(v_modules),
      'trial_days', v_days, 'plan_code', p_plan_code, 'cycle', p_cycle));
  perform private.platform_admin_log('company.provisioned', v_login, v_email, null,
    jsonb_build_object('name', v_name, 'business_type', p_business_type, 'modules', to_jsonb(v_modules),
      'trial_days', v_days, 'plan_code', p_plan_code, 'cycle', p_cycle,
      'test', coalesce(p_test, false), 'invite_id', v_invite),
    null, v_org);
  return jsonb_build_object('organisation_id', v_org, 'invite_id', v_invite);
end;
$function$;

CREATE OR REPLACE FUNCTION private.platform_admin_customer(p_organisation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := private.subscription_today();
  v_org public.organisations;
  v_billing boolean;
  v_sub jsonb;
  v_owners jsonb;
  v_counts jsonb;
  v_runs jsonb;
  v_invoices jsonb;
  v_sub_invoices jsonb;
  v_credit_notes jsonb;
  v_closure jsonb;
  v_lira jsonb;
  v_ap3 jsonb;
begin
  perform private.platform_admin_assert('read');
  select o.* into v_org from private.platform_admin_companies_all() o where o.id = p_organisation_id;
  if not found then
    raise exception 'No such company.' using errcode = 'MLPAI';
  end if;
  perform private.platform_admin_assert_outside(p_organisation_id);
  v_billing := private.platform_admin_has('billing');

  select jsonb_build_object(
    'status', s.status, 'status_since', s.status_since, 'plan_code', s.plan_code, 'cycle', s.cycle,
    'committed_workers', s.committed_workers, 'chosen_plan_code', s.chosen_plan_code,
    'chosen_cycle', s.chosen_cycle, 'trial_started_on', s.trial_started_on,
    'trial_ends_on', s.trial_ends_on, 'trial_extended', s.trial_extended_at is not null,
    'period_start', s.period_start, 'period_end', s.period_end,
    'annual_start', s.annual_start, 'annual_end', s.annual_end,
    'discount_bps', case when v_billing then s.discount_bps end
  ) into v_sub
  from public.company_subscriptions s where s.organisation_id = p_organisation_id;

  -- The owners' names and emails, for contact (owner decision, 13 Dec 2026).
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      'email', lower(u.email::text),
      'since', m.created_at
    ) order by m.created_at), '[]'::jsonb)
  into v_owners
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.organisation_id = p_organisation_id and 'owner'::public.membership_role = any (m.packs);

  select jsonb_build_object(
    'active_workers', (select count(*) from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'active'),
    'ended_workers', (select count(*) from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'ended'),
    'managers', mg.managers,
    'managers_signed_in_7', mg.signed_7,
    'managers_signed_in_30', mg.signed_30,
    'last_sign_in_at', mg.last_sign_in,
    'sites', (select count(*) from public.sites st where st.organisation_id = p_organisation_id),
    'clock_ins_7', (select count(*) from public.punches p
      where p.organisation_id = p_organisation_id and p.kind = 'in'
        and p.recorded_at >= now() - interval '7 days'),
    'last_clock_in_at', (select max(p.recorded_at) from public.punches p
      where p.organisation_id = p_organisation_id and p.kind = 'in'),
    'last_manager_action_at', (select max(a.at) from public.audit_log a
      where a.organisation_id = p_organisation_id and a.actor_id in (
        select m.user_id from public.memberships m
        where m.organisation_id = p_organisation_id and m.role <> 'worker'
          and not (m.packs && array['worker', 'client_approver']::public.membership_role[])))
  ) into v_counts
  from (
    select count(*) as managers,
      count(*) filter (where u.last_sign_in_at >= now() - interval '7 days') as signed_7,
      count(*) filter (where u.last_sign_in_at >= now() - interval '30 days') as signed_30,
      max(u.last_sign_in_at) as last_sign_in
    from public.memberships m
    left join auth.users u on u.id = m.user_id
    where m.organisation_id = p_organisation_id and m.role <> 'worker'
      and not (m.packs && array['worker', 'client_approver']::public.membership_role[])
  ) mg;

  select coalesce(jsonb_object_agg(r.status, r.n), '{}'::jsonb) into v_runs
  from (
    select pr.status, count(*) as n from public.payroll_runs pr
    where pr.organisation_id = p_organisation_id and pr.discarded_at is null
    group by pr.status
  ) r;

  select coalesce(jsonb_object_agg(r.lifecycle, r.n), '{}'::jsonb) into v_invoices
  from (
    select i.lifecycle, count(*) as n from public.invoices i
    where i.organisation_id = p_organisation_id
    group by i.lifecycle
  ) r;

  select coalesce(jsonb_agg(jsonb_build_object(
      'number', i.number, 'kind', i.kind, 'plan_code', i.plan_code, 'cycle', i.cycle,
      'period_start', i.period_start, 'period_end', i.period_end,
      'issue_date', i.issue_date, 'due_date', i.due_date, 'provider_env', i.provider_env,
      'credited', i.credited,
      'paid_on', (select (p.paid_at at time zone 'Africa/Lagos')::date
        from public.subscription_payments p where p.invoice_id = i.id),
      'receipt_number', (select p.receipt_number
        from public.subscription_payments p where p.invoice_id = i.id),
      'net_kobo', case when v_billing then private.platform_admin_kobo(i.net_kobo) end,
      'vat_kobo', case when v_billing then private.platform_admin_kobo(i.vat_kobo) end,
      'total_kobo', case when v_billing then private.platform_admin_kobo(i.total_kobo) end
    ) order by i.issue_date desc, i.number desc), '[]'::jsonb)
  into v_sub_invoices
  from (
    select * from public.subscription_invoices i
    where i.organisation_id = p_organisation_id
    order by i.issue_date desc, i.number desc
    limit 24
  ) i;

  select coalesce(jsonb_agg(jsonb_build_object(
      'number', c.number,
      'invoice_number', (select i.number from public.subscription_invoices i where i.id = c.invoice_id),
      'issue_date', c.issue_date, 'refund_due', c.refund_due,
      'total_kobo', case when v_billing then private.platform_admin_kobo(c.total_kobo) end
    ) order by c.issue_date desc), '[]'::jsonb)
  into v_credit_notes
  from public.subscription_credit_notes c
  where c.organisation_id = p_organisation_id;

  select jsonb_build_object(
    'closed_on', c.closed_on, 'deletion_due_on', c.deletion_due_on, 'reason', c.reason
  ) into v_closure
  from public.company_closures c
  where c.organisation_id = p_organisation_id and c.cancelled_at is null;

  select jsonb_build_object(
    'this_month', count(*) filter (
      where q.created_at >= (date_trunc('month', v_today)::timestamp at time zone 'Africa/Lagos')),
    'last_30_days', count(*) filter (where q.created_at >= now() - interval '30 days')
  ) into v_lira
  from public.lira_usage q
  where q.organisation_id = p_organisation_id and q.created_at >= now() - interval '62 days';

  v_ap3 := private.platform_admin_customer_actions_state(p_organisation_id, v_billing);

  perform private.platform_admin_log(
    'customer.viewed', null, v_org.name, null, null, null, p_organisation_id
  );

  return jsonb_build_object(
    'organisation_id', v_org.id,
    'name', v_org.name,
    'business_type', v_org.business_type,
    'industry', v_org.industry,
    'head_office_state', v_org.head_office_state,
    'created_at', v_org.created_at,
    'setup_completed_at', v_org.setup_completed_at,
    'expected_workers', v_org.expected_workers,
    'modules', jsonb_build_object(
      'shifts', v_org.shifts_enabled, 'people', v_org.people_enabled,
      'payroll', v_org.payroll_enabled, 'lira', v_org.lira_enabled,
      'billing', v_org.billing_enabled, -- 12.0
      'projects', v_org.projects_enabled, 'revenue', v_org.revenue_enabled,
      'costs', v_org.costs_enabled, 'stores', v_org.stores_enabled
    ),
    'modules_locked', to_jsonb(v_org.modules_locked),
    'subscription', v_sub,
    'owners', v_owners,
    'counts', v_counts,
    'payroll_runs', v_runs,
    'client_invoices', v_invoices,
    'subscription_invoices', v_sub_invoices,
    'subscription_credit_notes', v_credit_notes,
    'closure', v_closure,
    'lira', v_lira,
    'amounts_shown', v_billing,
    'today', v_today
  ) || v_ap3;
end;
$function$;

-- Editing a client's project while Clients and billing is off keeps its contract and site.
CREATE OR REPLACE FUNCTION private.save_project(p_organisation_id uuid, p_project_id uuid DEFAULT NULL::uuid, p_name text DEFAULT NULL::text, p_project_type text DEFAULT NULL::text, p_kind text DEFAULT NULL::text, p_client_id uuid DEFAULT NULL::uuid, p_contract_id uuid DEFAULT NULL::uuid, p_site_id uuid DEFAULT NULL::uuid, p_manager_membership_id uuid DEFAULT NULL::uuid, p_description text DEFAULT NULL::text, p_start_date date DEFAULT NULL::date, p_target_date date DEFAULT NULL::date, p_status text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
  v_project public.projects%rowtype;
  v_name text;
  v_description text;
  v_type text;
  v_client uuid;
  v_kind text;
  v_status text;
  v_manager uuid;
  v_id uuid;
  v_keep boolean := false; -- 12.0
begin
  perform private.assert_project_runner(p_organisation_id, v_uid);

  if p_project_id is not null then
    select p.* into v_project
    from public.projects p
    where p.organisation_id = p_organisation_id and p.id = p_project_id
    for update;
    if v_project.id is null then
      raise exception 'That project wasn''t found.' using errcode = 'P0002';
    end if;
    if (p_project_type is not null and p_project_type is distinct from v_project.project_type)
      or (p_client_id is not null and p_client_id is distinct from v_project.client_id) then
      raise exception 'A project''s client and type never change. Start a new project instead.'
        using errcode = 'MLPJ1';
    end if;
    v_type := v_project.project_type;
    v_client := v_project.client_id;
    -- 12.0: while Clients and billing is off nobody sees the project's contract or site, so an edit
    -- keeps both as they were.
    v_keep := v_client is not null and private.section_off(p_organisation_id, 'billing');
    if v_keep then
      p_contract_id := null;
      p_site_id := null;
    end if;
  else
    if p_name is null then
      raise exception 'Name the project.' using errcode = '22023';
    end if;
    if p_project_type is null or p_project_type not in ('client', 'internal') then
      raise exception 'Choose a client project or an internal one.' using errcode = '22023';
    end if;
    v_type := p_project_type;
    v_client := p_client_id;
    if v_type = 'client' then
      if v_client is null or not exists (
        select 1 from public.clients c
        where c.organisation_id = p_organisation_id and c.id = v_client and c.status = 'active'
      ) then
        raise exception 'Choose one of your clients.' using errcode = 'MLPJ2';
      end if;
    elsif v_client is not null then
      raise exception 'An internal project has no client.' using errcode = 'MLPJ2';
    end if;
  end if;

  if p_name is not null then
    v_name := private.cost_plain_text(p_name, 2, 120,
      'Name the project in 2 to 120 characters of plain text, without web addresses or personal numbers.');
  else
    v_name := v_project.name;
  end if;
  if nullif(btrim(coalesce(p_description, '')), '') is null then
    v_description := null;
  else
    v_description := private.cost_plain_text(p_description, 1, 1000,
      'Describe the project in up to 1,000 characters of plain text, without web addresses or personal numbers.');
  end if;

  v_kind := coalesce(p_kind, v_project.kind, 'physical');
  if v_kind not in ('physical', 'digital') then
    raise exception 'Choose physical or digital.' using errcode = '22023';
  end if;
  v_status := coalesce(p_status, v_project.status, 'planning');
  if v_status not in ('planning', 'active', 'on_hold', 'done', 'cancelled') then
    raise exception 'Choose planning, active, on hold, done or cancelled.' using errcode = 'MLPJ6';
  end if;

  if p_contract_id is not null and (v_client is null or not exists (
    select 1 from public.contracts c
    where c.organisation_id = p_organisation_id and c.id = p_contract_id
      and c.client_id = v_client
  )) then
    raise exception 'Choose one of the project''s client''s contracts.' using errcode = 'MLPJ2';
  end if;
  if p_site_id is not null then
    if v_kind = 'digital' then
      raise exception 'A digital project has no site. Choose physical to give it one.'
        using errcode = 'MLPJ3';
    end if;
    if not exists (
      select 1 from public.sites s
      where s.organisation_id = p_organisation_id and s.id = p_site_id
        and s.status = 'active' and not s.is_placeholder
        and ((v_client is not null and s.kind = 'client' and s.client_id = v_client)
          or (v_client is null and s.kind = 'office'))
    ) then
      raise exception '%', case when v_client is null
        then 'An internal project''s site is one of your offices in use.'
        else 'Choose one of the project''s client''s sites in use.' end
        using errcode = 'MLPJ3';
    end if;
  end if;

  if p_start_date is not null and p_start_date not between date '2000-01-01' and date '2100-12-31'
    or p_target_date is not null and p_target_date not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'Use dates from 2000 to 2100.' using errcode = 'MLPJ6';
  end if;
  if p_start_date is not null and p_target_date is not null and p_target_date < p_start_date then
    raise exception 'The target date is on or after the start date.' using errcode = 'MLPJ6';
  end if;

  if p_manager_membership_id is not null then
    v_manager := p_manager_membership_id;
  elsif p_project_id is not null then
    v_manager := v_project.manager_membership_id;
  else
    select m.id into v_manager
    from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid;
  end if;
  if v_manager is not null and (p_project_id is null
      or v_manager is distinct from v_project.manager_membership_id)
    and not private.project_manager_ok(p_organisation_id, v_manager) then
    raise exception 'The project manager is someone in your company who runs projects.'
      using errcode = 'MLPJ4';
  end if;

  begin
    if p_project_id is null then
      insert into public.projects (
        organisation_id, client_id, name, project_type, kind, contract_id, site_id,
        manager_membership_id, description, start_date, target_date, status
      ) values (
        p_organisation_id, v_client, v_name, v_type, v_kind, p_contract_id, p_site_id,
        v_manager, v_description, p_start_date, p_target_date, v_status
      )
      returning id into v_id;
    else
      update public.projects p
      set name = v_name,
          kind = v_kind,
          contract_id = case when v_keep then p.contract_id else p_contract_id end,
          site_id = case when v_keep and v_kind = 'physical' then p.site_id else p_site_id end,
          manager_membership_id = v_manager,
          description = v_description,
          start_date = p_start_date,
          target_date = p_target_date,
          status = v_status
      where p.organisation_id = p_organisation_id and p.id = p_project_id
      returning p.id into v_id;
    end if;
  exception when unique_violation then
    raise exception '%', case when v_client is null
      then 'An internal project already has that name.'
      else 'That client already has a project with that name.' end
      using errcode = 'MLPJ7';
  end;
  return jsonb_build_object('id', v_id);
end;
$function$;
