-- Slice 3.6: named allowances (docs/PHASE_12_WAVE_3.md "3.6 Named allowances").
--
-- A company names extra monthly pay items ("Night allowance") and puts an amount of each on a person's
-- pay version, so amounts are dated like the rest of pay (rule 3). A company that names none gets the
-- same pay-run inputs, payslips and screens as before: the inputs gain an 'items' key only on a pay
-- version that has some.
--
-- Treatment (docs/RULES_NIGERIA.md, accountant 24 Dec 2026): taxable, counts for NSITF; pensionable
-- only when the company ticks it (the contract says so); NHF is on basic only. Everything else is as
-- "Other allowances".
--
-- Refusals: MLPI0 through Lira; MLPI1 a bad or reserved name; MLPI2 the name is in use; MLPI3 the
-- allowance is retired or not the company's; MLPI4 only monthly pay has allowances; MLPI5 the record
-- is kept as written; MLPI6 too many.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.pay_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  -- Printed on payslips as written. No commas: an earning line's label ends ", <name>".
  name text not null constraint pay_items_name check (
    name = btrim(name) and char_length(name) between 2 and 40 and name !~ '[,<>\x01-\x1f\x7f-\x9f]'
  ),
  -- Part of pensionable pay, because the contract says so. Fixed when the allowance is made.
  pensionable boolean not null default false,
  retired_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default clock_timestamp(),
  constraint pay_items_organisation_id_id_key unique (organisation_id, id)
);
create unique index pay_items_name_key on public.pay_items (organisation_id, lower(name))
  where retired_at is null;
comment on table public.pay_items is
  'Named allowances a company pays (slice 3.6). Written only by add_pay_item and set_pay_item_retired; name and pensionable never change.';

create table public.pay_rate_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  pay_rate_id uuid not null references public.pay_rates (id) on delete cascade,
  pay_item_id uuid not null,
  amount_kobo bigint not null
    constraint pay_rate_items_amount check (amount_kobo between 1 and 1000000000000000),
  currency text not null default 'NGN' constraint pay_rate_items_currency check (currency = 'NGN'),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default clock_timestamp(),
  constraint pay_rate_items_once unique (pay_rate_id, pay_item_id),
  constraint pay_rate_items_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint pay_rate_items_item_fkey foreign key (organisation_id, pay_item_id)
    references public.pay_items (organisation_id, id)
);
create index pay_rate_items_worker_idx on public.pay_rate_items (organisation_id, worker_id);
create index pay_rate_items_item_idx on public.pay_rate_items (organisation_id, pay_item_id);
comment on table public.pay_rate_items is
  'The named allowances on a pay version (slice 3.6), written with the version by add_pay_rate and never changed. Kobo a month.';

create function private.pay_items_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and tg_table_name = 'pay_items' then
    if (to_jsonb(new) - 'retired_at') = (to_jsonb(old) - 'retired_at') then
      return new;
    end if;
  end if;
  raise exception 'An allowance is kept as it was written. Retire it and add another, or save a new pay rate.'
    using errcode = 'MLPI5';
end;
$$;
revoke all on function private.pay_items_guard() from public, anon, authenticated, service_role;

-- A pay version that carries allowances stays monthly pay.
create function private.pay_rates_keep_items()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.pay_type <> 'monthly'
    and exists (select 1 from public.pay_rate_items i where i.pay_rate_id = new.id) then
    raise exception 'Only monthly pay has named allowances.' using errcode = 'MLPI4';
  end if;
  return new;
end;
$$;
revoke all on function private.pay_rates_keep_items() from public, anon, authenticated, service_role;
create trigger pay_rates_keep_items before update of pay_type on public.pay_rates
  for each row execute function private.pay_rates_keep_items();
alter table public.pay_rates enable always trigger pay_rates_keep_items;

create trigger pay_items_guard before update on public.pay_items
  for each row execute function private.pay_items_guard();
create trigger pay_rate_items_guard before update on public.pay_rate_items
  for each row execute function private.pay_items_guard();

do $guards$
declare
  t text;
begin
  foreach t in array array['pay_items', 'pay_rate_items'] loop
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute format('create trigger %I after insert or update on public.%I
      for each row execute function private.audit_row_change()', t || '_audit', t);
    execute format('create trigger %I after delete on public.%I
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.audit_row_change()', t || '_audit_del', t);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I
      referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company())
      execute function private.area_write_guard()', t || '_area_del', t);
    execute format('alter table public.%I enable always trigger %I', t, t || '_guard');
    execute format('alter table public.%I enable always trigger %I', t, t || '_no_truncate');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_ins');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_upd');
    execute format('alter table public.%I enable always trigger %I', t, t || '_area_del');
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_all_area_org_ids(array[''people'', ''payroll''])))',
      t || '_area', t);
  end loop;
end;
$guards$;

-- Names: whoever sets or reads pay. Amounts: exactly who reads pay rates, and a worker their own.
create policy pay_items_select on public.pay_items for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr', 'finance'])));
create policy pay_rate_items_select on public.pay_rate_items for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr', 'finance']))
    or worker_id in (select private.my_worker_ids())
  );

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('pay_items', '{people,payroll}', '{payroll}', null, false, null),
  ('pay_rate_items', '{people,payroll}', '{people}', 'worker_id', false, null);

-- Amounts are pay: an admin doesn't read them in the audit log, as with pay rates.
do $$
declare
  v_was text;
  v_from constant text := $q$'pay_rates'::text, $q$;
  v_to constant text := $q$'pay_rates'::text, 'pay_rate_items'::text, $q$;
begin
  select pg_get_expr(p.polqual, p.polrelid) into v_was from pg_policy p
  where p.polrelid = 'public.audit_log'::regclass and p.polname = 'audit_log_select';
  if v_was is null or (length(v_was) - length(replace(v_was, v_from, ''))) <> length(v_from) then
    raise exception 'Expected the policy audit_log_select';
  end if;
  execute format('alter policy audit_log_select on public.audit_log using (%s)',
    replace(v_was, v_from, v_to));
end;
$$;

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind) values
  ('part', 'pay_items', '{payroll}', false, false, 'payroll'),
  ('part', 'pay_rate_items', '{payroll}', false, false, 'payroll');

-- ---------------------------------------------------------------------------------------------
-- 2. The company's list
-- ---------------------------------------------------------------------------------------------

create function private.require_pay_item_writer(p_organisation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card() then
    raise exception 'Allowances are set on screen, not through Lira.' using errcode = 'MLPI0';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr']) then
    raise exception 'Only an owner, super admin or HR can change the allowance list.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  perform pg_advisory_xact_lock(hashtextextended('pay_items:' || p_organisation_id::text, 0));
end;
$$;
revoke all on function private.require_pay_item_writer(uuid) from public, anon, authenticated, service_role;

create function private.add_pay_item(p_organisation_id uuid, p_name text, p_pensionable boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- As a custom role's name (CR.3 review): NFKC first, so full-width letters and compatibility
  -- spaces read as plain ones, before the reserved and taken names are compared.
  v_name text := btrim(regexp_replace(
    normalize(coalesce(p_name, ''), NFKC),
    '[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+', ' ', 'g'));
  v_id uuid;
begin
  perform private.require_pay_item_writer(p_organisation_id);
  -- The engine's own words: a second "Basic" on a payslip would read as the first.
  if char_length(v_name) not between 2 and 40 or v_name ~ '[,<>\x01-\x1f\x7f-\x9f]'
    -- Invisible characters (category Cf), as custom_role_clean_name refuses them.
    or v_name ~ '[\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]'
    or lower(v_name) in ('basic', 'housing', 'transport', 'other allowances', 'daily pay',
      'hourly pay', 'overtime', 'off-day work', 'public holiday work', 'expenses repaid') then
    raise exception 'Give the allowance its own name of 2 to 40 characters, without commas.'
      using errcode = 'MLPI1';
  end if;
  if exists (
    select 1 from public.pay_items i
    where i.organisation_id = p_organisation_id and i.retired_at is null and lower(i.name) = lower(v_name)
  ) then
    raise exception 'An allowance with that name is already on the list.' using errcode = 'MLPI2';
  end if;
  if (select count(*) from public.pay_items i
      where i.organisation_id = p_organisation_id and i.retired_at is null) >= 12 then
    raise exception 'A company has at most 12 allowances in use. Retire one first.'
      using errcode = 'MLPI6';
  end if;
  insert into public.pay_items (organisation_id, name, pensionable)
  values (p_organisation_id, v_name, coalesce(p_pensionable, false))
  returning id into v_id;
  return v_id;
end;
$$;

create function private.set_pay_item_retired(p_organisation_id uuid, p_item_id uuid, p_retired boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.pay_items;
begin
  perform private.require_pay_item_writer(p_organisation_id);
  select * into r from public.pay_items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id for update;
  if not found then
    raise exception 'That allowance wasn''t found.' using errcode = 'P0002';
  end if;
  if not coalesce(p_retired, true) and r.retired_at is not null then
    if exists (
      select 1 from public.pay_items i
      where i.organisation_id = p_organisation_id and i.retired_at is null
        and lower(i.name) = lower(r.name)
    ) then
      raise exception 'An allowance with that name is already on the list.' using errcode = 'MLPI2';
    end if;
    if (select count(*) from public.pay_items i
        where i.organisation_id = p_organisation_id and i.retired_at is null) >= 12 then
      raise exception 'A company has at most 12 allowances in use. Retire one first.'
        using errcode = 'MLPI6';
    end if;
  end if;
  update public.pay_items i
  set retired_at = case when coalesce(p_retired, true) then coalesce(i.retired_at, clock_timestamp()) end
  where i.id = r.id;
end;
$$;

-- The allowances of the pay version add_pay_rate has just inserted, in the same transaction.
create function private.add_pay_rate_items(p_pay_rate_id uuid, p_items jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.pay_rates;
  e record;
begin
  if p_items is null or jsonb_typeof(p_items) = 'null' then
    return;
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 12 then
    raise exception 'Check the allowances.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) = 0 then
    return;
  end if;
  select * into r from public.pay_rates p where p.id = p_pay_rate_id;
  -- Who may write a pay rate (pay_rates_insert), asked here too: this function runs as its owner.
  if found and not private.has_role(r.organisation_id, array['owner', 'hr']) then
    raise exception 'Your role can''t change pay.' using errcode = '42501';
  end if;
  -- Only the version this very transaction wrote (stamped after it began): an old one never gains
  -- an allowance.
  if not found or r.created_at < transaction_timestamp() or r.created_by is distinct from auth.uid() then
    raise exception 'Allowances are saved with a new pay rate.' using errcode = '42501';
  end if;
  if private.from_lira_card() then
    raise exception 'Allowances are set on screen, not through Lira.' using errcode = 'MLPI0';
  end if;
  if r.pay_type <> 'monthly' then
    raise exception 'Only monthly pay has named allowances.' using errcode = 'MLPI4';
  end if;
  -- One at a time with retiring one.
  perform pg_advisory_xact_lock(hashtextextended('pay_items:' || r.organisation_id::text, 0));
  for e in select * from jsonb_to_recordset(p_items) as x (pay_item_id uuid, amount_kobo text) loop
    if not exists (
      select 1 from public.pay_items i
      where i.organisation_id = r.organisation_id and i.id = e.pay_item_id and i.retired_at is null
    ) then
      raise exception 'That allowance isn''t in use. Reload the page.' using errcode = 'MLPI3';
    end if;
    if e.amount_kobo is null or e.amount_kobo !~ '^[0-9]{1,16}$' or e.amount_kobo::bigint = 0 then
      raise exception 'Check the allowances.' using errcode = '22023';
    end if;
    insert into public.pay_rate_items (organisation_id, worker_id, pay_rate_id, pay_item_id, amount_kobo)
    values (r.organisation_id, r.worker_id, r.id, e.pay_item_id, e.amount_kobo::bigint);
  end loop;
end;
$$;

create function public.add_pay_item(p_organisation_id uuid, p_name text, p_pensionable boolean)
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.add_pay_item(p_organisation_id, p_name, p_pensionable) $$;

create function public.set_pay_item_retired(p_organisation_id uuid, p_item_id uuid, p_retired boolean)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.set_pay_item_retired(p_organisation_id, p_item_id, p_retired) $$;

do $grants$
declare
  f text;
begin
  foreach f in array array[
    'private.add_pay_item(uuid, text, boolean)', 'private.set_pay_item_retired(uuid, uuid, boolean)',
    'private.add_pay_rate_items(uuid, jsonb)', 'public.add_pay_item(uuid, text, boolean)',
    'public.set_pay_item_retired(uuid, uuid, boolean)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end;
$grants$;

-- ---------------------------------------------------------------------------------------------
-- 3. Payslip lines, and the functions already in force (patched where they stand)
-- ---------------------------------------------------------------------------------------------

alter table public.payslip_lines drop constraint payslip_lines_code_value;
alter table public.payslip_lines add constraint payslip_lines_code_value check (code in (
  'basic', 'housing', 'transport', 'other_allowances', 'daily_pay', 'hourly_pay', 'overtime',
  'off_day', 'public_holiday', 'leave_deduction', 'adjustment_earning', 'arrears', 'paye',
  'pension_employee', 'nhf', 'deduction', 'carried_deduction', 'pension_employer', 'nsitf', 'itf',
  'leave_refund', 'leave_arrears', 'clawback', 'expense_repaid', 'named_allowance'
));

create function private.patch_once(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> 1 then
    raise exception '%: expected this exactly once: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

do $patch$
begin
  -- A pay version's allowances are written with it (3.6).
  perform private.patch_once('public.add_pay_rate(uuid, uuid, jsonb)'::regprocedure,
    $l$  returning id into v_id;
$l$,
    $l$  returning id into v_id;

  perform private.add_pay_rate_items(v_id, p_rate -> 'items'); -- 3.6
$l$);
  -- The run reads them with the version. Only a version that has some gets the key.
  perform private.patch_once('private.payroll_run_inputs(uuid, date, uuid[], uuid)'::regprocedure,
    $l$'effective_to', r.effective_to
              ) order by r.effective_from, r.id$l$,
    $l$'effective_to', r.effective_to
              ) || coalesce(( -- 3.6
                select jsonb_build_object('items', jsonb_agg(
                  jsonb_build_object('id', i.pay_item_id, 'name', p.name,
                    'amount_kobo', i.amount_kobo::text, 'pensionable', p.pensionable)
                  order by lower(p.name), i.pay_item_id))
                from public.pay_rate_items i
                join public.pay_items p on p.organisation_id = i.organisation_id and p.id = i.pay_item_id
                where i.pay_rate_id = r.id
                having count(*) > 0
              ), '{}'::jsonb) order by r.effective_from, r.id$l$);
  -- A salary letter's monthly pay counts them.
  perform private.patch_once('private.letter_details'::regproc::regprocedure,
    $l$p.other_allowances_kobo, p.currency) || ' a month'$l$,
    $l$p.other_allowances_kobo + coalesce((select sum(i.amount_kobo) from public.pay_rate_items i where i.pay_rate_id = p.id), 0)::bigint, p.currency) || ' a month'$l$);
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);
