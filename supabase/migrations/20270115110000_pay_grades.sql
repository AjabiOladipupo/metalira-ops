-- Slice 3.7: pay grades (docs/PHASE_12_WAVE_3.md "3.7 Pay grades").
--
-- A company keeps a grade and step table ("Grade 4 Step 2") as dated amounts, and puts a person on a
-- step from a date, which writes their new dated pay rate through public.add_pay_rate. A later
-- amount for a step is a proposal: a second person approves it, and only then is the version written,
-- with a new pay rate for everyone still on that step. Nothing past is edited. A company that never
-- switches it on sees nothing new, and pay runs read only pay rates, as before.
--
-- "On a step" means: the person's latest pay version is one the grade wrote, and it still pays what
-- the step said. A pay change made by hand takes them off the table; a raise never overwrites it.
--
-- Refusals: MLPG0 through Lira; MLPG1 switched off; MLPG2 a bad name, step or amount; MLPG3 already
-- there (name, step, or a change waiting); MLPG4 the proposer can't decide it; MLPG5 the date;
-- MLPG6 the people on the step changed; MLPG7 already decided; MLPG8 no amounts for that step;
-- MLPG9 the proposer is on the step.

alter table public.organisations add column pay_grades_enabled boolean not null default false;

create table public.pay_grades (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null constraint pay_grades_name check (
    name = btrim(name) and char_length(name) between 1 and 40 and name !~ '[<>\x01-\x1f\x7f-\x9f]'
  ),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default clock_timestamp(),
  constraint pay_grades_organisation_id_id_key unique (organisation_id, id)
);
create unique index pay_grades_name_key on public.pay_grades (organisation_id, lower(name));
comment on table public.pay_grades is 'Pay grades (slice 3.7). Kept as written.';

-- The amounts of a step from a date. Insert-only: a later amount is a later row.
create table public.pay_grade_steps (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  grade_id uuid not null,
  step integer not null constraint pay_grade_steps_step check (step between 1 and 50),
  effective_from date not null,
  basic_kobo bigint not null constraint pay_grade_steps_basic check (basic_kobo between 1 and 1000000000000000),
  housing_kobo bigint not null constraint pay_grade_steps_housing check (housing_kobo between 0 and 1000000000000000),
  transport_kobo bigint not null constraint pay_grade_steps_transport check (transport_kobo between 0 and 1000000000000000),
  other_allowances_kobo bigint not null constraint pay_grade_steps_other check (other_allowances_kobo between 0 and 1000000000000000),
  -- Named allowances (3.6): [{"pay_item_id": ..., "amount_kobo": "..."}], whole kobo a month.
  items jsonb not null default '[]'::jsonb,
  currency text not null default 'NGN' constraint pay_grade_steps_currency check (currency = 'NGN'),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default clock_timestamp(),
  constraint pay_grade_steps_once unique (grade_id, step, effective_from),
  constraint pay_grade_steps_organisation_id_id_key unique (organisation_id, id),
  constraint pay_grade_steps_grade_fkey foreign key (organisation_id, grade_id)
    references public.pay_grades (organisation_id, id)
);

create table public.pay_grade_changes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  grade_id uuid not null,
  step integer not null constraint pay_grade_changes_step check (step between 1 and 50),
  effective_from date not null,
  basic_kobo bigint not null constraint pay_grade_changes_basic check (basic_kobo between 1 and 1000000000000000),
  housing_kobo bigint not null constraint pay_grade_changes_housing check (housing_kobo between 0 and 1000000000000000),
  transport_kobo bigint not null constraint pay_grade_changes_transport check (transport_kobo between 0 and 1000000000000000),
  other_allowances_kobo bigint not null constraint pay_grade_changes_other check (other_allowances_kobo between 0 and 1000000000000000),
  items jsonb not null default '[]'::jsonb,
  currency text not null default 'NGN' constraint pay_grade_changes_currency check (currency = 'NGN'),
  proposed_by uuid not null,
  status text not null default 'pending'
    constraint pay_grade_changes_status check (status in ('pending', 'approved', 'rejected', 'withdrawn')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint pay_grade_changes_grade_fkey foreign key (organisation_id, grade_id)
    references public.pay_grades (organisation_id, id)
);
create unique index pay_grade_changes_waiting_key on public.pay_grade_changes (grade_id, step)
  where status = 'pending';
create index pay_grade_changes_org_idx on public.pay_grade_changes (organisation_id, created_at);

-- Which pay version a grade wrote. A scheduled version that is cancelled takes its row with it.
create table public.pay_grade_assignments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  grade_id uuid not null,
  step integer not null,
  step_version_id uuid not null,
  pay_rate_id uuid not null unique references public.pay_rates (id) on delete cascade,
  effective_from date not null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default clock_timestamp(),
  constraint pay_grade_assignments_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint pay_grade_assignments_grade_fkey foreign key (organisation_id, grade_id)
    references public.pay_grades (organisation_id, id),
  constraint pay_grade_assignments_version_fkey foreign key (organisation_id, step_version_id)
    references public.pay_grade_steps (organisation_id, id)
);
create index pay_grade_assignments_worker_idx
  on public.pay_grade_assignments (organisation_id, worker_id, effective_from);
create index pay_grade_assignments_step_idx
  on public.pay_grade_assignments (organisation_id, grade_id, step);

create function private.pay_grades_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- A proposal is decided once; nothing else about any of these rows changes.
  if tg_table_name = 'pay_grade_changes' then
    if old.status = 'pending' and (to_jsonb(new) - array['status', 'decided_by', 'decided_at'])
      = (to_jsonb(old) - array['status', 'decided_by', 'decided_at']) then
      return new;
    end if;
  end if;
  raise exception 'The pay grade table is kept as written. Add a new amount instead.'
    using errcode = 'MLPG7';
end;
$$;
revoke all on function private.pay_grades_guard() from public, anon, authenticated, service_role;

do $guards$
declare
  t text;
begin
  foreach t in array array['pay_grades', 'pay_grade_steps', 'pay_grade_changes', 'pay_grade_assignments'] loop
    execute format('create trigger %I before update on public.%I
      for each row execute function private.pay_grades_guard()', t || '_guard', t);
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
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''super_admin'', ''hr'', ''finance''])))',
      t || '_select', t);
  end loop;
end;
$guards$;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('pay_grades', '{people,payroll}', '{payroll}', null, false, null),
  ('pay_grade_steps', '{people,payroll}', '{payroll}', null, false, null),
  ('pay_grade_changes', '{people,payroll}', '{payroll}', null, false, null),
  ('pay_grade_assignments', '{people,payroll}', '{people}', 'worker_id', false, null);

-- Amounts are pay: an admin doesn't read them in the audit log, as with pay rates.
do $$
declare
  v_was text;
  v_from constant text := $q$'pay_rates'::text, $q$;
  v_to constant text := $q$'pay_rates'::text, 'pay_grade_steps'::text, 'pay_grade_changes'::text, 'pay_grade_assignments'::text, $q$;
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
  ('part', 'pay_grades', '{payroll}', false, false, 'payroll'),
  ('part', 'pay_grade_steps', '{payroll}', false, false, 'payroll'),
  ('part', 'pay_grade_changes', '{payroll}', false, false, 'payroll'),
  ('part', 'pay_grade_assignments', '{payroll}', false, false, 'payroll');

-- ---------------------------------------------------------------------------------------------
-- Checks shared by every writer
-- ---------------------------------------------------------------------------------------------

-- Not Lira, the role, the part and the switch; then one writer at a time for the company.
create function private.require_pay_grades(p_organisation_id uuid, p_roles text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card() then
    raise exception 'Pay grades are set on screen, not through Lira.' using errcode = 'MLPG0';
  end if;
  if auth.uid() is null or not private.has_role(p_organisation_id, p_roles) then
    raise exception 'Your role can''t do that with pay grades.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  if not exists (
    select 1 from public.organisations o where o.id = p_organisation_id and o.pay_grades_enabled
  ) then
    raise exception 'Pay grades are switched off.' using errcode = 'MLPG1';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pay_grades:' || p_organisation_id::text, 0));
end;
$$;
revoke all on function private.require_pay_grades(uuid, text[]) from public, anon, authenticated, service_role;

-- A step's amounts as typed, checked: whole kobo as strings. Returns the allowances in one shape.
create function private.pay_grade_items(p_organisation_id uuid, p_rate jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_items jsonb := coalesce(p_rate -> 'items', '[]'::jsonb);
  k text;
  e record;
  v_out jsonb := '[]'::jsonb;
  v_seen uuid[] := '{}';
begin
  foreach k in array array['basic_kobo', 'housing_kobo', 'transport_kobo', 'other_allowances_kobo'] loop
    if coalesce(p_rate ->> k, '') !~ '^[0-9]{1,15}$'
      or (k = 'basic_kobo' and (p_rate ->> k)::bigint = 0) then
      raise exception 'Check the amounts. Basic must be above ₦0.' using errcode = 'MLPG2';
    end if;
  end loop;
  if jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) > 12 then
    raise exception 'Check the allowances.' using errcode = 'MLPG2';
  end if;
  for e in select * from jsonb_to_recordset(v_items) as x (pay_item_id uuid, amount_kobo text) loop
    if e.pay_item_id = any (v_seen) or coalesce(e.amount_kobo, '') !~ '^[0-9]{1,15}$'
      or e.amount_kobo::bigint = 0 then
      raise exception 'Check the allowances.' using errcode = 'MLPG2';
    end if;
    if not exists (
      select 1 from public.pay_items i
      where i.organisation_id = p_organisation_id and i.id = e.pay_item_id and i.retired_at is null
    ) then
      raise exception 'That allowance isn''t in use. Reload the page.' using errcode = 'MLPI3';
    end if;
    v_seen := v_seen || e.pay_item_id;
    v_out := v_out || jsonb_build_object('pay_item_id', e.pay_item_id, 'amount_kobo', e.amount_kobo);
  end loop;
  return v_out;
end;
$$;
revoke all on function private.pay_grade_items(uuid, jsonb) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- The switch, the grades and a step's first amounts
-- ---------------------------------------------------------------------------------------------

create function private.set_pay_grades(p_organisation_id uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card() then
    raise exception 'Pay grades are set on screen, not through Lira.' using errcode = 'MLPG0';
  end if;
  if auth.uid() is null or not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or super admin switches pay grades.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  update public.organisations o set pay_grades_enabled = coalesce(p_enabled, false)
  where o.id = p_organisation_id and o.pay_grades_enabled is distinct from coalesce(p_enabled, false);
end;
$$;

create function private.add_pay_grade(p_organisation_id uuid, p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(normalize(coalesce(p_name, ''), NFKC), '\s+', ' ', 'g'));
  v_id uuid;
begin
  perform private.require_pay_grades(p_organisation_id, array['owner', 'super_admin', 'hr']);
  if char_length(v_name) not between 1 and 40 or v_name ~ '[<>\x01-\x1f\x7f-\x9f]' then
    raise exception 'Give the grade a name of up to 40 characters.' using errcode = 'MLPG2';
  end if;
  if exists (
    select 1 from public.pay_grades g
    where g.organisation_id = p_organisation_id and lower(g.name) = lower(v_name)
  ) then
    raise exception 'A grade with that name is already in the table.' using errcode = 'MLPG3';
  end if;
  if (select count(*) from public.pay_grades g where g.organisation_id = p_organisation_id) >= 40 then
    raise exception 'A company has at most 40 grades.' using errcode = 'MLPG3';
  end if;
  insert into public.pay_grades (organisation_id, name) values (p_organisation_id, v_name)
  returning id into v_id;
  return v_id;
end;
$$;

-- A new step only: a later amount for a step goes through a proposal and a second person.
create function private.add_pay_grade_step(
  p_organisation_id uuid, p_grade_id uuid, p_step integer, p_from date, p_rate jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_items jsonb;
  v_id uuid;
begin
  perform private.require_pay_grades(p_organisation_id, array['owner', 'super_admin', 'hr']);
  if not exists (
    select 1 from public.pay_grades g where g.organisation_id = p_organisation_id and g.id = p_grade_id
  ) then
    raise exception 'That grade wasn''t found.' using errcode = 'P0002';
  end if;
  if p_step is null or p_step not between 1 and 50 or p_from is null then
    raise exception 'Choose a step from 1 to 50 and the date it starts.' using errcode = 'MLPG2';
  end if;
  if exists (
    select 1 from public.pay_grade_steps s where s.grade_id = p_grade_id and s.step = p_step
  ) then
    raise exception 'That step already has amounts. Propose new ones instead.' using errcode = 'MLPG3';
  end if;
  v_items := private.pay_grade_items(p_organisation_id, p_rate);
  insert into public.pay_grade_steps (organisation_id, grade_id, step, effective_from, basic_kobo,
    housing_kobo, transport_kobo, other_allowances_kobo, items)
  values (p_organisation_id, p_grade_id, p_step, p_from, (p_rate ->> 'basic_kobo')::bigint,
    (p_rate ->> 'housing_kobo')::bigint, (p_rate ->> 'transport_kobo')::bigint,
    (p_rate ->> 'other_allowances_kobo')::bigint, v_items)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Writing a person's pay from the table
-- ---------------------------------------------------------------------------------------------

-- One new pay version with a step's amounts, through public.add_pay_rate (its date rules, the
-- own-pay guard MLPOW and every other guard on pay_rates apply). Allowances the step doesn't list
-- stay as they are, unless retired (3.6: a new pay rate doesn't carry those); ones the person had
-- from their old step and the new one drops go with it.
create function private.write_grade_pay(
  p_organisation_id uuid, p_worker_id uuid, p_version_id uuid, p_from date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.pay_grade_steps;
  v_current uuid;
  v_old jsonb;
  v_keep jsonb;
  v_id uuid;
begin
  select * into strict v from public.pay_grade_steps s
  where s.organisation_id = p_organisation_id and s.id = p_version_id;

  select r.id into v_current from public.pay_rates r
  where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
  order by r.effective_from desc limit 1;
  select s.items into v_old
  from public.pay_grade_assignments a
  join public.pay_grade_steps s on s.id = a.step_version_id
  where a.pay_rate_id = v_current;

  select coalesce(jsonb_agg(jsonb_build_object('pay_item_id', i.pay_item_id,
    'amount_kobo', i.amount_kobo::text)), '[]'::jsonb) into v_keep
  from public.pay_rate_items i
  join public.pay_items p on p.id = i.pay_item_id and p.retired_at is null
  where i.pay_rate_id = v_current
    and not exists (
      select 1 from jsonb_array_elements(v.items || coalesce(v_old, '[]'::jsonb)) x
      where (x ->> 'pay_item_id')::uuid = i.pay_item_id
    );

  v_id := public.add_pay_rate(p_organisation_id, p_worker_id, jsonb_build_object(
    'pay_type', 'monthly', 'basic_kobo', v.basic_kobo::text, 'housing_kobo', v.housing_kobo::text,
    'transport_kobo', v.transport_kobo::text,
    'other_allowances_kobo', v.other_allowances_kobo::text,
    'daily_rate_kobo', null, 'hourly_rate_kobo', null, 'effective_from', p_from));

  insert into public.pay_rate_items (organisation_id, worker_id, pay_rate_id, pay_item_id, amount_kobo)
  select p_organisation_id, p_worker_id, v_id, x.pay_item_id, x.amount_kobo::bigint
  from jsonb_to_recordset(v.items || v_keep) as x (pay_item_id uuid, amount_kobo text);

  insert into public.pay_grade_assignments
    (organisation_id, worker_id, grade_id, step, step_version_id, pay_rate_id, effective_from)
  values (p_organisation_id, p_worker_id, v.grade_id, v.step, v.id, v_id, p_from);
  return v_id;
end;
$$;
revoke all on function private.write_grade_pay(uuid, uuid, uuid, date) from public, anon, authenticated, service_role;

-- Puts a person on a step from a date: one person, as any pay change.
create function private.assign_pay_grade(
  p_organisation_id uuid, p_worker_id uuid, p_grade_id uuid, p_step integer, p_from date
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version uuid;
  r record;
begin
  -- Who may write a pay rate (pay_rates_insert), asked here: this function runs as its owner.
  perform private.require_pay_grades(p_organisation_id, array['owner', 'hr']);
  perform private.assert_area_visible(p_organisation_id, 'people');
  if p_from is null then
    raise exception 'Choose the date the pay rate starts.' using errcode = 'MLPG5';
  end if;
  -- A raise waiting from this date or before would never reach the person's new rate.
  if exists (
    select 1 from public.pay_grade_changes c
    where c.organisation_id = p_organisation_id and c.grade_id = p_grade_id and c.step = p_step
      and c.status = 'pending' and c.effective_from <= p_from
  ) then
    raise exception 'New amounts for this step are already waiting for approval.'
      using errcode = 'MLPG3';
  end if;
  if exists (
    select 1 from public.pay_items i
    join public.pay_grade_steps s on s.organisation_id = i.organisation_id
      and s.grade_id = p_grade_id and s.step = p_step
    where i.organisation_id = p_organisation_id and i.retired_at is not null
      and s.items @> jsonb_build_array(jsonb_build_object('pay_item_id', i.id))
      and (s.effective_from > p_from or s.effective_from = (
        select max(t.effective_from) from public.pay_grade_steps t
        where t.grade_id = p_grade_id and t.step = p_step and t.effective_from <= p_from))
  ) then
    raise exception 'That allowance isn''t in use. Reload the page.' using errcode = 'MLPI3';
  end if;
  select s.id into v_version from public.pay_grade_steps s
  where s.organisation_id = p_organisation_id and s.grade_id = p_grade_id and s.step = p_step
    and s.effective_from <= p_from
  order by s.effective_from desc limit 1;
  if v_version is null then
    raise exception 'That step has no amounts on that date. Choose a later date.'
      using errcode = 'MLPG8';
  end if;
  perform private.write_grade_pay(p_organisation_id, p_worker_id, v_version, p_from);
  -- Amounts already approved for later dates apply to them too.
  for r in
    select s.id, s.effective_from from public.pay_grade_steps s
    where s.organisation_id = p_organisation_id and s.grade_id = p_grade_id and s.step = p_step
      and s.effective_from > p_from
    order by s.effective_from
  loop
    perform private.write_grade_pay(p_organisation_id, p_worker_id, r.id, r.effective_from);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- A raise: who it reaches, the proposal and the second person
-- ---------------------------------------------------------------------------------------------

-- Everyone last put on this step who is still employed on the date. 'raise' gets the new pay;
-- 'changed' had their pay changed by hand since and 'later' already has pay from that date or
-- after: neither is touched.
create function private.pay_grade_people(
  p_organisation_id uuid, p_grade_id uuid, p_step integer, p_from date
)
returns table (worker_id uuid, state text, pay_rate_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with last_put as (
    select distinct on (a.worker_id) a.worker_id, a.grade_id, a.step, a.pay_rate_id, a.step_version_id
    from public.pay_grade_assignments a
    where a.organisation_id = p_organisation_id
    order by a.worker_id, a.effective_from desc, a.created_at desc
  ), latest as (
    select distinct on (r.worker_id) r.*
    from public.pay_rates r
    where r.organisation_id = p_organisation_id
    order by r.worker_id, r.effective_from desc
  )
  select p.worker_id,
    case
      when r.id is distinct from p.pay_rate_id or r.pay_type <> 'monthly'
        or (r.basic_kobo, r.housing_kobo, r.transport_kobo, r.other_allowances_kobo)
          is distinct from (v.basic_kobo, v.housing_kobo, v.transport_kobo, v.other_allowances_kobo)
        or exists (
          select 1 from jsonb_to_recordset(v.items) as x (pay_item_id uuid, amount_kobo text)
          where not exists (
            select 1 from public.pay_rate_items i
            where i.pay_rate_id = r.id and i.pay_item_id = x.pay_item_id
              and i.amount_kobo = x.amount_kobo::bigint
          )
        ) then 'changed'
      when r.effective_from >= p_from then 'later'
      else 'raise'
    end,
    r.id
  from last_put p
  join public.workers w on w.id = p.worker_id
  join latest r on r.worker_id = p.worker_id
  join public.pay_grade_steps v on v.id = p.step_version_id
  where p.grade_id = p_grade_id and p.step = p_step
    and (w.end_date is null or w.end_date >= p_from)
$$;
revoke all on function private.pay_grade_people(uuid, uuid, integer, date) from public, anon, authenticated, service_role;

-- A proposal's people with what each is paid now and would be paid, for the screen. One value, so
-- no list is ever cut at 1,000 rows.
create function private.pay_grade_change_people(p_organisation_id uuid, p_change_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c public.pay_grade_changes;
begin
  if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'hr', 'finance']) then
    raise exception 'Your role can''t see pay.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  select * into c from public.pay_grade_changes x
  where x.organisation_id = p_organisation_id and x.id = p_change_id;
  if not found then
    raise exception 'That proposal wasn''t found.' using errcode = 'P0002';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'worker_id', w.id, 'staff_id', w.staff_id,
      'name', w.first_name || ' ' || w.last_name, 'state', p.state,
      'now_kobo', case when r.pay_type = 'monthly' then (
        r.basic_kobo + r.housing_kobo + r.transport_kobo + r.other_allowances_kobo
        + coalesce((select sum(i.amount_kobo) from public.pay_rate_items i where i.pay_rate_id = r.id), 0)
      )::text end,
      -- The step's amounts, plus the person's own allowances neither step table lists.
      'new_kobo', (
        c.basic_kobo + c.housing_kobo + c.transport_kobo + c.other_allowances_kobo
        + coalesce((select sum((x ->> 'amount_kobo')::bigint) from jsonb_array_elements(c.items) x), 0)
        + coalesce((
          select sum(i.amount_kobo) from public.pay_rate_items i
          join public.pay_items n on n.id = i.pay_item_id and n.retired_at is null
          where i.pay_rate_id = r.id and p.state = 'raise' and not exists (
            select 1 from jsonb_array_elements(c.items || coalesce((
              select s.items from public.pay_grade_assignments a
              join public.pay_grade_steps s on s.id = a.step_version_id
              where a.pay_rate_id = r.id), '[]'::jsonb)) x
            where (x ->> 'pay_item_id')::uuid = i.pay_item_id
          )), 0)
      )::text)
      order by w.last_name, w.first_name, w.id)
    from private.pay_grade_people(p_organisation_id, c.grade_id, c.step, c.effective_from) p
    join public.workers w on w.id = p.worker_id
    join public.pay_rates r on r.id = p.pay_rate_id
  ), '[]'::jsonb);
end;
$$;

create function private.propose_pay_grade_change(
  p_organisation_id uuid, p_grade_id uuid, p_step integer, p_from date, p_rate jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_latest date;
  v_items jsonb;
  v_id uuid;
begin
  perform private.require_pay_grades(p_organisation_id, array['owner', 'hr']);
  select max(s.effective_from) into v_latest from public.pay_grade_steps s
  where s.organisation_id = p_organisation_id and s.grade_id = p_grade_id and s.step = p_step;
  if v_latest is null then
    raise exception 'That step has no amounts yet. Add the step first.' using errcode = 'MLPG8';
  end if;
  if p_from is null or p_from <= v_latest or p_from < private.org_today(p_organisation_id) then
    raise exception 'New amounts start today or later, after the step''s latest amounts.'
      using errcode = 'MLPG5';
  end if;
  if exists (
    select 1 from public.pay_grade_changes c
    where c.grade_id = p_grade_id and c.step = p_step and c.status = 'pending'
  ) then
    raise exception 'New amounts for this step are already waiting for approval.'
      using errcode = 'MLPG3';
  end if;
  v_items := private.pay_grade_items(p_organisation_id, p_rate);
  -- Nobody raises their own pay (MLPOW).
  perform private.assert_not_own_pay(array(
    select p.worker_id from private.pay_grade_people(p_organisation_id, p_grade_id, p_step, p_from) p
    where p.state = 'raise'
  ));
  insert into public.pay_grade_changes (organisation_id, grade_id, step, effective_from, basic_kobo,
    housing_kobo, transport_kobo, other_allowances_kobo, items, proposed_by)
  values (p_organisation_id, p_grade_id, p_step, p_from, (p_rate ->> 'basic_kobo')::bigint,
    (p_rate ->> 'housing_kobo')::bigint, (p_rate ->> 'transport_kobo')::bigint,
    (p_rate ->> 'other_allowances_kobo')::bigint, v_items, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- Approve, reject or (the proposer) withdraw. Approval writes the step's new amounts and one new
-- pay rate for each person on it, all or nothing. p_worker_ids are the people the approver saw.
create function private.decide_pay_grade_change(
  p_organisation_id uuid, p_change_id uuid, p_decision text, p_worker_ids uuid[]
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.pay_grade_changes;
  v_people uuid[];
  v_version uuid;
  v_worker uuid;
begin
  perform private.require_pay_grades(p_organisation_id, array['owner', 'super_admin', 'hr', 'finance']);
  select * into c from public.pay_grade_changes x
  where x.organisation_id = p_organisation_id and x.id = p_change_id for update;
  if not found then
    raise exception 'That proposal wasn''t found.' using errcode = 'P0002';
  end if;
  if c.status <> 'pending' then
    raise exception 'This proposal was already decided. Reload the page.' using errcode = 'MLPG7';
  end if;
  if p_decision is null or p_decision not in ('approved', 'rejected', 'withdrawn') then
    raise exception 'Choose approve or reject.' using errcode = '22023';
  end if;
  if (p_decision = 'withdrawn') <> (c.proposed_by = auth.uid()) then
    raise exception 'The person who proposed it can only withdraw it. A second person decides.'
      using errcode = 'MLPG4';
  end if;
  if p_decision = 'approved' then
    -- HR or Finance a super admin gave waits for an owner (rule 10).
    if not private.bank_approver_confirmed(p_organisation_id, auth.uid()) then
      raise exception 'An owner needs to confirm your access before you can approve pay.'
        using errcode = 'MLCR8';
    end if;
    -- The floor add_pay_rate keeps: past it, this proposal can never be approved.
    if c.effective_from < coalesce(private.payroll_posted_through(p_organisation_id) + 1,
      private.org_today(p_organisation_id)) then
      raise exception 'The start date has passed. Reject it and propose again with a later date.'
        using errcode = 'MLPG5';
    end if;
    -- Lock the people first (in id order), then read the list again: a pay change in flight
    -- finishes before the list is compared.
    perform 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id in (
      select p.worker_id
      from private.pay_grade_people(p_organisation_id, c.grade_id, c.step, c.effective_from) p
    )
    order by w.id
    for update;
    select coalesce(array_agg(p.worker_id order by p.worker_id), '{}') into v_people
    from private.pay_grade_people(p_organisation_id, c.grade_id, c.step, c.effective_from) p
    where p.state = 'raise';
    if v_people is distinct from
      array(select distinct u from unnest(coalesce(p_worker_ids, '{}')) u order by u) then
      raise exception 'The people on this step changed. Reload the page and check the list.'
        using errcode = 'MLPG6';
    end if;
    -- Neither the proposer's pay nor the approver's own.
    if v_people && array(select private.identity_worker_ids_for(c.proposed_by)) then
      raise exception 'The person who proposed this is on the step, so it can''t go through.'
        using errcode = 'MLPG9';
    end if;
    perform private.assert_not_own_pay(v_people);
    perform private.pay_grade_items(p_organisation_id, jsonb_build_object(
      'basic_kobo', c.basic_kobo::text, 'housing_kobo', c.housing_kobo::text,
      'transport_kobo', c.transport_kobo::text,
      'other_allowances_kobo', c.other_allowances_kobo::text, 'items', c.items));
    insert into public.pay_grade_steps (organisation_id, grade_id, step, effective_from, basic_kobo,
      housing_kobo, transport_kobo, other_allowances_kobo, items)
    values (p_organisation_id, c.grade_id, c.step, c.effective_from, c.basic_kobo, c.housing_kobo,
      c.transport_kobo, c.other_allowances_kobo, c.items)
    returning id into v_version;
    foreach v_worker in array v_people loop
      perform private.write_grade_pay(p_organisation_id, v_worker, v_version, c.effective_from);
    end loop;
  end if;
  update public.pay_grade_changes x
  set status = p_decision, decided_by = auth.uid(), decided_at = clock_timestamp()
  where x.id = c.id;
  return coalesce(cardinality(v_people), 0);
end;
$$;

do $api$
declare
  r record;
begin
  for r in select * from (values
    ('set_pay_grades', 'p_organisation_id uuid, p_enabled boolean', 'uuid, boolean', 'void',
      'p_organisation_id, p_enabled', 'volatile'),
    ('add_pay_grade', 'p_organisation_id uuid, p_name text', 'uuid, text', 'uuid',
      'p_organisation_id, p_name', 'volatile'),
    ('add_pay_grade_step', 'p_organisation_id uuid, p_grade_id uuid, p_step integer, p_from date, p_rate jsonb',
      'uuid, uuid, integer, date, jsonb', 'uuid', 'p_organisation_id, p_grade_id, p_step, p_from, p_rate', 'volatile'),
    ('assign_pay_grade', 'p_organisation_id uuid, p_worker_id uuid, p_grade_id uuid, p_step integer, p_from date',
      'uuid, uuid, uuid, integer, date', 'void', 'p_organisation_id, p_worker_id, p_grade_id, p_step, p_from', 'volatile'),
    ('propose_pay_grade_change', 'p_organisation_id uuid, p_grade_id uuid, p_step integer, p_from date, p_rate jsonb',
      'uuid, uuid, integer, date, jsonb', 'uuid', 'p_organisation_id, p_grade_id, p_step, p_from, p_rate', 'volatile'),
    ('decide_pay_grade_change', 'p_organisation_id uuid, p_change_id uuid, p_decision text, p_worker_ids uuid[]',
      'uuid, uuid, text, uuid[]', 'integer', 'p_organisation_id, p_change_id, p_decision, p_worker_ids', 'volatile'),
    ('pay_grade_change_people', 'p_organisation_id uuid, p_change_id uuid', 'uuid, uuid', 'jsonb',
      'p_organisation_id, p_change_id', 'stable')
  ) as t (name, args, types, result, call, volatility)
  loop
    execute format('create function public.%I(%s) returns %s language sql %s security invoker
      set search_path = '''' as $f$ select private.%I(%s) $f$',
      r.name, r.args, r.result, r.volatility, r.name, r.call);
    execute format('revoke all on function private.%I(%s) from public, anon', r.name, r.types);
    execute format('grant execute on function private.%I(%s) to authenticated, service_role', r.name, r.types);
    execute format('revoke all on function public.%I(%s) from public, anon', r.name, r.types);
    execute format('grant execute on function public.%I(%s) to authenticated, service_role', r.name, r.types);
  end loop;
end;
$api$;

-- A raise writes one pay rate a person in one transaction: longer than the Data API's 8 seconds
-- for a large step (PostgREST applies a function's own setting).
alter function public.decide_pay_grade_change(uuid, uuid, text, uuid[]) set statement_timeout = '60s';
