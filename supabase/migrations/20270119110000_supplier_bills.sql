-- Slice 6.3a: suppliers and their bills (docs/PHASE_12_WAVE_6.md "What 6.3a built").
--
-- A supplier is a payee in public.contractors (slice 3.10): one list of people paid who aren't staff,
-- so a bank account is entered and approved once, by the same second person with the same 72-hour wait.
-- A bill is recorded with its invoice and its tax; nothing is approved or paid here (6.3b).
--
-- Who: owner, super admin, Finance and operations managers read and record bills and add suppliers.
-- Account numbers stay with the contractor rules, so an operations manager never sees one. HR, admins,
-- limited branch managers, workers and Lira see no bills.
--
-- Tax: the accountant's answers of 26 Dec 2026 (docs/RULES_NIGERIA.md "Supplier bills").
--
-- Codes: MLBI0 never through Lira; MLBI1 the purchase request is needed or isn't approved; MLBI2 something entered can't be used;
-- MLBI3 the tax doesn't fit the kind of bill; MLBI4 a bill is history; MLBI5 the file can't be used;
-- MLBI6 too many files in a day; MLBI7 this VAT can't be claimed.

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
-- 0. The company setting (plan decision 5). The "Buying" switch is slice 6.2's.
-- =============================================================================================
alter table public.organisations add column bills_need_request boolean not null default false;
comment on column public.organisations.bills_need_request is
  'Slice 6.3a: every supplier bill must point to an approved purchase request (set_bills_need_request). Off by default.';

-- 6.2's trigger, recreated in the form the deletion bypass test reads (data-export "review fix M2").
-- Same condition.
drop trigger memberships_purchase_approver on public.memberships;
create constraint trigger memberships_purchase_approver
  after update or delete on public.memberships
  deferrable initially deferred
  for each row when (
    not private.deleting_company_row(old.organisation_id)
    and (private.is_purchase_first_approver(old.organisation_id, old.user_id) is true)
  )
  execute function private.purchase_first_approver_left();

-- =============================================================================================
-- 1. The one payee list also works while buying is on
-- =============================================================================================

-- A payee and their account can be kept while either contractor payments or buying is on. Contractor
-- payments themselves (entering, approving, files) still need contractor payments on.
create function private.payees_require_on(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.buying_on(p_organisation_id) then
    perform private.contractors_require_on(p_organisation_id);
  end if;
end;
$$;

create function private.payees_require_preparer(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  perform private.contractors_refuse_lira();
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr', 'finance']) then
    raise exception 'Only an owner, HR or Finance records contractor payments.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  perform private.payees_require_on(p_organisation_id);
  -- HR keeps payees for contractor payments only, never because buying is on.
  if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance'])
    and not exists (select 1 from public.organisations o
      where o.id = p_organisation_id and o.contractors_enabled) then
    raise exception 'Only an owner or Finance keeps suppliers'' accounts.' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

do $patch$
begin
  perform private.patch_line(
    'private.save_contractor(uuid, uuid, text, text, boolean, text, text, boolean)'::regprocedure,
    'private.contractors_require_preparer(p_organisation_id)',
    'private.payees_require_preparer(p_organisation_id)');
  perform private.patch_line(
    'private.request_contractor_bank_change(uuid, uuid, uuid, text, text, text, bytea, text, text)'::regprocedure,
    'private.contractors_require_preparer(p_organisation_id)',
    'private.payees_require_preparer(p_organisation_id)');
  perform private.patch_line(
    'private.decide_contractor_bank_change(uuid, uuid, text, text)'::regprocedure,
    'private.contractors_require_preparer(p_organisation_id)',
    'private.payees_require_preparer(p_organisation_id)');
  perform private.patch_line(
    'private.decide_contractor_bank_change(uuid, uuid, text, text)'::regprocedure,
    'private.contractors_require_on(p_organisation_id)',
    'private.payees_require_on(p_organisation_id)');
end;
$patch$;

-- =============================================================================================
-- 2. Tax rates and tables
-- =============================================================================================

-- A rate of 0 is a bill no tax is taken from. A kind with no row ('not_listed') offers none: the
-- preparer types the tax or says why there is none.
create table private.supplier_wht_rates (
  category text not null,
  resident boolean not null,
  effective_from date not null,
  effective_to date,
  rate_bps integer not null check (rate_bps between 0 and 2000),
  primary key (category, resident, effective_from),
  check (effective_to is null or effective_to >= effective_from)
);
revoke all on table private.supplier_wht_rates from public, anon, authenticated, service_role;
insert into private.supplier_wht_rates (category, resident, effective_from, rate_bps)
select v.category, v.resident, date '2024-07-01', v.rate_bps
from (values
  ('professional', true, 500), ('professional', false, 1000),
  ('rent', true, 1000), ('rent', false, 1000),
  ('royalty_interest_fees', true, 1000), ('royalty_interest_fees', false, 1000),
  -- Goods or materials from someone other than the maker: none from a non-resident.
  ('goods_supplied', true, 200), ('goods_supplied', false, 0),
  ('construction', true, 200), ('construction', false, 500),
  ('other_service', true, 200), ('other_service', false, 500),
  ('goods_maker', true, 0), ('goods_maker', false, 0),
  ('counter_goods', true, 0), ('counter_goods', false, 0),
  ('utility', true, 0), ('utility', false, 0),
  ('insurance', true, 0), ('insurance', false, 0)
) as v (category, resident, rate_bps);

create table public.supplier_bill_files (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  uploaded_by uuid not null,
  file_ext text not null check (file_ext in ('pdf', 'png', 'jpg')),
  storage_path text not null unique,
  -- Set once, by the server, after it has read the file's own bytes.
  file_name text check (
    file_name = btrim(file_name) and char_length(file_name) between 1 and 120
    and file_name !~ '[\x01-\x1f\x7f-\x9f<>"\\/:*?|]' and file_name !~ '^\.'),
  size_bytes bigint check (size_bytes between 1 and 10485760),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  constraint supplier_bill_files_company_key unique (organisation_id, id),
  constraint supplier_bill_files_path check (
    storage_path = organisation_id::text || '/' || id::text || '.' || file_ext)
);
create index supplier_bill_files_uploader on public.supplier_bill_files (uploaded_by, created_at);

create table public.supplier_bills (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  supplier_id uuid not null,
  invoice_number text not null check (
    invoice_number = btrim(invoice_number) and char_length(invoice_number) between 1 and 60
    and invoice_number !~ '[\x01-\x1f\x7f-\x9f<>]' and invoice_number !~ '^[=+@]'),
  invoice_date date not null check (invoice_date between date '2020-01-01' and date '2100-12-31'),
  due_date date not null,
  description text check (
    description = btrim(description) and char_length(description) between 1 and 200
    and description !~ '[\x01-\x1f\x7f-\x9f<>]'),
  currency text not null default 'NGN' check (currency = 'NGN'),
  -- Before VAT.
  amount_kobo bigint not null check (amount_kobo between 1 and 100000000000000),
  vat_kobo bigint not null default 0 check (vat_kobo >= 0),
  total_kobo bigint generated always as (amount_kobo + vat_kobo) stored,
  -- Input VAT the company can set off (NTA 2025). 6.3b's cost leaves it out.
  vat_claimable boolean not null default false,
  category text not null check (category in ('professional', 'royalty_interest_fees', 'rent',
    'goods_supplied', 'goods_maker', 'construction', 'other_service', 'counter_goods', 'utility',
    'insurance', 'not_listed')),
  -- rate: the app's rate. exempt: no tax on this kind. typed: the preparer's figure.
  -- none: the preparer chose none, with a reason.
  tax_basis text not null check (tax_basis in ('rate', 'exempt', 'typed', 'none')),
  wht_rate_bps integer check (wht_rate_bps between 0 and 2000),
  -- For the whole bill; taken as it is paid (6.3b), in proportion on a part payment.
  wht_kobo bigint not null check (wht_kobo >= 0),
  tax_reason text check (
    tax_reason = btrim(tax_reason) and char_length(tax_reason) between 1 and 500
    and tax_reason !~ '[\x01-\x1f\x7f-\x9f<>]'),
  -- A non-resident supplier isn't paid the VAT: the company pays it to the tax authority itself
  -- (self-account), by the 21st of the month after payment.
  net_kobo bigint generated always as (
    amount_kobo + case when payee_resident then vat_kobo else 0 end - wht_kobo) stored,
  vat_to_remit_kobo bigint generated always as (
    case when payee_resident then 0 else vat_kobo end) stored,
  -- The approved purchase request this bill is for, if any.
  purchase_request_id uuid,
  -- The supplier as they were when the bill was recorded.
  payee_resident boolean not null,
  payee_name text not null,
  payee_tin text,
  authority text not null,
  file_id uuid unique,
  -- 6.3a writes waiting and cancelled; 6.3b the rest.
  status text not null default 'waiting'
    check (status in ('waiting', 'approved', 'rejected', 'cancelled', 'paid')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  -- Everyone who wrote any of it: 6.3b refuses them as approver.
  touched_by uuid[] not null,
  updated_at timestamptz not null default now(),
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text check (char_length(cancel_reason) between 1 and 500),
  constraint supplier_bills_company_key unique (organisation_id, id),
  constraint supplier_bills_vat check (vat_kobo <= amount_kobo and (vat_kobo > 0 or not vat_claimable)),
  constraint supplier_bills_tax check (wht_kobo <= amount_kobo
    and (tax_basis <> 'none' or (wht_kobo = 0 and tax_reason is not null))),
  constraint supplier_bills_due check (due_date >= invoice_date and due_date <= invoice_date + 1100),
  foreign key (organisation_id, supplier_id) references public.contractors (organisation_id, id),
  foreign key (organisation_id, file_id) references public.supplier_bill_files (organisation_id, id),
  foreign key (organisation_id, purchase_request_id)
    references public.purchase_requests (organisation_id, id)
);
create index supplier_bills_request on public.supplier_bills (purchase_request_id)
  where purchase_request_id is not null;
create index supplier_bills_org on public.supplier_bills (organisation_id, status, due_date);
create index supplier_bills_supplier on public.supplier_bills (organisation_id, supplier_id, invoice_date);

comment on table public.supplier_bills is
  'Slice 6.3a: bills from suppliers (public.contractors). Kobo. Never deleted; only the VAT mark changes while waiting. Cancelled with a reason and entered again.';
comment on table public.supplier_bill_files is
  'Slice 6.3a: invoices behind supplier bills, in the private supplier-invoices bucket.';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('supplier-invoices', 'supplier-invoices', false, 10485760,
  array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Whoever writes: a waiting bill changes only its VAT mark or is cancelled (6.3b redefines this), and
-- a file's facts are set once.
create function private.supplier_bills_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_free constant text[] := array['status', 'vat_claimable', 'cancelled_by', 'cancelled_at',
    'cancel_reason', 'touched_by', 'updated_at', 'total_kobo', 'net_kobo', 'vat_to_remit_kobo'];
begin
  if tg_op = 'DELETE' then
    raise exception 'Bills are kept as history. Cancel it with a reason instead.' using errcode = 'MLBI4';
  end if;
  if old.status <> 'waiting' or new.status not in ('waiting', 'cancelled')
    or (new.status = 'cancelled' and (new.cancelled_by is null or new.cancel_reason is null
      or new.vat_claimable is distinct from old.vat_claimable))
    or (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free)
    or not new.touched_by @> old.touched_by then
    raise exception 'A bill is never edited. Cancel it and enter it again.' using errcode = 'MLBI4';
  end if;
  return new;
end;
$$;

create function private.supplier_bill_files_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- The daily sweep removes a day-old upload no bill ever used.
    if coalesce(auth.role(), '') = 'service_role' and auth.uid() is null
      and old.created_at < now() - interval '1 day'
      and not exists (select 1 from public.supplier_bills b where b.file_id = old.id) then
      return old;
    end if;
    raise exception 'A bill''s file is kept.' using errcode = 'MLBI4';
  end if;
  if old.sha256 is not null
    or (new.id, new.organisation_id, new.uploaded_by, new.file_ext, new.storage_path, new.created_at)
      is distinct from
       (old.id, old.organisation_id, old.uploaded_by, old.file_ext, old.storage_path, old.created_at) then
    raise exception 'A bill''s file is kept.' using errcode = 'MLBI4';
  end if;
  return new;
end;
$$;

create trigger supplier_bills_guard before update on public.supplier_bills
  for each row execute function private.supplier_bills_guard();
create trigger supplier_bills_kept before delete on public.supplier_bills
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.supplier_bills_guard();
create trigger supplier_bill_files_guard before update on public.supplier_bill_files
  for each row execute function private.supplier_bill_files_guard();
create trigger supplier_bill_files_kept before delete on public.supplier_bill_files
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.supplier_bill_files_guard();
create trigger supplier_bills_audit after insert or update on public.supplier_bills
  for each row execute function private.audit_row_change();
create trigger supplier_bill_files_audit after insert or update on public.supplier_bill_files
  for each row execute function private.audit_row_change();
alter table public.supplier_bills enable always trigger supplier_bills_guard;
alter table public.supplier_bill_files enable always trigger supplier_bill_files_guard;

-- A read-only or suspended company adds no bills, as with contractor payments (9.4).
create trigger supplier_bills_subscription before insert on public.supplier_bills
  for each row execute function private.subscription_write_guard();

-- Areas (CR.4): Costs. Written only by the definers below, each of which checks the area.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('supplier_bills', '{costs}', null, null, false, null),
  ('supplier_bill_files', '{costs}', null, null, false, null);

do $guards$
declare
  t text;
begin
  foreach t in array array['supplier_bills', 'supplier_bill_files'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''super_admin'', ''finance'', ''ops_manager''])))',
      t || '_select', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_all_area_org_ids(array[''costs''])))', t || '_area', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_no_truncate');
  end loop;
end;
$guards$;

-- =============================================================================================
-- 3. Writing and reading, as the person
-- =============================================================================================

create function private.bills_require_user(p_organisation_id uuid)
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
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance', 'ops_manager']) then
    raise exception 'Only an owner, Finance or an operations manager keeps supplier bills.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'costs');
  perform private.assert_buying_on(p_organisation_id);
  return v_uid;
end;
$$;

create function private.add_supplier(
  p_organisation_id uuid, p_new_id uuid, p_name text, p_kind text, p_resident boolean,
  p_residence_state text, p_tin text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_state text := nullif(btrim(coalesce(p_residence_state, '')), '');
  v_tin text := nullif(upper(regexp_replace(coalesce(p_tin, ''), '\s', '', 'g')), '');
begin
  perform private.bills_require_user(p_organisation_id);
  if v_state is not null and private.nigerian_state_name(lower(v_state)) is null then
    raise exception 'Choose a State from the list.' using errcode = 'MLBI2';
  end if;
  if p_kind = 'individual' and p_resident and v_state is null then
    raise exception 'Choose the State they live or are based in. Their tax is paid to it.'
      using errcode = 'MLBI2';
  end if;
  insert into public.contractors (id, organisation_id, name, kind, resident, residence_state, tin)
  values (p_new_id, p_organisation_id, btrim(p_name), p_kind, p_resident, v_state, v_tin);
  return p_new_id;
end;
$$;

-- The one payee list, with whether an account is ready to be paid and never anything about the account.
create function private.supplier_list(p_organisation_id uuid)
returns table (
  id uuid, name text, kind text, resident boolean, has_tin boolean, archived boolean, account_state text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.bills_require_user(p_organisation_id);
  return query
    select c.id, c.name, c.kind, c.resident, c.tin is not null, c.archived_at is not null,
      case
        when exists (select 1 from public.contractor_bank_changes b
          where b.contractor_id = c.id and b.status = 'pending') then 'waiting'
        when private.contractor_bank_now(c.organisation_id, c.id) is not null then 'ready'
        when exists (select 1 from public.contractor_bank_changes b
          where b.contractor_id = c.id and b.status = 'approved') then 'on_hold'
        else 'none'
      end
    from public.contractors c
    where c.organisation_id = p_organisation_id
    order by c.name, c.id;
end;
$$;

-- An upload link is recorded before it is signed, so the daily cap counts what was started.
create function private.start_supplier_bill_file(p_organisation_id uuid, p_file_ext text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_user(p_organisation_id);
  v_id uuid := gen_random_uuid();
  v_path text;
begin
  if p_file_ext is null or p_file_ext not in ('pdf', 'png', 'jpg') then
    raise exception 'Upload a PDF, PNG or JPEG file.' using errcode = 'MLBI5';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bill-files:' || v_uid::text, 0));
  if (select count(*) from public.supplier_bill_files f
      where f.uploaded_by = v_uid and f.created_at > now() - interval '1 day') >= 50 then
    raise exception 'You can attach at most 50 invoices a day.' using errcode = 'MLBI6';
  end if;
  v_path := p_organisation_id::text || '/' || v_id::text || '.' || p_file_ext;
  insert into public.supplier_bill_files (id, organisation_id, uploaded_by, file_ext, storage_path)
  values (v_id, p_organisation_id, v_uid, p_file_ext, v_path);
  return jsonb_build_object('id', v_id, 'path', v_path);
end;
$$;

-- The server, having read the bytes, records what arrived.
create function private.seal_supplier_bill_file(
  p_actor uuid, p_file_id uuid, p_file_name text, p_size_bytes bigint, p_sha256 text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null or coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server records a file.' using errcode = '42501';
  end if;
  update public.supplier_bill_files f
  set file_name = p_file_name, size_bytes = p_size_bytes, sha256 = p_sha256
  where f.id = p_file_id and f.uploaded_by = p_actor and f.sha256 is null;
  if not found then
    raise exception 'Choose the file again.' using errcode = 'MLBI5';
  end if;
end;
$$;

-- Whether a bill's VAT can be set off: the company is VAT registered by the tax point, which is in
-- 2026 or later (Nigeria Tax Act 2025).
create function private.bill_vat_allowed(p_organisation_id uuid, p_invoice_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organisations o
    where o.id = p_organisation_id and o.vat_registered
      and (o.vat_registered_from is null or o.vat_registered_from <= p_invoice_date)
  ) and p_invoice_date >= date '2026-01-01'
$$;

create function private.add_supplier_bill(
  p_organisation_id uuid, p_new_id uuid, p_supplier_id uuid, p_invoice_number text,
  p_invoice_date date, p_due_date date, p_amount_kobo bigint, p_vat_kobo bigint, p_category text,
  p_wht_kobo bigint, p_tax_reason text, p_vat_claimable boolean, p_description text, p_file_id uuid,
  p_purchase_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_user(p_organisation_id);
  v_c public.contractors%rowtype;
  v_today date := private.org_today(p_organisation_id);
  v_number text := btrim(coalesce(p_invoice_number, ''));
  v_description text := nullif(btrim(coalesce(p_description, '')), '');
  v_reason text := nullif(btrim(coalesce(p_tax_reason, '')), '');
  v_rate integer;
  v_basis text;
  v_wht bigint;
  v_claim boolean;
begin
  select * into v_c from public.contractors c
  where c.organisation_id = p_organisation_id and c.id = p_supplier_id and c.archived_at is null;
  if not found then
    raise exception 'That supplier wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if v_number = '' or char_length(v_number) > 60 then
    raise exception 'Enter the invoice number, up to 60 characters.' using errcode = 'MLBI2';
  end if;
  if p_amount_kobo is null or p_amount_kobo <= 0 or p_amount_kobo > 100000000000000
    or p_vat_kobo is null or p_vat_kobo < 0 or p_vat_kobo > p_amount_kobo then
    raise exception 'Check the amounts. VAT can''t be more than the amount before VAT.'
      using errcode = 'MLBI2';
  end if;
  if p_invoice_date is null or p_invoice_date < date '2020-01-01' or p_invoice_date > v_today + 31 then
    raise exception 'Check the invoice date.' using errcode = 'MLBI2';
  end if;
  if p_due_date is null or p_due_date < p_invoice_date or p_due_date > p_invoice_date + 1100 then
    raise exception 'The due date is on or after the invoice date, within three years.'
      using errcode = 'MLBI2';
  end if;
  if private.has_personal_number(coalesce(v_description, ''))
    or private.has_personal_number(coalesce(v_reason, '')) then
    raise exception 'Leave account, identity and pension numbers out of this text.' using errcode = 'MLBI2';
  end if;
  if p_category is null or p_category not in ('professional', 'royalty_interest_fees', 'rent',
    'goods_supplied', 'goods_maker', 'construction', 'other_service', 'counter_goods', 'utility',
    'insurance', 'not_listed') then
    raise exception 'Choose what the bill is for.' using errcode = 'MLBI2';
  end if;

  select r.rate_bps into v_rate from private.supplier_wht_rates r
  where r.category = p_category and r.resident = v_c.resident
    and r.effective_from <= v_today and (r.effective_to is null or r.effective_to >= v_today)
  order by r.effective_from desc limit 1;
  if v_rate is not null then
    if p_wht_kobo is not null or v_reason is not null then
      raise exception 'The tax on this kind of bill is set. Leave the tax and the reason empty.'
        using errcode = 'MLBI3';
    end if;
    v_basis := case when v_rate = 0 then 'exempt' else 'rate' end;
    if v_c.tin is null then
      v_rate := least(v_rate * 2, 2000);
    end if;
    -- Half up to the kobo.
    v_wht := div(p_amount_kobo::numeric * v_rate + 5000, 10000)::bigint;
  elsif coalesce(p_wht_kobo, 0) <> 0 then
    if p_wht_kobo < 0 or p_wht_kobo > p_amount_kobo then
      raise exception 'The tax can''t be more than the amount before VAT.' using errcode = 'MLBI3';
    end if;
    v_basis := 'typed';
    v_wht := p_wht_kobo;
  else
    if v_reason is null then
      raise exception 'Type the tax to take, or choose none and say why.' using errcode = 'MLBI3';
    end if;
    v_basis := 'none';
    v_wht := 0;
  end if;

  if p_purchase_request_id is not null then
    if not private.purchase_request_is_approved(p_organisation_id, p_purchase_request_id) then
      raise exception 'That purchase request isn''t approved. Choose an approved one.' using errcode = 'MLBI1';
    end if;
  elsif (select o.bills_need_request from public.organisations o where o.id = p_organisation_id) then
    raise exception 'Your company asks for an approved purchase request on every bill. Choose one.'
      using errcode = 'MLBI1';
  end if;

  if p_file_id is not null then
    perform 1 from public.supplier_bill_files f
    where f.organisation_id = p_organisation_id and f.id = p_file_id and f.uploaded_by = v_uid
      and f.sha256 is not null
      and not exists (select 1 from public.supplier_bills b where b.file_id = f.id)
    for update;
    if not found then
      raise exception 'Choose the file again.' using errcode = 'MLBI5';
    end if;
  end if;

  if p_vat_claimable and (p_vat_kobo = 0 or not private.bill_vat_allowed(p_organisation_id, p_invoice_date)) then
    raise exception 'This VAT can''t be claimed: the company must be VAT registered and the invoice dated 2026 or later.'
      using errcode = 'MLBI7';
  end if;
  v_claim := coalesce(p_vat_claimable,
    p_vat_kobo > 0 and p_file_id is not null
      and private.bill_vat_allowed(p_organisation_id, p_invoice_date));

  insert into public.supplier_bills (id, organisation_id, supplier_id, invoice_number, invoice_date,
    due_date, description, amount_kobo, vat_kobo, vat_claimable, category, tax_basis, wht_rate_bps,
    wht_kobo, tax_reason, payee_name, payee_tin, payee_resident, authority, file_id, created_by,
    touched_by, purchase_request_id)
  values (p_new_id, p_organisation_id, v_c.id, v_number, p_invoice_date, p_due_date, v_description,
    p_amount_kobo, p_vat_kobo, v_claim, p_category, v_basis, v_rate, v_wht, v_reason, v_c.name, v_c.tin,
    v_c.resident, private.contractor_authority(v_c.kind, v_c.resident, v_c.residence_state), p_file_id, v_uid,
    array[v_uid], p_purchase_request_id);
  return jsonb_build_object('id', p_new_id);
end;
$$;

-- The approved purchase requests a bill may point to.
create function private.bill_purchase_requests(p_organisation_id uuid)
returns table (id uuid, title text, amount_kobo bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.bills_require_user(p_organisation_id);
  return query
    select r.id, v.title, v.amount_kobo
    from public.purchase_requests r
    join public.purchase_request_versions v on v.request_id = r.id and v.version = r.version
    where r.organisation_id = p_organisation_id and r.status = 'approved'
      and private.purchase_request_is_approved(p_organisation_id, r.id)
    order by r.created_at desc, r.id;
end;
$$;

create function private.set_bills_need_request(p_organisation_id uuid, p_on boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.purchase_not_lira();
  if private.session_uid() is null or p_organisation_id is null or p_on is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'admin']) then
    raise exception 'Only an owner or admin changes this.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  perform private.assert_buying_on(p_organisation_id);
  update public.organisations o set bills_need_request = p_on
  where o.id = p_organisation_id and o.bills_need_request is distinct from p_on;
end;
$$;

-- Locks one waiting bill.
create function private.bill_waiting(p_organisation_id uuid, p_bill_id uuid)
returns public.supplier_bills
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_bill public.supplier_bills%rowtype;
begin
  select * into v_bill from public.supplier_bills b
  where b.organisation_id = p_organisation_id and b.id = p_bill_id
  for update;
  if v_bill.id is null then
    raise exception 'That bill wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if v_bill.status <> 'waiting' then
    raise exception 'This bill has moved on. Reload the page.' using errcode = 'MLBI4';
  end if;
  return v_bill;
end;
$$;

create function private.set_supplier_bill_vat(p_organisation_id uuid, p_bill_id uuid, p_claimable boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_user(p_organisation_id);
  v_bill public.supplier_bills%rowtype := private.bill_waiting(p_organisation_id, p_bill_id);
begin
  if p_claimable is null then
    raise exception 'Say whether the VAT can be claimed.' using errcode = 'MLBI2';
  end if;
  if p_claimable and (v_bill.vat_kobo = 0
      or not private.bill_vat_allowed(p_organisation_id, v_bill.invoice_date)) then
    raise exception 'This VAT can''t be claimed: the company must be VAT registered and the invoice dated 2026 or later.'
      using errcode = 'MLBI7';
  end if;
  update public.supplier_bills b
  set vat_claimable = p_claimable, updated_at = now(),
    touched_by = case when v_uid = any (b.touched_by) then b.touched_by else b.touched_by || v_uid end
  where b.id = p_bill_id;
end;
$$;

create function private.cancel_supplier_bill(p_organisation_id uuid, p_bill_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_user(p_organisation_id);
  v_bill public.supplier_bills%rowtype := private.bill_waiting(p_organisation_id, p_bill_id);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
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

-- The daily sweep: uploads over a day old that no bill used. The server deletes the files, then
-- the rows. Secret key only.
create function private.unused_supplier_bill_files(p_limit integer)
returns table (file_id uuid, storage_path text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if auth.uid() is not null or coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server sweeps files.' using errcode = '42501';
  end if;
  return query
    select f.id, f.storage_path from public.supplier_bill_files f
    where f.created_at < now() - interval '1 day'
      and not exists (select 1 from public.supplier_bills b where b.file_id = f.id)
    order by f.created_at
    limit greatest(1, least(coalesce(p_limit, 500), 1000));
end;
$$;

create function private.forget_supplier_bill_files(p_file_ids uuid[])
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if auth.uid() is not null or coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server sweeps files.' using errcode = '42501';
  end if;
  delete from public.supplier_bill_files f
  where f.id = any (p_file_ids) and f.created_at < now() - interval '1 day'
    and not exists (select 1 from public.supplier_bills b where b.file_id = f.id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function public.add_supplier(
  p_organisation_id uuid, p_new_id uuid, p_name text, p_kind text, p_resident boolean,
  p_residence_state text default null, p_tin text default null
)
returns uuid language sql volatile set search_path = ''
as $$ select private.add_supplier(p_organisation_id, p_new_id, p_name, p_kind, p_resident,
  p_residence_state, p_tin) $$;

create function public.supplier_list(p_organisation_id uuid)
returns table (
  id uuid, name text, kind text, resident boolean, has_tin boolean, archived boolean, account_state text
)
language sql stable set search_path = ''
as $$ select * from private.supplier_list(p_organisation_id) $$;

create function public.start_supplier_bill_file(p_organisation_id uuid, p_file_ext text)
returns jsonb language sql volatile set search_path = ''
as $$ select private.start_supplier_bill_file(p_organisation_id, p_file_ext) $$;

create function public.seal_supplier_bill_file(
  p_actor uuid, p_file_id uuid, p_file_name text, p_size_bytes bigint, p_sha256 text
)
returns void language sql volatile set search_path = ''
as $$ select private.seal_supplier_bill_file(p_actor, p_file_id, p_file_name, p_size_bytes, p_sha256) $$;

create function public.add_supplier_bill(
  p_organisation_id uuid, p_new_id uuid, p_supplier_id uuid, p_invoice_number text,
  p_invoice_date date, p_due_date date, p_amount_kobo bigint, p_vat_kobo bigint, p_category text,
  p_wht_kobo bigint default null, p_tax_reason text default null, p_vat_claimable boolean default null,
  p_description text default null, p_file_id uuid default null, p_purchase_request_id uuid default null
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.add_supplier_bill(p_organisation_id, p_new_id, p_supplier_id, p_invoice_number,
  p_invoice_date, p_due_date, p_amount_kobo, p_vat_kobo, p_category, p_wht_kobo, p_tax_reason,
  p_vat_claimable, p_description, p_file_id, p_purchase_request_id) $$;

create function public.bill_purchase_requests(p_organisation_id uuid)
returns table (id uuid, title text, amount_kobo bigint)
language sql stable set search_path = ''
as $$ select * from private.bill_purchase_requests(p_organisation_id) $$;

create function public.set_bills_need_request(p_organisation_id uuid, p_on boolean)
returns void language sql volatile set search_path = ''
as $$ select private.set_bills_need_request(p_organisation_id, p_on) $$;

create function public.set_supplier_bill_vat(p_organisation_id uuid, p_bill_id uuid, p_claimable boolean)
returns void language sql volatile set search_path = ''
as $$ select private.set_supplier_bill_vat(p_organisation_id, p_bill_id, p_claimable) $$;

create function public.cancel_supplier_bill(p_organisation_id uuid, p_bill_id uuid, p_reason text)
returns void language sql volatile set search_path = ''
as $$ select private.cancel_supplier_bill(p_organisation_id, p_bill_id, p_reason) $$;

create function public.unused_supplier_bill_files(p_limit integer default 500)
returns table (file_id uuid, storage_path text) language sql stable set search_path = ''
as $$ select * from private.unused_supplier_bill_files(p_limit) $$;

create function public.forget_supplier_bill_files(p_file_ids uuid[])
returns integer language sql volatile set search_path = ''
as $$ select private.forget_supplier_bill_files(p_file_ids) $$;

do $grants$
declare
  v_fn regprocedure;
  v_name text;
  v_user constant text[] := array['add_supplier', 'supplier_list', 'start_supplier_bill_file',
    'add_supplier_bill', 'set_supplier_bill_vat', 'cancel_supplier_bill', 'bill_purchase_requests',
    'set_bills_need_request'];
  v_server constant text[] := array['seal_supplier_bill_file', 'unused_supplier_bill_files',
    'forget_supplier_bill_files'];
begin
  for v_fn, v_name in
    select p.oid::regprocedure, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and (p.proname = any (v_user) or p.proname = any (v_server) or p.proname in ('patch_line',
        'payees_require_on', 'payees_require_preparer', 'bills_require_user', 'bill_vat_allowed',
        'bill_waiting', 'supplier_bills_guard', 'supplier_bill_files_guard'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    if v_name = any (v_user) then
      execute format('grant execute on function %s to authenticated', v_fn);
    elsif v_name = any (v_server) then
      execute format('grant execute on function %s to service_role', v_fn);
    end if;
  end loop;
end;
$grants$;

-- =============================================================================================
-- 4. Data export and change history
-- =============================================================================================

do $patch$
begin
  perform private.patch_line('private.data_export_buckets()'::regprocedure,
    $l$'cost-evidence',$l$, $l$'cost-evidence', 'supplier-invoices',$l$);
  perform private.patch_line('private.data_export_bucket_area(text)'::regprocedure,
    $l$when 'cost-evidence' then 'costs'$l$,
    $l$when 'cost-evidence' then 'costs' when 'supplier-invoices' then 'costs'$l$);
end;
$patch$;

-- Admins never read a bill, so never its history (amounts and suppliers).
insert into private.audit_rules (scope, name, areas, admin_reads, kind) values
  ('part', 'supplier_bills', '{costs}', false, 'costs'),
  ('part', 'supplier_bill_files', '{costs}', false, 'files'),
  ('action', 'supplier_bills.file_opened', '{costs}', false, 'files');
insert into private.audit_app_events (name) values ('supplier_bills.file_opened');

drop function private.patch_line(regprocedure, text, text);
