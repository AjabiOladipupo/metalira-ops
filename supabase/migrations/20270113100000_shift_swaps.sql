-- Slice 3.1 (docs/PHASE_12_WAVE_3.md "3.1 Shift swaps and open shifts"): a worker offers or swaps their own shift,
-- or asks for an open shift a manager posted; whoever can change that rota approves. Off until a company
-- switches it on.
--
--   shift_offers   a shift somebody wants to give away or swap, or an open place a manager posted.
--   shift_claims   who asked for it, and what was decided.
--
-- There is no second set of rota rules. An approval takes people off with private.remove_assignment and puts
-- them on with private.assign_worker_to_shift, as the manager approving. Who may ask, and every preview,
-- makes the same writes and rolls them back. What this adds: mapped to the site, enough notice, not
-- started, nobody clocked in yet.
--
-- Error codes: MLSH0 not through Lira; MLSH1 swaps are off; MLSH2 no longer open; MLSH3 too late; MLSH4 can't
-- take the shift; MLSH5 your own request; MLSH6 already offered or asked; MLSH7 not a published shift of
-- yours; MLSH8 a limit; MLSH9 already clocked in.

set local lock_timeout = '5s';

alter table public.organisations
  add column shift_swaps_enabled boolean not null default false,
  add column shift_swap_notice_hours integer not null default 12
    constraint organisations_shift_swap_notice_range check (shift_swap_notice_hours between 0 and 336);

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.shift_offers (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  kind text not null constraint shift_offers_kind_value check (kind in ('give', 'swap', 'open')),
  site_id uuid not null,
  post_id uuid not null,
  shift_id uuid not null,
  shift_date date not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  from_worker_id uuid,
  from_assignment_id uuid,
  status text not null default 'open'
    constraint shift_offers_status_value check (status in ('open', 'filled', 'withdrawn')),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  closed_at timestamptz,
  closed_by uuid,
  constraint shift_offers_organisation_id_id_key unique (organisation_id, id),
  constraint shift_offers_from check (
    (kind = 'open') = (from_worker_id is null) and (from_worker_id is null) = (from_assignment_id is null)
  ),
  constraint shift_offers_closed check ((status = 'open') = (closed_at is null)),
  constraint shift_offers_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint shift_offers_shift_fkey foreign key (organisation_id, shift_id, site_id, shift_date)
    references public.shifts (organisation_id, id, site_id, shift_date),
  constraint shift_offers_worker_fkey foreign key (organisation_id, from_worker_id)
    references public.workers (organisation_id, id),
  constraint shift_offers_assignment_fkey foreign key (organisation_id, from_assignment_id)
    references public.shift_assignments (organisation_id, id)
);
create unique index shift_offers_one_per_assignment on public.shift_offers (from_assignment_id)
  where status = 'open';
create unique index shift_offers_one_open_shift on public.shift_offers (shift_id)
  where status = 'open' and kind = 'open';
create index shift_offers_org_idx on public.shift_offers (organisation_id, status, starts_at);
create index shift_offers_worker_idx on public.shift_offers (from_worker_id);
comment on table public.shift_offers is
  'Shifts offered to give away or swap, and open places a manager posted (slice 3.1). Written only by the database''s own functions; never deleted.';

create table public.shift_claims (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  offer_id uuid not null,
  worker_id uuid not null,
  swap_assignment_id uuid,
  -- proposed: a swap waiting for the person who offered; waiting: for the manager.
  status text not null constraint shift_claims_status_value check (
    status in ('proposed', 'waiting', 'approved', 'declined', 'refused', 'withdrawn', 'not_chosen')),
  reason text constraint shift_claims_reason_text check (
    reason = btrim(reason) and char_length(reason) between 1 and 200
    and reason !~ '[\x01-\x1f\x7f-\x9f<>]' and reason !~* '(://|www\.)'
    and reason !~ '[0-9]([ -]*[0-9]){9,}'),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid,
  constraint shift_claims_organisation_id_id_key unique (organisation_id, id),
  constraint shift_claims_closed check ((status in ('proposed', 'waiting')) = (closed_at is null)),
  constraint shift_claims_offer_fkey foreign key (organisation_id, offer_id)
    references public.shift_offers (organisation_id, id),
  constraint shift_claims_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint shift_claims_swap_fkey foreign key (organisation_id, swap_assignment_id)
    references public.shift_assignments (organisation_id, id)
);
create unique index shift_claims_one_live on public.shift_claims (offer_id, worker_id)
  where status in ('proposed', 'waiting');
create index shift_claims_org_idx on public.shift_claims (organisation_id, offer_id);
create index shift_claims_worker_idx on public.shift_claims (worker_id);
comment on table public.shift_claims is
  'Who asked for an offered or open shift, and what was decided (slice 3.1). Never deleted.';

create function private.shift_swap_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Shift requests are kept as history: they are never deleted.' using errcode = 'MLSH2';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Access
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('shift_offers', '{roster}', '{roster}', 'from_worker_id', true),
  ('shift_claims', '{roster}', '{roster}', 'worker_id', true);

do $guards$
declare
  t text;
begin
  foreach t in array array['shift_offers', 'shift_claims'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t || '_area_del', t);
    execute format('create trigger %I before delete on public.%I for each row
      when (not private.deleting_company_row(old.organisation_id))
      execute function private.shift_swap_history()', t || '_guard', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
      from unnest(array[t || '_area_ins', t || '_area_upd', t || '_area_del', t || '_guard', t || '_no_truncate']) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''roster''])))', t || '_area', t);
  end loop;
end;
$guards$;

-- The rota's own editors read the rows (and the company's copy of its data). Workers, supervisors and line
-- managers read through the functions below.
create policy shift_offers_select on public.shift_offers for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager']))
  or site_id in (select private.hr_office_site_ids()));
create policy shift_claims_select on public.shift_claims for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager']))
  or offer_id in (select o.id from public.shift_offers o where o.site_id in (select private.hr_office_site_ids())));

-- ---------------------------------------------------------------------------------------------
-- 3. Change history
-- ---------------------------------------------------------------------------------------------

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background) values
  ('part', 'shift_offers', '{roster}', true, 'rota', false),
  ('part', 'shift_claims', '{roster}', true, 'rota', false);
insert into private.audit_database_events (name)
select n from regexp_split_to_table('shift_swap.offered shift_swap.open_posted shift_swap.offer_withdrawn
shift_swap.asked shift_swap.accepted shift_swap.refused shift_swap.ask_withdrawn shift_swap.approved
shift_swap.declined', '\s+') n;

-- ---------------------------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------------------------

create function private.shift_swaps_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira can''t offer, take or approve shifts. Do it on screen.' using errcode = 'MLSH0';
  end if;
end;
$$;

-- private.log_audit_impl takes managers only; a worker's own request is written the same way.
create function private.shift_audit(
  p_organisation_id uuid, p_action text, p_entity text, p_entity_id uuid, p_before jsonb, p_after jsonb,
  p_reason text
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (p_organisation_id, auth.uid(), p_action, p_entity, p_entity_id, private.audit_redact(p_before),
    private.audit_redact(p_after), nullif(btrim(p_reason), ''))
$$;

create function private.shift_swaps_assert_on(p_organisation_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_hours integer;
begin
  select o.shift_swap_notice_hours into v_hours
  from public.organisations o
  where o.id = p_organisation_id and o.shift_swaps_enabled and o.shifts_enabled;
  if v_hours is null then
    raise exception 'Shift swaps are switched off for this company.' using errcode = 'MLSH1';
  end if;
  return v_hours;
end;
$$;

-- The signed-in person's own employee record here (a worker login, or a manager's accepted link).
create function private.shift_swap_me(p_organisation_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select w.id from public.workers w
  where w.organisation_id = p_organisation_id and w.status = 'active'
    and w.id in (select private.my_self_worker_ids())
  limit 1
$$;

create function private.shift_swap_me_required(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid;
begin
  if private.session_uid() is not null then
    v_me := private.shift_swap_me(p_organisation_id);
  end if;
  if v_me is null then
    raise exception 'Sign in to the worker app to swap shifts.' using errcode = '42501';
  end if;
  return v_me;
end;
$$;

create function private.shift_worker_name(p_worker_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select w.first_name || ' ' || w.last_name from public.workers w where w.id = p_worker_id
$$;

-- In the newest published rota of its site and week: what the worker has been told.
create function private.shift_is_published(p_assignment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select exists (select 1 from jsonb_array_elements(p.snapshot) x where x ->> 'a' = a.id::text)
    from public.shift_assignments a
    join public.roster_publications p
      on p.organisation_id = a.organisation_id and p.site_id = a.site_id
      and p.week_start = a.shift_date - (extract(isodow from a.shift_date)::integer - 1)
    where a.id = p_assignment_id and a.status = 'assigned'
    order by p.version desc
    limit 1
  ), false)
$$;

create function private.shift_offer_live(p_offer public.shift_offers)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_offer.status = 'open' and p_offer.starts_at > now() and (
    p_offer.kind = 'open'
    or exists (select 1 from public.shift_assignments a
      where a.id = p_offer.from_assignment_id and a.status = 'assigned')
  )
$$;

-- Why these moves can't be made, or null. p_leaving: assignments to take off. p_joining:
-- [{"w": worker, "p": post, "d": date}] to put on. The writes are the rota's own, so its guard and triggers
-- decide, and every one of them is rolled back. The person asking is not the one who would make the change,
-- so it runs with nobody signed in (their own-shift rule is for the manager who approves).
create function private.shift_moves_problem(
  p_organisation_id uuid, p_leaving uuid[], p_joining jsonb, p_caller uuid
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_move record;
  v_leave uuid;
  -- Whose move is being made; kept when the writes are rolled back.
  v_who uuid;
  v_code text;
  v_message text;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    foreach v_leave in array p_leaving loop
      select a.worker_id into v_who from public.shift_assignments a where a.id = v_leave;
      update public.shift_assignments a
      set status = 'removed', removed_at = now()
      where a.organisation_id = p_organisation_id and a.id = v_leave and a.status = 'assigned';
    end loop;
    for v_move in
      select (x ->> 'w')::uuid as worker_id, (x ->> 'p')::uuid as post_id, (x ->> 'd')::date as day
      from jsonb_array_elements(p_joining) x
    loop
      v_who := v_move.worker_id;
      insert into public.shift_assignments (
        organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at
      )
      select p_organisation_id, s.id, s.site_id, s.shift_date, v_move.worker_id, now(), now() + interval '1 minute'
      from public.shifts s
      where s.id = private.materialise_shift(p_organisation_id, v_move.post_id, v_move.day);
    end loop;
    raise exception using errcode = 'ZZ999';
  exception
    when sqlstate 'ZZ999' then
      return null;
    when others then
      get stacked diagnostics v_code = returned_sqlstate, v_message = message_text;
      if not (v_code = '23P01' or v_code like 'ML%' or v_code = 'P0002') then
        raise;
      end if;
      -- A colleague's leave, shifts and last day are theirs: the person asking is told only that
      -- it can't be done. The manager's preview keeps the reason.
      if v_who is distinct from p_caller then
        return 'Your colleague can''t take that shift.';
      end if;
      return case when v_code = '23P01' then 'Already on an overlapping shift.' else v_message end;
  end;
end;
$$;

-- The moves one claim makes, as told to p_caller (one of the two people).
create function private.shift_claim_problem(
  p_organisation_id uuid, p_offer public.shift_offers, p_worker_id uuid, p_swap uuid, p_caller uuid
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_back_site uuid;
  v_back_date date;
  v_back_post uuid;
begin
  if not private.mapped_to_site(p_organisation_id, p_worker_id, p_offer.site_id, p_offer.shift_date) then
    return case when p_worker_id = p_caller then 'Not mapped to this site.'
      else 'Your colleague can''t take that shift.' end;
  end if;
  if p_swap is not null then
    select a.site_id, a.shift_date, s.post_id into v_back_site, v_back_date, v_back_post
    from public.shift_assignments a
    join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
    where a.organisation_id = p_organisation_id and a.id = p_swap;
    if v_back_site is null
      or not private.mapped_to_site(p_organisation_id, p_offer.from_worker_id, v_back_site, v_back_date) then
      return 'Your colleague can''t take that shift.';
    end if;
  end if;
  return private.shift_moves_problem(
    p_organisation_id,
    array_remove(array[p_offer.from_assignment_id, p_swap], null),
    jsonb_build_array(jsonb_build_object('w', p_worker_id, 'p', p_offer.post_id, 'd', p_offer.shift_date))
      || case when p_swap is null then '[]'::jsonb else jsonb_build_array(
        jsonb_build_object('w', p_offer.from_worker_id, 'p', v_back_post, 'd', v_back_date)) end,
    p_caller
  );
end;
$$;

-- May this signed-in manager make every change the claim asks for on the rota? Never their own.
create function private.shift_can_decide(
  p_organisation_id uuid, p_offer public.shift_offers, p_worker_id uuid, p_swap uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and p_worker_id not in (select private.my_identity_worker_ids())
    and coalesce(p_offer.from_worker_id not in (select private.my_identity_worker_ids()), true)
    and private.roster_may_assign(p_organisation_id, p_worker_id, p_offer.site_id)
    and (p_offer.from_worker_id is null
      or private.roster_may_assign(p_organisation_id, p_offer.from_worker_id, p_offer.site_id))
    and (p_swap is null or coalesce((
      select private.roster_may_assign(p_organisation_id, p_worker_id, a.site_id)
        and private.roster_may_assign(p_organisation_id, p_offer.from_worker_id, a.site_id)
      from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.id = p_swap
    ), false))
$$;

create function private.shift_pay_type(p_organisation_id uuid, p_worker_id uuid, p_date date)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select r.pay_type::text from public.pay_rates r
  where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
    and r.effective_from <= p_date and (r.effective_to is null or r.effective_to >= p_date)
  order by r.effective_from desc limit 1
$$;

-- The days of the week beyond the working week (the latest ones, as payroll takes them) on which the
-- person is on monthly pay.
create function private.shift_extra_dates(p_organisation_id uuid, p_worker_id uuid, p_monday date)
returns date[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(x.shift_date order by x.shift_date), '{}')
  from (
    select d.shift_date, row_number() over (order by d.shift_date) as n
    from (
      select distinct a.shift_date
      from public.shift_assignments a
      join public.sites s on s.organisation_id = a.organisation_id and s.id = a.site_id
      where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id and a.status = 'assigned'
        and a.shift_date between p_monday and p_monday + 6
        and (s.kind = 'client' or exists (
          select 1 from private.office_rota_ranges(p_organisation_id) r
          where r.site_id = a.site_id and a.shift_date between r.from_date and r.to_date
        ))
    ) d
  ) x
  where x.n > (select o.work_days_per_week from public.organisations o where o.id = p_organisation_id)
    and private.shift_pay_type(p_organisation_id, p_worker_id, x.shift_date) = 'monthly'
$$;

create function private.shift_holiday_between(p_organisation_id uuid, p_from date, p_to date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.public_holidays h
    where h.organisation_id = p_organisation_id and h.removed_at is null
      and h.holiday_date between p_from and p_to)
$$;

-- Makes the changes, as the signed-in manager, with the rota's own functions. Returns the new assignments and
-- what would now cost more: [{"kind": "extra_day" | "paid_day", "w", "name", "date", "from_name", "minutes",
-- "holiday"}], or [{"neutral": true}] for someone who may not be told a pay type.
create function private.apply_shift_claim(
  p_organisation_id uuid, p_offer public.shift_offers, p_worker_id uuid, p_swap uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_back_date date;
  v_back_post uuid;
  v_back_site uuid;
  v_gone uuid[] := array_remove(array[p_offer.from_assignment_id, p_swap], null);
  v_added uuid[];
  v_reason text := case p_offer.kind when 'swap' then 'Shift swap' else 'Shift given to a colleague' end;
  v_weeks jsonb;
  v_before jsonb := '[]';
  v_extra jsonb := '[]';
  v_week record;
  v_after date[];
  v_type text;
  v_site uuid;
  v_id uuid;
begin
  if p_swap is not null then
    select a.shift_date, s.post_id, a.site_id into v_back_date, v_back_post, v_back_site
    from public.shift_assignments a
    join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
    where a.organisation_id = p_organisation_id and a.id = p_swap;
  end if;
  -- The exclusive roster lock first, sites in order: assigning takes it shared and publishing
  -- exclusive, and two approvals must not each wait to raise theirs.
  for v_site in
    select distinct x from unnest(array_remove(array[p_offer.site_id, v_back_site], null)) x order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended('roster_copy:' || v_site::text, 0));
  end loop;
  -- A clock-in holds its assignment while it is written, so it is waited for, then seen.
  perform 1 from public.shift_assignments a
  where a.organisation_id = p_organisation_id and a.id = any (v_gone)
  order by a.id for update;
  if exists (
    select 1 from public.punches p
    where p.organisation_id = p_organisation_id and p.shift_assignment_id = any (v_gone)
  ) then
    raise exception 'Somebody has already clocked in for this shift.' using errcode = 'MLSH9';
  end if;
  -- Each person and week touched.
  select jsonb_agg(distinct jsonb_build_object('w', x.w, 'date', x.d - (extract(isodow from x.d)::integer - 1)))
  into v_weeks
  from (
    values (p_worker_id, p_offer.shift_date), (p_offer.from_worker_id, p_offer.shift_date),
      (p_worker_id, v_back_date), (p_offer.from_worker_id, v_back_date)
  ) x(w, d)
  where x.w is not null and x.d is not null;
  for v_week in
    select (e ->> 'w')::uuid as w, (e ->> 'date')::date as monday
    from jsonb_array_elements(v_weeks) with ordinality as t(e, n) order by n
  loop
    v_before := v_before || to_jsonb(cardinality(
      private.shift_extra_dates(p_organisation_id, v_week.w, v_week.monday)));
  end loop;

  foreach v_id in array v_gone loop
    perform private.remove_assignment(p_organisation_id, v_id, v_reason);
  end loop;
  v_added := array[(private.assign_worker_to_shift(
    p_organisation_id, p_offer.post_id, p_offer.shift_date, p_worker_id) ->> 'assignment_id')::uuid];
  if p_swap is not null then
    v_added := v_added || (private.assign_worker_to_shift(
      p_organisation_id, v_back_post, v_back_date, p_offer.from_worker_id) ->> 'assignment_id')::uuid;
  end if;

  for v_week in
    select (e ->> 'w')::uuid as w, (e ->> 'date')::date as monday, n
    from jsonb_array_elements(v_weeks) with ordinality as t(e, n) order by n
  loop
    v_after := private.shift_extra_dates(p_organisation_id, v_week.w, v_week.monday);
    if cardinality(v_after) > (v_before ->> (v_week.n::integer - 1))::integer then
      v_extra := v_extra || jsonb_build_object(
        'kind', 'extra_day', 'w', v_week.w, 'name', private.shift_worker_name(v_week.w),
        'date', v_after[cardinality(v_after)], 'from_name', null, 'minutes', null,
        'holiday', private.shift_holiday_between(p_organisation_id, v_week.monday, v_week.monday + 6));
    end if;
  end loop;

  -- A give away from a monthly salary to someone paid by the day or hour: the salary stays and the
  -- day is paid as well. (By the day, not again for a day they already work.)
  if p_offer.kind = 'give'
    and private.shift_pay_type(p_organisation_id, p_offer.from_worker_id, p_offer.shift_date) = 'monthly' then
    v_type := private.shift_pay_type(p_organisation_id, p_worker_id, p_offer.shift_date);
    if v_type = 'hourly' or (v_type = 'daily' and not exists (
      select 1 from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id and a.status = 'assigned'
        and a.shift_date = p_offer.shift_date and not (a.id = any (v_added))
    )) then
      v_extra := v_extra || jsonb_build_object(
        'kind', 'paid_day', 'w', p_worker_id, 'name', private.shift_worker_name(p_worker_id),
        'date', p_offer.shift_date, 'from_name', private.shift_worker_name(p_offer.from_worker_id),
        'minutes', (extract(epoch from p_offer.ends_at - p_offer.starts_at) / 60)::integer,
        'holiday', private.shift_holiday_between(p_organisation_id, p_offer.shift_date, p_offer.shift_date));
    end if;
  end if;

  -- 12.9: who is salaried and who is paid by the day or hour is told only to those who may name a pay
  -- type. Anyone else approving learns that it costs more, and nothing about whom.
  if jsonb_array_length(v_extra) > 0
    and not coalesce(private.may_name_pay_type(p_organisation_id), false) then
    v_extra := jsonb_build_array(jsonb_build_object('neutral', true));
  end if;

  return jsonb_build_object('removed', to_jsonb(v_gone), 'added', to_jsonb(v_added), 'extra', v_extra);
end;
$$;

-- A new version of each published week the change touches: the last one with only these shifts changed, so
-- nothing a manager has not published yet goes out with it. Returns {site: publication}.
create function private.publish_shift_changes(p_organisation_id uuid, p_removed uuid[], p_added uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_week record;
  v_prev public.roster_publications%rowtype;
  v_snapshot jsonb;
  v_open integer;
  v_id uuid;
  v_out jsonb := '{}';
begin
  for v_week in
    select distinct a.site_id, a.shift_date - (extract(isodow from a.shift_date)::integer - 1) as week_start
    from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.id = any (p_removed || p_added)
  loop
    perform pg_advisory_xact_lock(hashtextextended('roster_copy:' || v_week.site_id::text, 0));
    select * into v_prev from public.roster_publications p
    where p.organisation_id = p_organisation_id and p.site_id = v_week.site_id
      and p.week_start = v_week.week_start
    order by p.version desc limit 1;
    continue when v_prev.id is null;
    select coalesce(jsonb_agg(x.e order by x.e ->> 'd', x.e ->> 'from', x.e ->> 'a'), '[]') into v_snapshot
    from (
      select e from jsonb_array_elements(v_prev.snapshot) e
      where not ((e ->> 'a')::uuid = any (p_removed))
      union all
      select e from jsonb_array_elements(
        private.roster_week_snapshot(p_organisation_id, v_week.site_id, v_week.week_start)) e
      where (e ->> 'a')::uuid = any (p_added)
    ) x;
    select coalesce(sum(greatest(r.required_count - coalesce(c.n, 0), 0)), 0)::integer into v_open
    from private.required_shifts(p_organisation_id, v_week.week_start, v_week.week_start + 6) r
    left join lateral (
      select count(*) as n from jsonb_array_elements(v_snapshot) e
      where (e ->> 'p')::uuid = r.post_id and (e ->> 'd')::date = r.shift_date
    ) c on true
    where r.site_id = v_week.site_id;
    insert into public.roster_publications (
      organisation_id, site_id, week_start, version, snapshot, assigned_count, open_count
    )
    values (p_organisation_id, v_week.site_id, v_week.week_start, 1, v_snapshot,
      jsonb_array_length(v_snapshot), v_open)
    returning id into v_id;
    perform private.shift_audit(
      p_organisation_id, 'roster.published', 'roster_publications', v_id, null,
      jsonb_build_object('site_id', v_week.site_id, 'week_start', v_week.week_start, 'shift_swap', true), null);
    v_out := v_out || jsonb_build_object(v_week.site_id, v_id);
  end loop;
  return v_out;
end;
$$;

-- A shift as the screens and notices show it.
create function private.shift_swap_shift(
  p_site_id uuid, p_post_id uuid, p_date date, p_starts timestamptz, p_ends timestamptz
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('date', p_date, 'starts_at', p_starts, 'ends_at', p_ends,
    'post_name', (select p.name from public.posts p where p.id = p_post_id),
    'site_name', (select s.name from public.sites s where s.id = p_site_id))
$$;

create function private.shift_swap_assignment(p_assignment_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.shift_swap_shift(a.site_id, s.post_id, a.shift_date, a.starts_at, a.ends_at)
  from public.shift_assignments a
  join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
  where a.id = p_assignment_id
$$;

create function private.shift_member_sees_roster(p_custom_role_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_custom_role_id is null or exists (
    select 1 from public.custom_roles r where r.id = p_custom_role_id and 'roster' = any (r.areas))
$$;

-- Who to email that something is waiting: the line manager both people share when that person can sign in,
-- else operations managers, else owners and admins. Never one of the two people.
create function private.shift_swap_approvers(p_organisation_id uuid, p_workers uuid[])
returns uuid[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_users uuid[];
  v_keys integer;
  v_membership uuid;
  v_worker uuid;
begin
  select count(distinct (w.line_manager_membership_id, w.line_manager_worker_id)),
    (array_agg(w.line_manager_membership_id))[1], (array_agg(w.line_manager_worker_id))[1]
  into v_keys, v_membership, v_worker
  from public.workers w
  where w.organisation_id = p_organisation_id and w.id = any (p_workers);
  if v_keys = 1 then
    select array_agg(m.user_id) into v_users
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and (m.id = v_membership or (v_worker is not null and m.worker_id = v_worker))
      and m.role::text <> 'worker'
      and private.shift_member_sees_roster(m.custom_role_id)
      and coalesce(not (m.worker_id = any (p_workers)), true);
  end if;
  foreach v_keys in array array[1, 2] loop
    exit when v_users is not null;
    select (array_agg(m.user_id order by m.created_at, m.id))[1:5] into v_users
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.packs::text[] && case v_keys when 1 then array['ops_manager'] else array['owner', 'admin'] end
      and private.shift_member_sees_roster(m.custom_role_id)
      and coalesce(not (m.worker_id = any (p_workers)), true);
  end loop;
  return coalesce(v_users, '{}');
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. The company's switch
-- ---------------------------------------------------------------------------------------------

create function private.set_shift_swap_settings(p_organisation_id uuid, p_enabled boolean, p_notice_hours integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.shift_swaps_not_lira();
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t change this.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['roster']);
  if p_enabled is null or p_notice_hours is null or p_notice_hours not between 0 and 336 then
    raise exception 'Give the notice in hours, from 0 to 336.' using errcode = '22023';
  end if;
  update public.organisations o
  set shift_swaps_enabled = p_enabled, shift_swap_notice_hours = p_notice_hours
  where o.id = p_organisation_id
    and (o.shift_swaps_enabled, o.shift_swap_notice_hours) is distinct from (p_enabled, p_notice_hours);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. The worker's side
-- ---------------------------------------------------------------------------------------------

create function private.offer_shift(p_organisation_id uuid, p_assignment_id uuid, p_kind text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid;
  v_hours integer;
  v_a record;
  v_req record;
  v_id uuid;
begin
  perform private.shift_swaps_not_lira();
  v_me := private.shift_swap_me_required(p_organisation_id);
  perform set_config('metalira.audit_channel', 'worker_app', true);
  v_hours := private.shift_swaps_assert_on(p_organisation_id);
  if p_kind is null or p_kind not in ('give', 'swap') then
    raise exception 'Choose to give the shift away or swap it.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shift_swap:' || v_me::text, 0));
  select a.*, s.post_id into v_a
  from public.shift_assignments a
  join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
  where a.organisation_id = p_organisation_id and a.id = p_assignment_id and a.worker_id = v_me
    and a.status = 'assigned' and s.status = 'open';
  if v_a.id is null or not private.shift_is_published(p_assignment_id) then
    raise exception 'That isn''t one of your published shifts. Reload the page.' using errcode = 'MLSH7';
  end if;
  -- The post's hours as they are now: what the published rota shows and what a taker would get.
  select * into v_req from private.post_day_requirement(p_organisation_id, v_a.post_id, v_a.shift_date);
  if v_req.requirement_id is null then
    raise exception 'That shift is no longer staffed. Ask your supervisor.' using errcode = 'MLSH7';
  end if;
  if least(v_a.starts_at, v_req.starts_at) < now() + make_interval(hours => v_hours) then
    raise exception 'Too late to offer this shift: it needs % hours'' notice.', v_hours using errcode = 'MLSH3';
  end if;
  if exists (select 1 from public.shift_offers o where o.from_assignment_id = p_assignment_id and o.status = 'open') then
    raise exception 'You have already offered this shift.' using errcode = 'MLSH6';
  end if;
  if (select count(*) from public.shift_offers o
      where o.organisation_id = p_organisation_id and o.from_worker_id = v_me and o.status = 'open'
        and o.starts_at > now()) >= 10
    or (select count(*) from public.shift_offers o
      where o.organisation_id = p_organisation_id and o.from_worker_id = v_me
        and o.created_at > now() - interval '1 day') >= 20 then
    raise exception 'That''s the most shifts you can offer for now.' using errcode = 'MLSH8';
  end if;
  insert into public.shift_offers (
    organisation_id, kind, site_id, post_id, shift_id, shift_date, starts_at, ends_at,
    from_worker_id, from_assignment_id, created_by
  )
  values (p_organisation_id, p_kind, v_a.site_id, v_a.post_id, v_a.shift_id, v_a.shift_date, v_req.starts_at,
    v_req.ends_at, v_me, p_assignment_id, private.session_uid())
  returning id into v_id;
  perform private.shift_audit(p_organisation_id, 'shift_swap.offered', 'shift_offers', v_id, null,
    jsonb_build_object('worker_id', v_me, 'kind', p_kind, 'shift_date', v_a.shift_date, 'site_id', v_a.site_id), null);
  return v_id;
end;
$$;

create function private.withdraw_shift_offer(p_organisation_id uuid, p_offer_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_offer public.shift_offers%rowtype;
begin
  perform private.shift_swaps_not_lira();
  if private.session_uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select * into v_offer from public.shift_offers o
  where o.organisation_id = p_organisation_id and o.id = p_offer_id for update;
  if v_offer.id is null or v_offer.status <> 'open' then
    raise exception 'This request is no longer open. Reload the page.' using errcode = 'MLSH2';
  end if;
  -- The person who offered it, or whoever can change that rota.
  if v_offer.from_worker_id is distinct from private.shift_swap_me(p_organisation_id) or v_offer.from_worker_id is null then
    perform private.assert_any_area_visible(p_organisation_id, array['roster', 'team']);
    if not (
      coalesce(private.roster_site_scope(p_organisation_id, v_offer.site_id) in ('all', 'office'), false)
      or coalesce(private.roster_site_scope(p_organisation_id, v_offer.site_id) = 'team' and v_offer.kind = 'open', false)
      or (v_offer.from_worker_id is not null
        and private.roster_may_assign(p_organisation_id, v_offer.from_worker_id, v_offer.site_id))
    ) then
      raise exception 'Your role can''t change this rota.' using errcode = '42501';
    end if;
  end if;
  update public.shift_offers o
  set status = 'withdrawn', closed_at = now(), closed_by = private.session_uid()
  where o.id = p_offer_id;
  update public.shift_claims c
  set status = 'not_chosen', closed_at = now(), closed_by = private.session_uid()
  where c.offer_id = p_offer_id and c.status in ('proposed', 'waiting');
  perform private.shift_audit(p_organisation_id, 'shift_swap.offer_withdrawn', 'shift_offers', p_offer_id, null,
    jsonb_build_object('worker_id', v_offer.from_worker_id, 'shift_date', v_offer.shift_date,
      'site_id', v_offer.site_id), null);
end;
$$;

create function private.claim_shift(p_organisation_id uuid, p_offer_id uuid, p_swap_assignment_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid;
  v_hours integer;
  v_offer public.shift_offers%rowtype;
  v_problem text;
  v_back_starts timestamptz;
  v_id uuid;
begin
  perform private.shift_swaps_not_lira();
  v_me := private.shift_swap_me_required(p_organisation_id);
  perform set_config('metalira.audit_channel', 'worker_app', true);
  v_hours := private.shift_swaps_assert_on(p_organisation_id);
  perform pg_advisory_xact_lock(hashtextextended('shift_swap:' || v_me::text, 0));
  select * into v_offer from public.shift_offers o
  where o.organisation_id = p_organisation_id and o.id = p_offer_id for update;
  if v_offer.id is null or not private.shift_offer_live(v_offer) or v_offer.from_worker_id is not distinct from v_me then
    raise exception 'This shift is no longer open. Reload the page.' using errcode = 'MLSH2';
  end if;
  if (v_offer.kind = 'swap') <> (p_swap_assignment_id is not null) then
    raise exception 'Choose one of your shifts to swap, or none for this request.' using errcode = '22023';
  end if;
  -- Open shifts may be taken until they start; a swap or a give away needs the company's notice.
  if v_offer.kind <> 'open' and v_offer.starts_at < now() + make_interval(hours => v_hours) then
    raise exception 'Too late to ask for this shift: it needs % hours'' notice.', v_hours using errcode = 'MLSH3';
  end if;
  if p_swap_assignment_id is not null then
    select a.starts_at into v_back_starts from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.id = p_swap_assignment_id and a.worker_id = v_me
      and a.status = 'assigned';
    if v_back_starts is null or not private.shift_is_published(p_swap_assignment_id) then
      raise exception 'That isn''t one of your published shifts. Reload the page.' using errcode = 'MLSH7';
    end if;
    if v_back_starts < now() + make_interval(hours => v_hours) then
      raise exception 'Too late to swap that shift: it needs % hours'' notice.', v_hours using errcode = 'MLSH3';
    end if;
  end if;
  if exists (select 1 from public.shift_claims c
      where c.offer_id = p_offer_id and c.worker_id = v_me and c.status in ('proposed', 'waiting')) then
    raise exception 'You have already asked for this shift.' using errcode = 'MLSH6';
  end if;
  if (select count(*) from public.shift_claims c
      join public.shift_offers o on o.id = c.offer_id
      where c.organisation_id = p_organisation_id and c.worker_id = v_me and c.status in ('proposed', 'waiting')
        and o.status = 'open' and o.starts_at > now()) >= 20
    or (select count(*) from public.shift_claims c
      where c.organisation_id = p_organisation_id and c.worker_id = v_me
        and c.created_at > now() - interval '1 day') >= 40 then
    raise exception 'That''s the most shifts you can ask for at once.' using errcode = 'MLSH8';
  end if;
  v_problem := private.shift_claim_problem(p_organisation_id, v_offer, v_me, p_swap_assignment_id, v_me);
  if v_problem is not null then
    raise exception '%', case when v_problem = 'Your colleague can''t take that shift.' then v_problem
      else 'You can''t take this shift. ' || v_problem end using errcode = 'MLSH4';
  end if;
  insert into public.shift_claims (organisation_id, offer_id, worker_id, swap_assignment_id, status)
  values (p_organisation_id, p_offer_id, v_me, p_swap_assignment_id,
    case v_offer.kind when 'swap' then 'proposed' else 'waiting' end)
  returning id into v_id;
  perform private.shift_audit(p_organisation_id, 'shift_swap.asked', 'shift_claims', v_id, null,
    jsonb_build_object('worker_id', v_me, 'offer_id', p_offer_id, 'shift_date', v_offer.shift_date,
      'site_id', v_offer.site_id), null);
  return v_id;
end;
$$;

create function private.answer_shift_swap(p_organisation_id uuid, p_claim_id uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid;
  v_hours integer;
  v_claim public.shift_claims%rowtype;
  v_offer public.shift_offers%rowtype;
  v_problem text;
begin
  perform private.shift_swaps_not_lira();
  v_me := private.shift_swap_me_required(p_organisation_id);
  perform set_config('metalira.audit_channel', 'worker_app', true);
  v_hours := private.shift_swaps_assert_on(p_organisation_id);
  select * into v_claim from public.shift_claims c
  where c.organisation_id = p_organisation_id and c.id = p_claim_id;
  select * into v_offer from public.shift_offers o
  where o.organisation_id = p_organisation_id and o.id = v_claim.offer_id for update;
  select * into v_claim from public.shift_claims c where c.id = p_claim_id for update;
  if v_offer.id is null or v_offer.from_worker_id is distinct from v_me or v_claim.status <> 'proposed' then
    raise exception 'This request is no longer waiting for you. Reload the page.' using errcode = 'MLSH2';
  end if;
  if p_accept is null then
    raise exception 'Choose yes or no.' using errcode = '22023';
  end if;
  if p_accept then
    if not private.shift_offer_live(v_offer) or v_offer.starts_at < now() + make_interval(hours => v_hours) then
      raise exception 'Too late to accept: the shift needs % hours'' notice.', v_hours using errcode = 'MLSH3';
    end if;
    v_problem := private.shift_claim_problem(
      p_organisation_id, v_offer, v_claim.worker_id, v_claim.swap_assignment_id, v_me);
    if v_problem is not null then
      raise exception '%', case when v_problem = 'Your colleague can''t take that shift.' then v_problem
        else 'This swap can''t be made. ' || v_problem end using errcode = 'MLSH4';
    end if;
  end if;
  update public.shift_claims c
  set status = case when p_accept then 'waiting' else 'refused' end,
    closed_at = case when p_accept then null else now() end,
    closed_by = case when p_accept then null else private.session_uid() end
  where c.id = p_claim_id;
  perform private.shift_audit(p_organisation_id,
    case when p_accept then 'shift_swap.accepted' else 'shift_swap.refused' end, 'shift_claims', p_claim_id, null,
    jsonb_build_object('worker_id', v_me, 'offer_id', v_offer.id, 'shift_date', v_offer.shift_date,
      'site_id', v_offer.site_id), null);
end;
$$;

create function private.withdraw_shift_claim(p_organisation_id uuid, p_claim_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid;
  v_claim public.shift_claims%rowtype;
begin
  perform private.shift_swaps_not_lira();
  v_me := private.shift_swap_me_required(p_organisation_id);
  perform set_config('metalira.audit_channel', 'worker_app', true);
  select * into v_claim from public.shift_claims c
  where c.organisation_id = p_organisation_id and c.id = p_claim_id and c.worker_id = v_me for update;
  if v_claim.id is null or v_claim.status not in ('proposed', 'waiting') then
    raise exception 'This request is no longer open. Reload the page.' using errcode = 'MLSH2';
  end if;
  update public.shift_claims c
  set status = 'withdrawn', closed_at = now(), closed_by = private.session_uid()
  where c.id = p_claim_id;
  perform private.shift_audit(p_organisation_id, 'shift_swap.ask_withdrawn', 'shift_claims', p_claim_id, null,
    jsonb_build_object('worker_id', v_me, 'offer_id', v_claim.offer_id), null);
end;
$$;

-- One offer or claim as a worker sees it. Names are those of the colleagues involved only.
create function private.shift_swap_claim_json(p_claim public.shift_claims)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', p_claim.id, 'status', p_claim.status, 'reason', p_claim.reason,
    'worker_name', private.shift_worker_name(p_claim.worker_id),
    'swap', case when p_claim.swap_assignment_id is not null
      then private.shift_swap_assignment(p_claim.swap_assignment_id) end)
$$;

create function private.my_shift_swaps(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid;
  v_org public.organisations%rowtype;
  v_today date;
  v_mine jsonb;
  v_available jsonb := '[]';
  v_offer public.shift_offers%rowtype;
  v_claim public.shift_claims%rowtype;
  v_seen integer := 0;
begin
  v_me := private.shift_swap_me_required(p_organisation_id);
  select * into v_org from public.organisations o where o.id = p_organisation_id;
  if not (v_org.shift_swaps_enabled and v_org.shifts_enabled) then
    return jsonb_build_object('enabled', false);
  end if;
  v_today := private.org_today(p_organisation_id);

  select coalesce(jsonb_agg(jsonb_build_object(
    'assignment_id', s.assignment_id,
    'shift', jsonb_build_object('date', s.shift_date, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
      'post_name', s.post_name, 'site_name', s.site_name),
    'can_offer', s.starts_at >= now() + make_interval(hours => v_org.shift_swap_notice_hours),
    'offer', (
      select jsonb_build_object('id', o.id, 'kind', o.kind, 'claims', coalesce((
        select jsonb_agg(private.shift_swap_claim_json(c) order by c.created_at, c.id)
        from public.shift_claims c
        where c.offer_id = o.id and c.status in ('proposed', 'waiting')), '[]'))
      from public.shift_offers o
      where o.from_assignment_id = s.assignment_id and o.status = 'open')
  ) order by s.starts_at), '[]') into v_mine
  from private.my_published_shifts(v_today, v_today + 61) s
  join public.shift_assignments a on a.id = s.assignment_id
  where s.organisation_id = p_organisation_id and a.worker_id = v_me and s.starts_at > now();

  for v_offer in
    select o.* from public.shift_offers o
    where o.organisation_id = p_organisation_id and o.status = 'open' and o.starts_at > now()
      and o.from_worker_id is distinct from v_me
      and private.mapped_to_site(p_organisation_id, v_me, o.site_id, o.shift_date)
    order by o.starts_at, o.id
    limit 100
  loop
    exit when v_seen >= 30;
    continue when not private.shift_offer_live(v_offer);
    select * into v_claim from public.shift_claims c
    where c.offer_id = v_offer.id and c.worker_id = v_me
    order by c.created_at desc, c.id desc limit 1;
    if v_claim.id is null or v_claim.status not in ('proposed', 'waiting') then
      continue when v_offer.kind <> 'open'
        and v_offer.starts_at < now() + make_interval(hours => v_org.shift_swap_notice_hours);
      -- A swap depends on the shift given back, so it is checked when one is chosen.
      continue when v_offer.kind <> 'swap'
        and private.shift_claim_problem(p_organisation_id, v_offer, v_me, null, v_me) is not null;
    end if;
    v_seen := v_seen + 1;
    v_available := v_available || jsonb_build_object(
      'id', v_offer.id, 'kind', v_offer.kind,
      'from_name', private.shift_worker_name(v_offer.from_worker_id),
      'shift', private.shift_swap_shift(v_offer.site_id, v_offer.post_id, v_offer.shift_date,
        v_offer.starts_at, v_offer.ends_at),
      'claim', case when v_claim.id is not null then private.shift_swap_claim_json(v_claim) end
    );
  end loop;

  return jsonb_build_object('enabled', true, 'notice_hours', v_org.shift_swap_notice_hours,
    'time_zone', coalesce(v_org.timezone, 'Africa/Lagos'), 'mine', v_mine, 'available', v_available);
end;
$$;

-- The person's own shifts that could be given back for a swap.
create function private.shift_swap_choices(p_organisation_id uuid, p_offer_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid;
  v_hours integer;
  v_offer public.shift_offers%rowtype;
  v_s record;
  v_out jsonb := '[]';
  v_today date;
begin
  v_me := private.shift_swap_me_required(p_organisation_id);
  v_hours := private.shift_swaps_assert_on(p_organisation_id);
  select * into v_offer from public.shift_offers o
  where o.organisation_id = p_organisation_id and o.id = p_offer_id;
  if v_offer.id is null or v_offer.kind <> 'swap' or v_offer.from_worker_id = v_me
    or not private.shift_offer_live(v_offer)
    or not private.mapped_to_site(p_organisation_id, v_me, v_offer.site_id, v_offer.shift_date) then
    return v_out;
  end if;
  v_today := private.org_today(p_organisation_id);
  for v_s in
    select s.* from private.my_published_shifts(v_today, v_today + 61) s
    join public.shift_assignments a on a.id = s.assignment_id
    where s.organisation_id = p_organisation_id and a.worker_id = v_me
      and s.starts_at >= now() + make_interval(hours => v_hours)
    order by s.starts_at
    limit 30
  loop
    continue when private.shift_claim_problem(
      p_organisation_id, v_offer, v_me, v_s.assignment_id, v_me) is not null;
    v_out := v_out || jsonb_build_object('assignment_id', v_s.assignment_id,
      'shift', jsonb_build_object('date', v_s.shift_date, 'starts_at', v_s.starts_at, 'ends_at', v_s.ends_at,
        'post_name', v_s.post_name, 'site_name', v_s.site_name));
  end loop;
  return v_out;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. The manager's side
-- ---------------------------------------------------------------------------------------------

create function private.post_open_shift(p_organisation_id uuid, p_post_id uuid, p_date date)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_site uuid;
  v_req record;
  v_shift uuid;
  v_id uuid;
begin
  perform private.shift_swaps_not_lira();
  select p.site_id into v_site from public.posts p
  where p.organisation_id = p_organisation_id and p.id = p_post_id;
  if v_site is null or p_date is null then
    raise exception 'That post wasn''t found.' using errcode = 'P0002';
  end if;
  perform private.require_site_roster_role(p_organisation_id, v_site);
  perform private.shift_swaps_assert_on(p_organisation_id);
  select * into v_req from private.post_day_requirement(p_organisation_id, p_post_id, p_date);
  if v_req.requirement_id is null or v_req.starts_at <= now() then
    raise exception 'That post has no shift still to start on that day.' using errcode = 'MLSH3';
  end if;
  -- People only see a published rota, so a shift they take must have somewhere to show.
  if not exists (
    select 1 from public.roster_publications r
    where r.organisation_id = p_organisation_id and r.site_id = v_site
      and r.week_start = p_date - (extract(isodow from p_date)::integer - 1)
  ) then
    raise exception 'Publish that week''s rota first, then post the open shift.' using errcode = 'MLSH7';
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('roster_copy:' || v_site::text, 0));
  v_shift := private.materialise_shift(p_organisation_id, p_post_id, p_date);
  if exists (select 1 from public.shifts s where s.id = v_shift and s.status <> 'open')
    or (select count(*) from public.shift_assignments a where a.shift_id = v_shift and a.status = 'assigned')
      >= v_req.required_count then
    raise exception 'That shift already has the people it needs.' using errcode = 'MLSH2';
  end if;
  if exists (select 1 from public.shift_offers o
      where o.shift_id = v_shift and o.status = 'open' and o.kind = 'open') then
    raise exception 'That shift is already posted.' using errcode = 'MLSH6';
  end if;
  insert into public.shift_offers (
    organisation_id, kind, site_id, post_id, shift_id, shift_date, starts_at, ends_at, created_by
  )
  values (p_organisation_id, 'open', v_site, p_post_id, v_shift, p_date, v_req.starts_at, v_req.ends_at,
    private.session_uid())
  returning id into v_id;
  perform private.shift_audit(p_organisation_id, 'shift_swap.open_posted', 'shift_offers', v_id, null,
    jsonb_build_object('shift_date', p_date, 'site_id', v_site), null);
  return v_id;
end;
$$;

-- Approve or decline. A dry run says what would happen and changes nothing:
-- {"problem": text or null, "extra": [{"w", "name", "week"}]}.
create function private.decide_shift_claim(
  p_organisation_id uuid, p_claim_id uuid, p_approve boolean, p_reason text, p_dry_run boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_claim public.shift_claims%rowtype;
  v_offer public.shift_offers%rowtype;
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  v_applied jsonb;
  v_publications jsonb;
  v_code text;
  v_message text;
  v_filled boolean;
  v_req record;
begin
  perform private.shift_swaps_not_lira();
  if private.session_uid() is null or p_approve is null then
    raise exception 'Your role can''t decide this.' using errcode = '42501';
  end if;
  select * into v_claim from public.shift_claims c
  where c.organisation_id = p_organisation_id and c.id = p_claim_id;
  if v_claim.id is null then
    raise exception 'This request is no longer waiting. Reload the page.' using errcode = 'MLSH2';
  end if;
  -- A preview holds nothing.
  if coalesce(p_dry_run, false) then
    select * into v_offer from public.shift_offers o
    where o.organisation_id = p_organisation_id and o.id = v_claim.offer_id;
  else
    select * into v_offer from public.shift_offers o
    where o.organisation_id = p_organisation_id and o.id = v_claim.offer_id for update;
    select * into v_claim from public.shift_claims c where c.id = p_claim_id for update;
  end if;
  if v_claim.worker_id in (select private.my_identity_worker_ids())
    or coalesce(v_offer.from_worker_id in (select private.my_identity_worker_ids()), false) then
    raise exception 'This request involves you, so someone else must decide it.' using errcode = 'MLSH5';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['roster', 'team']);
  if not private.shift_can_decide(p_organisation_id, v_offer, v_claim.worker_id, v_claim.swap_assignment_id) then
    raise exception 'Someone who can change that rota for both people decides this.' using errcode = '42501';
  end if;
  if v_claim.status <> 'waiting' or v_offer.status <> 'open' then
    raise exception 'This request is no longer waiting. Reload the page.' using errcode = 'MLSH2';
  end if;

  if not p_approve then
    if not coalesce(p_dry_run, false) then
      update public.shift_claims c
      set status = 'declined', reason = v_reason, closed_at = now(), closed_by = private.session_uid()
      where c.id = p_claim_id;
      perform private.shift_audit(p_organisation_id, 'shift_swap.declined', 'shift_claims', p_claim_id, null,
        jsonb_build_object('worker_id', v_claim.worker_id, 'offer_id', v_offer.id,
          'shift_date', v_offer.shift_date, 'site_id', v_offer.site_id), v_reason);
    end if;
    return '{}';
  end if;

  if not private.shift_offer_live(v_offer) or exists (
    select 1 from public.shift_assignments a where a.id = v_claim.swap_assignment_id
      and (a.status <> 'assigned' or a.starts_at <= now())
  ) then
    raise exception 'Too late: the shift has started or has changed.' using errcode = 'MLSH3';
  end if;
  perform private.shift_swaps_assert_on(p_organisation_id);
  select * into v_req from private.post_day_requirement(p_organisation_id, v_offer.post_id, v_offer.shift_date);
  if v_req.requirement_id is null or v_req.starts_at <= now()
    or (v_req.starts_at, v_req.ends_at) is distinct from (v_offer.starts_at, v_offer.ends_at)
    or exists (
      select 1 from public.shift_assignments a
      join public.shifts s on s.organisation_id = a.organisation_id and s.id = a.shift_id
      cross join lateral private.post_day_requirement(p_organisation_id, s.post_id, a.shift_date) q
      where a.id = v_claim.swap_assignment_id and q.starts_at <= now()
    ) then
    raise exception 'The shift''s hours have changed or it has started. Take it down and offer it again.'
      using errcode = 'MLSH3';
  end if;
  if not private.mapped_to_site(p_organisation_id, v_claim.worker_id, v_offer.site_id, v_offer.shift_date)
    or (v_claim.swap_assignment_id is not null and not exists (
      select 1 from public.shift_assignments a
      where a.id = v_claim.swap_assignment_id
        and private.mapped_to_site(p_organisation_id, v_offer.from_worker_id, a.site_id, a.shift_date))) then
    if coalesce(p_dry_run, false) then
      return jsonb_build_object('problem', 'No longer mapped to the site.', 'extra', '[]'::jsonb);
    end if;
    raise exception 'They are no longer mapped to the site.' using errcode = 'MLSH4';
  end if;

  if coalesce(p_dry_run, false) then
    begin
      v_applied := private.apply_shift_claim(p_organisation_id, v_offer, v_claim.worker_id, v_claim.swap_assignment_id);
      raise exception using errcode = 'ZZ999';
    exception
      when sqlstate 'ZZ999' then
        return jsonb_build_object('problem', null, 'extra', v_applied -> 'extra');
      when others then
        get stacked diagnostics v_code = returned_sqlstate, v_message = message_text;
        if v_code = '23P01' then
          return jsonb_build_object('problem', 'Already on an overlapping shift.', 'extra', '[]'::jsonb);
        end if;
        if v_code like 'ML%' or v_code in ('P0002', '42501') then
          return jsonb_build_object('problem', v_message, 'extra', '[]'::jsonb);
        end if;
        raise;
    end;
  end if;

  v_applied := private.apply_shift_claim(p_organisation_id, v_offer, v_claim.worker_id, v_claim.swap_assignment_id);
  v_publications := private.publish_shift_changes(p_organisation_id,
    array(select jsonb_array_elements_text(v_applied -> 'removed'))::uuid[],
    array(select jsonb_array_elements_text(v_applied -> 'added'))::uuid[]);

  update public.shift_claims c
  set status = 'approved', closed_at = now(), closed_by = private.session_uid()
  where c.id = p_claim_id;
  -- A posted shift stays up while it still has a free place.
  v_filled := v_offer.kind <> 'open' or coalesce((
    select (select count(*) from public.shift_assignments a
        where a.shift_id = v_offer.shift_id and a.status = 'assigned') >= r.required_count
    from private.post_day_requirement(p_organisation_id, v_offer.post_id, v_offer.shift_date) r
  ), true);
  if v_filled then
    update public.shift_offers o
    set status = 'filled', closed_at = now(), closed_by = private.session_uid()
    where o.id = v_offer.id;
    update public.shift_claims c
    set status = 'not_chosen', closed_at = now(), closed_by = private.session_uid()
    where c.offer_id = v_offer.id and c.status in ('proposed', 'waiting');
  end if;
  perform private.shift_audit(p_organisation_id, 'shift_swap.approved', 'shift_claims', p_claim_id, null,
    jsonb_build_object('worker_id', v_claim.worker_id, 'from_worker_id', v_offer.from_worker_id,
      'offer_id', v_offer.id, 'shift_date', v_offer.shift_date, 'site_id', v_offer.site_id), null);
  return jsonb_build_object('publications', v_publications, 'extra', v_applied -> 'extra');
end;
$$;

-- May the signed-in manager see this offer at all?
create function private.shift_offer_visible(p_organisation_id uuid, p_offer public.shift_offers)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null and (
    coalesce(private.roster_site_scope(p_organisation_id, p_offer.site_id) in ('all', 'office'), false)
    or coalesce(private.roster_site_scope(p_organisation_id, p_offer.site_id) = 'team' and p_offer.kind = 'open', false)
    or (p_offer.from_worker_id is not null
      and private.roster_may_assign(p_organisation_id, p_offer.from_worker_id, p_offer.site_id))
    or exists (select 1 from public.shift_claims c
      where c.offer_id = p_offer.id and c.status in ('proposed', 'waiting')
        and private.roster_may_assign(p_organisation_id, c.worker_id, p_offer.site_id))
  )
$$;

create function private.shift_swap_board(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org public.organisations%rowtype;
  v_offer public.shift_offers%rowtype;
  v_claim public.shift_claims%rowtype;
  v_claims jsonb;
  v_offers jsonb := '[]';
  v_can boolean;
  v_check jsonb;
  v_count integer := 0;
begin
  if private.session_uid() is null or p_organisation_id is null or not (
    private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'hr', 'line_manager'])
    or private.is_line_manager_in(p_organisation_id)
  ) then
    raise exception 'Your role can''t change rosters.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['roster', 'team']);
  select * into v_org from public.organisations o where o.id = p_organisation_id;
  if not (v_org.shift_swaps_enabled and v_org.shifts_enabled) then
    return jsonb_build_object('enabled', false, 'notice_hours', v_org.shift_swap_notice_hours);
  end if;
  for v_offer in
    select o.* from public.shift_offers o
    where o.organisation_id = p_organisation_id and o.status = 'open' and o.starts_at > now()
    order by o.starts_at, o.id
    limit 200
  loop
    exit when v_count >= 50;
    continue when not (private.shift_offer_live(v_offer) and private.shift_offer_visible(p_organisation_id, v_offer));
    v_count := v_count + 1;
    v_claims := '[]';
    for v_claim in
      select c.* from public.shift_claims c
      where c.offer_id = v_offer.id and c.status in ('proposed', 'waiting')
      order by c.created_at, c.id
      limit 20
    loop
      v_can := v_claim.status = 'waiting'
        and private.shift_can_decide(p_organisation_id, v_offer, v_claim.worker_id, v_claim.swap_assignment_id);
      v_check := null;
      if v_can then
        begin
          v_check := private.decide_shift_claim(p_organisation_id, v_claim.id, true, null, true);
        exception when others then
          if sqlstate not like 'ML%' then
            raise;
          end if;
          v_check := jsonb_build_object('problem', sqlerrm, 'extra', '[]'::jsonb);
        end;
      end if;
      v_claims := v_claims || (private.shift_swap_claim_json(v_claim) || jsonb_build_object(
        'worker_id', v_claim.worker_id,
        'can_decide', v_can,
        'check', v_check));
    end loop;
    v_offers := v_offers || jsonb_build_object(
      'id', v_offer.id, 'kind', v_offer.kind,
      'from_worker_id', v_offer.from_worker_id,
      'from_name', private.shift_worker_name(v_offer.from_worker_id),
      'shift', private.shift_swap_shift(v_offer.site_id, v_offer.post_id, v_offer.shift_date,
        v_offer.starts_at, v_offer.ends_at),
      'claims', v_claims);
  end loop;
  return jsonb_build_object('enabled', true, 'notice_hours', v_org.shift_swap_notice_hours,
    'time_zone', coalesce(v_org.timezone, 'Africa/Lagos'), 'offers', v_offers);
end;
$$;

-- How many requests wait for this person (Home's "Needs you today" and the rota's button).
create function private.shift_claims_waiting(p_organisation_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.shift_claims c
  join public.shift_offers o on o.id = c.offer_id
  join public.organisations g on g.id = c.organisation_id and g.shift_swaps_enabled and g.shifts_enabled
  where c.organisation_id = p_organisation_id and c.status = 'waiting' and o.status = 'open'
    and o.starts_at > now()
    and private.shift_offer_live(o)
    and private.shift_can_decide(p_organisation_id, o, c.worker_id, c.swap_assignment_id)
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. Notices (the server only)
-- ---------------------------------------------------------------------------------------------

-- Who to tell after a change, and the facts to tell them. Read by id after it has committed.
create function private.shift_swap_notice(p_organisation_id uuid, p_offer_id uuid, p_claim_id uuid, p_event text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_offer public.shift_offers%rowtype;
  v_claim public.shift_claims%rowtype;
  v_workers uuid[] := '{}';
  v_managers uuid[] := '{}';
  v_w record;
  v_repeat boolean := false;
  v_sent integer;
begin
  select * into v_offer from public.shift_offers o
  where o.organisation_id = p_organisation_id
    and o.id = coalesce(p_offer_id, (select c.offer_id from public.shift_claims c
      where c.organisation_id = p_organisation_id and c.id = p_claim_id));
  if v_offer.id is null then
    return null;
  end if;
  select * into v_claim from public.shift_claims c
  where c.organisation_id = p_organisation_id and c.id = p_claim_id and c.offer_id = v_offer.id;

  if p_event = 'offered' and not exists (
    select 1 from public.shift_offers o
    where o.from_assignment_id = v_offer.from_assignment_id and o.id <> v_offer.id
      and o.created_at > now() - interval '1 day'
  ) then
    -- Colleagues at the site who could take it (for a swap, anyone mapped there).
    for v_w in
      select w.id from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'active'
        and w.id is distinct from v_offer.from_worker_id
        and private.mapped_to_site(p_organisation_id, w.id, v_offer.site_id, v_offer.shift_date)
        and exists (select 1 from public.memberships m
          where m.organisation_id = p_organisation_id and m.worker_id = w.id and m.role::text = 'worker')
      order by w.id
      limit 100
    loop
      exit when coalesce(cardinality(v_workers), 0) >= 50;
      continue when v_offer.kind <> 'swap'
        and private.shift_claim_problem(p_organisation_id, v_offer, v_w.id, null, v_w.id) is not null;
      v_workers := v_workers || v_w.id;
    end loop;
  elsif p_event = 'asked' then
    v_workers := array_remove(array[v_offer.from_worker_id], null);
  end if;
  -- The same person asking for the same shift again within a day emails nobody about it.
  if v_claim.id is not null and p_event in ('asked', 'accepted', 'refused') then
    v_repeat := exists (
      select 1 from public.shift_claims c
      join public.shift_offers o on o.id = c.offer_id
      where c.organisation_id = p_organisation_id and c.worker_id = v_claim.worker_id and c.id <> v_claim.id
        and o.shift_id = v_offer.shift_id and c.created_at < v_claim.created_at
        and c.created_at > now() - interval '1 day');
  end if;
  -- Swap emails have their own small share of the company's day.
  select (select count(*) from public.inbox_items i
      where i.organisation_id = p_organisation_id and i.kind = 'shift_swap'
        and i.emailed_at > now() - interval '1 day')
    + coalesce((select sum(e.recipients) from public.manager_emails e
      where e.organisation_id = p_organisation_id and e.kind = 'shift_swap'
        and e.created_at > now() - interval '1 day'), 0)
  into v_sent;
  if not v_repeat and v_claim.id is not null and v_claim.status = 'waiting' and p_event in ('asked', 'accepted') then
    v_managers := private.shift_swap_approvers(p_organisation_id,
      array_remove(array[v_offer.from_worker_id, v_claim.worker_id], null));
  end if;
  if p_event in ('accepted', 'refused', 'declined') then
    v_workers := array[v_claim.worker_id];
  elsif p_event = 'approved' then
    v_workers := array_remove(array[v_claim.worker_id, v_offer.from_worker_id], null);
  elsif p_event = 'closed' then
    -- Everyone whose request ended because the offer did.
    v_workers := array(select c.worker_id from public.shift_claims c
      where c.offer_id = v_offer.id and c.status = 'not_chosen');
  end if;

  return jsonb_build_object(
    'offer_id', v_offer.id, 'kind', v_offer.kind,
    'shift', private.shift_swap_shift(v_offer.site_id, v_offer.post_id, v_offer.shift_date,
      v_offer.starts_at, v_offer.ends_at),
    'time_zone', (select coalesce(o.timezone, 'Africa/Lagos') from public.organisations o where o.id = p_organisation_id),
    'company', (select o.name from public.organisations o where o.id = p_organisation_id),
    'from_worker_id', v_offer.from_worker_id,
    'from_name', private.shift_worker_name(v_offer.from_worker_id),
    'claim_worker_id', v_claim.worker_id,
    'claim_name', private.shift_worker_name(v_claim.worker_id),
    'claim_status', v_claim.status,
    'reason', v_claim.reason,
    'workers', to_jsonb(v_workers),
    'managers', to_jsonb(v_managers),
    'repeat', v_repeat,
    'emails_left', greatest(15 - v_sent, 0));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. The public wrappers and grants
-- ---------------------------------------------------------------------------------------------

create function public.set_shift_swap_settings(p_organisation_id uuid, p_enabled boolean, p_notice_hours integer)
returns void language sql set search_path = '' as $$ select private.set_shift_swap_settings($1, $2, $3) $$;
create function public.offer_shift(p_organisation_id uuid, p_assignment_id uuid, p_kind text)
returns uuid language sql set search_path = '' as $$ select private.offer_shift($1, $2, $3) $$;
create function public.withdraw_shift_offer(p_organisation_id uuid, p_offer_id uuid)
returns void language sql set search_path = '' as $$ select private.withdraw_shift_offer($1, $2) $$;
create function public.claim_shift(p_organisation_id uuid, p_offer_id uuid, p_swap_assignment_id uuid default null)
returns uuid language sql set search_path = '' as $$ select private.claim_shift($1, $2, $3) $$;
create function public.answer_shift_swap(p_organisation_id uuid, p_claim_id uuid, p_accept boolean)
returns void language sql set search_path = '' as $$ select private.answer_shift_swap($1, $2, $3) $$;
create function public.withdraw_shift_claim(p_organisation_id uuid, p_claim_id uuid)
returns void language sql set search_path = '' as $$ select private.withdraw_shift_claim($1, $2) $$;
create function public.my_shift_swaps(p_organisation_id uuid)
returns jsonb language sql set search_path = '' as $$ select private.my_shift_swaps($1) $$;
create function public.shift_swap_choices(p_organisation_id uuid, p_offer_id uuid)
returns jsonb language sql set search_path = '' as $$ select private.shift_swap_choices($1, $2) $$;
create function public.post_open_shift(p_organisation_id uuid, p_post_id uuid, p_date date)
returns uuid language sql set search_path = '' as $$ select private.post_open_shift($1, $2, $3) $$;
create function public.decide_shift_claim(
  p_organisation_id uuid, p_claim_id uuid, p_approve boolean, p_reason text default null,
  p_dry_run boolean default false
)
returns jsonb language sql set search_path = '' as $$ select private.decide_shift_claim($1, $2, $3, $4, $5) $$;
create function public.shift_swap_board(p_organisation_id uuid)
returns jsonb language sql set search_path = '' as $$ select private.shift_swap_board($1) $$;
create function public.shift_claims_waiting(p_organisation_id uuid)
returns integer language sql stable set search_path = '' as $$ select private.shift_claims_waiting($1) $$;
create function public.shift_swap_notice(p_organisation_id uuid, p_offer_id uuid, p_claim_id uuid, p_event text)
returns jsonb language sql set search_path = '' as $$ select private.shift_swap_notice($1, $2, $3, $4) $$;

do $grants$
declare
  v_open constant text[] := array['set_shift_swap_settings', 'offer_shift', 'withdraw_shift_offer', 'claim_shift',
    'answer_shift_swap', 'withdraw_shift_claim', 'my_shift_swaps', 'shift_swap_choices', 'post_open_shift',
    'decide_shift_claim', 'shift_swap_board', 'shift_claims_waiting'];
  v_all constant text[] := array['shift_swaps_not_lira', 'shift_swaps_assert_on', 'shift_swap_me',
    'shift_swap_me_required', 'shift_worker_name', 'shift_is_published', 'shift_offer_live',
    'shift_moves_problem', 'shift_claim_problem', 'shift_can_decide', 'shift_pay_type', 'shift_extra_dates',
    'shift_holiday_between',
    'apply_shift_claim', 'publish_shift_changes', 'shift_swap_shift', 'shift_swap_assignment',
    'shift_swap_approvers', 'shift_member_sees_roster', 'shift_swap_history', 'shift_swap_claim_json', 'shift_offer_visible',
    'shift_swap_notice', 'shift_audit'];
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_all || v_open)
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
  grant execute on function private.shift_swap_notice(uuid, uuid, uuid, text),
    public.shift_swap_notice(uuid, uuid, uuid, text) to service_role;
end;
$grants$;

-- The worker app's cheap question, so My shifts can offer the way in.
create function private.shift_swaps_on(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.shift_swap_me(p_organisation_id) is not null and exists (
    select 1 from public.organisations o
    where o.id = p_organisation_id and o.shift_swaps_enabled and o.shifts_enabled
  )
$$;
create function public.shift_swaps_on(p_organisation_id uuid)
returns boolean language sql stable set search_path = '' as $$ select private.shift_swaps_on($1) $$;
revoke all on function private.shift_swaps_on(uuid), public.shift_swaps_on(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.shift_swaps_on(uuid), public.shift_swaps_on(uuid) to authenticated;
