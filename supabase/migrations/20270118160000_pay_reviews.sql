-- Slice 5.3b: pay reviews (docs/PHASE_12_WAVE_5.md "5.3b Pay reviews").
--
-- Pick people, raise their pay by a percent or an amount, see the monthly cost and send it to a second
-- person. Approving writes one new dated pay rate a person through public.add_pay_rate, from the chosen
-- date: no past rate, payslip or run changes, named allowances stay as they are, and anyone on a pay
-- grade step is left to the grade. All or nothing, and only while each person's pay is as it was when
-- proposed. Pay runs read only pay rates, as before.
--
-- Off for every company until Pay reviews is turned on (set_staff_part, slice 2.1).
-- Who: owner, super admin and HR propose; owner, super admin and Finance approve, never the person who
-- proposed it and never one whose own pay is in it. Those four see a review; nobody else.
-- Whoever proposed an approved review can't approve or release the first pay run that uses it
-- (private.pay_change_authors).
--
-- Error codes: MLPV0 never through Lira; MLPV1 something entered can't be used; MLPV2 the company's plan
-- doesn't include it; MLPV3 somebody is already in a waiting review, or too many are waiting; MLPV4 the
-- proposer can't decide it; MLPV5 the start date; MLPV6 pay or a person changed since it was proposed;
-- MLPV7 a pay run is waiting for approval; MLPV8 nobody could approve the next pay run; MLPV9 already
-- decided, or kept as written.

set local lock_timeout = '5s';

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

-- =============================================================================================
-- 1. The switch. Each patch keeps the text it hangs on.
-- =============================================================================================

alter table public.organisations add column pay_reviews_enabled boolean not null default false;
comment on column public.organisations.pay_reviews_enabled is
  'Slice 5.3b: Pay reviews. Off until an owner or an admin turns it on (set_staff_part). Off deletes nothing.';

do $constraints$
declare
  c record;
  v_def text;
begin
  for c in
    select x.conname, x.conrelid::regclass as tbl, pg_get_constraintdef(x.oid) as def
    from pg_constraint x
    where x.conname in ('organisations_staff_parts_used_value', 'organisations_modules_locked_value',
      'section_tables_sections_check')
  loop
    v_def := replace(c.def, '''headcount''::text', '''headcount''::text, ''pay_reviews''::text');
    if v_def = c.def then
      raise exception '%: no list of parts found', c.conname;
    end if;
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
    execute format('alter table %s add constraint %I %s', c.tbl, c.conname, v_def);
  end loop;
end;
$constraints$;

do $patch$
declare
  v_set constant regprocedure := 'private.set_staff_part(uuid, text, boolean)'::regprocedure;
  v_admin constant regprocedure := 'private.platform_admin_set_module(uuid, text, boolean, text)'::regprocedure;
begin
  perform private.patch_once('private.staff_parts()'::regprocedure,
    $l$'headcount', $l$, $l$'headcount', 'pay_reviews', $l$);
  perform private.patch_once('private.staff_part_on(public.organisations, text)'::regprocedure,
    $l$when 'headcount' then p_org.headcount_enabled$l$,
    $l$when 'pay_reviews' then p_org.pay_reviews_enabled -- 5.3b
    when 'headcount' then p_org.headcount_enabled$l$);
  perform private.patch_once('private.section_off_org_ids(text[])'::regprocedure,
    $l$or (not (o.headcount_enabled and o.people_enabled) and 'headcount' = any (p_sections))$l$,
    $l$or (not (o.headcount_enabled and o.people_enabled) and 'headcount' = any (p_sections))
      or (not (o.pay_reviews_enabled and o.people_enabled) and 'pay_reviews' = any (p_sections)) /* 5.3b */$l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'headcount' then 'Headcount plan is' $l$,
    $l$when 'pay_reviews' then 'Pay reviews are' when 'headcount' then 'Headcount plan is' $l$);
  perform private.patch_once('private.areas_off_message(uuid, text[])'::regprocedure,
    $l$when 'headcount' then 'it' $l$,
    $l$when 'pay_reviews' then 'them' when 'headcount' then 'it' $l$);

  perform private.patch_once(v_set, $l$v_was := case p_part$l$,
    $l$if p_part = 'pay_reviews' and p_enabled and not private.headcount_plan_ok(p_organisation_id) then -- 5.3b
    raise exception 'Pay reviews come with the Workforce, Operations and Complete plans.' using errcode = 'MLPV2';
  end if;
  v_was := case p_part$l$);
  perform private.patch_once(v_set, $l$when 'headcount' then v_org.headcount_enabled $l$,
    $l$when 'pay_reviews' then v_org.pay_reviews_enabled when 'headcount' then v_org.headcount_enabled $l$);
  perform private.patch_once(v_set, $l$      staff_parts_used = case$l$,
    $l$      pay_reviews_enabled = case when p_part = 'pay_reviews' then p_enabled else o.pay_reviews_enabled end, -- 5.3b
      staff_parts_used = case$l$);

  perform private.patch_once(v_admin, $l$when 'headcount' then v_org.headcount_enabled $l$,
    $l$when 'pay_reviews' then v_org.pay_reviews_enabled when 'headcount' then v_org.headcount_enabled $l$);
  perform private.patch_once(v_admin, $l$      headcount_enabled = o.headcount_enabled and not ($l$,
    $l$      pay_reviews_enabled = o.pay_reviews_enabled and not (p_module = 'pay_reviews' and not p_enabled), -- 5.3b
      headcount_enabled = o.headcount_enabled and not ($l$);
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$'headcount', v_org.headcount_enabled, $l$,
    $l$'pay_reviews', v_org.pay_reviews_enabled, 'headcount', v_org.headcount_enabled, $l$);
end;
$patch$;

-- =============================================================================================
-- 2. The tables
-- =============================================================================================

create table public.pay_reviews (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  title text not null constraint pay_reviews_title check (
    title = btrim(title) and char_length(title) between 1 and 80
    and title !~ '[\x01-\x1f\x7f-\x9f<>]' and title !~* '(://|www\.)'
    and not private.has_personal_number(title)
  ),
  effective_from date not null,
  method text not null constraint pay_reviews_method check (method in ('percent', 'amount')),
  -- A raise only: 0.01% to 100%, or whole kobo added to monthly basic.
  percent_bps integer constraint pay_reviews_percent check (percent_bps between 1 and 10000),
  amount_kobo bigint constraint pay_reviews_amount check (amount_kobo between 1 and 10000000000),
  currency text not null default 'NGN' constraint pay_reviews_currency check (currency = 'NGN'),
  people_count integer not null constraint pay_reviews_people_count check (people_count > 0),
  -- People paid by the month only; daily and hourly pay has no monthly figure.
  monthly_now_kobo bigint not null,
  monthly_new_kobo bigint not null,
  unpriced_count integer not null,
  proposed_by uuid not null,
  status text not null default 'pending'
    constraint pay_reviews_status check (status in ('pending', 'approved', 'rejected', 'withdrawn')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint pay_reviews_value check (
    (method = 'percent') = (percent_bps is not null)
    and (method = 'amount') = (amount_kobo is not null)
  ),
  constraint pay_reviews_organisation_id_id_key unique (organisation_id, id)
);
create index pay_reviews_org_idx on public.pay_reviews (organisation_id, created_at);
comment on table public.pay_reviews is
  'Slice 5.3b: a proposed raise for some people. Decided once by a second person; nothing else changes.';

create table public.pay_review_people (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  review_id uuid not null,
  worker_id uuid not null,
  pay_type public.pay_type not null,
  -- The pay version proposed from, and its amounts then (kobo as text, as add_pay_rate takes them).
  pay_rate_id uuid not null,
  now_rate jsonb not null,
  new_rate jsonb not null,
  now_monthly_kobo bigint,
  new_monthly_kobo bigint,
  currency text not null default 'NGN' constraint pay_review_people_currency check (currency = 'NGN'),
  -- The pay version approval wrote.
  written_rate_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  constraint pay_review_people_once unique (review_id, worker_id),
  constraint pay_review_people_organisation_id_id_key unique (organisation_id, id),
  constraint pay_review_people_review_fkey foreign key (organisation_id, review_id)
    references public.pay_reviews (organisation_id, id),
  constraint pay_review_people_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);
create index pay_review_people_worker_idx on public.pay_review_people (organisation_id, worker_id);
comment on table public.pay_review_people is
  'Slice 5.3b: each person in a pay review, with their pay as proposed from and to.';

create function private.pay_reviews_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if tg_table_name = 'pay_reviews' then
      if old.status = 'pending' and (to_jsonb(new) - array['status', 'decided_by', 'decided_at'])
        = (to_jsonb(old) - array['status', 'decided_by', 'decided_at']) then
        return new;
      end if;
    elsif old.written_rate_id is null
      and (to_jsonb(new) - 'written_rate_id') = (to_jsonb(old) - 'written_rate_id') then
      return new;
    end if;
  end if;
  raise exception 'A pay review is kept as written. Propose a new one instead.' using errcode = 'MLPV9';
end;
$$;
revoke all on function private.pay_reviews_guard() from public, anon, authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('pay_reviews', '{payroll}', '{payroll}', null, false),
  ('pay_review_people', '{payroll}', '{payroll}', null, false);
insert into private.section_tables (table_name, sections) values
  ('pay_reviews', '{pay_reviews}'),
  ('pay_review_people', '{pay_reviews}');

do $guards$
declare
  t text;
begin
  foreach t in array array['pay_reviews', 'pay_review_people'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    execute format('create trigger %I before update on public.%I
      for each row execute function private.pay_reviews_guard()', t || '_guard', t);
    execute format('create trigger %I before delete on public.%I
      for each row when (not private.deleting_company_row(old.organisation_id))
      execute function private.pay_reviews_guard()', t || '_guard_delete', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute format('create trigger %I after insert or update on public.%I
      for each row execute function private.audit_row_change()', t || '_audit', t);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I
      referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company())
      execute function private.area_write_guard()', t || '_area_del', t);
    execute format('create trigger %I before insert on public.%I
      for each row execute function private.section_new_row_guard(''pay_reviews'')', t || '_section_new', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
      from unnest(array[t || '_guard', t || '_guard_delete', t || '_no_truncate', t || '_area_ins',
        t || '_area_upd', t || '_area_del', t || '_section_new']) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''pay_reviews''])))',
      t || '_section', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''payroll''])))', t || '_area', t);
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''super_admin'', ''hr'', ''finance''])))',
      t || '_select', t);
  end loop;
end;
$guards$;

-- A company that is read-only or paused sends and approves nothing (9.4's guard).
create trigger pay_reviews_subscription before insert on public.pay_reviews
  for each row execute function private.subscription_write_guard();
create trigger pay_reviews_subscription_approve before update on public.pay_reviews
  for each row when (new.status = 'approved')
  execute function private.subscription_write_guard();

-- Amounts are pay: an admin doesn't read them in the audit log, as with pay rates.
do $$
declare
  v_was text;
  v_from constant text := $q$'pay_rates'::text, $q$;
  v_to constant text := $q$'pay_rates'::text, 'pay_reviews'::text, 'pay_review_people'::text, $q$;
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

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind, staff_part) values
  ('part', 'pay_reviews', '{payroll}', false, false, 'payroll', 'pay_reviews'),
  ('part', 'pay_review_people', '{payroll}', false, false, 'payroll', 'pay_reviews');

-- =============================================================================================
-- 3. Who may, and what each person would be paid
-- =============================================================================================

-- Not Lira, the role, the part, the plan and Payroll shown.
create function private.pay_reviews_scope(p_organisation_id uuid, p_roles text[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Pay reviews are done on screen, not through Lira.' using errcode = 'MLPV0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, p_roles) then
    raise exception 'Your role can''t do that with pay reviews.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'pay_reviews');
  perform private.assert_area_visible(p_organisation_id, 'payroll');
  if not exists (
    select 1 from public.organisations o where o.id = p_organisation_id and o.payroll_enabled
  ) then
    raise exception 'Switch Payroll on first.' using errcode = '42501';
  end if;
  if not private.headcount_plan_ok(p_organisation_id) then
    raise exception 'Pay reviews come with the Workforce, Operations and Complete plans.' using errcode = 'MLPV2';
  end if;
end;
$$;

-- What each of these people is paid now and would be paid. 'raise' gets the new pay; everyone else is
-- left alone, with why: 'own' (the proposer's own pay), 'no_pay', 'left', 'later' (pay already set from
-- that date or after), 'grade' (on a pay grade step: change the grade), 'retired_allowance' (a new rate
-- would drop it), 'not_monthly' (an amount is added to monthly pay only) and 'not_paid_here' (12.4: paid
-- outside Metalira in the pay cycle of the start date). Paid by the week (3.9) is paid here.
-- A percent raises basic, housing, transport and other allowances, each rounded half up to the kobo, or
-- the daily or hourly rate. An amount is added to basic. Named allowances stay as they are.
create function private.pay_review_calc(
  p_organisation_id uuid, p_from date, p_method text, p_percent_bps integer, p_amount_kobo bigint,
  p_worker_ids uuid[], p_proposer uuid
)
returns table (
  worker_id uuid, staff_id text, name text, state text, pay_rate_id uuid, pay_type public.pay_type,
  now_rate jsonb, new_rate jsonb, now_monthly_kobo bigint, new_monthly_kobo bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with chosen as (
    select w.id, w.staff_id, w.first_name || ' ' || w.last_name as name, w.end_date
    from public.workers w
    where w.organisation_id = p_organisation_id and w.id = any (p_worker_ids)
  ), latest as (
    select distinct on (r.worker_id) r.*
    from public.pay_rates r
    where r.organisation_id = p_organisation_id and r.worker_id = any (p_worker_ids)
    order by r.worker_id, r.effective_from desc
  ), own as (
    select private.identity_worker_ids_for(p_proposer) as id
  ), cycle as (
    select c.period_start from private.payroll_period_for(p_organisation_id, p_from) c
  ), base as (
    select c.id, c.staff_id, c.name, c.end_date, r.id as rate_id, r.pay_type, r.effective_from,
      r.basic_kobo, r.housing_kobo, r.transport_kobo, r.other_allowances_kobo, r.daily_rate_kobo,
      r.hourly_rate_kobo,
      coalesce((
        select jsonb_agg(jsonb_build_object('pay_item_id', i.pay_item_id, 'amount_kobo', i.amount_kobo::text)
          order by i.pay_item_id)
        from public.pay_rate_items i where i.pay_rate_id = r.id), '[]'::jsonb) as items,
      coalesce((select sum(i.amount_kobo) from public.pay_rate_items i where i.pay_rate_id = r.id), 0)::bigint
        as items_kobo,
      exists (
        select 1 from public.pay_rate_items i
        join public.pay_items n on n.id = i.pay_item_id and n.retired_at is not null
        where i.pay_rate_id = r.id) as has_retired,
      -- On a step, as slice 3.7 reads it: the grade wrote this version and it still pays what the step said.
      exists (
        select 1 from public.pay_grade_assignments a
        join public.pay_grade_steps v on v.id = a.step_version_id
        join public.organisations o on o.id = a.organisation_id and o.pay_grades_enabled
        where a.pay_rate_id = r.id and r.pay_type = 'monthly'
          and (r.basic_kobo, r.housing_kobo, r.transport_kobo, r.other_allowances_kobo)
            = (v.basic_kobo, v.housing_kobo, v.transport_kobo, v.other_allowances_kobo)
          and not exists (
            select 1 from jsonb_to_recordset(v.items) as x (pay_item_id uuid, amount_kobo text)
            where not exists (
              select 1 from public.pay_rate_items i
              where i.pay_rate_id = r.id and i.pay_item_id = x.pay_item_id
                and i.amount_kobo = x.amount_kobo::bigint))
      ) as on_grade
    from chosen c
    left join latest r on r.worker_id = c.id
  ), judged as (
    select b.*,
      case
        when b.id in (select o.id from own o) then 'own'
        when b.rate_id is null then 'no_pay'
        when b.end_date < p_from then 'left'
        when (select private.pay_excluded(p_organisation_id, b.id, y.period_start)
            and not private.pay_weekly(p_organisation_id, b.id, y.period_start) from cycle y)
          then 'not_paid_here'
        when b.effective_from >= p_from then 'later'
        when b.on_grade then 'grade'
        when b.has_retired then 'retired_allowance'
        when p_method = 'amount' and b.pay_type <> 'monthly' then 'not_monthly'
        else 'raise'
      end as state
    from base b
  ), raised as (
    -- numeric while working, so a large rate can't overflow; one half-up rounding each.
    select j.*,
      case when p_method = 'percent'
        then floor((j.basic_kobo::numeric * (10000 + p_percent_bps) + 5000) / 10000)::bigint
        else j.basic_kobo + p_amount_kobo end as new_basic,
      case when p_method = 'percent'
        then floor((j.housing_kobo::numeric * (10000 + p_percent_bps) + 5000) / 10000)::bigint
        else j.housing_kobo end as new_housing,
      case when p_method = 'percent'
        then floor((j.transport_kobo::numeric * (10000 + p_percent_bps) + 5000) / 10000)::bigint
        else j.transport_kobo end as new_transport,
      case when p_method = 'percent'
        then floor((j.other_allowances_kobo::numeric * (10000 + p_percent_bps) + 5000) / 10000)::bigint
        else j.other_allowances_kobo end as new_other,
      case when p_method = 'percent'
        then floor((j.daily_rate_kobo::numeric * (10000 + p_percent_bps) + 5000) / 10000)::bigint
        else j.daily_rate_kobo end as new_daily,
      case when p_method = 'percent'
        then floor((j.hourly_rate_kobo::numeric * (10000 + p_percent_bps) + 5000) / 10000)::bigint
        else j.hourly_rate_kobo end as new_hourly
    from judged j
  )
  select x.id, x.staff_id, x.name, x.state, x.rate_id, x.pay_type,
    case when x.rate_id is not null then jsonb_build_object(
      'basic_kobo', x.basic_kobo::text, 'housing_kobo', x.housing_kobo::text,
      'transport_kobo', x.transport_kobo::text, 'other_allowances_kobo', x.other_allowances_kobo::text,
      'daily_rate_kobo', x.daily_rate_kobo::text, 'hourly_rate_kobo', x.hourly_rate_kobo::text,
      'items', x.items) end,
    case when x.state = 'raise' then jsonb_build_object(
      'basic_kobo', x.new_basic::text, 'housing_kobo', x.new_housing::text,
      'transport_kobo', x.new_transport::text, 'other_allowances_kobo', x.new_other::text,
      'daily_rate_kobo', x.new_daily::text, 'hourly_rate_kobo', x.new_hourly::text,
      'items', x.items) end,
    case when x.pay_type = 'monthly'
      then x.basic_kobo + x.housing_kobo + x.transport_kobo + x.other_allowances_kobo + x.items_kobo end,
    case when x.state = 'raise' and x.pay_type = 'monthly'
      then x.new_basic + x.new_housing + x.new_transport + x.new_other + x.items_kobo end
  from raised x
$$;
revoke all on function private.pay_review_calc(uuid, date, text, integer, bigint, uuid[], uuid)
  from public, anon, authenticated, service_role;

create function private.pay_review_check(
  p_organisation_id uuid, p_from date, p_method text, p_percent_bps integer, p_amount_kobo bigint,
  p_count integer
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(p_organisation_id);
begin
  if p_method is null or p_method not in ('percent', 'amount')
    or (p_method = 'percent' and (p_percent_bps is null or p_percent_bps not between 1 and 10000
      or p_amount_kobo is not null))
    or (p_method = 'amount' and (p_amount_kobo is null or p_amount_kobo not between 1 and 10000000000
      or p_percent_bps is not null)) then
    raise exception 'Give a percent from 0.01 to 100, or an amount above ₦0 up to ₦100,000,000.'
      using errcode = 'MLPV1';
  end if;
  if coalesce(p_count, 0) not between 1 and 2000 then
    raise exception 'Choose from 1 to 2,000 people.' using errcode = 'MLPV1';
  end if;
  if p_from is null or p_from < coalesce(greatest(
      private.payroll_posted_through(p_organisation_id) + 1, v_today), v_today)
    or p_from > v_today + 366 then
    raise exception 'New pay starts today or later, after any pay run already posted, and within a year.'
      using errcode = 'MLPV5';
  end if;
end;
$$;
revoke all on function private.pay_review_check(uuid, date, text, integer, bigint, integer)
  from public, anon, authenticated, service_role;

-- The cost before anything is sent. Writes nothing. The people are those named, or a saved group's.
create function private.preview_pay_review(
  p_organisation_id uuid, p_from date, p_method text, p_percent_bps integer, p_amount_kobo bigint,
  p_worker_ids uuid[], p_group_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ids uuid[] := p_worker_ids;
begin
  perform private.pay_reviews_scope(p_organisation_id, array['owner', 'super_admin', 'hr']);
  if p_group_id is not null then
    v_ids := array(select private.group_worker_ids(p_organisation_id, p_group_id));
  end if;
  perform private.pay_review_check(p_organisation_id, p_from, p_method, p_percent_bps, p_amount_kobo,
    cardinality(v_ids));
  return coalesce((
    select jsonb_agg(jsonb_build_object('worker_id', c.worker_id, 'staff_id', c.staff_id, 'name', c.name,
      'state', c.state, 'pay_type', c.pay_type, 'now_rate', c.now_rate, 'new_rate', c.new_rate,
      'now_monthly_kobo', c.now_monthly_kobo::text, 'new_monthly_kobo', c.new_monthly_kobo::text)
      order by c.name, c.worker_id)
    from private.pay_review_calc(p_organisation_id, p_from, p_method, p_percent_bps, p_amount_kobo,
      v_ids, private.session_uid()) c
  ), '[]'::jsonb);
end;
$$;

-- p_worker_ids are the people the proposer saw getting a raise: all of them, or nothing is sent.
create function private.propose_pay_review(
  p_organisation_id uuid, p_title text, p_from date, p_method text, p_percent_bps integer,
  p_amount_kobo bigint, p_worker_ids uuid[]
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_title text := btrim(regexp_replace(normalize(coalesce(p_title, ''), NFKC), '\s+', ' ', 'g'));
  v_ids uuid[] := array(select distinct u from unnest(coalesce(p_worker_ids, '{}')) u where u is not null);
  v_id uuid;
begin
  perform private.pay_reviews_scope(p_organisation_id, array['owner', 'super_admin', 'hr']);
  perform pg_advisory_xact_lock(hashtextextended('pay_reviews:' || p_organisation_id::text, 0));
  if char_length(v_title) not between 1 and 80 or v_title ~ '[\x01-\x1f\x7f-\x9f<>]'
    or v_title ~* '(://|www\.)' or private.has_personal_number(v_title) then
    raise exception 'Give the review a name of up to 80 characters, without links or long numbers.'
      using errcode = 'MLPV1';
  end if;
  perform private.pay_review_check(p_organisation_id, p_from, p_method, p_percent_bps, p_amount_kobo,
    cardinality(v_ids));
  -- Nobody proposes their own pay (MLPOW).
  perform private.assert_not_own_pay(v_ids);
  if (select count(*) from public.pay_reviews r
      where r.organisation_id = p_organisation_id and r.status = 'pending') >= 20 then
    raise exception '20 pay reviews are already waiting. Decide some first.' using errcode = 'MLPV3';
  end if;
  if exists (
    select 1 from public.pay_review_people p
    join public.pay_reviews r on r.id = p.review_id and r.status = 'pending'
    where p.organisation_id = p_organisation_id and p.worker_id = any (v_ids)
  ) then
    raise exception 'Someone chosen is already in a review waiting for approval. Decide that one first.'
      using errcode = 'MLPV3';
  end if;
  if (select count(*) from private.pay_review_calc(p_organisation_id, p_from, p_method, p_percent_bps,
        p_amount_kobo, v_ids, private.session_uid()) c where c.state = 'raise') <> cardinality(v_ids) then
    raise exception 'Somebody''s pay changed while you were looking. See the cost again.' using errcode = 'MLPV6';
  end if;

  with calc as materialized (
    select * from private.pay_review_calc(p_organisation_id, p_from, p_method, p_percent_bps,
      p_amount_kobo, v_ids, private.session_uid())
  ), head as (
    insert into public.pay_reviews (organisation_id, title, effective_from, method, percent_bps,
      amount_kobo, people_count, monthly_now_kobo, monthly_new_kobo, unpriced_count, proposed_by)
    select p_organisation_id, v_title, p_from, p_method, p_percent_bps, p_amount_kobo, count(*),
      coalesce(sum(c.now_monthly_kobo) filter (where c.pay_type = 'monthly'), 0),
      coalesce(sum(c.new_monthly_kobo), 0),
      count(*) filter (where c.pay_type <> 'monthly'), private.session_uid()
    from calc c
    returning id
  ), lines as (
    insert into public.pay_review_people (organisation_id, review_id, worker_id, pay_type, pay_rate_id,
      now_rate, new_rate, now_monthly_kobo, new_monthly_kobo)
    select p_organisation_id, h.id, c.worker_id, c.pay_type, c.pay_rate_id, c.now_rate, c.new_rate,
      c.now_monthly_kobo, c.new_monthly_kobo
    from calc c cross join head h
    returning 1
  )
  select h.id into v_id from head h;
  return v_id;
end;
$$;

-- Each person in a review, with whether their pay is still as it was when proposed.
create function private.pay_review_people_view(p_organisation_id uuid, p_review_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.pay_reviews;
begin
  perform private.pay_reviews_scope(p_organisation_id, array['owner', 'super_admin', 'hr', 'finance']);
  select * into v from public.pay_reviews r
  where r.organisation_id = p_organisation_id and r.id = p_review_id;
  if not found then
    raise exception 'That review wasn''t found.' using errcode = 'P0002';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('worker_id', p.worker_id, 'staff_id', w.staff_id,
      'name', w.first_name || ' ' || w.last_name, 'pay_type', p.pay_type, 'now_rate', p.now_rate,
      'new_rate', p.new_rate, 'now_monthly_kobo', p.now_monthly_kobo::text,
      'new_monthly_kobo', p.new_monthly_kobo::text,
      'changed', v.status = 'pending' and (c.state is distinct from 'raise'
        or c.pay_rate_id is distinct from p.pay_rate_id or c.now_rate is distinct from p.now_rate))
      order by w.last_name, w.first_name, w.id)
    from public.pay_review_people p
    join public.workers w on w.id = p.worker_id
    left join private.pay_review_calc(p_organisation_id, v.effective_from, v.method, v.percent_bps,
      v.amount_kobo, array(select x.worker_id from public.pay_review_people x where x.review_id = v.id),
      v.proposed_by) c on c.worker_id = p.worker_id and v.status = 'pending'
    where p.review_id = v.id
  ), '[]'::jsonb);
end;
$$;

-- Approve, reject or (the proposer) withdraw. Approval writes one new pay rate a person, all or nothing.
-- p_no_approver_known: they were told nobody could then approve the next pay run, and go on.
create function private.decide_pay_review(
  p_organisation_id uuid, p_review_id uuid, p_decision text, p_no_approver_known boolean
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v public.pay_reviews;
  v_uid uuid;
  v_ids uuid[];
  v_could boolean;
  v_rate uuid;
  v_paid text[];
  p record;
begin
  perform private.pay_reviews_scope(p_organisation_id, array['owner', 'super_admin', 'hr', 'finance']);
  v_uid := private.session_uid();
  perform pg_advisory_xact_lock(hashtextextended('pay_reviews:' || p_organisation_id::text, 0));
  select * into v from public.pay_reviews r
  where r.organisation_id = p_organisation_id and r.id = p_review_id for update;
  if not found then
    raise exception 'That review wasn''t found.' using errcode = 'P0002';
  end if;
  if v.status <> 'pending' then
    raise exception 'This review was already decided. Reload the page.' using errcode = 'MLPV9';
  end if;
  if p_decision is null or p_decision not in ('approved', 'rejected', 'withdrawn') then
    raise exception 'Choose approve or reject.' using errcode = 'MLPV1';
  end if;
  if p_decision = 'withdrawn' then
    if v.proposed_by <> v_uid then
      raise exception 'Only the person who proposed it can withdraw it.' using errcode = 'MLPV4';
    end if;
  else
    if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
      raise exception 'An owner, super admin or Finance decides a pay review.' using errcode = '42501';
    end if;
    -- Never the proposer, by login or by being the same person under another one.
    if v.proposed_by = v_uid or exists (
      select 1 from private.identity_worker_ids_for(v.proposed_by) a
      where a in (select private.identity_worker_ids_for(v_uid))
    ) then
      raise exception 'The person who proposed it can''t decide it. A second person does.' using errcode = 'MLPV4';
    end if;
  end if;

  if p_decision = 'approved' then
    -- HR or Finance a super admin gave waits for an owner (rule 10).
    if not private.bank_approver_confirmed(p_organisation_id, v_uid) then
      raise exception 'An owner needs to confirm your access before you can approve pay.'
        using errcode = 'MLCR8';
    end if;
    -- Approving writes pay rates, which a role that hides People can't (its write guard).
    if private.member_area_hidden(p_organisation_id, v_uid, 'people') then
      raise exception 'Approving changes pay on people''s records, and your role hides People. Ask an owner to show it in Settings, Team.'
        using errcode = 'MLAR1';
    end if;
    v_ids := array(select x.worker_id from public.pay_review_people x where x.review_id = v.id order by 1);
    -- Nobody approves a raise of their own (MLPOW).
    perform private.assert_not_own_pay(v_ids);
    -- One at a time with every payroll run made for the company.
    perform pg_advisory_xact_lock(hashtextextended('payroll_runs:' || p_organisation_id::text, 0));
    if exists (
      select 1 from public.payroll_runs r
      where r.organisation_id = p_organisation_id and r.status = 'review' and r.discarded_at is null
        and r.period_end >= v.effective_from
    ) then
      raise exception 'A pay run these dates reach is waiting for approval. Approve this once that run is approved or returned.'
        using errcode = 'MLPV7';
    end if;
    -- No standing run may have paid, or be paying, any of them for days the new pay covers. A one-off or
    -- correction pays no days unless it holds a day of work from then.
    v_paid := array(
      select w.first_name || ' ' || w.last_name
      from public.workers w
      where w.organisation_id = p_organisation_id and w.id = any (v_ids)
        and exists (
          select 1 from public.payslips s
          join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
          where s.organisation_id = p_organisation_id and s.worker_id = w.id and r.kind <> 'reversal'
            and r.status in ('review', 'approved', 'released') and r.discarded_at is null
            and ((r.period_end >= v.effective_from
                and coalesce(r.off_cycle_reason, '') not in ('correction', 'one_off'))
              or exists (
                select 1 from public.payslip_sources x
                where x.organisation_id = p_organisation_id and x.payslip_id = s.id and x.stands
                  and x.source_kind not in ('adjustment', 'expense_claim') and x.to_date >= v.effective_from))
        )
      order by w.last_name, w.first_name, w.id
    );
    if cardinality(v_paid) > 0 then
      raise exception 'A pay run already pays % for days on or after the start date. Reject this and propose it again with a later date.',
        array_to_string(v_paid[1:5], ', ')
          || case when cardinality(v_paid) > 5 then format(' and %s more', cardinality(v_paid) - 5) else '' end
        using errcode = 'MLPV5';
    end if;
    if v.effective_from < coalesce(private.payroll_posted_through(p_organisation_id) + 1,
      private.org_today(p_organisation_id)) then
      raise exception 'The start date has passed. Reject it and propose again with a later date.'
        using errcode = 'MLPV5';
    end if;
    -- Lock the people (in id order) so a pay change in flight finishes before the comparison.
    perform 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = any (v_ids) order by w.id for update;
    if exists (
      select 1 from public.pay_review_people x
      left join private.pay_review_calc(p_organisation_id, v.effective_from, v.method, v.percent_bps,
        v.amount_kobo, v_ids, v.proposed_by) c on c.worker_id = x.worker_id
      where x.review_id = v.id and (c.state is distinct from 'raise'
        or c.pay_rate_id is distinct from x.pay_rate_id or c.now_rate is distinct from x.now_rate
        or c.new_rate is distinct from x.new_rate)
    ) then
      raise exception 'Somebody''s pay changed since this was proposed. Reject it and propose again.'
        using errcode = 'MLPV6';
    end if;
    v_could := private.pay_change_leaves_approver(p_organisation_id, v.effective_from, null);
  end if;

  update public.pay_reviews r
  set status = p_decision, decided_by = v_uid, decided_at = clock_timestamp()
  where r.id = v.id;

  if p_decision = 'approved' then
    for p in
      select x.id, x.worker_id, x.pay_type, x.new_rate from public.pay_review_people x
      where x.review_id = v.id order by x.worker_id
    loop
      v_rate := public.add_pay_rate(p_organisation_id, p.worker_id,
        (p.new_rate - 'items') || jsonb_build_object('pay_type', p.pay_type, 'effective_from', v.effective_from));
      insert into public.pay_rate_items (organisation_id, worker_id, pay_rate_id, pay_item_id, amount_kobo)
      select p_organisation_id, p.worker_id, v_rate, i.pay_item_id, i.amount_kobo::bigint
      from jsonb_to_recordset(p.new_rate -> 'items') as i (pay_item_id uuid, amount_kobo text);
      update public.pay_review_people x set written_rate_id = v_rate where x.id = p.id;
    end loop;
    if v_could and not coalesce(p_no_approver_known, false)
      and not private.pay_change_leaves_approver(p_organisation_id, v.effective_from, null) then
      raise exception 'After this, nobody could approve the next pay run. Tick to say you know.'
        using errcode = 'MLPV8';
    end if;
  end if;
  return v.people_count;
end;
$$;

-- =============================================================================================
-- 4. The proposer can't approve the run that first uses the new pay
-- =============================================================================================

-- A run worked out counts the people on it (a payslip, or chosen for it). A run not worked out yet, or
-- the next one not made, counts those employed in the cycle and paid here by the month. Counted while no
-- earlier approved run that paid the person at the new rate (regular, weekly, final pay or missed
-- worker, for dates it reaches, worked out after the review was approved) exists. Not for a reversal.
create function private.pay_review_authors(
  p_organisation_id uuid, p_run_id uuid, p_kind text, p_start date, p_end date,
  p_approved_at timestamptz
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with worked as (
    select exists (select 1 from public.payslips s
      where s.organisation_id = p_organisation_id and s.run_id = p_run_id) as yes
  )
  select distinct v.proposed_by
  from public.pay_reviews v
  join public.pay_review_people p on p.organisation_id = v.organisation_id and p.review_id = v.id
  join public.workers w on w.id = p.worker_id
  where v.organisation_id = p_organisation_id and v.status = 'approved' and p_kind <> 'reversal'
    and v.effective_from <= p_end
    and (p_approved_at is null or v.decided_at <= p_approved_at)
    and (
      exists (select 1 from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id and s.worker_id = w.id)
      or exists (select 1 from public.payroll_run_workers x
        where x.organisation_id = p_organisation_id and x.run_id = p_run_id and x.worker_id = w.id)
      or (p_kind = 'regular' and not (select k.yes from worked k)
        and w.start_date <= p_end and (w.end_date is null or w.end_date >= p_start)
        and not exists (
          select 1 from private.pay_exclusion_at(p_organisation_id, w.id, p_start, p_approved_at) e
          where e.excluded))
    )
    and not exists (
      select 1 from public.payroll_runs a
      join public.payslips s
        on s.organisation_id = a.organisation_id and s.run_id = a.id and s.worker_id = w.id
      where a.organisation_id = p_organisation_id
        and (a.kind = 'regular'
          or (a.kind = 'off_cycle' and a.off_cycle_reason in ('weekly', 'final_pay', 'missed_worker')))
        and a.status in ('approved', 'released') and a.id is distinct from p_run_id
        and a.period_end >= v.effective_from
        and (p_approved_at is null or a.approved_at < p_approved_at)
        and a.calculated_at > v.decided_at
        -- A week uses the new rate only where it pays a day of work from the start date.
        and (a.off_cycle_reason is distinct from 'weekly' or exists (
          select 1 from public.payslip_sources d
          where d.organisation_id = p_organisation_id and d.payslip_id = s.id and d.stands
            and d.source_kind = 'timesheet_line' and d.to_date >= v.effective_from))
    )
$$;
revoke all on function private.pay_review_authors(uuid, uuid, text, date, date, timestamptz)
  from public, anon, authenticated;

select private.patch_once(
  'private.pay_change_authors(uuid, uuid, text, date, date, timestamptz)'::regprocedure,
  '  -- 12.10
  select l.author', '  -- 5.3b: whoever proposed a pay review this run is the first to use.
  select t.author
  from private.pay_review_authors(
    p_organisation_id, p_run_id, p_kind, p_start, p_end, p_approved_at
  ) as t(author)
  union
  -- 12.10
  select l.author');

-- =============================================================================================
-- 5. The API
-- =============================================================================================

do $api$
declare
  r record;
begin
  for r in select * from (values
    ('preview_pay_review',
      'p_organisation_id uuid, p_from date, p_method text, p_percent_bps integer default null, p_amount_kobo bigint default null, p_worker_ids uuid[] default null, p_group_id uuid default null',
      'uuid, date, text, integer, bigint, uuid[], uuid', 'jsonb',
      'p_organisation_id, p_from, p_method, p_percent_bps, p_amount_kobo, p_worker_ids, p_group_id', 'stable'),
    ('propose_pay_review',
      'p_organisation_id uuid, p_title text, p_from date, p_method text, p_worker_ids uuid[], p_percent_bps integer default null, p_amount_kobo bigint default null',
      'uuid, text, date, text, integer, bigint, uuid[]', 'uuid',
      'p_organisation_id, p_title, p_from, p_method, p_percent_bps, p_amount_kobo, p_worker_ids', 'volatile'),
    ('pay_review_people_view', 'p_organisation_id uuid, p_review_id uuid', 'uuid, uuid', 'jsonb',
      'p_organisation_id, p_review_id', 'stable'),
    ('decide_pay_review',
      'p_organisation_id uuid, p_review_id uuid, p_decision text, p_no_approver_known boolean default false',
      'uuid, uuid, text, boolean', 'integer',
      'p_organisation_id, p_review_id, p_decision, p_no_approver_known', 'volatile')
  ) as t (name, args, types, result, call, volatility)
  loop
    execute format('create function public.%I(%s) returns %s language sql %s security invoker
      set search_path = '''' as $f$ select private.%I(%s) $f$',
      r.name, r.args, r.result, r.volatility, r.name, r.call);
    execute format('revoke all on function private.%I(%s) from public, anon, service_role', r.name, r.types);
    execute format('grant execute on function private.%I(%s) to authenticated', r.name, r.types);
    execute format('revoke all on function public.%I from public, anon, service_role', r.name);
    execute format('grant execute on function public.%I to authenticated', r.name);
  end loop;
end;
$api$;
revoke all on function private.pay_reviews_scope(uuid, text[]) from public, anon, authenticated, service_role;

-- One pay rate a person in one transaction: longer than the Data API's 8 seconds for a large review.
alter function public.propose_pay_review(uuid, text, date, text, uuid[], integer, bigint)
  set statement_timeout = '60s';
alter function public.decide_pay_review(uuid, uuid, text, boolean) set statement_timeout = '60s';

drop function private.patch_once(regprocedure, text, text);
