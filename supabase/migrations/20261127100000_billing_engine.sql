-- Slice 6.0: billing engine foundations, VAT rates and numbering (docs/PHASE_6.md 6.0, with the
-- accountant's answers of 1 Dec 2026; docs/RULES_NIGERIA.md "Invoicing", "WHT and VAT
-- withholding" and "Accountant's answers on VAT, WHT and records").
--
-- 1. `organisations.vat_registered_from`: the date a VAT-registered company registered. A company
--    that isn't registered on an invoice's issue date issues it with no VAT line and the
--    small-business footer (src/lib/billing/vat.ts). Set from Settings > Company with "VAT
--    registered". `invoice_number_start` can't change once an invoice number has been given
--    (private.organisations_invoice_start_guard, MLIN3): the sequence has no gaps.
-- 2. `contracts.vat_treatment` and `contracts.vat_reference`: standard 7.5% (the default), exempt
--    (a diplomatic mission) or zero-rated (a humanitarian project), the last two with a
--    reference. Set only by public.set_contract_vat_treatment (owner, admin, finance; any status
--    but ended), audited. `contracts.vat_applies` stays as the contract form writes it; the engine
--    reads it only for a standard contract of a registered company (`not_charged`, warned on the
--    draft in 6.2).
-- 3. `rate_card_lines.service_type` takes 'recruitment_fee' (WHT 5%) and 'reimbursed_cost' (WHT 0%),
--    and private.default_wht_rate_bps gives those defaults (the accountant).
-- 4. `vat_rates`: dated versions of the VAT rate per company (rule 3), no overlaps (GiST), never
--    updated except to close one when the next is added, never deleted except a scheduled version
--    being replaced; ENABLE ALWAYS guards and a truncate guard, so the secret key and the
--    database owner are held too. The first version (750 bps from 1 Jan 2026, "RULES_NIGERIA.md")
--    is copied on first use (ensure_vat_rate). add_vat_rate_version (owner, finance) adds one from
--    tomorrow with a reason, with a dry run for the preview. vat_rate_on reads the version in force
--    on a date (owner, admin, finance, ops_manager, or the secret key).
-- 5. `billing_sequences`: one row per company and kind (invoice, credit_note, receipt) with the
--    next value, written only by private.next_billing_number inside later slices' posting
--    functions (the row is locked by the update, so a rolled-back posting gives its number back
--    and nothing is skipped or used twice). No write grant for anyone; ENABLE ALWAYS guard: the
--    value only ever moves up by one, rows are never deleted.
-- 6. `billing_settings`: one row per company: the accountant's confirmation (recorded once by the
--    owner), the reminder policy (on by default; 3 days before due, days 1, 7, 14 and 30 after,
--    then every 30 days, at most 6), and the credit-note second-person threshold (null: open
--    question 16's default, none).
--
-- Reads: owner, admin and finance read vat_rates, billing_sequences and billing_settings; ops
-- managers, hr, line managers and workers read none of them.
--
-- Refusals: MLIN1 a VAT version's start date; MLIN2 a VAT version changed; MLIN3 numbering;
-- MLIN4 a contract's VAT treatment; MLIN5 the accountant's confirmation; MLIN6 reminder policy;
-- 42501 a role that can't.

-- ---------------------------------------------------------------------------
-- 1. organisations
-- ---------------------------------------------------------------------------

alter table public.organisations
  add column vat_registered_from date
    constraint organisations_vat_registered_from_range
      check (vat_registered_from between '2000-01-01' and '2100-12-31');

alter table public.organisations
  add constraint organisations_vat_registered_from_needs_registration
    check (vat_registered or vat_registered_from is null);

comment on column public.organisations.vat_registered_from is
  'The date the company registered for VAT (slice 6.0). Null when not registered, or registered with no date recorded (treated as always). An invoice issued before it has no VAT line and carries the small-business footer.';

-- Owners and admins update it with the other invoice settings (organisations_update policy).
grant update (vat_registered_from) on table public.organisations to authenticated;

-- BEFORE UPDATE: a company that isn't VAT registered has no registration date, so turning the
-- registration off clears it (the settings form leaves the date out when "Not registered").
create function private.organisations_vat_registration()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not new.vat_registered then
    new.vat_registered_from := null;
  end if;
  return new;
end;
$$;

revoke all on function private.organisations_vat_registration() from public, anon, authenticated;

create trigger organisations_vat_registration
  before update of vat_registered, vat_registered_from on public.organisations
  for each row execute function private.organisations_vat_registration();

-- ---------------------------------------------------------------------------
-- 2. contracts: VAT treatment
-- ---------------------------------------------------------------------------

alter table public.contracts
  add column vat_treatment text not null default 'standard'
    constraint contracts_vat_treatment_value
      check (vat_treatment in ('standard', 'exempt', 'zero_rated')),
  add column vat_reference text
    constraint contracts_vat_reference_text check (
      vat_reference = btrim(vat_reference)
      and char_length(vat_reference) between 1 and 100
      and vat_reference !~ '[\x01-\x1f\x7f-\x9f<>]'
      and vat_reference !~* '(://|www\.)'
    );

alter table public.contracts
  add constraint contracts_vat_reference_needed
    check ((vat_treatment = 'standard') = (vat_reference is null));

comment on column public.contracts.vat_treatment is
  'standard (7.5%), exempt (diplomatic mission) or zero_rated (humanitarian project), slice 6.0. Set only by set_contract_vat_treatment. An invoice of a company not VAT registered on its issue date has no VAT whatever this says.';
comment on column public.contracts.vat_reference is
  'The mission''s ID reference (exempt) or the NRS or donor exemption reference (zero_rated), printed on the invoice. Null for standard.';
comment on column public.contracts.vat_applies is
  'Whether invoices on this contract carry VAT. Defaults to organisations.vat_registered. From slice 6.0 VAT follows the company''s registration on the issue date and vat_treatment; this only stops VAT on a standard contract (shown as not charged, warned on drafts).';

-- ---------------------------------------------------------------------------
-- 3. rate_card_lines: the accountant's service types
-- ---------------------------------------------------------------------------

alter table public.rate_card_lines drop constraint rate_card_lines_service_type_value;
alter table public.rate_card_lines
  add constraint rate_card_lines_service_type_value check (
    service_type in (
      'services', 'management_fee', 'rent_hire', 'goods', 'other', 'recruitment_fee',
      'reimbursed_cost'
    )
  );

-- The WHT rate a service type starts with (owner's accountant, 19 Nov and 1 Dec 2026). The app
-- shows the same defaults (src/lib/rate-cards.ts DEFAULT_WHT_BPS).
create or replace function private.default_wht_rate_bps(p_service_type text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_service_type
    when 'management_fee' then 500
    when 'rent_hire' then 1000
    when 'recruitment_fee' then 500
    when 'reimbursed_cost' then 0
    else 200
  end
$$;

revoke all on function private.default_wht_rate_bps(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. vat_rates
-- ---------------------------------------------------------------------------

create table public.vat_rates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  rate_bps integer not null
    constraint vat_rates_rate_range check (rate_bps between 0 and 2500),
  effective_from date not null
    constraint vat_rates_from_range check (effective_from between '2000-01-01' and '2100-12-31'),
  -- Null means until a later version starts.
  effective_to date,
  source_label text
    constraint vat_rates_source_text check (
      source_label = btrim(source_label)
      and char_length(source_label) between 1 and 200
      and source_label !~ '[\x01-\x1f\x7f-\x9f<>]'
      and source_label !~* '(://|www\.)'
    ),
  reason text not null
    constraint vat_rates_reason_text check (
      reason = btrim(reason)
      and char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and reason !~* '(://|www\.)'
    ),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint vat_rates_organisation_id_id_key unique (organisation_id, id),
  constraint vat_rates_dates check (effective_to >= effective_from),
  -- One rate in force per company per day.
  constraint vat_rates_no_overlap exclude using gist (
    organisation_id with =,
    daterange(effective_from, effective_to, '[]') with &&
  )
);

create index vat_rates_org_from_idx on public.vat_rates (organisation_id, effective_from);

comment on table public.vat_rates is
  'Dated versions of the VAT rate a company charges (slice 6.0, rule 3). An invoice uses the version in force on its issue date. Never updated except to close effective_to when the next version is added; a change is a new version from tomorrow or later.';

-- BEFORE INSERT/UPDATE/DELETE, for every role (ENABLE ALWAYS):
-- * an insert runs on (effective_to null); a company's first version may start on any date, a
--   later one tomorrow or later;
-- * the rate, start, source, reason and author never change;
-- * effective_to changes only inside add_vat_rate_version (which adds the successor from the next
--   day in the same transaction), never on a version that has ended, and a version in force only
--   closes earlier, today at the earliest;
-- * only a version not yet in force may be deleted (a scheduled change being replaced).
create function private.vat_rates_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(coalesce(new.organisation_id, old.organisation_id));
begin
  if tg_op = 'INSERT' then
    if new.effective_to is not null then
      raise exception 'A new VAT version runs on until a later one starts.' using errcode = 'MLIN2';
    end if;
    if new.effective_from <= v_today and exists (
      select 1 from public.vat_rates v where v.organisation_id = new.organisation_id
    ) then
      raise exception 'A new VAT rate starts tomorrow or later.' using errcode = 'MLIN1';
    end if;
    new.created_at := now();
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.effective_from <= v_today then
      raise exception 'This VAT version is in force or past, and is kept.' using errcode = 'MLIN2';
    end if;
    return old;
  end if;

  if (
    new.id, new.organisation_id, new.rate_bps, new.effective_from, new.source_label, new.reason,
    new.created_at, new.created_by
  ) is distinct from (
    old.id, old.organisation_id, old.rate_bps, old.effective_from, old.source_label, old.reason,
    old.created_at, old.created_by
  ) then
    raise exception 'A VAT version never changes. Add a new version instead.' using errcode = 'MLIN2';
  end if;

  if new.effective_to is distinct from old.effective_to then
    if coalesce(current_setting('metalira.vat_rate_closing', true), '') <> 'on' then
      raise exception 'A VAT version closes only when a new version is added from the next day.'
        using errcode = 'MLIN2';
    end if;
    if old.effective_to is not null and old.effective_to < v_today then
      raise exception 'This VAT version has ended and can''t change.' using errcode = 'MLIN2';
    end if;
    if old.effective_from <= v_today then
      if new.effective_to is null
        or (old.effective_to is not null and new.effective_to > old.effective_to) then
        raise exception 'A VAT version in force can only close earlier.' using errcode = 'MLIN2';
      end if;
      if new.effective_to < v_today then
        raise exception 'A VAT version in force closes today at the earliest.' using errcode = 'MLIN2';
      end if;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.vat_rates_guard() from public, anon, authenticated;

create trigger vat_rates_guard
  before insert or update or delete on public.vat_rates
  for each row execute function private.vat_rates_guard();
alter table public.vat_rates enable always trigger vat_rates_guard;
create trigger vat_rates_audit
  after insert or update or delete on public.vat_rates
  for each row execute function private.audit_row_change();

-- TRUNCATE skips row triggers, so a statement trigger refuses it. Shared by the billing tables.
create function private.billing_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Billing records are kept.' using errcode = 'MLIN2';
end;
$$;

revoke all on function private.billing_no_truncate() from public, anon, authenticated;

create trigger vat_rates_no_truncate before truncate on public.vat_rates
  for each statement execute function private.billing_no_truncate();
alter table public.vat_rates enable always trigger vat_rates_no_truncate;

-- ---------------------------------------------------------------------------
-- 5. billing_sequences
-- ---------------------------------------------------------------------------

create table public.billing_sequences (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  kind text not null
    constraint billing_sequences_kind_value check (kind in ('invoice', 'credit_note', 'receipt')),
  -- The number the next posting gets.
  next_value bigint not null
    constraint billing_sequences_next_value_range check (next_value between 1 and 1000000000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint billing_sequences_organisation_id_id_key unique (organisation_id, id),
  constraint billing_sequences_kind_key unique (organisation_id, kind)
);

comment on table public.billing_sequences is
  'The next invoice, credit-note and receipt number per company (slice 6.0). A row appears when the first number of its kind is given. Written only by private.next_billing_number inside a posting transaction: the value moves up by exactly one, so numbers have no gaps and are never used twice.';

-- BEFORE INSERT/UPDATE/DELETE, for every role (ENABLE ALWAYS): rows are written only by
-- next_billing_number (a transaction-local flag nothing a signed-in user can call sets), the value
-- only moves up by one and the kind never changes; rows are never deleted.
create function private.billing_sequences_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A numbering sequence is kept.' using errcode = 'MLIN3';
  end if;
  if coalesce(current_setting('metalira.billing_number', true), '') <> 'on' then
    raise exception 'Numbers are given only when a document is posted.' using errcode = 'MLIN3';
  end if;
  if tg_op = 'UPDATE' then
    if (new.id, new.organisation_id, new.kind, new.created_at)
      is distinct from (old.id, old.organisation_id, old.kind, old.created_at)
      or new.next_value <> old.next_value + 1 then
      raise exception 'A numbering sequence only moves on by one.' using errcode = 'MLIN3';
    end if;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

revoke all on function private.billing_sequences_guard() from public, anon, authenticated;

create trigger billing_sequences_guard
  before insert or update or delete on public.billing_sequences
  for each row execute function private.billing_sequences_guard();
alter table public.billing_sequences enable always trigger billing_sequences_guard;
create trigger billing_sequences_audit
  after insert or update or delete on public.billing_sequences
  for each row execute function private.audit_row_change();
create trigger billing_sequences_no_truncate before truncate on public.billing_sequences
  for each statement execute function private.billing_no_truncate();
alter table public.billing_sequences enable always trigger billing_sequences_no_truncate;

-- "INV-0412": the prefix and at least four digits (src/lib/billing/numbers.ts prints the same).
create function private.format_billing_number(p_kind text, p_value bigint)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_kind when 'invoice' then 'INV' when 'credit_note' then 'CN' else 'RCT' end
    || '-'
    || case when char_length(p_value::text) >= 4 then p_value::text
       else lpad(p_value::text, 4, '0') end
$$;

revoke all on function private.format_billing_number(text, bigint) from public, anon;
grant execute on function private.format_billing_number(text, bigint) to authenticated, service_role;

-- Gives the next number of p_kind for the company and moves the sequence on, inside the caller's
-- transaction (later slices' posting functions). The update locks the row until the posting
-- commits or rolls back, so two postings never get the same number and a refused posting gives
-- its number back. Invoices start at organisations.invoice_number_start; credit notes and
-- receipts at 1. Not granted to signed-in users: only definer functions call it.
create function private.next_billing_number(p_organisation_id uuid, p_kind text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_start bigint;
  v_value bigint;
begin
  if p_kind is null or p_kind not in ('invoice', 'credit_note', 'receipt') then
    raise exception 'Unknown numbering kind.' using errcode = '22023';
  end if;
  -- FOR SHARE waits behind a settings save that is changing invoice_number_start, and holds that
  -- save off until this posting commits, so the start used and the start stored never differ
  -- (organisations_invoice_start_guard then sees the sequence row).
  if p_kind = 'invoice' then
    select o.invoice_number_start into v_start
    from public.organisations o where o.id = p_organisation_id
    for share;
  else
    select 1 into v_start
    from public.organisations o where o.id = p_organisation_id
    for share;
  end if;
  if v_start is null then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;
  perform set_config('metalira.billing_number', 'on', true);
  insert into public.billing_sequences (organisation_id, kind, next_value)
  values (p_organisation_id, p_kind, v_start)
  on conflict (organisation_id, kind) do nothing;
  update public.billing_sequences s
  set next_value = s.next_value + 1
  where s.organisation_id = p_organisation_id and s.kind = p_kind
  returning s.next_value - 1 into v_value;
  perform set_config('metalira.billing_number', '', true);
  return private.format_billing_number(p_kind, v_value);
end;
$$;

revoke all on function private.next_billing_number(uuid, text) from public, anon, authenticated;

-- BEFORE UPDATE OF invoice_number_start on organisations (ENABLE ALWAYS): once an invoice number
-- has been given, the start can't change (lowering it would reuse numbers, raising it would skip
-- them).
create function private.organisations_invoice_start_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next bigint;
begin
  if new.invoice_number_start is distinct from old.invoice_number_start then
    select s.next_value into v_next
    from public.billing_sequences s
    where s.organisation_id = new.id and s.kind = 'invoice';
    if v_next is not null then
      raise exception 'Invoice numbers have started; the next is %. The first number can''t change now.',
        private.format_billing_number('invoice', v_next)
        using errcode = 'MLIN3';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.organisations_invoice_start_guard() from public, anon, authenticated;

create trigger organisations_invoice_start_guard
  before update of invoice_number_start on public.organisations
  for each row execute function private.organisations_invoice_start_guard();
alter table public.organisations enable always trigger organisations_invoice_start_guard;

-- ---------------------------------------------------------------------------
-- 6. billing_settings
-- ---------------------------------------------------------------------------

create table public.billing_settings (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- The accountant's confirmation of VAT and WHT handling, recorded once by an owner. Until it is
  -- set Settings > Billing shows "Confirm VAT and WHT handling with your accountant before the
  -- first live invoice".
  accountant_confirmed_at timestamptz,
  accountant_confirmed_by uuid,
  accountant_note text
    constraint billing_settings_note_text check (
      accountant_note = btrim(accountant_note)
      and char_length(accountant_note) between 1 and 500
      and accountant_note !~ '[\x01-\x1f\x7f-\x9f<>]'
      and accountant_note !~* '(://|www\.)'
    ),
  -- Reminder policy (decision 21, open question 12's default).
  reminders_enabled boolean not null default true,
  reminder_days_before_due integer not null default 3
    constraint billing_settings_before_due_range check (reminder_days_before_due between 0 and 30),
  reminder_days_after_due integer[] not null default '{1,7,14,30}'
    constraint billing_settings_after_due_shape check (
      cardinality(reminder_days_after_due) between 1 and 10
      and 1 <= all (reminder_days_after_due)
      and 365 >= all (reminder_days_after_due)
    ),
  reminder_repeat_days integer not null default 30
    constraint billing_settings_repeat_range check (reminder_repeat_days between 7 and 90),
  reminder_cap integer not null default 6
    constraint billing_settings_cap_range check (reminder_cap between 1 and 12),
  -- Open question 16: a credit note at or over this needs a second person. Null: none (default).
  credit_note_second_person_kobo bigint
    constraint billing_settings_second_person_range
      check (credit_note_second_person_kobo between 1 and 100000000000000),
  currency text not null default 'NGN'
    constraint billing_settings_currency check (currency = 'NGN'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint billing_settings_organisation_id_id_key unique (organisation_id, id),
  constraint billing_settings_organisation_key unique (organisation_id),
  constraint billing_settings_confirmed_pair
    check ((accountant_confirmed_at is null) = (accountant_confirmed_by is null)),
  constraint billing_settings_note_needs_confirmation
    check (accountant_note is null or accountant_confirmed_at is not null)
);

comment on table public.billing_settings is
  'One row per company (slice 6.0): the accountant''s confirmation of VAT and WHT handling (once, by an owner), the reminder policy and the credit-note second-person threshold. Written only by its functions. A company with no row has the defaults.';

-- BEFORE UPDATE/DELETE (ENABLE ALWAYS): the accountant's confirmation is recorded once and never
-- changed or removed; the row is never deleted or moved to another company.
create function private.billing_settings_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Billing settings are kept.' using errcode = 'MLIN5';
  end if;
  if tg_op = 'INSERT' then
    return new;
  end if;
  if (new.id, new.organisation_id, new.created_at)
    is distinct from (old.id, old.organisation_id, old.created_at) then
    raise exception 'Billing settings stay with their company.' using errcode = 'MLIN5';
  end if;
  if old.accountant_confirmed_at is not null and (
    new.accountant_confirmed_at, new.accountant_confirmed_by, new.accountant_note
  ) is distinct from (
    old.accountant_confirmed_at, old.accountant_confirmed_by, old.accountant_note
  ) then
    raise exception 'The accountant''s confirmation is recorded once and kept.' using errcode = 'MLIN5';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.billing_settings_guard() from public, anon, authenticated;

create trigger billing_settings_guard
  before insert or update or delete on public.billing_settings
  for each row execute function private.billing_settings_guard();
alter table public.billing_settings enable always trigger billing_settings_guard;
create trigger billing_settings_audit
  after insert or update or delete on public.billing_settings
  for each row execute function private.audit_row_change();
create trigger billing_settings_no_truncate before truncate on public.billing_settings
  for each statement execute function private.billing_no_truncate();
alter table public.billing_settings enable always trigger billing_settings_no_truncate;

-- ---------------------------------------------------------------------------
-- 7. Row-level security and grants
-- ---------------------------------------------------------------------------

alter table public.vat_rates enable row level security;
alter table public.billing_sequences enable row level security;
alter table public.billing_settings enable row level security;

create policy vat_rates_select on public.vat_rates for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
create policy billing_sequences_select on public.billing_sequences for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
create policy billing_settings_select on public.billing_settings for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));

revoke all on table public.vat_rates from anon, authenticated;
revoke all on table public.billing_sequences from anon, authenticated;
revoke all on table public.billing_settings from anon, authenticated;
grant select on table public.vat_rates to authenticated;
grant select on table public.billing_sequences to authenticated;
grant select on table public.billing_settings to authenticated;
-- The secret key may insert VAT versions and settings (the isolation registry seeds that way) but
-- never truncate; it writes no numbers at all.
revoke truncate on table public.vat_rates from service_role;
revoke truncate on table public.billing_settings from service_role;
revoke insert, update, delete, truncate on table public.billing_sequences from service_role;

-- ---------------------------------------------------------------------------
-- 8. Functions
-- ---------------------------------------------------------------------------

-- VAT 7.5% from 1 Jan 2026: docs/RULES_NIGERIA.md "Invoicing". Mirrors
-- src/lib/billing/vat.ts VAT_RATE_V1 (tests/rls/billing-engine.test.ts compares them).
create function private.vat_rate_template()
returns table (rate_bps integer, effective_from date, source_label text)
language sql
immutable
set search_path = ''
as $$
  select 750, date '2026-01-01', 'RULES_NIGERIA.md'
$$;

revoke all on function private.vat_rate_template() from public, anon;
grant execute on function private.vat_rate_template() to authenticated, service_role;

-- Owner or finance of the organisation, in a trusted session.
create function private.require_billing_settings_writer(p_organisation_id uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only an owner or Finance can change billing settings.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.require_billing_settings_writer(uuid) from public, anon, authenticated;

-- The company's first VAT version, copied from the template, when it has none. No role check
-- (its callers check first; 6.2's drafting and posting call it). Returns the id of the version
-- in force today.
create function private.ensure_vat_rate_core(p_organisation_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_today date := private.org_today(p_organisation_id);
begin
  perform pg_advisory_xact_lock(hashtextextended('vat_rates:' || p_organisation_id::text, 0));
  if not exists (select 1 from public.vat_rates v where v.organisation_id = p_organisation_id) then
    insert into public.vat_rates (organisation_id, rate_bps, effective_from, source_label, reason)
    select p_organisation_id, tpl.rate_bps, tpl.effective_from, tpl.source_label,
      'Metalira''s starting value; confirm with your accountant before the first live invoice'
    from private.vat_rate_template() tpl;
  end if;
  select v.id into v_id
  from public.vat_rates v
  where v.organisation_id = p_organisation_id
    and v.effective_from <= v_today
    and (v.effective_to is null or v.effective_to >= v_today);
  return v_id;
end;
$$;

revoke all on function private.ensure_vat_rate_core(uuid) from public, anon, authenticated;

-- Gives the company its first VAT version (7.5% from 1 Jan 2026) if it has none and returns the
-- id of the version in force today. Idempotent. Owner or finance in a trusted session, or the
-- secret key.
create function private.ensure_vat_rate(p_organisation_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    perform private.require_billing_settings_writer(p_organisation_id);
  elsif p_organisation_id is null
    or not exists (select 1 from public.organisations o where o.id = p_organisation_id) then
    raise exception 'That company wasn''t found.' using errcode = 'P0002';
  end if;
  return private.ensure_vat_rate_core(p_organisation_id);
end;
$$;

revoke all on function private.ensure_vat_rate(uuid) from public, anon;
grant execute on function private.ensure_vat_rate(uuid) to authenticated, service_role;

create function public.ensure_vat_rate(p_organisation_id uuid)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.ensure_vat_rate(p_organisation_id)
$$;

revoke all on function public.ensure_vat_rate(uuid) from public, anon;
grant execute on function public.ensure_vat_rate(uuid) to authenticated, service_role;

-- A new VAT rate from p_effective_from (tomorrow or later), owner or finance, with a reason. The
-- company's first version is copied in first if it has none. Versions scheduled from that date
-- on are replaced, the version before closes the day before, the new one runs on. Returns
-- {id, rate_bps, effective_from, dry_run, unchanged, before: {id, rate_bps, effective_from} |
-- null, replaces: [{id, rate_bps, effective_from}]}. A rate equal to the version before, with
-- nothing scheduled after, changes nothing. The dry run writes nothing: it is the preview.
create function private.add_vat_rate_version(
  p_organisation_id uuid,
  p_rate_bps integer,
  p_effective_from date,
  p_reason text,
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_dry boolean := coalesce(p_dry_run, false);
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_today date;
  v_before public.vat_rates%rowtype;
  v_before_doc jsonb;
  v_replaces jsonb;
  v_unchanged boolean;
  v_id uuid;
begin
  perform private.require_billing_settings_writer(p_organisation_id);
  if v_reason is null then
    raise exception 'Give a reason of up to 500 characters, with no web addresses.'
      using errcode = '22023';
  end if;
  if p_rate_bps is null or p_rate_bps not between 0 and 2500 then
    raise exception 'Enter a VAT rate from 0 to 25%%.' using errcode = '22023';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_effective_from is null or p_effective_from <= v_today
    or p_effective_from > '2100-12-31' then
    raise exception 'A new VAT rate starts tomorrow or later.' using errcode = 'MLIN1';
  end if;

  if not v_dry then
    perform private.ensure_vat_rate_core(p_organisation_id);
  end if;

  select v.* into v_before
  from public.vat_rates v
  where v.organisation_id = p_organisation_id and v.effective_from < p_effective_from
  order by v.effective_from desc
  limit 1;

  if v_before.id is not null then
    v_before_doc := jsonb_build_object(
      'id', v_before.id, 'rate_bps', v_before.rate_bps, 'effective_from', v_before.effective_from
    );
  elsif not exists (select 1 from public.vat_rates v where v.organisation_id = p_organisation_id) then
    select jsonb_build_object(
      'id', null, 'rate_bps', tpl.rate_bps, 'effective_from', tpl.effective_from
    ) into v_before_doc
    from private.vat_rate_template() tpl;
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object('id', v.id, 'rate_bps', v.rate_bps, 'effective_from', v.effective_from)
    order by v.effective_from
  ), '[]'::jsonb)
  into v_replaces
  from public.vat_rates v
  where v.organisation_id = p_organisation_id and v.effective_from >= p_effective_from;

  v_unchanged := v_before_doc is not null
    and (v_before_doc ->> 'rate_bps')::integer = p_rate_bps
    and jsonb_array_length(v_replaces) = 0;

  if not v_dry and not v_unchanged then
    delete from public.vat_rates v
    where v.organisation_id = p_organisation_id and v.effective_from >= p_effective_from;
    if v_before.id is not null and (
      v_before.effective_to is null or v_before.effective_to >= p_effective_from
    ) then
      perform set_config('metalira.vat_rate_closing', 'on', true);
      update public.vat_rates v
      set effective_to = p_effective_from - 1
      where v.id = v_before.id;
      perform set_config('metalira.vat_rate_closing', '', true);
    end if;
    insert into public.vat_rates (organisation_id, rate_bps, effective_from, reason)
    values (p_organisation_id, p_rate_bps, p_effective_from, v_reason)
    returning id into v_id;
    perform private.log_audit_impl(
      p_organisation_id, 'billing.vat_rate_version_added', 'vat_rates', v_id, v_before_doc,
      jsonb_build_object(
        'rate_bps', p_rate_bps, 'effective_from', p_effective_from,
        'replaces', jsonb_array_length(v_replaces)
      ),
      v_reason
    );
  end if;

  return jsonb_build_object(
    'id', v_id,
    'rate_bps', p_rate_bps,
    'effective_from', p_effective_from,
    'dry_run', v_dry,
    'unchanged', v_unchanged,
    'before', v_before_doc,
    'replaces', v_replaces
  );
end;
$$;

revoke all on function private.add_vat_rate_version(uuid, integer, date, text, boolean) from public, anon;
grant execute on function private.add_vat_rate_version(uuid, integer, date, text, boolean) to authenticated;

create function public.add_vat_rate_version(
  p_organisation_id uuid,
  p_rate_bps integer,
  p_effective_from date,
  p_reason text,
  p_dry_run boolean default false
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.add_vat_rate_version(
    p_organisation_id, p_rate_bps, p_effective_from, p_reason, p_dry_run
  )
$$;

revoke all on function public.add_vat_rate_version(uuid, integer, date, text, boolean) from public, anon;
grant execute on function public.add_vat_rate_version(uuid, integer, date, text, boolean) to authenticated;

-- The VAT version in force on p_on (the invoice's issue date). Owner, admin, finance or
-- ops_manager (who draft invoices) in a trusted session, or the secret key. A company with no
-- version yet gets the template (id null) for any date from its start.
create function private.vat_rate_on(p_organisation_id uuid, p_on date)
returns table (id uuid, rate_bps integer, effective_from date, effective_to date)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' and (
    private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager'])
  ) then
    raise exception 'Your role can''t read the VAT rate.' using errcode = '42501';
  end if;
  if p_on is null then
    raise exception 'Choose the date.' using errcode = '22023';
  end if;
  if exists (select 1 from public.vat_rates v where v.organisation_id = p_organisation_id) then
    return query
      select v.id, v.rate_bps, v.effective_from, v.effective_to
      from public.vat_rates v
      where v.organisation_id = p_organisation_id
        and v.effective_from <= p_on
        and (v.effective_to is null or v.effective_to >= p_on);
  else
    return query
      select null::uuid, tpl.rate_bps, tpl.effective_from, null::date
      from private.vat_rate_template() tpl
      where tpl.effective_from <= p_on;
  end if;
end;
$$;

revoke all on function private.vat_rate_on(uuid, date) from public, anon;
grant execute on function private.vat_rate_on(uuid, date) to authenticated, service_role;

create function public.vat_rate_on(p_organisation_id uuid, p_on date)
returns table (id uuid, rate_bps integer, effective_from date, effective_to date)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.vat_rate_on(p_organisation_id, p_on)
$$;

revoke all on function public.vat_rate_on(uuid, date) from public, anon;
grant execute on function public.vat_rate_on(uuid, date) to authenticated, service_role;

-- Sets a contract's VAT treatment: owner, admin or finance, on a draft or active contract. Exempt
-- and zero-rated need a reference (up to 100 characters); standard clears it. Invoices already
-- posted keep what they printed; drafts made before the change are stale (6.2's hash).
create function private.set_contract_vat_treatment(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_treatment text,
  p_reference text,
  p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reference text := private.tax_clean_text(p_reference, 100);
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_row public.contracts%rowtype;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance']) then
    raise exception 'Your role can''t change a contract''s VAT treatment.' using errcode = '42501';
  end if;
  if p_treatment is null or p_treatment not in ('standard', 'exempt', 'zero_rated') then
    raise exception 'Choose standard, exempt or zero-rated.' using errcode = 'MLIN4';
  end if;
  if p_treatment <> 'standard' and v_reference is null then
    raise exception 'Enter the reference number, up to 100 characters.' using errcode = 'MLIN4';
  end if;
  if v_reason is null then
    raise exception 'Give a reason of up to 500 characters, with no web addresses.'
      using errcode = '22023';
  end if;
  select c.* into v_row
  from public.contracts c
  where c.id = p_contract_id and c.organisation_id = p_organisation_id
  for update;
  if v_row.id is null then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if v_row.status = 'ended' then
    raise exception 'This contract has ended; its VAT treatment is kept.' using errcode = 'MLIN4';
  end if;
  if p_treatment = 'standard' then
    v_reference := null;
  end if;
  if (v_row.vat_treatment, v_row.vat_reference) is not distinct from (p_treatment, v_reference) then
    return;
  end if;
  update public.contracts c
  set vat_treatment = p_treatment, vat_reference = v_reference
  where c.id = v_row.id;
  perform private.log_audit_impl(
    p_organisation_id, 'billing.contract_vat_treatment_set', 'contracts', v_row.id,
    jsonb_build_object('vat_treatment', v_row.vat_treatment, 'vat_reference', v_row.vat_reference),
    jsonb_build_object('vat_treatment', p_treatment, 'vat_reference', v_reference),
    v_reason
  );
end;
$$;

revoke all on function private.set_contract_vat_treatment(uuid, uuid, text, text, text) from public, anon;
grant execute on function private.set_contract_vat_treatment(uuid, uuid, text, text, text) to authenticated;

create function public.set_contract_vat_treatment(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_treatment text,
  p_reference text,
  p_reason text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_contract_vat_treatment(
    p_organisation_id, p_contract_id, p_treatment, p_reference, p_reason
  )
$$;

revoke all on function public.set_contract_vat_treatment(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.set_contract_vat_treatment(uuid, uuid, text, text, text) to authenticated;

-- Records the accountant's confirmation of VAT and WHT handling, once, with a note (who confirmed
-- and when). Owner only, in a trusted session.
create function private.confirm_billing_accountant(p_organisation_id uuid, p_note text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_note text := private.tax_clean_text(p_note, 500);
  v_row public.billing_settings%rowtype;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can record the accountant''s confirmation.' using errcode = '42501';
  end if;
  if v_note is null then
    raise exception 'Say who confirmed and when, in up to 500 characters.' using errcode = '22023';
  end if;
  insert into public.billing_settings (organisation_id)
  values (p_organisation_id)
  on conflict (organisation_id) do nothing;
  select s.* into v_row
  from public.billing_settings s
  where s.organisation_id = p_organisation_id
  for update;
  if v_row.accountant_confirmed_at is not null then
    raise exception 'The accountant''s confirmation is already recorded.' using errcode = 'MLIN5';
  end if;
  update public.billing_settings s
  set accountant_confirmed_at = now(),
      accountant_confirmed_by = private.session_uid(),
      accountant_note = v_note
  where s.id = v_row.id;
  perform private.log_audit_impl(
    p_organisation_id, 'billing.accountant_confirmed', 'billing_settings', v_row.id, null,
    jsonb_build_object('confirmed', true), v_note
  );
end;
$$;

revoke all on function private.confirm_billing_accountant(uuid, text) from public, anon;
grant execute on function private.confirm_billing_accountant(uuid, text) to authenticated;

create function public.confirm_billing_accountant(p_organisation_id uuid, p_note text)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.confirm_billing_accountant(p_organisation_id, p_note)
$$;

revoke all on function public.confirm_billing_accountant(uuid, text) from public, anon;
grant execute on function public.confirm_billing_accountant(uuid, text) to authenticated;

-- Turns invoice reminders on or off for the company, owner or finance, with a reason. The cadence
-- and cap keep their defaults (open question 12).
create function private.set_billing_reminders(
  p_organisation_id uuid,
  p_enabled boolean,
  p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reason text := private.tax_clean_text(p_reason, 500);
  v_row public.billing_settings%rowtype;
begin
  perform private.require_billing_settings_writer(p_organisation_id);
  if p_enabled is null then
    raise exception 'Choose on or off.' using errcode = 'MLIN6';
  end if;
  if v_reason is null then
    raise exception 'Give a reason of up to 500 characters, with no web addresses.'
      using errcode = '22023';
  end if;
  insert into public.billing_settings (organisation_id)
  values (p_organisation_id)
  on conflict (organisation_id) do nothing;
  select s.* into v_row
  from public.billing_settings s
  where s.organisation_id = p_organisation_id
  for update;
  if v_row.reminders_enabled = p_enabled then
    return;
  end if;
  update public.billing_settings s set reminders_enabled = p_enabled where s.id = v_row.id;
  perform private.log_audit_impl(
    p_organisation_id, 'billing.reminders_set', 'billing_settings', v_row.id,
    jsonb_build_object('reminders_enabled', v_row.reminders_enabled),
    jsonb_build_object('reminders_enabled', p_enabled),
    v_reason
  );
end;
$$;

revoke all on function private.set_billing_reminders(uuid, boolean, text) from public, anon;
grant execute on function private.set_billing_reminders(uuid, boolean, text) to authenticated;

create function public.set_billing_reminders(
  p_organisation_id uuid,
  p_enabled boolean,
  p_reason text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_billing_reminders(p_organisation_id, p_enabled, p_reason)
$$;

revoke all on function public.set_billing_reminders(uuid, boolean, text) from public, anon;
grant execute on function public.set_billing_reminders(uuid, boolean, text) to authenticated;
