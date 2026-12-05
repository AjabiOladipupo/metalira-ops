-- Freelancer pack FP.5: deposits and the final invoice, for services companies
-- (docs/FREELANCER_PACK.md section d and "What FP.5 built"; docs/RULES_NIGERIA.md "Accountant's
-- answers (4 Dec 2026)" answers 4 to 8; CLAUDE.md rules 1, 2, 4 and 5).
--
-- 1. A deposit invoice is an ordinary invoice of kind `deposit` (invoices.kind): drafted, posted
--    with the next INV- number, never edited, credited to cancel. It has one line of kind
--    `deposit`, "Advance Deposit for <service>" (answer 8), at the deposit's amount before VAT,
--    VAT-able, with its service type and WHT rate (answer 5: WHT on the deposit's amount before
--    VAT). VAT is once on the invoice at its own tax point, as on every invoice. Only a services
--    company (organisations.business_type = 'services') bills deposits (MLDP1). Its period is one
--    day: the day it was drafted, or, for a deposit received by transfer before any invoice
--    (answer 7), the bank's value date (invoices.deposit_paid_on, the date of payment the invoice
--    prints), and then it names that statement credit (deposit_statement_line_id, one standing
--    deposit invoice per credit). A deposit may be drafted on a contract that isn't live yet.
-- 2. A final invoice deducts a posted deposit of its contract with a line of kind
--    `deposit_deduction`, "Less: deposit, INV-0123": minus the deposit's amount before VAT (part
--    or all of what is left), minus the deposit line's WHT for it, and minus the deposit's VAT for
--    it (invoice_lines.deduction_vat_kobo). A deduction that takes the rest of a deposit takes
--    exactly the VAT and WHT the deposit has left, so the deposit and its final invoice together
--    charge exactly the gross sum's VAT and WHT. The final invoice's VAT is the VAT once on its
--    gross VAT-able lines plus its deductions' VAT shares: the VAT on the remaining balance
--    (answer 4). Its expected WHT is the lines' WHT, the deductions' included: the WHT on the
--    remaining balance before VAT (answer 5). Deductions are refused when the deposit was invoiced
--    with another VAT treatment or rate (MLDP3: for the accountant), and when they would take
--    the invoice's subtotal, VAT-able amount or expected WHT below zero (MLDP4).
-- 3. Use is tracked by the lines themselves: a deposit's part on a deduction line of a draft or a
--    posted invoice not credited is used (private.deposit_facts). A deposit can't be deducted
--    beyond what is left (MLDP4), under a per-deposit advisory lock taken by every writer
--    (drafting, refreshing, posting and crediting), and posting checks again.
-- 4. Credit notes (6.7's post_credit_note, every rule kept): a deposit invoice is credited only up
--    to what no final invoice deducts (MLDP5), so an unused deposit (a cancelled job) is credited
--    and then refunded through 6.7's client credit and record_credit_refund (answer 6: after
--    payment only the net cash goes to the client's credit; the WHT credit and VAT withheld are
--    kept, as 6.7 already does). A final invoice's deduction line is credited only in full by a
--    credit note that clears the whole invoice, and that frees the deposit for the invoice that
--    replaces it; its other lines can't be credited past what the invoice charges after its
--    deposit (MLDP5).
-- 5. Readers: private.deposit_facts (what is left of a deposit, for the writers) and
--    public.invoice_contract_deposits (owner, admin, Finance and operations managers, trusted
--    session; the posted deposits of a contract with what is left of each for a draft).
--
-- No new table: the columns below sit on invoices and invoice_lines, which keep their RLS, CR.4
-- area rows, guards and isolation registry entries.
--
-- Refusals (SQLSTATE), mapped in src/server/business/invoicing/invoices.ts and deposits.ts:
--   MLDP1 deposits are for services companies           MLDP2 a deposit's shape or figures
--   MLDP3 that deposit can't be deducted here           MLDP4 more than is left of the deposit,
--         (not a posted deposit of this contract,             or more than the invoice charges
--         or invoiced with other VAT)
--   MLDP5 a deposit's credit note refused (beyond what is unused, or a deduction credited other
--         than in full with the whole invoice, or past what the invoice charges)
--   MLDP6 that statement credit can't take a deposit invoice (not an unmatched credit, or it
--         has one already)
--   MLDP7 more of a deposit than the client has paid of it (money review M2)

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------

alter table public.invoices
  add column kind text not null default 'regular'
    constraint invoices_kind_value check (kind in ('regular', 'deposit')),
  -- What "Advance Deposit for <service>" names. Printed on client invoices: no account numbers.
  add column deposit_service text
    constraint invoices_deposit_service_text check (
      deposit_service = btrim(deposit_service)
      and char_length(deposit_service) between 2 and 200
      and deposit_service !~ '[\x01-\x1f\x7f-\x9f<>]'
      and deposit_service !~* '(://|www\.)'
      and regexp_replace(deposit_service, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  -- How the amount was worked out: a percentage of a sum, when it was (both or neither).
  add column deposit_base_kobo bigint
    constraint invoices_deposit_base_range check (deposit_base_kobo between 1 and 100000000000000),
  add column deposit_percent_bps integer
    constraint invoices_deposit_percent_range check (deposit_percent_bps between 1 and 10000),
  -- A deposit received by transfer before any invoice (answer 7): the bank's value date, printed
  -- as the date of payment, and the statement credit.
  add column deposit_paid_on date,
  add column deposit_statement_line_id uuid,
  add constraint invoices_deposit_statement_line_fkey
    foreign key (organisation_id, deposit_statement_line_id)
    references public.bank_statement_lines (organisation_id, id),
  add constraint invoices_deposit_shape check (
    case kind
      when 'deposit' then
        deposit_service is not null
        and (deposit_base_kobo is null) = (deposit_percent_bps is null)
        and (deposit_statement_line_id is null or deposit_paid_on is not null)
        and (deposit_paid_on is null or deposit_paid_on = period_from)
        and period_from = period_to
        and billed_early_reason is null
      else
        num_nonnulls(deposit_service, deposit_base_kobo, deposit_percent_bps, deposit_paid_on,
          deposit_statement_line_id) = 0
    end
  );

comment on column public.invoices.kind is
  'FP.5: regular (work billed in arrears) or deposit (a services company''s advance deposit invoice, one line "Advance Deposit for <service>").';

-- One open draft per contract and overlapping period stays the rule for regular invoices; a
-- deposit invoice bills no period's work.
alter table public.invoices drop constraint invoices_one_draft_per_period;
alter table public.invoices add constraint invoices_one_draft_per_period exclude using gist (
  organisation_id with =,
  contract_id with =,
  daterange(period_from, period_to, '[]') with &&
) where (lifecycle = 'draft' and kind = 'regular');

-- A statement credit takes one standing deposit invoice.
create unique index invoices_deposit_statement_line_once
  on public.invoices (organisation_id, deposit_statement_line_id)
  where deposit_statement_line_id is not null and lifecycle <> 'discarded';

create index invoices_deposits_idx on public.invoices (organisation_id, contract_id)
  where kind = 'deposit';

alter table public.invoice_lines
  add column deposit_invoice_id uuid,
  -- A deduction line's share of the deposit's VAT (zero or negative).
  add column deduction_vat_kobo bigint
    constraint invoice_lines_deduction_vat_range
      check (deduction_vat_kobo between -100000000000000 and 0),
  add constraint invoice_lines_deposit_invoice_fkey foreign key (organisation_id, deposit_invoice_id)
    references public.invoices (organisation_id, id);

alter table public.invoice_lines drop constraint invoice_lines_kind_value;
alter table public.invoice_lines add constraint invoice_lines_kind_value check (
  kind in ('work', 'overtime', 'fixed', 'job', 'manual', 'deposit', 'deposit_deduction')
);
alter table public.invoice_lines drop constraint invoice_lines_unit_value;
alter table public.invoice_lines add constraint invoice_lines_unit_value check (
  unit in ('shift', 'hour', 'visit', 'month', 'job', 'overtime_hour', 'manual', 'deposit',
    'deposit_deduction')
);
-- Signs: only a deduction is negative (invoice_lines_deposit_signs below).
alter table public.invoice_lines drop constraint invoice_lines_amount_range;
alter table public.invoice_lines add constraint invoice_lines_amount_range
  check (amount_kobo between -100000000000000 and 100000000000000);
alter table public.invoice_lines drop constraint invoice_lines_unit_rate_range;
alter table public.invoice_lines add constraint invoice_lines_unit_rate_range
  check (unit_rate_kobo between -100000000000000 and 100000000000000);
alter table public.invoice_lines drop constraint invoice_lines_expected_wht_range;
alter table public.invoice_lines add constraint invoice_lines_expected_wht_range
  check (expected_wht_kobo between -100000000000000 and 100000000000000);
alter table public.invoice_lines add constraint invoice_lines_deposit_signs check (
  case kind
    when 'deposit_deduction' then
      amount_kobo < 0 and expected_wht_kobo <= 0 and deduction_vat_kobo is not null
      and deposit_invoice_id is not null
    else
      amount_kobo >= 0 and unit_rate_kobo >= 0 and expected_wht_kobo >= 0
      and deduction_vat_kobo is null and deposit_invoice_id is null
  end
);
alter table public.invoice_lines drop constraint invoice_lines_manual_shape;
alter table public.invoice_lines add constraint invoice_lines_manual_shape check (
  case
    when kind = 'manual' then
      unit = 'manual' and rate_line_id is null and rate_card_id is null and site_id is null
      and manual_quantity is not null and manual_reason is not null
      and amount_kobo = manual_quantity::bigint * unit_rate_kobo
    when kind in ('deposit', 'deposit_deduction') then
      rate_line_id is null and rate_card_id is null and site_id is null
      and manual_quantity is null and manual_reason is null and not disbursement
      and quantity = '1' and unit_rate_kobo = amount_kobo
    else
      unit <> 'manual' and rate_line_id is not null and rate_card_id is not null
      and manual_quantity is null and manual_reason is null and not disbursement
  end
);
alter table public.invoice_lines drop constraint invoice_lines_kind_unit;
alter table public.invoice_lines add constraint invoice_lines_kind_unit check (
  case kind
    when 'work' then unit in ('shift', 'hour', 'visit')
    when 'overtime' then unit = 'overtime_hour'
    when 'fixed' then unit = 'month'
    when 'job' then unit = 'job'
    when 'deposit' then unit = 'deposit'
    when 'deposit_deduction' then unit = 'deposit_deduction'
    else unit = 'manual'
  end
);

-- A deposit is deducted once per invoice.
create unique index invoice_lines_deposit_once
  on public.invoice_lines (organisation_id, invoice_id, deposit_invoice_id)
  where deposit_invoice_id is not null;
create index invoice_lines_deposit_idx
  on public.invoice_lines (organisation_id, deposit_invoice_id)
  where deposit_invoice_id is not null;

-- A credit note's line that gives back a deduction is positive (post_credit_note checks the
-- sign against the line it credits).
alter table public.credit_note_lines drop constraint credit_note_lines_amount_range;
alter table public.credit_note_lines add constraint credit_note_lines_amount_range
  check (amount_kobo between -100000000000000 and 100000000000000 and amount_kobo <> 0);
-- A note of nothing (money review M3): a final invoice a 100% deposit brings to zero is reversed
-- by a note whose deductions given back equal its other lines (post_credit_note allows a zero
-- subtotal only then).
alter table public.credit_notes drop constraint credit_notes_subtotal_range;
alter table public.credit_notes add constraint credit_notes_subtotal_range
  check (subtotal_kobo between -100000000000000 and 0);
alter table public.credit_note_lines drop constraint credit_note_lines_wht_range;
alter table public.credit_note_lines add constraint credit_note_lines_wht_range
  check (expected_wht_kobo between -100000000000000 and 100000000000000);

-- ---------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------

create function private.is_services_company(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select o.business_type = 'services' from public.organisations o where o.id = p_organisation_id
  ), false)
$$;

revoke all on function private.is_services_company(uuid) from public, anon, authenticated;

-- A deposit invoice made for a statement credit reads the company's statements, so only an
-- owner, a super admin or a Finance holder (by pack, as the screen's DEPOSIT_FROM_CREDIT_ROLES)
-- drafts, refreshes or discards one (security review L1). p_actor is named by the server.
create function private.deposit_credit_actor(p_organisation_id uuid, p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs::text[] && array['owner', 'super_admin', 'finance']
  ) then
    raise exception 'Only an owner or Finance changes a deposit invoice made for a statement credit.'
      using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.deposit_credit_actor(uuid, uuid) from public, anon, authenticated;

-- Every writer that reads what is left of a deposit takes this first.
create function private.deposit_lock(p_deposit_invoice_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('invoice_deposit:' || p_deposit_invoice_id::text, 0))
$$;

revoke all on function private.deposit_lock(uuid) from public, anon, authenticated;

-- A posted deposit invoice and what is left of it, leaving out p_exclude_invoice_id's own
-- deductions (the invoice being drafted or posted). No row when it isn't a posted deposit.
-- Used: the deposit's part on deduction lines of drafts and posted invoices whose line no credit
-- note has credited back. Credited: the deposit's own credit notes.
-- Paid (money review M2): the part of the deposit before VAT the client has settled (cash, WHT
-- and VAT withheld allocated to it), in proportion to its total, rounded down; all of it once
-- nothing is outstanding. Deductible: what is left that is also paid and not yet used, so a final
-- invoice never deducts a deposit the client still owes (Claude default under the owner's
-- delegation, 5 Dec 2026, review M2).
create function private.deposit_facts(
  p_organisation_id uuid,
  p_deposit_invoice_id uuid,
  p_exclude_invoice_id uuid
)
returns table (
  invoice_id uuid,
  number text,
  contract_id uuid,
  client_id uuid,
  issue_date date,
  service text,
  line_id uuid,
  amount_kobo bigint,
  wht_rate_bps integer,
  wht_kobo bigint,
  vat_kobo bigint,
  service_type text,
  vat_treatment text,
  vat_rate_bps integer,
  credited_kobo bigint,
  used_kobo bigint,
  available_kobo bigint,
  vat_left_kobo bigint,
  wht_left_kobo bigint,
  client_deducts_wht text,
  client_withholds_vat boolean,
  paid_kobo bigint,
  deductible_kobo bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with d as (
    select i.id, i.number, i.contract_id, i.client_id, i.issue_date, i.deposit_service,
           i.vat_kobo, i.vat_treatment, i.vat_rate_bps, l.id as line_id, l.amount_kobo,
           l.wht_rate_bps, l.expected_wht_kobo, l.service_type, i.total_kobo,
           i.client_deducts_wht, i.client_withholds_vat
    from public.invoices i
    join public.invoice_lines l
      on l.organisation_id = i.organisation_id and l.invoice_id = i.id and l.kind = 'deposit'
    where i.organisation_id = p_organisation_id and i.id = p_deposit_invoice_id
      and i.kind = 'deposit' and i.lifecycle = 'posted'
  ),
  credited as (
    select coalesce(-sum(cl.amount_kobo), 0)::bigint as amount,
           coalesce(-sum(cl.expected_wht_kobo), 0)::bigint as wht
    from public.credit_note_lines cl
    join d on cl.invoice_line_id = d.line_id
    where cl.organisation_id = p_organisation_id
  ),
  credited_vat as (
    select coalesce(-sum(cn.vat_kobo), 0)::bigint as vat
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_deposit_invoice_id
  ),
  used as (
    select coalesce(-sum(l.amount_kobo), 0)::bigint as amount,
           coalesce(-sum(l.deduction_vat_kobo), 0)::bigint as vat,
           coalesce(-sum(l.expected_wht_kobo), 0)::bigint as wht
    from public.invoice_lines l
    join public.invoices f on f.organisation_id = l.organisation_id and f.id = l.invoice_id
    where l.organisation_id = p_organisation_id
      and l.kind = 'deposit_deduction'
      and l.deposit_invoice_id = p_deposit_invoice_id
      and f.lifecycle in ('draft', 'posted')
      and f.id is distinct from p_exclude_invoice_id
      and not exists (
        select 1 from public.credit_note_lines cl
        where cl.organisation_id = p_organisation_id and cl.invoice_line_id = l.id
      )
  ),
  settled as (
    select coalesce(sum(pa.amount_kobo + pa.wht_kobo + pa.vat_withheld_kobo), 0)::bigint as amount
    from public.payment_allocations pa
    where pa.organisation_id = p_organisation_id and pa.invoice_id = p_deposit_invoice_id
  ),
  paid as (
    select case
      when private.invoice_outstanding(p_organisation_id, d.id) <= 0 then d.amount_kobo
      when d.total_kobo <= 0 or s.amount <= 0 then 0
      else least(floor(d.amount_kobo::numeric * s.amount / d.total_kobo)::bigint, d.amount_kobo)
    end as amount
    from d, settled s
  )
  select d.id, d.number, d.contract_id, d.client_id, d.issue_date, d.deposit_service, d.line_id,
         d.amount_kobo, d.wht_rate_bps, d.expected_wht_kobo, d.vat_kobo, d.service_type,
         d.vat_treatment, d.vat_rate_bps, c.amount, u.amount,
         greatest(d.amount_kobo - c.amount - u.amount, 0),
         greatest(d.vat_kobo - cv.vat - u.vat, 0),
         greatest(d.expected_wht_kobo - c.wht - u.wht, 0),
         d.client_deducts_wht, d.client_withholds_vat, p.amount,
         greatest(least(d.amount_kobo - c.amount - u.amount, p.amount - u.amount), 0)
  from d, credited c, credited_vat cv, used u, paid p
$$;

revoke all on function private.deposit_facts(uuid, uuid, uuid) from public, anon, authenticated;

-- The VAT share and WHT (both zero or negative) a deduction of p_amount (positive) of a deposit
-- takes, as src/lib/billing/deposits.ts `deductionFigures`: the rest of the deposit takes exactly
-- the VAT and WHT it has left; a part takes its amount at the deposit's rates, half up, capped at
-- what is left. Raises MLDP3 (not a posted deposit), MLDP4 (more than is left) or MLDP7 (more
-- than the client has paid of it, review M2).
create function private.deposit_deduction_figures(
  p_organisation_id uuid,
  p_deposit_invoice_id uuid,
  p_exclude_invoice_id uuid,
  p_amount bigint
)
returns table (vat_kobo bigint, wht_kobo bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_f record;
begin
  select f.* into v_f
  from private.deposit_facts(p_organisation_id, p_deposit_invoice_id, p_exclude_invoice_id) f;
  if v_f.invoice_id is null then
    raise exception 'That isn''t a posted deposit invoice.' using errcode = 'MLDP3';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > v_f.available_kobo then
    raise exception 'That is more than is left of deposit %. Reload and check what is left.',
      v_f.number using errcode = 'MLDP4';
  end if;
  if p_amount > v_f.deductible_kobo then
    raise exception 'Only what the client has paid of deposit % is deducted. Record its payment in Collections first, or deduct less.',
      v_f.number using errcode = 'MLDP7';
  end if;
  if p_amount = v_f.available_kobo then
    vat_kobo := -v_f.vat_left_kobo;
    wht_kobo := -v_f.wht_left_kobo;
  else
    vat_kobo := -least(
      case when v_f.vat_treatment = 'standard'
        then private.billing_div_half_up(p_amount::numeric * v_f.vat_rate_bps, 10000) else 0 end,
      v_f.vat_left_kobo
    );
    wht_kobo := -least(
      private.billing_div_half_up(p_amount::numeric * v_f.wht_rate_bps, 10000), v_f.wht_left_kobo
    );
  end if;
  return next;
end;
$$;

revoke all on function private.deposit_deduction_figures(uuid, uuid, uuid, bigint)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The draft header (its latest definition, 20261127130000, plus a deposit invoice header)
-- ---------------------------------------------------------------------------

create or replace function private.invoice_draft_header(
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
  -- FP.5: a deposit invoice's header.
  v_kind text := coalesce(p_draft ->> 'kind', 'regular');
  v_service text;
  v_base bigint;
  v_percent integer;
  v_paid_on date;
  v_line_id uuid;
  v_line public.bank_statement_lines%rowtype;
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
  if v_kind not in ('regular', 'deposit') then
    raise exception 'The draft isn''t in the expected shape.' using errcode = 'MLIN7';
  end if;
  if v_kind = 'deposit' then
    -- FP.5: a services company's deposit, before or while the work runs: a draft or live
    -- contract, one day (the day drafted, or the date of payment), up to today.
    if not private.is_services_company(p_organisation_id) then
      raise exception 'Deposit invoices are for services companies.' using errcode = 'MLDP1';
    end if;
    if v_contract.status not in ('draft', 'active') then
      raise exception 'A deposit is billed on a draft or live contract.' using errcode = 'MLDP2';
    end if;
    if v_from is null or v_to is null or v_from <> v_to or v_to > v_today or v_to < v_today - 400 then
      raise exception 'A deposit''s date is one day, up to today.' using errcode = 'MLDP2';
    end if;
    if nullif(btrim(coalesce(p_draft ->> 'billed_early_reason', '')), '') is not null then
      raise exception 'A deposit isn''t billed early: it is billed in advance.' using errcode = 'MLDP2';
    end if;
    v_service := private.invoice_text(p_draft ->> 'deposit_service', 2, 200,
      'Name the service the deposit is for, in plain text of 2 to 200 characters.');
    if regexp_replace(v_service, '[[:space:].\-/]', '', 'g') ~ '[0-9]{10}' then
      raise exception 'Name the service without an account number.' using errcode = 'MLDP2';
    end if;
    if coalesce(p_draft ->> 'deposit_base_kobo', '') !~ '^([0-9]{1,15})?$'
      or coalesce(p_draft ->> 'deposit_percent_bps', '') !~ '^([0-9]{1,5})?$' then
      raise exception 'The deposit''s sum or percentage isn''t a whole number.' using errcode = 'MLDP2';
    end if;
    v_base := nullif(p_draft ->> 'deposit_base_kobo', '')::bigint;
    v_percent := nullif(p_draft ->> 'deposit_percent_bps', '')::integer;
    if (v_base is null) <> (v_percent is null) or v_base = 0 or v_percent not between 1 and 10000 then
      raise exception 'A percentage deposit needs both the sum and the percentage.' using errcode = 'MLDP2';
    end if;
    if nullif(p_draft ->> 'deposit_statement_line_id', '') is not null then
      -- A deposit received by transfer before any invoice (answer 7): an unmatched credit of the
      -- company's statement, dated the bank's value date, that has no deposit invoice yet.
      begin
        v_line_id := (p_draft ->> 'deposit_statement_line_id')::uuid;
        v_paid_on := (p_draft ->> 'deposit_paid_on')::date;
      exception when others then
        raise exception 'That statement line isn''t a line.' using errcode = 'MLDP6';
      end;
      select l.* into v_line from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id and l.id = v_line_id
      for share;
      if v_line.id is null or v_line.direction <> 'credit' or v_line.status <> 'new'
        or exists (
          select 1 from public.payments p
          where p.organisation_id = p_organisation_id and p.statement_line_id = v_line.id
        ) then
        raise exception 'Only an unmatched credit takes a deposit invoice.' using errcode = 'MLDP6';
      end if;
      if v_paid_on is distinct from v_line.value_date or v_from <> v_line.value_date then
        raise exception 'A deposit received by transfer is dated the bank''s value date.'
          using errcode = 'MLDP6';
      end if;
    elsif nullif(p_draft ->> 'deposit_paid_on', '') is not null then
      raise exception 'A date of payment comes with its statement credit.' using errcode = 'MLDP2';
    end if;
  else
    if v_contract.status not in ('active', 'ended') or v_contract.go_live_date is null then
      raise exception 'Only a live or ended contract is invoiced.' using errcode = 'MLIN7';
    end if;
    if v_from is null or v_to is null or v_from > v_to or v_to > v_today
      or v_from < v_contract.go_live_date or v_to - v_from > 400 then
      raise exception 'The period sits inside the contract, up to today.' using errcode = 'MLIN7';
    end if;
  end if;
  if v_on is null or v_on > v_today or v_on < v_today - 7 then
    raise exception 'A draft is priced for an issue date up to 7 days back.' using errcode = 'MLINA';
  end if;
  select cl.* into v_client from public.clients cl
  where cl.organisation_id = p_organisation_id and cl.id = v_contract.client_id
  for share;
  -- The VAT treatment and rate on the issue date, and the client's tax settings, worked out
  -- again here: they must be what the draft was priced with. FP.5 (review L2, CLAUDE.md rule 3):
  -- a deposit received by transfer takes the versions in force on its tax point, the date of
  -- payment (confirm with the accountant).
  v_treatment := private.invoice_vat_treatment(p_organisation_id, v_contract.id,
    coalesce(v_paid_on, v_on));
  select r.id, r.rate_bps into v_vat_id, v_vat_bps
  from private.invoice_vat_rate(p_organisation_id, coalesce(v_paid_on, v_on)) r;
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
    'inputs_sha256', p_draft ->> 'inputs_sha256',
    'kind', v_kind,
    'deposit_service', v_service,
    'deposit_base_kobo', v_base,
    'deposit_percent_bps', v_percent,
    'deposit_paid_on', v_paid_on,
    'deposit_statement_line_id', v_line_id
  );
end;
$$;


-- ---------------------------------------------------------------------------
-- 4. Writing a draft figures (its latest definition, 20261127130000, plus deposit lines and
--    deposit deductions)
-- ---------------------------------------------------------------------------

create or replace function private.write_invoice_draft_lines(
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
  -- FP.5: deposits and deductions.
  v_neg boolean;
  v_dep uuid;
  v_facts record;
  v_fig record;
  v_ded_vat bigint;
  v_gross_vatable bigint := 0;
  v_ded_vat_sum bigint := 0;
  v_deposit_lines integer := 0;
  v_other_lines integer := 0;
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

  -- FP.5 (review L6): the deposits deducted are locked first, in id order, as posting and
  -- crediting take them, so two writers never wait on each other's locks.
  for v_dep in
    select distinct (e ->> 'deposit_invoice_id')::uuid
    from jsonb_array_elements(p_draft -> 'lines') e
    where jsonb_typeof(e) = 'object' and (e ->> 'kind') = 'deposit_deduction'
      and coalesce(e ->> 'deposit_invoice_id', '')
        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    order by 1
  loop
    perform private.deposit_lock(v_dep);
  end loop;

  for v_line in select e from jsonb_array_elements(p_draft -> 'lines') e loop
    -- FP.5: only a deposit deduction is negative (amount, rate and WHT; the VAT share too).
    v_neg := jsonb_typeof(v_line) = 'object' and (v_line ->> 'kind') = 'deposit_deduction';
    if jsonb_typeof(v_line) <> 'object' or jsonb_typeof(v_line -> 'sources') <> 'array'
      or (v_line ->> 'amount_kobo') !~ '^-?[0-9]{1,15}$'
      or (v_line ->> 'unit_rate_kobo') !~ '^-?[0-9]{1,15}$'
      or (v_line ->> 'expected_wht_kobo') !~ '^-?[0-9]{1,15}$'
      -- A deduction's amount and rate are negative (its WHT may be 0); every other line's are not.
      or (left(v_line ->> 'amount_kobo', 1) = '-') <> v_neg
      or (left(v_line ->> 'unit_rate_kobo', 1) = '-') <> v_neg
      or (not v_neg and left(v_line ->> 'expected_wht_kobo', 1) = '-')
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
    -- WHT once per line, on the amount before VAT, half up (a deduction's is checked below).
    if not v_neg and v_wht <> private.billing_div_half_up(v_amount::numeric * v_bps, 10000) then
      raise exception 'A line''s expected WHT isn''t its amount at its WHT rate.' using errcode = 'MLIN7';
    end if;
    v_site := null;
    v_mq := null;
    v_dep := null;
    v_ded_vat := null;
    -- FP.5: a deposit invoice has its one deposit line; a regular invoice has none.
    if (v_kind = 'deposit') <> (v_inv.kind = 'deposit') then
      raise exception 'Only a deposit invoice has a deposit line, and it has no other.'
        using errcode = 'MLDP2';
    end if;

    if v_kind = 'deposit' then
      -- FP.5 (answer 8): "Advance Deposit for <service>", the amount before VAT, VAT-able,
      -- with its service type and WHT rate (answer 5); it bills no Work Unit.
      v_deposit_lines := v_deposit_lines + 1;
      if jsonb_array_length(v_line -> 'sources') <> 0 or v_unit is distinct from 'deposit'
        or v_amount <= 0 or v_rate <> v_amount or (v_line ->> 'quantity') is distinct from '1'
        or not (v_line ->> 'vatable')::boolean
        or coalesce((v_line ->> 'disbursement')::boolean, false)
        or (v_line ->> 'service_type') = 'reimbursed_cost'
        or (v_line ->> 'description') is distinct from 'Advance Deposit for ' || v_inv.deposit_service then
        raise exception 'A deposit line is "Advance Deposit for" its service, above zero and VAT-able.'
          using errcode = 'MLDP2';
      end if;
      -- Review L4: a percentage deposit is its sum at that percentage, rounded half up once.
      if v_inv.deposit_percent_bps is not null and v_amount <> private.billing_div_half_up(
          v_inv.deposit_base_kobo::numeric * v_inv.deposit_percent_bps, 10000) then
        raise exception 'A percentage deposit is its sum at that percentage.' using errcode = 'MLDP2';
      end if;
    elsif v_kind = 'deposit_deduction' then
      -- FP.5 (answers 4 and 5): minus a posted deposit of this contract, with its WHT rate and
      -- service type, its WHT and VAT share for that amount (the rest of the deposit takes
      -- exactly what it has left), at this invoice's VAT treatment and rate.
      v_other_lines := v_other_lines + 1;
      begin
        v_dep := (v_line ->> 'deposit_invoice_id')::uuid;
      exception when others then
        raise exception 'A deduction names its deposit invoice.' using errcode = 'MLDP3';
      end;
      if v_dep is null then
        raise exception 'A deduction names its deposit invoice.' using errcode = 'MLDP3';
      end if;
      if coalesce(v_line ->> 'deduction_vat_kobo', '') !~ '^-?[0-9]{1,15}$' then
        raise exception 'A deduction carries its VAT share.' using errcode = 'MLIN7';
      end if;
      select f.* into v_facts from private.deposit_facts(p_organisation_id, v_dep, p_invoice_id) f;
      if v_facts.invoice_id is null or v_facts.contract_id <> v_inv.contract_id then
        raise exception 'Only a posted deposit of this contract is deducted.' using errcode = 'MLDP3';
      end if;
      -- The same VAT and, review L3, the same client tax settings (WHT deducted, VAT withheld):
      -- otherwise the deposit's WHT or VAT withheld and the balance's don't add up.
      if v_facts.vat_treatment <> v_inv.vat_treatment or v_facts.vat_rate_bps <> v_inv.vat_rate_bps
        or v_facts.client_deducts_wht <> v_inv.client_deducts_wht
        or v_facts.client_withholds_vat <> v_inv.client_withholds_vat then
        raise exception '% was invoiced with different VAT or client tax settings. Ask your accountant how to deduct it.',
          v_facts.number using errcode = 'MLDP3';
      end if;
      select g.* into v_fig
      from private.deposit_deduction_figures(p_organisation_id, v_dep, p_invoice_id, -v_amount) g;
      v_ded_vat := (v_line ->> 'deduction_vat_kobo')::bigint;
      if jsonb_array_length(v_line -> 'sources') <> 0 or v_unit is distinct from 'deposit_deduction'
        or v_rate <> v_amount or (v_line ->> 'quantity') is distinct from '1'
        or not (v_line ->> 'vatable')::boolean
        or coalesce((v_line ->> 'disbursement')::boolean, false)
        or v_bps <> v_facts.wht_rate_bps
        or (v_line ->> 'service_type') is distinct from v_facts.service_type
        or (v_line ->> 'description') is distinct from 'Less: deposit, ' || v_facts.number
        or v_wht <> v_fig.wht_kobo or v_ded_vat <> v_fig.vat_kobo then
        raise exception 'A deduction''s figures aren''t its deposit''s.' using errcode = 'MLIN7';
      end if;
    elsif v_kind = 'manual' then
      v_other_lines := v_other_lines + 1;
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
      v_other_lines := v_other_lines + 1;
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
      service_type, wht_rate_bps, expected_wht_kobo, manual_reason, disbursement,
      deposit_invoice_id, deduction_vat_kobo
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
      coalesce((v_line ->> 'disbursement')::boolean, false),
      v_dep, v_ded_vat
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
    if v_kind not in ('manual', 'deposit', 'deposit_deduction') and v_amount <> (case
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
      if v_kind <> 'deposit_deduction' then
        v_gross_vatable := v_gross_vatable + v_amount;
      end if;
    end if;
    v_ded_vat_sum := v_ded_vat_sum + coalesce(v_ded_vat, 0);
    v_wht_sum := v_wht_sum + v_wht;
  end loop;

  -- FP.5: a deposit invoice is its one deposit line.
  if v_inv.kind = 'deposit' and (v_deposit_lines <> 1 or v_other_lines <> 0) then
    raise exception 'A deposit invoice has one deposit line.' using errcode = 'MLDP2';
  end if;

  -- Totals: the sums, VAT once per invoice at the stored rate (standard only), WHT expected only
  -- from a client that deducts it, VAT withheld only by a client that withholds it. FP.5: with
  -- deposit deductions, VAT once on the gross VAT-able lines plus the deductions' VAT shares; the
  -- subtotal, the VAT-able amount and the lines' WHT stay at zero or above (MLDP4).
  v_total := p_draft -> 'totals';
  if v_inv.vat_treatment <> 'standard' then
    v_vatable := 0;
    v_gross_vatable := 0;
    v_ded_vat_sum := 0;
  end if;
  if v_sub < 0 or v_vatable < 0 or v_wht_sum < 0 then
    raise exception 'The deposits deducted are more than this invoice: deduct less of the deposit.'
      using errcode = 'MLDP4';
  end if;
  v_vat := case when v_inv.vat_treatment = 'standard'
    then private.billing_div_half_up(v_gross_vatable::numeric * v_inv.vat_rate_bps, 10000)
      + v_ded_vat_sum
    else 0 end;
  if v_vat < 0 then
    raise exception 'The deposits deducted are more than this invoice: deduct less of the deposit.'
      using errcode = 'MLDP4';
  end if;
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
  -- Review L4: a deposit for a statement credit expects no more than the credit received (its
  -- total less the WHT and VAT the client keeps back).
  if v_inv.deposit_statement_line_id is not null and (v_sub + v_vat
      - case when v_inv.client_deducts_wht = 'expected' then v_wht_sum else 0 end
      - case when v_inv.client_withholds_vat then v_vat else 0 end) > (
        select l.amount_kobo from public.bank_statement_lines l
        where l.organisation_id = p_organisation_id and l.id = v_inv.deposit_statement_line_id
      ) then
    raise exception 'The deposit expects more than the statement credit received.' using errcode = 'MLDP6';
  end if;
  update public.invoices i
  set subtotal_kobo = v_sub, vatable_kobo = v_vatable, vat_kobo = v_vat, total_kobo = v_sub + v_vat,
      expected_wht_kobo = case when v_inv.client_deducts_wht = 'expected' then v_wht_sum else 0 end,
      expected_vat_withheld_kobo = case when v_inv.client_withholds_vat then v_vat else 0 end
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
end;
$$;


-- ---------------------------------------------------------------------------
-- 5. Refreshing a draft (its latest definition, 20261127130000, plus the deduction events and
--    a deposit kept as drafted)
-- ---------------------------------------------------------------------------

create or replace function private.refresh_invoice_draft(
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
  -- FP.5 adds a deposit deducted or its deduction removed.
  if p_event is null or p_event not in ('refreshed', 'manual_line_added', 'manual_line_removed',
      'deposit_deducted', 'deposit_deduction_removed') then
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
  -- FP.5 (security review L1): a deposit made for a statement credit, owner or Finance only.
  if v_inv.deposit_statement_line_id is not null then
    perform private.deposit_credit_actor(p_organisation_id, p_actor);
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
  -- FP.5: a refresh keeps the invoice's kind and its deposit as drafted (discard and draft again
  -- to change a deposit).
  if (v_head ->> 'kind') is distinct from v_inv.kind
    or (v_head ->> 'deposit_service') is distinct from v_inv.deposit_service
    or (v_head ->> 'deposit_base_kobo')::bigint is distinct from v_inv.deposit_base_kobo
    or (v_head ->> 'deposit_percent_bps')::integer is distinct from v_inv.deposit_percent_bps
    or (v_head ->> 'deposit_paid_on')::date is distinct from v_inv.deposit_paid_on
    or (v_head ->> 'deposit_statement_line_id')::uuid is distinct from v_inv.deposit_statement_line_id then
    raise exception 'A refresh keeps the invoice''s deposit as drafted.' using errcode = 'MLDP2';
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


-- ---------------------------------------------------------------------------
-- 6a. Posting (its latest definition, FP.3 20261203130000, every line kept: the bank account
--     lock, the clock and the replaced-account refusal; plus the deposit checks)
-- ---------------------------------------------------------------------------

create or replace function private.post_invoice(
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
  -- FP.3: when it is posted (the clock, after the bank account lock), and the moment the bank
  -- account is read at (that, or the end of a backdated issue day).
  v_posted_at timestamptz;
  v_at timestamptz;
  v_bank_now uuid;
  v_bank_changed timestamptz;
  -- FP.5: deposits.
  v_ded record;
  v_facts record;
  v_fig record;
  v_credit public.bank_statement_lines%rowtype;
  v_tax_on date;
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

  -- FP.5: a deposit invoice is a services company's, and one for a statement credit still names
  -- an unmatched credit. A final invoice's deductions are each still within what is left of
  -- their deposit (excluding this invoice), at the same figures, under each deposit's lock taken
  -- in id order.
  if v_inv.kind = 'deposit' then
    if not private.is_services_company(p_organisation_id) then
      raise exception 'Deposit invoices are for services companies.' using errcode = 'MLDP1';
    end if;
    -- Review L5: the credit is read FOR SHARE, so a match or an ignore waits for this posting.
    if v_inv.deposit_statement_line_id is not null then
      select l.* into v_credit from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id and l.id = v_inv.deposit_statement_line_id
      for share;
    end if;
    if v_inv.deposit_statement_line_id is not null and (
      v_credit.id is null or v_credit.direction <> 'credit' or v_credit.status <> 'new'
      or exists (
        select 1 from public.payments p
        where p.organisation_id = p_organisation_id
          and p.statement_line_id = v_inv.deposit_statement_line_id
      )
    ) then
      raise exception 'That statement credit was matched or ignored since this draft was made. Discard the draft.'
        using errcode = 'MLDP6';
    end if;
  end if;
  for v_ded in
    select l.* from public.invoice_lines l
    where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
      and l.kind = 'deposit_deduction'
    order by l.deposit_invoice_id
  loop
    perform private.deposit_lock(v_ded.deposit_invoice_id);
    select f.* into v_facts
    from private.deposit_facts(p_organisation_id, v_ded.deposit_invoice_id, p_invoice_id) f;
    if v_facts.invoice_id is null or v_facts.contract_id <> v_inv.contract_id
      or v_facts.vat_treatment <> v_inv.vat_treatment or v_facts.vat_rate_bps <> v_inv.vat_rate_bps
      or v_facts.client_deducts_wht <> v_inv.client_deducts_wht
      or v_facts.client_withholds_vat <> v_inv.client_withholds_vat
      or v_facts.available_kobo < -v_ded.amount_kobo then
      raise exception 'A deposit this invoice deducts changed since the draft was made: refresh it.'
        using errcode = 'MLIN9';
    end if;
    -- Review M2: only what the client has paid of the deposit is deducted (a payment reversed
    -- since the draft refuses here).
    if v_facts.deductible_kobo < -v_ded.amount_kobo then
      raise exception 'Only what the client has paid of deposit % is deducted. Record its payment in Collections first, or deduct less.',
        v_facts.number using errcode = 'MLDP7';
    end if;
    select g.* into v_fig
    from private.deposit_deduction_figures(
      p_organisation_id, v_ded.deposit_invoice_id, p_invoice_id, -v_ded.amount_kobo
    ) g;
    if v_fig.vat_kobo <> v_ded.deduction_vat_kobo or v_fig.wht_kobo <> v_ded.expected_wht_kobo then
      raise exception 'A deposit this invoice deducts changed since the draft was made: refresh it.'
        using errcode = 'MLIN9';
    end if;
  end loop;

  -- The VAT treatment and rate on the issue date, and the client's tax settings, are the draft's.
  -- FP.5 (review L2): a deposit received by transfer, those on its date of payment (its tax
  -- point; confirm with the accountant).
  v_tax_on := coalesce(v_inv.deposit_paid_on, p_issue_date);
  select r.id, r.rate_bps into v_vat_id, v_vat_bps
  from private.invoice_vat_rate(p_organisation_id, v_tax_on) r;
  if private.invoice_vat_treatment(p_organisation_id, v_inv.contract_id, v_tax_on)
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
  -- FP.3 (security review, medium): lock the company's bank account rows that can change state
  -- (on hold or in use) before reading which one is in force, so a cancel or an activation in
  -- flight finishes first; then read at the clock, not the transaction's start, so an account
  -- whose hold ended while this waited is read as it now stands. posted_at is that clock moment,
  -- so the PDF, which reads at least(posted_at, end of the issue day), reads the same account
  -- (private.invoice_document_bank_at). Rows on hold are locked before the one in use, the order
  -- private.apply_due_org_bank_accounts takes them in, so the two never deadlock.
  perform 1
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id
    and a.status in ('approved', 'active')
  order by a.status = 'active', a.id
  for share;
  -- posted_at is the clock moment read after the lock above (money review L3), not now(): the
  -- PDF reads the account in force at posted_at, so it reads the one this posting checked.
  v_posted_at := clock_timestamp();
  v_at := least(
    v_posted_at,
    ((p_issue_date + 1)::timestamp at time zone coalesce(v_org.timezone, 'Africa/Lagos'))
      - interval '1 microsecond'
  );
  select a.id into v_bank
  from private.org_bank_account_in_force(p_organisation_id, v_at) a;
  if v_bank is null then
    raise exception 'Your company has no bank account in force on that day. Add it in Settings first.'
      using errcode = 'MLINE';
  end if;
  -- FP.3 (money review M3): a backdated issue date must not print an account that another has
  -- since replaced (clients would pay into an account the company has moved off). The account
  -- in force on the issue day must still be the one in force now, at the same clock.
  select a.id, a.applies_after into v_bank_now, v_bank_changed
  from private.org_bank_account_in_force(p_organisation_id, v_posted_at) a;
  if v_bank_now is distinct from v_bank then
    raise exception 'Your company bank account changed on %, after this issue date. Use today''s date, or % or later, so the invoice shows the account in use.',
      to_char(v_bank_changed at time zone coalesce(v_org.timezone, 'Africa/Lagos'), 'FMDD Mon YYYY'),
      to_char(v_bank_changed at time zone coalesce(v_org.timezone, 'Africa/Lagos'), 'FMDD Mon YYYY')
      using errcode = 'MLINO';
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
      posted_at = v_posted_at
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  perform set_config('metalira.invoice_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'invoice.posted', 'invoices', p_invoice_id,
    jsonb_build_object('lifecycle', 'draft'),
    jsonb_build_object(
      'lifecycle', 'posted', 'number', v_number, 'issue_date', p_issue_date,
      'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text,
      'inputs_sha256', v_inv.inputs_sha256, 'kind', v_inv.kind
    )
  );
  return jsonb_build_object(
    'invoice_id', p_invoice_id, 'number', v_number, 'issue_date', p_issue_date,
    'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6b. Crediting (its latest definition, 6.7 20261127190000, every rule kept; plus deposits)
-- ---------------------------------------------------------------------------

create or replace function private.post_credit_note(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_lines jsonb,
  p_reason text,
  p_expected_total_kobo text,
  p_expected_outstanding_kobo text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_reason text := private.credit_text(p_reason, 3, 500, true);
  v_inv public.invoices%rowtype;
  v_e jsonb;
  v_line public.invoice_lines%rowtype;
  v_amount bigint;
  v_bill boolean;
  v_left bigint;
  v_wht_left bigint;
  v_wht bigint;
  v_pos integer := 0;
  v_id uuid := gen_random_uuid();
  v_number text;
  v_subtotal bigint := 0;
  v_vatable bigint := 0;
  v_vat bigint := 0;
  v_vat_left bigint;
  v_line_wht bigint := 0;
  v_exp_wht bigint;
  v_inv_wht_left bigint;
  v_exp_vat_withheld bigint;
  v_total bigint;
  v_clears boolean;
  v_outstanding bigint;
  v_release bigint;
  v_wht_recorded bigint;
  v_vat_recorded bigint;
  v_wht_kept_so_far bigint;
  v_vat_kept_so_far bigint;
  v_wht_kept bigint;
  v_vat_kept bigint;
  v_wht_left_expected bigint;
  v_vat_left_expected bigint;
  v_to_credit bigint;
  v_freed integer := 0;
  v_rows jsonb := '[]'::jsonb;
  -- FP.5: deposits.
  v_deposit_available bigint;
  v_deposit_vat_left bigint;
  v_deposit_wht_left bigint;
  v_deposit_credit bigint;
  v_deductions integer := 0;
  v_left_after bigint;
  v_dep uuid;
begin
  if p_invoice_id is null or p_lines is null or jsonb_typeof(p_lines) <> 'array'
    or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'Choose the lines to credit.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    where jsonb_typeof(e) <> 'object'
      or coalesce(e ->> 'line_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(jsonb_typeof(e -> 'bill_again'), 'boolean') <> 'boolean'
  ) or (select count(distinct e ->> 'line_id') from jsonb_array_elements(p_lines) e)
       <> jsonb_array_length(p_lines) then
    raise exception 'Choose each line once.' using errcode = '22023';
  end if;

  -- Credit notes and payments of a company take turns (6.5's lock), and the invoice is locked
  -- before its balance is read, so a credit note beside an allocation never settles an invoice
  -- past its total.
  perform private.payment_lock(p_organisation_id);
  select i.* into v_inv
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if v_inv.id is null then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'posted' then
    raise exception 'Only a posted invoice is credited. Discard a draft instead.' using errcode = 'MLCX1';
  end if;
  v_outstanding := private.invoice_outstanding(p_organisation_id, p_invoice_id);
  -- FP.5: the deposits this invoice is or deducts, locked in id order before what is left of them
  -- is read (drafting, refreshing and posting take the same locks).
  for v_dep in
    select x.id from (
      select p_invoice_id as id where v_inv.kind = 'deposit'
      union
      select l.deposit_invoice_id from public.invoice_lines l
      where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
        and l.kind = 'deposit_deduction'
    ) x
    order by x.id
  loop
    perform private.deposit_lock(v_dep);
  end loop;
  if v_inv.kind = 'deposit' then
    select f.available_kobo, f.vat_left_kobo, f.wht_left_kobo
    into v_deposit_available, v_deposit_vat_left, v_deposit_wht_left
    from private.deposit_facts(p_organisation_id, p_invoice_id, null) f;
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', v_id::text, true);

  for v_e in
    select e from jsonb_array_elements(p_lines) e
    join public.invoice_lines l
      on l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
     and l.id::text = e ->> 'line_id'
    order by l.position
  loop
    select l.* into v_line
    from public.invoice_lines l
    where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
      and l.id = (v_e ->> 'line_id')::uuid;
    v_amount := private.payment_kobo(v_e -> 'amount_kobo');
    v_bill := coalesce((v_e ->> 'bill_again')::boolean, false);
    select v_line.amount_kobo + coalesce(sum(cl.amount_kobo), 0),
           v_line.expected_wht_kobo + coalesce(sum(cl.expected_wht_kobo), 0)
    into v_left, v_wht_left
    from public.credit_note_lines cl
    where cl.organisation_id = p_organisation_id and cl.invoice_line_id = v_line.id;
    if v_line.kind = 'deposit_deduction' then
      -- FP.5: a deposit deduction (negative) is given back only in full (p_lines names its size),
      -- never billed again, and only by a credit note that clears the invoice (checked below).
      -- The credit note line is then positive: the deposit is free again.
      if v_left >= 0 or v_bill or v_amount <> -v_left then
        raise exception 'A deposit deduction is credited only in full, with the rest of the invoice.'
          using errcode = 'MLDP5';
      end if;
      v_amount := v_left;
      v_wht := -v_wht_left;
      v_deductions := v_deductions + 1;
    else
      if v_amount <= 0 or v_amount > v_left then
        raise exception 'That is more than is left to credit on line %.', v_line.position using errcode = 'MLCX2';
      end if;
      if v_bill and (v_amount <> v_left or v_line.kind in ('manual', 'deposit')) then
        raise exception 'Only a line with Work Units or days, credited in full, can be billed again.'
          using errcode = 'MLCX3';
      end if;
      -- FP.5: a deposit is credited only as far as no final invoice deducts it.
      if v_line.kind = 'deposit' and v_amount > coalesce(v_deposit_available, 0) then
        raise exception 'A final invoice deducts part of this deposit: credit at most what is left of it, or credit the final invoice first.'
          using errcode = 'MLDP5';
      end if;
      -- 6.0's creditLine: WHT half away from zero, capped at what the line has left; a credit
      -- that clears the line takes exactly the rest.
      v_wht := case
        when v_amount = v_left then -v_wht_left
        else greatest(private.billing_div_half_away(-v_amount::numeric * v_line.wht_rate_bps, 10000), -v_wht_left)
      end;
      -- FP.5 (money review M1): a deposit's credit is measured against what no final invoice
      -- deducts: the rest of it takes exactly the WHT left, a part is capped at it (the VAT
      -- likewise, below), so deductions and credits together give back exactly the deposit's.
      if v_line.kind = 'deposit' then
        v_deposit_credit := v_amount;
        v_wht := case
          when v_amount = v_deposit_available then -v_deposit_wht_left
          else greatest(v_wht, -v_deposit_wht_left)
        end;
      end if;
    end if;
    v_pos := v_pos + 1;
    v_subtotal := v_subtotal - v_amount;
    if v_line.vatable then
      v_vatable := v_vatable - v_amount;
    end if;
    v_line_wht := v_line_wht + v_wht;
    v_rows := v_rows || jsonb_build_object(
      'line_id', v_line.id, 'position', v_pos, 'amount_kobo', v_amount::text,
      'wht_kobo', v_wht::text, 'vatable', v_line.vatable, 'bill_again', v_bill
    );
  end loop;
  if v_pos <> jsonb_array_length(p_lines) then
    raise exception 'A line isn''t on this invoice.' using errcode = 'MLCX1';
  end if;

  -- 6.0's creditNoteTotals, at the invoice's own treatment and rate: VAT once on the credited
  -- VAT-able amount, half away from zero, capped at the invoice's VAT left; a credit note that
  -- leaves nothing on any line takes exactly the VAT left.
  select not exists (
    select 1 from public.invoice_lines l
    where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id
      and l.amount_kobo + coalesce((
        select sum(cl.amount_kobo) from public.credit_note_lines cl
        where cl.organisation_id = p_organisation_id and cl.invoice_line_id = l.id
      ), 0) - coalesce((
        select sum((r ->> 'amount_kobo')::bigint) from jsonb_array_elements(v_rows) r
        where r ->> 'line_id' = l.id::text
      ), 0) <> 0
  ) into v_clears;
  -- FP.5: what the invoice's lines still stand for never goes below zero (a final invoice's
  -- other lines can't be credited past its deposit deductions), a deduction is given back only
  -- with the rest of the invoice, and a credit note always takes something off.
  select coalesce(sum(l.amount_kobo + coalesce((
    select sum(cl.amount_kobo) from public.credit_note_lines cl
    where cl.organisation_id = p_organisation_id and cl.invoice_line_id = l.id
  ), 0)), 0) + v_subtotal
  into v_left_after
  from public.invoice_lines l
  where l.organisation_id = p_organisation_id and l.invoice_id = p_invoice_id;
  if v_left_after < 0 then
    raise exception 'That credits more than this invoice charges after its deposit. Credit the whole invoice instead.'
      using errcode = 'MLDP5';
  end if;
  if v_deductions > 0 and not v_clears then
    raise exception 'A deposit deduction is credited only in full, with the rest of the invoice.'
      using errcode = 'MLDP5';
  end if;
  -- Money review M3: a final invoice that a 100% deposit brings to nothing still reverses, with a
  -- note of nothing that gives its deductions back and clears it.
  if v_subtotal > 0 or (v_subtotal = 0 and not (v_deductions > 0 and v_clears)) then
    raise exception 'This invoice has nothing left to credit.' using errcode = 'MLDP5';
  end if;
  if v_inv.vat_treatment = 'standard' then
    select v_inv.vat_kobo + coalesce(sum(cn.vat_kobo), 0) into v_vat_left
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    v_vat := case
      when v_clears then -v_vat_left
      else greatest(private.billing_div_half_away(v_vatable::numeric * v_inv.vat_rate_bps, 10000), -v_vat_left)
    end;
    -- FP.5 (money review M1): a deposit's VAT, as its WHT above.
    if v_deposit_credit is not null then
      v_vat := case
        when v_deposit_credit = v_deposit_available then -v_deposit_vat_left
        else greatest(v_vat, -v_deposit_vat_left)
      end;
    end if;
  else
    v_vatable := 0;
    v_vat := 0;
  end if;
  if v_inv.client_deducts_wht = 'expected' then
    select v_inv.expected_wht_kobo + coalesce(sum(cn.expected_wht_kobo), 0) into v_inv_wht_left
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    v_exp_wht := greatest(v_line_wht, -v_inv_wht_left);
  else
    v_exp_wht := 0;
  end if;
  v_exp_vat_withheld := case when v_inv.client_withholds_vat then v_vat else 0 end;
  v_total := v_subtotal + v_vat;
  if p_expected_total_kobo is null or p_expected_total_kobo !~ '^[0-9]{1,15}$'
    or p_expected_total_kobo::bigint <> -v_total then
    raise exception 'The credit note''s figures changed. Review it again.' using errcode = 'MLCX4';
  end if;
  -- What the invoice owed when the person looked: a payment or credit applied since changes how
  -- the credit note is released (to the client's credit or not), so it is shown again first.
  if p_expected_outstanding_kobo is null or p_expected_outstanding_kobo !~ '^[0-9]{1,15}$'
    or p_expected_outstanding_kobo::bigint <> v_outstanding then
    raise exception 'The invoice was paid or credited since you looked. Review it again.'
      using errcode = 'MLCX4';
  end if;

  -- Beyond what the invoice still owed (the accountant): WHT the client deducted is kept, VAT it
  -- withheld too, and the rest (net cash plus the VAT adjustment) goes to the client's credit.
  -- Recorded WHT (and VAT withheld) belongs first to what the invoice still stands for after this
  -- note; only the part beyond that is kept here (money review H1), so the client never gets cash
  -- credit for WHT it never paid in cash, and the invoice left shows no false variance.
  v_release := greatest(0, -v_total - v_outstanding);
  v_wht_kept := 0;
  v_vat_kept := 0;
  if v_release > 0 then
    select coalesce(sum(pa.wht_kobo), 0), coalesce(sum(pa.vat_withheld_kobo), 0)
    into v_wht_recorded, v_vat_recorded
    from public.payment_allocations pa
    where pa.organisation_id = p_organisation_id and pa.invoice_id = p_invoice_id;
    select coalesce(sum(cn.wht_kept_kobo), 0), coalesce(sum(cn.vat_kept_kobo), 0)
    into v_wht_kept_so_far, v_vat_kept_so_far
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    select case when v_inv.client_deducts_wht = 'expected'
             then v_inv.expected_wht_kobo + coalesce(sum(cn.expected_wht_kobo), 0) + v_exp_wht
             else 0 end,
           case when v_inv.client_withholds_vat
             then v_inv.expected_vat_withheld_kobo + coalesce(sum(cn.expected_vat_withheld_kobo), 0)
               + v_exp_vat_withheld
             else 0 end
    into v_wht_left_expected, v_vat_left_expected
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    v_wht_kept := greatest(0, least(
      v_release, v_wht_recorded - v_wht_kept_so_far - greatest(0, v_wht_left_expected)
    ));
    v_vat_kept := greatest(0, least(
      v_release - v_wht_kept, v_vat_recorded - v_vat_kept_so_far - greatest(0, v_vat_left_expected)
    ));
  end if;
  v_to_credit := v_release - v_wht_kept - v_vat_kept;

  v_number := private.next_billing_number(p_organisation_id, 'credit_note');
  insert into public.credit_notes (
    id, organisation_id, invoice_id, client_id, number, number_value, issue_date, reason,
    subtotal_kobo, vatable_kobo, vat_rate_bps, vat_kobo, total_kobo, expected_wht_kobo,
    expected_vat_withheld_kobo, outstanding_before_kobo, wht_kept_kobo, vat_kept_kobo,
    to_credit_kobo, created_by
  ) values (
    v_id, p_organisation_id, p_invoice_id, v_inv.client_id, v_number,
    substring(v_number from 4)::bigint, private.org_today(p_organisation_id), v_reason,
    v_subtotal, v_vatable, v_inv.vat_rate_bps, v_vat, v_total, v_exp_wht, v_exp_vat_withheld,
    v_outstanding, v_wht_kept, v_vat_kept, v_to_credit, v_uid
  );
  insert into public.credit_note_lines (
    organisation_id, credit_note_id, invoice_id, invoice_line_id, position, amount_kobo,
    expected_wht_kobo, vatable, bill_again
  )
  select p_organisation_id, v_id, p_invoice_id, (r ->> 'line_id')::uuid, (r ->> 'position')::integer,
         -(r ->> 'amount_kobo')::bigint, (r ->> 'wht_kobo')::bigint, (r ->> 'vatable')::boolean,
         (r ->> 'bill_again')::boolean
  from jsonb_array_elements(v_rows) r;

  -- Bill again: the lines' sources stop standing (the sources guard checks this credit note, and
  -- its flag is set only around this one statement).
  perform set_config('metalira.credit_note_bill_again', v_id::text, true);
  with freed as (
    update public.invoice_line_sources s
    set stands = false
    where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id and s.stands
      and s.line_id in (
        select cl.invoice_line_id from public.credit_note_lines cl
        where cl.organisation_id = p_organisation_id and cl.credit_note_id = v_id and cl.bill_again
      )
    returning 1
  )
  select count(*) into v_freed from freed;
  perform set_config('metalira.credit_note_bill_again', '', true);

  if v_to_credit > 0 then
    perform set_config('metalira.payment_write', 'on', true);
    insert into public.client_credit_entries (
      organisation_id, client_id, kind, credit_note_id, amount_kobo, actor_id, reason
    ) values (
      p_organisation_id, v_inv.client_id, 'credit_note', v_id, v_to_credit, v_uid,
      'Credit note ' || v_number
    );
    perform set_config('metalira.payment_write', '', true);
  end if;
  perform set_config('metalira.credit_note_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.credit_note_posted', 'credit_notes', v_id,
    jsonb_build_object('invoice_id', p_invoice_id, 'outstanding_kobo', v_outstanding::text),
    jsonb_build_object(
      'number', v_number, 'lines', v_rows, 'subtotal_kobo', v_subtotal::text,
      'vat_kobo', v_vat::text, 'total_kobo', v_total::text, 'expected_wht_kobo', v_exp_wht::text,
      'wht_kept_kobo', v_wht_kept::text, 'vat_kept_kobo', v_vat_kept::text,
      'to_credit_kobo', v_to_credit::text, 'sources_freed', v_freed
    ),
    v_reason
  );
  return v_id;
end;
$$;


-- ---------------------------------------------------------------------------
-- 7. Drafting a deposit invoice
-- ---------------------------------------------------------------------------

-- Creates one deposit invoice draft from p_draft (the server's engine output, the shape
-- create_invoice_drafts takes, with kind 'deposit', deposit_service, deposit_base_kobo,
-- deposit_percent_bps and, for a deposit received by transfer, deposit_statement_line_id and
-- deposit_paid_on). Secret key only, naming the actor: an owner, Finance or an operations manager;
-- one for a statement credit (which reads the company's statements) an owner or Finance. Returns
-- {invoice_id}.
create function private.create_deposit_invoice_draft(
  p_organisation_id uuid,
  p_actor uuid,
  p_draft jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_head jsonb;
  v_id uuid;
begin
  perform private.invoice_server_actor(
    p_organisation_id, p_actor, array['owner', 'finance', 'ops_manager'],
    'Only an owner, Finance or an operations manager drafts invoices.'
  );
  if p_draft is null or jsonb_typeof(p_draft) <> 'object'
    or (p_draft ->> 'kind') is distinct from 'deposit' then
    raise exception 'The draft isn''t a deposit invoice.' using errcode = 'MLDP2';
  end if;
  if nullif(p_draft ->> 'deposit_statement_line_id', '') is not null then
    perform private.deposit_credit_actor(p_organisation_id, p_actor);
  end if;
  perform private.ensure_vat_rate_core(p_organisation_id);
  v_head := private.invoice_draft_header(p_organisation_id, p_draft);
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.invoice_write', 'on', true);
  begin
    insert into public.invoices (
      organisation_id, client_id, contract_id, period_from, period_to, billed_early_reason,
      lifecycle, priced_on, vat_treatment, vat_rate_id, vat_rate_bps, vat_reference,
      client_deducts_wht, client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo,
      total_kobo, expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by,
      kind, deposit_service, deposit_base_kobo, deposit_percent_bps, deposit_paid_on,
      deposit_statement_line_id
    ) values (
      p_organisation_id, (v_head ->> 'client_id')::uuid, (v_head ->> 'contract_id')::uuid,
      (v_head ->> 'period_from')::date, (v_head ->> 'period_to')::date, null, 'draft',
      (v_head ->> 'priced_on')::date, v_head ->> 'vat_treatment', (v_head ->> 'vat_rate_id')::uuid,
      (v_head ->> 'vat_rate_bps')::integer, v_head ->> 'vat_reference',
      v_head ->> 'client_deducts_wht', (v_head ->> 'client_withholds_vat')::boolean,
      0, 0, 0, 0, 0, 0, v_head ->> 'inputs_sha256', p_actor,
      'deposit', v_head ->> 'deposit_service', (v_head ->> 'deposit_base_kobo')::bigint,
      (v_head ->> 'deposit_percent_bps')::integer, (v_head ->> 'deposit_paid_on')::date,
      (v_head ->> 'deposit_statement_line_id')::uuid
    )
    returning id into v_id;
  exception when unique_violation then
    raise exception 'That statement credit already has a deposit invoice. Open it from Invoices.'
      using errcode = 'MLDP6';
  end;
  perform private.write_invoice_draft_lines(p_organisation_id, v_id, p_draft);
  perform set_config('metalira.invoice_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  select p_organisation_id, p_actor, 'invoice.deposit_drafted', 'invoices', v_id, null,
    jsonb_build_object(
      'contract_id', i.contract_id, 'deposit_date', i.period_from,
      'subtotal_kobo', i.subtotal_kobo::text, 'vat_kobo', i.vat_kobo::text,
      'total_kobo', i.total_kobo::text, 'inputs_sha256', i.inputs_sha256,
      'percent_bps', i.deposit_percent_bps,
      'from_statement_credit', i.deposit_statement_line_id is not null
    )
  from public.invoices i where i.id = v_id;
  return jsonb_build_object('invoice_id', v_id);
end;
$$;

revoke all on function private.create_deposit_invoice_draft(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function private.create_deposit_invoice_draft(uuid, uuid, jsonb) to service_role;

create function public.create_deposit_invoice_draft(
  p_organisation_id uuid,
  p_actor uuid,
  p_draft jsonb
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.create_deposit_invoice_draft(p_organisation_id, p_actor, p_draft) $$;

revoke all on function public.create_deposit_invoice_draft(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_deposit_invoice_draft(uuid, uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 8. Reading a contract's deposits
-- ---------------------------------------------------------------------------

-- The contract's posted deposit invoices with what is left of each for p_invoice_id (null: for a
-- new invoice). Owner, admin, Finance and operations managers (who read invoices), trusted
-- session, the Invoices area. Figures only: no client or bank details.
create function private.invoice_contract_deposits(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_invoice_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see invoices.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['invoices']);
  if not exists (
    select 1 from public.contracts c
    where c.organisation_id = p_organisation_id and c.id = p_contract_id
  ) then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'invoice_id', f.invoice_id,
      'number', f.number,
      'contract_id', f.contract_id,
      'issue_date', f.issue_date,
      'service', f.service,
      'amount_kobo', f.amount_kobo::text,
      'wht_rate_bps', f.wht_rate_bps,
      'wht_kobo', f.wht_kobo::text,
      'vat_kobo', f.vat_kobo::text,
      'service_type', f.service_type,
      'vat_treatment', f.vat_treatment,
      'vat_rate_bps', f.vat_rate_bps,
      'available_kobo', f.available_kobo::text,
      'vat_left_kobo', f.vat_left_kobo::text,
      'wht_left_kobo', f.wht_left_kobo::text,
      'client_deducts_wht', f.client_deducts_wht,
      'client_withholds_vat', f.client_withholds_vat,
      'paid_kobo', f.paid_kobo::text,
      'deductible_kobo', f.deductible_kobo::text
    ) order by f.issue_date, f.number)
    from public.invoices i
    cross join lateral private.deposit_facts(p_organisation_id, i.id, p_invoice_id) f
    where i.organisation_id = p_organisation_id and i.contract_id = p_contract_id
      and i.kind = 'deposit' and i.lifecycle = 'posted'
  ), '[]'::jsonb);
end;
$$;

revoke all on function private.invoice_contract_deposits(uuid, uuid, uuid) from public, anon;
grant execute on function private.invoice_contract_deposits(uuid, uuid, uuid) to authenticated;

create function public.invoice_contract_deposits(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_invoice_id uuid default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.invoice_contract_deposits(p_organisation_id, p_contract_id, p_invoice_id) $$;

revoke all on function public.invoice_contract_deposits(uuid, uuid, uuid) from public, anon;
grant execute on function public.invoice_contract_deposits(uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. Drafting from the unbilled queue (its latest definition, 20261127130000, plus: regular
--    invoices only, security review L2)
-- ---------------------------------------------------------------------------

create or replace function private.create_invoice_drafts(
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
    -- FP.5 (security review L2): drafts from the unbilled queue are regular invoices; a deposit
    -- is drafted only through create_deposit_invoice_draft.
    if jsonb_typeof(v_draft) = 'object' and coalesce(v_draft ->> 'kind', 'regular') <> 'regular' then
      raise exception 'The draft isn''t in the expected shape.' using errcode = 'MLIN7';
    end if;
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

-- ---------------------------------------------------------------------------
-- 10. Discarding a draft (its latest definition, 20261204150000, plus: a deposit made for a
--     statement credit is discarded by an owner, a super admin or Finance only, security review
--     L1). The credit's value date stays readable by invoice readers: it prints on the invoice.
-- ---------------------------------------------------------------------------

create or replace function private.discard_invoice_draft(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_reason text,
  p_expected_sha text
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
  if p_expected_sha is null or p_expected_sha !~ '^[0-9a-f]{64}$' then
    raise exception 'Reload the draft and try again.' using errcode = '22023';
  end if;
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'draft' then
    raise exception 'Only a draft is discarded. A posted invoice is credited.' using errcode = 'MLINF';
  end if;
  -- FP.5 (security review L1): a deposit made for a statement credit, owner or Finance only.
  if v_inv.deposit_statement_line_id is not null
    and not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
    raise exception 'Only an owner or Finance changes a deposit invoice made for a statement credit.'
      using errcode = '42501';
  end if;
  if v_inv.inputs_sha256 is distinct from p_expected_sha then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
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

-- ---------------------------------------------------------------------------
-- 11. The VAT rate on a deposit's date of payment (money review L2)
-- ---------------------------------------------------------------------------

-- A deposit received by transfer is priced at the VAT rate in force on its date of payment (its
-- tax point, CLAUDE.md rule 3; confirm with the accountant), which can be more than the 7 days
-- invoice_draft_inputs reads back. Invoice drafters' read, the Invoices area. Null: no rate.
create function private.invoice_vat_rate_on(p_organisation_id uuid, p_on date)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_bps integer;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t draft invoices.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['invoices']);
  if p_on is null or p_on > private.org_today(p_organisation_id)
    or p_on < private.org_today(p_organisation_id) - 400 then
    raise exception 'A deposit''s date is one day, up to today.' using errcode = 'MLDP2';
  end if;
  select r.rate_bps into v_bps from private.invoice_vat_rate(p_organisation_id, p_on) r;
  return v_bps;
end;
$$;

revoke all on function private.invoice_vat_rate_on(uuid, date) from public, anon;
grant execute on function private.invoice_vat_rate_on(uuid, date) to authenticated;

create function public.invoice_vat_rate_on(p_organisation_id uuid, p_on date)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$ select private.invoice_vat_rate_on(p_organisation_id, p_on) $$;

revoke all on function public.invoice_vat_rate_on(uuid, date) from public, anon;
grant execute on function public.invoice_vat_rate_on(uuid, date) to authenticated;
