-- Slice 6.2: invoice drafts and posting (docs/PHASE_6.md 6.2; decisions 1, 2, 6, 7, 8, 9, 10, 12,
-- 17, 18 and 27; the accountant's answers of 1 Dec 2026; CLAUDE.md rules 1, 3, 4 and 5).
--
-- 1. `invoices`: one per contract and billing period. Its lifecycle is draft -> posted or
--    draft -> discarded, never back (settlement status is worked out on read from 6.5 on). A
--    number (`INV-0412`, `number_value` 412, unique per company) is given only at posting, from
--    private.next_billing_number inside the posting transaction, so a refused posting uses no
--    number. A draft stores the SHA-256 of its canonical inputs (src/lib/billing/drafts.ts) and
--    the VAT treatment and rate worked out for the issue date it was priced for. Posting sets the
--    issue and due dates, the terms, the company's bank account in force on the issue date, and
--    snapshots of the company's and the client's names, RC, TIN and addresses.
-- 2. `invoice_lines`: the engine's priced lines (src/lib/billing/pricing.ts), each rounded once,
--    with its kind (work, overtime, fixed, job or manual), rate line, rate, amount, VAT-able flag,
--    service type, WHT rate and expected WHT, and its site (work lines). Office sites never reach
--    a line (refuse_office_site, slice 6.11's rule).
-- 3. `invoice_line_sources`: every Work Unit part (normal or overtime) and every fixed-monthly day
--    range a line bills. A source `stands` while its invoice is a draft or posted; a discarded
--    draft's sources stop standing (6.7's "bill again" credit notes will too). A Work Unit part is
--    on at most one standing source (unique index), and a contract's standing fixed day ranges
--    never overlap (exclusion constraint): a Work Unit is billed once (decision 6).
-- 4. Writers: the server prices with the billing engine and writes drafts with the secret key
--    (create_invoice_drafts, refresh_invoice_draft: service role only, naming the actor, whose
--    role is checked here). The database re-checks every figure it can: each source is approved,
--    billable, at a client site, in the period and not on another standing invoice; each line's
--    amount follows from its sources and its rate line (count x rate, minutes x rate / 60 rounded
--    half up once, the month proration on cumulative days), its WHT is its amount x bps rounded
--    half up once, and the totals are the sums with VAT once per invoice at the stored rate. The
--    VAT treatment and the rate in force on the priced-for issue date, and the client's tax
--    settings, are worked out again here and must equal the draft's. discard_invoice_draft is
--    called by the user (owner, finance, ops_manager; trusted session).
-- 5. post_invoice (service role only, naming the actor, who must be an owner or Finance): the
--    server re-gathers the inputs, prices the draft again for the chosen issue date and passes
--    the hash it got; posting refuses a hash that isn't the draft's (MLIN9: "Something changed
--    since this draft was made: refresh it"). Under row locks it then re-checks the sources (still
--    approved, minutes unchanged, the line's rate card still in force on each day), the VAT
--    treatment and rate on the issue date, the client's tax settings, the issue date (today or up
--    to 7 days back, never before the latest posted invoice's), the company's TIN, a billing or
--    ops contact, and a bank account in force on the issue date; then takes the next number and
--    posts. Posted is final: ENABLE ALWAYS guards and truncate guards refuse any change to a
--    posted invoice, its lines and its sources for every role, the secret key and the database
--    owner, with ordinary triggers off or in replica mode.
-- 6. private.work_unit_billed (6.1's hook) is true while the unit is a standing source of a
--    POSTED invoice: reopening or disputing its day is refused (MLINB), and the Work Unit guard
--    refuses cancelling it whoever writes. A unit on a draft can still be reopened: the draft
--    goes stale (its hash changes) and must be refreshed before posting.
--    private.fixed_period_billed_ranges returns the bounded day ranges on standing invoice
--    lines (drafts and posted). private.unbilled_inputs (6.1's read, its latest version with
--    only this change) leaves out units on any standing source, and counts open drafts.
-- 7. Backdated rate cards (decision 27): once a contract has a posted invoice, a new rate card
--    version may start back to the day after the latest period posted for it; before then, today
--    or later as before. A version a posted invoice line used never closes before the last day
--    that line billed (MLRC9). private.rate_card_earliest_start and its reader give the date.
--
-- Reads: owner, admin, finance and ops_manager read invoices, lines and sources (RLS). Nobody has
-- a write grant, the secret key included: the functions here write.
--
-- Refusals (SQLSTATE), mapped in src/server/business/invoicing/invoices.ts:
--   MLIN7 a draft's figures fail the checks          MLIN8 a source isn't billable or is billed
--   MLIN9 the draft is stale (hash)                  MLINA the issue date
--   MLINC the company has no TIN                     MLIND the client has no billing or ops contact
--   MLINE no bank account in force on the issue date MLINF posted or discarded: it never changes
--   MLING a draft exists for this contract and period MLINH a reason or manual line's text
--   MLRC2 a rate card before the earliest start      MLRC9 a posted invoice used this rate card
--   42501 the wrong role or caller                   P0002 not found      22023 an invalid input

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

-- An invoice's client is its contract's client (composite foreign key below).
alter table public.contracts
  add constraint contracts_organisation_id_id_client_key unique (organisation_id, id, client_id);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  client_id uuid not null,
  contract_id uuid not null,
  period_from date not null,
  period_to date not null,
  -- "Bill to today": why the running period is billed early (decision 3).
  billed_early_reason text
    constraint invoices_billed_early_reason_text check (
      billed_early_reason = btrim(billed_early_reason)
      and char_length(billed_early_reason) between 3 and 300
      and billed_early_reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and billed_early_reason !~* '(://|www\.)'
    ),
  lifecycle text not null default 'draft'
    constraint invoices_lifecycle_value check (lifecycle in ('draft', 'posted', 'discarded')),
  number text
    constraint invoices_number_format check (number ~ '^INV-[0-9]{4,9}$'),
  number_value bigint
    constraint invoices_number_value_range check (number_value between 1 and 999999999),
  -- The issue date the draft was priced for (VAT treatment and rate on that day).
  priced_on date not null,
  issue_date date,
  due_date date,
  terms_days integer
    constraint invoices_terms_days_range check (terms_days between 0 and 365),
  organisation_bank_account_id uuid,
  vat_treatment text not null
    constraint invoices_vat_treatment_value check (
      vat_treatment in ('standard', 'exempt', 'zero_rated', 'not_registered', 'not_charged')
    ),
  vat_rate_id uuid,
  vat_rate_bps integer not null
    constraint invoices_vat_rate_range check (vat_rate_bps between 0 and 2500),
  -- The mission's ID or the exemption reference printed for exempt and zero-rated supplies.
  vat_reference text
    constraint invoices_vat_reference_text check (
      vat_reference = btrim(vat_reference)
      and char_length(vat_reference) between 1 and 100
      and vat_reference !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  client_deducts_wht text not null
    constraint invoices_client_deducts_wht_value check (client_deducts_wht in ('expected', 'not_deducted')),
  client_withholds_vat boolean not null,
  subtotal_kobo bigint not null constraint invoices_subtotal_range check (subtotal_kobo between 0 and 100000000000000),
  vatable_kobo bigint not null constraint invoices_vatable_range check (vatable_kobo between 0 and subtotal_kobo),
  vat_kobo bigint not null constraint invoices_vat_range check (vat_kobo >= 0),
  total_kobo bigint not null,
  expected_wht_kobo bigint not null constraint invoices_wht_range check (expected_wht_kobo >= 0),
  expected_vat_withheld_kobo bigint not null,
  currency text not null default 'NGN' constraint invoices_currency_value check (currency = 'NGN'),
  inputs_sha256 text not null
    constraint invoices_inputs_sha256_format check (inputs_sha256 ~ '^[0-9a-f]{64}$'),
  -- Snapshots at posting: what the document prints, whatever changes later.
  supplier_legal_name text,
  supplier_trading_name text,
  supplier_rc_number text,
  supplier_tin text,
  supplier_address text,
  client_legal_name text,
  client_address text,
  client_tin text,
  contract_reference text,
  contract_name text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  refreshed_by uuid,
  refreshed_at timestamptz,
  posted_by uuid,
  posted_at timestamptz,
  discarded_by uuid,
  discarded_at timestamptz,
  discard_reason text
    constraint invoices_discard_reason_text check (
      discard_reason = btrim(discard_reason)
      and char_length(discard_reason) between 3 and 500
      and discard_reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and discard_reason !~* '(://|www\.)'
    ),
  constraint invoices_organisation_id_id_key unique (organisation_id, id),
  constraint invoices_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint invoices_contract_fkey foreign key (organisation_id, contract_id, client_id)
    references public.contracts (organisation_id, id, client_id),
  constraint invoices_bank_account_fkey foreign key (organisation_id, organisation_bank_account_id)
    references public.organisation_bank_accounts (organisation_id, id),
  -- vat_rate_id names the version in force on the issue date (post_invoice sets it from
  -- vat_rates). No foreign key: vat_rates keeps its own truncate guard (6.0), which a reference
  -- would pre-empt; versions are never deleted once in force.
  constraint invoices_number_key unique (organisation_id, number_value),
  constraint invoices_period check (period_from <= period_to),
  constraint invoices_totals check (
    total_kobo = subtotal_kobo + vat_kobo
    and expected_vat_withheld_kobo in (0, vat_kobo)
    and (vat_treatment = 'standard' or (vat_kobo = 0 and vatable_kobo = 0))
  ),
  constraint invoices_vat_reference_needed check (
    (vat_treatment in ('exempt', 'zero_rated')) = (vat_reference is not null)
  ),
  -- Each lifecycle carries exactly its columns.
  constraint invoices_lifecycle_columns check (
    case lifecycle
      when 'draft' then
        num_nonnulls(number, number_value, issue_date, due_date, terms_days,
          organisation_bank_account_id, posted_by, posted_at, discarded_by, discarded_at,
          discard_reason) = 0
      when 'posted' then
        num_nonnulls(number, number_value, issue_date, due_date, terms_days,
          organisation_bank_account_id, posted_by, posted_at, supplier_legal_name,
          client_legal_name, supplier_tin) = 11
        and num_nonnulls(discarded_by, discarded_at, discard_reason) = 0
        and due_date = issue_date + terms_days
        and number = 'INV-' || case when number_value >= 1000 then number_value::text
          else lpad(number_value::text, 4, '0') end
      else
        num_nonnulls(number, number_value, issue_date, due_date, posted_by, posted_at) = 0
        and num_nonnulls(discarded_by, discarded_at, discard_reason) = 3
    end
  ),
  -- One open draft per contract and overlapping period (decision 2): a second pick refreshes it.
  constraint invoices_one_draft_per_period exclude using gist (
    organisation_id with =,
    contract_id with =,
    daterange(period_from, period_to, '[]') with &&
  ) where (lifecycle = 'draft')
);

create index invoices_org_lifecycle_idx on public.invoices (organisation_id, lifecycle, issue_date);
create index invoices_contract_idx on public.invoices (organisation_id, contract_id, period_to);
create index invoices_client_idx on public.invoices (organisation_id, client_id);

comment on table public.invoices is
  'Client invoices (slice 6.2): one per contract and billing period. draft -> posted (number, issue and due dates, snapshots; never changes after) or draft -> discarded. Written only by create_invoice_drafts, refresh_invoice_draft, discard_invoice_draft and post_invoice. Settlement status is worked out on read (6.5).';
comment on column public.invoices.inputs_sha256 is
  'SHA-256 of the draft''s canonical inputs (src/lib/billing/drafts.ts): Work Units and minutes, rate lines, VAT treatment and rate, contract terms and client tax settings, manual lines. Posting refuses a different hash (decision 8).';

create table public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  invoice_id uuid not null,
  position integer not null constraint invoice_lines_position_range check (position between 1 and 500),
  kind text not null
    constraint invoice_lines_kind_value check (kind in ('work', 'overtime', 'fixed', 'job', 'manual')),
  description text not null
    constraint invoice_lines_description_text check (
      description = btrim(description)
      and char_length(description) between 1 and 300
      and description !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  source_summary text not null
    constraint invoice_lines_source_summary_text check (
      char_length(source_summary) between 1 and 200 and source_summary !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  rate_line_id uuid,
  rate_card_id uuid,
  site_id uuid,
  unit text not null
    constraint invoice_lines_unit_value check (
      unit in ('shift', 'hour', 'visit', 'month', 'job', 'overtime_hour', 'manual')
    ),
  quantity text not null
    constraint invoice_lines_quantity_text check (char_length(quantity) between 1 and 40),
  -- A manual line's whole quantity (amount = manual_quantity x unit rate).
  manual_quantity integer
    constraint invoice_lines_manual_quantity_range check (manual_quantity between 1 and 1000000),
  unit_rate_kobo bigint not null
    constraint invoice_lines_unit_rate_range check (unit_rate_kobo between 0 and 100000000000000),
  amount_kobo bigint not null
    constraint invoice_lines_amount_range check (amount_kobo between 0 and 100000000000000),
  vatable boolean not null,
  service_type text not null
    constraint invoice_lines_service_type_value check (
      service_type in (
        'services', 'management_fee', 'rent_hire', 'goods', 'other', 'recruitment_fee',
        'reimbursed_cost'
      )
    ),
  wht_rate_bps integer not null
    constraint invoice_lines_wht_range check (wht_rate_bps between 0 and 2000),
  expected_wht_kobo bigint not null
    constraint invoice_lines_expected_wht_range check (expected_wht_kobo >= 0),
  manual_reason text
    constraint invoice_lines_manual_reason_text check (
      manual_reason = btrim(manual_reason)
      and char_length(manual_reason) between 3 and 300
      and manual_reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and manual_reason !~* '(://|www\.)'
    ),
  -- A disbursement meeting all 4 agency conditions: no VAT, no WHT (the accountant).
  disbursement boolean not null default false,
  currency text not null default 'NGN' constraint invoice_lines_currency_value check (currency = 'NGN'),
  created_at timestamptz not null default now(),
  constraint invoice_lines_organisation_id_id_key unique (organisation_id, id),
  constraint invoice_lines_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.invoices (organisation_id, id),
  constraint invoice_lines_rate_line_fkey foreign key (organisation_id, rate_line_id)
    references public.rate_card_lines (organisation_id, id),
  constraint invoice_lines_rate_card_fkey foreign key (organisation_id, rate_card_id)
    references public.rate_cards (organisation_id, id),
  constraint invoice_lines_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint invoice_lines_position_key unique (invoice_id, position),
  constraint invoice_lines_invoice_id_key unique (organisation_id, invoice_id, id),
  constraint invoice_lines_manual_shape check (
    case
      when kind = 'manual' then
        unit = 'manual' and rate_line_id is null and rate_card_id is null and site_id is null
        and manual_quantity is not null and manual_reason is not null
        and amount_kobo = manual_quantity::bigint * unit_rate_kobo
      else
        unit <> 'manual' and rate_line_id is not null and rate_card_id is not null
        and manual_quantity is null and manual_reason is null and not disbursement
    end
  ),
  constraint invoice_lines_disbursement check (
    not disbursement or (not vatable and wht_rate_bps = 0 and service_type = 'reimbursed_cost')
  ),
  constraint invoice_lines_kind_unit check (
    case kind
      when 'work' then unit in ('shift', 'hour', 'visit')
      when 'overtime' then unit = 'overtime_hour'
      when 'fixed' then unit = 'month'
      when 'job' then unit = 'job'
      else unit = 'manual'
    end
  ),
  constraint invoice_lines_site_needed check ((kind in ('work', 'overtime', 'job')) = (site_id is not null))
);

create index invoice_lines_invoice_idx on public.invoice_lines (organisation_id, invoice_id, position);
create index invoice_lines_rate_card_idx on public.invoice_lines (organisation_id, rate_card_id);

comment on table public.invoice_lines is
  'An invoice''s priced lines (slice 6.2), each rounded once by the billing engine and checked again by the database. Replaced whole while the invoice is a draft; never changed once it is posted.';

create table public.invoice_line_sources (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  invoice_id uuid not null,
  line_id uuid not null,
  contract_id uuid not null,
  kind text not null
    constraint invoice_line_sources_kind_value check (kind in ('work_unit', 'fixed_period')),
  work_unit_id uuid,
  -- Which part of the Work Unit: its normal time (or the whole job) or its overtime.
  part text constraint invoice_line_sources_part_value check (part in ('normal', 'overtime')),
  minutes integer not null default 0 constraint invoice_line_sources_minutes_range check (minutes between 0 and 1440),
  ot_minutes integer not null default 0 constraint invoice_line_sources_ot_range check (ot_minutes between 0 and 1440),
  period_from date,
  period_to date,
  -- True while its invoice is a draft or posted; false once the draft is discarded (and, from
  -- 6.7, once a credit note credits the line with "bill again").
  stands boolean not null default true,
  created_at timestamptz not null default now(),
  constraint invoice_line_sources_organisation_id_id_key unique (organisation_id, id),
  constraint invoice_line_sources_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.invoices (organisation_id, id),
  constraint invoice_line_sources_line_fkey foreign key (organisation_id, invoice_id, line_id)
    references public.invoice_lines (organisation_id, invoice_id, id),
  constraint invoice_line_sources_contract_fkey foreign key (organisation_id, contract_id)
    references public.contracts (organisation_id, id),
  constraint invoice_line_sources_work_unit_fkey foreign key (organisation_id, work_unit_id)
    references public.work_units (organisation_id, id),
  constraint invoice_line_sources_shape check (
    case kind
      when 'work_unit' then
        work_unit_id is not null and part is not null and period_from is null and period_to is null
        and (part = 'normal' or minutes = 0)
      else
        work_unit_id is null and part is null and minutes = 0 and ot_minutes = 0
        and period_from is not null and period_to is not null and period_from <= period_to
    end
  ),
  -- A fixed-monthly day range is on one standing line at most (decision 6).
  -- Several month lines of one invoice (a services line and a management-fee line) bill the same
  -- days; write_invoice_draft_lines refuses one rate line billing a day twice.
  constraint invoice_line_sources_fixed_once exclude using gist (
    organisation_id with =,
    contract_id with =,
    invoice_id with <>,
    daterange(period_from, period_to, '[]') with &&
  ) where (stands and kind = 'fixed_period')
);

-- A Work Unit part is on one standing line at most (decision 6).
create unique index invoice_line_sources_work_unit_once
  on public.invoice_line_sources (organisation_id, work_unit_id, part)
  where stands and kind = 'work_unit';
create index invoice_line_sources_line_idx on public.invoice_line_sources (organisation_id, line_id);
create index invoice_line_sources_invoice_idx on public.invoice_line_sources (organisation_id, invoice_id);
create index invoice_line_sources_unit_idx on public.invoice_line_sources (organisation_id, work_unit_id)
  where kind = 'work_unit';

comment on table public.invoice_line_sources is
  'What each invoice line bills (slice 6.2): Work Unit parts (normal or overtime) and fixed-monthly day ranges. A source stands while its invoice is a draft or posted; a Work Unit part and a day range are on one standing source at most, so work is billed once. Unbilled work is a query over this table, never a stored status.';

-- ---------------------------------------------------------------------------
-- 2. Guards (ENABLE ALWAYS): posted is final
-- ---------------------------------------------------------------------------

-- invoices, BEFORE INSERT/UPDATE/DELETE for every role:
-- * a row is inserted only as a draft, by the drafting functions (a transaction-local flag that
--   only they set);
-- * a draft changes only inside those functions: refreshed (figures, lines and hash), posted or
--   discarded; its company, client, contract and creator never change;
-- * a posted or discarded invoice never changes, whoever writes (no flag opens it);
-- * nothing is ever deleted.
create function private.invoices_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'An invoice is never deleted. Discard a draft, credit a posted invoice.'
      using errcode = 'MLINF';
  end if;
  if tg_op = 'UPDATE' and old.lifecycle <> 'draft' then
    raise exception 'A posted or discarded invoice never changes. Credit it instead.'
      using errcode = 'MLINF';
  end if;
  if coalesce(current_setting('metalira.invoice_write', true), '') <> 'on' then
    raise exception 'Invoices change only through drafting, discarding and posting.'
      using errcode = 'MLINF';
  end if;
  if tg_op = 'INSERT' then
    if new.lifecycle <> 'draft' then
      raise exception 'A new invoice starts as a draft.' using errcode = 'MLINF';
    end if;
    new.created_at := now();
    return new;
  end if;
  if (new.id, new.organisation_id, new.client_id, new.contract_id, new.created_by, new.created_at)
    is distinct from
    (old.id, old.organisation_id, old.client_id, old.contract_id, old.created_by, old.created_at) then
    raise exception 'An invoice''s company, client, contract and creator never change.'
      using errcode = 'MLINF';
  end if;
  return new;
end;
$$;

revoke all on function private.invoices_guard() from public, anon, authenticated;

create trigger invoices_guard before insert or update or delete on public.invoices
  for each row execute function private.invoices_guard();
alter table public.invoices enable always trigger invoices_guard;

-- invoice_lines, BEFORE INSERT/UPDATE/DELETE for every role: lines are written (inserted or
-- deleted, never updated) only while their invoice is a draft, by the drafting functions.
create function private.invoice_lines_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lifecycle text;
begin
  if tg_op = 'UPDATE' then
    raise exception 'An invoice line never changes. Refresh the draft instead.' using errcode = 'MLINF';
  end if;
  select i.lifecycle into v_lifecycle
  from public.invoices i
  where i.organisation_id = coalesce(new.organisation_id, old.organisation_id)
    and i.id = coalesce(new.invoice_id, old.invoice_id);
  if v_lifecycle is distinct from 'draft' then
    raise exception 'This invoice is posted or discarded and its lines never change.'
      using errcode = 'MLINF';
  end if;
  if coalesce(current_setting('metalira.invoice_write', true), '') <> 'on' then
    raise exception 'Invoice lines change only through drafting.' using errcode = 'MLINF';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    return new;
  end if;
  return old;
end;
$$;

revoke all on function private.invoice_lines_guard() from public, anon, authenticated;

create trigger invoice_lines_guard before insert or update or delete on public.invoice_lines
  for each row execute function private.invoice_lines_guard();
alter table public.invoice_lines enable always trigger invoice_lines_guard;

-- invoice_line_sources, BEFORE INSERT/UPDATE/DELETE for every role: written only while the
-- invoice is a draft, by the drafting functions; the one change after that is `stands` true ->
-- false on a discarded draft (discard_invoice_draft). A posted invoice's sources never change
-- (6.7 adds "bill again" credit notes here).
create function private.invoice_line_sources_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lifecycle text;
begin
  select i.lifecycle into v_lifecycle
  from public.invoices i
  where i.organisation_id = coalesce(new.organisation_id, old.organisation_id)
    and i.id = coalesce(new.invoice_id, old.invoice_id);
  if coalesce(current_setting('metalira.invoice_write', true), '') <> 'on' then
    raise exception 'Invoice sources change only through drafting.' using errcode = 'MLINF';
  end if;
  if tg_op = 'UPDATE' then
    if v_lifecycle = 'discarded' and old.stands and not new.stands
      and (to_jsonb(new) - 'stands') = (to_jsonb(old) - 'stands') then
      return new;
    end if;
    raise exception 'An invoice source never changes.' using errcode = 'MLINF';
  end if;
  if v_lifecycle is distinct from 'draft' then
    raise exception 'This invoice is posted or discarded and its sources never change.'
      using errcode = 'MLINF';
  end if;
  if tg_op = 'INSERT' then
    if not new.stands then
      raise exception 'A new source stands.' using errcode = 'MLINF';
    end if;
    new.created_at := now();
    return new;
  end if;
  return old;
end;
$$;

revoke all on function private.invoice_line_sources_guard() from public, anon, authenticated;

create trigger invoice_line_sources_guard before insert or update or delete
  on public.invoice_line_sources
  for each row execute function private.invoice_line_sources_guard();
alter table public.invoice_line_sources enable always trigger invoice_line_sources_guard;

-- TRUNCATE skips row triggers: refused by 6.0's billing_no_truncate on all three.
create trigger invoices_no_truncate before truncate on public.invoices
  for each statement execute function private.billing_no_truncate();
alter table public.invoices enable always trigger invoices_no_truncate;
create trigger invoice_lines_no_truncate before truncate on public.invoice_lines
  for each statement execute function private.billing_no_truncate();
alter table public.invoice_lines enable always trigger invoice_lines_no_truncate;
create trigger invoice_line_sources_no_truncate before truncate on public.invoice_line_sources
  for each statement execute function private.billing_no_truncate();
alter table public.invoice_line_sources enable always trigger invoice_line_sources_no_truncate;

-- Office sites never reach an invoice (slice 6.11's rule for every Phase 6 table with a site).
create trigger invoice_lines_refuse_office before insert or update of site_id
  on public.invoice_lines for each row
  execute function private.refuse_office_site(
    'MLHO4', 'An office isn''t a client''s site, so it is never on an invoice.'
  );
alter table public.invoice_lines enable always trigger invoice_lines_refuse_office;

-- Row audits. The drafting and posting functions also write one event each with the actor.
create trigger invoices_audit after insert or update on public.invoices
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------------
-- 3. Row-level security and grants
-- ---------------------------------------------------------------------------

alter table public.invoices enable row level security;
alter table public.invoice_lines enable row level security;
alter table public.invoice_line_sources enable row level security;

create policy invoices_select on public.invoices for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));
create policy invoice_lines_select on public.invoice_lines for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));
create policy invoice_line_sources_select on public.invoice_line_sources for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));

revoke all on table public.invoices from anon, authenticated, service_role;
revoke all on table public.invoice_lines from anon, authenticated, service_role;
revoke all on table public.invoice_line_sources from anon, authenticated, service_role;
grant select on table public.invoices to authenticated, service_role;
grant select on table public.invoice_lines to authenticated, service_role;
grant select on table public.invoice_line_sources to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------

-- n / d rounded half up, for n >= 0 and d > 0, exactly (no float). The engine's roundHalfUp.
create function private.billing_div_half_up(p_n numeric, p_d numeric)
returns bigint
language sql
immutable
strict
set search_path = ''
as $$
  select div(2 * p_n + p_d, 2 * p_d)::bigint
$$;

revoke all on function private.billing_div_half_up(numeric, numeric) from public, anon, authenticated;

-- Plain text of p_min to p_max characters with no web address, or raises MLINH.
create function private.invoice_text(p_text text, p_min integer, p_max integer, p_message text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
begin
  if char_length(v_text) < p_min or char_length(v_text) > p_max
    or v_text ~ '[\x01-\x1f\x7f-\x9f<>]' or v_text ~* '(://|www\.)' then
    raise exception '%', p_message using errcode = 'MLINH';
  end if;
  return v_text;
end;
$$;

revoke all on function private.invoice_text(text, integer, integer, text) from public, anon, authenticated;

-- The server's caller: the secret key with no signed-in user, naming an actor who is a member of
-- the company in one of p_roles. Returns the actor.
create function private.invoice_server_actor(
  p_organisation_id uuid,
  p_actor uuid,
  p_roles text[],
  p_message text
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server writes invoice figures.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_actor is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor and m.role::text = any (p_roles)
  ) then
    raise exception '%', p_message using errcode = '42501';
  end if;
  return p_actor;
end;
$$;

revoke all on function private.invoice_server_actor(uuid, uuid, text[], text) from public, anon, authenticated;

-- The VAT treatment of an invoice of p_contract issued on p_on (src/lib/billing/vat.ts
-- resolveVatTreatment): not_registered, exempt, zero_rated, standard or not_charged.
create function private.invoice_vat_treatment(p_organisation_id uuid, p_contract_id uuid, p_on date)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not o.vat_registered or (o.vat_registered_from is not null and o.vat_registered_from > p_on)
      then 'not_registered'
    when c.vat_treatment <> 'standard' then c.vat_treatment
    when c.vat_applies then 'standard'
    else 'not_charged'
  end
  from public.organisations o
  join public.contracts c on c.organisation_id = o.id and c.id = p_contract_id
  where o.id = p_organisation_id
$$;

revoke all on function private.invoice_vat_treatment(uuid, uuid, date) from public, anon, authenticated;

-- The company's VAT version in force on p_on: (id, rate_bps). The company's first version is
-- copied in by ensure_vat_rate_core before drafting, so the id is never null for a draft.
create function private.invoice_vat_rate(p_organisation_id uuid, p_on date)
returns table (id uuid, rate_bps integer)
language sql
stable
security definer
set search_path = ''
as $$
  select v.id, v.rate_bps
  from public.vat_rates v
  where v.organisation_id = p_organisation_id
    and v.effective_from <= p_on
    and (v.effective_to is null or v.effective_to >= p_on)
$$;

revoke all on function private.invoice_vat_rate(uuid, date) from public, anon, authenticated;

-- The moment an issue date's bank account is read at: the end of that day in the company's time
-- zone, never later than now.
create function private.invoice_bank_moment(p_organisation_id uuid, p_on date)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select least(
    now(),
    ((p_on + 1)::timestamp at time zone coalesce(o.timezone, 'Africa/Lagos')) - interval '1 microsecond'
  )
  from public.organisations o
  where o.id = p_organisation_id
$$;

revoke all on function private.invoice_bank_moment(uuid, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The billed hooks, made real
-- ---------------------------------------------------------------------------

-- Is this Work Unit on a standing line of a POSTED invoice? Then its timesheet day can't be
-- reopened or disputed (MLINB) and the unit can't be cancelled. A unit on a draft isn't locked:
-- cancelling it makes the draft stale.
create or replace function private.work_unit_billed(p_organisation_id uuid, p_work_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.invoice_line_sources s
    join public.invoices i on i.organisation_id = s.organisation_id and i.id = s.invoice_id
    where s.organisation_id = p_organisation_id
      and s.work_unit_id = p_work_unit_id
      and s.kind = 'work_unit'
      and s.stands
      and i.lifecycle = 'posted'
  )
$$;

revoke all on function private.work_unit_billed(uuid, uuid) from public, anon, authenticated;

-- Is this Work Unit on any standing invoice line (a draft or posted)? Then it isn't unbilled.
create function private.work_unit_on_invoice(p_organisation_id uuid, p_work_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.invoice_line_sources s
    where s.organisation_id = p_organisation_id
      and s.work_unit_id = p_work_unit_id
      and s.kind = 'work_unit'
      and s.stands
  )
$$;

revoke all on function private.work_unit_on_invoice(uuid, uuid) from public, anon, authenticated;

-- The fixed-monthly day ranges of a contract on standing invoice lines (drafts and posted), each
-- bounded ([from, to + 1)). Uncallable by signed-in users.
create or replace function private.fixed_period_billed_ranges(p_organisation_id uuid, p_contract_id uuid)
returns setof daterange
language sql
stable
security definer
set search_path = ''
as $$
  select daterange(s.period_from, s.period_to, '[]')
  from public.invoice_line_sources s
  where s.organisation_id = p_organisation_id
    and s.contract_id = p_contract_id
    and s.kind = 'fixed_period'
    and s.stands
  order by s.period_from
$$;

revoke all on function private.fixed_period_billed_ranges(uuid, uuid) from public, anon, authenticated;

-- The Work Unit guard (6.1's latest version), with one change: shift work on a posted invoice
-- can't be cancelled either, whoever writes (MLINB), as reopen and dispute already refuse.
create or replace function private.work_units_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_moving constant text[] := array['status', 'cancelled_by_decision_id', 'cancelled_at'];
  v_job_moving constant text[] := array['status', 'cancelled_at', 'cancel_reason', 'cancelled_by'];
  v_kind text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'approved' or new.cancelled_by_decision_id is not null
      or new.cancel_reason is not null or new.cancelled_by is not null then
      raise exception 'A new Work Unit starts approved.' using errcode = 'MLTA0';
    end if;
    if new.kind = 'job' then
      -- A job's site is one of its contract's client sites, whoever writes it.
      if not exists (
        select 1
        from public.contract_sites cs
        join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
        where cs.organisation_id = new.organisation_id and cs.contract_id = new.contract_id
          and cs.site_id = new.site_id and s.kind = 'client'
      ) then
        raise exception 'A job''s site is one of its contract''s sites.' using errcode = 'MLJB4';
      end if;
      new.recorded_by := coalesce(private.session_uid(), new.recorded_by);
    end if;
    new.created_at := now();
    new.cancelled_at := null;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'A Work Unit is never deleted. Reopen its day to cancel it.' using errcode = 'MLTA0';
  end if;
  if old.kind = 'job' then
    if old.status <> 'approved' or new.status <> 'cancelled' or new.cancel_reason is null
      or (to_jsonb(new) - v_job_moving) is distinct from (to_jsonb(old) - v_job_moving) then
      raise exception 'A recorded job never changes, except to be cancelled once with a reason.'
        using errcode = 'MLTA0';
    end if;
    if private.work_unit_billed(old.organisation_id, old.id) then
      raise exception 'This job is on an invoice. Credit the invoice line first.'
        using errcode = 'MLINB';
    end if;
    new.cancelled_by := coalesce(private.session_uid(), new.cancelled_by);
    new.cancelled_at := now();
    return new;
  end if;
  if old.status <> 'approved' or new.status <> 'cancelled' or new.cancelled_by_decision_id is null
    or (to_jsonb(new) - v_moving) is distinct from (to_jsonb(old) - v_moving) then
    raise exception 'A Work Unit never changes, except to be cancelled once by reopening its day.'
      using errcode = 'MLTA0';
  end if;
  -- Slice 6.2: billed work is locked (decision 7), whoever writes.
  if private.work_unit_billed(old.organisation_id, old.id) then
    raise exception 'This day is on an invoice. Credit the invoice line first.'
      using errcode = 'MLINB';
  end if;
  -- The cancelling decision is the line's latest one (security review L3).
  select d.decision into v_kind
  from public.timesheet_decisions d
  where d.organisation_id = new.organisation_id
    and d.id = new.cancelled_by_decision_id
    and d.line_id = new.timesheet_line_id
    and d.seq = (
      select max(x.seq) from public.timesheet_decisions x
      where x.organisation_id = new.organisation_id and x.line_id = new.timesheet_line_id
    );
  if v_kind is null or v_kind not in ('reopened', 'disputed') then
    raise exception 'Only reopening its day cancels a Work Unit.' using errcode = 'MLTA0';
  end if;
  new.cancelled_at := now();
  return new;
end;
$$;

revoke all on function private.work_units_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. The unbilled read: units on any standing invoice line are billed (6.1's read, its latest
--    version, with that change and the count of open drafts)
-- ---------------------------------------------------------------------------

create or replace function private.unbilled_inputs(
  p_organisation_id uuid,
  p_up_to date,
  p_client_ids uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_contracts uuid[];
  v_result jsonb;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see unbilled work.' using errcode = '42501';
  end if;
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
$$;

-- ---------------------------------------------------------------------------
-- 7. The draft's inputs: what the server prices a draft from, and re-gathers before posting
-- ---------------------------------------------------------------------------

-- One contract and period, as on the issue date p_issue_date: the contract and its client's tax
-- settings, its rate cards, its approved billable Work Units in the period that are unbilled or
-- on p_invoice_id's own standing lines, the fixed day ranges on other standing lines, the VAT
-- registration and the version in force on the issue date, and what posting needs (the company's
-- TIN and names, the client's billing and ops contact counts, the terms, the bank account in
-- force on the issue date, masked, the latest posted issue date, the next number). Owner, admin,
-- finance and ops_manager, trusted session. No worker ids or names, no contact addresses, no
-- account numbers. Amounts as text of whole kobo.
create function private.invoice_draft_inputs(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_period_from date,
  p_period_to date,
  p_issue_date date,
  p_invoice_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
$$;

revoke all on function private.invoice_draft_inputs(uuid, uuid, date, date, date, uuid) from public, anon;
grant execute on function private.invoice_draft_inputs(uuid, uuid, date, date, date, uuid) to authenticated;

create function public.invoice_draft_inputs(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_period_from date,
  p_period_to date,
  p_issue_date date,
  p_invoice_id uuid default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.invoice_draft_inputs(
    p_organisation_id, p_contract_id, p_period_from, p_period_to, p_issue_date, p_invoice_id
  )
$$;

revoke all on function public.invoice_draft_inputs(uuid, uuid, date, date, date, uuid) from public, anon;
grant execute on function public.invoice_draft_inputs(uuid, uuid, date, date, date, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Writing a draft's figures (create and refresh share this)
-- ---------------------------------------------------------------------------

-- Writes p_draft's lines and sources onto invoice p_invoice_id (a draft with no lines) and
-- checks every figure. p_draft: {lines: [{position, kind, description, source_summary,
-- rate_line_id, rate_card_id, unit, quantity, manual_quantity, unit_rate_kobo, amount_kobo,
-- vatable, service_type, wht_rate_bps, expected_wht_kobo, manual_reason, disbursement,
-- sources: [{kind, work_unit_id, part, minutes, ot_minutes, from, to}]}], totals: {subtotal_kobo,
-- vatable_kobo, vat_kobo, total_kobo, expected_wht_kobo, expected_vat_withheld_kobo}}; kobo as
-- strings of digits. The invoice row already holds the contract, period, VAT treatment and rate
-- and the client's tax settings (checked by the caller). Raises MLIN7 (figures) or MLIN8
-- (a source that isn't billable or is billed). No role check: only the definers below call it.
create function private.write_invoice_draft_lines(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_draft jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.invoices%rowtype;
  v_contract public.contracts%rowtype;
  v_line jsonb;
  v_src jsonb;
  v_line_id uuid;
  v_kind text;
  v_unit text;
  v_amount bigint;
  v_rate bigint;
  v_wht bigint;
  v_bps integer;
  v_rl public.rate_card_lines%rowtype;
  v_card public.rate_cards%rowtype;
  v_u public.work_units%rowtype;
  v_site uuid;
  v_count integer;
  v_minutes bigint;
  v_jobs bigint;
  v_part text;
  v_from date;
  v_to date;
  v_dim integer;
  v_positions integer[] := '{}';
  v_sub bigint := 0;
  v_vatable bigint := 0;
  v_wht_sum bigint := 0;
  v_vat bigint;
  v_total jsonb;
  v_src_count integer := 0;
  v_mq integer;
begin
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = v_inv.contract_id;

  if p_draft is null or jsonb_typeof(p_draft) <> 'object'
    or jsonb_typeof(p_draft -> 'lines') <> 'array'
    or jsonb_typeof(p_draft -> 'totals') <> 'object' then
    raise exception 'The draft isn''t in the expected shape.' using errcode = 'MLIN7';
  end if;
  if jsonb_array_length(p_draft -> 'lines') = 0 then
    raise exception 'A draft needs at least one line.' using errcode = 'MLIN7';
  end if;
  if jsonb_array_length(p_draft -> 'lines') > 500 then
    raise exception 'A draft has at most 500 lines.' using errcode = 'MLIN7';
  end if;

  for v_line in select e from jsonb_array_elements(p_draft -> 'lines') e loop
    if jsonb_typeof(v_line) <> 'object' or jsonb_typeof(v_line -> 'sources') <> 'array'
      or (v_line ->> 'amount_kobo') !~ '^[0-9]{1,15}$'
      or (v_line ->> 'unit_rate_kobo') !~ '^[0-9]{1,15}$'
      or (v_line ->> 'expected_wht_kobo') !~ '^[0-9]{1,15}$'
      or (v_line ->> 'position') !~ '^[0-9]{1,3}$'
      or (v_line ->> 'wht_rate_bps') !~ '^[0-9]{1,4}$'
      or jsonb_typeof(v_line -> 'vatable') <> 'boolean' then
      raise exception 'A line isn''t in the expected shape.' using errcode = 'MLIN7';
    end if;
    v_kind := v_line ->> 'kind';
    v_unit := v_line ->> 'unit';
    v_amount := (v_line ->> 'amount_kobo')::bigint;
    v_rate := (v_line ->> 'unit_rate_kobo')::bigint;
    v_wht := (v_line ->> 'expected_wht_kobo')::bigint;
    v_bps := (v_line ->> 'wht_rate_bps')::integer;
    if (v_line ->> 'position')::integer = any (v_positions) then
      raise exception 'Two lines share a position.' using errcode = 'MLIN7';
    end if;
    v_positions := v_positions || (v_line ->> 'position')::integer;
    -- WHT once per line, on the amount before VAT, half up.
    if v_wht <> private.billing_div_half_up(v_amount::numeric * v_bps, 10000) then
      raise exception 'A line''s expected WHT isn''t its amount at its WHT rate.' using errcode = 'MLIN7';
    end if;
    v_site := null;
    v_mq := null;

    if v_kind = 'manual' then
      if jsonb_array_length(v_line -> 'sources') <> 0 then
        raise exception 'A manual line has no Work Units.' using errcode = 'MLIN7';
      end if;
      if (v_line ->> 'manual_quantity') !~ '^[0-9]{1,7}$' then
        raise exception 'A manual line needs a whole quantity.' using errcode = 'MLIN7';
      end if;
      v_mq := (v_line ->> 'manual_quantity')::integer;
      if v_rate <= 0 or v_amount <> v_mq::bigint * v_rate then
        raise exception 'A manual line''s amount is its quantity times its rate.' using errcode = 'MLIN7';
      end if;
      -- VAT follows the contract (a disbursement meeting all 4 conditions has none).
      if coalesce((v_line ->> 'disbursement')::boolean, false) = (v_line ->> 'vatable')::boolean then
        raise exception 'Only a disbursement is outside VAT.' using errcode = 'MLIN7';
      end if;
    else
      -- The rate line, on a rate card of this contract.
      select l.* into v_rl from public.rate_card_lines l
      where l.organisation_id = p_organisation_id and l.id = (v_line ->> 'rate_line_id')::uuid;
      select rc.* into v_card from public.rate_cards rc
      where rc.organisation_id = p_organisation_id and rc.id = (v_line ->> 'rate_card_id')::uuid;
      if v_rl.id is null or v_card.id is null or v_rl.rate_card_id <> v_card.id
        or v_card.contract_id <> v_inv.contract_id then
        raise exception 'A line''s rate isn''t on this contract''s rate card.' using errcode = 'MLIN7';
      end if;
      if (v_line ->> 'service_type') is distinct from v_rl.service_type or v_bps <> v_rl.wht_rate_bps
        or not (v_line ->> 'vatable')::boolean then
        raise exception 'A line''s service type, WHT rate or VAT doesn''t match its rate line.'
          using errcode = 'MLIN7';
      end if;
      if v_kind = 'overtime' then
        if v_rl.ot_rate_kobo is null or v_rate <> v_rl.ot_rate_kobo then
          raise exception 'An overtime line is at its rate line''s overtime rate.' using errcode = 'MLIN7';
        end if;
      elsif v_rate <> v_rl.rate_kobo or v_unit is distinct from v_rl.unit then
        raise exception 'A line is at its rate line''s rate and unit.' using errcode = 'MLIN7';
      end if;
      if jsonb_array_length(v_line -> 'sources') = 0 then
        raise exception 'A priced line names what it bills.' using errcode = 'MLIN7';
      end if;
    end if;

    -- A work line bills one site: its first Work Unit's (each source is checked against it).
    if v_kind in ('work', 'overtime', 'job') then
      select u.site_id into v_site from public.work_units u
      where u.organisation_id = p_organisation_id
        and u.id = (v_line -> 'sources' -> 0 ->> 'work_unit_id')::uuid;
      if v_site is null then
        raise exception 'A work line names its site through its Work Units.' using errcode = 'MLIN8';
      end if;
    end if;

    insert into public.invoice_lines (
      organisation_id, invoice_id, position, kind, description, source_summary, rate_line_id,
      rate_card_id, site_id, unit, quantity, manual_quantity, unit_rate_kobo, amount_kobo, vatable,
      service_type, wht_rate_bps, expected_wht_kobo, manual_reason, disbursement
    ) values (
      p_organisation_id, p_invoice_id, (v_line ->> 'position')::integer, v_kind,
      v_line ->> 'description', v_line ->> 'source_summary',
      case when v_kind = 'manual' then null else (v_line ->> 'rate_line_id')::uuid end,
      case when v_kind = 'manual' then null else (v_line ->> 'rate_card_id')::uuid end,
      v_site, v_unit, v_line ->> 'quantity', v_mq, v_rate, v_amount,
      (v_line ->> 'vatable')::boolean, v_line ->> 'service_type', v_bps, v_wht,
      case when v_kind = 'manual'
        then private.invoice_text(v_line ->> 'manual_reason', 3, 300,
          'Say why the line is added, in plain text of 3 to 300 characters.')
      end,
      coalesce((v_line ->> 'disbursement')::boolean, false)
    )
    returning id into v_line_id;

    v_count := 0;
    v_minutes := 0;
    v_jobs := 0;
    for v_src in select e from jsonb_array_elements(v_line -> 'sources') e loop
      v_src_count := v_src_count + 1;
      if v_src_count > 20000 then
        raise exception 'A draft bills at most 20,000 Work Units.' using errcode = 'MLIN7';
      end if;
      if v_kind = 'fixed' then
        if v_src ->> 'kind' <> 'fixed_period' then
          raise exception 'A monthly line bills a day range.' using errcode = 'MLIN7';
        end if;
        v_from := (v_src ->> 'from')::date;
        v_to := (v_src ->> 'to')::date;
        if v_contract.type <> 'fixed_monthly' or v_rl.unit <> 'month'
          or v_from < v_inv.period_from or v_to > v_inv.period_to or v_from > v_to
          or date_trunc('month', v_from) <> date_trunc('month', v_to)
          or v_card.effective_from > v_from
          or (v_card.effective_to is not null and v_card.effective_to < v_to)
          or v_from < coalesce(v_contract.go_live_date, v_contract.start_date)
          or (v_contract.end_date is not null and v_to > v_contract.end_date) then
          raise exception 'A monthly line''s days sit in one month, inside the period, the contract and its rate card.'
            using errcode = 'MLIN7';
        end if;
        -- rate x days, on cumulative days of the month, rounded half up (periods.ts).
        v_dim := extract(day from (date_trunc('month', v_from) + interval '1 month - 1 day'))::integer;
        if v_amount <> (
          case when extract(day from v_to)::integer = v_dim then v_rl.rate_kobo
            else private.billing_div_half_up(v_rl.rate_kobo::numeric * extract(day from v_to)::integer, v_dim) end
          - case when extract(day from v_from)::integer = 1 then 0
            else private.billing_div_half_up(v_rl.rate_kobo::numeric * (extract(day from v_from)::integer - 1), v_dim) end
        ) then
          raise exception 'A monthly line''s amount isn''t its share of the month.' using errcode = 'MLIN7';
        end if;
        if exists (
          select 1 from public.invoice_line_sources x
          join public.invoice_lines xl on xl.organisation_id = x.organisation_id and xl.id = x.line_id
          where x.organisation_id = p_organisation_id and x.invoice_id = p_invoice_id
            and x.kind = 'fixed_period' and xl.rate_line_id = v_rl.id
            and daterange(x.period_from, x.period_to, '[]') && daterange(v_from, v_to, '[]')
        ) then
          raise exception 'A monthly rate bills a day once.' using errcode = 'MLIN7';
        end if;
        insert into public.invoice_line_sources (
          organisation_id, invoice_id, line_id, contract_id, kind, period_from, period_to
        ) values (
          p_organisation_id, p_invoice_id, v_line_id, v_inv.contract_id, 'fixed_period', v_from, v_to
        );
        v_count := v_count + 1;
        continue;
      end if;

      if v_src ->> 'kind' <> 'work_unit' or (v_src ->> 'minutes') !~ '^[0-9]{1,4}$'
        or (v_src ->> 'ot_minutes') !~ '^[0-9]{1,4}$' then
        raise exception 'A line''s source isn''t a Work Unit.' using errcode = 'MLIN7';
      end if;
      v_part := case when v_kind = 'overtime' then 'overtime' else 'normal' end;
      select u.* into v_u from public.work_units u
      where u.organisation_id = p_organisation_id and u.id = (v_src ->> 'work_unit_id')::uuid
      for share;
      if v_u.id is null or v_u.contract_id <> v_inv.contract_id or v_u.status <> 'approved'
        or not v_u.billable
        or v_u.work_date not between v_inv.period_from and v_inv.period_to
        or not exists (
          select 1 from public.sites s
          where s.organisation_id = p_organisation_id and s.id = v_u.site_id and s.kind = 'client'
        ) then
        raise exception 'A Work Unit isn''t approved billable work of this contract in the period. Refresh the queue.'
          using errcode = 'MLIN8';
      end if;
      -- The line's rate card is the version in force on the unit's day, and its key is the
      -- unit's (the post's role and band, or the job's rate key).
      if v_card.effective_from > v_u.work_date
        or (v_card.effective_to is not null and v_card.effective_to < v_u.work_date)
        or (v_contract.end_date is not null and v_u.work_date > v_contract.end_date)
        or not exists (
          select 1
          from public.work_units u2
          left join public.posts p on p.organisation_id = u2.organisation_id and p.id = u2.post_id
          where u2.organisation_id = p_organisation_id and u2.id = v_u.id
            and private.rate_key_part(coalesce(p.role, u2.rate_role)) = private.rate_key_part(v_rl.role)
            and private.rate_key_part(coalesce(p.band, u2.rate_band)) = private.rate_key_part(v_rl.band)
            and u2.unit = v_rl.unit
        ) then
        raise exception 'A Work Unit is priced at a rate line that isn''t its own on its day.'
          using errcode = 'MLIN7';
      end if;
      if v_site is distinct from v_u.site_id then
        raise exception 'A line bills one site.' using errcode = 'MLIN7';
      end if;
      if v_part = 'normal' then
        if (v_src ->> 'minutes')::integer <> v_u.quantity_minutes or (v_src ->> 'ot_minutes')::integer <> 0
          or (v_u.kind <> 'job' and v_u.quantity_minutes = 0) then
          raise exception 'A source''s minutes aren''t its Work Unit''s.' using errcode = 'MLIN7';
        end if;
      elsif (v_src ->> 'minutes')::integer <> 0 or (v_src ->> 'ot_minutes')::integer <> v_u.ot_minutes
        or v_u.ot_minutes = 0 then
        raise exception 'An overtime source''s minutes aren''t its Work Unit''s overtime.' using errcode = 'MLIN7';
      end if;
      begin
        insert into public.invoice_line_sources (
          organisation_id, invoice_id, line_id, contract_id, kind, work_unit_id, part, minutes,
          ot_minutes
        ) values (
          p_organisation_id, p_invoice_id, v_line_id, v_inv.contract_id, 'work_unit', v_u.id, v_part,
          (v_src ->> 'minutes')::integer, (v_src ->> 'ot_minutes')::integer
        );
      exception when unique_violation then
        raise exception 'A Work Unit is already on another invoice. Refresh the queue.'
          using errcode = 'MLIN8';
      end;
      v_count := v_count + 1;
      v_minutes := v_minutes + case when v_part = 'normal' then v_u.quantity_minutes else v_u.ot_minutes end;
      v_jobs := v_jobs + coalesce(v_u.quantity, 1);
    end loop;

    -- The amount follows from the sources and the rate, rounded once (pricing.ts).
    if v_kind <> 'manual' and v_amount <> (case
      when v_kind = 'fixed' then v_amount
      when v_kind = 'overtime' or v_unit = 'hour' then private.billing_div_half_up(v_minutes::numeric * v_rate, 60)
      when v_unit = 'job' then v_jobs * v_rate
      else v_count::bigint * v_rate
    end) then
      raise exception 'A line''s amount doesn''t follow from its Work Units and rate.' using errcode = 'MLIN7';
    end if;
    if v_kind = 'fixed' and v_count <> 1 then
      raise exception 'A monthly line bills one day range.' using errcode = 'MLIN7';
    end if;

    v_sub := v_sub + v_amount;
    if (v_line ->> 'vatable')::boolean then
      v_vatable := v_vatable + v_amount;
    end if;
    v_wht_sum := v_wht_sum + v_wht;
  end loop;

  -- Totals: the sums, VAT once per invoice at the stored rate (standard only), WHT expected only
  -- from a client that deducts it, VAT withheld only by a client that withholds it.
  v_total := p_draft -> 'totals';
  if v_inv.vat_treatment <> 'standard' then
    v_vatable := 0;
  end if;
  v_vat := case when v_inv.vat_treatment = 'standard'
    then private.billing_div_half_up(v_vatable::numeric * v_inv.vat_rate_bps, 10000) else 0 end;
  if (v_total ->> 'subtotal_kobo') is distinct from v_sub::text
    or (v_total ->> 'vatable_kobo') is distinct from v_vatable::text
    or (v_total ->> 'vat_kobo') is distinct from v_vat::text
    or (v_total ->> 'total_kobo') is distinct from (v_sub + v_vat)::text
    or (v_total ->> 'expected_wht_kobo') is distinct from
      (case when v_inv.client_deducts_wht = 'expected' then v_wht_sum else 0 end)::text
    or (v_total ->> 'expected_vat_withheld_kobo') is distinct from
      (case when v_inv.client_withholds_vat then v_vat else 0 end)::text then
    raise exception 'The draft''s totals aren''t the sums of its lines with VAT once.'
      using errcode = 'MLIN7';
  end if;
  update public.invoices i
  set subtotal_kobo = v_sub, vatable_kobo = v_vatable, vat_kobo = v_vat, total_kobo = v_sub + v_vat,
      expected_wht_kobo = case when v_inv.client_deducts_wht = 'expected' then v_wht_sum else 0 end,
      expected_vat_withheld_kobo = case when v_inv.client_withholds_vat then v_vat else 0 end
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
end;
$$;

revoke all on function private.write_invoice_draft_lines(uuid, uuid, jsonb) from public, anon, authenticated;

-- Checks a draft's header (the contract, the period, the VAT treatment and rate on p_priced_on,
-- the client's tax settings and the hash) and returns the values to store. No role check.
create function private.invoice_draft_header(
  p_organisation_id uuid,
  p_draft jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(p_organisation_id);
  v_contract public.contracts%rowtype;
  v_client public.clients%rowtype;
  v_from date;
  v_to date;
  v_on date;
  v_treatment text;
  v_vat_id uuid;
  v_vat_bps integer;
  v_reason text;
begin
  if p_draft is null or jsonb_typeof(p_draft) <> 'object' then
    raise exception 'The draft isn''t in the expected shape.' using errcode = 'MLIN7';
  end if;
  if coalesce(p_draft ->> 'inputs_sha256', '') !~ '^[0-9a-f]{64}$' then
    raise exception 'The draft''s inputs hash isn''t a SHA-256.' using errcode = 'MLIN7';
  end if;
  begin
    v_from := (p_draft ->> 'period_from')::date;
    v_to := (p_draft ->> 'period_to')::date;
    v_on := (p_draft ->> 'priced_on')::date;
  exception when others then
    raise exception 'The draft''s dates aren''t dates.' using errcode = 'MLIN7';
  end;
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = (p_draft ->> 'contract_id')::uuid
  for share;
  if not found then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if v_contract.status not in ('active', 'ended') or v_contract.go_live_date is null then
    raise exception 'Only a live or ended contract is invoiced.' using errcode = 'MLIN7';
  end if;
  if v_from is null or v_to is null or v_from > v_to or v_to > v_today
    or v_from < v_contract.go_live_date or v_to - v_from > 400 then
    raise exception 'The period sits inside the contract, up to today.' using errcode = 'MLIN7';
  end if;
  if v_on is null or v_on > v_today or v_on < v_today - 7 then
    raise exception 'A draft is priced for an issue date up to 7 days back.' using errcode = 'MLINA';
  end if;
  select cl.* into v_client from public.clients cl
  where cl.organisation_id = p_organisation_id and cl.id = v_contract.client_id
  for share;
  -- The VAT treatment and rate on the issue date, and the client's tax settings, worked out
  -- again here: they must be what the draft was priced with.
  v_treatment := private.invoice_vat_treatment(p_organisation_id, v_contract.id, v_on);
  select r.id, r.rate_bps into v_vat_id, v_vat_bps
  from private.invoice_vat_rate(p_organisation_id, v_on) r;
  if v_vat_bps is null then
    raise exception 'No VAT rate is in force on the issue date.' using errcode = 'MLIN7';
  end if;
  if (p_draft ->> 'vat_treatment') is distinct from v_treatment
    or (p_draft ->> 'vat_rate_bps') is distinct from v_vat_bps::text
    or (p_draft ->> 'client_deducts_wht') is distinct from v_client.deducts_wht
    or (p_draft ->> 'client_withholds_vat') is distinct from v_client.withholds_vat::text then
    raise exception 'The VAT or the client''s tax settings changed. Refresh and try again.'
      using errcode = 'MLIN9';
  end if;
  if v_treatment in ('exempt', 'zero_rated') and v_contract.vat_reference is null then
    raise exception 'This contract''s VAT exemption has no reference. Add it on the contract first.'
      using errcode = 'MLIN7';
  end if;
  if nullif(btrim(coalesce(p_draft ->> 'billed_early_reason', '')), '') is not null then
    v_reason := private.invoice_text(p_draft ->> 'billed_early_reason', 3, 300,
      'Say why the running period is billed early, in plain text of 3 to 300 characters.');
  end if;
  return jsonb_build_object(
    'contract_id', v_contract.id,
    'client_id', v_contract.client_id,
    'period_from', v_from,
    'period_to', v_to,
    'priced_on', v_on,
    'billed_early_reason', v_reason,
    'vat_treatment', v_treatment,
    'vat_rate_id', v_vat_id,
    'vat_rate_bps', v_vat_bps,
    'vat_reference', case when v_treatment in ('exempt', 'zero_rated') then v_contract.vat_reference end,
    'client_deducts_wht', v_client.deducts_wht,
    'client_withholds_vat', v_client.withholds_vat,
    'inputs_sha256', p_draft ->> 'inputs_sha256'
  );
end;
$$;

revoke all on function private.invoice_draft_header(uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. create_invoice_drafts, refresh_invoice_draft, discard_invoice_draft
-- ---------------------------------------------------------------------------

-- Creates one draft per entry of p_drafts (the server's engine output; see
-- write_invoice_draft_lines for the shape, plus contract_id, period_from, period_to, priced_on,
-- billed_early_reason, vat_treatment, vat_rate_bps, client_deducts_wht, client_withholds_vat and
-- inputs_sha256), in one transaction. Secret key only, naming the actor (owner, finance or
-- ops_manager). Returns {invoice_ids: [...]}.
create function private.create_invoice_drafts(
  p_organisation_id uuid,
  p_actor uuid,
  p_drafts jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_draft jsonb;
  v_head jsonb;
  v_id uuid;
  v_ids uuid[] := '{}';
begin
  perform private.invoice_server_actor(
    p_organisation_id, p_actor, array['owner', 'finance', 'ops_manager'],
    'Only an owner, Finance or an operations manager drafts invoices.'
  );
  if p_drafts is null or jsonb_typeof(p_drafts) <> 'array' or jsonb_array_length(p_drafts) = 0
    or jsonb_array_length(p_drafts) > 200 then
    raise exception 'Draft 1 to 200 invoices at a time.' using errcode = '22023';
  end if;
  perform private.ensure_vat_rate_core(p_organisation_id);
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.invoice_write', 'on', true);

  for v_draft in select e from jsonb_array_elements(p_drafts) e loop
    v_head := private.invoice_draft_header(p_organisation_id, v_draft);
    begin
      insert into public.invoices (
        organisation_id, client_id, contract_id, period_from, period_to, billed_early_reason,
        lifecycle, priced_on, vat_treatment, vat_rate_id, vat_rate_bps, vat_reference,
        client_deducts_wht, client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo,
        total_kobo, expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by
      ) values (
        p_organisation_id, (v_head ->> 'client_id')::uuid, (v_head ->> 'contract_id')::uuid,
        (v_head ->> 'period_from')::date, (v_head ->> 'period_to')::date,
        v_head ->> 'billed_early_reason', 'draft', (v_head ->> 'priced_on')::date,
        v_head ->> 'vat_treatment', (v_head ->> 'vat_rate_id')::uuid,
        (v_head ->> 'vat_rate_bps')::integer, v_head ->> 'vat_reference',
        v_head ->> 'client_deducts_wht', (v_head ->> 'client_withholds_vat')::boolean,
        0, 0, 0, 0, 0, 0, v_head ->> 'inputs_sha256', p_actor
      )
      returning id into v_id;
    exception when exclusion_violation then
      raise exception 'A draft for this contract and period already exists. Open it and refresh it.'
        using errcode = 'MLING';
    end;
    perform private.write_invoice_draft_lines(p_organisation_id, v_id, v_draft);
    v_ids := v_ids || v_id;
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
    select p_organisation_id, p_actor, 'invoice.drafted', 'invoices', v_id, null,
      jsonb_build_object(
        'contract_id', i.contract_id, 'period_from', i.period_from, 'period_to', i.period_to,
        'lines', (select count(*) from public.invoice_lines l where l.invoice_id = i.id),
        'subtotal_kobo', i.subtotal_kobo::text, 'vat_kobo', i.vat_kobo::text,
        'total_kobo', i.total_kobo::text, 'inputs_sha256', i.inputs_sha256,
        'billed_early', i.billed_early_reason is not null
      )
    from public.invoices i where i.id = v_id;
  end loop;
  perform set_config('metalira.invoice_write', '', true);
  return jsonb_build_object('invoice_ids', to_jsonb(v_ids));
end;
$$;

revoke all on function private.create_invoice_drafts(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function private.create_invoice_drafts(uuid, uuid, jsonb) to service_role;

create function public.create_invoice_drafts(p_organisation_id uuid, p_actor uuid, p_drafts jsonb)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.create_invoice_drafts(p_organisation_id, p_actor, p_drafts) $$;

revoke all on function public.create_invoice_drafts(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.create_invoice_drafts(uuid, uuid, jsonb) to service_role;

-- Replaces a draft's figures, lines and hash with p_draft (the server re-priced it: "Refresh
-- draft", or a manual line added or removed). p_expected_sha256 is the hash the server read the
-- draft with: a draft changed since is refused (MLIN9). p_event names why ('refreshed',
-- 'manual_line_added', 'manual_line_removed'). Secret key only, naming the actor (owner, finance
-- or ops_manager). Returns {invoice_id, inputs_sha256}.
create function private.refresh_invoice_draft(
  p_organisation_id uuid,
  p_actor uuid,
  p_invoice_id uuid,
  p_expected_sha256 text,
  p_draft jsonb,
  p_event text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.invoices%rowtype;
  v_head jsonb;
  v_before jsonb;
begin
  perform private.invoice_server_actor(
    p_organisation_id, p_actor, array['owner', 'finance', 'ops_manager'],
    'Only an owner, Finance or an operations manager changes draft invoices.'
  );
  if p_event is null or p_event not in ('refreshed', 'manual_line_added', 'manual_line_removed') then
    raise exception 'Say what changed.' using errcode = '22023';
  end if;
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'draft' then
    raise exception 'Only a draft changes. This invoice is %.', v_inv.lifecycle using errcode = 'MLINF';
  end if;
  if p_expected_sha256 is distinct from v_inv.inputs_sha256 then
    raise exception 'Someone changed this draft while you were looking at it. Reload it.'
      using errcode = 'MLIN9';
  end if;
  v_head := private.invoice_draft_header(p_organisation_id, p_draft);
  if (v_head ->> 'contract_id')::uuid <> v_inv.contract_id
    or (v_head ->> 'period_from')::date <> v_inv.period_from
    or (v_head ->> 'period_to')::date <> v_inv.period_to then
    raise exception 'A refresh keeps the contract and the period.' using errcode = 'MLIN7';
  end if;
  v_before := jsonb_build_object(
    'subtotal_kobo', v_inv.subtotal_kobo::text, 'vat_kobo', v_inv.vat_kobo::text,
    'total_kobo', v_inv.total_kobo::text, 'inputs_sha256', v_inv.inputs_sha256
  );
  perform private.ensure_vat_rate_core(p_organisation_id);
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.invoice_write', 'on', true);
  delete from public.invoice_line_sources s
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id;
  delete from public.invoice_lines l
  where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id;
  update public.invoices i
  set priced_on = (v_head ->> 'priced_on')::date,
      vat_treatment = v_head ->> 'vat_treatment',
      vat_rate_id = (v_head ->> 'vat_rate_id')::uuid,
      vat_rate_bps = (v_head ->> 'vat_rate_bps')::integer,
      vat_reference = v_head ->> 'vat_reference',
      client_deducts_wht = v_head ->> 'client_deducts_wht',
      client_withholds_vat = (v_head ->> 'client_withholds_vat')::boolean,
      inputs_sha256 = v_head ->> 'inputs_sha256',
      refreshed_by = p_actor,
      refreshed_at = now(),
      subtotal_kobo = 0, vatable_kobo = 0, vat_kobo = 0, total_kobo = 0, expected_wht_kobo = 0,
      expected_vat_withheld_kobo = 0
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  perform private.write_invoice_draft_lines(p_organisation_id, p_invoice_id, p_draft);
  perform set_config('metalira.invoice_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  select p_organisation_id, p_actor, 'invoice.draft_' || p_event, 'invoices', i.id, v_before,
    jsonb_build_object(
      'lines', (select count(*) from public.invoice_lines l where l.invoice_id = i.id),
      'subtotal_kobo', i.subtotal_kobo::text, 'vat_kobo', i.vat_kobo::text,
      'total_kobo', i.total_kobo::text, 'inputs_sha256', i.inputs_sha256
    )
  from public.invoices i where i.id = p_invoice_id;
  return jsonb_build_object('invoice_id', p_invoice_id, 'inputs_sha256', v_head ->> 'inputs_sha256');
end;
$$;

revoke all on function private.refresh_invoice_draft(uuid, uuid, uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function private.refresh_invoice_draft(uuid, uuid, uuid, text, jsonb, text) to service_role;

create function public.refresh_invoice_draft(
  p_organisation_id uuid,
  p_actor uuid,
  p_invoice_id uuid,
  p_expected_sha256 text,
  p_draft jsonb,
  p_event text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.refresh_invoice_draft(
    p_organisation_id, p_actor, p_invoice_id, p_expected_sha256, p_draft, p_event
  )
$$;

revoke all on function public.refresh_invoice_draft(uuid, uuid, uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.refresh_invoice_draft(uuid, uuid, uuid, text, jsonb, text) to service_role;

-- Discards a draft with a reason: it keeps no number, its sources stop standing and its work is
-- unbilled again. Owner, finance or ops_manager, trusted session. Returns {invoice_id}.
create function private.discard_invoice_draft(
  p_organisation_id uuid,
  p_invoice_id uuid,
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
  v_inv public.invoices%rowtype;
  v_reason text;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance', 'ops_manager']) then
    raise exception 'Only an owner, Finance or an operations manager discards draft invoices.'
      using errcode = '42501';
  end if;
  v_reason := private.invoice_text(p_reason, 3, 500,
    'Say why in plain text, 3 to 500 characters, without web addresses.');
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'draft' then
    raise exception 'Only a draft is discarded. A posted invoice is credited.' using errcode = 'MLINF';
  end if;
  perform set_config('metalira.invoice_write', 'on', true);
  update public.invoices i
  set lifecycle = 'discarded', discarded_by = v_uid, discarded_at = now(), discard_reason = v_reason
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  update public.invoice_line_sources s
  set stands = false
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id and s.stands;
  perform set_config('metalira.invoice_write', '', true);
  perform private.log_audit_impl(
    p_organisation_id, 'invoice.draft_discarded', 'invoices', p_invoice_id,
    jsonb_build_object('lifecycle', 'draft', 'total_kobo', v_inv.total_kobo::text),
    jsonb_build_object('lifecycle', 'discarded'),
    v_reason
  );
  return jsonb_build_object('invoice_id', p_invoice_id);
end;
$$;

revoke all on function private.discard_invoice_draft(uuid, uuid, text) from public, anon;
grant execute on function private.discard_invoice_draft(uuid, uuid, text) to authenticated;

create function public.discard_invoice_draft(p_organisation_id uuid, p_invoice_id uuid, p_reason text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.discard_invoice_draft(p_organisation_id, p_invoice_id, p_reason) $$;

revoke all on function public.discard_invoice_draft(uuid, uuid, text) from public, anon;
grant execute on function public.discard_invoice_draft(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. post_invoice
-- ---------------------------------------------------------------------------

-- Posts a draft on p_issue_date (today, or up to 7 days back, never before the latest posted
-- invoice's issue date). p_inputs_sha256 is the hash the server got when it re-gathered the
-- inputs and priced the draft again for that issue date (as the actor, through
-- invoice_draft_inputs); a different hash is refused (MLIN9). Secret key only, naming the actor
-- (owner or finance). Returns {invoice_id, number, issue_date, due_date, total_kobo}.
create function private.post_invoice(
  p_organisation_id uuid,
  p_actor uuid,
  p_invoice_id uuid,
  p_issue_date date,
  p_inputs_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.invoices%rowtype;
  v_org public.organisations%rowtype;
  v_client public.clients%rowtype;
  v_contract public.contracts%rowtype;
  v_today date;
  v_latest date;
  v_number text;
  v_value bigint;
  v_terms integer;
  v_bank uuid;
  v_vat_id uuid;
  v_vat_bps integer;
  v_bad integer;
begin
  perform private.invoice_server_actor(
    p_organisation_id, p_actor, array['owner', 'finance'],
    'Only an owner or Finance posts invoices.'
  );
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'draft' then
    raise exception 'This invoice is already %.', v_inv.lifecycle using errcode = 'MLINF';
  end if;
  -- The contract row first, then the advisory lock, in the order add_rate_card_version takes them
  -- (contract FOR UPDATE, then the lock): one posting or backdated rate change at a time.
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = v_inv.contract_id
  for share;
  perform pg_advisory_xact_lock(hashtextextended('invoice_contract:' || v_inv.contract_id::text, 0));
  if p_inputs_sha256 is null or p_inputs_sha256 <> v_inv.inputs_sha256 then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_issue_date is null or p_issue_date > v_today or p_issue_date < v_today - 7 then
    raise exception 'The issue date is today or up to 7 days back.' using errcode = 'MLINA';
  end if;
  if p_issue_date < v_inv.period_to then
    raise exception 'The issue date can''t be before the period ends (%).',
      to_char(v_inv.period_to, 'FMDD Mon YYYY') using errcode = 'MLINA';
  end if;

  select cl.* into v_client from public.clients cl
  where cl.organisation_id = p_organisation_id and cl.id = v_inv.client_id
  for share;

  -- The sources, under row locks: still approved billable work, with the minutes billed, each
  -- day still under the line's rate card version. A reopen waits for this posting, then refuses.
  perform 1 from public.work_units u
  where u.organisation_id = p_organisation_id
    and u.id in (
      select s.work_unit_id from public.invoice_line_sources s
      where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
        and s.kind = 'work_unit'
    )
  order by u.id
  for share of u;
  select count(*) into v_bad
  from public.invoice_line_sources s
  join public.invoice_lines l on l.organisation_id = s.organisation_id and l.id = s.line_id
  join public.rate_cards rc on rc.organisation_id = l.organisation_id and rc.id = l.rate_card_id
  left join public.work_units u on u.organisation_id = s.organisation_id and u.id = s.work_unit_id
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
    and (
      (s.kind = 'work_unit' and (
        u.status <> 'approved' or not u.billable
        or (s.part = 'normal' and s.minutes <> u.quantity_minutes)
        or (s.part = 'overtime' and s.ot_minutes <> u.ot_minutes)
        or rc.effective_from > u.work_date
        or (rc.effective_to is not null and rc.effective_to < u.work_date)
        or (v_contract.end_date is not null and u.work_date > v_contract.end_date)
      ))
      or (s.kind = 'fixed_period' and (
        rc.effective_from > s.period_from
        or (rc.effective_to is not null and rc.effective_to < s.period_to)
        or (v_contract.end_date is not null and s.period_to > v_contract.end_date)
      ))
    );
  if v_bad > 0 then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;

  -- The VAT treatment and rate on the issue date, and the client's tax settings, are the draft's.
  select r.id, r.rate_bps into v_vat_id, v_vat_bps
  from private.invoice_vat_rate(p_organisation_id, p_issue_date) r;
  if private.invoice_vat_treatment(p_organisation_id, v_inv.contract_id, p_issue_date)
      is distinct from v_inv.vat_treatment
    or v_vat_bps is distinct from v_inv.vat_rate_bps
    or v_client.deducts_wht <> v_inv.client_deducts_wht
    or v_client.withholds_vat <> v_inv.client_withholds_vat
    or (v_inv.vat_treatment in ('exempt', 'zero_rated')
        and v_contract.vat_reference is distinct from v_inv.vat_reference) then
    raise exception 'The VAT or the client''s tax settings on that issue date aren''t the draft''s: refresh it.'
      using errcode = 'MLIN9';
  end if;

  select o.* into v_org from public.organisations o where o.id = p_organisation_id;
  if v_org.tin is null then
    raise exception 'Add your company''s TIN in Settings > Company first: every invoice prints it.'
      using errcode = 'MLINC';
  end if;
  if not exists (
    select 1 from public.client_contacts cc
    where cc.organisation_id = p_organisation_id and cc.client_id = v_inv.client_id
      and cc.status = 'active' and cc.role in ('billing', 'ops')
  ) then
    raise exception 'Add a billing contact for this client first.' using errcode = 'MLIND';
  end if;
  select a.id into v_bank
  from private.org_bank_account_in_force(
    p_organisation_id, private.invoice_bank_moment(p_organisation_id, p_issue_date)
  ) a;
  if v_bank is null then
    raise exception 'Your company has no bank account in force on that day. Add it in Settings first.'
      using errcode = 'MLINE';
  end if;

  -- The number, inside this transaction: the sequence row stays locked until commit, so postings
  -- are one at a time and a refusal after this point gives the number back.
  v_number := private.next_billing_number(p_organisation_id, 'invoice');
  v_value := substring(v_number from '[0-9]+$')::bigint;
  select max(i.issue_date) into v_latest
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.lifecycle = 'posted';
  if v_latest is not null and p_issue_date < v_latest then
    raise exception 'The issue date can''t be before the latest posted invoice''s (%).',
      to_char(v_latest, 'FMDD Mon YYYY') using errcode = 'MLINA';
  end if;
  v_terms := coalesce(v_contract.billing_terms_days, v_client.billing_terms_days, v_org.payment_terms_days);

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.invoice_write', 'on', true);
  update public.invoices i
  set lifecycle = 'posted',
      number = v_number,
      number_value = v_value,
      issue_date = p_issue_date,
      terms_days = v_terms,
      due_date = p_issue_date + v_terms,
      organisation_bank_account_id = v_bank,
      -- The version in force on the issue date (the rate is the draft's, checked above).
      vat_rate_id = v_vat_id,
      supplier_legal_name = coalesce(v_org.legal_name, v_org.name),
      supplier_trading_name = v_org.trading_name,
      supplier_rc_number = v_org.rc_number,
      supplier_tin = v_org.tin,
      supplier_address = v_org.address,
      client_legal_name = coalesce(v_client.legal_name, v_client.name),
      client_address = v_client.billing_address,
      client_tin = v_client.tin,
      contract_reference = v_contract.reference,
      contract_name = v_contract.name,
      posted_by = p_actor,
      posted_at = now()
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  perform set_config('metalira.invoice_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'invoice.posted', 'invoices', p_invoice_id,
    jsonb_build_object('lifecycle', 'draft'),
    jsonb_build_object(
      'lifecycle', 'posted', 'number', v_number, 'issue_date', p_issue_date,
      'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text,
      'inputs_sha256', v_inv.inputs_sha256
    )
  );
  return jsonb_build_object(
    'invoice_id', p_invoice_id, 'number', v_number, 'issue_date', p_issue_date,
    'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text
  );
end;
$$;

revoke all on function private.post_invoice(uuid, uuid, uuid, date, text) from public, anon, authenticated;
grant execute on function private.post_invoice(uuid, uuid, uuid, date, text) to service_role;

create function public.post_invoice(
  p_organisation_id uuid,
  p_actor uuid,
  p_invoice_id uuid,
  p_issue_date date,
  p_inputs_sha256 text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.post_invoice(p_organisation_id, p_actor, p_invoice_id, p_issue_date, p_inputs_sha256)
$$;

revoke all on function public.post_invoice(uuid, uuid, uuid, date, text) from public, anon, authenticated;
grant execute on function public.post_invoice(uuid, uuid, uuid, date, text) to service_role;

-- ---------------------------------------------------------------------------
-- 11. Backdated rate cards (decision 27)
-- ---------------------------------------------------------------------------

-- The earliest day a new rate card version of a live contract may start: the day after the
-- latest period posted for it once it has a posted invoice, else today.
create function private.rate_card_earliest_start(p_organisation_id uuid, p_contract_id uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select max(i.period_to) + 1 from public.invoices i
      where i.organisation_id = p_organisation_id and i.contract_id = p_contract_id
        and i.lifecycle = 'posted'
    ),
    private.org_today(p_organisation_id)
  )
$$;

revoke all on function private.rate_card_earliest_start(uuid, uuid) from public, anon, authenticated;
-- The rate card guard runs as the caller: the secret key's writes need it too.
grant execute on function private.rate_card_earliest_start(uuid, uuid) to service_role;

-- For the rate card form: the earliest start (owner, admin, finance, ops_manager).
create function private.rate_card_earliest_start_for_user(p_organisation_id uuid, p_contract_id uuid)
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see rate cards.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.contracts c
    where c.organisation_id = p_organisation_id and c.id = p_contract_id
  ) then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  return private.rate_card_earliest_start(p_organisation_id, p_contract_id);
end;
$$;

revoke all on function private.rate_card_earliest_start_for_user(uuid, uuid) from public, anon;
grant execute on function private.rate_card_earliest_start_for_user(uuid, uuid) to authenticated;

create function public.rate_card_earliest_start(p_organisation_id uuid, p_contract_id uuid)
returns date
language sql
stable
security invoker
set search_path = ''
as $$ select private.rate_card_earliest_start_for_user(p_organisation_id, p_contract_id) $$;

revoke all on function public.rate_card_earliest_start(uuid, uuid) from public, anon;
grant execute on function public.rate_card_earliest_start(uuid, uuid) to authenticated;

-- The rate card guard (2.4), with the start floor of decision 27: a version of a live contract
-- starts on or after rate_card_earliest_start (today until the contract has a posted invoice, then
-- the day after the latest posted period); a version in force closes no earlier than the day
-- before that floor (or yesterday), and never before the last day a posted invoice line billed
-- under it (MLRC9).
create or replace function private.rate_cards_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_contract uuid := coalesce(new.contract_id, old.contract_id);
  v_org uuid := coalesce(new.organisation_id, old.organisation_id);
  v_today date := private.org_today(v_org);
  v_floor date;
  v_status text;
  v_start date;
  v_end date;
  v_used date;
begin
  select c.status, c.start_date, c.end_date into v_status, v_start, v_end
  from public.contracts c
  where c.id = v_contract;

  if tg_op = 'UPDATE' and (
    new.contract_id is distinct from old.contract_id
    or new.organisation_id is distinct from old.organisation_id
  ) then
    raise exception 'A rate card can''t move to another contract.' using errcode = 'MLRC1';
  end if;

  if tg_op in ('INSERT', 'UPDATE') and v_start is not null and (
    new.effective_from < v_start
    or (v_end is not null and coalesce(new.effective_to, new.effective_from) > v_end)
    or (v_end is not null and new.effective_from > v_end)
  ) then
    raise exception 'A rate card must sit inside the contract''s dates.' using errcode = 'MLRC4';
  end if;

  if v_status = 'draft' then
    return coalesce(new, old);
  end if;
  if v_status = 'ended' then
    raise exception 'This contract has ended and its rate card can''t change.' using errcode = 'MLRC6';
  end if;

  v_floor := private.rate_card_earliest_start(v_org, v_contract);

  if tg_op = 'INSERT' then
    if new.effective_from < v_floor then
      raise exception 'A rate change starts on % or later.', to_char(v_floor, 'FMDD Mon YYYY')
        using errcode = 'MLRC2';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.effective_from <= v_today then
      raise exception 'This rate card is already in force and can''t be removed.' using errcode = 'MLRC1';
    end if;
    if exists (select 1 from public.invoice_lines l where l.rate_card_id = old.id) then
      raise exception 'An invoice uses this rate card, so it is kept.' using errcode = 'MLRC9';
    end if;
    if exists (
      select 1 from public.rate_cards r
      where r.contract_id = old.contract_id and r.effective_from > old.effective_from
    ) then
      raise exception 'A later rate change is scheduled after this one. Cancel that one first.'
        using errcode = 'MLRC1';
    end if;
    return old;
  end if;

  if new.effective_to is distinct from old.effective_to and exists (
    select 1 from public.rate_cards r
    where r.contract_id = old.contract_id and r.effective_from > old.effective_from
  ) then
    raise exception 'A later rate card follows this one, so its end date can''t change. Cancel the later one first.'
      using errcode = 'MLRC1';
  end if;

  if new.effective_from is distinct from old.effective_from then
    raise exception 'A rate card''s start date can''t move. Cancel it and add it again from the new date.'
      using errcode = 'MLRC1';
  end if;

  if new.effective_to is distinct from old.effective_to and new.effective_to is not null then
    -- Never before the last day a posted invoice line billed under this version.
    select greatest(
      (select max(u.work_date)
       from public.invoice_lines l
       join public.invoices i on i.organisation_id = l.organisation_id and i.id = l.invoice_id
       join public.invoice_line_sources s on s.organisation_id = l.organisation_id and s.line_id = l.id
       join public.work_units u on u.organisation_id = s.organisation_id and u.id = s.work_unit_id
       where l.rate_card_id = old.id and i.lifecycle = 'posted' and s.kind = 'work_unit'),
      (select max(s.period_to)
       from public.invoice_lines l
       join public.invoices i on i.organisation_id = l.organisation_id and i.id = l.invoice_id
       join public.invoice_line_sources s on s.organisation_id = l.organisation_id and s.line_id = l.id
       where l.rate_card_id = old.id and i.lifecycle = 'posted' and s.kind = 'fixed_period')
    ) into v_used;
    if v_used is not null and new.effective_to < v_used then
      raise exception 'A posted invoice billed % at these rates, so this version runs to then at least.',
        to_char(v_used, 'FMDD Mon YYYY') using errcode = 'MLRC9';
    end if;
  end if;

  if old.effective_from <= v_today then
    if new.note is distinct from old.note or new.created_at is distinct from old.created_at
      or new.created_by is distinct from old.created_by then
      raise exception 'This rate card is already in force and can''t be changed. Add a new version instead.'
        using errcode = 'MLRC1';
    end if;
    if new.effective_to is distinct from old.effective_to then
      if old.effective_to is not null and old.effective_to < v_today then
        raise exception 'This rate card has ended and can''t be changed.' using errcode = 'MLRC1';
      end if;
      if new.effective_to is not null and new.effective_to < least(v_today - 1, v_floor - 1) then
        if least(v_today - 1, v_floor - 1) = v_today - 1 then
          raise exception 'A rate card in force can be closed from yesterday at the earliest.'
            using errcode = 'MLRC1';
        end if;
        raise exception 'A rate card in force can be closed from % at the earliest.',
          to_char(v_floor - 1, 'FMDD Mon YYYY') using errcode = 'MLRC1';
      end if;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.rate_cards_guard() from public, anon, authenticated;

-- add_rate_card_version (2.5's latest version), with the start floor of decision 27 instead of
-- "today or later". Nothing else changes.
create or replace function private.add_rate_card_version(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_effective_from date,
  p_lines jsonb,
  p_note text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_card uuid;
  v_previous uuid;
  v_previous_to date;
  v_missing text;
  v_floor date;
begin
  v_status := private.lock_contract_for_rates(
    p_organisation_id, p_contract_id, array['owner', 'admin', 'ops_manager']
  );
  if v_status = 'ended' then
    raise exception 'This contract has ended and its rates can''t change.' using errcode = 'MLRC6';
  end if;
  if p_effective_from is null then
    raise exception 'Choose the date the new rates start.' using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'Add at least one rate line.' using errcode = 'MLRC8';
  end if;

  select r.id, r.effective_to into v_previous, v_previous_to
  from public.rate_cards r
  where r.contract_id = p_contract_id
  order by r.effective_from desc
  limit 1;
  if v_previous is null then
    raise exception 'This contract has no rate card yet. Add the first one.' using errcode = 'MLRC7';
  end if;
  if exists (
    select 1 from public.rate_cards r
    where r.contract_id = p_contract_id and r.effective_from >= p_effective_from
  ) then
    raise exception 'A rate card from this date or later already exists. Cancel it first.'
      using errcode = 'MLRC3';
  end if;
  if v_status <> 'draft' then
    -- Decision 27: back to the day after the latest posted period once one is posted.
    perform pg_advisory_xact_lock(hashtextextended('invoice_contract:' || p_contract_id::text, 0));
    v_floor := private.rate_card_earliest_start(p_organisation_id, p_contract_id);
    if p_effective_from < v_floor then
      raise exception 'A rate change starts on % or later.', to_char(v_floor, 'FMDD Mon YYYY')
        using errcode = 'MLRC2';
    end if;
  end if;

  select string_agg(k.role || ' · ' || k.band || ' (' || k.unit || ')', ', ')
  into v_missing
  from private.rate_card_open_post_keys(p_organisation_id, p_contract_id) k
  where not exists (
    select 1 from jsonb_array_elements(p_lines) l
    where private.rate_key_part(l.value ->> 'role') = private.rate_key_part(k.role)
      and private.rate_key_part(coalesce(nullif(btrim(l.value ->> 'band'), ''), 'standard'))
        = private.rate_key_part(k.band)
      and l.value ->> 'unit' = k.unit
  );
  if v_missing is not null then
    raise exception 'The new rates leave out %, which open posts need.', v_missing
      using errcode = 'MLRC5';
  end if;

  update public.rate_cards r
  set effective_to = p_effective_from - 1
  where r.id = v_previous;

  insert into public.rate_cards (organisation_id, contract_id, effective_from, effective_to, note)
  values (
    p_organisation_id, p_contract_id, p_effective_from, v_previous_to, nullif(btrim(p_note), '')
  )
  returning id into v_card;
  perform private.rate_card_insert_lines(p_organisation_id, v_card, p_lines);

  perform private.log_audit_impl(
    p_organisation_id, 'rate_card.version_added', 'rate_cards', v_card,
    jsonb_build_object(
      'closes', v_previous, 'effective_to_before', v_previous_to,
      'effective_to_after', p_effective_from - 1
    ),
    private.rate_card_snapshot(v_card), null
  );
  return v_card;
end;
$$;
