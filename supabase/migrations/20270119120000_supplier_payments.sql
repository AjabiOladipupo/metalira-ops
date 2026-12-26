-- Slice 6.3b: approving and paying supplier bills (docs/PHASE_12_WAVE_6.md "What 6.3b built").
--
-- A second person (an owner or confirmed Finance who never wrote the bill) approves each bill. A bank
-- file is made from approved bills by an owner or confirmed Finance who prepared none of them; it is
-- downloaded, then marked paid or voided, as contractor payments are (3.10). A bill may be paid in
-- parts. Tax and VAT are split in proportion over the parts, to the kobo. Each part paid becomes one
-- cost, reversed if the bank didn't pay it.
--
-- Metalira never holds or moves money. Lira never.
--
-- A bill the bank didn't pay goes back to waiting: it needs a fresh approval, and whoever recorded it
-- can neither give it nor make the next file.
--
-- Codes: MLBI8 a bill's cost is undone from the bill; MLBI9 it needs someone who didn't prepare it;
-- MLBIA the supplier, account, purchase request or tax rate no longer fits the bill; MLBIB the bill
-- or file isn't in a state for that, or the amount can't be paid. MLBI0, MLBI2, MLBI4 as in 6.3a;
-- MLBF9, MLPYA, MLPYB, MLPYC as for contractor files.

set local lock_timeout = '5s';

create function private.patch_line(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if position(p_line in v_def) = 0 then
    raise exception '%: expected: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

-- =============================================================================================
-- 1. Tables
-- =============================================================================================

alter table public.supplier_bills
  add column decided_by uuid,
  add column decided_at timestamptz,
  add column decision_note text check (char_length(decision_note) <= 500);

create table public.supplier_bill_batches (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  bank_format text not null check (bank_format ~ '^[a-z][a-z0-9-]{1,39}$'),
  file_path text not null unique,
  file_sha256 text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  payment_count integer not null check (payment_count > 0),
  total_net_kobo bigint not null check (total_net_kobo > 0),
  status text not null default 'made' check (status in ('made', 'voided', 'paid')),
  made_by uuid not null,
  made_at timestamptz not null default now(),
  first_downloaded_at timestamptz,
  voided_by uuid,
  voided_at timestamptz,
  void_reason text check (char_length(void_reason) <= 500),
  paid_by uuid,
  paid_on date,
  constraint supplier_bill_batches_company_key unique (organisation_id, id)
);
create index supplier_bill_batches_org on public.supplier_bill_batches (organisation_id, made_at desc);

create table public.supplier_bill_payments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  batch_id uuid not null,
  bill_id uuid not null,
  currency text not null default 'NGN' check (currency = 'NGN'),
  -- To the supplier's account.
  net_kobo bigint not null check (net_kobo > 0),
  -- This part's share of the bill's tax and VAT.
  wht_kobo bigint not null check (wht_kobo >= 0),
  vat_kobo bigint not null check (vat_kobo >= 0),
  -- What this part adds to Costs: its amount before VAT, plus its VAT where that can't be claimed.
  cost_kobo bigint not null check (cost_kobo >= 0),
  bank_change_id uuid not null,
  status text not null default 'in_file' check (status in ('in_file', 'paid', 'void')),
  paid_on date,
  cost_entry_id uuid unique,
  constraint supplier_bill_payments_company_key unique (organisation_id, id),
  unique (batch_id, bill_id),
  foreign key (organisation_id, batch_id) references public.supplier_bill_batches (organisation_id, id),
  foreign key (organisation_id, bill_id) references public.supplier_bills (organisation_id, id),
  foreign key (organisation_id, bank_change_id)
    references public.contractor_bank_changes (organisation_id, id),
  foreign key (organisation_id, cost_entry_id) references public.cost_entries (organisation_id, id)
);
-- A bill is in one open file at a time.
create unique index supplier_bill_payments_one_open on public.supplier_bill_payments (bill_id)
  where status = 'in_file';
create index supplier_bill_payments_bill on public.supplier_bill_payments (bill_id, status);
create index supplier_bill_payments_org on public.supplier_bill_payments (organisation_id, status, paid_on);

-- A paid part never changes. When the bank didn't pay it after all, a payer says so here, once.
create table public.supplier_bill_bounces (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  payment_id uuid not null unique,
  reason text not null check (char_length(reason) between 1 and 500),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  foreign key (organisation_id, payment_id)
    references public.supplier_bill_payments (organisation_id, id)
);
create index supplier_bill_bounces_org on public.supplier_bill_bounces (organisation_id);

comment on table public.supplier_bill_batches is
  'Slice 6.3b: a bank file of approved supplier bills. The file is in the private payroll-files bucket.';
comment on table public.supplier_bill_payments is
  'Slice 6.3b: a bill, or part of one, in a bank file, with its share of tax and VAT. Kobo.';
comment on table public.supplier_bill_bounces is
  'Slice 6.3b: a paid part the bank did not pay after all. Its cost is reversed.';

-- =============================================================================================
-- 2. Guards
-- =============================================================================================

-- Redefines 6.3a's: a waiting bill is decided; an approved bill is paid or stopped; one goes back to
-- waiting, its decision cleared, only when the bank did not pay a part.
create or replace function private.supplier_bills_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_free constant text[] := array['status', 'vat_claimable', 'cancelled_by', 'cancelled_at',
    'cancel_reason', 'touched_by', 'updated_at', 'decided_by', 'decided_at', 'decision_note',
    'total_kobo', 'net_kobo', 'vat_to_remit_kobo'];
begin
  if tg_op = 'DELETE' then
    raise exception 'Bills are kept as history. Cancel it with a reason instead.' using errcode = 'MLBI4';
  end if;
  -- Once a part is in a file or paid, its share of the VAT is fixed.
  if new.vat_claimable is distinct from old.vat_claimable and exists (
    select 1 from public.supplier_bill_payments p where p.bill_id = old.id and p.status <> 'void'
  ) then
    raise exception 'Part of this bill was paid, so the VAT mark can''t change.' using errcode = 'MLBI4';
  end if;
  if not (
      (old.status = 'waiting' and new.status in ('waiting', 'approved', 'rejected', 'cancelled'))
      or (old.status = 'approved' and new.status in ('paid', 'cancelled', 'waiting'))
      or (old.status = 'paid' and new.status = 'waiting'))
    or (new.status = 'cancelled' and (new.cancelled_by is null or new.cancel_reason is null))
    or (new.status in ('approved', 'rejected') and (new.decided_by is null
      or new.decided_by = any (new.touched_by)))
    or (not (old.status = 'waiting' and new.status = 'waiting')
      and new.vat_claimable is distinct from old.vat_claimable)
    or (new.status = 'waiting' and new.decided_by is not null)
    or (old.decided_by is not null and new.status <> 'waiting'
      and (new.decided_by, new.decided_at, new.decision_note)
        is distinct from (old.decided_by, old.decided_at, old.decision_note))
    or (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free)
    or not new.touched_by @> old.touched_by then
    raise exception 'A bill is never edited. Cancel it and enter it again.' using errcode = 'MLBI4';
  end if;
  return new;
end;
$$;

create function private.supplier_payments_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_free text[];
begin
  if tg_op = 'DELETE' or tg_table_name = 'supplier_bill_bounces' then
    raise exception 'Supplier payments are kept as history.' using errcode = 'MLBI4';
  end if;
  if tg_table_name = 'supplier_bill_payments' then
    v_free := array['status', 'paid_on', 'cost_entry_id'];
    if old.status <> 'in_file' then
      raise exception 'This has already been decided.' using errcode = 'MLBI4';
    end if;
  else
    v_free := case old.status
      when 'made' then array['status', 'first_downloaded_at', 'voided_by', 'voided_at', 'void_reason',
        'paid_by', 'paid_on']
      when 'paid' then array['first_downloaded_at']
      else array[]::text[] end;
  end if;
  if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free) then
    raise exception 'This has already been decided.' using errcode = 'MLBI4';
  end if;
  return new;
end;
$$;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('supplier_bill_batches', '{costs}', null, null, false, null),
  ('supplier_bill_payments', '{costs}', null, null, false, null),
  ('supplier_bill_bounces', '{costs}', null, null, false, null);

do $guards$
declare
  t record;
begin
  for t in
    select * from (values
      ('supplier_bill_batches', 'array[''owner'', ''super_admin'', ''finance'']'),
      ('supplier_bill_payments', 'array[''owner'', ''super_admin'', ''finance'', ''ops_manager'']'),
      ('supplier_bill_bounces', 'array[''owner'', ''super_admin'', ''finance'', ''ops_manager'']')
    ) as v (name, roles)
  loop
    execute format('alter table public.%I enable row level security', t.name);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t.name);
    execute format('grant select on table public.%I to authenticated, service_role', t.name);
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(%s)))', t.name || '_select', t.name, t.roles);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_all_area_org_ids(array[''costs''])))',
      t.name || '_area', t.name);
    execute format('create trigger %I before update on public.%I
      for each row execute function private.supplier_payments_guard()', t.name || '_guard', t.name);
    execute format('create trigger %I before delete on public.%I
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.supplier_payments_guard()', t.name || '_kept', t.name);
    execute format('alter table public.%I enable always trigger %I', t.name, t.name || '_guard');
    execute format('create trigger %I after insert or update on public.%I
      for each row execute function private.audit_row_change()', t.name || '_audit', t.name);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t.name || '_no_truncate', t.name);
    execute format('alter table public.%I enable always trigger %I', t.name, t.name || '_no_truncate');
  end loop;
end;
$guards$;

-- =============================================================================================
-- 3. What a bill still needs
-- =============================================================================================

-- Money leaving: an owner or confirmed Finance whose role shows Payroll, where the accounts live
-- (3.10). A company's own "Pay staff" switch doesn't stop it.
create function private.bills_require_payer(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Bills are kept on screen, not through Lira.' using errcode = 'MLBI0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance']) then
    raise exception 'Only an owner or Finance approves and pays supplier bills.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'costs');
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  perform private.assert_buying_on(p_organisation_id);
  if not private.payroll_approver_confirmed(p_organisation_id, v_uid) then
    raise exception 'An owner needs to confirm your Finance access before you can approve or pay bills.'
      using errcode = 'MLCR6';
  end if;
  return v_uid;
end;
$$;

-- The first thing that stops a bill being approved or paid today, or null. The tax was worked out
-- when the bill was recorded and is never changed here: if today's rate differs, the bill is stopped
-- and entered again.
create function private.bill_payment_problem(p_bill public.supplier_bills)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.contractors%rowtype;
  v_today date := private.org_today(p_bill.organisation_id);
  v_rate integer;
begin
  select * into v_c from public.contractors c
  where c.organisation_id = p_bill.organisation_id and c.id = p_bill.supplier_id;
  if v_c.archived_at is not null or v_c.name is distinct from p_bill.payee_name
    or v_c.tin is distinct from p_bill.payee_tin or v_c.resident is distinct from p_bill.payee_resident
    or private.contractor_authority(v_c.kind, v_c.resident, v_c.residence_state)
      is distinct from p_bill.authority then
    return 'supplier';
  end if;
  if p_bill.purchase_request_id is not null
    and not private.purchase_request_is_approved(p_bill.organisation_id, p_bill.purchase_request_id) then
    return 'request';
  end if;
  if p_bill.tax_basis in ('rate', 'exempt') then
    select r.rate_bps into v_rate from private.supplier_wht_rates r
    where r.category = p_bill.category and r.resident = p_bill.payee_resident
      and r.effective_from <= v_today and (r.effective_to is null or r.effective_to >= v_today)
    order by r.effective_from desc limit 1;
    if v_rate is null or (case when p_bill.payee_tin is null then least(v_rate * 2, 2000) else v_rate end)
      <> coalesce(p_bill.wht_rate_bps, 0) then
      return 'rate';
    end if;
  end if;
  if private.contractor_bank_now(p_bill.organisation_id, p_bill.supplier_id) is null then
    return 'account';
  end if;
  return null;
end;
$$;

-- What has really been paid: paid parts the bank didn't send back.
create function private.bill_paid(p_bill_id uuid)
returns table (net_kobo bigint, wht_kobo bigint, vat_kobo bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(p.net_kobo), 0)::bigint, coalesce(sum(p.wht_kobo), 0)::bigint,
    coalesce(sum(p.vat_kobo), 0)::bigint
  from public.supplier_bill_payments p
  where p.bill_id = p_bill_id and p.status = 'paid'
    and not exists (select 1 from public.supplier_bill_bounces b where b.payment_id = p.id)
$$;

-- A part-paid bill is never entered again whole: only what is unpaid, before tax and VAT.
create function private.bill_problem_text(p_problem text, p_bill public.supplier_bills)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_paid record;
  v_why text := case p_problem
    when 'supplier' then 'the supplier''s name, tax number, residency or tax authority changed since the bill was recorded.'
    when 'request' then 'the purchase request on this bill is no longer approved.'
    when 'rate' then 'the tax rate changed since the bill was recorded.'
    else 'no approved bank account is ready. An approved account can be paid 72 hours after approval.'
  end;
begin
  select * into v_paid from private.bill_paid(p_bill.id);
  if p_problem <> 'account' and v_paid.net_kobo > 0 then
    return p_bill.payee_name || ': ' || v_why || ' Part of it is paid. Stop this bill and record only the unpaid part: '
      || to_char((p_bill.amount_kobo - (v_paid.net_kobo + v_paid.wht_kobo
          - case when p_bill.payee_resident then v_paid.vat_kobo else 0 end)) / 100.0, 'FM999,999,999,990.00')
      || ' naira before VAT, and '
      || to_char((p_bill.vat_kobo - v_paid.vat_kobo) / 100.0, 'FM999,999,999,990.00') || ' naira VAT.';
  end if;
  return p_bill.payee_name || ': ' || v_why
    || case when p_problem in ('supplier', 'rate') then ' Cancel the bill and enter it again.' else '' end;
end;
$$;

-- This part's share of a bill's tax or VAT: in proportion to all paid with it, half up, less what
-- earlier parts took; the last part takes what is left.
create function private.bill_share(
  p_whole bigint, p_taken bigint, p_paid_after bigint, p_bill_net bigint
)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when p_paid_after >= p_bill_net then p_whole - p_taken
    else greatest(0, least(p_whole - p_taken,
      div(p_whole::numeric * p_paid_after * 2 + p_bill_net, p_bill_net::numeric * 2)::bigint - p_taken))
  end
$$;

create function private.supplier_bill_checks(p_organisation_id uuid)
returns table (bill_id uuid, problem text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.bills_require_user(p_organisation_id);
  return query
    select b.id, private.bill_payment_problem(b)
    from public.supplier_bills b
    where b.organisation_id = p_organisation_id and b.status in ('waiting', 'approved');
end;
$$;

-- =============================================================================================
-- 4. Deciding and stopping
-- =============================================================================================

create function private.decide_supplier_bill(
  p_organisation_id uuid, p_bill_id uuid, p_decision text, p_note text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_payer(p_organisation_id);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_bill public.supplier_bills%rowtype;
  v_problem text;
begin
  if p_decision is null or p_decision not in ('approve', 'reject') then
    raise exception 'Choose approve or reject.' using errcode = '22023';
  end if;
  v_bill := private.bill_waiting(p_organisation_id, p_bill_id);
  if v_uid = any (v_bill.touched_by) then
    raise exception 'You recorded or changed this bill, so someone else must approve or reject it.'
      using errcode = 'MLBI9';
  end if;
  if char_length(v_note) > 500 or private.has_personal_number(coalesce(v_note, '')) then
    raise exception 'Keep the note to 500 characters, without account or identity numbers.'
      using errcode = 'MLBI2';
  end if;
  if p_decision = 'reject' and v_note is null then
    raise exception 'Say why you are rejecting it.' using errcode = 'MLBI2';
  end if;
  if p_decision = 'approve' then
    v_problem := private.bill_payment_problem(v_bill);
    if v_problem is not null then
      raise exception '%', private.bill_problem_text(v_problem, v_bill) using errcode = 'MLBIA';
    end if;
    if v_bill.net_kobo <= 0 or v_bill.total_kobo > 1000000000000 then
      raise exception 'Only a bill with something to pay, up to 10 billion naira, can be approved.'
        using errcode = 'MLBIB';
    end if;
  end if;
  update public.supplier_bills b
  set status = case p_decision when 'approve' then 'approved' else 'rejected' end,
    decided_by = v_uid, decided_at = now(), decision_note = v_note, updated_at = now()
  where b.id = v_bill.id;
end;
$$;

-- Redefines 6.3a's: a waiting bill is cancelled by whoever keeps bills; an approved one (also part
-- paid) is stopped by an owner or confirmed Finance. What was already paid stays.
create or replace function private.cancel_supplier_bill(p_organisation_id uuid, p_bill_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_user(p_organisation_id);
  v_bill public.supplier_bills%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_bill from public.supplier_bills b
  where b.organisation_id = p_organisation_id and b.id = p_bill_id
  for update;
  if v_bill.id is null then
    raise exception 'That bill wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if v_bill.status not in ('waiting', 'approved') then
    raise exception 'This bill has moved on. Reload the page.' using errcode = 'MLBI4';
  end if;
  -- Stopping an approved bill, or one partly paid, is a payer's step.
  if v_bill.status = 'approved' or exists (
    select 1 from public.supplier_bill_payments p where p.bill_id = v_bill.id and p.status = 'paid'
  ) then
    v_uid := private.bills_require_payer(p_organisation_id);
    if exists (select 1 from public.supplier_bill_payments p
      where p.bill_id = v_bill.id and p.status = 'in_file') then
      raise exception 'This bill is in a bank file. Mark the file paid or void it first.'
        using errcode = 'MLBIB';
    end if;
  end if;
  if v_reason is null or char_length(v_reason) > 500 or private.has_personal_number(v_reason) then
    raise exception 'Say why, in up to 500 characters, without account or identity numbers.'
      using errcode = 'MLBI2';
  end if;
  update public.supplier_bills b
  set status = 'cancelled', cancelled_by = v_uid, cancelled_at = now(), cancel_reason = v_reason,
    updated_at = now()
  where b.id = v_bill.id;
end;
$$;

-- =============================================================================================
-- 5. The bank file
-- =============================================================================================

-- What a file of these approved bills would hold. A payer reads it without the sealed numbers; only
-- the secret key (no signed-in user) gets them.
create function private.supplier_file_plan(
  p_organisation_id uuid, p_bill_ids uuid[], p_with_ciphertext boolean
)
returns table (
  bill_id uuid, supplier_name text, invoice_number text, remaining_kobo text, problem text,
  own boolean, bank_change_id uuid, bank_name text, bank_code text, account_name text,
  account_last4 text, account_number_enc bytea
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid;
begin
  if auth.uid() is not null then
    v_uid := private.bills_require_payer(p_organisation_id);
    if p_with_ciphertext then
      raise exception 'Account numbers are read only by the server.' using errcode = '42501';
    end if;
  elsif coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server reads this.' using errcode = '42501';
  end if;
  return query
    select s.id, s.payee_name, s.invoice_number, (s.net_kobo - paid.net_kobo)::text,
      private.bill_payment_problem(s), coalesce(v_uid = any (s.touched_by), false),
      a.id, a.bank_name, a.bank_code, a.account_name, a.account_number_last4,
      case when p_with_ciphertext then a.account_number_enc end
    from public.supplier_bills s
    cross join lateral private.bill_paid(s.id) paid
    left join public.contractor_bank_changes a
      on a.id = private.contractor_bank_now(s.organisation_id, s.supplier_id)
    where s.organisation_id = p_organisation_id and s.id = any (p_bill_ids) and s.status = 'approved'
      and not exists (select 1 from public.supplier_bill_payments p
        where p.bill_id = s.id and p.status = 'in_file')
    order by s.payee_name, s.id;
end;
$$;

create function private.make_supplier_batch(
  p_organisation_id uuid, p_batch_id uuid, p_bank_format text, p_file_sha256 text,
  p_file_bytes integer, p_items jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_payer(p_organisation_id);
  v_path text := p_organisation_id::text || '/suppliers/' || p_batch_id::text || '.csv';
  v_size text;
  v_item jsonb;
  v_bill public.supplier_bills%rowtype;
  v_paid record;
  v_problem text;
  v_net bigint;
  v_left bigint;
  v_wht bigint;
  v_vat bigint;
  v_account uuid;
  v_total bigint := 0;
  v_count integer;
begin
  if p_batch_id is null or p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Choose between 1 and 500 approved bills.' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_items);
  if (select count(distinct i ->> 'bill_id') from jsonb_array_elements(p_items) i) <> v_count then
    raise exception 'A bill is in the list twice.' using errcode = '22023';
  end if;
  select o.metadata ->> 'size' into v_size from storage.objects o
  where o.bucket_id = 'payroll-files' and o.name = v_path;
  if p_file_bytes is null or v_size is null or v_size <> p_file_bytes::text then
    raise exception 'The bank file wasn''t stored. Try again.' using errcode = 'MLBF9';
  end if;
  perform 1 from public.supplier_bills b
  where b.organisation_id = p_organisation_id
    and b.id in (select (i ->> 'bill_id')::uuid from jsonb_array_elements(p_items) i)
  order by b.id
  for update;
  select coalesce(sum((i ->> 'net_kobo')::bigint), 0) into v_total from jsonb_array_elements(p_items) i;
  if v_total <= 0 then
    raise exception 'Enter an amount to pay.' using errcode = 'MLBIB';
  end if;
  insert into public.supplier_bill_batches (id, organisation_id, bank_format, file_path, file_sha256,
    payment_count, total_net_kobo, made_by)
  values (p_batch_id, p_organisation_id, p_bank_format, v_path, p_file_sha256, v_count, v_total, v_uid);

  for v_item in select i from jsonb_array_elements(p_items) i order by i ->> 'bill_id' loop
    select * into v_bill from public.supplier_bills b
    where b.organisation_id = p_organisation_id and b.id = (v_item ->> 'bill_id')::uuid;
    if v_bill.id is null or v_bill.status <> 'approved' or exists (
      select 1 from public.supplier_bill_payments p
      where p.bill_id = v_bill.id and p.status = 'in_file') then
      raise exception 'The bills changed while the file was made. Make it again.' using errcode = 'MLBIB';
    end if;
    if v_uid = any (v_bill.touched_by) then
      raise exception 'You recorded or changed a bill from %, so someone else must make its file.',
        v_bill.payee_name using errcode = 'MLBI9';
    end if;
    v_problem := private.bill_payment_problem(v_bill);
    if v_problem is not null then
      raise exception '%', private.bill_problem_text(v_problem, v_bill) using errcode = 'MLBIA';
    end if;
    v_account := private.contractor_bank_now(p_organisation_id, v_bill.supplier_id);
    if v_account is distinct from (v_item ->> 'bank_change_id')::uuid then
      raise exception 'A bank account changed while the file was made. Make it again.'
        using errcode = 'MLBIB';
    end if;
    select * into v_paid from private.bill_paid(v_bill.id);
    v_net := (v_item ->> 'net_kobo')::bigint;
    v_left := v_bill.net_kobo - v_paid.net_kobo - coalesce(v_net, 0);
    -- A part is at least 1 naira and leaves at least 1 naira, so every part has its share.
    if v_net is null or v_net <= 0 or v_left < 0 or (v_left > 0 and (v_left < 100 or v_net < 100)) then
      raise exception '%: pay between 1 naira and what is left, leaving nothing or at least 1 naira.',
        v_bill.payee_name using errcode = 'MLBIB';
    end if;
    v_wht := private.bill_share(v_bill.wht_kobo, v_paid.wht_kobo, v_paid.net_kobo + v_net, v_bill.net_kobo);
    v_vat := private.bill_share(v_bill.vat_kobo, v_paid.vat_kobo, v_paid.net_kobo + v_net, v_bill.net_kobo);
    insert into public.supplier_bill_payments (organisation_id, batch_id, bill_id, net_kobo, wht_kobo,
      vat_kobo, cost_kobo, bank_change_id)
    values (p_organisation_id, p_batch_id, v_bill.id, v_net, v_wht, v_vat,
      greatest(0, v_net + v_wht - case when v_bill.payee_resident then v_vat else 0 end
        + case when v_bill.vat_claimable then 0 else v_vat end),
      v_account);
  end loop;
  return jsonb_build_object('payments', v_count, 'total_net_kobo', v_total::text);
end;
$$;

create function private.supplier_batch_lock(p_organisation_id uuid, p_batch_id uuid)
returns public.supplier_bill_batches
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.supplier_bill_batches%rowtype;
begin
  perform private.bills_require_payer(p_organisation_id);
  select * into v_row from public.supplier_bill_batches b
  where b.organisation_id = p_organisation_id and b.id = p_batch_id
  for update;
  if not found then
    raise exception 'That bank file wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;

create function private.supplier_batch_download(p_organisation_id uuid, p_batch_id uuid, p_reason text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.supplier_bill_batches%rowtype := private.supplier_batch_lock(p_organisation_id, p_batch_id);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_row.status = 'voided' then
    raise exception 'That file was voided. Make a new one.' using errcode = 'MLBIB';
  end if;
  if v_row.status = 'paid' and v_reason is null then
    raise exception 'This file is already paid. Say why you need it again; never upload it again.'
      using errcode = 'MLPYC';
  end if;
  if char_length(v_reason) > 500 or private.has_personal_number(coalesce(v_reason, '')) then
    raise exception 'Say why in up to 500 characters, without account or identity numbers.'
      using errcode = 'MLBI2';
  end if;
  update public.supplier_bill_batches b set first_downloaded_at = coalesce(b.first_downloaded_at, now())
  where b.id = v_row.id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after,
    reason)
  values (p_organisation_id, auth.uid(), 'supplier_bills.bank_file_downloaded', 'supplier_bill_batches',
    v_row.id, null, jsonb_build_object('payments', v_row.payment_count), v_reason);
  return v_row.file_path;
end;
$$;

create function private.void_supplier_batch(
  p_organisation_id uuid, p_batch_id uuid, p_reason text, p_not_uploaded boolean
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.supplier_bill_batches%rowtype := private.supplier_batch_lock(p_organisation_id, p_batch_id);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_row.status <> 'made' then
    raise exception 'Only a file that isn''t paid or voided can be voided.' using errcode = 'MLBIB';
  end if;
  if v_reason is null or char_length(v_reason) > 500 or private.has_personal_number(v_reason) then
    raise exception 'Say why you are voiding the file, without account or identity numbers.'
      using errcode = 'MLBI2';
  end if;
  if v_row.first_downloaded_at is not null and p_not_uploaded is not true then
    raise exception 'The file was downloaded. Confirm it was not uploaded to the bank.'
      using errcode = 'MLPYA';
  end if;
  update public.supplier_bill_batches b set status = 'voided', voided_by = private.session_uid(),
    voided_at = now(), void_reason = v_reason
  where b.id = v_row.id;
  update public.supplier_bill_payments p set status = 'void'
  where p.organisation_id = p_organisation_id and p.batch_id = v_row.id and p.status = 'in_file';
  return v_row.file_path;
end;
$$;

-- The overhead category paid bills go under, made when first needed.
create function private.bill_cost_category(p_organisation_id uuid, p_actor uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_id uuid;
  v_n integer := 1;
begin
  perform pg_advisory_xact_lock(hashtextextended('bill_category:' || p_organisation_id::text, 0));
  loop
    v_name := 'Supplier bills' || case when v_n = 1 then '' else ' ' || v_n end;
    select c.id into v_id from public.cost_categories c
    where c.organisation_id = p_organisation_id and lower(c.name) = lower(v_name)
      and c.kind = 'overhead' and c.status = 'active';
    if v_id is not null then
      return v_id;
    end if;
    if not exists (select 1 from public.cost_categories c
      where c.organisation_id = p_organisation_id and lower(c.name) = lower(v_name)) then
      insert into public.cost_categories (organisation_id, name, kind, created_by)
      values (p_organisation_id, v_name, 'overhead', p_actor)
      returning id into v_id;
      return v_id;
    end if;
    v_n := v_n + 1;
  end loop;
end;
$$;

create function private.mark_supplier_batch_paid(p_organisation_id uuid, p_batch_id uuid, p_paid_on date)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.supplier_bill_batches%rowtype := private.supplier_batch_lock(p_organisation_id, p_batch_id);
  v_uid uuid := private.session_uid();
  v_part public.supplier_bill_payments%rowtype;
  v_category uuid;
  v_cost uuid;
begin
  if v_row.status <> 'made' then
    raise exception 'This file is already paid or voided.' using errcode = 'MLBIB';
  end if;
  if p_paid_on is null or p_paid_on < (v_row.made_at at time zone 'Africa/Lagos')::date
    or p_paid_on > (now() at time zone 'Africa/Lagos')::date then
    raise exception 'Choose the day the bank paid it: from the day the file was made, up to today.'
      using errcode = '22023';
  end if;
  if v_row.first_downloaded_at is null then
    raise exception 'Download the file and upload it to your bank before marking it paid.'
      using errcode = 'MLPYB';
  end if;
  perform 1 from public.supplier_bills b
  where b.id in (select p.bill_id from public.supplier_bill_payments p where p.batch_id = v_row.id)
  order by b.id
  for update;
  update public.supplier_bill_batches b set status = 'paid', paid_by = v_uid, paid_on = p_paid_on
  where b.id = v_row.id;
  for v_part in
    select * from public.supplier_bill_payments p
    where p.organisation_id = p_organisation_id and p.batch_id = v_row.id and p.status = 'in_file'
    order by p.id
  loop
    v_cost := null;
    if v_part.cost_kobo > 0 then
      v_category := coalesce(v_category, private.bill_cost_category(p_organisation_id, v_uid));
      -- Never the supplier or the invoice number: admins read Costs and may not read bills.
      insert into public.cost_entries (organisation_id, category_id, amount_kobo, entry_date,
        schedule, start_month, tag_kind, rebillable, description, created_by)
      values (p_organisation_id, v_category, v_part.cost_kobo, p_paid_on, 'one_off',
        p_paid_on - (extract(day from p_paid_on)::integer - 1), 'overhead', false,
        'Supplier bill paid', v_uid)
      returning id into v_cost;
    end if;
    update public.supplier_bill_payments p
    set status = 'paid', paid_on = p_paid_on, cost_entry_id = v_cost
    where p.id = v_part.id;
  end loop;
  update public.supplier_bills b set status = 'paid', updated_at = now()
  where b.status = 'approved'
    and b.id in (select p.bill_id from public.supplier_bill_payments p where p.batch_id = v_row.id)
    and (select paid.net_kobo from private.bill_paid(b.id) paid) >= b.net_kobo;
end;
$$;

create function private.record_supplier_bounce(p_organisation_id uuid, p_payment_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_payer(p_organisation_id);
  v_part public.supplier_bill_payments%rowtype;
  v_entry public.cost_entries%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_part from public.supplier_bill_payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id
  for update;
  if v_part.id is null then
    raise exception 'That payment wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if v_part.status <> 'paid' then
    raise exception 'Only a paid payment can be marked as not paid by the bank.' using errcode = 'MLBIB';
  end if;
  if v_reason is null or char_length(v_reason) > 500 or private.has_personal_number(v_reason) then
    raise exception 'Say what happened, without account or identity numbers.' using errcode = 'MLBI2';
  end if;
  perform 1 from public.supplier_bills b where b.id = v_part.bill_id for update;
  if exists (select 1 from public.supplier_bill_payments p
    where p.bill_id = v_part.bill_id and p.status = 'in_file') then
    raise exception 'This bill is in a bank file. Mark that file paid or void it first.'
      using errcode = 'MLBIB';
  end if;
  begin
    insert into public.supplier_bill_bounces (organisation_id, payment_id, reason, recorded_by)
    values (p_organisation_id, p_payment_id, v_reason, v_uid);
  exception when unique_violation then
    raise exception 'This payment is already marked as not paid.' using errcode = 'MLBIB';
  end;
  select * into v_entry from public.cost_entries e where e.id = v_part.cost_entry_id for update;
  if v_entry.id is not null then
    insert into public.cost_entries (organisation_id, category_id, amount_kobo, currency, entry_date,
      schedule, start_month, tag_kind, rebillable, description, reverses_id, reason, created_by)
    values (p_organisation_id, v_entry.category_id, -v_entry.amount_kobo, v_entry.currency,
      v_entry.entry_date, v_entry.schedule, v_entry.start_month, v_entry.tag_kind, false,
      v_entry.description, v_entry.id, 'The bank didn''t pay it.', v_uid);
  end if;
  -- A fresh approval is needed, and whoever says it wasn't paid can neither give it nor make the file.
  update public.supplier_bills b
  set status = 'waiting', decided_by = null, decided_at = null, decision_note = null,
    touched_by = case when v_uid = any (b.touched_by) then b.touched_by else b.touched_by || v_uid end,
    updated_at = now()
  where b.id = v_part.bill_id and b.status in ('waiting', 'approved', 'paid');
end;
$$;

-- =============================================================================================
-- 6. Wrappers and grants
-- =============================================================================================

create function public.supplier_bill_checks(p_organisation_id uuid)
returns table (bill_id uuid, problem text)
language sql stable set search_path = ''
as $$ select * from private.supplier_bill_checks(p_organisation_id) $$;

create function public.decide_supplier_bill(
  p_organisation_id uuid, p_bill_id uuid, p_decision text, p_note text default null
)
returns void language sql volatile set search_path = ''
as $$ select private.decide_supplier_bill(p_organisation_id, p_bill_id, p_decision, p_note) $$;

create function public.supplier_file_plan(
  p_organisation_id uuid, p_bill_ids uuid[], p_with_ciphertext boolean
)
returns table (
  bill_id uuid, supplier_name text, invoice_number text, remaining_kobo text, problem text,
  own boolean, bank_change_id uuid, bank_name text, bank_code text, account_name text,
  account_last4 text, account_number_enc bytea
)
language sql stable set search_path = ''
as $$ select * from private.supplier_file_plan(p_organisation_id, p_bill_ids, p_with_ciphertext) $$;

create function public.make_supplier_batch(
  p_organisation_id uuid, p_batch_id uuid, p_bank_format text, p_file_sha256 text,
  p_file_bytes integer, p_items jsonb
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.make_supplier_batch(p_organisation_id, p_batch_id, p_bank_format,
  p_file_sha256, p_file_bytes, p_items) $$;

create function public.supplier_batch_download(
  p_organisation_id uuid, p_batch_id uuid, p_reason text default null
)
returns text language sql volatile set search_path = ''
as $$ select private.supplier_batch_download(p_organisation_id, p_batch_id, p_reason) $$;

create function public.void_supplier_batch(
  p_organisation_id uuid, p_batch_id uuid, p_reason text, p_not_uploaded boolean
)
returns text language sql volatile set search_path = ''
as $$ select private.void_supplier_batch(p_organisation_id, p_batch_id, p_reason, p_not_uploaded) $$;

create function public.mark_supplier_batch_paid(p_organisation_id uuid, p_batch_id uuid, p_paid_on date)
returns void language sql volatile set search_path = ''
as $$ select private.mark_supplier_batch_paid(p_organisation_id, p_batch_id, p_paid_on) $$;

create function public.record_supplier_bounce(p_organisation_id uuid, p_payment_id uuid, p_reason text)
returns void language sql volatile set search_path = ''
as $$ select private.record_supplier_bounce(p_organisation_id, p_payment_id, p_reason) $$;

do $grants$
declare
  v_fn regprocedure;
  v_name text;
  v_user constant text[] := array['supplier_bill_checks', 'decide_supplier_bill', 'supplier_file_plan',
    'make_supplier_batch', 'supplier_batch_download', 'void_supplier_batch',
    'mark_supplier_batch_paid', 'record_supplier_bounce'];
begin
  for v_fn, v_name in
    select p.oid::regprocedure, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and (p.proname = any (v_user) or p.proname in ('patch_line', 'supplier_payments_guard',
        'bills_require_payer', 'bill_payment_problem', 'bill_problem_text', 'bill_paid', 'bill_share',
        'supplier_batch_lock', 'bill_cost_category'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    if v_name = any (v_user) then
      execute format('grant execute on function %s to authenticated', v_fn);
    end if;
    if v_name = 'supplier_file_plan' then
      execute format('grant execute on function %s to service_role', v_fn);
    end if;
  end loop;
end;
$grants$;

-- =============================================================================================
-- 7. Costs, the payee list, the switch, the file sweep and change history
-- =============================================================================================

do $patch$
begin
  -- A bill's cost is undone from the bill (the bank didn't pay), never on the Costs page.
  perform private.patch_line('private.reverse_cost_entry(uuid,uuid,text)'::regprocedure,
    '  if v_entry.reverses_id is not null then',
    '  if exists ( -- 6.3b
    select 1 from public.supplier_bill_payments p
    where p.organisation_id = p_organisation_id and p.cost_entry_id = v_entry.id
  ) then
    raise exception ''This cost belongs to a supplier bill. If the bank didn''''t pay it, say so on the bill.''
      using errcode = ''MLBI8'';
  end if;
  if v_entry.reverses_id is not null then');
  -- A payee in an open supplier file keeps their name and kind until it is paid or voided.
  perform private.patch_line(
    'private.save_contractor(uuid, uuid, text, text, boolean, text, text, boolean)'::regprocedure,
    'and p.status in (''approved'', ''in_file'')) then',
    'and p.status in (''approved'', ''in_file''))
        or exists (select 1 from public.supplier_bill_payments s -- 6.3b
          join public.supplier_bills b on b.id = s.bill_id
          where b.supplier_id = v_old.id and s.status = ''in_file'') then');
  perform private.patch_line('private.set_buying(uuid, boolean)'::regprocedure,
    '  update public.organisations o set buying_enabled = p_enabled',
    '  if not p_enabled and exists ( -- 6.3b
    select 1 from public.supplier_bill_batches b
    where b.organisation_id = p_organisation_id and b.status = ''made''
  ) then
    raise exception ''A supplier bank file is still open. Mark it paid or void it first.''
      using errcode = ''MLBIB'';
  end if;
  update public.organisations o set buying_enabled = p_enabled');
  -- Supplier bank files are swept as contractor files are: {organisation_id}/suppliers/{batch_id}.csv.
  perform private.patch_line('private.payroll_files_due(uuid, integer)'::regprocedure,
    '  ) d
  order by d.created_at',
    '    union all -- 6.3b
    select split_part(o.name, ''/'', 1)::uuid, o.name, o.created_at,
      case when c.id is null then ''orphan'' else ''voided'' end
    from storage.objects o
    left join public.supplier_bill_batches c on c.file_path = o.name
    where o.bucket_id = ''payroll-files''
      and o.name ~ (''^'' || v_uuid || ''/suppliers/'' || v_uuid || ''\.csv$'')
      and (p_organisation_id is null or split_part(o.name, ''/'', 1) = p_organisation_id::text)
      and (
        (c.id is null and o.created_at < now() - interval ''15 minutes'')
        or (c.status = ''voided'' and c.voided_at < now() - interval ''7 days'')
      )
  ) d
  order by d.created_at');
end;
$patch$;

insert into private.audit_rules (scope, name, areas, admin_reads, kind) values
  ('part', 'supplier_bill_batches', '{costs}', false, 'costs'),
  ('part', 'supplier_bill_payments', '{costs}', false, 'costs'),
  ('part', 'supplier_bill_bounces', '{costs}', false, 'costs'),
  ('action', 'supplier_bills.bank_file_downloaded', '{costs}', false, 'files'),
  ('action', 'supplier_bills.tax_list_downloaded', '{costs}', false, 'files'),
  ('action', 'supplier_bills.vat_list_downloaded', '{costs}', false, 'files');
insert into private.audit_database_events (name) values ('supplier_bills.bank_file_downloaded');
insert into private.audit_app_events (name) values
  ('supplier_bills.tax_list_downloaded'), ('supplier_bills.vat_list_downloaded');

drop function private.patch_line(regprocedure, text, text);
