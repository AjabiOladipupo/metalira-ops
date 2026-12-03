-- Slice 6.7: credit notes, client credit refunds and the WHT credit-note tracker (docs/PHASE_6.md
-- 6.7, decisions 10, 15, 16 and 21, the "As built" notes of 6.0, 6.2, 6.3 and 6.5; RULES_NIGERIA
-- "Accountant's answers on VAT, WHT and records"; CLAUDE.md rules 1, 2, 4, 5, 6 and 9).
--
-- 1. credit_notes and credit_note_lines: a credit note names one posted invoice and credits whole
--    lines or an amount on a line, with a reason (owner or Finance; no second person, open
--    question 16's default). It is posted at once with its own gap-free number (CN-0001, from
--    private.next_billing_number(org, 'credit_note') inside the posting transaction), the
--    company's today as its issue date, and figures the database works out itself from the
--    invoice's own lines, VAT treatment and rate (src/lib/billing/credit-notes.ts is the twin, for
--    the preview; the person's figure must equal it):
--      * each credited line: minus the amount (up to what is left of the line); its WHT is the
--        amount x the line's rate rounded half away from zero, capped at the line's WHT left, and
--        a credit that clears the line takes exactly the rest (6.0's creditLine);
--      * VAT: the credited VAT-able amount x the invoice's rate, rounded half away from zero, once,
--        capped at the invoice's VAT left; a credit note that clears every line takes exactly the
--        VAT left, so credit notes sum to minus the invoice (6.0's creditNoteTotals);
--      * expected WHT reversed only for a client expected to deduct it; VAT withheld reversed only
--        for a client that withholds VAT.
--    Insert-only, never edited or deleted by anyone (ENABLE ALWAYS guards and truncate guards).
-- 2. Before payment (the accountant): the credit note lowers what the invoice owes, and the
--    expected WHT is worked out again on the new amount (invoice_balances.expected_wht_kobo is
--    the invoice's less the credit notes' WHT). After payment: whatever the credit note takes
--    beyond what the invoice still owes ("released") is split into the WHT the client already
--    deducted on the credited lines (kept: the company keeps the WHT credit), the VAT it already
--    withheld on them (kept: never paid to the company in cash), and the rest, net cash plus the
--    VAT adjustment, which becomes the client's credit (client_credit_entries kind credit_note),
--    to apply to another invoice or refund. So a credit note never takes back what was paid:
--    payments and allocations stay as written.
-- 3. "Bill again": a line credited in full may free its Work Units and fixed day ranges for a new
--    invoice. post_credit_note sets those sources' `stands` to false, the one change the sources
--    guard (6.2's, every rule kept) now allows on a posted invoice, and only inside
--    post_credit_note for lines of that credit note marked bill_again. The units return to the
--    unbilled queue and their timesheet days can be reopened again (private.work_unit_billed).
-- 4. Settlement: private.invoice_outstanding, private.invoice_balance_rows (and the view
--    invoice_balances, recreated with released_kobo) and private.payment_exact_invoice now count
--    credit notes: outstanding = total - cash - WHT - VAT withheld - credited + released.
--    A reversal of an allocation can't take an invoice's settled amounts below what its credit
--    notes released (a new trigger on payment_allocations, so every reversing function obeys it).
-- 5. Client credit refunds (decision 15, open question 21's default): Finance records the
--    company's own transfer back to the client (date, reference, amount; never more than the
--    client's credit) as client_credit_refunds and a `refunded` credit entry. Metalira moves no
--    money (rule 6). The refund is later matched to the statement debit that paid it
--    (credit_refund_matches; the statement lines guard lets a debit move new -> matched once,
--    with its match).
-- 6. The WHT credit-note tracker (decision 10, the accountant: "pending" then "received"): every
--    standing allocation with WHT is awaiting the client's WHT credit note until Finance records
--    it (wht_credit_notes and wht_credit_note_items: the client's reference, date, amount and the
--    allocations it covers, with an optional scan in the private bucket `billing-evidence`).
--    Insert-only; a mistaken record is voided by a wht_credit_note_voids row with a reason.
-- 7. Documents: credit_note_documents (insert-only) records each credit-note PDF the server made
--    in the private `invoices` bucket at {organisation_id}/credit-notes/{credit_note_id}.pdf;
--    open_credit_note_document (owner, Finance) audits a download before the server signs a
--    60-second URL. Emails go through 6.3's claim_billing_email (kind credit_note) and
--    invoice_sends, keyed on the invoice.
--
-- Reads: owner, admin and Finance read credit notes, refunds and the WHT tracker (RLS). Nobody has
-- a write grant: the functions write. Reasons refuse 10 digits in a row; references refuse a
-- run of 10 or 11 digits and any 10 digits once separators are removed, except one unbroken run
-- of 12 or more (a bank session id) (rule 9).
--
-- Refusals (SQLSTATE), mapped in src/server/business/collections/credit-notes.ts:
--   MLCX1 not a posted invoice, or a line that isn't the invoice's     MLCX2 more than is left
--   MLCX3 bill again only on a line with sources credited in full      MLCX4 the figures changed
--   MLCX5 a reason or a reference                                      MLCX6 more than the credit
--   MLCX7 the refund or debit can't be matched                         MLCX8 an allocation can't
--         take a WHT credit note (no WHT, reversed, another client's, or already covered)
--   MLCX9 the scan isn't in storage as recorded                        MLCXA kept as written
--   MLCXB a reversal would undo what a credit note released            MLCXC the PDF isn't made
--   42501 the wrong role or caller; P0002 not found; 22023 an invalid input

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.credit_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  invoice_id uuid not null,
  client_id uuid not null,
  number text not null constraint credit_notes_number_format check (number ~ '^CN-[0-9]{4,9}$'),
  number_value bigint not null
    constraint credit_notes_number_value_range check (number_value between 1 and 999999999),
  issue_date date not null,
  reason text not null
    constraint credit_notes_reason_text check (
      char_length(reason) between 3 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  -- Signed negative: what the credit note takes off the invoice.
  subtotal_kobo bigint not null
    constraint credit_notes_subtotal_range check (subtotal_kobo between -100000000000000 and -1),
  vatable_kobo bigint not null
    constraint credit_notes_vatable_range check (vatable_kobo between subtotal_kobo and 0),
  vat_rate_bps integer not null
    constraint credit_notes_vat_rate_range check (vat_rate_bps between 0 and 2500),
  vat_kobo bigint not null constraint credit_notes_vat_range check (vat_kobo <= 0),
  total_kobo bigint not null,
  expected_wht_kobo bigint not null constraint credit_notes_wht_range check (expected_wht_kobo <= 0),
  expected_vat_withheld_kobo bigint not null
    constraint credit_notes_vat_withheld_range check (expected_vat_withheld_kobo <= 0),
  -- What the invoice still owed just before, and how the part beyond it was released (zero or
  -- above): WHT and VAT withheld the client had deducted (kept), and the rest to client credit.
  outstanding_before_kobo bigint not null
    constraint credit_notes_outstanding_range check (outstanding_before_kobo >= 0),
  wht_kept_kobo bigint not null default 0 constraint credit_notes_wht_kept check (wht_kept_kobo >= 0),
  vat_kept_kobo bigint not null default 0 constraint credit_notes_vat_kept check (vat_kept_kobo >= 0),
  to_credit_kobo bigint not null default 0 constraint credit_notes_to_credit check (to_credit_kobo >= 0),
  currency text not null default 'NGN' constraint credit_notes_currency check (currency = 'NGN'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint credit_notes_organisation_id_id_key unique (organisation_id, id),
  constraint credit_notes_number_key unique (organisation_id, number_value),
  constraint credit_notes_invoice_fkey foreign key (organisation_id, invoice_id, client_id)
    references public.invoices (organisation_id, id, client_id),
  constraint credit_notes_totals check (
    total_kobo = subtotal_kobo + vat_kobo
    and expected_vat_withheld_kobo in (0, vat_kobo)
    and number = 'CN-' || case when number_value >= 1000 then number_value::text
      else lpad(number_value::text, 4, '0') end
    and wht_kept_kobo + vat_kept_kobo + to_credit_kobo
      = greatest(0, -total_kobo - outstanding_before_kobo)
  )
);

create index credit_notes_invoice_idx on public.credit_notes (organisation_id, invoice_id);
create index credit_notes_client_idx on public.credit_notes (organisation_id, client_id, issue_date);

comment on table public.credit_notes is
  'Credit notes against posted invoices (slice 6.7): numbered CN-0001 at posting, figures worked out by post_credit_note from the invoice''s lines, rate and treatment (negative). The part beyond what the invoice still owed is released: WHT and VAT withheld kept, the rest to client credit. Insert-only.';

create table public.credit_note_lines (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  credit_note_id uuid not null,
  invoice_id uuid not null,
  invoice_line_id uuid not null,
  position integer not null constraint credit_note_lines_position_range check (position between 1 and 500),
  amount_kobo bigint not null
    constraint credit_note_lines_amount_range check (amount_kobo between -100000000000000 and -1),
  expected_wht_kobo bigint not null
    constraint credit_note_lines_wht_range check (expected_wht_kobo <= 0),
  vatable boolean not null,
  -- The line was credited in full and its Work Units and day ranges may be billed again.
  bill_again boolean not null default false,
  currency text not null default 'NGN' constraint credit_note_lines_currency check (currency = 'NGN'),
  created_at timestamptz not null default now(),
  constraint credit_note_lines_organisation_id_id_key unique (organisation_id, id),
  constraint credit_note_lines_note_fkey foreign key (organisation_id, credit_note_id)
    references public.credit_notes (organisation_id, id),
  constraint credit_note_lines_invoice_line_fkey foreign key (organisation_id, invoice_id, invoice_line_id)
    references public.invoice_lines (organisation_id, invoice_id, id),
  constraint credit_note_lines_line_once unique (credit_note_id, invoice_line_id),
  constraint credit_note_lines_position_key unique (credit_note_id, position)
);

create index credit_note_lines_invoice_line_idx
  on public.credit_note_lines (organisation_id, invoice_line_id);

comment on table public.credit_note_lines is
  'What a credit note credits on each invoice line (slice 6.7): minus the amount and its WHT, and whether a line credited in full may be billed again. Insert-only.';

create table public.credit_note_documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  credit_note_id uuid not null,
  storage_path text not null,
  sha256 text not null constraint credit_note_documents_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer not null constraint credit_note_documents_size check (size_bytes between 1 and 5242880),
  made_by uuid,
  made_at timestamptz not null default now(),
  constraint credit_note_documents_organisation_id_id_key unique (organisation_id, id),
  constraint credit_note_documents_note_fkey foreign key (organisation_id, credit_note_id)
    references public.credit_notes (organisation_id, id),
  constraint credit_note_documents_path check (
    storage_path = organisation_id::text || '/credit-notes/' || credit_note_id::text || '.pdf'
  )
);

create index credit_note_documents_note_idx
  on public.credit_note_documents (organisation_id, credit_note_id, made_at desc);

comment on table public.credit_note_documents is
  'A credit note''s PDF in the private invoices bucket (slice 6.7). Insert-only; the newest row per credit note is the document.';

create table public.client_credit_refunds (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  client_id uuid not null,
  amount_kobo bigint not null
    constraint client_credit_refunds_amount check (amount_kobo between 1 and 100000000000000),
  currency text not null default 'NGN' constraint client_credit_refunds_currency check (currency = 'NGN'),
  -- The day the company made its own transfer, and the bank's reference for it.
  paid_on date not null,
  reference text not null
    constraint client_credit_refunds_reference_text check (
      char_length(reference) between 1 and 100
      and reference !~ '[\x01-\x1f\x7f-\x9f<>]'
      -- Never an account number, BVN or NIN (10 or 11 digits), alone or joined to other digits;
      -- only a single unbroken run of 12 or more digits (a NIP session id) may be longer.
      and reference !~ '(^|[^0-9])[0-9]{10,11}($|[^0-9])'
      and (regexp_replace(reference, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
        or reference ~ '^[0-9]{12,40}$')
    ),
  reason text
    constraint client_credit_refunds_reason_text check (
      char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint client_credit_refunds_organisation_id_id_key unique (organisation_id, id),
  constraint client_credit_refunds_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id)
);

create index client_credit_refunds_client_idx
  on public.client_credit_refunds (organisation_id, client_id, paid_on);

comment on table public.client_credit_refunds is
  'Refunds of a client''s credit (slice 6.7): the company''s own transfer back to the client, recorded by the owner or Finance with its date and reference. Metalira moves no money. Insert-only.';

create table public.credit_refund_matches (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  refund_id uuid not null,
  statement_line_id uuid not null,
  matched_by uuid not null,
  created_at timestamptz not null default now(),
  constraint credit_refund_matches_organisation_id_id_key unique (organisation_id, id),
  constraint credit_refund_matches_refund_key unique (refund_id),
  constraint credit_refund_matches_line_key unique (statement_line_id),
  constraint credit_refund_matches_refund_fkey foreign key (organisation_id, refund_id)
    references public.client_credit_refunds (organisation_id, id),
  constraint credit_refund_matches_line_fkey foreign key (organisation_id, statement_line_id)
    references public.bank_statement_lines (organisation_id, id)
);

comment on table public.credit_refund_matches is
  'The statement debit that paid a client credit refund (slice 6.7). One each way; insert-only.';

-- Client credit gains the credit note and refund it came from.
alter table public.client_credit_entries
  add column credit_note_id uuid,
  add column refund_id uuid,
  add constraint client_credit_entries_credit_note_fkey foreign key (organisation_id, credit_note_id)
    references public.credit_notes (organisation_id, id),
  add constraint client_credit_entries_refund_fkey foreign key (organisation_id, refund_id)
    references public.client_credit_refunds (organisation_id, id),
  add constraint client_credit_entries_credit_note_key unique (credit_note_id),
  add constraint client_credit_entries_refund_key unique (refund_id);

alter table public.client_credit_entries drop constraint client_credit_entries_kind_value;
alter table public.client_credit_entries add constraint client_credit_entries_kind_value check (
  kind in ('overpayment', 'applied', 'refunded', 'reversal', 'credit_note')
);
alter table public.client_credit_entries drop constraint client_credit_entries_sign;
alter table public.client_credit_entries add constraint client_credit_entries_sign check (
  case kind
    when 'overpayment' then amount_kobo > 0 and payment_id is not null
      and credit_note_id is null and refund_id is null
    when 'applied' then amount_kobo < 0 and allocation_id is not null
      and credit_note_id is null and refund_id is null
    when 'refunded' then amount_kobo < 0 and refund_id is not null and credit_note_id is null
    when 'credit_note' then amount_kobo > 0 and credit_note_id is not null and refund_id is null
      and payment_id is null and allocation_id is null
    else amount_kobo > 0 and allocation_id is not null and credit_note_id is null and refund_id is null
  end
);

comment on table public.client_credit_entries is
  'A client''s credit (slices 6.5 and 6.7), insert-only: overpayment (+), credit_note (+, the cash a credit note released), applied (−), reversal (+), refunded (−). The balance is the sum and never below zero; credit never moves between clients.';

create table public.wht_credit_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  client_id uuid not null,
  -- The client's own number on the WHT credit note, and its date.
  reference text not null
    constraint wht_credit_notes_reference_text check (
      char_length(reference) between 1 and 100
      and reference !~ '[\x01-\x1f\x7f-\x9f<>]'
      -- Never an account number, BVN or NIN (10 or 11 digits), alone or joined to other digits;
      -- only a single unbroken run of 12 or more digits (a NIP session id) may be longer.
      and reference !~ '(^|[^0-9])[0-9]{10,11}($|[^0-9])'
      and (regexp_replace(reference, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
        or reference ~ '^[0-9]{12,40}$')
    ),
  issued_on date not null,
  amount_kobo bigint not null
    constraint wht_credit_notes_amount check (amount_kobo between 1 and 100000000000000),
  currency text not null default 'NGN' constraint wht_credit_notes_currency check (currency = 'NGN'),
  scan_path text,
  scan_sha256 text constraint wht_credit_notes_scan_sha check (scan_sha256 ~ '^[0-9a-f]{64}$'),
  scan_size_bytes integer constraint wht_credit_notes_scan_size check (scan_size_bytes between 1 and 2097152),
  scan_type text constraint wht_credit_notes_scan_type check (scan_type in ('pdf', 'png', 'jpg')),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint wht_credit_notes_organisation_id_id_key unique (organisation_id, id),
  constraint wht_credit_notes_organisation_id_id_client_key unique (organisation_id, id, client_id),
  constraint wht_credit_notes_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint wht_credit_notes_scan_shape check (
    num_nonnulls(scan_path, scan_sha256, scan_size_bytes, scan_type) in (0, 4)
    and (scan_path is null or scan_path = organisation_id::text || '/wht/' || id::text || '.' || scan_type)
  )
);

create index wht_credit_notes_client_idx on public.wht_credit_notes (organisation_id, client_id, issued_on);

comment on table public.wht_credit_notes is
  'WHT credit notes received from clients (slice 6.7): the client''s reference, date, amount and an optional scan in the private billing-evidence bucket. Insert-only; voided by a wht_credit_note_voids row.';

create table public.wht_credit_note_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  wht_credit_note_id uuid not null,
  client_id uuid not null,
  allocation_id uuid not null,
  wht_kobo bigint not null constraint wht_credit_note_items_wht check (wht_kobo between 1 and 100000000000000),
  created_at timestamptz not null default now(),
  constraint wht_credit_note_items_organisation_id_id_key unique (organisation_id, id),
  constraint wht_credit_note_items_note_fkey foreign key (organisation_id, wht_credit_note_id, client_id)
    references public.wht_credit_notes (organisation_id, id, client_id),
  constraint wht_credit_note_items_allocation_fkey foreign key (organisation_id, allocation_id)
    references public.payment_allocations (organisation_id, id),
  constraint wht_credit_note_items_once unique (wht_credit_note_id, allocation_id)
);

create index wht_credit_note_items_allocation_idx
  on public.wht_credit_note_items (organisation_id, allocation_id);

comment on table public.wht_credit_note_items is
  'The allocations (with the WHT the client deducted) a WHT credit note covers (slice 6.7). Insert-only.';

create table public.wht_credit_note_voids (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  wht_credit_note_id uuid not null,
  reason text not null
    constraint wht_credit_note_voids_reason_text check (
      char_length(reason) between 3 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  voided_by uuid not null,
  created_at timestamptz not null default now(),
  constraint wht_credit_note_voids_organisation_id_id_key unique (organisation_id, id),
  constraint wht_credit_note_voids_note_key unique (wht_credit_note_id),
  constraint wht_credit_note_voids_note_fkey foreign key (organisation_id, wht_credit_note_id)
    references public.wht_credit_notes (organisation_id, id)
);

comment on table public.wht_credit_note_voids is
  'A WHT credit note recorded by mistake, voided with a reason (slice 6.7). Insert-only; the allocations it covered are awaited again.';

-- ---------------------------------------------------------------------------
-- 2. Guards (every role, the secret key and the database owner included; ENABLE ALWAYS)
-- ---------------------------------------------------------------------------

-- Rows are written only inside this slice's functions, which set the transaction-local flag
-- metalira.credit_note_write; nothing is ever updated or deleted.
create function private.credit_records_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' or coalesce(current_setting('metalira.credit_note_write', true), '') = '' then
    raise exception 'Credit notes, refunds and WHT credit notes are kept as written.'
      using errcode = 'MLCXA';
  end if;
  return new;
end;
$$;

revoke all on function private.credit_records_guard() from public, anon, authenticated;

create function private.credit_records_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Credit notes, refunds and WHT credit notes are kept as written.'
    using errcode = 'MLCXA';
end;
$$;

revoke all on function private.credit_records_no_truncate() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'credit_notes', 'credit_note_lines', 'credit_note_documents', 'client_credit_refunds',
    'credit_refund_matches', 'wht_credit_notes', 'wht_credit_note_items', 'wht_credit_note_voids'
  ] loop
    execute format(
      'create trigger %1$s_guard before insert or update or delete on public.%1$I
         for each row execute function private.credit_records_guard()', t);
    execute format(
      'create trigger %1$s_no_truncate before truncate on public.%1$I
         for each statement execute function private.credit_records_no_truncate()', t);
    execute format('alter table public.%1$I enable always trigger %1$s_guard', t);
    execute format('alter table public.%1$I enable always trigger %1$s_no_truncate', t);
    execute format(
      'create trigger %1$s_audit after insert on public.%1$I
         for each row execute function private.audit_row_change()', t);
    execute format('alter table public.%1$I enable row level security', t);
    execute format(
      'create policy %1$s_select on public.%1$I for select to authenticated
         using (organisation_id in (select private.role_org_ids(array[''owner'', ''admin'', ''finance''])))',
      t);
    execute format('revoke all on table public.%1$I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%1$I to authenticated, service_role', t);
  end loop;
end;
$$;

-- invoice_line_sources (6.2's guard, every rule kept), plus: on a POSTED invoice, `stands` goes
-- true -> false only inside post_credit_note (the flag names the credit note), for a line that
-- credit note credits with bill_again. Nothing else about a posted invoice's sources changes.
create or replace function private.invoice_line_sources_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lifecycle text;
  -- Set by post_credit_note only around its one UPDATE of these sources, then cleared.
  v_note text := coalesce(current_setting('metalira.credit_note_bill_again', true), '');
begin
  select i.lifecycle into v_lifecycle
  from public.invoices i
  where i.organisation_id = coalesce(new.organisation_id, old.organisation_id)
    and i.id = coalesce(new.invoice_id, old.invoice_id);
  if tg_op = 'UPDATE' and v_lifecycle = 'posted' and v_note <> ''
    and old.stands and not new.stands
    and (to_jsonb(new) - 'stands') = (to_jsonb(old) - 'stands')
    and exists (
      select 1 from public.credit_note_lines cl
      where cl.organisation_id = old.organisation_id and cl.credit_note_id::text = v_note
        and cl.invoice_id = old.invoice_id and cl.invoice_line_id = old.line_id and cl.bill_again
    ) then
    return new;
  end if;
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

-- ---------------------------------------------------------------------------
-- 3. Settlement with credit notes
-- ---------------------------------------------------------------------------

-- What a posted invoice still owes (no role check: definers call it). Null for anything else.
create or replace function private.invoice_outstanding(p_organisation_id uuid, p_invoice_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select i.total_kobo
    - coalesce((
      select sum(pa.amount_kobo + pa.wht_kobo + pa.vat_withheld_kobo)
      from public.payment_allocations pa
      where pa.organisation_id = i.organisation_id and pa.invoice_id = i.id
    ), 0)
    - coalesce((
      select sum(-cn.total_kobo - cn.wht_kept_kobo - cn.vat_kept_kobo - cn.to_credit_kobo)
      from public.credit_notes cn
      where cn.organisation_id = i.organisation_id and cn.invoice_id = i.id
    ), 0)
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id and i.lifecycle = 'posted'
$$;

revoke all on function private.invoice_outstanding(uuid, uuid) from public, anon, authenticated;

drop view public.invoice_balances;
drop function private.invoice_balance_rows();

-- The balances of the caller's companies where they read invoices (owner, admin, Finance,
-- ops_manager), as 6.5 left them plus credit notes: credited_kobo (the credit notes' totals,
-- positive), released_kobo (what they handed back beyond what was owed: WHT and VAT withheld
-- kept, and client credit), and the expected WHT and VAT withheld now: the invoice's less the
-- credit notes' (worked out again on the new amount, the accountant), plus what was kept.
create function private.invoice_balance_rows()
returns table (
  organisation_id uuid,
  invoice_id uuid,
  client_id uuid,
  number text,
  number_value bigint,
  issue_date date,
  due_date date,
  total_kobo bigint,
  expected_wht_kobo bigint,
  expected_vat_withheld_kobo bigint,
  client_deducts_wht text,
  client_withholds_vat boolean,
  paid_kobo bigint,
  cash_paid_kobo bigint,
  wht_recorded_kobo bigint,
  vat_withheld_kobo bigint,
  credited_kobo bigint,
  released_kobo bigint,
  outstanding_kobo bigint,
  currency text
)
language sql
stable
security definer
set search_path = ''
as $$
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
    and i.organisation_id in (
      select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
    )
$$;

revoke all on function private.invoice_balance_rows() from public, anon;
grant execute on function private.invoice_balance_rows() to authenticated;

create view public.invoice_balances
with (security_invoker = true)
as
select * from private.invoice_balance_rows();

comment on view public.invoice_balances is
  'Per posted invoice (slices 6.5 and 6.7): cash paid, credit applied, WHT recorded, VAT withheld, credit notes (credited, released) and outstanding = total − paid − WHT − VAT withheld − credited + released, for the signed-in reader''s companies where they read invoices. Expected WHT and VAT withheld net of credit notes. Status is worked out on read (src/lib/billing/settlement.ts).';

revoke all on public.invoice_balances from anon, authenticated, service_role;
grant select on public.invoice_balances to authenticated, service_role;

-- The exact rule (6.5's, every rule kept) with credit notes in every balance it compares.
create or replace function private.payment_exact_invoice(p_organisation_id uuid, p_line_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_line public.bank_statement_lines%rowtype;
  v_numbers bigint[];
  v_invoice uuid;
begin
  select l.* into v_line
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if v_line.id is null or v_line.direction <> 'credit' or v_line.status <> 'new' then
    return null;
  end if;
  v_numbers := private.invoice_numbers_in(v_line.narration);
  if cardinality(v_numbers) <> 1 then
    return null;
  end if;
  select i.id into v_invoice
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.lifecycle = 'posted'
    and i.number_value = v_numbers[1];
  if v_invoice is null
    or private.invoice_outstanding(p_organisation_id, v_invoice) is distinct from v_line.amount_kobo then
    return null;
  end if;
  -- One pass over the allocations and the credit notes, not one per invoice (money review L11).
  if exists (
    select 1
    from public.invoices i
    left join (
      select pa.invoice_id, sum(pa.amount_kobo + pa.wht_kobo + pa.vat_withheld_kobo) as settled
      from public.payment_allocations pa
      where pa.organisation_id = p_organisation_id
      group by pa.invoice_id
    ) a on a.invoice_id = i.id
    left join (
      select cn.invoice_id,
             sum(-cn.total_kobo - cn.wht_kept_kobo - cn.vat_kept_kobo - cn.to_credit_kobo) as net
      from public.credit_notes cn
      where cn.organisation_id = p_organisation_id
      group by cn.invoice_id
    ) c on c.invoice_id = i.id
    where i.organisation_id = p_organisation_id and i.lifecycle = 'posted' and i.id <> v_invoice
      and i.total_kobo - coalesce(a.settled, 0) - coalesce(c.net, 0) = v_line.amount_kobo
  ) then
    return null;
  end if;
  if exists (
    select 1 from public.bank_statement_lines o
    where o.organisation_id = p_organisation_id and o.id <> v_line.id
      and o.direction = 'credit' and o.status in ('new', 'suspected_duplicate')
      and (
        v_numbers[1] = any (private.invoice_numbers_in(o.narration))
        or exists (
          select 1
          from (
            select mp.candidates
            from public.match_proposals mp
            where mp.organisation_id = p_organisation_id and mp.statement_line_id = o.id
            order by mp.made_at desc, mp.id desc
            limit 1
          ) latest,
          jsonb_array_elements(latest.candidates) c
          where c ->> 'invoice_id' = v_invoice::text
        )
      )
  ) then
    return null;
  end if;
  return v_invoice;
end;
$$;

revoke all on function private.payment_exact_invoice(uuid, uuid) from public, anon, authenticated;

-- BEFORE INSERT on payment_allocations (ENABLE ALWAYS), whichever function writes: a reversal
-- can't take an invoice's settled amounts (all of them, its WHT, its VAT withheld) below what its
-- credit notes released from them, or the invoice would owe again money already handed back as
-- client credit or kept as WHT.
create function private.payment_allocations_credit_note_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settled bigint;
  v_wht bigint;
  v_vat bigint;
  v_released bigint;
  v_wht_kept bigint;
  v_vat_kept bigint;
begin
  if new.entry <> 'reversal' then
    return new;
  end if;
  select coalesce(sum(cn.wht_kept_kobo + cn.vat_kept_kobo + cn.to_credit_kobo), 0),
         coalesce(sum(cn.wht_kept_kobo), 0), coalesce(sum(cn.vat_kept_kobo), 0)
  into v_released, v_wht_kept, v_vat_kept
  from public.credit_notes cn
  where cn.organisation_id = new.organisation_id and cn.invoice_id = new.invoice_id;
  if v_released = 0 then
    return new;
  end if;
  select coalesce(sum(pa.amount_kobo + pa.wht_kobo + pa.vat_withheld_kobo), 0),
         coalesce(sum(pa.wht_kobo), 0), coalesce(sum(pa.vat_withheld_kobo), 0)
  into v_settled, v_wht, v_vat
  from public.payment_allocations pa
  where pa.organisation_id = new.organisation_id and pa.invoice_id = new.invoice_id;
  if v_settled + new.amount_kobo + new.wht_kobo + new.vat_withheld_kobo < v_released
    or v_wht + new.wht_kobo < v_wht_kept
    or v_vat + new.vat_withheld_kobo < v_vat_kept then
    raise exception 'A credit note moved part of what this allocation paid to the client''s credit or kept its WHT, so it can''t be reversed.'
      using errcode = 'MLCXB';
  end if;
  return new;
end;
$$;

revoke all on function private.payment_allocations_credit_note_check() from public, anon, authenticated;

create trigger payment_allocations_credit_note_check before insert on public.payment_allocations
  for each row execute function private.payment_allocations_credit_note_check();
alter table public.payment_allocations enable always trigger payment_allocations_credit_note_check;

-- ---------------------------------------------------------------------------
-- 4. The statement lines guard: a debit matched to a credit refund
-- ---------------------------------------------------------------------------

-- 6.5's lines guard (6.4 and 6.9's rules kept), plus: a debit moves new -> matched once, while its
-- credit refund match is written (the flag names the line, and the match for it exists).
create or replace function private.bank_statement_lines_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keep constant text[] := array['status', 'status_reason', 'status_by', 'status_at'];
  v_group text := coalesce(current_setting('metalira.payout_match', true), '');
begin
  if tg_op = 'INSERT' then
    if coalesce(current_setting('metalira.statement_import', true), '') <> new.import_id::text then
      raise exception 'Statement lines are written only by their import.' using errcode = 'MLBS7';
    end if;
    new.currency := 'NGN';
    new.status_reason := null;
    new.status_by := null;
    new.status_at := null;
    new.created_at := now();
    return new;
  end if;
  if tg_op = 'DELETE'
    or coalesce(current_setting('metalira.statement_line_change', true), '') <> old.id::text
    or (to_jsonb(new) - v_keep) is distinct from (to_jsonb(old) - v_keep) then
    raise exception 'Statement lines are kept as imported. Ignore a line with a reason instead.'
      using errcode = 'MLBS7';
  end if;
  if (old.status = 'suspected_duplicate' and new.status in ('new', 'ignored'))
    or (old.status = 'new' and new.status = 'ignored') then
    new.status_at := now();
    return new;
  end if;
  if old.direction = 'debit' and v_group <> '' and (
    (old.status = 'new' and new.status = 'matched' and exists (
      select 1 from public.payout_item_matches m
      where m.organisation_id = old.organisation_id and m.statement_line_id = old.id
        and m.group_id::text = v_group and m.entry = 'match'
    ))
    or (old.status = 'matched' and new.status = 'new' and exists (
      select 1 from public.payout_item_matches r
      where r.organisation_id = old.organisation_id and r.statement_line_id = old.id
        and r.group_id::text = v_group and r.entry = 'reversal'
    ))
  ) then
    new.status_at := now();
    return new;
  end if;
  -- Slice 6.5: a credit is matched once, while its payment is written.
  if old.direction = 'credit' and old.status = 'new' and new.status = 'matched'
    and coalesce(current_setting('metalira.payment_write', true), '') = 'on'
    and exists (
      select 1 from public.payments p
      where p.organisation_id = old.organisation_id and p.statement_line_id = old.id
    ) then
    new.status_at := now();
    return new;
  end if;
  -- Slice 6.7: a debit is matched once to the client credit refund it paid.
  if old.direction = 'debit' and old.status = 'new' and new.status = 'matched'
    and coalesce(current_setting('metalira.credit_note_write', true), '') = 'refund_match'
    and exists (
      select 1 from public.credit_refund_matches m
      where m.organisation_id = old.organisation_id and m.statement_line_id = old.id
    ) then
    new.status_at := now();
    return new;
  end if;
  raise exception 'That line''s status can''t change that way.' using errcode = 'MLBS8';
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Helpers
-- ---------------------------------------------------------------------------

-- Owner or Finance of the organisation, in a trusted session.
create function private.require_credit_editor(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only the owner or Finance can credit invoices or record refunds.'
      using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.require_credit_editor(uuid) from public, anon, authenticated;

-- A reason or reference: p_min to p_max characters, no control characters or < >, never 10
-- digits in a row (rule 9). Null stays null when p_required is false.
create function private.credit_text(p_text text, p_min integer, p_max integer, p_required boolean)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
begin
  if v = '' and not p_required then
    return null;
  end if;
  if char_length(v) < p_min or char_length(v) > p_max or v ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v ~ '(^|[^0-9])[0-9]{10,11}($|[^0-9])'
    or (regexp_replace(v, '[[:space:].\-/]', '', 'g') ~ '[0-9]{10}'
      and (p_max > 100 or v !~ '^[0-9]{12,40}$')) then
    raise exception 'Use % to % characters, without an account number.', p_min, p_max
      using errcode = 'MLCX5';
  end if;
  return v;
end;
$$;

revoke all on function private.credit_text(text, integer, integer, boolean) from public, anon, authenticated;

-- n / d rounded half away from zero (the engine's roundHalfUp, symmetric), d > 0.
create function private.billing_div_half_away(p_n numeric, p_d numeric)
returns bigint
language sql
immutable
strict
set search_path = ''
as $$
  select case when p_n < 0 then -private.billing_div_half_up(-p_n, p_d)
              else private.billing_div_half_up(p_n, p_d) end
$$;

revoke all on function private.billing_div_half_away(numeric, numeric) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Posting a credit note
-- ---------------------------------------------------------------------------

-- p_lines: [{line_id, amount_kobo (digits, above 0; the amount to credit), bill_again}], each
-- invoice line once. p_expected_total_kobo: the credit note's total the person saw (digits, the
-- positive size), and p_expected_outstanding_kobo what the invoice owed then; the database
-- refuses either changing (MLCX4). Returns the credit note.
create function private.post_credit_note(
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
    if v_amount <= 0 or v_amount > v_left then
      raise exception 'That is more than is left to credit on line %.', v_line.position using errcode = 'MLCX2';
    end if;
    if v_bill and (v_amount <> v_left or v_line.kind = 'manual') then
      raise exception 'Only a line with Work Units or days, credited in full, can be billed again.'
        using errcode = 'MLCX3';
    end if;
    -- 6.0's creditLine: WHT half away from zero, capped at what the line has left; a credit
    -- that clears the line takes exactly the rest.
    v_wht := case
      when v_amount = v_left then -v_wht_left
      else greatest(private.billing_div_half_away(-v_amount::numeric * v_line.wht_rate_bps, 10000), -v_wht_left)
    end;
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
      ), 0) > 0
  ) into v_clears;
  if v_inv.vat_treatment = 'standard' then
    select v_inv.vat_kobo + coalesce(sum(cn.vat_kobo), 0) into v_vat_left
    from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.invoice_id = p_invoice_id;
    v_vat := case
      when v_clears then -v_vat_left
      else greatest(private.billing_div_half_away(v_vatable::numeric * v_inv.vat_rate_bps, 10000), -v_vat_left)
    end;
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

revoke all on function private.post_credit_note(uuid, uuid, jsonb, text, text, text) from public, anon;
grant execute on function private.post_credit_note(uuid, uuid, jsonb, text, text, text) to authenticated;

create function public.post_credit_note(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_lines jsonb,
  p_reason text,
  p_expected_total_kobo text,
  p_expected_outstanding_kobo text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.post_credit_note(
    p_organisation_id, p_invoice_id, p_lines, p_reason, p_expected_total_kobo,
    p_expected_outstanding_kobo
  )
$$;

revoke all on function public.post_credit_note(uuid, uuid, jsonb, text, text, text) from public, anon;
grant execute on function public.post_credit_note(uuid, uuid, jsonb, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Refunds of client credit
-- ---------------------------------------------------------------------------

-- Records the company's own transfer of some of a client's credit back to it: never more than
-- the credit, never in the future. Owner or Finance. Returns the refund.
create function private.record_credit_refund(
  p_organisation_id uuid,
  p_client_id uuid,
  p_amount_kobo text,
  p_paid_on date,
  p_reference text,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_reference text := private.credit_text(p_reference, 1, 100, true);
  v_reason text := private.credit_text(p_reason, 1, 500, false);
  v_amount bigint := private.payment_kobo(to_jsonb(coalesce(p_amount_kobo, '0')));
  v_balance bigint;
  v_id uuid := gen_random_uuid();
begin
  if p_client_id is null or v_amount <= 0 or p_paid_on is null then
    raise exception 'Choose the client, the amount and the day you paid it.' using errcode = '22023';
  end if;
  if p_paid_on > private.org_today(p_organisation_id)
    or p_paid_on < private.org_today(p_organisation_id) - 366 then
    raise exception 'The day you paid it is today or in the last year.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.clients c where c.organisation_id = p_organisation_id and c.id = p_client_id
  ) then
    raise exception 'That client wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.payment_lock(p_organisation_id);
  v_balance := private.client_credit_balance(p_organisation_id, p_client_id);
  if v_amount > v_balance then
    raise exception 'The client has less credit than that.' using errcode = 'MLCX6';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', 'refund', true);
  insert into public.client_credit_refunds (
    id, organisation_id, client_id, amount_kobo, paid_on, reference, reason, recorded_by
  ) values (v_id, p_organisation_id, p_client_id, v_amount, p_paid_on, v_reference, v_reason, v_uid);
  perform set_config('metalira.payment_write', 'on', true);
  insert into public.client_credit_entries (
    organisation_id, client_id, kind, refund_id, amount_kobo, actor_id, reason
  ) values (p_organisation_id, p_client_id, 'refunded', v_id, -v_amount, v_uid, v_reason);
  perform set_config('metalira.payment_write', '', true);
  perform set_config('metalira.credit_note_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.credit_refunded', 'client_credit_refunds', v_id,
    jsonb_build_object('credit_kobo', v_balance::text),
    jsonb_build_object(
      'client_id', p_client_id, 'amount_kobo', v_amount::text, 'paid_on', p_paid_on,
      'credit_kobo', (v_balance - v_amount)::text
    ),
    v_reason
  );
  return v_id;
end;
$$;

revoke all on function private.record_credit_refund(uuid, uuid, text, date, text, text) from public, anon;
grant execute on function private.record_credit_refund(uuid, uuid, text, date, text, text) to authenticated;

create function public.record_credit_refund(
  p_organisation_id uuid,
  p_client_id uuid,
  p_amount_kobo text,
  p_paid_on date,
  p_reference text,
  p_reason text default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_credit_refund(
    p_organisation_id, p_client_id, p_amount_kobo, p_paid_on, p_reference, p_reason
  )
$$;

revoke all on function public.record_credit_refund(uuid, uuid, text, date, text, text) from public, anon;
grant execute on function public.record_credit_refund(uuid, uuid, text, date, text, text) to authenticated;

-- Matches a refund to the statement debit that paid it: a new debit of the company's own account
-- for the same amount, dated on the day paid or up to 10 days after. Owner or Finance.
create function private.match_credit_refund(
  p_organisation_id uuid,
  p_refund_id uuid,
  p_line_id uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_refund public.client_credit_refunds%rowtype;
  v_line public.bank_statement_lines%rowtype;
  v_id uuid := gen_random_uuid();
begin
  if p_refund_id is null or p_line_id is null then
    raise exception 'Choose the refund and the debit.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);
  select r.* into v_refund
  from public.client_credit_refunds r
  where r.organisation_id = p_organisation_id and r.id = p_refund_id;
  if v_refund.id is null then
    raise exception 'That refund wasn''t found.' using errcode = 'P0002';
  end if;
  select l.* into v_line
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.id is null then
    raise exception 'That statement line wasn''t found.' using errcode = 'P0002';
  end if;
  if v_line.direction <> 'debit' or v_line.status <> 'new'
    or v_line.amount_kobo <> v_refund.amount_kobo
    or v_line.value_date not between v_refund.paid_on and v_refund.paid_on + 10
    or exists (
      select 1 from public.credit_refund_matches m
      where m.organisation_id = p_organisation_id and m.refund_id = p_refund_id
    ) then
    raise exception 'That debit doesn''t match the refund: the same amount, money out, from the day paid to 10 days after, not matched yet.'
      using errcode = 'MLCX7';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', 'refund_match', true);
  insert into public.credit_refund_matches (id, organisation_id, refund_id, statement_line_id, matched_by)
  values (v_id, p_organisation_id, p_refund_id, p_line_id, v_uid);
  perform set_config('metalira.statement_line_change', v_line.id::text, true);
  update public.bank_statement_lines
  set status = 'matched', status_reason = 'Client credit refund', status_by = v_uid
  where organisation_id = p_organisation_id and id = v_line.id;
  perform set_config('metalira.statement_line_change', '', true);
  perform set_config('metalira.credit_note_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'billing.credit_refund_matched', 'client_credit_refunds', p_refund_id,
    jsonb_build_object('line_status', 'new'),
    jsonb_build_object('statement_line_id', p_line_id, 'value_date', v_line.value_date)
  );
  return v_id;
end;
$$;

revoke all on function private.match_credit_refund(uuid, uuid, uuid) from public, anon;
grant execute on function private.match_credit_refund(uuid, uuid, uuid) to authenticated;

create function public.match_credit_refund(p_organisation_id uuid, p_refund_id uuid, p_line_id uuid)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.match_credit_refund(p_organisation_id, p_refund_id, p_line_id)
$$;

revoke all on function public.match_credit_refund(uuid, uuid, uuid) from public, anon;
grant execute on function public.match_credit_refund(uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. The WHT credit-note tracker
-- ---------------------------------------------------------------------------

-- The private bucket for WHT credit-note scans: PDF, PNG or JPEG, 2 MB or less. No
-- storage.objects policy names it, so no signed-in role reads, lists or writes its objects; the
-- server checks the bytes, uploads with the secret key and signs 60-second URLs only after
-- open_wht_credit_note_scan said yes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('billing-evidence', 'billing-evidence', false, 2097152,
  array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Records a client's WHT credit note for allocations of that client with WHT recorded, standing
-- (not reversed) and not covered by another WHT credit note that stands. The scan, when given,
-- is already in the bucket at {organisation_id}/wht/{p_id}.{type} with that size (the server
-- uploaded it). Owner or Finance. Returns the id.
create function private.record_wht_credit_note(
  p_organisation_id uuid,
  p_id uuid,
  p_client_id uuid,
  p_reference text,
  p_issued_on date,
  p_amount_kobo text,
  p_allocation_ids uuid[],
  p_scan_type text,
  p_scan_sha256 text,
  p_scan_size_bytes integer
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_reference text := private.credit_text(p_reference, 1, 100, true);
  v_amount bigint := private.payment_kobo(to_jsonb(coalesce(p_amount_kobo, '0')));
  v_path text;
  v_count integer;
  v_wht bigint;
begin
  if p_id is null or p_client_id is null or p_issued_on is null or v_amount <= 0
    or p_allocation_ids is null or cardinality(p_allocation_ids) not between 1 and 200
    or (select count(distinct a) from unnest(p_allocation_ids) a) <> cardinality(p_allocation_ids) then
    raise exception 'Choose the client, the payments it covers, the date and the amount.'
      using errcode = '22023';
  end if;
  if p_issued_on > private.org_today(p_organisation_id) then
    raise exception 'A credit note''s date isn''t in the future.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);
  select count(*), coalesce(sum(a.wht_kobo), 0) into v_count, v_wht
  from public.payment_allocations a
  where a.organisation_id = p_organisation_id and a.id = any (p_allocation_ids)
    and a.client_id = p_client_id and a.entry = 'allocation' and a.wht_kobo > 0
    and not exists (
      select 1 from public.payment_allocations r
      where r.organisation_id = a.organisation_id and r.reverses_id = a.id
    )
    and not exists (
      select 1 from public.wht_credit_note_items it
      where it.organisation_id = a.organisation_id and it.allocation_id = a.id
        and not exists (
          select 1 from public.wht_credit_note_voids v
          where v.organisation_id = it.organisation_id and v.wht_credit_note_id = it.wht_credit_note_id
        )
    );
  if v_count <> cardinality(p_allocation_ids) then
    raise exception 'Each payment must be this client''s, with WHT recorded, not reversed and not covered by another WHT credit note.'
      using errcode = 'MLCX8';
  end if;
  -- The client's certificate covers exactly the WHT recorded on those payments (money review
  -- M2): a shortfall stays awaited until the rest arrives.
  if v_amount <> v_wht then
    raise exception 'The credit note''s amount must equal the WHT recorded on the payments it covers.'
      using errcode = 'MLCX8';
  end if;
  if p_scan_type is not null then
    if p_scan_type not in ('pdf', 'png', 'jpg') or p_scan_sha256 is null
      or p_scan_sha256 !~ '^[0-9a-f]{64}$' or p_scan_size_bytes is null
      or p_scan_size_bytes not between 1 and 2097152 then
      raise exception 'The scan isn''t in storage as recorded.' using errcode = 'MLCX9';
    end if;
    v_path := p_organisation_id::text || '/wht/' || p_id::text || '.' || p_scan_type;
    if not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'billing-evidence' and o.name = v_path
        and (o.metadata ->> 'size') is not null
        and (o.metadata ->> 'size')::bigint = p_scan_size_bytes
    ) then
      raise exception 'The scan isn''t in storage as recorded.' using errcode = 'MLCX9';
    end if;
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', 'wht', true);
  insert into public.wht_credit_notes (
    id, organisation_id, client_id, reference, issued_on, amount_kobo, scan_path, scan_sha256,
    scan_size_bytes, scan_type, recorded_by
  ) values (
    p_id, p_organisation_id, p_client_id, v_reference, p_issued_on, v_amount, v_path,
    case when v_path is not null then p_scan_sha256 end,
    case when v_path is not null then p_scan_size_bytes end,
    case when v_path is not null then p_scan_type end, v_uid
  );
  insert into public.wht_credit_note_items (organisation_id, wht_credit_note_id, client_id, allocation_id, wht_kobo)
  select p_organisation_id, p_id, p_client_id, a.id, a.wht_kobo
  from public.payment_allocations a
  where a.organisation_id = p_organisation_id and a.id = any (p_allocation_ids);
  perform set_config('metalira.credit_note_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'billing.wht_credit_note_recorded', 'wht_credit_notes', p_id, null,
    jsonb_build_object(
      'client_id', p_client_id, 'issued_on', p_issued_on, 'amount_kobo', v_amount::text,
      'wht_recorded_kobo', v_wht::text, 'allocations', cardinality(p_allocation_ids),
      'scan', v_path is not null
    )
  );
  return p_id;
end;
$$;

revoke all on function private.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], text, text, integer)
  from public, anon;
grant execute on function private.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], text, text, integer)
  to authenticated;

create function public.record_wht_credit_note(
  p_organisation_id uuid,
  p_id uuid,
  p_client_id uuid,
  p_reference text,
  p_issued_on date,
  p_amount_kobo text,
  p_allocation_ids uuid[],
  p_scan_type text default null,
  p_scan_sha256 text default null,
  p_scan_size_bytes integer default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_wht_credit_note(
    p_organisation_id, p_id, p_client_id, p_reference, p_issued_on, p_amount_kobo,
    p_allocation_ids, p_scan_type, p_scan_sha256, p_scan_size_bytes
  )
$$;

revoke all on function public.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], text, text, integer)
  from public, anon;
grant execute on function public.record_wht_credit_note(uuid, uuid, uuid, text, date, text, uuid[], text, text, integer)
  to authenticated;

-- Voids a WHT credit note recorded by mistake, with a reason: its allocations are awaited again.
create function private.void_wht_credit_note(p_organisation_id uuid, p_id uuid, p_reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_reason text := private.credit_text(p_reason, 3, 500, true);
  v_id uuid := gen_random_uuid();
begin
  perform private.payment_lock(p_organisation_id);
  if not exists (
    select 1 from public.wht_credit_notes w where w.organisation_id = p_organisation_id and w.id = p_id
  ) then
    raise exception 'That WHT credit note wasn''t found.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.wht_credit_note_voids v
    where v.organisation_id = p_organisation_id and v.wht_credit_note_id = p_id
  ) then
    raise exception 'That WHT credit note was already voided. Reload the page.' using errcode = 'MLCXA';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.credit_note_write', 'wht_void', true);
  insert into public.wht_credit_note_voids (id, organisation_id, wht_credit_note_id, reason, voided_by)
  values (v_id, p_organisation_id, p_id, v_reason, v_uid);
  perform set_config('metalira.credit_note_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.wht_credit_note_voided', 'wht_credit_notes', p_id, null,
    jsonb_build_object('void_id', v_id), v_reason
  );
  return v_id;
end;
$$;

revoke all on function private.void_wht_credit_note(uuid, uuid, text) from public, anon;
grant execute on function private.void_wht_credit_note(uuid, uuid, text) to authenticated;

create function public.void_wht_credit_note(p_organisation_id uuid, p_id uuid, p_reason text)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.void_wht_credit_note(p_organisation_id, p_id, p_reason)
$$;

revoke all on function public.void_wht_credit_note(uuid, uuid, text) from public, anon;
grant execute on function public.void_wht_credit_note(uuid, uuid, text) to authenticated;

-- Yes or no to opening a WHT credit note's scan (owner, Finance), audited, before the server signs
-- a 60-second URL. Returns the path (for the server to sign) and its type.
create function private.open_wht_credit_note_scan(p_organisation_id uuid, p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_row public.wht_credit_notes%rowtype;
begin
  select w.* into v_row
  from public.wht_credit_notes w
  where w.organisation_id = p_organisation_id and w.id = p_id;
  if v_row.id is null or v_row.scan_path is null then
    raise exception 'That scan wasn''t found.' using errcode = 'P0002';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'billing.wht_scan_opened', 'wht_credit_notes', p_id, null, null
  );
  return jsonb_build_object('storage_path', v_row.scan_path, 'scan_type', v_row.scan_type);
end;
$$;

revoke all on function private.open_wht_credit_note_scan(uuid, uuid) from public, anon;
grant execute on function private.open_wht_credit_note_scan(uuid, uuid) to authenticated;

create function public.open_wht_credit_note_scan(p_organisation_id uuid, p_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.open_wht_credit_note_scan(p_organisation_id, p_id)
$$;

revoke all on function public.open_wht_credit_note_scan(uuid, uuid) from public, anon;
grant execute on function public.open_wht_credit_note_scan(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. Credit-note documents
-- ---------------------------------------------------------------------------

-- The server uploaded a credit note's PDF: record it (the secret key; insert-only), with the
-- person whose posting or send made it (or null). MLCX9 when the file isn't in the bucket at the
-- credit note's path with that size.
create function private.record_credit_note_document(
  p_organisation_id uuid,
  p_credit_note_id uuid,
  p_actor uuid,
  p_sha256 text,
  p_size_bytes integer
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_path text;
  v_id uuid;
  v_latest public.credit_note_documents%rowtype;
begin
  perform private.invoice_send_server_only();
  perform pg_advisory_xact_lock(hashtextextended('credit_note_documents:' || coalesce(p_credit_note_id::text, ''), 0));
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_size_bytes is null or p_size_bytes not between 1 and 5242880 then
    raise exception 'The credit note''s PDF isn''t in storage as recorded.' using errcode = 'MLCX9';
  end if;
  if p_actor is not null and not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
  ) then
    raise exception 'That person isn''t in this company.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.credit_notes cn
    where cn.organisation_id = p_organisation_id and cn.id = p_credit_note_id
  ) then
    raise exception 'That credit note wasn''t found.' using errcode = 'P0002';
  end if;
  v_path := p_organisation_id::text || '/credit-notes/' || p_credit_note_id::text || '.pdf';
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'invoices' and o.name = v_path
      and (o.metadata ->> 'size') is not null
      and (o.metadata ->> 'size')::bigint = p_size_bytes
  ) then
    raise exception 'The credit note''s PDF isn''t in storage as recorded.' using errcode = 'MLCX9';
  end if;
  select d.* into v_latest
  from public.credit_note_documents d
  where d.organisation_id = p_organisation_id and d.credit_note_id = p_credit_note_id
  order by d.made_at desc, d.id desc
  limit 1;
  if v_latest.id is not null and v_latest.sha256 = p_sha256 and v_latest.size_bytes = p_size_bytes then
    return v_latest.id;
  end if;
  perform set_config('metalira.audit_channel', 'system', true);
  perform set_config('metalira.credit_note_write', 'document', true);
  insert into public.credit_note_documents (
    organisation_id, credit_note_id, storage_path, sha256, size_bytes, made_by
  )
  values (p_organisation_id, p_credit_note_id, v_path, p_sha256, p_size_bytes, p_actor)
  returning id into v_id;
  perform set_config('metalira.credit_note_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'billing.credit_note_pdf_made', 'credit_notes', p_credit_note_id, null,
    jsonb_build_object('document_id', v_id, 'sha256', p_sha256, 'size_bytes', p_size_bytes)
  );
  return v_id;
end;
$$;

revoke all on function private.record_credit_note_document(uuid, uuid, uuid, text, integer)
  from public, anon, authenticated;
grant execute on function private.record_credit_note_document(uuid, uuid, uuid, text, integer) to service_role;

create function public.record_credit_note_document(
  p_organisation_id uuid,
  p_credit_note_id uuid,
  p_actor uuid,
  p_sha256 text,
  p_size_bytes integer
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_credit_note_document(p_organisation_id, p_credit_note_id, p_actor, p_sha256, p_size_bytes)
$$;

revoke all on function public.record_credit_note_document(uuid, uuid, uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.record_credit_note_document(uuid, uuid, uuid, text, integer) to service_role;

-- Yes or no to downloading a credit note's PDF (owner, Finance), audited, before the server signs
-- a 60-second URL. Returns the document id, its path and the credit note's number.
create function private.open_credit_note_document(p_organisation_id uuid, p_credit_note_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_credit_editor(p_organisation_id);
  v_number text;
  v_doc public.credit_note_documents%rowtype;
begin
  select cn.number into v_number
  from public.credit_notes cn
  where cn.organisation_id = p_organisation_id and cn.id = p_credit_note_id;
  if v_number is null then
    raise exception 'That credit note wasn''t found.' using errcode = 'P0002';
  end if;
  select d.* into v_doc
  from public.credit_note_documents d
  where d.organisation_id = p_organisation_id and d.credit_note_id = p_credit_note_id
  order by d.made_at desc, d.id desc
  limit 1;
  if v_doc.id is null then
    raise exception 'The PDF isn''t made yet. Try again in a minute.' using errcode = 'MLCXC';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'billing.credit_note_pdf_downloaded', 'credit_notes', p_credit_note_id,
    null, jsonb_build_object('document_id', v_doc.id)
  );
  return jsonb_build_object(
    'document_id', v_doc.id, 'storage_path', v_doc.storage_path, 'number', v_number
  );
end;
$$;

revoke all on function private.open_credit_note_document(uuid, uuid) from public, anon;
grant execute on function private.open_credit_note_document(uuid, uuid) to authenticated;

create function public.open_credit_note_document(p_organisation_id uuid, p_credit_note_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.open_credit_note_document(p_organisation_id, p_credit_note_id)
$$;

revoke all on function public.open_credit_note_document(uuid, uuid) from public, anon;
grant execute on function public.open_credit_note_document(uuid, uuid) to authenticated;
