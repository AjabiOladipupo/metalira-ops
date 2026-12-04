-- Slice AC.2: the small-business VAT test of the Nigeria Tax Act 2025 (docs/RULES_NIGERIA.md
-- "Accountant's follow-up answers (4 Dec 2026)", answer 1; docs/PHASE_6.md "AC.2"; CLAUDE.md
-- rules 1, 2, 4 and 5). Every function here is new; no migration in production is edited.
--
-- 1. small_business_declarations: a company that isn't VAT registered records, as insert-only
--    dated rows (who, when, the three answers), whether it meets each condition of the exemption:
--    annual gross turnover of N100m or less, total fixed assets of N250m or less, and no
--    professional services. Written only by record_small_business_declaration (owner, super
--    admin, Finance; the Settings area; refused while the company is VAT registered, MLSB1).
--    Never updated or deleted (MLSB2). RLS: owner, admin, Finance and the operations manager read
--    (super admins hold the admin and finance packs), because invoice drafts read it for their
--    hash; CR.4 area rows (written from Settings, read from Settings and Invoices).
-- 2. invoices.small_business_footer: what a not_registered invoice prints, kept on the invoice.
--    Set while the invoice is a draft and at posting (trigger invoices_small_business_copy, after
--    invoices_guard, which refuses any change to a posted or discarded invoice first):
--    'VAT Exempt – Small Business (NTA 2025)' when the treatment is not_registered and the
--    declaration in force on the issue date (the latest made on or before it in the company's
--    time zone; today while a draft has none) says yes to all three, else '' (prints nothing).
--    At posting it takes the declaration lock and refuses (MLIN9) a footer that isn't the
--    draft's (review L1). Null only on
--    invoices that were never written after this migration: the posted ones print the 1 Dec 2026
--    footer they were posted with (src/lib/billing/vat.ts printedSmallBusinessFooter), so no
--    posted invoice changes and none is touched here.
-- 3. small_business_turnover: what the company invoiced by day (before VAT, net of credit notes,
--    posted documents only) between two dates at most 400 days apart, for the "above the N100m
--    small-business limit" warning on Settings > Billing and the invoice draft. Owner, admin,
--    Finance and the operations manager (as the invoice list), with Settings or Invoices shown.
--    Sums are text (bigint kobo); the app adds them up.
--
-- Refusals (SQLSTATE), mapped in src/server/business/invoicing/billing-settings.ts:
--   MLSB1 the company is VAT registered today      MLSB2 a declaration is kept as written
--   42501 the wrong role; MLAR1 a part of the app the role hides; 22023 an invalid input

-- ---------------------------------------------------------------------------
-- 1. small_business_declarations
-- ---------------------------------------------------------------------------

create table public.small_business_declarations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- The order the declarations were made in; the latest made on or before a day counts on it.
  seq bigint generated always as identity,
  -- Annual gross turnover of N100m or less.
  turnover_within_limit boolean not null,
  -- Total fixed assets of N250m or less.
  fixed_assets_within_limit boolean not null,
  -- Provides no professional services (professional service providers are never exempt).
  no_professional_services boolean not null,
  declared_by uuid not null,
  declared_at timestamptz not null default now(),
  constraint small_business_declarations_organisation_id_id_key unique (organisation_id, id),
  constraint small_business_declarations_seq_key unique (seq)
);

create index small_business_declarations_latest_idx
  on public.small_business_declarations (organisation_id, seq desc);

comment on table public.small_business_declarations is
  'A company''s declaration that it meets (or not) each condition of the NTA 2025 small-business VAT exemption: turnover N100m or less, fixed assets N250m or less, no professional services (slice AC.2). Insert-only dated rows; on a day, the latest made on or before it (company time zone) counts. A not_registered invoice prints "VAT Exempt – Small Business (NTA 2025)" only when the one in force on its issue date says yes to all three.';

create function private.small_business_declarations_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'A small-business declaration is kept as written. Record a new one instead.'
    using errcode = 'MLSB2';
end;
$$;

revoke all on function private.small_business_declarations_guard() from public, anon, authenticated;

create trigger small_business_declarations_guard
  before update or delete on public.small_business_declarations
  for each row execute function private.small_business_declarations_guard();
create trigger small_business_declarations_no_truncate
  before truncate on public.small_business_declarations
  for each statement execute function private.small_business_declarations_guard();
alter table public.small_business_declarations
  enable always trigger small_business_declarations_guard;
alter table public.small_business_declarations
  enable always trigger small_business_declarations_no_truncate;

create trigger small_business_declarations_audit
  after insert on public.small_business_declarations
  for each row execute function private.audit_row_change();

alter table public.small_business_declarations enable row level security;

create policy small_business_declarations_select on public.small_business_declarations
  for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));

revoke all on table public.small_business_declarations from anon, authenticated, service_role;
grant select on table public.small_business_declarations to authenticated, service_role;

-- Areas (CR.4): written from Settings > Billing, read there and by invoice drafts.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, split) values
  ('small_business_declarations', '{settings,invoices}', '{settings}', null, null);

create trigger small_business_declarations_area_ins
  after insert on public.small_business_declarations referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger small_business_declarations_area_upd
  after update on public.small_business_declarations
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger small_business_declarations_area_del
  after delete on public.small_business_declarations referencing old table as old_rows
  for each statement execute function private.area_write_guard();
alter table public.small_business_declarations
  enable always trigger small_business_declarations_area_ins;
alter table public.small_business_declarations
  enable always trigger small_business_declarations_area_upd;
alter table public.small_business_declarations
  enable always trigger small_business_declarations_area_del;

create policy small_business_declarations_area on public.small_business_declarations
  as restrictive for select to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['settings', 'invoices'])
  ));

-- Whether the declaration in force on p_on says yes to all three conditions (false with none):
-- the latest one made on or before that day in the company's time zone (review L4).
create function private.small_business_declared(p_organisation_id uuid, p_on date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select d.turnover_within_limit and d.fixed_assets_within_limit and d.no_professional_services
    from public.small_business_declarations d
    where d.organisation_id = p_organisation_id
      and (d.declared_at at time zone coalesce(
        (select o.timezone from public.organisations o where o.id = p_organisation_id),
        'Africa/Lagos'))::date <= p_on
    order by d.seq desc
    limit 1
  ), false)
$$;

revoke all on function private.small_business_declared(uuid, date) from public, anon, authenticated;

-- The declaration in force on p_on (the latest made on or before that day in the company's time
-- zone), as the signed-in member reads it under RLS: what an invoice draft's hash pins, so the
-- app and the posting trigger use the same row (review L4).
create function public.small_business_declaration_on(p_organisation_id uuid, p_on date)
returns setof public.small_business_declarations
language sql
stable
security invoker
set search_path = ''
as $$
  select d.*
  from public.small_business_declarations d
  where d.organisation_id = p_organisation_id
    and (d.declared_at at time zone coalesce(
      (select o.timezone from public.organisations o where o.id = p_organisation_id),
      'Africa/Lagos'))::date <= p_on
  order by d.seq desc
  limit 1
$$;

revoke all on function public.small_business_declaration_on(uuid, date) from public, anon;
grant execute on function public.small_business_declaration_on(uuid, date) to authenticated;

-- Records a declaration: the three answers as ticked (an unticked box is a no). Owner, super
-- admin or Finance, with Settings shown; only while the company isn't VAT registered today.
create function private.record_small_business_declaration(
  p_organisation_id uuid,
  p_turnover_within_limit boolean,
  p_fixed_assets_within_limit boolean,
  p_no_professional_services boolean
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
  v_row public.small_business_declarations%rowtype;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
    raise exception 'Your role can''t record the small-business declaration.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_turnover_within_limit is null or p_fixed_assets_within_limit is null
    or p_no_professional_services is null then
    raise exception 'Answer each of the three conditions.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('small_business:' || p_organisation_id::text, 0));
  select o.* into v_org from public.organisations o where o.id = p_organisation_id;
  if v_org.id is null then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;
  if v_org.vat_registered
    and (v_org.vat_registered_from is null
      or v_org.vat_registered_from <= private.org_today(p_organisation_id)) then
    raise exception 'Your company is VAT registered, so its invoices charge VAT. The small-business declaration is only for a company that isn''t.'
      using errcode = 'MLSB1';
  end if;
  insert into public.small_business_declarations (
    organisation_id, turnover_within_limit, fixed_assets_within_limit, no_professional_services,
    declared_by
  )
  values (
    p_organisation_id, p_turnover_within_limit, p_fixed_assets_within_limit,
    p_no_professional_services, v_uid
  )
  returning * into v_row;
  return jsonb_build_object(
    'id', v_row.id,
    'declared_at', v_row.declared_at,
    'qualifies', v_row.turnover_within_limit and v_row.fixed_assets_within_limit
      and v_row.no_professional_services
  );
end;
$$;

revoke all on function private.record_small_business_declaration(uuid, boolean, boolean, boolean)
  from public, anon;
grant execute on function private.record_small_business_declaration(uuid, boolean, boolean, boolean)
  to authenticated;

create function public.record_small_business_declaration(
  p_organisation_id uuid,
  p_turnover_within_limit boolean,
  p_fixed_assets_within_limit boolean,
  p_no_professional_services boolean
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_small_business_declaration(p_organisation_id, p_turnover_within_limit,
    p_fixed_assets_within_limit, p_no_professional_services)
$$;

revoke all on function public.record_small_business_declaration(uuid, boolean, boolean, boolean)
  from public, anon;
grant execute on function public.record_small_business_declaration(uuid, boolean, boolean, boolean)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 2. invoices.small_business_footer
-- ---------------------------------------------------------------------------

alter table public.invoices
  add column small_business_footer text
    constraint invoices_small_business_footer_value check (
      small_business_footer is null
      or small_business_footer = ''
      or (small_business_footer = 'VAT Exempt – Small Business (NTA 2025)'
        and vat_treatment = 'not_registered')
    );

comment on column public.invoices.small_business_footer is
  'The small-business footer a not_registered invoice prints (slice AC.2): set while a draft and at posting from the small_business_declarations row in force on the issue date; '''' prints nothing. Null only on invoices last written before AC.2: a posted one prints the 1 Dec 2026 footer it was posted with. A posted invoice keeps what it printed.';

-- BEFORE INSERT OR UPDATE on invoices, after invoices_guard (trigger names fire in order), which
-- refuses any change to a posted or discarded invoice first: a draft and a draft being posted
-- take the footer from the declaration in force on the issue date (today in the company's time
-- zone while a draft has none; review L4). At posting it takes the declaration lock, so no
-- declaration lands between this read and the commit, and refuses (MLIN9, "refresh it") when the
-- footer is not the one the draft carried (review L1).
create function private.invoices_small_business_copy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_footer text;
begin
  if new.lifecycle = 'discarded' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.lifecycle = 'draft' and new.lifecycle = 'posted' then
    perform pg_advisory_xact_lock(
      hashtextextended('small_business:' || new.organisation_id::text, 0));
  end if;
  v_footer := case
    when new.vat_treatment = 'not_registered'
      and private.small_business_declared(new.organisation_id,
        coalesce(new.issue_date, private.org_today(new.organisation_id)))
      then 'VAT Exempt – Small Business (NTA 2025)'
    else ''
  end;
  if tg_op = 'UPDATE' and old.lifecycle = 'draft' and new.lifecycle = 'posted'
    and v_footer is distinct from coalesce(old.small_business_footer, '') then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;
  new.small_business_footer := v_footer;
  return new;
end;
$$;

revoke all on function private.invoices_small_business_copy() from public, anon, authenticated;

create trigger invoices_small_business_copy before insert or update on public.invoices
  for each row execute function private.invoices_small_business_copy();
alter table public.invoices enable always trigger invoices_small_business_copy;

-- ---------------------------------------------------------------------------
-- 3. small_business_turnover
-- ---------------------------------------------------------------------------

-- Net invoiced before VAT by issue day: posted invoices' subtotals plus credit notes' (negative)
-- subtotals, from p_from to p_to inclusive (at most 400 days). Kobo as text.
create function private.small_business_turnover(
  p_organisation_id uuid,
  p_from date,
  p_to date
)
returns table (day date, net_kobo text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id,
      array['owner', 'super_admin', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t read what the company invoiced.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['settings', 'invoices']);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Choose dates at most 400 days apart.' using errcode = '22023';
  end if;
  -- A role that can't read credit notes (only owner, admin and Finance do) gets one total for the
  -- window, dated its last day, never the credit notes by day (review L2).
  if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'admin', 'finance']) then
    return query
    select p_to, coalesce(sum(x.kobo), 0)::text
    from (
      select i.subtotal_kobo::numeric as kobo
      from public.invoices i
      where i.organisation_id = p_organisation_id
        and i.lifecycle = 'posted'
        and i.issue_date between p_from and p_to
      union all
      select c.subtotal_kobo::numeric
      from public.credit_notes c
      where c.organisation_id = p_organisation_id
        and c.issue_date between p_from and p_to
    ) x;
    return;
  end if;
  return query
  select x.day, sum(x.kobo)::text
  from (
    select i.issue_date as day, i.subtotal_kobo::numeric as kobo
    from public.invoices i
    where i.organisation_id = p_organisation_id
      and i.lifecycle = 'posted'
      and i.issue_date between p_from and p_to
    union all
    select c.issue_date, c.subtotal_kobo::numeric
    from public.credit_notes c
    where c.organisation_id = p_organisation_id
      and c.issue_date between p_from and p_to
  ) x
  group by x.day
  order by x.day;
end;
$$;

revoke all on function private.small_business_turnover(uuid, date, date) from public, anon;
grant execute on function private.small_business_turnover(uuid, date, date) to authenticated;

create function public.small_business_turnover(
  p_organisation_id uuid,
  p_from date,
  p_to date
)
returns table (day date, net_kobo text)
language sql
stable
security invoker
set search_path = ''
as $$
  select t.day, t.net_kobo from private.small_business_turnover(p_organisation_id, p_from, p_to) t
$$;

revoke all on function public.small_business_turnover(uuid, date, date) from public, anon;
grant execute on function public.small_business_turnover(uuid, date, date) to authenticated;
