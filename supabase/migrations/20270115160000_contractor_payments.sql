-- Slice 3.10: contractor payments (docs/PHASE_12_WAVE_3.md "What 3.10 built").
--
-- Contractors are recorded apart from employees. Withholding tax is taken from what they are paid,
-- they are paid by bank file, and a second person approves both every bank account and every payment.
-- Off until the company switches it on. Lira never. Nothing here reads or changes payroll.
--
-- Rates: the accountant's answer of 25 Dec 2026 (docs/RULES_NIGERIA.md "Withholding tax on
-- contractor payments"), dated versions that no company can edit. The base is the amount before VAT,
-- after discounts.
--
-- kind: 'individual' is a person, a business name or a partnership (tax to the State); 'company' is a
-- limited company (tax to the Nigeria Revenue Service).

alter table public.organisations add column contractors_enabled boolean not null default false;

create table private.contractor_wht_rates (
  payee_kind text not null check (payee_kind in ('individual', 'company')),
  resident boolean not null,
  -- professional: consultancy, professional, technical, management, commission, agency, brokerage.
  -- other: construction, supply of goods by a non-manufacturer, other services.
  service text not null check (service in ('professional', 'other')),
  effective_from date not null,
  effective_to date,
  rate_bps integer not null check (rate_bps between 0 and 2000),
  primary key (payee_kind, resident, service, effective_from),
  check (effective_to is null or effective_to >= effective_from)
);
revoke all on table private.contractor_wht_rates from public, anon, authenticated, service_role;
insert into private.contractor_wht_rates (payee_kind, resident, service, effective_from, rate_bps)
select k.kind, r.resident, s.service, date '2025-01-01',
  case when r.resident then case s.service when 'professional' then 500 else 200 end
    else case s.service when 'professional' then 1000 else 500 end end
from (values ('individual'), ('company')) k (kind),
  (values (true), (false)) r (resident),
  (values ('professional'), ('other')) s (service);

create table public.contractors (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null constraint contractors_name check (
    name = btrim(name) and char_length(name) between 1 and 100
    and name !~ '[\x01-\x1f\x7f-\x9f<>]' and name !~ '^[=+@-]'),
  kind text not null check (kind in ('individual', 'company')),
  resident boolean not null default true,
  residence_state text,
  tin text constraint contractors_tin check (
    tin ~ '^[A-Z0-9-]{8,20}$' and length(regexp_replace(tin, '[^0-9]', '', 'g')) >= 8),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contractors_company_key unique (organisation_id, id),
  -- A resident individual's tax goes to the State they live in, so the State is needed.
  constraint contractors_state check (
    residence_state is null or residence_state = btrim(residence_state)),
  constraint contractors_individual_state check (
    not (kind = 'individual' and resident) or residence_state is not null)
);
create index contractors_org on public.contractors (organisation_id, name);

create table public.contractor_bank_changes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  contractor_id uuid not null,
  bank_code text not null check (bank_code ~ '^[0-9]{3,6}$'),
  bank_name text not null check (char_length(bank_name) between 1 and 100),
  account_name text not null constraint contractor_bank_changes_account_name check (
    account_name = btrim(account_name) and char_length(account_name) between 1 and 100
    and account_name !~ '[\x01-\x1f\x7f-\x9f<>]' and account_name !~ '^[=+@-]'),
  account_number_enc bytea not null,
  account_number_last4 text not null check (account_number_last4 ~ '^[0-9]{4}$'),
  reason text check (char_length(reason) <= 500),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 500),
  -- When an approved account starts to be paid: 72 hours after approval, as for an employee.
  applies_after timestamptz,
  constraint contractor_bank_changes_company_key unique (organisation_id, id),
  foreign key (organisation_id, contractor_id) references public.contractors (organisation_id, id)
);
create unique index contractor_bank_changes_one_open on public.contractor_bank_changes (contractor_id)
  where status = 'pending';
create index contractor_bank_changes_org on public.contractor_bank_changes
  (organisation_id, contractor_id, decided_at desc);

create table public.contractor_batches (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  bank_format text not null check (bank_format ~ '^[a-z][a-z0-9-]{1,39}$'),
  file_path text not null,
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
  constraint contractor_batches_company_key unique (organisation_id, id)
);
create index contractor_batches_org on public.contractor_batches (organisation_id, made_at desc);

create table public.contractor_payments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  contractor_id uuid not null,
  description text not null constraint contractor_payments_description check (
    description = btrim(description) and char_length(description) between 1 and 200
    and description !~ '[\x01-\x1f\x7f-\x9f<>]'),
  service text not null check (service in ('professional', 'other')),
  pay_on date not null check (pay_on between date '2025-01-01' and date '2100-12-31'),
  currency text not null default 'NGN' check (currency = 'NGN'),
  -- Before VAT, after discounts: the base of the tax.
  gross_kobo bigint not null check (gross_kobo between 1 and 100000000000000),
  vat_kobo bigint not null default 0 check (vat_kobo >= 0),
  wht_rate_bps integer not null check (wht_rate_bps between 0 and 2000),
  wht_kobo bigint not null check (wht_kobo >= 0),
  net_kobo bigint not null check (net_kobo > 0),
  -- The contractor as taxed, kept on the payment so the certificate never changes.
  payee_name text not null,
  payee_tin text,
  authority text not null,
  status text not null default 'waiting'
    check (status in ('waiting', 'approved', 'rejected', 'cancelled', 'in_file', 'paid')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 500),
  batch_id uuid,
  bank_change_id uuid,
  paid_on date,
  constraint contractor_payments_company_key unique (organisation_id, id),
  constraint contractor_payments_sum check (
    vat_kobo <= gross_kobo and wht_kobo <= gross_kobo and net_kobo = gross_kobo + vat_kobo - wht_kobo),
  foreign key (organisation_id, contractor_id) references public.contractors (organisation_id, id),
  foreign key (organisation_id, batch_id) references public.contractor_batches (organisation_id, id),
  foreign key (organisation_id, bank_change_id)
    references public.contractor_bank_changes (organisation_id, id)
);
create index contractor_payments_org on public.contractor_payments
  (organisation_id, status, pay_on desc);
create index contractor_payments_batch on public.contractor_payments (batch_id);

-- A paid payment never changes. When the bank didn't pay it after all, an approver says so here, once,
-- and it leaves the tax list and the certificate. It can then be entered again.
create table public.contractor_payment_bounces (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  payment_id uuid not null unique,
  reason text not null check (char_length(reason) between 1 and 500),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  foreign key (organisation_id, payment_id)
    references public.contractor_payments (organisation_id, id)
);
create index contractor_payment_bounces_org on public.contractor_payment_bounces (organisation_id);
comment on table public.contractors is
  'Slice 3.10: people and businesses a company pays who are not its employees.';
comment on table public.contractor_bank_changes is
  'Slice 3.10: a contractor''s bank accounts, each approved by a second person. Sealed by the server.';
comment on table public.contractor_payments is
  'Slice 3.10: a payment to a contractor with its withholding tax. Kobo. Fixed once decided.';
comment on table public.contractor_batches is
  'Slice 3.10: a bank file of approved contractor payments. The file is in the private payroll-files bucket.';

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('contractors', '{payroll}', null, null, false, null),
  ('contractor_bank_changes', '{payroll}', null, null, false, null),
  ('contractor_batches', '{payroll}', null, null, false, null),
  ('contractor_payments', '{payroll}', null, null, false, null),
  ('contractor_payment_bounces', '{payroll}', null, null, false, null);

-- As private.audit_row_change, without the sealed account number.
create function private.audit_contractor_bank()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_row jsonb;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_old := to_jsonb(old);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new := to_jsonb(new);
  end if;
  v_row := coalesce(v_new, v_old);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    (v_row ->> 'organisation_id')::uuid, auth.uid(), tg_table_name || '.' || lower(tg_op),
    tg_table_name, (v_row ->> 'id')::uuid,
    private.audit_redact(v_old - 'account_number_enc' - 'account_number_last4'),
    private.audit_redact(v_new - 'account_number_enc' - 'account_number_last4')
  );
  return null;
end;
$$;
revoke all on function private.audit_contractor_bank() from public, anon, authenticated, service_role;

do $guards$
declare
  t record;
begin
  for t in
    select * from (values
      ('contractors', 'audit_row_change'),
      ('contractor_bank_changes', 'audit_contractor_bank'),
      ('contractor_batches', 'audit_row_change'),
      ('contractor_payments', 'audit_row_change'),
      ('contractor_payment_bounces', 'audit_row_change')
    ) as v (name, audit)
  loop
    execute format('alter table public.%I enable row level security', t.name);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t.name);
    execute format('grant select on table public.%I to authenticated, service_role', t.name);
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''super_admin'', ''hr'', ''finance''])))',
      t.name || '_select', t.name);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_all_area_org_ids(array[''payroll''])))',
      t.name || '_area', t.name);
    execute format('create trigger %I after insert or update on public.%I
      for each row execute function private.%I()', t.name || '_audit', t.name, t.audit);
    execute format('create trigger %I after delete on public.%I
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.%I()', t.name || '_audit_del', t.name, t.audit);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t.name || '_no_truncate', t.name);
  end loop;
end;
$guards$;

-- History: nothing is deleted, and a paid payment never changes.
create function private.contractor_history_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Contractor records are kept as history.' using errcode = 'MLPY9';
  end if;
  if tg_table_name = 'contractor_payment_bounces' then
    raise exception 'Contractor records are kept as history.' using errcode = 'MLPY9';
  end if;
  if old.status in ('paid', 'rejected', 'cancelled') then
    raise exception 'This has already been decided.' using errcode = 'MLPY9';
  end if;
  return new;
end;
$$;
revoke all on function private.contractor_history_guard() from public, anon, authenticated, service_role;

create trigger contractor_payments_fixed before update on public.contractor_payments
  for each row execute function private.contractor_history_guard();
create trigger contractor_payments_kept before delete on public.contractor_payments
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.contractor_history_guard();
create trigger contractor_bank_changes_kept before delete on public.contractor_bank_changes
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.contractor_history_guard();

create trigger contractor_payment_bounces_fixed before update on public.contractor_payment_bounces
  for each row execute function private.contractor_history_guard();
create trigger contractor_payment_bounces_kept before delete on public.contractor_payment_bounces
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.contractor_history_guard();

-- The bank code must be the one the bank name means, as for an employee (BK.1), whoever writes.
create trigger contractor_bank_changes_zcode_bank_list
  before insert or update of bank_code, bank_name on public.contractor_bank_changes
  for each row execute function private.bank_detail_changes_code_matches_bank();
alter table public.contractor_bank_changes
  enable always trigger contractor_bank_changes_zcode_bank_list;

-- A new payment is paused while the company is read-only or suspended, as a new pay run is (9.4).
create trigger contractor_payments_subscription before insert on public.contractor_payments
  for each row execute function private.subscription_write_guard();

-- ---------------------------------------------------------------------------------------------
-- Who
-- ---------------------------------------------------------------------------------------------

create function private.contractors_refuse_lira()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira can''t work with contractor payments. Do it on screen.' using errcode = 'MLPY0';
  end if;
end;
$$;

create function private.contractors_require_on(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.organisations o where o.id = p_organisation_id and o.contractors_enabled
  ) then
    raise exception 'Contractor payments are switched off.' using errcode = 'MLPY1';
  end if;
end;
$$;

-- Who records contractors, their accounts and payments. A second person approves.
create function private.contractors_require_preparer(p_organisation_id uuid)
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
  perform private.contractors_require_on(p_organisation_id);
  return v_uid;
end;
$$;

-- Free text never holds an account, identity or pension number (rule 9).
create function private.contractors_refuse_numbers(p_text text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if private.has_personal_number(p_text) then
    raise exception 'Leave account, identity and pension numbers out of this text.'
      using errcode = '22023';
  end if;
end;
$$;

create function private.set_contractors_enabled(p_organisation_id uuid, p_enabled boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.contractors_refuse_lira();
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
    raise exception 'Only an owner or Finance switches contractor payments on or off.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  if p_enabled is null then
    raise exception 'Choose on or off.' using errcode = '22023';
  end if;
  if not p_enabled and exists (
    select 1 from public.contractor_batches b
    where b.organisation_id = p_organisation_id and b.status = 'made'
  ) then
    raise exception 'A bank file is still open. Mark it paid or void it first.' using errcode = 'MLPYD';
  end if;
  update public.organisations o set contractors_enabled = p_enabled
  where o.id = p_organisation_id and o.contractors_enabled is distinct from p_enabled;
  return jsonb_build_object('changed', found);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Contractors and their bank accounts
-- ---------------------------------------------------------------------------------------------

create function private.save_contractor(
  p_organisation_id uuid, p_contractor_id uuid, p_name text, p_kind text, p_resident boolean,
  p_residence_state text, p_tin text, p_archived boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_contractor_id;
  v_state text := nullif(btrim(coalesce(p_residence_state, '')), '');
  v_tin text := nullif(upper(regexp_replace(coalesce(p_tin, ''), '\s', '', 'g')), '');
  v_uid uuid := private.contractors_require_preparer(p_organisation_id);
  v_old public.contractors%rowtype;
begin
  if v_state is not null and private.nigerian_state_name(lower(v_state)) is null then
    raise exception 'Choose a State from the list.' using errcode = 'MLPY2';
  end if;
  if p_kind = 'individual' and p_resident and v_state is null then
    raise exception 'Choose the State they live or are based in. Their tax is paid to it.'
      using errcode = 'MLPY2';
  end if;
  if p_contractor_id is null then
    insert into public.contractors
      (organisation_id, name, kind, resident, residence_state, tin)
    values (p_organisation_id, btrim(p_name), p_kind, p_resident, v_state, v_tin)
    returning id into v_id;
  else
    select * into v_old from public.contractors c
    where c.organisation_id = p_organisation_id and c.id = p_contractor_id
    for update;
    -- An account was approved for this name and kind of payee: a change needs it approved again.
    if found and (v_old.name <> btrim(p_name) or v_old.kind <> p_kind) then
      if exists (select 1 from public.contractor_payments p
        where p.contractor_id = v_old.id and p.status in ('approved', 'in_file')) then
        raise exception 'Cancel or finish their approved payments before changing the name or kind.'
          using errcode = 'MLPYE';
      end if;
      update public.contractor_bank_changes b set status = 'cancelled', decided_by = v_uid,
        decided_at = now(), applies_after = null,
        decision_note = 'The contractor''s name or kind changed.'
      where b.contractor_id = v_old.id and b.status in ('pending', 'approved');
    end if;
    update public.contractors c set
      name = btrim(p_name), kind = p_kind, resident = p_resident, residence_state = v_state,
      tin = v_tin, archived_at = case when p_archived then coalesce(c.archived_at, now()) end,
      updated_at = now()
    where c.organisation_id = p_organisation_id and c.id = p_contractor_id;
    if not found then
      raise exception 'That contractor wasn''t found. Reload the page.' using errcode = 'P0002';
    end if;
  end if;
  return v_id;
end;
$$;

create function private.request_contractor_bank_change(
  p_organisation_id uuid, p_new_id uuid, p_contractor_id uuid, p_bank_code text, p_bank_name text,
  p_account_name text, p_number_enc bytea, p_number_last4 text, p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.contractors_require_preparer(p_organisation_id);
begin
  if not exists (select 1 from public.contractors c
    where c.organisation_id = p_organisation_id and c.id = p_contractor_id and c.archived_at is null) then
    raise exception 'That contractor wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  -- AES-256-GCM as src/server/crypto/pii.ts writes it: version 1, iv, tag, 10 digits.
  if p_number_enc is null or octet_length(p_number_enc) <> 39 or get_byte(p_number_enc, 0) <> 1
    or coalesce(p_number_last4, '') !~ '^[0-9]{4}$' then
    raise exception 'That account number can''t be saved. Enter it again.' using errcode = '22023';
  end if;
  perform private.contractors_refuse_numbers(p_reason);
  begin
    insert into public.contractor_bank_changes (id, organisation_id, contractor_id, bank_code,
      bank_name, account_name, account_number_enc, account_number_last4, reason, requested_by)
    values (p_new_id, p_organisation_id, p_contractor_id, p_bank_code, p_bank_name,
      btrim(p_account_name), p_number_enc, p_number_last4, nullif(btrim(coalesce(p_reason, '')), ''),
      v_uid);
  exception when unique_violation then
    raise exception 'An account is already waiting for approval. Decide or withdraw it first.'
      using errcode = 'MLPY3';
  end;
  return p_new_id;
end;
$$;

-- approve and reject: a second person, an owner or confirmed Finance (rule 10). cancel: the person
-- who asked withdraws it, or an approver stops an approved account during its 72-hour hold.
create function private.decide_contractor_bank_change(
  p_organisation_id uuid, p_change_id uuid, p_decision text, p_note text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.contractor_bank_changes%rowtype;
  v_uid uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform private.contractors_refuse_lira();
  perform private.contractors_require_on(p_organisation_id);
  if p_decision is null or p_decision not in ('approve', 'reject', 'cancel') then
    raise exception 'Choose approve, reject or withdraw.' using errcode = '22023';
  end if;
  select * into v_row from public.contractor_bank_changes c
  where c.organisation_id = p_organisation_id and c.id = p_change_id
  for update;
  if not found then
    perform private.contractors_require_preparer(p_organisation_id);
    raise exception 'That account wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if p_decision = 'cancel' and v_row.status = 'pending'
    and v_row.requested_by = private.session_uid() then
    v_uid := private.contractors_require_preparer(p_organisation_id);
  else
    v_uid := private.require_payroll_approver(p_organisation_id);
  end if;
  if p_decision in ('approve', 'reject') then
    if v_row.status <> 'pending' then
      raise exception 'This account has already been decided. Reload the page.' using errcode = 'MLPY4';
    end if;
    if v_uid = v_row.requested_by then
      raise exception 'You entered this account, so someone else must approve or reject it.'
        using errcode = 'MLPY5';
    end if;
  elsif not (v_row.status = 'pending'
    or (v_row.status = 'approved' and v_row.applies_after > now())) then
    raise exception 'This account can no longer be stopped. Enter a new one instead.'
      using errcode = 'MLPY4';
  end if;
  perform private.contractors_refuse_numbers(v_note);
  update public.contractor_bank_changes c set
    status = case p_decision when 'approve' then 'approved' when 'reject' then 'rejected'
      else 'cancelled' end,
    decided_by = v_uid, decided_at = now(), decision_note = v_note,
    applies_after = case when p_decision = 'approve' then now() + interval '72 hours' end
  where c.id = v_row.id;
end;
$$;

-- The account in use now: the latest approved one whose hold has ended.
create function private.contractor_bank_now(p_organisation_id uuid, p_contractor_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.id from public.contractor_bank_changes c
  where c.organisation_id = p_organisation_id and c.contractor_id = p_contractor_id
    and c.status = 'approved' and c.applies_after <= now()
  order by c.decided_at desc, c.id desc
  limit 1
$$;

-- ---------------------------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------------------------

-- The tax on a payment: the dated rate, doubled without a TIN, never above 20%, rounded half up.
create function private.contractor_tax(
  p_kind text, p_resident boolean, p_tin text, p_service text, p_pay_on date, p_gross_kobo bigint
)
returns table (rate_bps integer, wht_kobo bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rate integer;
begin
  select r.rate_bps into v_rate from private.contractor_wht_rates r
  where r.payee_kind = p_kind and r.resident = p_resident and r.service = p_service
    and r.effective_from <= p_pay_on and (r.effective_to is null or r.effective_to >= p_pay_on)
  order by r.effective_from desc limit 1;
  if v_rate is null then
    raise exception 'There is no withholding tax rate for that date.' using errcode = 'MLPY6';
  end if;
  if p_tin is null then
    v_rate := least(v_rate * 2, 2000);
  end if;
  -- Whole-number division, so it is half up to the kobo.
  return query select v_rate, div(p_gross_kobo::numeric * v_rate + 5000, 10000)::bigint;
end;
$$;

create function private.contractor_authority(p_kind text, p_resident boolean, p_state text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_kind = 'individual' and p_resident then
      case when p_state ilike 'fct%' or p_state ilike '%abuja%' or p_state ilike 'federal capital%'
        then 'FCT Internal Revenue Service'
        else p_state || ' State Internal Revenue Service' end
    else 'Nigeria Revenue Service' end
$$;

create function private.add_contractor_payment(
  p_organisation_id uuid, p_new_id uuid, p_contractor_id uuid, p_description text, p_service text,
  p_pay_on date, p_gross_kobo bigint, p_vat_kobo bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.contractors_require_preparer(p_organisation_id);
  v_c public.contractors%rowtype;
  v_tax record;
  v_net bigint;
begin
  select * into v_c from public.contractors c
  where c.organisation_id = p_organisation_id and c.id = p_contractor_id and c.archived_at is null;
  if not found then
    raise exception 'That contractor wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if p_gross_kobo is null or p_gross_kobo <= 0 or p_vat_kobo is null or p_vat_kobo < 0
    or p_vat_kobo > p_gross_kobo or p_gross_kobo > 100000000000000 then
    raise exception 'Check the amounts. VAT can''t be more than the amount before VAT.'
      using errcode = '22023';
  end if;
  if p_pay_on is null or p_pay_on < date '2025-01-01' or p_pay_on > current_date + 366 then
    raise exception 'Choose a payment date from 2025 and within a year.' using errcode = '22023';
  end if;
  perform private.contractors_refuse_numbers(p_description);
  select * into v_tax from private.contractor_tax(
    v_c.kind, v_c.resident, v_c.tin, p_service, p_pay_on, p_gross_kobo);
  v_net := p_gross_kobo + p_vat_kobo - v_tax.wht_kobo;
  insert into public.contractor_payments (id, organisation_id, contractor_id, description, service,
    pay_on, gross_kobo, vat_kobo, wht_rate_bps, wht_kobo, net_kobo, payee_name, payee_tin, authority,
    created_by)
  values (p_new_id, p_organisation_id, v_c.id, btrim(p_description), p_service, p_pay_on,
    p_gross_kobo, p_vat_kobo, v_tax.rate_bps, v_tax.wht_kobo, v_net, v_c.name, v_c.tin,
    private.contractor_authority(v_c.kind, v_c.resident, v_c.residence_state), v_uid);
  return jsonb_build_object('id', p_new_id);
end;
$$;

create function private.decide_contractor_payment(
  p_organisation_id uuid, p_payment_id uuid, p_decision text, p_note text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.contractor_payments%rowtype;
  v_c public.contractors%rowtype;
  v_tax record;
  v_uid uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform private.contractors_refuse_lira();
  perform private.contractors_require_on(p_organisation_id);
  if p_decision is null or p_decision not in ('approve', 'reject', 'cancel') then
    raise exception 'Choose approve, reject or cancel.' using errcode = '22023';
  end if;
  select * into v_row from public.contractor_payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id
  for update;
  if not found then
    perform private.contractors_require_preparer(p_organisation_id);
    raise exception 'That payment wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if p_decision = 'cancel' then
    v_uid := private.contractors_require_preparer(p_organisation_id);
    if v_row.status not in ('waiting', 'approved') then
      raise exception 'Only a payment that isn''t in a bank file can be cancelled.'
        using errcode = 'MLPY4';
    end if;
  else
    v_uid := private.require_payroll_approver(p_organisation_id);
    if v_row.status <> 'waiting' then
      raise exception 'This payment has already been decided. Reload the page.' using errcode = 'MLPY4';
    end if;
    if v_uid = v_row.created_by then
      raise exception 'You entered this payment, so someone else must approve or reject it.'
        using errcode = 'MLPY5';
    end if;
    if p_decision = 'approve' then
      -- The contractor must still be as the tax was worked out.
      select * into v_c from public.contractors c where c.id = v_row.contractor_id;
      select * into v_tax from private.contractor_tax(
        v_c.kind, v_c.resident, v_c.tin, v_row.service, v_row.pay_on, v_row.gross_kobo);
      if v_c.archived_at is not null or v_c.name <> v_row.payee_name
        or v_c.tin is distinct from v_row.payee_tin or v_tax.wht_kobo <> v_row.wht_kobo
        or private.contractor_authority(v_c.kind, v_c.resident, v_c.residence_state) <> v_row.authority
      then
        raise exception 'The contractor''s details changed. Cancel this payment and enter it again.'
          using errcode = 'MLPY7';
      end if;
    end if;
  end if;
  perform private.contractors_refuse_numbers(v_note);
  update public.contractor_payments p set
    status = case p_decision when 'approve' then 'approved' when 'reject' then 'rejected'
      else 'cancelled' end,
    decided_by = v_uid, decided_at = now(), decision_note = v_note
  where p.id = v_row.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The bank file
-- ---------------------------------------------------------------------------------------------

-- What a file of these approved payments would hold. An owner or Finance reads it without the sealed
-- numbers; only the secret key (no signed-in user) gets them.
create function private.contractor_file_plan(
  p_organisation_id uuid, p_payment_ids uuid[], p_with_ciphertext boolean
)
returns table (
  payment_id uuid, contractor_name text, description text, net_kobo text, bank_change_id uuid,
  bank_name text, bank_code text, account_name text, account_last4 text, account_number_enc bytea
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    perform private.contractors_refuse_lira();
    perform private.require_payout_maker(p_organisation_id);
    if p_with_ciphertext then
      raise exception 'Account numbers are read only by the server.' using errcode = '42501';
    end if;
  end if;
  perform private.contractors_require_on(p_organisation_id);
  return query
    select p.id, p.payee_name, p.description, p.net_kobo::text, b.id, b.bank_name, b.bank_code,
      b.account_name, b.account_number_last4,
      case when p_with_ciphertext then b.account_number_enc end
    from public.contractor_payments p
    join public.contractors c on c.id = p.contractor_id and c.archived_at is null
    left join public.contractor_bank_changes b
      on b.id = private.contractor_bank_now(p.organisation_id, p.contractor_id)
    where p.organisation_id = p_organisation_id and p.id = any (p_payment_ids)
      and p.status = 'approved'
    order by p.payee_name, p.id;
end;
$$;

create function private.make_contractor_batch(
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
  v_uid uuid := private.require_payout_maker(p_organisation_id);
  v_path text := p_organisation_id::text || '/contractors/' || p_batch_id::text || '.csv';
  v_size text;
  v_given integer;
  v_matched integer;
  v_total bigint;
begin
  perform private.contractors_refuse_lira();
  perform private.contractors_require_on(p_organisation_id);
  if p_batch_id is null or p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Choose between 1 and 500 approved payments.' using errcode = '22023';
  end if;
  select o.metadata ->> 'size' into v_size from storage.objects o
  where o.bucket_id = 'payroll-files' and o.name = v_path;
  if p_file_bytes is null or v_size is null or v_size <> p_file_bytes::text then
    raise exception 'The bank file wasn''t stored. Try again.' using errcode = 'MLBF9';
  end if;
  perform 1 from public.contractor_payments p
  where p.organisation_id = p_organisation_id
    and p.id in (select (i ->> 'payment_id')::uuid from jsonb_array_elements(p_items) i)
  order by p.id
  for update;
  v_given := jsonb_array_length(p_items);
  select count(distinct p.id), coalesce(sum(p.net_kobo), 0) into v_matched, v_total
  from jsonb_array_elements(p_items) i
  join public.contractor_payments p
    on p.organisation_id = p_organisation_id and p.id = (i ->> 'payment_id')::uuid
  where p.status = 'approved' and p.net_kobo::text = i ->> 'net_kobo'
    and exists (select 1 from public.contractors c where c.id = p.contractor_id and c.archived_at is null)
    and private.contractor_bank_now(p_organisation_id, p.contractor_id)
      = (i ->> 'bank_change_id')::uuid;
  if v_matched <> v_given then
    raise exception 'The payments or bank accounts changed while the file was made. Make it again.'
      using errcode = 'MLPY8';
  end if;
  insert into public.contractor_batches (id, organisation_id, bank_format, file_path, file_sha256,
    payment_count, total_net_kobo, made_by)
  values (p_batch_id, p_organisation_id, p_bank_format, v_path, p_file_sha256, v_given, v_total, v_uid);
  update public.contractor_payments p set
    status = 'in_file', batch_id = p_batch_id, bank_change_id = (i ->> 'bank_change_id')::uuid
  from jsonb_array_elements(p_items) i
  where p.organisation_id = p_organisation_id and p.id = (i ->> 'payment_id')::uuid;
  return jsonb_build_object('payments', v_given, 'total_net_kobo', v_total::text);
end;
$$;

create function private.contractor_batch_lock(p_organisation_id uuid, p_batch_id uuid)
returns public.contractor_batches
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.contractor_batches%rowtype;
begin
  perform private.contractors_refuse_lira();
  -- Download, paid and void are as strict as releasing payroll: unconfirmed Finance is refused.
  perform private.require_payroll_approver(p_organisation_id);
  perform private.contractors_require_on(p_organisation_id);
  select * into v_row from public.contractor_batches b
  where b.organisation_id = p_organisation_id and b.id = p_batch_id
  for update;
  if not found then
    raise exception 'That bank file wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;

create function private.contractor_batch_download(
  p_organisation_id uuid, p_batch_id uuid, p_reason text
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.contractor_batches%rowtype := private.contractor_batch_lock(p_organisation_id, p_batch_id);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_row.status = 'voided' then
    raise exception 'That file was voided. Make a new one.' using errcode = 'MLPY4';
  end if;
  if v_row.status = 'paid' and v_reason is null then
    raise exception 'This file is already paid. Say why you need it again; never upload it again.'
      using errcode = 'MLPYC';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'Say why in up to 500 characters.' using errcode = '22023';
  end if;
  perform private.contractors_refuse_numbers(v_reason);
  update public.contractor_batches b set first_downloaded_at = coalesce(b.first_downloaded_at, now())
  where b.id = v_row.id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after,
    reason)
  values (p_organisation_id, auth.uid(), 'contractors.bank_file_downloaded', 'contractor_batches',
    v_row.id, null, jsonb_build_object('payments', v_row.payment_count), v_reason);
  return v_row.file_path;
end;
$$;

create function private.void_contractor_batch(
  p_organisation_id uuid, p_batch_id uuid, p_reason text, p_not_uploaded boolean
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.contractor_batches%rowtype := private.contractor_batch_lock(p_organisation_id, p_batch_id);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_row.status <> 'made' then
    raise exception 'Only a file that isn''t paid or voided can be voided.' using errcode = 'MLPY4';
  end if;
  if v_reason is null then
    raise exception 'Say why you are voiding the file.' using errcode = '22023';
  end if;
  perform private.contractors_refuse_numbers(v_reason);
  if v_row.first_downloaded_at is not null and p_not_uploaded is not true then
    raise exception 'The file was downloaded. Confirm it was not uploaded to the bank.'
      using errcode = 'MLPYA';
  end if;
  update public.contractor_batches b set status = 'voided', voided_by = private.session_uid(),
    voided_at = now(), void_reason = v_reason
  where b.id = v_row.id;
  update public.contractor_payments p set status = 'approved', batch_id = null, bank_change_id = null
  where p.organisation_id = p_organisation_id and p.batch_id = v_row.id and p.status = 'in_file';
  return v_row.file_path;
end;
$$;

create function private.mark_contractor_batch_paid(
  p_organisation_id uuid, p_batch_id uuid, p_paid_on date
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.contractor_batches%rowtype := private.contractor_batch_lock(p_organisation_id, p_batch_id);
begin
  if v_row.status <> 'made' then
    raise exception 'This file is already paid or voided.' using errcode = 'MLPY4';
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
  update public.contractor_batches b set status = 'paid', paid_by = private.session_uid(),
    paid_on = p_paid_on
  where b.id = v_row.id;
  update public.contractor_payments p set status = 'paid', paid_on = p_paid_on
  where p.organisation_id = p_organisation_id and p.batch_id = v_row.id and p.status = 'in_file';
end;
$$;

-- The bank didn't pay one payment of a paid file (a wrong or closed account, say).
create function private.record_contractor_bounce(
  p_organisation_id uuid, p_payment_id uuid, p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_status text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  perform private.contractors_refuse_lira();
  v_uid := private.require_payroll_approver(p_organisation_id);
  perform private.contractors_require_on(p_organisation_id);
  select p.status into v_status from public.contractor_payments p
  where p.organisation_id = p_organisation_id and p.id = p_payment_id
  for update;
  if v_status is null then
    raise exception 'That payment wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if v_status <> 'paid' then
    raise exception 'Only a paid payment can be marked as not paid by the bank.' using errcode = 'MLPY4';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception 'Say what happened, in up to 500 characters.' using errcode = '22023';
  end if;
  perform private.contractors_refuse_numbers(v_reason);
  begin
    insert into public.contractor_payment_bounces (organisation_id, payment_id, reason, recorded_by)
    values (p_organisation_id, p_payment_id, v_reason, v_uid);
  exception when unique_violation then
    raise exception 'This payment is already marked as not paid.' using errcode = 'MLPY4';
  end;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Wrappers (the app calls these as the signed-in user)
-- ---------------------------------------------------------------------------------------------

create function public.set_contractors_enabled(p_organisation_id uuid, p_enabled boolean)
returns jsonb language sql volatile set search_path = ''
as $$ select private.set_contractors_enabled(p_organisation_id, p_enabled) $$;

create function public.save_contractor(
  p_organisation_id uuid, p_contractor_id uuid, p_name text, p_kind text, p_resident boolean,
  p_residence_state text, p_tin text, p_archived boolean
)
returns uuid language sql volatile set search_path = ''
as $$ select private.save_contractor(p_organisation_id, p_contractor_id, p_name, p_kind, p_resident,
  p_residence_state, p_tin, p_archived) $$;

create function public.request_contractor_bank_change(
  p_organisation_id uuid, p_new_id uuid, p_contractor_id uuid, p_bank_code text, p_bank_name text,
  p_account_name text, p_number_enc bytea, p_number_last4 text, p_reason text
)
returns uuid language sql volatile set search_path = ''
as $$ select private.request_contractor_bank_change(p_organisation_id, p_new_id, p_contractor_id,
  p_bank_code, p_bank_name, p_account_name, p_number_enc, p_number_last4, p_reason) $$;

create function public.decide_contractor_bank_change(
  p_organisation_id uuid, p_change_id uuid, p_decision text, p_note text
)
returns void language sql volatile set search_path = ''
as $$ select private.decide_contractor_bank_change(p_organisation_id, p_change_id, p_decision, p_note) $$;

create function public.add_contractor_payment(
  p_organisation_id uuid, p_new_id uuid, p_contractor_id uuid, p_description text, p_service text,
  p_pay_on date, p_gross_kobo bigint, p_vat_kobo bigint
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.add_contractor_payment(p_organisation_id, p_new_id, p_contractor_id,
  p_description, p_service, p_pay_on, p_gross_kobo, p_vat_kobo) $$;

create function public.decide_contractor_payment(
  p_organisation_id uuid, p_payment_id uuid, p_decision text, p_note text
)
returns void language sql volatile set search_path = ''
as $$ select private.decide_contractor_payment(p_organisation_id, p_payment_id, p_decision, p_note) $$;

create function public.contractor_file_plan(
  p_organisation_id uuid, p_payment_ids uuid[], p_with_ciphertext boolean
)
returns table (
  payment_id uuid, contractor_name text, description text, net_kobo text, bank_change_id uuid,
  bank_name text, bank_code text, account_name text, account_last4 text, account_number_enc bytea
)
language sql stable set search_path = ''
as $$ select * from private.contractor_file_plan(p_organisation_id, p_payment_ids, p_with_ciphertext) $$;

create function public.make_contractor_batch(
  p_organisation_id uuid, p_batch_id uuid, p_bank_format text, p_file_sha256 text,
  p_file_bytes integer, p_items jsonb
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.make_contractor_batch(p_organisation_id, p_batch_id, p_bank_format,
  p_file_sha256, p_file_bytes, p_items) $$;

create function public.contractor_batch_download(
  p_organisation_id uuid, p_batch_id uuid, p_reason text default null
)
returns text language sql volatile set search_path = ''
as $$ select private.contractor_batch_download(p_organisation_id, p_batch_id, p_reason) $$;

create function public.record_contractor_bounce(
  p_organisation_id uuid, p_payment_id uuid, p_reason text
)
returns void language sql volatile set search_path = ''
as $$ select private.record_contractor_bounce(p_organisation_id, p_payment_id, p_reason) $$;

create function public.void_contractor_batch(
  p_organisation_id uuid, p_batch_id uuid, p_reason text, p_not_uploaded boolean
)
returns text language sql volatile set search_path = ''
as $$ select private.void_contractor_batch(p_organisation_id, p_batch_id, p_reason, p_not_uploaded) $$;

create function public.mark_contractor_batch_paid(
  p_organisation_id uuid, p_batch_id uuid, p_paid_on date
)
returns void language sql volatile set search_path = ''
as $$ select private.mark_contractor_batch_paid(p_organisation_id, p_batch_id, p_paid_on) $$;

do $grants$
declare
  f regprocedure;
  v_name text;
begin
  for f, v_name in
    select p.oid::regprocedure, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname in ('contractors_refuse_lira',
      'contractors_require_on', 'contractors_require_preparer', 'set_contractors_enabled',
      'save_contractor', 'request_contractor_bank_change', 'decide_contractor_bank_change',
      'contractor_bank_now', 'contractor_tax', 'contractor_authority', 'add_contractor_payment',
      'decide_contractor_payment', 'contractor_file_plan', 'make_contractor_batch',
      'contractor_batch_lock', 'contractor_batch_download', 'void_contractor_batch',
      'mark_contractor_batch_paid', 'record_contractor_bounce', 'contractors_refuse_numbers')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
    if v_name not in ('contractors_refuse_lira', 'contractors_require_on', 'contractors_require_preparer',
      'contractor_bank_now', 'contractor_tax', 'contractor_authority', 'contractor_batch_lock',
      'contractors_refuse_numbers') then
      execute format('grant execute on function %s to authenticated', f);
    end if;
    if v_name = 'contractor_file_plan' then
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end;
$grants$;

-- ---------------------------------------------------------------------------------------------
-- Change history (2.6b)
-- ---------------------------------------------------------------------------------------------

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind) values
  ('part', 'contractors', '{payroll}', false, true, 'payroll'),
  ('part', 'contractor_bank_changes', '{payroll}', false, true, 'payroll'),
  ('part', 'contractor_payments', '{payroll}', false, true, 'payroll'),
  ('part', 'contractor_batches', '{payroll}', false, true, 'payroll'),
  ('part', 'contractor_payment_bounces', '{payroll}', false, true, 'payroll'),
  ('action', 'contractors.bank_file_downloaded', '{payroll}', false, true, 'files'),
  ('action', 'contractors.certificate_downloaded', '{payroll}', false, true, 'files'),
  ('action', 'contractors.wht_schedule_downloaded', '{payroll}', false, true, 'files');

insert into private.audit_database_events (name) values ('contractors.bank_file_downloaded');
insert into private.audit_app_events (name) values
  ('contractors.certificate_downloaded'), ('contractors.wht_schedule_downloaded');

-- The daily bank-file sweep (5.4, 5.7) also removes contractor files nobody needs.
create or replace function private.payroll_files_due(p_organisation_id uuid, p_limit integer)
returns table (organisation_id uuid, path text, reason text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
begin
  if auth.uid() is not null or coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only the server sweeps bank files.' using errcode = '42501';
  end if;
  return query
  select d.org, d.name, d.why
  from (
    select split_part(o.name, '/', 1)::uuid as org, o.name, o.created_at,
      case when b.id is null then 'orphan' else 'voided' end as why
    from storage.objects o
    left join public.payout_batches b on b.file_path = o.name
    where o.bucket_id = 'payroll-files'
      and o.name ~ ('^' || v_uuid || '/' || v_uuid || '/' || v_uuid || '\.csv$')
      and (p_organisation_id is null or split_part(o.name, '/', 1) = p_organisation_id::text)
      and (
        (b.id is null and o.created_at < now() - interval '15 minutes')
        or (b.status = 'voided' and b.voided_at < now() - interval '7 days')
      )
    union all
    select split_part(o.name, '/', 1)::uuid, o.name, o.created_at,
      case when s.id is null then 'orphan' else 'voided' end
    from storage.objects o
    left join public.payout_supplements s on s.file_path = o.name
    where o.bucket_id = 'payroll-files'
      and o.name ~ ('^' || v_uuid || '/' || v_uuid || '/supplementary/' || v_uuid || '\.csv$')
      and (p_organisation_id is null or split_part(o.name, '/', 1) = p_organisation_id::text)
      and (
        (s.id is null and o.created_at < now() - interval '15 minutes')
        or (s.status = 'voided' and s.voided_at < now() - interval '7 days')
      )
    union all
    -- Slice 3.10: contractor bank files, {organisation_id}/contractors/{batch_id}.csv.
    select split_part(o.name, '/', 1)::uuid, o.name, o.created_at,
      case when c.id is null then 'orphan' else 'voided' end
    from storage.objects o
    left join public.contractor_batches c on c.file_path = o.name
    where o.bucket_id = 'payroll-files'
      and o.name ~ ('^' || v_uuid || '/contractors/' || v_uuid || '\.csv$')
      and (p_organisation_id is null or split_part(o.name, '/', 1) = p_organisation_id::text)
      and (
        (c.id is null and o.created_at < now() - interval '15 minutes')
        or (c.status = 'voided' and c.voided_at < now() - interval '7 days')
      )
  ) d
  order by d.created_at
  limit greatest(1, least(coalesce(p_limit, 500), 1000));
end;
$$;
