-- Slice 3.8: health plan register and pension file layouts (docs/PHASE_12_WAVE_3.md "What 3.8 built").
--
-- Health plans: a list of who is on which HMO plan. Enrolment stays with the insurer. Plan and provider
-- names, a member number and dates only: no medical information. Off until the company switches it on.
-- Owner, super admin and HR only. The member number is sealed by the server (`_enc`) and left out of the
-- audit log.
--
-- Pension files: a company may choose and order the columns of its pension schedule for one pension fund
-- administrator. With no layout saved, the file is made exactly as before. No administrator's layout is
-- built in. Nothing here reads or changes pay.

alter table public.organisations add column health_plans_enabled boolean not null default false;

create table public.hmo_plans (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  provider_name text not null constraint hmo_plans_provider_text check (
    provider_name = btrim(provider_name) and char_length(provider_name) between 1 and 100
    and provider_name !~ '[\x01-\x1f\x7f-\x9f<>]'),
  plan_name text not null constraint hmo_plans_name_text check (
    plan_name = btrim(plan_name) and char_length(plan_name) between 1 and 100
    and plan_name !~ '[\x01-\x1f\x7f-\x9f<>]'),
  retired_at timestamptz,
  created_at timestamptz not null default now(),
  constraint hmo_plans_company_key unique (organisation_id, id)
);
create unique index hmo_plans_name_once on public.hmo_plans
  (organisation_id, lower(provider_name), lower(plan_name)) where retired_at is null;

create table public.worker_hmo_enrolments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  plan_id uuid not null,
  member_number_enc bytea,
  member_number_last4 text constraint worker_hmo_enrolments_last4 check (
    member_number_last4 ~ '^[A-Z0-9]{4}$'),
  starts_on date not null,
  ends_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_hmo_enrolments_dates check (
    starts_on between date '1990-01-01' and date '2100-12-31'
    and (ends_on is null or (ends_on >= starts_on and ends_on <= date '2100-12-31'))),
  -- A tail is kept only for a number of 8 letters and digits or more, so it never shows most of one.
  constraint worker_hmo_enrolments_number check (
    member_number_last4 is null or member_number_enc is not null),
  foreign key (organisation_id, worker_id) references public.workers (organisation_id, id),
  foreign key (organisation_id, plan_id) references public.hmo_plans (organisation_id, id)
);
create index worker_hmo_enrolments_worker on public.worker_hmo_enrolments (organisation_id, worker_id);
create index worker_hmo_enrolments_plan on public.worker_hmo_enrolments (organisation_id, plan_id);

create table public.pension_file_layouts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  pfa_key text not null constraint pension_file_layouts_key check (char_length(pfa_key) between 1 and 200),
  pfa_name text not null constraint pension_file_layouts_name check (
    pfa_name = btrim(pfa_name) and char_length(pfa_name) between 1 and 200
    and pfa_name !~ '[\x01-\x1f\x7f-\x9f<>]'),
  -- The columns, in the file's order. The list matches src/lib/payroll/pension-layout.ts.
  columns text[] not null constraint pension_file_layouts_columns check (
    cardinality(columns) between 1 and 14
    and columns <@ array['staff_id', 'name', 'first_name', 'last_name', 'rsa_pin', 'pfa_name', 'month',
      'gross', 'basic', 'housing', 'transport', 'employee', 'employer', 'total']::text[]),
  totals_row boolean not null,
  updated_at timestamptz not null default now(),
  constraint pension_file_layouts_once unique (organisation_id, pfa_key)
);

comment on table public.hmo_plans is
  'Slice 3.8: the HMO plans a company has people on. Names only; no medical information. Retired, never deleted.';
comment on table public.worker_hmo_enrolments is
  'Slice 3.8: who is on which HMO plan and when. Member number sealed by the server. No medical information.';
comment on table public.pension_file_layouts is
  'Slice 3.8: a company''s own column order for one PFA''s pension schedule. None saved: the standard file.';

-- ---------------------------------------------------------------------------------------------
-- Access: read by the roles below under RLS; written only by the functions further down, which check
-- the role and the area themselves (no signed-in member may write the tables).
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('hmo_plans', '{people}', null, null, false, null),
  ('worker_hmo_enrolments', '{people}', null, null, false, null),
  ('pension_file_layouts', '{payroll}', null, null, false, null);

-- As private.audit_row_change, but no part of the member number, sealed or not, reaches the log.
create function private.audit_health_enrolment()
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
  if tg_op = 'UPDATE' and (v_old - 'updated_at') = (v_new - 'updated_at') then
    return null;
  end if;
  v_row := coalesce(v_new, v_old);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    (v_row ->> 'organisation_id')::uuid, auth.uid(), tg_table_name || '.' || lower(tg_op),
    tg_table_name, (v_row ->> 'id')::uuid,
    private.audit_redact(v_old - 'member_number_enc' - 'member_number_last4'),
    private.audit_redact(v_new - 'member_number_enc' - 'member_number_last4')
  );
  return null;
end;
$$;

revoke all on function private.audit_health_enrolment() from public, anon, authenticated, service_role;

do $guards$
declare
  t record;
begin
  for t in
    select * from (values
      ('hmo_plans', 'people', 'array[''owner'', ''super_admin'', ''hr'']', 'audit_row_change'),
      ('worker_hmo_enrolments', 'people', 'array[''owner'', ''super_admin'', ''hr'']',
        'audit_health_enrolment'),
      ('pension_file_layouts', 'payroll', 'array[''owner'', ''super_admin'', ''hr'', ''finance'']',
        'audit_row_change')
    ) as v (name, area, roles, audit)
  loop
    execute format('alter table public.%I enable row level security', t.name);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t.name);
    execute format('grant select on table public.%I to authenticated, service_role', t.name);
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(%s)))', t.name || '_select', t.name, t.roles);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_all_area_org_ids(array[%L])))',
      t.name || '_area', t.name, t.area);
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

-- ---------------------------------------------------------------------------------------------
-- Health plans
-- ---------------------------------------------------------------------------------------------

create function private.hmo_require(p_organisation_id uuid, p_must_be_on boolean)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira can''t change the health plan register. Do it on screen.' using errcode = 'MLHP0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr']) then
    raise exception 'Only an owner, a super admin or HR keeps the health plan register.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'people');
  if p_must_be_on and not exists (
    select 1 from public.organisations o where o.id = p_organisation_id and o.health_plans_enabled
  ) then
    raise exception 'The health plan register is switched off.' using errcode = 'MLHP1';
  end if;
end;
$$;

create function private.set_health_plans_enabled(p_organisation_id uuid, p_enabled boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.hmo_require(p_organisation_id, false);
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_enabled is null then
    raise exception 'Choose on or off.' using errcode = '22023';
  end if;
  update public.organisations o set health_plans_enabled = p_enabled
  where o.id = p_organisation_id and o.health_plans_enabled is distinct from p_enabled;
  return jsonb_build_object('changed', found);
end;
$$;

create function private.save_hmo_plan(
  p_organisation_id uuid, p_plan_id uuid, p_provider_name text, p_plan_name text, p_retired boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_plan_id;
begin
  perform private.hmo_require(p_organisation_id, true);
  begin
    if p_plan_id is null then
      insert into public.hmo_plans (organisation_id, provider_name, plan_name)
      values (p_organisation_id, btrim(p_provider_name), btrim(p_plan_name))
      returning id into v_id;
    else
      update public.hmo_plans p set
        provider_name = btrim(p_provider_name),
        plan_name = btrim(p_plan_name),
        retired_at = case when p_retired then coalesce(p.retired_at, now()) end
      where p.organisation_id = p_organisation_id and p.id = p_plan_id;
      if not found then
        raise exception 'That plan wasn''t found. Reload the page.' using errcode = 'P0002';
      end if;
    end if;
  exception when unique_violation then
    raise exception 'That provider and plan are already on the list.' using errcode = 'MLHP2';
  end;
  return v_id;
end;
$$;

-- Adds or changes one person's time on one plan. On a change the person stays the same, and a null
-- number with p_keep_number keeps the one on file.
create function private.save_hmo_enrolment(
  p_organisation_id uuid, p_enrolment_id uuid, p_new_id uuid, p_worker_id uuid, p_plan_id uuid,
  p_number_enc bytea, p_number_last4 text, p_keep_number boolean, p_starts_on date, p_ends_on date
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old public.worker_hmo_enrolments%rowtype;
  v_worker uuid := p_worker_id;
  v_id uuid := coalesce(p_enrolment_id, p_new_id);
begin
  perform private.hmo_require(p_organisation_id, true);
  -- AES-256-GCM as src/server/crypto/pii.ts writes it (L2.16's check): version 1, then 30 to 69 bytes
  -- for a number of 1 to 40 characters. A tail needs a sealed number of at least 8.
  if (p_number_enc is not null and (
      case when octet_length(p_number_enc) between 30 and 69
        then get_byte(p_number_enc, 0) <> 1 else true end))
    or (p_number_last4 is not null and (p_number_enc is null or octet_length(p_number_enc) < 37
      or p_number_last4 !~ '^[A-Z0-9]{4}$')) then
    raise exception 'That member number can''t be saved. Enter it again.' using errcode = '22023';
  end if;
  if p_starts_on is null or (p_ends_on is not null and p_ends_on < p_starts_on) then
    raise exception 'The end date can''t be before the start date.' using errcode = 'MLHP3';
  end if;
  if p_enrolment_id is not null then
    select * into v_old from public.worker_hmo_enrolments e
    where e.organisation_id = p_organisation_id and e.id = p_enrolment_id;
    if not found then
      raise exception 'That entry wasn''t found. Reload the page.' using errcode = 'P0002';
    end if;
    v_worker := v_old.worker_id;
  elsif not exists (
    select 1 from public.workers w where w.organisation_id = p_organisation_id and w.id = v_worker
  ) then
    raise exception 'That person wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.hmo_plans p
    where p.organisation_id = p_organisation_id and p.id = p_plan_id
      and (p.retired_at is null or p.id = v_old.plan_id)
  ) then
    raise exception 'That plan is no longer offered. Choose another.' using errcode = 'MLHP4';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hmo_enrolment:' || v_worker::text, 0));
  if exists (
    select 1 from public.worker_hmo_enrolments e
    where e.organisation_id = p_organisation_id and e.worker_id = v_worker and e.plan_id = p_plan_id
      and e.id is distinct from p_enrolment_id
      and daterange(e.starts_on, e.ends_on, '[]') && daterange(p_starts_on, p_ends_on, '[]')
  ) then
    raise exception 'This person is already on that plan for some of those dates.'
      using errcode = 'MLHP5';
  end if;

  if p_enrolment_id is null then
    insert into public.worker_hmo_enrolments
      (id, organisation_id, worker_id, plan_id, member_number_enc, member_number_last4, starts_on, ends_on)
    values (v_id, p_organisation_id, v_worker, p_plan_id, p_number_enc, p_number_last4, p_starts_on,
      p_ends_on);
  else
    update public.worker_hmo_enrolments e set
      plan_id = p_plan_id,
      member_number_enc = case when p_keep_number then e.member_number_enc else p_number_enc end,
      member_number_last4 = case when p_keep_number then e.member_number_last4 else p_number_last4 end,
      starts_on = p_starts_on,
      ends_on = p_ends_on,
      updated_at = now()
    where e.organisation_id = p_organisation_id and e.id = p_enrolment_id;
  end if;
  return v_id;
end;
$$;

-- For an entry made by mistake. Someone who leaves a plan gets an end date instead.
create function private.remove_hmo_enrolment(p_organisation_id uuid, p_enrolment_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.hmo_require(p_organisation_id, true);
  delete from public.worker_hmo_enrolments e
  where e.organisation_id = p_organisation_id and e.id = p_enrolment_id;
  if not found then
    raise exception 'That entry wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Pension file layouts
-- ---------------------------------------------------------------------------------------------

create function private.pension_layout_require(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira can''t change a pension file''s columns. Do it on screen.' using errcode = 'MLPF0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr', 'finance']) then
    raise exception 'Only an owner, HR or Finance sets a pension file''s columns.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
end;
$$;

-- Null columns: back to the standard file.
create function private.save_pension_file_layout(
  p_organisation_id uuid, p_pfa_name text, p_columns text[], p_totals_row boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_pfa_name, ''), '\s+', ' ', 'g'));
  v_key text := private.normalise_pfa(p_pfa_name);
begin
  perform private.pension_layout_require(p_organisation_id);
  if v_key is null or v_name = '' then
    raise exception 'Name the pension fund administrator.' using errcode = '22023';
  end if;
  if p_columns is null then
    delete from public.pension_file_layouts l
    where l.organisation_id = p_organisation_id and l.pfa_key = v_key;
    return jsonb_build_object('changed', found);
  end if;
  if cardinality(p_columns) = 0 or p_totals_row is null
    or cardinality(p_columns) <> (select count(distinct c) from unnest(p_columns) as c) then
    raise exception 'Choose at least one column, each once.' using errcode = '22023';
  end if;
  insert into public.pension_file_layouts as l (organisation_id, pfa_key, pfa_name, columns, totals_row)
  values (p_organisation_id, v_key, v_name, p_columns, p_totals_row)
  on conflict (organisation_id, pfa_key) do update
    set pfa_name = excluded.pfa_name, columns = excluded.columns, totals_row = excluded.totals_row,
      updated_at = now()
    where (l.columns, l.totals_row) is distinct from (excluded.columns, excluded.totals_row);
  return jsonb_build_object('changed', found);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Wrappers (the app calls these as the signed-in user)
-- ---------------------------------------------------------------------------------------------

create function public.set_health_plans_enabled(p_organisation_id uuid, p_enabled boolean)
returns jsonb language sql volatile set search_path = ''
as $$ select private.set_health_plans_enabled(p_organisation_id, p_enabled) $$;

create function public.save_hmo_plan(
  p_organisation_id uuid, p_plan_id uuid, p_provider_name text, p_plan_name text, p_retired boolean
)
returns uuid language sql volatile set search_path = ''
as $$ select private.save_hmo_plan(p_organisation_id, p_plan_id, p_provider_name, p_plan_name, p_retired) $$;

create function public.save_hmo_enrolment(
  p_organisation_id uuid, p_enrolment_id uuid, p_new_id uuid, p_worker_id uuid, p_plan_id uuid,
  p_number_enc bytea, p_number_last4 text, p_keep_number boolean, p_starts_on date, p_ends_on date
)
returns uuid language sql volatile set search_path = ''
as $$ select private.save_hmo_enrolment(p_organisation_id, p_enrolment_id, p_new_id, p_worker_id,
  p_plan_id, p_number_enc, p_number_last4, p_keep_number, p_starts_on, p_ends_on) $$;

create function public.remove_hmo_enrolment(p_organisation_id uuid, p_enrolment_id uuid)
returns void language sql volatile set search_path = ''
as $$ select private.remove_hmo_enrolment(p_organisation_id, p_enrolment_id) $$;

create function public.save_pension_file_layout(
  p_organisation_id uuid, p_pfa_name text, p_columns text[], p_totals_row boolean
)
returns jsonb language sql volatile set search_path = ''
as $$ select private.save_pension_file_layout(p_organisation_id, p_pfa_name, p_columns, p_totals_row) $$;

do $grants$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname in ('hmo_require', 'set_health_plans_enabled',
      'save_hmo_plan', 'save_hmo_enrolment', 'remove_hmo_enrolment', 'pension_layout_require',
      'save_pension_file_layout')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
    if f::text not like '%_require(%' then
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
end;
$grants$;

-- ---------------------------------------------------------------------------------------------
-- Change history (2.6b)
-- ---------------------------------------------------------------------------------------------

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind) values
  ('part', 'hmo_plans', '{people}', false, true, 'people'),
  ('part', 'worker_hmo_enrolments', '{people}', false, true, 'people'),
  ('part', 'pension_file_layouts', '{payroll}', false, false, 'payroll'),
  ('action', 'people.health_plans_downloaded', '{people}', false, true, 'files');

insert into private.audit_app_events (name) values ('people.health_plans_downloaded');
