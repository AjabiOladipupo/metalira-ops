-- Slice 6.3c: uploading the list of suppliers still to be paid (docs/PHASE_12_WAVE_6.md "What 6.3c
-- built"). The server reads the file and keeps none of it. What the person confirms is written here
-- in one transaction, through the same functions as a supplier, an account and a bill typed on
-- screen, so their checks, roles, tax and second approver are the same. No new codes.

set local lock_timeout = '5s';

-- Which column title holds what, per company, so it is matched once.
create table private.supplier_upload_columns (
  organisation_id uuid primary key references public.organisations (id),
  columns jsonb not null check (jsonb_typeof(columns) = 'object'),
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
alter table private.supplier_upload_columns enable row level security;
revoke all on table private.supplier_upload_columns from public, anon, authenticated, service_role;

create function private.supplier_upload_columns(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.bills_require_user(p_organisation_id);
  return (select c.columns from private.supplier_upload_columns c
    where c.organisation_id = p_organisation_id);
end;
$$;

-- p_rows: up to 500 of {row, billId, supplierId, newSupplier?, account?, invoiceNumber, invoiceDate,
-- dueDate, amountKobo, vatKobo, category, taxKobo?, taxReason?, description?, requestId?}. All or
-- nothing: a refusal names the file's row and nothing is kept.
create function private.add_supplier_upload(p_organisation_id uuid, p_columns jsonb, p_rows jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.bills_require_user(p_organisation_id);
  v_row jsonb;
  v_new jsonb;
  v_account jsonb;
  v_line text;
  v_bills integer := 0;
  v_suppliers integer := 0;
  v_accounts integer := 0;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array'
    or jsonb_array_length(p_rows) not between 1 and 500 then
    raise exception 'Choose between 1 and 500 rows.' using errcode = 'MLBI2';
  end if;
  begin
    for v_row in select e.value from jsonb_array_elements(p_rows) e loop
      v_line := v_row ->> 'row';
      v_new := v_row -> 'newSupplier';
      v_account := v_row -> 'account';
      -- One new supplier may have several rows.
      if v_new is not null and not exists (select 1 from public.contractors c
        where c.id = (v_row ->> 'supplierId')::uuid and c.organisation_id = p_organisation_id
          and c.created_at = now()) then
        perform private.add_supplier(p_organisation_id, (v_row ->> 'supplierId')::uuid,
          v_new ->> 'name', v_new ->> 'kind', (v_new ->> 'resident')::boolean,
          v_new ->> 'state', v_new ->> 'tin');
        v_suppliers := v_suppliers + 1;
      end if;
      -- A request only: a second person approves it, and it is paid 72 hours later (3.10).
      if v_account is not null then
        perform private.request_contractor_bank_change(p_organisation_id,
          (v_account ->> 'changeId')::uuid, (v_row ->> 'supplierId')::uuid,
          v_account ->> 'bankCode', v_account ->> 'bankName', v_account ->> 'accountName',
          (v_account ->> 'numberEnc')::bytea, v_account ->> 'last4', 'From an uploaded supplier list');
        v_accounts := v_accounts + 1;
      end if;
      perform private.add_supplier_bill(p_organisation_id, (v_row ->> 'billId')::uuid,
        (v_row ->> 'supplierId')::uuid, v_row ->> 'invoiceNumber',
        (v_row ->> 'invoiceDate')::date, (v_row ->> 'dueDate')::date,
        (v_row ->> 'amountKobo')::bigint, (v_row ->> 'vatKobo')::bigint, v_row ->> 'category',
        (v_row ->> 'taxKobo')::bigint, v_row ->> 'taxReason', null::boolean,
        v_row ->> 'description', null::uuid, (v_row ->> 'requestId')::uuid);
      v_bills := v_bills + 1;
    end loop;
  exception when others then
    raise exception 'Row %: %', v_line, sqlerrm using errcode = sqlstate;
  end;

  -- Column titles only; a title holding a long number is data, not a title.
  insert into private.supplier_upload_columns (organisation_id, columns, updated_by)
  select p_organisation_id, coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb), v_uid
  from jsonb_each_text(coalesce(p_columns, '{}'::jsonb)) e
  where e.key in ('supplier', 'amount', 'invoiceNumber', 'invoiceDate', 'dueDate', 'vat', 'bankName',
      'accountNumber', 'accountName', 'work', 'tin', 'description')
    and char_length(e.value) between 1 and 80 and not private.has_personal_number(e.value)
  on conflict (organisation_id) do update
    set columns = excluded.columns, updated_by = excluded.updated_by, updated_at = now();

  return jsonb_build_object('bills', v_bills, 'suppliers', v_suppliers, 'accounts', v_accounts);
end;
$$;

create function public.supplier_upload_columns(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.supplier_upload_columns(p_organisation_id) $$;

create function public.add_supplier_upload(p_organisation_id uuid, p_columns jsonb, p_rows jsonb)
returns jsonb language sql volatile set search_path = '' set statement_timeout = '30s'
as $$ select private.add_supplier_upload(p_organisation_id, p_columns, p_rows) $$;

do $grants$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public')
      and p.proname in ('supplier_upload_columns', 'add_supplier_upload')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
end;
$grants$;

insert into private.audit_rules (scope, name, areas, admin_reads, kind) values
  ('action', 'supplier_bills.list_uploaded', '{costs}', false, 'costs');
insert into private.audit_app_events (name) values ('supplier_bills.list_uploaded');
