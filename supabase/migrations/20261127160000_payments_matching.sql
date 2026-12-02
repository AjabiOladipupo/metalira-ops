-- Slice 6.5: matching, payments and the Suggested queue (docs/PHASE_6.md 6.5, decisions 10, 11,
-- 14, 15 and 18, "Settlement (6.5 onwards)" and "Matching (6.5, pure)"; the accountant's answers
-- of 1 Dec 2026; CLAUDE.md rules 1, 2, 4, 5, 6 and 9).
--
-- A client pays an invoice by transfer into the company's own account; the company exports its
-- statement and imports it (6.4). This slice turns credit lines into payments. Metalira never
-- moves the money (rule 6): a payment here is a record of a credit already on the statement.
--
-- 1. payments: one per confirmed credit line (statement_line_id unique), for one client, of the
--    line's amount and value date. confirmation 'auto' (the server's exact match: no actor, rule
--    version exact_v1, channel system) or 'person' (the owner or Finance). Payments exist only
--    from statement lines. Insert-only.
-- 2. payment_allocations: what a payment (or a client's credit) paid: the invoice, the cash, the
--    WHT the client deducted and the VAT it withheld. Insert-only; a correction is a reversal row
--    (entry 'reversal', reverses_id, every amount negated) with a reason and an actor, so sums net
--    it out. Reversed cash goes back to the payment's unallocated part (or back to credit).
-- 3. client_credit_entries: the insert-only ledger of a client's credit: overpayment (+), applied
--    (−), reversal (+, an applied credit's allocation reversed); refunded is 6.7's. A client's
--    balance is the sum and never goes below zero. Credit never moves between clients.
-- 4. match_proposals: what the matcher (src/lib/billing/matching.ts) proposed for a credit line:
--    level, reason (no narration), candidate invoices, the allocations filled in for one-click
--    Accept. Written only by the server (record_match_proposals); a newer row supersedes an older
--    one; never edited.
-- 5. invoice_balances (view, security invoker, so RLS applies): per posted invoice, cash paid, WHT
--    recorded, VAT withheld and outstanding = total − cash − WHT − VAT withheld (credit notes join
--    in 6.7). src/lib/billing/settlement.ts is the twin and works out the status on read.
-- 6. bank_statement_lines (6.4's guard as 6.9 left it, every rule kept): a credit moves new ->
--    matched while its payment is written.
-- 7. The exact rule's SQL twin: private.invoice_numbers_in (src/lib/billing/numbers.ts
--    findInvoiceNumbers, lists included) and private.payment_exact_invoice. The server runs
--    auto_confirm_payments after an import commits (the secret key); it confirms a credit only
--    when the amount equals the balance of exactly one posted invoice, that invoice's number is
--    the only one in the narration, no other open invoice has that balance, and no other credit
--    waiting names or proposes that invoice. Never a suspected duplicate, a debit, a line already
--    confirmed, or credit.
-- 8. Functions for people (owner, Finance; trusted session): confirm_payment (Accept or Change:
--    the allocations, WHT and VAT withheld, and credit kept), keep_as_credit, allocate_payment
--    (the unallocated part after a reversal), reverse_allocation, apply_client_credit. Each takes
--    the company's payment lock, locks the line, payment and invoices, and checks the invariants:
--    allocations + credit kept = the payment (at confirmation; at most the unallocated part
--    later); per invoice cash + WHT + VAT withheld <= what it still owes; only posted invoices of
--    the payment's client; VAT withheld only from a client that withholds it, at most the VAT.
--    A WHT difference from the expected WHT never blocks (the accountant): the invoice is Paid with
--    a WHT variance worked out on read.
--
-- Personal data (rule 9): narrations are read here only to find invoice numbers, never copied,
-- never in audit_log or a reason. Reasons refuse 10 digits in a row.
--
-- Refusals: MLMA1 the line isn't a waiting credit (or is already confirmed), MLMA2 no client,
-- MLMA3 the allocations and credit don't add up to the payment, MLMA4 not a posted invoice,
-- MLMA5 another client's invoice, MLMA6 VAT withheld not allowed, MLMA7 more than the invoice
-- owes, MLMA8 not enough credit or unallocated money, MLMA9 not an exact match any more, MLMAA a
-- reason, MLMAB rows are kept as written, MLMAC nothing standing to reverse, MLMAD WHT above 20% of
-- the invoice's amount before VAT.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

-- An allocation's client is its invoice's client (composite foreign key below).
alter table public.invoices
  add constraint invoices_organisation_id_id_client_key unique (organisation_id, id, client_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  client_id uuid not null,
  statement_line_id uuid not null,
  organisation_bank_account_id uuid not null,
  amount_kobo bigint not null
    constraint payments_amount check (amount_kobo > 0 and amount_kobo <= 100000000000000),
  currency text not null default 'NGN' constraint payments_currency check (currency = 'NGN'),
  value_date date not null,
  confirmation text not null
    constraint payments_confirmation_value check (confirmation in ('auto', 'person')),
  rule_version text
    constraint payments_rule_version_text check (rule_version ~ '^[a-z][a-z0-9_]{1,39}$'),
  confirmed_by uuid,
  reason text
    constraint payments_reason_text check (
      char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  created_at timestamptz not null default now(),
  constraint payments_organisation_id_id_key unique (organisation_id, id),
  constraint payments_organisation_id_id_client_key unique (organisation_id, id, client_id),
  constraint payments_statement_line_key unique (statement_line_id),
  constraint payments_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint payments_line_fkey foreign key (organisation_id, statement_line_id)
    references public.bank_statement_lines (organisation_id, id),
  constraint payments_account_fkey foreign key (organisation_id, organisation_bank_account_id)
    references public.organisation_bank_accounts (organisation_id, id),
  constraint payments_confirmation_shape check (
    case confirmation
      when 'auto' then confirmed_by is null and rule_version is not null
      else confirmed_by is not null and rule_version is null
    end
  )
);

create index payments_client_idx on public.payments (organisation_id, client_id, value_date);
create index payments_org_idx on public.payments (organisation_id, created_at desc);

comment on table public.payments is
  'Client payments (slice 6.5): one per confirmed bank statement credit (statement_line_id unique), for one client. auto = the server''s exact match (rule version, no actor); person = owner or Finance. Insert-only; corrections are allocation reversals. No narration is stored.';

create table public.payment_allocations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- 'payment': cash from a payment; 'credit': the client's credit applied to an invoice.
  source text not null constraint payment_allocations_source_value check (source in ('payment', 'credit')),
  payment_id uuid,
  client_id uuid not null,
  invoice_id uuid not null,
  entry text not null
    constraint payment_allocations_entry_value check (entry in ('allocation', 'reversal')),
  reverses_id uuid,
  amount_kobo bigint not null
    constraint payment_allocations_amount_range check (amount_kobo between -100000000000000 and 100000000000000),
  wht_kobo bigint not null default 0
    constraint payment_allocations_wht_range check (wht_kobo between -100000000000000 and 100000000000000),
  vat_withheld_kobo bigint not null default 0
    constraint payment_allocations_vat_range check (vat_withheld_kobo between -100000000000000 and 100000000000000),
  currency text not null default 'NGN' constraint payment_allocations_currency check (currency = 'NGN'),
  confirmation text not null
    constraint payment_allocations_confirmation_value check (confirmation in ('auto', 'person')),
  actor_id uuid,
  reason text
    constraint payment_allocations_reason_text check (
      char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  created_at timestamptz not null default now(),
  constraint payment_allocations_organisation_id_id_key unique (organisation_id, id),
  constraint payment_allocations_reverses_key unique (reverses_id),
  constraint payment_allocations_reverses_fkey foreign key (organisation_id, reverses_id)
    references public.payment_allocations (organisation_id, id),
  constraint payment_allocations_payment_fkey foreign key (organisation_id, payment_id, client_id)
    references public.payments (organisation_id, id, client_id),
  constraint payment_allocations_invoice_fkey foreign key (organisation_id, invoice_id, client_id)
    references public.invoices (organisation_id, id, client_id),
  constraint payment_allocations_source_shape check ((source = 'payment') = (payment_id is not null)),
  constraint payment_allocations_entry_shape check (
    case entry
      when 'allocation' then reverses_id is null and amount_kobo > 0 and wht_kobo >= 0
        and vat_withheld_kobo >= 0
      else reverses_id is not null and amount_kobo < 0 and wht_kobo <= 0 and vat_withheld_kobo <= 0
        and reason is not null
    end
  ),
  constraint payment_allocations_confirmation_shape check (
    case confirmation
      when 'auto' then actor_id is null and entry = 'allocation' and source = 'payment'
        and wht_kobo = 0 and vat_withheld_kobo = 0
      else actor_id is not null
    end
  )
);

create index payment_allocations_invoice_idx on public.payment_allocations (organisation_id, invoice_id);
create index payment_allocations_payment_idx on public.payment_allocations (organisation_id, payment_id)
  where payment_id is not null;
create index payment_allocations_client_idx on public.payment_allocations (organisation_id, client_id);

comment on table public.payment_allocations is
  'What a payment or a client''s credit paid (slice 6.5): invoice, cash, WHT deducted and VAT withheld. Insert-only; a reversal is a new row with every amount negated, a reason and an actor. Written only by the payment functions.';

create table public.client_credit_entries (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  client_id uuid not null,
  kind text not null
    constraint client_credit_entries_kind_value check (
      kind in ('overpayment', 'applied', 'refunded', 'reversal')
    ),
  payment_id uuid,
  allocation_id uuid,
  amount_kobo bigint not null
    constraint client_credit_entries_amount_range check (
      amount_kobo <> 0 and amount_kobo between -100000000000000 and 100000000000000
    ),
  currency text not null default 'NGN' constraint client_credit_entries_currency check (currency = 'NGN'),
  actor_id uuid,
  reason text
    constraint client_credit_entries_reason_text check (
      char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  created_at timestamptz not null default now(),
  constraint client_credit_entries_organisation_id_id_key unique (organisation_id, id),
  constraint client_credit_entries_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint client_credit_entries_payment_fkey foreign key (organisation_id, payment_id, client_id)
    references public.payments (organisation_id, id, client_id),
  constraint client_credit_entries_allocation_fkey foreign key (organisation_id, allocation_id)
    references public.payment_allocations (organisation_id, id),
  constraint client_credit_entries_sign check (
    case kind
      when 'overpayment' then amount_kobo > 0 and payment_id is not null
      when 'applied' then amount_kobo < 0 and allocation_id is not null
      when 'refunded' then amount_kobo < 0
      else amount_kobo > 0 and allocation_id is not null
    end
  )
);

create index client_credit_entries_client_idx on public.client_credit_entries (organisation_id, client_id);
create index client_credit_entries_payment_idx on public.client_credit_entries (organisation_id, payment_id)
  where payment_id is not null;

comment on table public.client_credit_entries is
  'A client''s credit (slice 6.5), insert-only: overpayment (+), applied (−), reversal (+), refunded (−, slice 6.7). The balance is the sum and never below zero; credit never moves between clients.';

create table public.match_proposals (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  statement_line_id uuid not null,
  level text not null
    constraint match_proposals_level_value check (
      level in ('exact', 'high', 'medium', 'low', 'amount_only', 'none')
    ),
  reason text not null
    constraint match_proposals_reason_text check (
      char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  -- [{invoice_id, pattern}]
  candidates jsonb not null
    constraint match_proposals_candidates_shape check (
      jsonb_typeof(candidates) = 'array' and jsonb_array_length(candidates) <= 50
    ),
  -- [{invoice_id, amount_kobo, wht_kobo, vat_withheld_kobo}] (amounts as digit strings), or null.
  allocations jsonb
    constraint match_proposals_allocations_shape check (
      allocations is null
      or (jsonb_typeof(allocations) = 'array' and jsonb_array_length(allocations) between 1 and 50)
    ),
  credit_kept_kobo bigint not null default 0
    constraint match_proposals_credit_range check (credit_kept_kobo between 0 and 100000000000000),
  client_id uuid,
  rule_version text not null
    constraint match_proposals_rule_version_text check (rule_version ~ '^[a-z][a-z0-9_]{1,39}$'),
  made_at timestamptz not null default now(),
  constraint match_proposals_organisation_id_id_key unique (organisation_id, id),
  constraint match_proposals_line_fkey foreign key (organisation_id, statement_line_id)
    references public.bank_statement_lines (organisation_id, id),
  constraint match_proposals_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id)
);

create index match_proposals_line_idx
  on public.match_proposals (organisation_id, statement_line_id, made_at desc);

comment on table public.match_proposals is
  'What the matcher proposed for a bank statement credit (slice 6.5): level, reason (never the narration), candidate invoices and the allocations filled in for Accept. Written only by the server; the newest row per line is the proposal; never edited.';

-- ---------------------------------------------------------------------------
-- 2. Guards (every role, the secret key and the database owner included; ENABLE ALWAYS)
-- ---------------------------------------------------------------------------

-- Rows are written only inside the payment functions, which set the transaction-local flag
-- metalira.payment_write; nothing is ever updated or deleted. A reversal row mirrors the row it
-- reverses, negated.
create function private.payments_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' or coalesce(current_setting('metalira.payment_write', true), '') <> 'on' then
    raise exception 'Payments are kept as written. Reverse an allocation with a reason instead.'
      using errcode = 'MLMAB';
  end if;
  new.currency := 'NGN';
  new.created_at := now();
  return new;
end;
$$;

revoke all on function private.payments_guard() from public, anon, authenticated;

create function private.payment_allocations_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_orig public.payment_allocations%rowtype;
begin
  if tg_op <> 'INSERT' or coalesce(current_setting('metalira.payment_write', true), '') <> 'on' then
    raise exception 'Allocations are kept as written. Reverse one with a reason instead.'
      using errcode = 'MLMAB';
  end if;
  if new.entry = 'reversal' then
    select a.* into v_orig
    from public.payment_allocations a
    where a.organisation_id = new.organisation_id and a.id = new.reverses_id;
    if v_orig.id is null or v_orig.entry <> 'allocation'
      or (v_orig.source, v_orig.payment_id, v_orig.client_id, v_orig.invoice_id,
          -v_orig.amount_kobo, -v_orig.wht_kobo, -v_orig.vat_withheld_kobo)
        is distinct from
         (new.source, new.payment_id, new.client_id, new.invoice_id, new.amount_kobo,
          new.wht_kobo, new.vat_withheld_kobo) then
      raise exception 'A reversal names the allocation it reverses, negated.' using errcode = 'MLMAB';
    end if;
  end if;
  new.currency := 'NGN';
  new.created_at := now();
  return new;
end;
$$;

revoke all on function private.payment_allocations_guard() from public, anon, authenticated;

create function private.client_credit_entries_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' or coalesce(current_setting('metalira.payment_write', true), '') <> 'on' then
    raise exception 'Client credit is kept as written.' using errcode = 'MLMAB';
  end if;
  new.currency := 'NGN';
  new.created_at := now();
  return new;
end;
$$;

revoke all on function private.client_credit_entries_guard() from public, anon, authenticated;

create function private.match_proposals_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' or coalesce(current_setting('metalira.match_proposal', true), '') <> 'on' then
    raise exception 'Match proposals are written by the matcher only, and kept.' using errcode = 'MLMAB';
  end if;
  new.made_at := now();
  return new;
end;
$$;

revoke all on function private.match_proposals_guard() from public, anon, authenticated;

create trigger payments_guard before insert or update or delete on public.payments
  for each row execute function private.payments_guard();
create trigger payment_allocations_guard before insert or update or delete on public.payment_allocations
  for each row execute function private.payment_allocations_guard();
create trigger client_credit_entries_guard before insert or update or delete on public.client_credit_entries
  for each row execute function private.client_credit_entries_guard();
create trigger match_proposals_guard before insert or update or delete on public.match_proposals
  for each row execute function private.match_proposals_guard();

create trigger payments_no_truncate before truncate on public.payments
  for each statement execute function private.billing_no_truncate();
create trigger payment_allocations_no_truncate before truncate on public.payment_allocations
  for each statement execute function private.billing_no_truncate();
create trigger client_credit_entries_no_truncate before truncate on public.client_credit_entries
  for each statement execute function private.billing_no_truncate();
create trigger match_proposals_no_truncate before truncate on public.match_proposals
  for each statement execute function private.billing_no_truncate();

alter table public.payments enable always trigger payments_guard;
alter table public.payment_allocations enable always trigger payment_allocations_guard;
alter table public.client_credit_entries enable always trigger client_credit_entries_guard;
alter table public.match_proposals enable always trigger match_proposals_guard;
alter table public.payments enable always trigger payments_no_truncate;
alter table public.payment_allocations enable always trigger payment_allocations_no_truncate;
alter table public.client_credit_entries enable always trigger client_credit_entries_no_truncate;
alter table public.match_proposals enable always trigger match_proposals_no_truncate;

-- No narration lives in these tables, so the row audit runs as for every billing table. The
-- functions also write one event each with the actor. Proposals are the matcher's notes: one
-- event per batch, no row audit.
create trigger payments_audit after insert on public.payments
  for each row execute function private.audit_row_change();
create trigger payment_allocations_audit after insert on public.payment_allocations
  for each row execute function private.audit_row_change();
create trigger client_credit_entries_audit after insert on public.client_credit_entries
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------------
-- 3. Row-level security and grants: nobody writes directly
-- ---------------------------------------------------------------------------

alter table public.payments enable row level security;
alter table public.payment_allocations enable row level security;
alter table public.client_credit_entries enable row level security;
alter table public.match_proposals enable row level security;

-- Payments and credit: owner, admin and Finance (amounts and clients; no narration is here).
create policy payments_select on public.payments for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
create policy client_credit_entries_select on public.client_credit_entries for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
-- Allocations: owner, admin and Finance (ops managers read only the balances, through
-- invoice_balances below; security review M1).
create policy payment_allocations_select on public.payment_allocations for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
-- Proposals describe statement lines, which only the owner and Finance read (security review M2).
create policy match_proposals_select on public.match_proposals for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'finance'])));

revoke all on table public.payments, public.payment_allocations, public.client_credit_entries,
  public.match_proposals
  from anon, authenticated, service_role;
grant select on table public.payments, public.payment_allocations, public.client_credit_entries,
  public.match_proposals
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Balances (security invoker: each reader sees what RLS lets them)
-- ---------------------------------------------------------------------------

-- The balances of the caller's companies where they read invoices (owner, admin, Finance,
-- ops_manager): aggregates only, so an ops manager sees what each invoice still owes without
-- reading the allocation rows (security review M1). cash_paid_kobo is money from payments only;
-- paid_kobo adds applied client credit (money review L8: a cash-basis report reads cash_paid_kobo).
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
         i.expected_wht_kobo,
         i.expected_vat_withheld_kobo,
         i.client_deducts_wht,
         i.client_withholds_vat,
         coalesce(a.paid, 0)::bigint,
         coalesce(a.cash, 0)::bigint,
         coalesce(a.wht, 0)::bigint,
         coalesce(a.vat, 0)::bigint,
         -- Credit notes join in slice 6.7.
         0::bigint,
         (i.total_kobo - coalesce(a.paid, 0) - coalesce(a.wht, 0) - coalesce(a.vat, 0))::bigint,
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
  'Per posted invoice (slice 6.5): cash paid, credit applied, WHT recorded, VAT withheld and outstanding, from payment_allocations (reversals are negative rows), for the signed-in reader''s companies where they read invoices. Status is worked out on read (src/lib/billing/settlement.ts).';

revoke all on public.invoice_balances from anon, authenticated, service_role;
grant select on public.invoice_balances to authenticated, service_role;

-- What a posted invoice still owes (no role check: definers call it). Null for anything else.
create function private.invoice_outstanding(p_organisation_id uuid, p_invoice_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select i.total_kobo - coalesce((
    select sum(pa.amount_kobo + pa.wht_kobo + pa.vat_withheld_kobo)
    from public.payment_allocations pa
    where pa.organisation_id = i.organisation_id and pa.invoice_id = i.id
  ), 0)
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id and i.lifecycle = 'posted'
$$;

revoke all on function private.invoice_outstanding(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The statement lines guard: credits matched through a payment
-- ---------------------------------------------------------------------------

-- 6.4's lines guard as 6.9 left it, every rule kept, plus: a credit moves new -> matched while its
-- payment is written (the payment flag, and the payment for this line exists).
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
  raise exception 'That line''s status can''t change that way.' using errcode = 'MLBS8';
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The exact rule's SQL twin
-- ---------------------------------------------------------------------------

-- The invoice numbers a narration names, each once, in order: src/lib/billing/numbers.ts
-- findInvoiceNumbers. NFKC, upper case; spaces (no-break ones too), dashes, underscores, dots
-- and backslashes folded to one space; the list separators / , & + kept tight. A mention is INV
-- (not the end of a word), an optional space or slash, 1 to 9 digits not running on, then any
-- list of numbers joined by a separator or " AND " (each with or without INV), or of 3 to 9
-- digits after a plain space.
create function private.invoice_numbers_in(p_narration text)
returns bigint[]
language sql
immutable
set search_path = ''
as $$
  with fold as (
    -- Spaces (no-break ones too: money review H1), backslashes, underscores, dots and dashes.
    select '[[:space:]' || chr(160) || chr(5760) || chr(8192) || '-' || chr(8202) || chr(8232)
      || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279) || '\\_.'
      || chr(8208) || '-' || chr(8213) || '-]+' as class
  ),
  t as (
    select btrim(regexp_replace(
      regexp_replace(upper(normalize(coalesce(p_narration, ''), NFKC)), fold.class, ' ', 'g'),
      ' ?([/,&+]) ?', '\1', 'g'
    )) as s
    from fold
  ),
  mentions as (
    select m.found[1] as mention, m.ord
    from t,
      regexp_matches(
        t.s,
        '(?<![A-Z0-9])INV[ /]?[0-9]{1,9}(?![0-9])(?:(?:[/,&+]| AND )(?:INV[ /]?)?[0-9]{1,9}(?![0-9])| [0-9]{3,9}(?![0-9]))*',
        'g'
      ) with ordinality as m(found, ord)
  ),
  numbers as (
    select (d.digits[1])::bigint as value, mentions.ord * 1000 + d.ord as pos
    from mentions,
      regexp_matches(mentions.mention, '[0-9]{1,9}', 'g') with ordinality as d(digits, ord)
  )
  select coalesce(array_agg(n.value order by n.pos), '{}'::bigint[])
  from (
    select value, min(pos) as pos from numbers where value >= 1 group by value
  ) n
$$;

revoke all on function private.invoice_numbers_in(text) from public, anon, authenticated;

-- The one posted invoice a credit line pays exactly, or null (decision 18; src/lib/billing/
-- matching.ts scoreCredit and proposeCredits are the twin):
--   the line is a credit, new (never a suspected duplicate, ignored or matched line);
--   its narration names exactly one invoice number, of a posted invoice of the company;
--   the amount equals that invoice's balance, and no other posted invoice has that balance;
--   no other credit waiting (new or suspected duplicate) names that invoice or has a proposal
--   naming it.
create function private.payment_exact_invoice(p_organisation_id uuid, p_line_id uuid)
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
  -- One pass over the allocations, not one per invoice (money review L11).
  if exists (
    select 1
    from public.invoices i
    left join (
      select pa.invoice_id, sum(pa.amount_kobo + pa.wht_kobo + pa.vat_withheld_kobo) as settled
      from public.payment_allocations pa
      where pa.organisation_id = p_organisation_id
      group by pa.invoice_id
    ) a on a.invoice_id = i.id
    where i.organisation_id = p_organisation_id and i.lifecycle = 'posted' and i.id <> v_invoice
      and i.total_kobo - coalesce(a.settled, 0) = v_line.amount_kobo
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

-- ---------------------------------------------------------------------------
-- 7. Writing payments and allocations
-- ---------------------------------------------------------------------------

-- Owner or Finance of the organisation, in a trusted session.
create function private.require_payment_editor(p_organisation_id uuid)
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
    raise exception 'Only the owner or Finance can confirm payments.' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.require_payment_editor(uuid) from public, anon, authenticated;

-- A reason: null stays null unless required; 1 to 500 characters, no control characters or < >,
-- never 10 digits in a row.
create function private.payment_reason(p_reason text, p_required boolean)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(coalesce(p_reason, ''));
begin
  if v = '' and not p_required then
    return null;
  end if;
  if char_length(v) not between 1 and 500 or v ~ '[\x01-\x1f\x7f-\x9f<>]'
    or regexp_replace(v, '[[:space:].\-/]', '', 'g') ~ '[0-9]{10}' then
    raise exception 'Say why, in up to 500 characters, without an account number.'
      using errcode = 'MLMAA';
  end if;
  return v;
end;
$$;

revoke all on function private.payment_reason(text, boolean) from public, anon, authenticated;

-- Payments of a company take turns, so two decisions never pay one invoice past its total or use
-- one credit twice.
create function private.payment_lock(p_organisation_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('payments:' || p_organisation_id::text, 0))
$$;

revoke all on function private.payment_lock(uuid) from public, anon, authenticated;

-- Kobo from a JSON digit string (or number) of at most 15 digits, or raises 22023.
create function private.payment_kobo(p jsonb)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := coalesce(p #>> '{}', '0');
begin
  if v !~ '^[0-9]{1,15}$' then
    raise exception 'An amount isn''t a whole number of kobo.' using errcode = '22023';
  end if;
  return v::bigint;
end;
$$;

revoke all on function private.payment_kobo(jsonb) from public, anon, authenticated;

-- The client a set of allocations belongs to: p_client_id when given, else the invoices' one
-- client. Raises MLMA4 for an invoice that isn't a posted invoice of the company, MLMA5 when the
-- invoices belong to different clients or not to p_client_id.
create function private.allocation_client(
  p_organisation_id uuid,
  p_allocations jsonb,
  p_client_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_clients uuid[];
  v_count integer;
begin
  if p_allocations is null or jsonb_typeof(p_allocations) <> 'array'
    or jsonb_array_length(p_allocations) > 50 then
    raise exception 'The allocations weren''t sent.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_allocations) e
    where jsonb_typeof(e) <> 'object' or coalesce(e ->> 'invoice_id', '') !~
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'Choose the invoices to allocate to.' using errcode = '22023';
  end if;
  select count(*) into v_count
  from jsonb_array_elements(p_allocations) e
  where not exists (
    select 1 from public.invoices i
    where i.organisation_id = p_organisation_id and i.id = (e ->> 'invoice_id')::uuid
      and i.lifecycle = 'posted'
  );
  if v_count > 0 then
    raise exception 'Payments go only to posted invoices of this company.' using errcode = 'MLMA4';
  end if;
  select array_agg(distinct i.client_id) into v_clients
  from jsonb_array_elements(p_allocations) e
  join public.invoices i
    on i.organisation_id = p_organisation_id and i.id = (e ->> 'invoice_id')::uuid;
  if cardinality(coalesce(v_clients, '{}')) > 1
    or (p_client_id is not null and cardinality(coalesce(v_clients, '{}')) = 1
      and v_clients[1] <> p_client_id) then
    raise exception 'A payment pays invoices of one client only.' using errcode = 'MLMA5';
  end if;
  if p_client_id is not null then
    if not exists (
      select 1 from public.clients c where c.organisation_id = p_organisation_id and c.id = p_client_id
    ) then
      raise exception 'That client wasn''t found.' using errcode = 'MLMA2';
    end if;
    return p_client_id;
  end if;
  return v_clients[1];
end;
$$;

revoke all on function private.allocation_client(uuid, jsonb, uuid) from public, anon, authenticated;

-- Writes allocations of p_source ('payment' with p_payment_id, or 'credit') for p_client_id, each
-- invoice locked and checked: posted, the client's, cash > 0, WHT and VAT withheld >= 0, VAT
-- withheld only from a client that withholds it and at most the invoice's VAT, and cash + WHT +
-- VAT withheld no more than it still owes. Returns the cash allocated. The caller holds the
-- payment lock and has set the payment flag.
create function private.write_allocations(
  p_organisation_id uuid,
  p_source text,
  p_payment_id uuid,
  p_client_id uuid,
  p_allocations jsonb,
  p_actor uuid,
  p_reason text
)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_e jsonb;
  v_inv public.invoices%rowtype;
  v_amount bigint;
  v_wht bigint;
  v_vat bigint;
  v_owes bigint;
  v_vat_so_far bigint;
  v_wht_so_far bigint;
  v_total bigint := 0;
begin
  if (select count(distinct e ->> 'invoice_id') from jsonb_array_elements(p_allocations) e)
    <> jsonb_array_length(p_allocations) then
    raise exception 'Each invoice once.' using errcode = '22023';
  end if;
  -- Lock the invoices in one order, so two decisions never wait on each other.
  perform 1 from public.invoices i
  where i.organisation_id = p_organisation_id
    and i.id in (select (e ->> 'invoice_id')::uuid from jsonb_array_elements(p_allocations) e)
  order by i.id
  for update;

  for v_e in
    select e from jsonb_array_elements(p_allocations) e order by e ->> 'invoice_id'
  loop
    select i.* into v_inv
    from public.invoices i
    where i.organisation_id = p_organisation_id and i.id = (v_e ->> 'invoice_id')::uuid;
    if v_inv.id is null or v_inv.lifecycle <> 'posted' then
      raise exception 'Payments go only to posted invoices of this company.' using errcode = 'MLMA4';
    end if;
    if v_inv.client_id <> p_client_id then
      raise exception '% belongs to another client.', v_inv.number using errcode = 'MLMA5';
    end if;
    v_amount := private.payment_kobo(v_e -> 'amount_kobo');
    v_wht := private.payment_kobo(v_e -> 'wht_kobo');
    v_vat := private.payment_kobo(v_e -> 'vat_withheld_kobo');
    if v_amount <= 0 then
      raise exception 'Allocate an amount above ₦0 to %.', v_inv.number using errcode = '22023';
    end if;
    if v_vat > 0 then
      if not v_inv.client_withholds_vat then
        raise exception 'The client doesn''t withhold VAT on %.', v_inv.number using errcode = 'MLMA6';
      end if;
      select coalesce(sum(pa.vat_withheld_kobo), 0) into v_vat_so_far
      from public.payment_allocations pa
      where pa.organisation_id = p_organisation_id and pa.invoice_id = v_inv.id;
      if v_vat_so_far + v_vat > v_inv.vat_kobo then
        raise exception 'VAT withheld can''t be more than the VAT on %.', v_inv.number
          using errcode = 'MLMA6';
      end if;
    end if;
    -- WHT never blocks a match when it differs from the expected WHT (the accountant), and the
    -- invoice's own expected WHT is always allowed. Beyond that, WHT is worked out on the amount
    -- before VAT at most at 20% (RULES_NIGERIA: a payee without a TIN is charged twice the rate,
    -- up to 20%; rate lines allow 0 to 2000 bps), so more than that is a typo (money review M2).
    if v_wht > 0 then
      select coalesce(sum(pa.wht_kobo), 0) into v_wht_so_far
      from public.payment_allocations pa
      where pa.organisation_id = p_organisation_id and pa.invoice_id = v_inv.id;
      if v_wht_so_far + v_wht > greatest(
        v_inv.expected_wht_kobo, (v_inv.subtotal_kobo * 2000 + 9999) / 10000
      ) then
        raise exception 'WHT on % can''t be more than 20%% of its amount before VAT.', v_inv.number
          using errcode = 'MLMAD';
      end if;
    end if;
    v_owes := private.invoice_outstanding(p_organisation_id, v_inv.id);
    if v_amount + v_wht + v_vat > v_owes then
      raise exception 'That is more than % still owes.', v_inv.number using errcode = 'MLMA7';
    end if;
    insert into public.payment_allocations (
      id, organisation_id, source, payment_id, client_id, invoice_id, entry, amount_kobo, wht_kobo,
      vat_withheld_kobo, confirmation, actor_id, reason
    ) values (
      -- Only apply_client_credit names the row (its credit entry points at it).
      coalesce(case when p_source = 'credit' then (v_e ->> 'id')::uuid end, gen_random_uuid()),
      p_organisation_id, p_source,
      p_payment_id, p_client_id, v_inv.id, 'allocation', v_amount, v_wht, v_vat,
      case when p_actor is null then 'auto' else 'person' end, p_actor, p_reason
    );
    v_total := v_total + v_amount;
  end loop;
  return v_total;
end;
$$;

revoke all on function private.write_allocations(uuid, text, uuid, uuid, jsonb, uuid, text)
  from public, anon, authenticated;

-- A payment's money not yet allocated or kept as credit (after a reversal). No role check.
create function private.payment_unallocated(p_organisation_id uuid, p_payment_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select p.amount_kobo
    - coalesce((
      select sum(pa.amount_kobo) from public.payment_allocations pa
      where pa.organisation_id = p.organisation_id and pa.payment_id = p.id
    ), 0)
    - coalesce((
      select sum(ce.amount_kobo) from public.client_credit_entries ce
      where ce.organisation_id = p.organisation_id and ce.payment_id = p.id
        and ce.kind = 'overpayment'
    ), 0)
  from public.payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id
$$;

revoke all on function private.payment_unallocated(uuid, uuid) from public, anon, authenticated;

-- A client's credit balance. No role check.
create function private.client_credit_balance(p_organisation_id uuid, p_client_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(ce.amount_kobo), 0)::bigint
  from public.client_credit_entries ce
  where ce.organisation_id = p_organisation_id and ce.client_id = p_client_id
$$;

revoke all on function private.client_credit_balance(uuid, uuid) from public, anon, authenticated;

-- Confirms one credit line as a payment, in one go: the payment, its allocations, the credit kept,
-- the line's status and the audit event. p_actor null means the server's exact match (auto),
-- checked against the exact rule again here: one allocation of the whole amount to the exact
-- invoice, no WHT, no VAT, no credit. Returns the payment id.
create function private.apply_payment(
  p_organisation_id uuid,
  p_line_id uuid,
  p_client_id uuid,
  p_allocations jsonb,
  p_credit_kept_kobo text,
  p_actor uuid,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_line public.bank_statement_lines%rowtype;
  v_auto boolean := p_actor is null;
  v_reason text := private.payment_reason(p_reason, v_auto);
  v_payment uuid := gen_random_uuid();
  v_client uuid;
  v_credit bigint := private.payment_kobo(to_jsonb(coalesce(p_credit_kept_kobo, '0')));
  v_allocated bigint;
  v_exact uuid;
begin
  if p_line_id is null then
    raise exception 'Choose the statement line.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);

  select l.* into v_line
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id
  for update;
  if v_line.id is null then
    raise exception 'That statement line wasn''t found.' using errcode = 'P0002';
  end if;
  if v_line.direction <> 'credit' then
    raise exception 'Only money in can pay an invoice. This line is money out.' using errcode = 'MLMA1';
  end if;
  if v_line.status <> 'new' or exists (
    select 1 from public.payments p
    where p.organisation_id = p_organisation_id and p.statement_line_id = v_line.id
  ) then
    raise exception 'That credit isn''t waiting for a match. Reload the page.' using errcode = 'MLMA1';
  end if;

  v_client := private.allocation_client(p_organisation_id, coalesce(p_allocations, '[]'::jsonb), p_client_id);
  if v_client is null then
    raise exception 'Choose the client who paid.' using errcode = 'MLMA2';
  end if;

  if v_auto then
    v_exact := private.payment_exact_invoice(p_organisation_id, v_line.id);
    if v_exact is null or v_credit <> 0 or jsonb_array_length(p_allocations) <> 1
      or (p_allocations -> 0 ->> 'invoice_id')::uuid <> v_exact
      or private.payment_kobo(p_allocations -> 0 -> 'amount_kobo') <> v_line.amount_kobo
      or private.payment_kobo(p_allocations -> 0 -> 'wht_kobo') <> 0
      or private.payment_kobo(p_allocations -> 0 -> 'vat_withheld_kobo') <> 0 then
      raise exception 'That credit isn''t an exact match any more.' using errcode = 'MLMA9';
    end if;
  end if;

  perform set_config('metalira.audit_channel', case when v_auto then 'system' else 'web' end, true);
  perform set_config('metalira.payment_write', 'on', true);

  insert into public.payments (
    id, organisation_id, client_id, statement_line_id, organisation_bank_account_id, amount_kobo,
    value_date, confirmation, rule_version, confirmed_by, reason
  ) values (
    v_payment, p_organisation_id, v_client, v_line.id, v_line.organisation_bank_account_id,
    v_line.amount_kobo, v_line.value_date, case when v_auto then 'auto' else 'person' end,
    case when v_auto then 'exact_v1' end, p_actor, v_reason
  );

  v_allocated := private.write_allocations(
    p_organisation_id, 'payment', v_payment, v_client, coalesce(p_allocations, '[]'::jsonb),
    p_actor, v_reason
  );
  if v_allocated + v_credit <> v_line.amount_kobo then
    raise exception 'The allocations and the credit kept must add up to the payment.'
      using errcode = 'MLMA3';
  end if;
  if v_credit > 0 then
    insert into public.client_credit_entries (
      organisation_id, client_id, kind, payment_id, amount_kobo, actor_id, reason
    ) values (p_organisation_id, v_client, 'overpayment', v_payment, v_credit, p_actor, v_reason);
  end if;

  perform set_config('metalira.statement_line_change', v_line.id::text, true);
  update public.bank_statement_lines
  set status = 'matched',
      status_reason = coalesce(v_reason, 'Payment confirmed'),
      status_by = p_actor
  where organisation_id = p_organisation_id and id = v_line.id;
  perform set_config('metalira.statement_line_change', '', true);
  perform set_config('metalira.payment_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, p_actor, 'billing.payment_confirmed', 'payments', v_payment,
    jsonb_build_object('line_status', 'new'),
    jsonb_build_object(
      'statement_line_id', v_line.id, 'client_id', v_client,
      'amount_kobo', v_line.amount_kobo::text, 'allocated_kobo', v_allocated::text,
      'credit_kept_kobo', v_credit::text, 'invoices', jsonb_array_length(p_allocations),
      'value_date', v_line.value_date,
      'confirmation', case when v_auto then 'auto' else 'person' end,
      'rule_version', case when v_auto then 'exact_v1' end
    ),
    v_reason
  );
  return v_payment;
end;
$$;

revoke all on function private.apply_payment(uuid, uuid, uuid, jsonb, text, uuid, text)
  from public, anon, authenticated;

-- A person confirms a credit: Accept (the proposal's allocations) or Change (their own). Owner or
-- Finance, in a trusted session. p_client_id is needed only when nothing is allocated (credit).
create function private.confirm_payment(
  p_organisation_id uuid,
  p_line_id uuid,
  p_client_id uuid,
  p_allocations jsonb,
  p_credit_kept_kobo text,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payment_editor(p_organisation_id);
begin
  return private.apply_payment(
    p_organisation_id, p_line_id, p_client_id, coalesce(p_allocations, '[]'::jsonb),
    coalesce(p_credit_kept_kobo, '0'), v_uid, p_reason
  );
end;
$$;

revoke all on function private.confirm_payment(uuid, uuid, uuid, jsonb, text, text) from public, anon;
grant execute on function private.confirm_payment(uuid, uuid, uuid, jsonb, text, text) to authenticated;

create function public.confirm_payment(
  p_organisation_id uuid,
  p_line_id uuid,
  p_client_id uuid,
  p_allocations jsonb,
  p_credit_kept_kobo text,
  p_reason text default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.confirm_payment(
    p_organisation_id, p_line_id, p_client_id, p_allocations, p_credit_kept_kobo, p_reason
  )
$$;

revoke all on function public.confirm_payment(uuid, uuid, uuid, jsonb, text, text) from public, anon;
grant execute on function public.confirm_payment(uuid, uuid, uuid, jsonb, text, text) to authenticated;

-- Keep a credit as the client's credit: a payment with nothing allocated. Owner or Finance.
create function private.keep_as_credit(
  p_organisation_id uuid,
  p_line_id uuid,
  p_client_id uuid,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payment_editor(p_organisation_id);
  v_amount bigint;
begin
  if p_client_id is null then
    raise exception 'Choose the client who paid.' using errcode = 'MLMA2';
  end if;
  select l.amount_kobo into v_amount
  from public.bank_statement_lines l
  where l.organisation_id = p_organisation_id and l.id = p_line_id;
  if v_amount is null then
    raise exception 'That statement line wasn''t found.' using errcode = 'P0002';
  end if;
  return private.apply_payment(
    p_organisation_id, p_line_id, p_client_id, '[]'::jsonb, v_amount::text, v_uid,
    private.payment_reason(p_reason, true)
  );
end;
$$;

revoke all on function private.keep_as_credit(uuid, uuid, uuid, text) from public, anon;
grant execute on function private.keep_as_credit(uuid, uuid, uuid, text) to authenticated;

create function public.keep_as_credit(
  p_organisation_id uuid,
  p_line_id uuid,
  p_client_id uuid,
  p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.keep_as_credit(p_organisation_id, p_line_id, p_client_id, p_reason)
$$;

revoke all on function public.keep_as_credit(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.keep_as_credit(uuid, uuid, uuid, text) to authenticated;

-- Allocates a payment's unallocated part (money a reversal put back) to the client's invoices,
-- with any of it kept as credit. Owner or Finance.
create function private.allocate_payment(
  p_organisation_id uuid,
  p_payment_id uuid,
  p_allocations jsonb,
  p_credit_kept_kobo text,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payment_editor(p_organisation_id);
  v_reason text := private.payment_reason(p_reason, false);
  v_payment public.payments%rowtype;
  v_free bigint;
  v_allocated bigint;
  v_credit bigint := private.payment_kobo(to_jsonb(coalesce(p_credit_kept_kobo, '0')));
begin
  if p_payment_id is null then
    raise exception 'Choose the payment and the amounts.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);
  select p.* into v_payment
  from public.payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id;
  if v_payment.id is null then
    raise exception 'That payment wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.allocation_client(p_organisation_id, coalesce(p_allocations, '[]'::jsonb), v_payment.client_id);
  v_free := private.payment_unallocated(p_organisation_id, p_payment_id);

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.payment_write', 'on', true);
  v_allocated := private.write_allocations(
    p_organisation_id, 'payment', p_payment_id, v_payment.client_id,
    coalesce(p_allocations, '[]'::jsonb), v_uid, v_reason
  );
  if v_allocated + v_credit = 0 then
    raise exception 'Allocate something or keep it as credit.' using errcode = '22023';
  end if;
  if v_allocated + v_credit > v_free then
    raise exception 'That is more than the payment has left to allocate.' using errcode = 'MLMA8';
  end if;
  if v_credit > 0 then
    insert into public.client_credit_entries (
      organisation_id, client_id, kind, payment_id, amount_kobo, actor_id, reason
    ) values (
      p_organisation_id, v_payment.client_id, 'overpayment', p_payment_id, v_credit, v_uid, v_reason
    );
  end if;
  perform set_config('metalira.payment_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.payment_allocated', 'payments', p_payment_id,
    jsonb_build_object('unallocated_kobo', v_free::text),
    jsonb_build_object(
      'allocated_kobo', v_allocated::text, 'credit_kept_kobo', v_credit::text,
      'invoices', jsonb_array_length(coalesce(p_allocations, '[]'::jsonb))
    ),
    v_reason
  );
  return p_payment_id;
end;
$$;

revoke all on function private.allocate_payment(uuid, uuid, jsonb, text, text) from public, anon;
grant execute on function private.allocate_payment(uuid, uuid, jsonb, text, text) to authenticated;

create function public.allocate_payment(
  p_organisation_id uuid,
  p_payment_id uuid,
  p_allocations jsonb,
  p_credit_kept_kobo text,
  p_reason text default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.allocate_payment(
    p_organisation_id, p_payment_id, p_allocations, p_credit_kept_kobo, p_reason
  )
$$;

revoke all on function public.allocate_payment(uuid, uuid, jsonb, text, text) from public, anon;
grant execute on function public.allocate_payment(uuid, uuid, jsonb, text, text) to authenticated;

-- Reverses one allocation with a reason: a new row with every amount negated. Cash from a payment
-- goes back to the payment's unallocated part; credit applied goes back to the client's credit.
-- The invoice owes it again. Owner or Finance.
create function private.reverse_allocation(
  p_organisation_id uuid,
  p_allocation_id uuid,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payment_editor(p_organisation_id);
  v_reason text := private.payment_reason(p_reason, true);
  v_orig public.payment_allocations%rowtype;
  v_id uuid := gen_random_uuid();
begin
  if p_allocation_id is null then
    raise exception 'Choose the allocation to reverse.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);
  select a.* into v_orig
  from public.payment_allocations a
  where a.organisation_id = p_organisation_id and a.id = p_allocation_id;
  if v_orig.id is null then
    raise exception 'That allocation wasn''t found.' using errcode = 'P0002';
  end if;
  if v_orig.entry <> 'allocation' or exists (
    select 1 from public.payment_allocations r
    where r.organisation_id = p_organisation_id and r.reverses_id = v_orig.id
  ) then
    raise exception 'That allocation was already reversed. Reload the page.' using errcode = 'MLMAC';
  end if;
  perform 1 from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = v_orig.invoice_id
  for update;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.payment_write', 'on', true);
  insert into public.payment_allocations (
    id, organisation_id, source, payment_id, client_id, invoice_id, entry, reverses_id,
    amount_kobo, wht_kobo, vat_withheld_kobo, confirmation, actor_id, reason
  ) values (
    v_id, p_organisation_id, v_orig.source, v_orig.payment_id, v_orig.client_id,
    v_orig.invoice_id, 'reversal', v_orig.id, -v_orig.amount_kobo, -v_orig.wht_kobo,
    -v_orig.vat_withheld_kobo, 'person', v_uid, v_reason
  );
  if v_orig.source = 'credit' then
    insert into public.client_credit_entries (
      organisation_id, client_id, kind, allocation_id, amount_kobo, actor_id, reason
    ) values (
      p_organisation_id, v_orig.client_id, 'reversal', v_id, v_orig.amount_kobo, v_uid, v_reason
    );
  end if;
  perform set_config('metalira.payment_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.allocation_reversed', 'payment_allocations', v_orig.id,
    jsonb_build_object(
      'invoice_id', v_orig.invoice_id, 'payment_id', v_orig.payment_id, 'source', v_orig.source,
      'amount_kobo', v_orig.amount_kobo::text, 'wht_kobo', v_orig.wht_kobo::text,
      'vat_withheld_kobo', v_orig.vat_withheld_kobo::text
    ),
    jsonb_build_object('reversal_id', v_id),
    v_reason
  );
  return v_id;
end;
$$;

revoke all on function private.reverse_allocation(uuid, uuid, text) from public, anon;
grant execute on function private.reverse_allocation(uuid, uuid, text) to authenticated;

create function public.reverse_allocation(
  p_organisation_id uuid,
  p_allocation_id uuid,
  p_reason text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.reverse_allocation(p_organisation_id, p_allocation_id, p_reason)
$$;

revoke all on function public.reverse_allocation(uuid, uuid, text) from public, anon;
grant execute on function public.reverse_allocation(uuid, uuid, text) to authenticated;

-- Applies a client's credit to one of its open invoices (decision 15): an allocation from credit
-- and an 'applied' entry. Never more than the credit, never to another client. Owner or Finance.
create function private.apply_client_credit(
  p_organisation_id uuid,
  p_client_id uuid,
  p_invoice_id uuid,
  p_amount_kobo text,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payment_editor(p_organisation_id);
  v_reason text := private.payment_reason(p_reason, false);
  v_id uuid := gen_random_uuid();
  v_balance bigint;
  v_amount bigint := private.payment_kobo(to_jsonb(coalesce(p_amount_kobo, '0')));
begin
  if p_client_id is null or p_invoice_id is null or v_amount <= 0 then
    raise exception 'Choose the invoice and an amount above ₦0.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);
  perform private.allocation_client(
    p_organisation_id, jsonb_build_array(jsonb_build_object('invoice_id', p_invoice_id)), p_client_id
  );
  v_balance := private.client_credit_balance(p_organisation_id, p_client_id);
  if v_amount > v_balance then
    raise exception 'The client has less credit than that.' using errcode = 'MLMA8';
  end if;

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.payment_write', 'on', true);
  perform private.write_allocations(
    p_organisation_id, 'credit', null, p_client_id,
    jsonb_build_array(jsonb_build_object(
      'id', v_id, 'invoice_id', p_invoice_id, 'amount_kobo', v_amount::text
    )),
    v_uid, v_reason
  );
  insert into public.client_credit_entries (
    organisation_id, client_id, kind, allocation_id, amount_kobo, actor_id, reason
  ) values (p_organisation_id, p_client_id, 'applied', v_id, -v_amount, v_uid, v_reason);
  perform set_config('metalira.payment_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, v_uid, 'billing.credit_applied', 'payment_allocations', v_id,
    jsonb_build_object('credit_kobo', v_balance::text),
    jsonb_build_object(
      'client_id', p_client_id, 'invoice_id', p_invoice_id, 'amount_kobo', v_amount::text,
      'credit_kobo', (v_balance - v_amount)::text
    ),
    v_reason
  );
  return v_id;
end;
$$;

revoke all on function private.apply_client_credit(uuid, uuid, uuid, text, text) from public, anon;
grant execute on function private.apply_client_credit(uuid, uuid, uuid, text, text) to authenticated;

create function public.apply_client_credit(
  p_organisation_id uuid,
  p_client_id uuid,
  p_invoice_id uuid,
  p_amount_kobo text,
  p_reason text default null
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.apply_client_credit(
    p_organisation_id, p_client_id, p_invoice_id, p_amount_kobo, p_reason
  )
$$;

revoke all on function public.apply_client_credit(uuid, uuid, uuid, text, text) from public, anon;
grant execute on function public.apply_client_credit(uuid, uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. The server's steps after an import commits (the secret key only)
-- ---------------------------------------------------------------------------

-- Stores the matcher's proposals for waiting credits of the company. Each element:
-- {line_id, level, reason, candidates: [{invoice_id, pattern}], allocations: [{invoice_id,
-- amount_kobo, wht_kobo, vat_withheld_kobo}] | null, credit_kept_kobo, client_id | null}.
-- A line that isn't a waiting credit, or whose latest proposal says the same, is skipped. Returns
-- the number stored.
create function private.record_match_proposals(p_organisation_id uuid, p_proposals jsonb)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_p jsonb;
  v_line uuid;
  v_latest public.match_proposals%rowtype;
  v_stored integer := 0;
  v_client uuid;
  v_allocations jsonb;
  v_candidates jsonb;
  v_credit bigint;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server records match proposals.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_proposals is null or jsonb_typeof(p_proposals) <> 'array'
    or jsonb_array_length(p_proposals) > 20000 then
    raise exception 'The proposals weren''t sent.' using errcode = '22023';
  end if;
  perform set_config('metalira.match_proposal', 'on', true);
  for v_p in select e from jsonb_array_elements(p_proposals) e
  loop
    if jsonb_typeof(v_p) <> 'object'
      or coalesce(v_p ->> 'line_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'A proposal isn''t valid.' using errcode = '22023';
    end if;
    v_line := (v_p ->> 'line_id')::uuid;
    if not exists (
      select 1 from public.bank_statement_lines l
      where l.organisation_id = p_organisation_id and l.id = v_line and l.direction = 'credit'
        and l.status in ('new', 'suspected_duplicate')
    ) then
      continue;
    end if;
    -- Rebuilt from known keys only, each value checked (security review L2).
    if coalesce(v_p ->> 'level', '') not in ('exact', 'high', 'medium', 'low', 'amount_only', 'none')
      or coalesce(jsonb_typeof(v_p -> 'candidates'), 'array') <> 'array'
      or coalesce(jsonb_typeof(v_p -> 'allocations'), 'null') not in ('array', 'null')
      or exists (
        select 1
        from jsonb_array_elements(
          coalesce(v_p -> 'candidates', '[]'::jsonb)
          || case when jsonb_typeof(v_p -> 'allocations') = 'array' then v_p -> 'allocations'
               else '[]'::jsonb end
        ) c
        where jsonb_typeof(c) <> 'object'
          or coalesce(c ->> 'invoice_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      )
      or exists (
        select 1 from jsonb_array_elements(coalesce(v_p -> 'candidates', '[]'::jsonb)) c
        where c ->> 'pattern' is not null
          and c ->> 'pattern' not in ('full', 'less_wht', 'less_wht_and_vat')
      )
      or coalesce(v_p ->> 'client_id', '') !~ '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$' then
      raise exception 'A proposal isn''t valid.' using errcode = '22023';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
             'invoice_id', x.c ->> 'invoice_id', 'pattern', x.c ->> 'pattern'
           ) order by x.o), '[]'::jsonb)
    into v_candidates
    from jsonb_array_elements(coalesce(v_p -> 'candidates', '[]'::jsonb)) with ordinality as x(c, o);
    if jsonb_typeof(v_p -> 'allocations') = 'array' then
      select jsonb_agg(jsonb_build_object(
               'invoice_id', x.a ->> 'invoice_id',
               'amount_kobo', private.payment_kobo(x.a -> 'amount_kobo')::text,
               'wht_kobo', private.payment_kobo(x.a -> 'wht_kobo')::text,
               'vat_withheld_kobo', private.payment_kobo(x.a -> 'vat_withheld_kobo')::text
             ) order by x.o)
      into v_allocations
      from jsonb_array_elements(v_p -> 'allocations') with ordinality as x(a, o);
    else
      v_allocations := null;
    end if;
    v_credit := private.payment_kobo(coalesce(v_p -> 'credit_kept_kobo', '0'::jsonb));
    v_client := nullif(v_p ->> 'client_id', '')::uuid;
    if exists (
      select 1 from jsonb_array_elements(v_candidates || coalesce(v_allocations, '[]'::jsonb)) c
      where not exists (
        select 1 from public.invoices i
        where i.organisation_id = p_organisation_id and i.lifecycle = 'posted'
          and i.id::text = c ->> 'invoice_id'
      )
    ) then
      raise exception 'A proposal names an invoice that isn''t posted.' using errcode = '22023';
    end if;
    select mp.* into v_latest
    from public.match_proposals mp
    where mp.organisation_id = p_organisation_id and mp.statement_line_id = v_line
    order by mp.made_at desc, mp.id desc
    limit 1;
    if v_latest.id is not null
      and (v_latest.level, v_latest.reason, v_latest.candidates, v_latest.allocations,
           v_latest.credit_kept_kobo, v_latest.client_id)
        is not distinct from
          (v_p ->> 'level', v_p ->> 'reason', v_candidates, v_allocations, v_credit, v_client) then
      continue;
    end if;
    insert into public.match_proposals (
      organisation_id, statement_line_id, level, reason, candidates, allocations, credit_kept_kobo,
      client_id, rule_version
    ) values (
      p_organisation_id, v_line, v_p ->> 'level', v_p ->> 'reason', v_candidates, v_allocations,
      v_credit, v_client, 'exact_v1'
    );
    v_stored := v_stored + 1;
  end loop;
  perform set_config('metalira.match_proposal', '', true);
  if v_stored > 0 then
    perform set_config('metalira.audit_channel', 'system', true);
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
    values (
      p_organisation_id, null, 'billing.match_proposals_recorded', 'match_proposals', null,
      null, jsonb_build_object('proposals', v_stored), null
    );
  end if;
  return v_stored;
end;
$$;

revoke all on function private.record_match_proposals(uuid, jsonb) from public, anon, authenticated;
grant execute on function private.record_match_proposals(uuid, jsonb) to service_role;

create function public.record_match_proposals(p_organisation_id uuid, p_proposals jsonb)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_match_proposals(p_organisation_id, p_proposals)
$$;

revoke all on function public.record_match_proposals(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_match_proposals(uuid, jsonb) to service_role;

-- Confirms every new credit of the import that pays one invoice exactly, with nobody touching it
-- (the "done when"). A credit that isn't exact any more is left for a person. Returns {checked,
-- confirmed, payment_ids}.
create function private.auto_confirm_payments(p_organisation_id uuid, p_import_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_line record;
  v_invoice uuid;
  v_checked integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_payment uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server confirms payments on its own.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_import_id is null then
    raise exception 'Name the company and the import.' using errcode = '22023';
  end if;
  perform private.payment_lock(p_organisation_id);

  for v_line in
    select l.id, l.amount_kobo
    from public.bank_statement_lines l
    where l.organisation_id = p_organisation_id and l.import_id = p_import_id
      and l.direction = 'credit' and l.status = 'new'
    order by l."position"
  loop
    v_checked := v_checked + 1;
    v_invoice := private.payment_exact_invoice(p_organisation_id, v_line.id);
    if v_invoice is null then
      continue;
    end if;
    begin
      v_payment := private.apply_payment(
        p_organisation_id, v_line.id, null,
        jsonb_build_array(jsonb_build_object(
          'invoice_id', v_invoice, 'amount_kobo', v_line.amount_kobo::text,
          'wht_kobo', '0', 'vat_withheld_kobo', '0'
        )),
        '0', null, 'Exact match: the amount and the invoice number'
      );
      v_ids := v_ids || to_jsonb(v_payment);
    exception when sqlstate 'MLMA1' or sqlstate 'MLMA4' or sqlstate 'MLMA5' or sqlstate 'MLMA7'
      or sqlstate 'MLMA9' then
      -- Left for a person.
      null;
    end;
  end loop;

  return jsonb_build_object(
    'checked', v_checked, 'confirmed', jsonb_array_length(v_ids), 'payment_ids', v_ids
  );
end;
$$;

revoke all on function private.auto_confirm_payments(uuid, uuid) from public, anon, authenticated;
grant execute on function private.auto_confirm_payments(uuid, uuid) to service_role;

create function public.auto_confirm_payments(p_organisation_id uuid, p_import_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.auto_confirm_payments(p_organisation_id, p_import_id)
$$;

revoke all on function public.auto_confirm_payments(uuid, uuid) from public, anon, authenticated;
grant execute on function public.auto_confirm_payments(uuid, uuid) to service_role;
