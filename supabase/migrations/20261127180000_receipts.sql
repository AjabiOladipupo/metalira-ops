-- Slice 6.6: receipts (docs/PHASE_6.md 6.6, decision 17, the 6.3 and 6.5 "As built" notes;
-- CLAUDE.md rules 1, 2, 4, 5, 6, 8 and 9).
--
-- A receipt says what one payment paid. Metalira never moves the money (rule 6): the payment is a
-- credit already on the company's own bank statement (6.5).
--
-- 1. receipts: one standing receipt per payment, numbered RCT-0001, RCT-0002, ... from
--    billing_sequences (private.next_billing_number(org, 'receipt')) inside the transaction that
--    confirms the payment (private.apply_payment: the exact match, Accept, Change, Keep as
--    credit) or allocates it again (allocate_payment), so a refused confirmation gives its number
--    back and numbers have no gaps. A receipt is a snapshot: the amount received, what was
--    allocated, the credit kept, the value date, the company's details, the client's legal name
--    and the account it was paid into by bank name and last 4 (never the full number: receipts
--    print it masked, decision 17). Insert-only.
-- 2. receipt_lines: what the receipt paid, one row per invoice: cash, WHT and VAT withheld, and
--    what the invoice still owed right after ("Part payment of INV-0413; ₦249,350 still due").
--    Insert-only.
-- 3. receipt_cancellations: a reversed allocation (reverse_allocation) cancels the payment's
--    standing receipt with the reversal's reason and actor (and, when the payment still pays
--    something, issues a replacement for what stands); allocating the payment again
--    (allocate_payment) cancels any standing receipt and issues a new one that names the receipt
--    it replaces (receipts.replaces_receipt_id, unique: the doc's "replaced_by" lives on the new
--    receipt, so every row stays insert-only). A cancelled receipt is never edited or deleted; its
--    PDF says nothing new and the receipt list shows Cancelled. Insert-only.
-- 4. receipt_documents: the receipt's PDF in the private `invoices` bucket at
--    {organisation_id}/receipts/{receipt_id}.pdf (fixed here from the row's ids), modelled on
--    invoice_documents: record_receipt_document (the secret key, after the server uploaded it,
--    checked by path and size) and open_receipt_document (owner and Finance, audited; the server
--    then signs a 60-second URL). Insert-only; the newest row is the document.
-- 5. invoice_sends gains receipt_id: a receipt email is an invoice_sends row of kind receipt that
--    names its receipt and, as invoice_id, the first invoice the receipt pays (lowest number). A
--    receipt that pays no invoice (all kept as credit) has no invoice to name and isn't emailed;
--    it is downloaded instead. claim_receipt_email checks the receipt (standing, the company's,
--    auto_email_receipts on for the server's own sends, not already sent or being sent) and then
--    claims through claim_billing_email(..., 'receipt', ...) under 6.3's caps, unchanged; the
--    invoice_sends guard takes the receipt from the transaction-local flag the claim sets.
--
-- Reads: owner, admin and Finance read receipts, their lines, cancellations and documents (as
-- payments, "Roles and access"); opening the PDF is owner and Finance (no PDF for admin, as for
-- invoices; operations managers don't read payments).
--
-- Refusals (SQLSTATE), mapped in src/server/business/collections/receipts.ts:
--   MLRT1 receipts are kept as written           MLRT2 a document that doesn't match its receipt
--   MLRT3 the receipt is cancelled                MLRT4 the receipt pays no invoice to email
--   MLRT5 the PDF isn't made yet                 MLRT6 the receipt is being sent right now
--   42501 the wrong role or caller; P0002 not found; 22023 an invalid input

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  payment_id uuid not null,
  client_id uuid not null,
  number text not null constraint receipts_number_format check (number ~ '^RCT-[0-9]{4,15}$'),
  number_value bigint not null constraint receipts_number_value_range check (number_value >= 1),
  -- The payment's amount, what was allocated to invoices and what was kept as credit when the
  -- receipt was issued (the rest, if any, waits to be allocated).
  amount_kobo bigint not null
    constraint receipts_amount_range check (amount_kobo > 0 and amount_kobo <= 100000000000000),
  allocated_kobo bigint not null
    constraint receipts_allocated_range check (allocated_kobo >= 0),
  credit_kept_kobo bigint not null
    constraint receipts_credit_range check (credit_kept_kobo >= 0),
  currency text not null default 'NGN' constraint receipts_currency check (currency = 'NGN'),
  value_date date not null,
  -- Null when the server issued it for an exact match; else the owner or Finance.
  issued_by uuid,
  replaces_receipt_id uuid,
  supplier_legal_name text not null,
  supplier_trading_name text,
  supplier_rc_number text,
  supplier_tin text,
  supplier_address text,
  client_legal_name text not null,
  bank_name text not null,
  account_last4 text not null constraint receipts_account_last4_format check (account_last4 ~ '^[0-9]{4}$'),
  issued_at timestamptz not null default now(),
  constraint receipts_organisation_id_id_key unique (organisation_id, id),
  constraint receipts_organisation_id_id_client_key unique (organisation_id, id, client_id),
  constraint receipts_number_key unique (organisation_id, number),
  constraint receipts_number_value_key unique (organisation_id, number_value),
  constraint receipts_replaces_key unique (replaces_receipt_id),
  constraint receipts_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint receipts_payment_fkey foreign key (organisation_id, payment_id, client_id)
    references public.payments (organisation_id, id, client_id),
  constraint receipts_replaces_fkey foreign key (organisation_id, replaces_receipt_id)
    references public.receipts (organisation_id, id),
  constraint receipts_amounts_fit check (allocated_kobo + credit_kept_kobo <= amount_kobo)
);

create index receipts_payment_idx on public.receipts (organisation_id, payment_id, issued_at desc);
create index receipts_issued_idx on public.receipts (organisation_id, issued_at desc);

comment on table public.receipts is
  'Receipts (slice 6.6): one standing receipt per payment, numbered RCT- from billing_sequences inside the confirming transaction. A snapshot of what the payment paid, the company and the client; the account by bank and last 4 only. Insert-only; a reversed allocation cancels it (receipt_cancellations) and the next allocation issues a new one that names it (replaces_receipt_id).';

create table public.receipt_lines (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  receipt_id uuid not null,
  client_id uuid not null,
  invoice_id uuid not null,
  position smallint not null constraint receipt_lines_position_range check (position between 1 and 50),
  invoice_number text not null constraint receipt_lines_number_format check (invoice_number ~ '^INV-[0-9]{4,15}$'),
  amount_kobo bigint not null
    constraint receipt_lines_amount_range check (amount_kobo > 0 and amount_kobo <= 100000000000000),
  wht_kobo bigint not null default 0
    constraint receipt_lines_wht_range check (wht_kobo >= 0 and wht_kobo <= 100000000000000),
  vat_withheld_kobo bigint not null default 0
    constraint receipt_lines_vat_range check (vat_withheld_kobo >= 0 and vat_withheld_kobo <= 100000000000000),
  -- What the invoice still owed once this receipt's payment was allocated.
  outstanding_after_kobo bigint not null
    constraint receipt_lines_outstanding_range check (outstanding_after_kobo >= 0),
  currency text not null default 'NGN' constraint receipt_lines_currency check (currency = 'NGN'),
  constraint receipt_lines_organisation_id_id_key unique (organisation_id, id),
  constraint receipt_lines_invoice_key unique (receipt_id, invoice_id),
  constraint receipt_lines_position_key unique (receipt_id, position),
  constraint receipt_lines_receipt_fkey foreign key (organisation_id, receipt_id, client_id)
    references public.receipts (organisation_id, id, client_id),
  constraint receipt_lines_invoice_fkey foreign key (organisation_id, invoice_id, client_id)
    references public.invoices (organisation_id, id, client_id)
);

create index receipt_lines_invoice_idx on public.receipt_lines (organisation_id, invoice_id);

comment on table public.receipt_lines is
  'What a receipt paid (slice 6.6), one row per invoice: cash, WHT, VAT withheld and what the invoice still owed after. Insert-only.';

create table public.receipt_cancellations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  receipt_id uuid not null,
  -- The reversal that cancelled it (null when allocating the payment again replaced it).
  reversal_id uuid,
  reason text not null
    constraint receipt_cancellations_reason_text check (
      char_length(reason) between 1 and 500
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
      and regexp_replace(reason, '[[:space:].\-/]', '', 'g') !~ '[0-9]{10}'
    ),
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  constraint receipt_cancellations_organisation_id_id_key unique (organisation_id, id),
  constraint receipt_cancellations_receipt_key unique (receipt_id),
  constraint receipt_cancellations_receipt_fkey foreign key (organisation_id, receipt_id)
    references public.receipts (organisation_id, id),
  constraint receipt_cancellations_reversal_fkey foreign key (organisation_id, reversal_id)
    references public.payment_allocations (organisation_id, id)
);

comment on table public.receipt_cancellations is
  'A receipt cancelled (slice 6.6) by a reversed allocation or by allocating its payment again: reason and actor. Insert-only; the receipt itself never changes.';

create table public.receipt_documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  receipt_id uuid not null,
  storage_path text not null,
  sha256 text not null
    constraint receipt_documents_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer not null
    constraint receipt_documents_size check (size_bytes between 1 and 5242880),
  -- Who confirmed or downloaded it, or null for the server's own make.
  made_by uuid,
  made_at timestamptz not null default now(),
  constraint receipt_documents_organisation_id_id_key unique (organisation_id, id),
  constraint receipt_documents_receipt_fkey foreign key (organisation_id, receipt_id)
    references public.receipts (organisation_id, id),
  constraint receipt_documents_path check (
    storage_path = organisation_id::text || '/receipts/' || receipt_id::text || '.pdf'
  )
);

create index receipt_documents_receipt_idx
  on public.receipt_documents (organisation_id, receipt_id, made_at desc);

comment on table public.receipt_documents is
  'A receipt''s PDF in the private invoices bucket at {organisation_id}/receipts/{receipt_id}.pdf (slice 6.6): SHA-256, size, who and when. Insert-only; the newest row per receipt is the document.';

-- A receipt email names its receipt (slice 6.6); invoice_id is the first invoice it pays.
alter table public.invoice_sends add column receipt_id uuid;
alter table public.invoice_sends
  add constraint invoice_sends_receipt_fkey foreign key (organisation_id, receipt_id)
    references public.receipts (organisation_id, id);
alter table public.invoice_sends
  add constraint invoice_sends_receipt_shape check ((kind = 'receipt') = (receipt_id is not null));
create index invoice_sends_receipt_idx on public.invoice_sends (organisation_id, receipt_id)
  where receipt_id is not null;

comment on column public.invoice_sends.receipt_id is
  'For a receipt email (slice 6.6): the receipt sent. invoice_id is then the first invoice the receipt pays.';

-- ---------------------------------------------------------------------------
-- 2. Guards (every role, the secret key and the database owner included; ENABLE ALWAYS)
-- ---------------------------------------------------------------------------

-- Receipts, their lines and cancellations are written only inside the receipt functions, which
-- set the transaction-local flag metalira.receipt_write; nothing is ever updated or deleted.
create function private.receipts_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' or coalesce(current_setting('metalira.receipt_write', true), '') <> 'on' then
    raise exception 'Receipts are kept as written. Reverse the allocation instead.'
      using errcode = 'MLRT1';
  end if;
  if tg_table_name = 'receipts' then
    new.currency := 'NGN';
    new.issued_at := now();
  elsif tg_table_name = 'receipt_lines' then
    new.currency := 'NGN';
  else
    new.created_at := now();
  end if;
  return new;
end;
$$;

revoke all on function private.receipts_guard() from public, anon, authenticated;

create trigger receipts_guard before insert or update or delete on public.receipts
  for each row execute function private.receipts_guard();
create trigger receipt_lines_guard before insert or update or delete on public.receipt_lines
  for each row execute function private.receipts_guard();
create trigger receipt_cancellations_guard before insert or update or delete on public.receipt_cancellations
  for each row execute function private.receipts_guard();

-- A receipt's PDF: a new row is for an existing receipt, at that receipt's path; nothing changes
-- or goes afterwards.
create function private.receipt_documents_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Receipt documents are kept as written.' using errcode = 'MLRT1';
  end if;
  if not exists (
    select 1 from public.receipts r
    where r.organisation_id = new.organisation_id and r.id = new.receipt_id
  ) then
    raise exception 'That document doesn''t match its receipt.' using errcode = 'MLRT2';
  end if;
  new.storage_path := new.organisation_id::text || '/receipts/' || new.receipt_id::text || '.pdf';
  new.made_at := now();
  return new;
end;
$$;

revoke all on function private.receipt_documents_guard() from public, anon, authenticated;

create trigger receipt_documents_guard before insert or update or delete on public.receipt_documents
  for each row execute function private.receipt_documents_guard();

create trigger receipts_no_truncate before truncate on public.receipts
  for each statement execute function private.billing_no_truncate();
create trigger receipt_lines_no_truncate before truncate on public.receipt_lines
  for each statement execute function private.billing_no_truncate();
create trigger receipt_cancellations_no_truncate before truncate on public.receipt_cancellations
  for each statement execute function private.billing_no_truncate();
create trigger receipt_documents_no_truncate before truncate on public.receipt_documents
  for each statement execute function private.billing_no_truncate();

alter table public.receipts enable always trigger receipts_guard;
alter table public.receipt_lines enable always trigger receipt_lines_guard;
alter table public.receipt_cancellations enable always trigger receipt_cancellations_guard;
alter table public.receipt_documents enable always trigger receipt_documents_guard;
alter table public.receipts enable always trigger receipts_no_truncate;
alter table public.receipt_lines enable always trigger receipt_lines_no_truncate;
alter table public.receipt_cancellations enable always trigger receipt_cancellations_no_truncate;
alter table public.receipt_documents enable always trigger receipt_documents_no_truncate;

-- No narration or account number lives here, so the row audit runs; the functions also write one
-- event each with the actor.
create trigger receipts_audit after insert on public.receipts
  for each row execute function private.audit_row_change();
create trigger receipt_cancellations_audit after insert on public.receipt_cancellations
  for each row execute function private.audit_row_change();

-- 6.3's invoice_sends guard, every rule kept, plus: a receipt email names its receipt (from the
-- flag claim_receipt_email sets), a standing receipt of the company and the client that pays the
-- invoice named; any other kind names none. receipt_id never changes afterwards.
create or replace function private.invoice_sends_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv record;
  v_receipt uuid;
begin
  if tg_op = 'DELETE' then
    raise exception 'Invoice documents and sends are kept as written.' using errcode = 'MLINI';
  end if;
  if tg_op = 'INSERT' then
    select i.lifecycle, i.client_id into v_inv
    from public.invoices i
    where i.organisation_id = new.organisation_id and i.id = new.invoice_id;
    if v_inv.lifecycle is null or v_inv.client_id <> new.client_id then
      raise exception 'That send doesn''t match its invoice.' using errcode = 'MLINL';
    end if;
    if v_inv.lifecycle <> 'posted' then
      raise exception 'An invoice is sent once it is posted.' using errcode = 'MLINJ';
    end if;
    if exists (
      select 1 from unnest(new.contact_ids) as c(id)
      where not exists (
        select 1 from public.client_contacts cc
        where cc.organisation_id = new.organisation_id and cc.client_id = new.client_id
          and cc.id = c.id and cc.status = 'active'
      )
    ) or cardinality(new.contact_ids) <> (select count(distinct c.id) from unnest(new.contact_ids) as c(id)) then
      raise exception 'Send only to the client''s own contacts, once each.' using errcode = 'MLINM';
    end if;
    if new.status not in ('pending', 'refused_cap') then
      raise exception 'A send starts pending or refused.' using errcode = 'MLINL';
    end if;
    -- Slice 6.6: the receipt comes only from claim_receipt_email's flag.
    if new.kind = 'receipt' then
      v_receipt := nullif(current_setting('metalira.receipt_send', true), '')::uuid;
      if v_receipt is null or not exists (
        select 1
        from public.receipts r
        join public.receipt_lines rl
          on rl.organisation_id = r.organisation_id and rl.receipt_id = r.id
        where r.organisation_id = new.organisation_id and r.id = v_receipt
          and r.client_id = new.client_id and rl.invoice_id = new.invoice_id
          and not exists (
            select 1 from public.receipt_cancellations rc
            where rc.organisation_id = r.organisation_id and rc.receipt_id = r.id
          )
      ) then
        raise exception 'That send doesn''t match its receipt.' using errcode = 'MLINL';
      end if;
      new.receipt_id := v_receipt;
    else
      new.receipt_id := null;
    end if;
    new.created_at := now();
    new.finished_at := case when new.status = 'refused_cap' then now() end;
    return new;
  end if;
  -- UPDATE: only a pending row's outcome, once.
  if old.status <> 'pending' then
    raise exception 'This send is already finished.' using errcode = 'MLINN';
  end if;
  if new.status not in ('sent', 'failed', 'not_configured') then
    raise exception 'A send finishes as sent, failed or not configured.' using errcode = 'MLINL';
  end if;
  if (new.id, new.organisation_id, new.invoice_id, new.client_id, new.kind, new.contact_ids,
      new.cc_invoice_email, new.recipients, new.sent_by, new.created_at, new.refused_by,
      new.receipt_id)
    is distinct from
    (old.id, old.organisation_id, old.invoice_id, old.client_id, old.kind, old.contact_ids,
      old.cc_invoice_email, old.recipients, old.sent_by, old.created_at, old.refused_by,
      old.receipt_id) then
    raise exception 'Invoice documents and sends are kept as written.' using errcode = 'MLINI';
  end if;
  new.finished_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Row-level security and grants: nobody writes directly
-- ---------------------------------------------------------------------------

alter table public.receipts enable row level security;
alter table public.receipt_lines enable row level security;
alter table public.receipt_cancellations enable row level security;
alter table public.receipt_documents enable row level security;

create policy receipts_select on public.receipts for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
create policy receipt_lines_select on public.receipt_lines for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
create policy receipt_cancellations_select on public.receipt_cancellations for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));
create policy receipt_documents_select on public.receipt_documents for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance'])));

revoke all on table public.receipts, public.receipt_lines, public.receipt_cancellations,
  public.receipt_documents
  from anon, authenticated, service_role;
grant select on table public.receipts, public.receipt_lines, public.receipt_cancellations,
  public.receipt_documents
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Issuing and cancelling (inside the payment functions; no role check here)
-- ---------------------------------------------------------------------------

-- The payment's standing receipt (issued and not cancelled), or null.
create function private.payment_standing_receipt(p_organisation_id uuid, p_payment_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.id
  from public.receipts r
  where r.organisation_id = p_organisation_id and r.payment_id = p_payment_id
    and not exists (
      select 1 from public.receipt_cancellations c
      where c.organisation_id = r.organisation_id and c.receipt_id = r.id
    )
  order by r.issued_at desc, r.number_value desc
  limit 1
$$;

revoke all on function private.payment_standing_receipt(uuid, uuid) from public, anon, authenticated;

-- Cancels the payment's standing receipt, if any, with a reason and an actor. Returns the receipt
-- cancelled, or null. The caller holds the payment lock.
create function private.cancel_payment_receipt(
  p_organisation_id uuid,
  p_payment_id uuid,
  p_actor uuid,
  p_reason text,
  p_reversal_id uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_receipt uuid := private.payment_standing_receipt(p_organisation_id, p_payment_id);
begin
  if v_receipt is null then
    return null;
  end if;
  perform set_config('metalira.receipt_write', 'on', true);
  insert into public.receipt_cancellations (organisation_id, receipt_id, reversal_id, reason, actor_id)
  values (p_organisation_id, v_receipt, p_reversal_id, p_reason, p_actor);
  perform set_config('metalira.receipt_write', '', true);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    p_organisation_id, p_actor, 'billing.receipt_cancelled', 'receipts', v_receipt,
    jsonb_build_object('payment_id', p_payment_id),
    jsonb_build_object('reversal_id', p_reversal_id),
    p_reason
  );
  return v_receipt;
end;
$$;

revoke all on function private.cancel_payment_receipt(uuid, uuid, uuid, text, uuid)
  from public, anon, authenticated;

-- Issues the payment's receipt: the next RCT- number (inside the caller's transaction, so a
-- refusal gives it back), the snapshot, and one line per invoice the payment's standing
-- allocations pay, with what each still owes now. p_actor null: the server's exact match. The
-- caller holds the payment lock and has written the allocations. Returns the receipt id.
create function private.issue_receipt(
  p_organisation_id uuid,
  p_payment_id uuid,
  p_actor uuid,
  p_replaces uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_payment public.payments%rowtype;
  v_org public.organisations%rowtype;
  v_client record;
  v_bank record;
  v_allocated bigint;
  v_credit bigint;
  v_number text;
  v_value bigint;
  v_id uuid := gen_random_uuid();
  v_lines integer;
begin
  select p.* into v_payment
  from public.payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id;
  if v_payment.id is null then
    raise exception 'That payment wasn''t found.' using errcode = 'P0002';
  end if;
  if private.payment_standing_receipt(p_organisation_id, p_payment_id) is not null then
    raise exception 'The payment already has a receipt.' using errcode = 'MLRT1';
  end if;
  select o.* into v_org from public.organisations o where o.id = p_organisation_id;
  select coalesce(c.legal_name, c.name) as legal_name into v_client
  from public.clients c
  where c.organisation_id = p_organisation_id and c.id = v_payment.client_id;
  select a.bank_name, a.bank_account_last4 into v_bank
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id and a.id = v_payment.organisation_bank_account_id;
  -- Reversal rows negate what they reverse, so the sums are what stands.
  select coalesce(sum(pa.amount_kobo), 0)::bigint into v_allocated
  from public.payment_allocations pa
  where pa.organisation_id = p_organisation_id and pa.payment_id = p_payment_id;
  select coalesce(sum(ce.amount_kobo), 0)::bigint into v_credit
  from public.client_credit_entries ce
  where ce.organisation_id = p_organisation_id and ce.payment_id = p_payment_id
    and ce.kind = 'overpayment';

  v_number := private.next_billing_number(p_organisation_id, 'receipt');
  v_value := substring(v_number from '[0-9]+$')::bigint;

  perform set_config('metalira.receipt_write', 'on', true);
  insert into public.receipts (
    id, organisation_id, payment_id, client_id, number, number_value, amount_kobo,
    allocated_kobo, credit_kept_kobo, value_date, issued_by, replaces_receipt_id,
    supplier_legal_name, supplier_trading_name, supplier_rc_number, supplier_tin, supplier_address,
    client_legal_name, bank_name, account_last4
  ) values (
    v_id, p_organisation_id, p_payment_id, v_payment.client_id, v_number, v_value,
    v_payment.amount_kobo, v_allocated, v_credit, v_payment.value_date, p_actor, p_replaces,
    coalesce(v_org.legal_name, v_org.name), v_org.trading_name, v_org.rc_number, v_org.tin,
    v_org.address, v_client.legal_name, v_bank.bank_name, v_bank.bank_account_last4
  );
  insert into public.receipt_lines (
    organisation_id, receipt_id, client_id, invoice_id, position, invoice_number, amount_kobo,
    wht_kobo, vat_withheld_kobo, outstanding_after_kobo
  )
  select p_organisation_id, v_id, v_payment.client_id, s.invoice_id,
         (row_number() over (order by i.number_value))::smallint,
         i.number, s.amount, s.wht, s.vat,
         private.invoice_outstanding(p_organisation_id, s.invoice_id)
  from (
    select pa.invoice_id,
           sum(pa.amount_kobo)::bigint as amount,
           sum(pa.wht_kobo)::bigint as wht,
           sum(pa.vat_withheld_kobo)::bigint as vat
    from public.payment_allocations pa
    where pa.organisation_id = p_organisation_id and pa.payment_id = p_payment_id
    group by pa.invoice_id
  ) s
  join public.invoices i on i.organisation_id = p_organisation_id and i.id = s.invoice_id
  where s.amount > 0;
  get diagnostics v_lines = row_count;
  perform set_config('metalira.receipt_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'billing.receipt_issued', 'receipts', v_id, null,
    jsonb_build_object(
      'payment_id', p_payment_id, 'number', v_number, 'amount_kobo', v_payment.amount_kobo::text,
      'allocated_kobo', v_allocated::text, 'credit_kept_kobo', v_credit::text,
      'invoices', v_lines, 'replaces_receipt_id', p_replaces
    )
  );
  return v_id;
end;
$$;

revoke all on function private.issue_receipt(uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The payment functions (6.5's latest versions, every rule kept, plus the receipt)
-- ---------------------------------------------------------------------------

-- 6.5's apply_payment, unchanged except that it issues the payment's receipt in the same
-- transaction (the exact match, Accept, Change and Keep as credit all come through here).
create or replace function private.apply_payment(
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

  -- Slice 6.6: the receipt, numbered in this transaction (decision 17).
  perform private.issue_receipt(p_organisation_id, v_payment, p_actor, null);
  return v_payment;
end;
$$;

-- 6.5's allocate_payment, unchanged except that the payment's receipt is reissued: any standing
-- receipt is cancelled as replaced, and a new one (naming the receipt it replaces, the one just
-- cancelled or the one a reversal cancelled) says what the payment pays now.
create or replace function private.allocate_payment(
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
  v_replaces uuid;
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

  -- Slice 6.6: a new receipt for what the payment pays now (decision 17).
  v_replaces := private.cancel_payment_receipt(
    p_organisation_id, p_payment_id, v_uid, 'Replaced: the payment was allocated again', null
  );
  if v_replaces is null then
    select r.id into v_replaces
    from public.receipts r
    where r.organisation_id = p_organisation_id and r.payment_id = p_payment_id
      and not exists (select 1 from public.receipts n where n.replaces_receipt_id = r.id)
    order by r.issued_at desc, r.number_value desc
    limit 1;
  end if;
  perform private.issue_receipt(p_organisation_id, p_payment_id, v_uid, v_replaces);
  return p_payment_id;
end;
$$;

-- 6.5's reverse_allocation, unchanged except that reversing a payment's allocation cancels the
-- payment's standing receipt with the reversal's reason (decision 17) and, when the payment still
-- pays something, issues a replacement for what stands; allocating the freed money again issues
-- the next one. Credit applied (no payment) has no receipt.
create or replace function private.reverse_allocation(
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
  v_cancelled uuid;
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

  -- Slice 6.6: the payment's receipt no longer says what it paid. When the payment still pays
  -- other invoices or kept credit, a new receipt that replaces it says what still stands (money
  -- review M1); the money the reversal freed gets its receipt when it is allocated again.
  if v_orig.source = 'payment' then
    v_cancelled := private.cancel_payment_receipt(
      p_organisation_id, v_orig.payment_id, v_uid, v_reason, v_id
    );
    if v_cancelled is not null and (
      exists (
        select 1 from public.payment_allocations pa
        where pa.organisation_id = p_organisation_id and pa.payment_id = v_orig.payment_id
        group by pa.invoice_id
        having sum(pa.amount_kobo) > 0
      )
      or exists (
        select 1 from public.client_credit_entries ce
        where ce.organisation_id = p_organisation_id and ce.payment_id = v_orig.payment_id
          and ce.kind = 'overpayment'
      )
    ) then
      perform private.issue_receipt(p_organisation_id, v_orig.payment_id, v_uid, v_cancelled);
    end if;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Documents and sends (the secret key; opening: owner and Finance)
-- ---------------------------------------------------------------------------

-- The server uploaded a receipt's PDF: record it (insert-only), with the person whose decision or
-- download made it (or null for the server's own). Audited. MLRT2 when the file isn't in the
-- bucket at the receipt's path with that size. A cancelled receipt's PDF may still be made: it
-- says what was received at the time.
create function private.record_receipt_document(
  p_organisation_id uuid,
  p_receipt_id uuid,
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
  v_latest public.receipt_documents%rowtype;
begin
  perform private.invoice_send_server_only();
  perform pg_advisory_xact_lock(hashtextextended('receipt_documents:' || coalesce(p_receipt_id::text, ''), 0));
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_size_bytes is null or p_size_bytes not between 1 and 5242880 then
    raise exception 'That document doesn''t match its receipt.' using errcode = 'MLRT2';
  end if;
  if p_actor is not null and not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
  ) then
    raise exception 'That person isn''t in this company.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.receipts r where r.organisation_id = p_organisation_id and r.id = p_receipt_id
  ) then
    raise exception 'That receipt wasn''t found.' using errcode = 'P0002';
  end if;
  v_path := p_organisation_id::text || '/receipts/' || p_receipt_id::text || '.pdf';
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'invoices' and o.name = v_path
      and (o.metadata ->> 'size') is not null
      and (o.metadata ->> 'size')::bigint = p_size_bytes
  ) then
    raise exception 'The receipt''s PDF isn''t in storage as recorded.' using errcode = 'MLRT2';
  end if;
  select d.* into v_latest
  from public.receipt_documents d
  where d.organisation_id = p_organisation_id and d.receipt_id = p_receipt_id
  order by d.made_at desc, d.id desc
  limit 1;
  if v_latest.id is not null and v_latest.sha256 = p_sha256 and v_latest.size_bytes = p_size_bytes then
    return v_latest.id;
  end if;
  perform set_config('metalira.audit_channel', 'system', true);
  insert into public.receipt_documents (
    organisation_id, receipt_id, storage_path, sha256, size_bytes, made_by
  )
  values (p_organisation_id, p_receipt_id, v_path, p_sha256, p_size_bytes, p_actor)
  returning id into v_id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'receipt.pdf_made', 'receipts', p_receipt_id, null,
    jsonb_build_object('document_id', v_id, 'sha256', p_sha256, 'size_bytes', p_size_bytes)
  );
  return v_id;
end;
$$;

revoke all on function private.record_receipt_document(uuid, uuid, uuid, text, integer)
  from public, anon, authenticated;
grant execute on function private.record_receipt_document(uuid, uuid, uuid, text, integer) to service_role;

create function public.record_receipt_document(
  p_organisation_id uuid,
  p_receipt_id uuid,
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
  select private.record_receipt_document(p_organisation_id, p_receipt_id, p_actor, p_sha256, p_size_bytes)
$$;

revoke all on function public.record_receipt_document(uuid, uuid, uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.record_receipt_document(uuid, uuid, uuid, text, integer) to service_role;

-- Yes or no to downloading a receipt's PDF, before the server signs a 60-second URL: owner and
-- Finance. Audited (receipt.pdf_downloaded: receipt and document ids; never the path or URL).
-- Returns the document's id, its path (for the server to sign) and the receipt number.
create function private.open_receipt_document(p_organisation_id uuid, p_receipt_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_number text;
  v_doc public.receipt_documents%rowtype;
begin
  if v_uid is null or p_organisation_id is null or p_receipt_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only an owner or Finance downloads receipt PDFs.' using errcode = '42501';
  end if;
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
$$;

revoke all on function private.open_receipt_document(uuid, uuid) from public, anon;
grant execute on function private.open_receipt_document(uuid, uuid) to authenticated;

create function public.open_receipt_document(p_organisation_id uuid, p_receipt_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.open_receipt_document(p_organisation_id, p_receipt_id)
$$;

revoke all on function public.open_receipt_document(uuid, uuid) from public, anon;
grant execute on function public.open_receipt_document(uuid, uuid) to authenticated;

-- Claims one receipt email under 6.3's billing caps (claim_billing_email, kind 'receipt'), for the
-- server only. p_actor is the person sending it again (owner or Finance) or null for the
-- server's own send after the payment was confirmed, which goes only when the company emails
-- receipts (organisations.auto_email_receipts) and the receipt isn't sent or being sent already.
-- The send names the receipt and its first invoice. Returns claim_billing_email's {send_id,
-- status, refused_by}, or {status: 'skipped', reason} when the server's own send isn't needed.
create function private.claim_receipt_email(
  p_organisation_id uuid,
  p_receipt_id uuid,
  p_contact_ids uuid[],
  p_cc_invoice_email boolean,
  p_actor uuid,
  p_company_cap integer,
  p_client_cap integer,
  p_platform_cap integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_receipt public.receipts%rowtype;
  v_invoice uuid;
  v_result jsonb;
begin
  perform private.invoice_send_server_only();
  if p_organisation_id is null or p_receipt_id is null then
    raise exception 'Name the company and the receipt.' using errcode = '22023';
  end if;
  -- One claim per receipt at a time, so the server's send and its retry never both go.
  perform pg_advisory_xact_lock(hashtextextended('receipt_send:' || p_receipt_id::text, 0));
  select r.* into v_receipt
  from public.receipts r
  where r.organisation_id = p_organisation_id and r.id = p_receipt_id;
  if v_receipt.id is null then
    raise exception 'That receipt wasn''t found.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.receipt_cancellations c
    where c.organisation_id = p_organisation_id and c.receipt_id = p_receipt_id
  ) then
    raise exception 'That receipt was cancelled.' using errcode = 'MLRT3';
  end if;
  select rl.invoice_id into v_invoice
  from public.receipt_lines rl
  where rl.organisation_id = p_organisation_id and rl.receipt_id = p_receipt_id
  order by rl.position
  limit 1;
  if v_invoice is null then
    raise exception 'That receipt pays no invoice, so there is nothing to email it against. Download it instead.'
      using errcode = 'MLRT4';
  end if;
  if p_actor is null then
    if not coalesce((
      select o.auto_email_receipts from public.organisations o where o.id = p_organisation_id
    ), false) then
      return jsonb_build_object('status', 'skipped', 'reason', 'off');
    end if;
    if exists (
      select 1 from public.invoice_sends s
      where s.organisation_id = p_organisation_id and s.receipt_id = p_receipt_id
        -- not_configured: email was off when it went; switching email on later never sends
        -- old receipts in a burst (money review M3).
        and (s.status in ('sent', 'not_configured')
          or (s.status = 'pending' and s.created_at > now() - interval '15 minutes'))
    ) then
      return jsonb_build_object('status', 'skipped', 'reason', 'already');
    end if;
  elsif exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.receipt_id = p_receipt_id
      and s.status = 'pending' and s.created_at > now() - interval '15 minutes'
  ) then
    -- A person's "Send again" waits for a send still going (money review L5).
    raise exception 'That receipt is being sent now. Try again in a few minutes.'
      using errcode = 'MLRT6';
  end if;
  perform set_config('metalira.receipt_send', p_receipt_id::text, true);
  v_result := private.claim_billing_email(
    p_organisation_id, v_invoice, 'receipt', p_contact_ids, p_cc_invoice_email, p_actor,
    p_company_cap, p_client_cap, p_platform_cap
  );
  perform set_config('metalira.receipt_send', '', true);
  return v_result;
end;
$$;

revoke all on function private.claim_receipt_email(uuid, uuid, uuid[], boolean, uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function private.claim_receipt_email(uuid, uuid, uuid[], boolean, uuid, integer, integer, integer)
  to service_role;

create function public.claim_receipt_email(
  p_organisation_id uuid,
  p_receipt_id uuid,
  p_contact_ids uuid[],
  p_cc_invoice_email boolean,
  p_actor uuid,
  p_company_cap integer,
  p_client_cap integer,
  p_platform_cap integer
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.claim_receipt_email(
    p_organisation_id, p_receipt_id, p_contact_ids, p_cc_invoice_email, p_actor, p_company_cap,
    p_client_cap, p_platform_cap
  )
$$;

revoke all on function public.claim_receipt_email(uuid, uuid, uuid[], boolean, uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_receipt_email(uuid, uuid, uuid[], boolean, uuid, integer, integer, integer)
  to service_role;
