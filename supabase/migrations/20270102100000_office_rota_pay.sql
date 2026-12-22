-- Slice 12.7 (docs/PHASE_12.md): rotas at the company's own premises can decide paid working days.
--
-- Owner decision 7 of HO.2 (3 Dec 2026) made office pay follow the usual days whatever the rota
-- says. The owner chose (18 Dec 2026, option A) a switch on each of the company's own premises,
-- from the first day of a pay cycle, off until someone turns it on. While it is on, a day there
-- counts exactly as a day at a client's site does: a shift is a working day, no shift is an off
-- day up to the person's last shift there, and the usual days stand in after it.
--
-- What never changes: a full month's salary; public holidays, overtime, daily and hourly pay; the
-- rotation deduction (it stays off at the company's own premises, clause or no clause); someone
-- who doesn't clock in (12.9) is paid on their usual days; someone paid outside Metalira (12.4)
-- isn't paid here. A missed shift is flagged and never deducted.
--
-- Leave approved before the rota is planned: slice 12.10's rule (leave_days_without_shift) says which
-- of those days were working days, for pay and leave balances alike. Here it learns about these places
-- ('own_premises'), where it holds from the first day they follow the rota.
--
-- 1. office_pay_rules: dated versions, insert-only (MLOR1), written by set_office_pay_rule only.
-- 2. office_rota_ranges, office_rota_days, on_usual_office_day: which days follow the rota.
--    rostered_next: the first shift after a cycle, for someone moving to or from such a place then.
--    rota_pay_exceptions: one person on their usual days for one pay cycle, with a reason: the way to
--    put right a rota that wasn't planned, once its days have passed.
-- 3. set_office_pay_rule (owner, super admin, HR with Payroll shown; never through Lira, MLOR0;
--    never on one's own pay, MLOR5), and office_rota_what_if for the cost preview.
-- 4. One's own shifts and one's own mapping decide one's own pay there, so someone else changes them,
--    on every route (security review M1, M2). office_rota_editors tells the approver which people
--    who can approve changed shifts there.
-- 5. The payroll read gains `rota_days` on the people it touches, and only then, so every other
--    run keeps its inputs and its hash; its week counts leave out office days on the usual days
--    only. The approval refuses when a rule was set, or someone moved, after the figures were
--    read; whoever set the rule counts as someone who changed the first run it decides.
--
-- Refusals: MLOR0 through Lira; MLOR1 the history is kept; MLOR2 the place or date isn't usable;
-- MLOR3 a payroll run is in the way; MLOR4 nothing would change; MLOR5 one's own pay; MLOR6 nobody
-- could approve payroll afterwards; MLOR7 moving oneself to or from a place on the rota; MLPOW (MC.1)
-- one's own shift there.

-- ---------------------------------------------------------------------------------------------
-- 1. office_pay_rules
-- ---------------------------------------------------------------------------------------------

create table public.office_pay_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  site_id uuid not null,
  -- Of two versions for one place, the higher is newer.
  version integer not null constraint office_pay_rules_version check (version >= 1),
  follows text not null constraint office_pay_rules_follows check (follows in ('usual', 'rota')),
  effective_from date not null
    constraint office_pay_rules_from check (effective_from between '2000-01-01' and '2100-12-31'),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint office_pay_rules_organisation_id_id_key unique (organisation_id, id),
  constraint office_pay_rules_version_key unique (organisation_id, site_id, version),
  constraint office_pay_rules_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id)
);

comment on table public.office_pay_rules is
  'How working days count for pay at one of the company''s own premises: the usual days or the rota, from a pay cycle''s first day (slice 12.7). Insert-only versions: the newest from a date on or before a day holds that day; none means the usual days.';

create function private.office_pay_rules_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'How working days count is kept as it was written. Add a change instead.'
      using errcode = 'MLOR1';
  end if;
  if not exists (
    select 1 from public.sites s
    where s.organisation_id = new.organisation_id and s.id = new.site_id and s.kind = 'office'
  ) then
    raise exception 'Only your own premises have this setting.' using errcode = 'MLOR2';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.office_pay_rules_guard() from public, anon, authenticated;

create trigger office_pay_rules_stamp before insert or update on public.office_pay_rules
  for each row execute function private.office_pay_rules_guard();
create trigger office_pay_rules_guard before delete on public.office_pay_rules
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.office_pay_rules_guard();
create trigger office_pay_rules_no_truncate before truncate on public.office_pay_rules
  for each statement execute function private.append_only_no_truncate();
alter table public.office_pay_rules enable always trigger office_pay_rules_stamp;
alter table public.office_pay_rules enable always trigger office_pay_rules_guard;
alter table public.office_pay_rules enable always trigger office_pay_rules_no_truncate;

alter table public.office_pay_rules enable row level security;
create policy office_pay_rules_select on public.office_pay_rules
  for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager'])
  ));
create policy office_pay_rules_area on public.office_pay_rules as restrictive
  for select to authenticated
  using (organisation_id not in (
    select private.hidden_all_area_org_ids(array['payroll', 'settings'])
  ));
revoke all on table public.office_pay_rules from anon, authenticated, service_role;
grant select on table public.office_pay_rules to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('office_pay_rules', '{payroll,settings}', '{payroll}', null, false, null);

create trigger office_pay_rules_area_ins after insert on public.office_pay_rules
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger office_pay_rules_area_upd after update on public.office_pay_rules
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger office_pay_rules_area_del after delete on public.office_pay_rules
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.office_pay_rules enable always trigger office_pay_rules_area_ins;
alter table public.office_pay_rules enable always trigger office_pay_rules_area_upd;
alter table public.office_pay_rules enable always trigger office_pay_rules_area_del;

-- One person on their usual days for one pay cycle, whatever the rota says (or not any more).
create table public.rota_pay_exceptions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  period_start date not null
    constraint rota_pay_exceptions_period check (period_start between '2000-01-01' and '2100-12-31'),
  -- Of two versions for one person and cycle, the higher is newer.
  version integer not null constraint rota_pay_exceptions_version check (version >= 1),
  usual_days boolean not null,
  reason text not null
    constraint rota_pay_exceptions_reason check (char_length(reason) between 3 and 300),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint rota_pay_exceptions_organisation_id_id_key unique (organisation_id, id),
  constraint rota_pay_exceptions_version_key
    unique (organisation_id, worker_id, period_start, version),
  constraint rota_pay_exceptions_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);
create index rota_pay_exceptions_period_idx
  on public.rota_pay_exceptions (organisation_id, period_start);

comment on table public.rota_pay_exceptions is
  'People paid on their usual days for one pay cycle although their place follows the rota, with a reason (slice 12.7). Insert-only versions: the newest is in force. Written only by set_rota_pay_exception.';

create function private.rota_pay_exceptions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Corrections are kept as they were written. Add another instead.'
      using errcode = 'MLOR1';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.rota_pay_exceptions_guard() from public, anon, authenticated;

create trigger rota_pay_exceptions_stamp before insert or update on public.rota_pay_exceptions
  for each row execute function private.rota_pay_exceptions_guard();
create trigger rota_pay_exceptions_guard before delete on public.rota_pay_exceptions
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.rota_pay_exceptions_guard();
create trigger rota_pay_exceptions_no_truncate before truncate on public.rota_pay_exceptions
  for each statement execute function private.append_only_no_truncate();
alter table public.rota_pay_exceptions enable always trigger rota_pay_exceptions_stamp;
alter table public.rota_pay_exceptions enable always trigger rota_pay_exceptions_guard;
alter table public.rota_pay_exceptions enable always trigger rota_pay_exceptions_no_truncate;

alter table public.rota_pay_exceptions enable row level security;
create policy rota_pay_exceptions_select on public.rota_pay_exceptions
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
create policy rota_pay_exceptions_area on public.rota_pay_exceptions as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['payroll'])));
revoke all on table public.rota_pay_exceptions from anon, authenticated, service_role;
grant select on table public.rota_pay_exceptions to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('rota_pay_exceptions', '{payroll}', '{payroll}', null, false, null);

create trigger rota_pay_exceptions_area_ins after insert on public.rota_pay_exceptions
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger rota_pay_exceptions_area_upd after update on public.rota_pay_exceptions
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger rota_pay_exceptions_area_del after delete on public.rota_pay_exceptions
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.rota_pay_exceptions enable always trigger rota_pay_exceptions_area_ins;
alter table public.rota_pay_exceptions enable always trigger rota_pay_exceptions_area_upd;
alter table public.rota_pay_exceptions enable always trigger rota_pay_exceptions_area_del;

create function private.on_usual_days_by_hand(p_organisation_id uuid, p_worker_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select e.usual_days from public.rota_pay_exceptions e
    where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
      and e.period_start = (
        select private.timesheet_period_start(p_date, o.pay_cycle_start_day)
        from public.organisations o where o.id = p_organisation_id
      )
    order by e.version desc
    limit 1
  ), false)
$$;

revoke all on function private.on_usual_days_by_hand(uuid, uuid, date)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Which days follow the rota
-- ---------------------------------------------------------------------------------------------

-- Each place's days on the rota (the rest are on the usual days).
create function private.office_rota_ranges(p_organisation_id uuid)
returns table (site_id uuid, from_date date, to_date date)
language sql
stable
security definer
set search_path = ''
as $$
  with changes as (
    select distinct r.site_id, r.effective_from
    from public.office_pay_rules r
    where r.organisation_id = p_organisation_id
  ),
  held as (
    select c.site_id, c.effective_from as f,
      lead(c.effective_from) over (partition by c.site_id order by c.effective_from) - 1 as t,
      (
        select r.follows from public.office_pay_rules r
        where r.organisation_id = p_organisation_id and r.site_id = c.site_id
          and r.effective_from <= c.effective_from
        order by r.version desc
        limit 1
      ) as follows
    from changes c
  )
  select h.site_id, h.f, coalesce(h.t, date '2100-12-31') from held h where h.follows = 'rota'
$$;

revoke all on function private.office_rota_ranges(uuid) from public, anon, authenticated;

-- When someone's pay for a cycle was approved: null while it isn't.
create function private.cycle_approved_at(
  p_organisation_id uuid, p_worker_id uuid, p_period_start date
)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select max(a.approved_at)
  from public.payroll_runs a
  join public.payslips x on x.organisation_id = a.organisation_id and x.run_id = a.id
  where a.organisation_id = p_organisation_id and x.worker_id = p_worker_id
    and a.period_start = p_period_start and a.status in ('approved', 'released')
    and (a.kind = 'regular'
      or (a.kind = 'off_cycle' and a.off_cycle_reason in ('final_pay', 'missed_worker')))
$$;

revoke all on function private.cycle_approved_at(uuid, uuid, date)
  from public, anon, authenticated;

-- The people mapped to such a place between two dates, a row for each pay cycle, with their last shift
-- there (up to p_to) and whether the cycle has any. A cycle whose pay was approved is answered as it
-- stood then: planning a later shift never changes what an earlier payslip already covered.
-- p_site asks for one place as if it followed the rota the whole time.
create function private.office_rota_days(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date, p_site uuid default null
)
returns table (
  worker_id uuid, site_id uuid, cycle_start date, as_of timestamptz, from_date date, to_date date,
  last_rostered date, has_shift boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with recursive rota as materialized (
    select r.site_id, r.from_date, r.to_date
    from private.office_rota_ranges(p_organisation_id) r
    where p_site is null
    union all
    select p_site, p_from, p_to where p_site is not null
  ),
  cycles as (
    select c.s, private.timesheet_period_end(c.s) as e
    from (
      select private.timesheet_period_start(p_from, o.pay_cycle_start_day) as s
      from public.organisations o
      where o.id = p_organisation_id and exists (select 1 from rota)
    ) c
    union all
    select c.e + 1, private.timesheet_period_end(c.e + 1) from cycles c where c.e < p_to
  ),
  based as (
    select wa.worker_id, wa.site_id, c.s,
      greatest(wa.effective_from, r.from_date, p_from, c.s) as f,
      least(coalesce(wa.effective_to, p_to), r.to_date, p_to, c.e) as t
    from public.worker_assignments wa
    join rota r on r.site_id = wa.site_id
    join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
    cross join cycles c
    where wa.organisation_id = p_organisation_id and wa.worker_id = any (p_worker_ids)
      and s.kind = 'office'
  ),
  days as materialized (
    select b.*, private.cycle_approved_at(p_organisation_id, b.worker_id, b.s) as as_of
    from based b
    where b.f <= b.t and not private.on_usual_days_by_hand(p_organisation_id, b.worker_id, b.f)
  ),
  -- 12.9: a day someone doesn't clock in never carries the rota further.
  off as materialized (
    select x.* from private.attendance_pay_off_ranges(
      p_organisation_id, (select array_agg(distinct d.worker_id) from days d), p_from, '2100-12-31'
    ) x
  ),
  found as (
    select d.*, (
      select max(a.shift_date)
      from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.worker_id = d.worker_id
        and (a.status = 'assigned' or a.removed_reason = 'on_leave' or a.removed_at > d.as_of)
        and (d.as_of is null or a.assigned_at <= d.as_of)
        and exists (
          select 1 from public.worker_assignments m
          where m.organisation_id = p_organisation_id and m.worker_id = d.worker_id
            and m.site_id = d.site_id and m.effective_from <= a.shift_date
            and (m.effective_to is null or m.effective_to >= a.shift_date)
        )
        and not exists (
          select 1 from off o
          where o.worker_id = d.worker_id and a.shift_date between o.from_date and o.to_date
        )
    ) as last_day, exists (
      select 1
      from public.shift_assignments a
      where a.organisation_id = p_organisation_id and a.worker_id = d.worker_id
        and a.shift_date between d.f and d.t
        and (a.status = 'assigned' or a.removed_reason = 'on_leave' or a.removed_at > d.as_of)
        and (d.as_of is null or a.assigned_at <= d.as_of)
        and not exists (
          select 1 from off o
          where o.worker_id = d.worker_id and a.shift_date between o.from_date and o.to_date
        )
    ) as shifts
    from days d
  )
  select f.worker_id, f.site_id, f.s, f.as_of, f.f, f.t,
    -- Null when they were never on it: least() alone would skip the null and answer p_to.
    case when f.last_day > p_to then p_to else f.last_day end,
    bool_or(f.shifts) over (partition by f.worker_id, f.s)
  from found f
$$;

revoke all on function private.office_rota_days(uuid, uuid[], date, date, uuid)
  from public, anon, authenticated;

-- People who move between a place on the rota and another place whose shifts decide (a client's site,
-- or another place on the rota) within a week of a cycle's end: their first shift in that week, so the
-- days before the move can be told apart from days nobody planned. A place on the usual days, or a day
-- they don't clock in, ends the week, so a move to or from one counts as it always has. A cycle whose
-- pay was approved is answered as it stood then. The engine joins the parts inside a cycle itself.
create function private.rostered_next(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date, p_site uuid default null
)
returns table (worker_id uuid, after_date date, next_shift date)
language sql
stable
security definer
set search_path = ''
as $$
  with recursive rota as materialized (
    select r.site_id, r.from_date, r.to_date
    from private.office_rota_ranges(p_organisation_id) r
    where p_site is null
    union all
    select p_site, p_from, p_to + 7 where p_site is not null
  ),
  cycles as (
    select c.s, private.timesheet_period_end(c.s) as e
    from (
      select private.timesheet_period_start(p_from, o.pay_cycle_start_day) as s
      from public.organisations o
      where o.id = p_organisation_id and exists (select 1 from rota)
    ) c
    union all
    select c.e + 1, private.timesheet_period_end(c.e + 1) from cycles c where c.e < p_to
  ),
  there as materialized (
    select wa.worker_id, greatest(wa.effective_from, r.from_date) as f,
      least(coalesce(wa.effective_to, '2100-12-31'), r.to_date) as t
    from public.worker_assignments wa
    join rota r on r.site_id = wa.site_id
    where wa.organisation_id = p_organisation_id and wa.worker_id = any (p_worker_ids)
  ),
  -- Not someone who stays at one such place the whole week.
  moving as (
    select distinct h.worker_id, c.s, c.e
    from there h
    join cycles c on h.f <= c.e + 7 and h.t >= c.e and h.f <= h.t
      and not (h.f <= c.e and h.t >= c.e + 7)
  ),
  off as materialized (
    select x.* from private.attendance_pay_off_ranges(
      p_organisation_id, (select array_agg(distinct m.worker_id) from moving m), p_from, '2100-12-31'
    ) x
    where exists (select 1 from moving)
  ),
  days as (
    select m.worker_id, m.s, m.e, g.d, g.at_rota,
      bool_or((g.at_office and not g.at_rota) or g.is_off)
        over (partition by m.worker_id, m.e order by g.d) as stopped
    from moving m
    cross join lateral (
      select x::date as d,
        private.on_office_day(p_organisation_id, m.worker_id, x::date) as at_office,
        exists (
          select 1 from there h where h.worker_id = m.worker_id and x::date between h.f and h.t
        ) and not private.on_usual_days_by_hand(p_organisation_id, m.worker_id, x::date) as at_rota,
        exists (
          select 1 from off o where o.worker_id = m.worker_id
            and x::date between o.from_date and o.to_date
        ) as is_off
      from generate_series(m.e, m.e + 7, interval '1 day') x
    ) g
  )
  select d.worker_id, d.e, (
    select min(a.shift_date)
    from public.shift_assignments a
    cross join private.cycle_approved_at(p_organisation_id, d.worker_id, d.s) as_of
    where a.organisation_id = p_organisation_id and a.worker_id = d.worker_id
      and a.shift_date > d.e and a.shift_date <= max(d.d)
      and (a.status = 'assigned' or a.removed_reason = 'on_leave' or a.removed_at > as_of)
      and (as_of is null or a.assigned_at <= as_of)
  )
  from days d
  where not d.stopped
  group by d.worker_id, d.s, d.e
  having bool_or(d.at_rota) and max(d.d) > d.e
$$;

revoke all on function private.rostered_next(uuid, uuid[], date, date, uuid)
  from public, anon, authenticated;

-- Whether someone is based that day at a place on the rota.
create function private.on_rota_day(p_organisation_id uuid, p_worker_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.office_rota_ranges(p_organisation_id) r
    join public.worker_assignments wa
      on wa.organisation_id = p_organisation_id and wa.site_id = r.site_id
    where wa.worker_id = p_worker_id and p_date between r.from_date and r.to_date
      and wa.effective_from <= p_date and (wa.effective_to is null or wa.effective_to >= p_date)
  )
$$;

revoke all on function private.on_rota_day(uuid, uuid, date) from public, anon, authenticated;

-- An office day counted on the usual days: its shifts never make off-day work (HO.2, decision 7).
create function private.on_usual_office_day(p_organisation_id uuid, p_worker_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.on_office_day(p_organisation_id, p_worker_id, p_date)
    and (
      not private.on_rota_day(p_organisation_id, p_worker_id, p_date)
      or private.on_usual_days_by_hand(p_organisation_id, p_worker_id, p_date)
    )
$$;

revoke all on function private.on_usual_office_day(uuid, uuid, date)
  from public, anon, authenticated;

-- Whether 12.10's rule decides a leave day with no shift: from the company's first day under it, and
-- always where the rota decides pay at one of its own premises.
create function private.leave_no_shift_applies(
  p_organisation_id uuid, p_worker_id uuid, p_date date
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_date >= private.leave_no_shift_from(p_organisation_id)
    or private.on_rota_day(p_organisation_id, p_worker_id, p_date)
$$;

revoke all on function private.leave_no_shift_applies(uuid, uuid, date)
  from public, anon, authenticated;

create function private.office_rota_json(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_to date, p_site uuid default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with days as materialized (
    select d.* from private.office_rota_days(p_organisation_id, p_worker_ids, p_from, p_to, p_site) d
  ),
  -- Approved leave days there with no shift (12.10).
  leave as materialized (
    select d.worker_id, d.site_id, d.cycle_start, d.from_date, l.day, l.how, l.working,
      -- An answer the rule would say nothing about without decides its own day only.
      l.how not in ('unclear', 'answer') or (l.how = 'answer' and exists (
        select 1 from private.leave_days_without_shift(
          p_organisation_id, d.worker_id, d.from_date, d.to_date, 'own_premises', p_site, d.as_of,
          null, false
        ) b
        where b.day = l.day
      )) as carries
    from days d
    cross join lateral private.leave_days_without_shift(
      p_organisation_id, d.worker_id, d.from_date, d.to_date, 'own_premises', p_site, d.as_of
    ) l
    where d.last_rostered is not null
  ),
  rows as (
    select d.*,
      -- Leave that follows straight on from the last shift carries the rota with it, as at a client's
      -- site: the days between the two were days off.
      greatest(d.last_rostered, (
        select max(l.day) from leave l
        where l.worker_id = d.worker_id and l.site_id = d.site_id and l.from_date = d.from_date
          and l.carries
      )) as rota_to,
      -- Nothing planned for them in the whole cycle: their usual days count. Leave alone isn't a
      -- missing plan, as long as every day of it has an answer.
      d.last_rostered is not null and not d.has_shift and (
        not exists (
          select 1 from leave l
          where l.worker_id = d.worker_id and l.cycle_start = d.cycle_start and l.working
        )
        or exists (
          select 1 from leave l
          where l.worker_id = d.worker_id and l.cycle_start = d.cycle_start and l.how = 'unclear'
        )
        or exists (
          select 1
          from days x
          join public.workers w on w.organisation_id = p_organisation_id and w.id = x.worker_id
          cross join lateral generate_series(
            greatest(x.from_date, w.start_date), least(x.to_date, w.end_date), interval '1 day'
          ) g
          where x.worker_id = d.worker_id and x.cycle_start = d.cycle_start and not exists (
            select 1 from public.leave_requests q
            where q.organisation_id = p_organisation_id and q.worker_id = x.worker_id
              and g::date between q.start_date and q.end_date
              and (q.status = 'approved' or q.cancelled_at > x.as_of)
              and (x.as_of is null or q.decided_at <= x.as_of)
          )
        )
      ) as nothing_planned
    from days d
  )
  select coalesce(jsonb_object_agg(coalesce(w.worker_id, n.worker_id),
    jsonb_build_object('rota_days', coalesce(w.days, '[]'))
    || case when n.moves is null then '{}' else jsonb_build_object('rostered_next', n.moves) end
    -- The payroll read carries these days itself (leave_no_shift_json); the cost preview needs them
    -- as if the place followed the rota.
    || case when p_site is null or w.leave is null then '{}'
      else jsonb_build_object('leave_no_shift', w.leave) end
  ), '{}')
  from (
    select d.worker_id,
      jsonb_agg(
        jsonb_build_object(
          'site_id', d.site_id, 'from', d.from_date, 'to', d.to_date,
          'last_rostered', d.rota_to
        ) || case when d.nothing_planned then '{"nothing_planned": true}'::jsonb else '{}' end
        order by d.from_date, d.site_id
      ) as days,
      case when p_site is not null then (
        select coalesce(jsonb_agg(jsonb_build_object(
          'date', l.day, 'how', l.how, 'working', l.working, 'applies', l.how = 'answer'
            or private.leave_no_shift_applies(p_organisation_id, d.worker_id, l.day)
            or exists (
              select 1 from public.worker_assignments wa
              where wa.organisation_id = p_organisation_id and wa.worker_id = d.worker_id
                and wa.site_id = p_site and wa.effective_from <= l.day
                and (wa.effective_to is null or wa.effective_to >= l.day)
            )
        ) order by l.day), '[]')
        from private.leave_days_without_shift(
          p_organisation_id, d.worker_id, p_from, p_to, 'own_premises', p_site
        ) l
      ) end as leave
    from rows d
    group by d.worker_id
  ) w
  full join (
    select r.worker_id, jsonb_agg(
      jsonb_build_object('after', r.after_date, 'date', r.next_shift) order by r.after_date
    ) as moves
    from private.rostered_next(p_organisation_id, p_worker_ids, p_from, p_to, p_site) r
    group by r.worker_id
  ) n on n.worker_id = w.worker_id
$$;

revoke all on function private.office_rota_json(uuid, uuid[], date, date, uuid)
  from public, anon, authenticated;

-- Whoever set a rule this run is the first to follow (12.4's rule for who a run pays). For each place
-- where someone the run pays is based: what the last approved regular run that paid somebody based
-- there followed (the usual days if there was none), and every version since the last one that said the
-- same. Setting it and putting it back leaves nobody. A one-off payment or a correction never pays by it.
create function private.office_pay_authors(
  p_organisation_id uuid, p_run_id uuid, p_kind text, p_start date, p_end date,
  p_approved_at timestamptz
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with people as (
    select w.id, w.start_date, w.end_date
    from public.workers w
    where w.organisation_id = p_organisation_id
      and exists (
        select 1 from public.office_pay_rules o where o.organisation_id = p_organisation_id
      )
      and case when p_kind = 'regular'
        then w.start_date <= p_end and (w.end_date is null or w.end_date >= p_start)
        else private.pay_run_whole_cycle(p_organisation_id, p_run_id) and exists (
          select 1 from public.payroll_run_workers x
          where x.organisation_id = p_organisation_id and x.run_id = p_run_id
            and x.worker_id = w.id
        )
      end
  ),
  -- The run's first day, and any later day in it a version starts on (the pay calendar moved).
  points as (
    select distinct o.site_id, d.day
    from public.office_pay_rules o
    cross join lateral (values (p_start), (greatest(o.effective_from, p_start))) d(day)
    where o.organisation_id = p_organisation_id and o.effective_from <= p_end
      and exists (
        select 1
        from public.worker_assignments wa join people w on w.id = wa.worker_id
        where wa.organisation_id = p_organisation_id and wa.site_id = o.site_id
          and wa.effective_from <= p_end and (wa.effective_to is null or wa.effective_to >= d.day)
      )
  ),
  versions as (
    select o.site_id, o.version, o.follows, o.effective_from, o.created_at, o.created_by
    from public.office_pay_rules o
    where o.organisation_id = p_organisation_id
      and (p_approved_at is null or o.created_at <= p_approved_at)
  ),
  before as (
    select x.site_id, coalesce((
      select (
        select v.follows from versions v
        where v.site_id = x.site_id and v.effective_from <= last.day
          and v.created_at <= last.approved_at
        order by v.version desc
        limit 1
      )
      from (
        select a.period_start, a.approved_at,
          max(least(coalesce(wa.effective_to, a.period_end), a.period_end)) as day
        from public.payroll_runs a
        join public.payslips s on s.organisation_id = a.organisation_id and s.run_id = a.id
        join public.worker_assignments wa
          on wa.organisation_id = a.organisation_id and wa.worker_id = s.worker_id
          and wa.site_id = x.site_id and wa.effective_from <= a.period_end
          and (wa.effective_to is null or wa.effective_to >= a.period_start)
        where a.organisation_id = p_organisation_id and a.kind = 'regular'
          and a.status in ('approved', 'released') and a.id is distinct from p_run_id
          and a.period_start <= p_start
          and (p_approved_at is null or a.approved_at < p_approved_at)
        group by a.id, a.period_start, a.approved_at
        order by a.period_start desc, a.approved_at desc
        limit 1
      ) last
    ), 'usual') as follows
    from (select distinct p.site_id from points p) x
  )
  select distinct v.created_by
  from points p
  join before b on b.site_id = p.site_id
  join versions v on v.site_id = p.site_id and v.effective_from <= p.day
  where v.version > coalesce((
    select max(n.version) from versions n
    where n.site_id = p.site_id and n.effective_from <= p.day and n.follows = b.follows
  ), 0)
  union
  -- And whoever last put someone it pays on their usual days, or back on the rota when somebody else
  -- had set it (12.10's rule for an answer taken back). For the run's own cycle, and for an earlier
  -- one it is the first to see: set since the last approved run, or with days this run pays late.
  select e.created_by
  from (
    select x.*, row_number() over (
      partition by x.worker_id, x.period_start order by x.version desc
    ) as rn
    from public.rota_pay_exceptions x
    where x.organisation_id = p_organisation_id and x.period_start <= p_end
      and (p_approved_at is null or x.created_at <= p_approved_at)
  ) e
  cross join (
    select max(a.approved_at) as approved_at
    from public.payroll_runs a
    where a.organisation_id = p_organisation_id and a.kind = 'regular'
      and a.status in ('approved', 'released') and a.id is distinct from p_run_id
      and (p_approved_at is null or a.approved_at < p_approved_at)
  ) last
  where e.rn = 1
    and (e.usual_days or exists (
      select 1 from public.rota_pay_exceptions o
      where o.organisation_id = p_organisation_id and o.worker_id = e.worker_id
        and o.period_start = e.period_start and o.version < e.version
        and o.created_by <> e.created_by
    ))
    and (
      e.period_start >= p_start
      or last.approved_at is null or e.created_at > last.approved_at
      or exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
          and s.worker_id = e.worker_id and s.to_date >= e.period_start
          and s.from_date <= private.timesheet_period_end(e.period_start)
      )
    )
    and case
      when p_kind = 'regular' then not exists (
        select 1 from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      ) or exists (
        select 1 from public.payslips s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
          and s.worker_id = e.worker_id
      )
      else private.pay_run_whole_cycle(p_organisation_id, p_run_id) and exists (
        select 1 from public.payroll_run_workers x
        where x.organisation_id = p_organisation_id and x.run_id = p_run_id
          and x.worker_id = e.worker_id
      )
    end
$$;

revoke all on function private.office_pay_authors(uuid, uuid, text, date, date, timestamptz)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Setting it
-- ---------------------------------------------------------------------------------------------

create function private.set_office_pay_rule(
  p_organisation_id uuid, p_site_id uuid, p_follows text, p_effective_from date,
  p_dry_run boolean, p_no_approver_known boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_site public.sites%rowtype;
  v_start date;
  v_this date;
  v_last date;
  v_before text;
  v_version integer;
  v_id uuid;
  v_approver boolean;
  v_people integer;
  v_unrostered integer;
  v_cancels jsonb;
begin
  if private.from_lira_card() then
    raise exception 'How working days count for pay is set on the office''s page, not through Lira.'
      using errcode = 'MLOR0';
  end if;
  v_uid := private.require_payroll_preparer(p_organisation_id);
  if p_follows is null or p_follows not in ('usual', 'rota') or p_effective_from is null then
    raise exception 'Choose the usual days or the rota, and the pay cycle.' using errcode = '22023';
  end if;
  -- One change to a company's payroll at a time, with the runs it could reach held still.
  perform pg_advisory_xact_lock(hashtextextended('payroll_runs:' || p_organisation_id::text, 0));
  select s.* into v_site from public.sites s
  where s.organisation_id = p_organisation_id and s.id = p_site_id
  for share;
  if v_site.id is null or v_site.kind <> 'office' or v_site.status <> 'active' then
    raise exception 'Choose one of your own premises that is still in use.' using errcode = 'MLOR2';
  end if;
  if p_follows = 'rota' and not private.org_shifts_enabled(p_organisation_id) then
    raise exception 'Shifts are switched off for the company, so there is no rota to follow.'
      using errcode = 'MLOR2';
  end if;
  select p.period_start into v_start
  from private.payroll_period_for(p_organisation_id, p_effective_from) p;
  select p.period_start into v_this
  from private.payroll_period_for(p_organisation_id, private.org_today(p_organisation_id)) p;
  v_last := (v_this + interval '1 year')::date;
  if v_start is distinct from p_effective_from or p_effective_from not between v_this and v_last then
    raise exception 'Choose a pay cycle by its first day: this one, or one up to a year ahead.'
      using errcode = 'MLOR2';
  end if;

  perform 1 from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind in ('regular', 'off_cycle')
    and r.period_end >= p_effective_from and r.status in ('draft', 'review')
    and r.discarded_at is null
  order by r.id
  for update;

  v_before := coalesce((
    select r.follows from public.office_pay_rules r
    where r.organisation_id = p_organisation_id and r.site_id = p_site_id
      and r.effective_from <= p_effective_from
    order by r.version desc
    limit 1
  ), 'usual');
  -- Later changes already planned for this place that this one overrides.
  select coalesce(jsonb_agg(
    jsonb_build_object('follows', r.follows, 'from', r.effective_from) order by r.effective_from
  ), '[]') into v_cancels
  from public.office_pay_rules r
  where r.organisation_id = p_organisation_id and r.site_id = p_site_id
    and r.effective_from > p_effective_from and r.follows <> p_follows
    and not exists (
      select 1 from public.office_pay_rules n
      where n.organisation_id = p_organisation_id and n.site_id = p_site_id
        and n.version > r.version and n.effective_from <= r.effective_from
    );
  if v_before = p_follows and v_cancels = '[]' then
    raise exception 'That is already how working days count here from that date.'
      using errcode = 'MLOR4';
  end if;

  -- Never one's own pay (MC.1): someone based here now or later asks somebody else.
  if exists (
    select 1 from public.worker_assignments wa
    where wa.organisation_id = p_organisation_id and wa.site_id = p_site_id
      and wa.worker_id in (select private.my_identity_worker_ids())
      and (wa.effective_to is null or wa.effective_to >= p_effective_from)
  ) then
    raise exception 'You are based here, so this could change your own pay. Someone else must set it.'
      using errcode = 'MLOR5';
  end if;

  -- A cycle whose pay is already with an approver, approved or released keeps the rule it was
  -- worked out on.
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.discarded_at is null
      and r.period_end >= p_effective_from and r.status in ('review', 'approved', 'released')
      and (r.kind = 'regular' or (
        r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')
        and exists (
          select 1
          from public.payroll_run_workers x
          join public.worker_assignments wa
            on wa.organisation_id = x.organisation_id and wa.worker_id = x.worker_id
          where x.organisation_id = p_organisation_id and x.run_id = r.id
            and wa.site_id = p_site_id and wa.effective_from <= r.period_end
            and (wa.effective_to is null or wa.effective_to >= p_effective_from)
        )
      ))
  ) then
    raise exception 'The payroll run for that pay cycle, or a later one, is already submitted, approved or released. Choose a later pay cycle.'
      using errcode = 'MLOR3';
  end if;

  select count(*)::integer, count(*) filter (where not exists (
    select 1 from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.worker_id = b.id
      and a.status = 'assigned' and a.shift_date >= p_effective_from
  ))::integer
  into v_people, v_unrostered
  from (
    select distinct w.id
    from public.worker_assignments wa
    join public.workers w on w.organisation_id = wa.organisation_id and w.id = wa.worker_id
    where wa.organisation_id = p_organisation_id and wa.site_id = p_site_id
      and (wa.effective_to is null or wa.effective_to >= p_effective_from)
      and (w.end_date is null or w.end_date >= p_effective_from)
  ) b;

  select coalesce(max(r.version), 0) + 1 into v_version
  from public.office_pay_rules r
  where r.organisation_id = p_organisation_id and r.site_id = p_site_id;
  -- Whether anyone could still approve payroll once this is written (tried and taken back here).
  v_approver := not private.pay_change_leaves_approver(p_organisation_id, p_effective_from, null);
  if not v_approver then
    begin
      insert into public.office_pay_rules (
        organisation_id, site_id, version, follows, effective_from, created_by
      )
      values (p_organisation_id, p_site_id, v_version, p_follows, p_effective_from, v_uid);
      v_approver := private.pay_change_leaves_approver(p_organisation_id, p_effective_from, null);
      raise exception 'tried' using errcode = 'NPTRY';
    exception when sqlstate 'NPTRY' then null;
    end;
  end if;

  if not coalesce(p_dry_run, false) then
    if not v_approver and not coalesce(p_no_approver_known, false) then
      raise exception 'After this, nobody could approve the first payroll it changes. Tick that you know, or ask someone who doesn''t approve payroll to set it.'
        using errcode = 'MLOR6';
    end if;
    insert into public.office_pay_rules (
      organisation_id, site_id, version, follows, effective_from, created_by
    )
    values (p_organisation_id, p_site_id, v_version, p_follows, p_effective_from, v_uid)
    returning id into v_id;
    -- Every draft it can change is worked out again before it goes on.
    update public.payroll_runs r set needs_recalculation = true
    where r.organisation_id = p_organisation_id and r.status = 'draft'
      and (r.kind = 'regular'
        or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
      and r.discarded_at is null and r.period_end >= p_effective_from
      and not r.needs_recalculation;
    perform private.log_audit_impl(
      p_organisation_id, 'office_pay_rule.set', 'office_pay_rules', v_id,
      jsonb_build_object('site_id', p_site_id, 'follows', v_before),
      jsonb_build_object(
        'site_id', p_site_id, 'site_name', v_site.name, 'follows', p_follows,
        'effective_from', p_effective_from, 'version', v_version, 'cancels', v_cancels
      ),
      null
    );
  end if;
  return jsonb_build_object(
    'id', v_id, 'before', v_before, 'cancels', v_cancels, 'people', v_people,
    'unrostered', v_unrostered, 'no_approver', not v_approver
  );
end;
$$;

revoke all on function private.set_office_pay_rule(uuid, uuid, text, date, boolean, boolean)
  from public, anon;
grant execute on function private.set_office_pay_rule(uuid, uuid, text, date, boolean, boolean)
  to authenticated;

create function public.set_office_pay_rule(
  p_organisation_id uuid, p_site_id uuid, p_follows text, p_effective_from date,
  p_dry_run boolean default false, p_no_approver_known boolean default false
)
returns jsonb
language sql
set search_path = ''
as $$
  select private.set_office_pay_rule(
    p_organisation_id, p_site_id, p_follows, p_effective_from, p_dry_run, p_no_approver_known
  )
$$;

revoke all on function public.set_office_pay_rule(uuid, uuid, text, date, boolean, boolean)
  from public, anon;
grant execute on function public.set_office_pay_rule(uuid, uuid, text, date, boolean, boolean)
  to authenticated;

-- One person on their usual days for one pay cycle, or back on the rota. Until that cycle's run is
-- submitted, whether or not its days have passed.
create function private.set_rota_pay_exception(
  p_organisation_id uuid, p_worker_id uuid, p_period_start date, p_usual_days boolean,
  p_reason text, p_dry_run boolean, p_no_approver_known boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_reason text;
  v_start date;
  v_end date;
  v_before boolean;
  v_version integer;
  v_id uuid;
  v_no_approver boolean;
begin
  if private.from_lira_card() then
    raise exception 'How someone''s working days count for pay is set on the pay run, not through Lira.'
      using errcode = 'MLOR0';
  end if;
  -- 12.4's checks: who may write it, never one's own, a reason the approver can read, and the lock.
  select c.by_user, c.reason into v_uid, v_reason
  from private.pay_change_start(p_organisation_id, p_worker_id, p_reason) c;
  if p_usual_days is null then
    raise exception 'Choose the usual days or the rota.' using errcode = '22023';
  end if;
  select p.period_start, p.period_end into v_start, v_end
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start is distinct from p_period_start
    or p_period_start > private.org_today(p_organisation_id) then
    raise exception 'Choose a pay cycle that has started, by its first day.' using errcode = 'MLOR2';
  end if;
  if not exists (
    select 1
    from public.worker_assignments wa
    join private.office_rota_ranges(p_organisation_id) r on r.site_id = wa.site_id
    where wa.organisation_id = p_organisation_id and wa.worker_id = p_worker_id
      and greatest(wa.effective_from, r.from_date, v_start)
        <= least(wa.effective_to, r.to_date, v_end)
  ) then
    raise exception 'They weren''t based at a place on the rota in that pay cycle.'
      using errcode = 'MLOR2';
  end if;
  perform 1 from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.period_start = v_start
    and r.kind in ('regular', 'off_cycle') and r.discarded_at is null
  order by r.id
  for update;
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.period_start = v_start
      and r.status in ('review', 'approved', 'released') and r.discarded_at is null
      and (r.kind = 'regular' or (
        r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')
        and exists (
          select 1 from public.payroll_run_workers x
          where x.organisation_id = p_organisation_id and x.run_id = r.id
            and x.worker_id = p_worker_id
        )
      ))
  ) then
    raise exception 'The payroll run for that pay cycle is already submitted, approved or released.'
      using errcode = 'MLOR3';
  end if;
  v_before := private.on_usual_days_by_hand(p_organisation_id, p_worker_id, v_start);
  if v_before = p_usual_days then
    raise exception 'That is already how their working days count in this pay cycle.'
      using errcode = 'MLOR4';
  end if;
  select coalesce(max(e.version), 0) + 1 into v_version
  from public.rota_pay_exceptions e
  where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
    and e.period_start = v_start;
  -- Tried and taken out again: who could still approve with the row in place.
  begin
    insert into public.rota_pay_exceptions (
      organisation_id, worker_id, period_start, version, usual_days, reason, created_by
    )
    values (p_organisation_id, p_worker_id, v_start, v_version, p_usual_days, v_reason, v_uid);
    v_no_approver := not private.pay_change_leaves_approver(p_organisation_id, v_start, null);
    raise exception 'tried' using errcode = 'NPTRY';
  exception when sqlstate 'NPTRY' then null;
  end;
  if coalesce(p_dry_run, false) then
    return jsonb_build_object('before', v_before, 'no_approver', v_no_approver);
  end if;
  if v_no_approver and not coalesce(p_no_approver_known, false) then
    raise exception 'After this, nobody could approve this payroll. Tick that you know, or ask someone who doesn''t approve payroll to do it.'
      using errcode = 'MLOR6';
  end if;
  insert into public.rota_pay_exceptions (
    organisation_id, worker_id, period_start, version, usual_days, reason, created_by
  )
  values (p_organisation_id, p_worker_id, v_start, v_version, p_usual_days, v_reason, v_uid)
  returning id into v_id;
  update public.payroll_runs r set needs_recalculation = true
  where r.organisation_id = p_organisation_id and r.status = 'draft' and r.period_start = v_start
    and (r.kind = 'regular'
      or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
    and r.discarded_at is null and not r.needs_recalculation;
  perform private.log_audit_impl(
    p_organisation_id, 'rota_pay_exception.set', 'rota_pay_exceptions', v_id,
    jsonb_build_object('worker_id', p_worker_id, 'usual_days', v_before),
    jsonb_build_object(
      'worker_id', p_worker_id, 'period_start', v_start, 'usual_days', p_usual_days,
      'version', v_version
    ),
    v_reason
  );
  return jsonb_build_object('id', v_id, 'before', v_before, 'no_approver', v_no_approver);
end;
$$;

revoke all on function private.set_rota_pay_exception(uuid, uuid, date, boolean, text, boolean, boolean)
  from public, anon;
grant execute on function private.set_rota_pay_exception(uuid, uuid, date, boolean, text, boolean, boolean)
  to authenticated;

create function public.set_rota_pay_exception(
  p_organisation_id uuid, p_worker_id uuid, p_period_start date, p_usual_days boolean,
  p_reason text, p_dry_run boolean default false, p_no_approver_known boolean default false
)
returns jsonb
language sql
set search_path = ''
as $$
  select private.set_rota_pay_exception(
    p_organisation_id, p_worker_id, p_period_start, p_usual_days, p_reason, p_dry_run,
    p_no_approver_known
  )
$$;

revoke all on function public.set_rota_pay_exception(uuid, uuid, date, boolean, text, boolean, boolean)
  from public, anon;
grant execute on function public.set_rota_pay_exception(uuid, uuid, date, boolean, text, boolean, boolean)
  to authenticated;

-- One place as if it followed the rota for a whole pay cycle, for the cost preview: payroll
-- readers only, and nothing is saved.
create function private.office_rota_what_if(
  p_organisation_id uuid, p_site_id uuid, p_period_start date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start date;
  v_end date;
begin
  perform private.require_payroll_reader(p_organisation_id);
  select p.period_start, p.period_end into v_start, v_end
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start is null or v_start <> p_period_start then
    raise exception 'Choose a pay cycle by its first day.' using errcode = '22023';
  end if;
  return private.office_rota_json(p_organisation_id, (
    select coalesce(array_agg(distinct wa.worker_id), '{}')
    from public.worker_assignments wa
    where wa.organisation_id = p_organisation_id and wa.site_id = p_site_id
      and wa.effective_from <= v_end and (wa.effective_to is null or wa.effective_to >= v_start)
  ), v_start, v_end, p_site_id);
end;
$$;

revoke all on function private.office_rota_what_if(uuid, uuid, date) from public, anon;
grant execute on function private.office_rota_what_if(uuid, uuid, date) to authenticated;

create function public.office_rota_what_if(
  p_organisation_id uuid, p_site_id uuid, p_period_start date
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select private.office_rota_what_if(p_organisation_id, p_site_id, p_period_start)
$$;

revoke all on function public.office_rota_what_if(uuid, uuid, date) from public, anon;
grant execute on function public.office_rota_what_if(uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. One's own shifts and mapping, and who changed shifts there
-- ---------------------------------------------------------------------------------------------

-- Under the assign, copy, rotation and fill-a-gap routes alike. A week either side of being based there
-- counts too: a shift there decides whether the days at the move are days off (private.rostered_next).
-- Taking someone off for approved leave
-- (decide_leave_hr) passes: that day still counts as rostered.
create function private.shift_assignments_not_own()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  if coalesce(private.session_uid(), auth.uid()) is null
    or new.worker_id not in (select private.my_identity_worker_ids()) then
    return new;
  end if;
  -- The place on the rota they are based at that day, else the nearest one within the week.
  select s.name into v_name
  from public.worker_assignments wa
  join private.office_rota_ranges(new.organisation_id) r on r.site_id = wa.site_id
  join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
  cross join lateral (
    select greatest(wa.effective_from, r.from_date) as f,
      least(coalesce(wa.effective_to, r.to_date), r.to_date) as t
  ) d
  where wa.organisation_id = new.organisation_id and wa.worker_id = new.worker_id
    and d.f <= d.t and d.f <= new.shift_date + 7 and d.t >= new.shift_date - 7
  order by greatest(d.f - new.shift_date, new.shift_date - d.t, 0), s.name
  limit 1;
  if not found then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.removed_reason = 'on_leave' and exists (
    select 1 from public.leave_requests q
    where q.organisation_id = new.organisation_id and q.worker_id = new.worker_id
      and q.status = 'approved' and new.shift_date between q.start_date and q.end_date
  ) then
    return new;
  end if;
  raise exception 'The rota decides your own pay at %, so someone else must change your shifts.', v_name
    using errcode = 'MLPOW';
end;
$$;

revoke all on function private.shift_assignments_not_own() from public, anon, authenticated;

-- After shift_assignments_guard (triggers run in name order), which fills the day.
create trigger shift_assignments_not_own_insert before insert on public.shift_assignments
  for each row execute function private.shift_assignments_not_own();
create trigger shift_assignments_not_own_update before update on public.shift_assignments
  for each row when (new.status is distinct from old.status)
  execute function private.shift_assignments_not_own();
alter table public.shift_assignments enable always trigger shift_assignments_not_own_insert;
alter table public.shift_assignments enable always trigger shift_assignments_not_own_update;

-- The days some people follow a rota, by person.
create function private.rota_days_of(p_organisation_id uuid, p_worker_ids uuid[])
returns table (worker_id uuid, days datemultirange)
language sql
stable
security definer
set search_path = ''
as $$
  select wa.worker_id, range_agg(
    daterange(wa.effective_from, wa.effective_to, '[]') * daterange(r.from_date, r.to_date, '[]')
  )
  from public.worker_assignments wa
  join private.office_rota_ranges(p_organisation_id) r on r.site_id = wa.site_id
  where wa.organisation_id = p_organisation_id and wa.worker_id = any (p_worker_ids)
  group by wa.worker_id
$$;

revoke all on function private.rota_days_of(uuid, uuid[]) from public, anon, authenticated;

-- A mapping deleted before it began leaves no row to date; an approval already under way must see it.
create table private.office_mapping_deletes (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  created_at timestamptz not null default clock_timestamp()
);
create index office_mapping_deletes_worker_idx
  on private.office_mapping_deletes (organisation_id, worker_id, created_at);
revoke all on table private.office_mapping_deletes from public, anon, authenticated, service_role;
comment on table private.office_mapping_deletes is
  'When a mapping to one of the company''s own premises was deleted, while a place there has a rota pay setting (slice 12.7), so an approval under way refuses.';

-- Before one's own mapping changes: the days one follows a rota, kept for this transaction (the first
-- time only), as 12.9 does for clocking in.
create function private.worker_assignments_own_rota_before()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organisation_id, old.organisation_id);
  v_worker uuid := coalesce(new.worker_id, old.worker_id);
begin
  if not exists (select 1 from public.office_pay_rules o where o.organisation_id = v_org) then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    insert into private.office_mapping_deletes (organisation_id, worker_id) values (v_org, v_worker);
  end if;
  if coalesce(private.session_uid(), auth.uid()) is not null
    and v_worker in (select private.my_identity_worker_ids())
    and not coalesce(
      nullif(current_setting('metalira.rota_own', true), '')::jsonb ? v_worker::text, false
    ) then
    perform set_config('metalira.rota_own', (
      coalesce(nullif(current_setting('metalira.rota_own', true), '')::jsonb, '{}')
      || jsonb_build_object(v_worker, coalesce(
        (select d.days::text from private.rota_days_of(v_org, array[v_worker]) d), '{}'
      ))
    )::text, true);
  end if;
  return coalesce(new, old);
end;
$$;

revoke all on function private.worker_assignments_own_rota_before() from public, anon, authenticated;

-- At the end of the transaction: nobody has moved themselves onto a rota, or off one. Days outside
-- their employment say nothing about pay.
create function private.worker_assignments_own_rota_after()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organisation_id, old.organisation_id);
  v_worker uuid := coalesce(new.worker_id, old.worker_id);
  v_was text := nullif(current_setting('metalira.rota_own', true), '')::jsonb ->> v_worker::text;
  v_employed datemultirange;
begin
  if v_was is null then
    return null;
  end if;
  select datemultirange(daterange(w.start_date, w.end_date, '[]')) into v_employed
  from public.workers w where w.organisation_id = v_org and w.id = v_worker;
  if v_was::datemultirange * v_employed is distinct from coalesce(
    (select d.days from private.rota_days_of(v_org, array[v_worker]) d), '{}'
  ) * v_employed then
    raise exception 'The rota decides pay at one of these places, so this could change your own pay. Someone else must move you.'
      using errcode = 'MLOR7';
  end if;
  return null;
end;
$$;

revoke all on function private.worker_assignments_own_rota_after() from public, anon, authenticated;

create trigger worker_assignments_own_rota_before before insert or update
  on public.worker_assignments
  for each row when (new.site_id is not null)
  execute function private.worker_assignments_own_rota_before();
create trigger worker_assignments_own_rota_before_delete before delete on public.worker_assignments
  for each row when (not private.deleting_company_row(old.organisation_id) and (old.site_id is not null))
  execute function private.worker_assignments_own_rota_before();
create constraint trigger worker_assignments_own_rota after insert or update
  on public.worker_assignments deferrable initially deferred
  for each row when (new.site_id is not null)
  execute function private.worker_assignments_own_rota_after();
create constraint trigger worker_assignments_own_rota_delete after delete
  on public.worker_assignments deferrable initially deferred
  for each row when (not private.deleting_company_row(old.organisation_id) and (old.site_id is not null))
  execute function private.worker_assignments_own_rota_after();
alter table public.worker_assignments enable always trigger worker_assignments_own_rota_before;
alter table public.worker_assignments enable always trigger worker_assignments_own_rota_before_delete;
alter table public.worker_assignments enable always trigger worker_assignments_own_rota;
alter table public.worker_assignments enable always trigger worker_assignments_own_rota_delete;

-- Who among those who can approve payroll put someone on or off a shift there in a run's cycle. The
-- approve step says so; it stops nobody (security review L3).
create function private.office_rota_editors(p_organisation_id uuid, p_run_id uuid)
returns table (site_id uuid, site_name text, user_id uuid, full_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_payroll_reader(p_organisation_id);
  return query
  select distinct s.id, s.name, who.user_id, p.full_name
  from public.payroll_runs r
  join private.office_rota_ranges(p_organisation_id) o
    on o.from_date <= r.period_end and o.to_date >= r.period_start
  join public.sites s on s.organisation_id = p_organisation_id and s.id = o.site_id
  join public.worker_assignments wa
    on wa.organisation_id = p_organisation_id and wa.site_id = o.site_id
  join public.payslips x
    on x.organisation_id = p_organisation_id and x.run_id = r.id and x.worker_id = wa.worker_id
  join public.shift_assignments a
    on a.organisation_id = p_organisation_id and a.worker_id = wa.worker_id
    and a.shift_date between greatest(r.period_start, o.from_date, wa.effective_from)
      and least(r.period_end, o.to_date, coalesce(wa.effective_to, r.period_end))
  cross join lateral (
    select a.assigned_by
    union
    select a.removed_by where a.removed_reason is distinct from 'on_leave'
  ) who(user_id)
  left join public.profiles p on p.user_id = who.user_id
  where r.organisation_id = p_organisation_id and r.id = p_run_id
    and who.user_id is not null
    and private.payroll_approver_confirmed(p_organisation_id, who.user_id);
end;
$$;

revoke all on function private.office_rota_editors(uuid, uuid) from public, anon;
grant execute on function private.office_rota_editors(uuid, uuid) to authenticated;

create function public.office_rota_editors(p_organisation_id uuid, p_run_id uuid)
returns table (site_id uuid, site_name text, user_id uuid, full_name text)
language sql
stable
set search_path = ''
as $$
  select e.site_id, e.site_name, e.user_id, e.full_name
  from private.office_rota_editors(p_organisation_id, p_run_id) e
$$;

revoke all on function public.office_rota_editors(uuid, uuid) from public, anon;
grant execute on function public.office_rota_editors(uuid, uuid) to authenticated;

-- Whose shifts or place changed after a run was worked out, where the rota decides pay, up to a week
-- after its cycle: so a refused approval can say so. For those who read payroll; it decides nothing.
create function private.office_rota_changes(p_organisation_id uuid, p_run_id uuid)
returns table (worker_name text, site_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_payroll_reader(p_organisation_id);
  return query
  with run as (
    select r.period_start, r.period_end, r.calculated_at
    from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
      and exists (
        select 1 from public.office_pay_rules o where o.organisation_id = p_organisation_id
      )
  ),
  people as (
    select x.worker_id from public.payslips x
    where x.organisation_id = p_organisation_id and x.run_id = p_run_id
  ),
  changed as (
    select a.worker_id, a.site_id
    from run
    join public.shift_assignments a
      on a.organisation_id = p_organisation_id
        and a.shift_date between run.period_start and run.period_end + 7
        and greatest(a.assigned_at, a.created_at, a.removed_at) > run.calculated_at
    where a.worker_id in (select p.worker_id from people p)
      and (private.on_rota_day(p_organisation_id, a.worker_id, a.shift_date)
        or (a.shift_date > run.period_end
          and private.on_rota_day(p_organisation_id, a.worker_id, run.period_end)))
    union
    select wa.worker_id, wa.site_id
    from run
    join public.worker_assignments wa
      on wa.organisation_id = p_organisation_id
        and wa.effective_from between run.period_start and run.period_end + 7
        and greatest(wa.created_at, wa.updated_at) > run.calculated_at
    where wa.worker_id in (select p.worker_id from people p)
      and (private.on_rota_day(p_organisation_id, wa.worker_id, wa.effective_from)
        or private.on_rota_day(p_organisation_id, wa.worker_id, wa.effective_from - 1))
  )
  select concat_ws(' ', w.first_name, w.last_name), s.name
  from changed c
  join public.workers w on w.organisation_id = p_organisation_id and w.id = c.worker_id
  join public.sites s on s.organisation_id = p_organisation_id and s.id = c.site_id
  order by 1, 2;
end;
$$;

revoke all on function private.office_rota_changes(uuid, uuid) from public, anon;
grant execute on function private.office_rota_changes(uuid, uuid) to authenticated;

create function public.office_rota_changes(p_organisation_id uuid, p_run_id uuid)
returns table (worker_name text, site_name text)
language sql
stable
set search_path = ''
as $$
  select c.worker_name, c.site_name
  from private.office_rota_changes(p_organisation_id, p_run_id) c
$$;

revoke all on function public.office_rota_changes(uuid, uuid) from public, anon;
grant execute on function public.office_rota_changes(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. The payroll read and the approval
-- ---------------------------------------------------------------------------------------------

-- Replaces a line of a live function, which must be there exactly p_times. Dropped below.
create function private.patch_times(
  p_function regprocedure, p_line text, p_new text, p_times integer default 1
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> p_times then
    raise exception '%: expected this % times: %', p_function, p_times, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

do $patch$
declare
  v_run constant regprocedure := 'private.payroll_run_inputs(uuid, date, uuid[], uuid)'::regprocedure;
  v_approve constant regprocedure := 'private.approve_payroll_run(uuid, uuid)'::regprocedure;
  v_copy constant regprocedure :=
    'private.copy_last_week(uuid, uuid, date, boolean)'::regprocedure;
  v_bulk constant regprocedure :=
    'private.bulk_map_workers(uuid, uuid[], uuid, uuid[], text, boolean)'::regprocedure;
  v_count constant regprocedure :=
    'private.leave_count_days(uuid, uuid, text, date, date)'::regprocedure;
  v_calendar constant regprocedure := 'private.my_leave_calendar(uuid, date, date)'::regprocedure;
  v_answer constant regprocedure :=
    'private.answer_leave_days(uuid, uuid, date[], date[], text, boolean, boolean, uuid)';
  v_data regprocedure :=
    'private.leave_no_shift_data(uuid, uuid, date, date, text, timestamptz)'::regprocedure;
  v_rule constant regprocedure := 'private.leave_days_without_shift(uuid, uuid, date, date, text, uuid, timestamptz, daterange, boolean)'::regprocedure;
  v_json constant regprocedure := 'private.leave_no_shift_json(uuid, uuid, date, date, timestamptz, daterange)'::regprocedure;
  v_expected constant regprocedure := 'private.leave_days_expected(uuid, uuid)'::regprocedure;
  v_severity constant regprocedure := 'private.payroll_anomaly_severity(text)'::regprocedure;
  v_authors constant regprocedure :=
    'private.pay_change_authors(uuid, uuid, text, date, date, timestamptz)'::regprocedure;
  v_remove constant regprocedure := 'private.remove_assignment(uuid, uuid, text)'::regprocedure;
  v_audit constant regprocedure := 'public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure;
begin
  -- 12.7: "on_leave" is approved leave's own mark on a shift (payroll still counts that day as
  -- rostered), so nobody types it as their reason.
  perform private.patch_times(v_remove, '  if v_reason is not null and (
    char_length(v_reason) > 500', '  if lower(v_reason) = ''on_leave'' then -- 12.7
    raise exception ''Say why in your own words: that word is kept for approved leave.''
      using errcode = ''MLRS0'';
  end if;
  if v_reason is not null and (
    char_length(v_reason) > 500');
  -- 12.7: only the change itself writes these (and 12.9's), never a member directly.
  perform private.patch_times(v_audit, '  -- 12.10
  or p_action like ''payroll.leave\_days\_%'' then', '  -- 12.10
  or p_action like ''payroll.leave\_days\_%''
  -- 12.7, and 12.9''s own
  or p_action in (''office_pay_rule.set'', ''rota_pay_exception.set'', ''attendance.set'') then');

  perform private.patch_times(v_run, '  v_attendance jsonb; -- 12.9', '  v_attendance jsonb; -- 12.9
  v_rota jsonb; -- 12.7');
  perform private.patch_times(v_run, '    p_organisation_id, v_workers, v_arrears_from, v_end
  );
', '    p_organisation_id, v_workers, v_arrears_from, v_end
  );
  -- 12.7: empty unless one of the company''s own premises follows its rota, so every other run
  -- keeps its inputs (and hash).
  v_rota := private.office_rota_json(p_organisation_id, v_workers, v_arrears_from, v_end);
');
  perform private.patch_times(v_run,
    '        ) || coalesce(v_attendance -> w.id::text, ''{}''::jsonb) -- 12.9',
    '        ) || coalesce(v_attendance -> w.id::text, ''{}''::jsonb) -- 12.9
          || coalesce(v_rota -> w.id::text, ''{}''::jsonb) -- 12.7');
  -- 12.7: a week''s shifts at a place on the rota count as a client''s do (rank, days, paid).
  perform private.patch_times(v_run,
    'and not private.on_office_day(p_organisation_id, w.id, l2.work_date)',
    'and not private.on_usual_office_day(p_organisation_id, w.id, l2.work_date)', 2);
  perform private.patch_times(v_run,
    'and not private.on_office_day(p_organisation_id, w.id, s.from_date)',
    'and not private.on_usual_office_day(p_organisation_id, w.id, s.from_date)');

  perform private.patch_times(v_approve, '      and exists (
        select 1 from public.attendance_settings s
        where s.organisation_id = p_organisation_id and s.scope = ''site''
      )', '      and (exists (
        select 1 from public.attendance_settings s
        where s.organisation_id = p_organisation_id and s.scope = ''site''
      ) or exists ( -- 12.7: or a place''s rota decides its working days
        select 1 from public.office_pay_rules o where o.organisation_id = p_organisation_id
      ))
    -- 12.7: how working days count at one of the company''s own premises changed since then. Ten
    -- seconds more, as 12.9''s above: a change is stamped before it commits.
    union all
    select 1
    from public.office_pay_rules o
    where o.organisation_id = p_organisation_id and o.effective_from <= v_run.period_end
      and o.created_at > v_check.read_started_at - interval ''10 seconds''
    -- 12.7: or someone moves to or from such a place in the week after the cycle (private.rostered_next).
    union all
    select 1
    from public.worker_assignments a
    left join public.office_pay_rules o
      on o.organisation_id = a.organisation_id and o.site_id = a.site_id
        and o.effective_from between v_run.period_end + 1 and v_run.period_end + 7
    where a.organisation_id = p_organisation_id and a.worker_id in (select worker_id from scope)
      and a.effective_from between v_run.period_end + 1 and v_run.period_end + 7
      and greatest(a.created_at, a.updated_at, o.created_at)
        > v_check.read_started_at - interval ''10 seconds''
      and exists (
        select 1 from public.office_pay_rules r where r.organisation_id = p_organisation_id
      )
    union all
    select 1
    from public.rota_pay_exceptions e
    where e.organisation_id = p_organisation_id and e.worker_id in (select worker_id from scope)
      and e.created_at > v_check.read_started_at - interval ''10 seconds''
    -- 12.7: a shift added or taken off since then, on a day the rota decides (after the last one
    -- planned too: it moves where the rota ends), or a mapping deleted.
    union all
    select 1
    from public.shift_assignments a
    where a.organisation_id = p_organisation_id and a.worker_id in (select worker_id from scope)
      and greatest(a.assigned_at, a.created_at, a.removed_at)
        > v_check.read_started_at - interval ''10 seconds''
      and (private.on_rota_day(p_organisation_id, a.worker_id, a.shift_date)
        or (a.shift_date between v_run.period_end + 1 and v_run.period_end + 7
          and private.on_rota_day(p_organisation_id, a.worker_id, v_run.period_end)))
    union all
    select 1
    from private.office_mapping_deletes m
    where m.organisation_id = p_organisation_id and m.worker_id in (select worker_id from scope)
      and m.created_at > v_check.read_started_at - interval ''10 seconds''');

  -- 12.7: one's own shifts there are left out of a copy, with the reason (MLPOW), as others are.
  perform private.patch_times(v_copy, 'or sqlstate ''MLTG9''', 'or sqlstate ''MLTG9'' or sqlstate ''MLPOW'' /* 12.7 */');
  -- 12.7: moving oneself is refused on its own line, not at the end of the whole batch.
  perform private.patch_times(v_bulk,
    '          public.worker_assignments_attendance_delete immediate;',
    '          public.worker_assignments_attendance_delete,
          public.worker_assignments_own_rota, public.worker_assignments_own_rota_delete immediate; -- 12.7');
  perform private.patch_times(v_bulk,
    '          public.worker_assignments_attendance_delete deferred;',
    '          public.worker_assignments_attendance_delete,
          public.worker_assignments_own_rota, public.worker_assignments_own_rota_delete deferred; -- 12.7');
  perform private.patch_times(v_bulk, '(''MLTG3'', ''MLTG7'')', '(''MLTG3'', ''MLTG7'', ''MLOR7'')');

  -- 12.7: slice 12.10's rule at a place on the rota: those days are no longer left to the usual days.
  -- p_site: one place as if it followed the rota, for the cost preview.
  perform private.patch_times(v_data, 'DEFAULT NULL::timestamp with time zone)',
    'DEFAULT NULL::timestamp with time zone, p_site uuid DEFAULT NULL::uuid)');
  v_data := 'private.leave_no_shift_data(uuid, uuid, date, date, text, timestamptz, uuid)'::regprocedure;
  drop function private.leave_no_shift_data(uuid, uuid, date, date, text, timestamptz);
  revoke all on function private.leave_no_shift_data(uuid, uuid, date, date, text, timestamptz, uuid)
    from public, anon, authenticated;
  perform private.patch_times(v_data, 'if p_where <> ''client_sites'' then',
    'if p_where not in (''client_sites'', ''own_premises'') then -- 12.7');
  perform private.patch_times(v_data, '  skip as materialized (
    select wa.effective_from as f, coalesce(wa.effective_to, ''2100-12-31'') as t
    from public.worker_assignments wa
    join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
    where wa.organisation_id = p_organisation_id and wa.worker_id = p_worker_id
      and s.kind = ''office''
    union all', '  -- 12.7: except where the rota decides pay, unless they are on their usual days for that cycle.
  offices as materialized (
    select wa.site_id,
      daterange(wa.effective_from, coalesce(wa.effective_to, ''2100-12-31''), ''[]'') as days
    from public.worker_assignments wa
    join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
    where wa.organisation_id = p_organisation_id and wa.worker_id = p_worker_id
      and s.kind = ''office''
  ),
  on_rota as materialized (
    select r.site_id, daterange(r.from_date, r.to_date, ''[]'') as days
    from private.office_rota_ranges(p_organisation_id) r
    where p_where = ''own_premises''
    union all
    select p_site, daterange(''2000-01-01'', ''2100-12-31'', ''[]'')
    where p_where = ''own_premises'' and p_site is not null
  ),
  by_hand as materialized (
    select daterange(x.period_start, private.timesheet_period_end(x.period_start), ''[]'') as days
    from (
      select distinct on (e.period_start) e.period_start, e.usual_days
      from public.rota_pay_exceptions e
      where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
      order by e.period_start, e.version desc
    ) x
    where x.usual_days
  ),
  skip as materialized (
    select lower(u.days) as f, upper(u.days) - 1 as t
    from offices o
    cross join lateral unnest(
      datemultirange(o.days) - coalesce((
        select range_agg(r.days) from on_rota r where r.site_id = o.site_id
      ), ''{}'')
    ) u(days)
    union all
    select lower(o.days * h.days), upper(o.days * h.days) - 1
    from offices o
    join by_hand h on h.days && o.days
    union all');
  perform private.patch_times(v_rule, 'p_where, p_as_of
  );', 'p_where, p_as_of, p_site -- 12.7
  );');
  perform private.patch_times(v_json, '''client_sites''', '''own_premises''', 2);
  perform private.patch_times(v_json, 'f.day >= s.starts_on',
    'private.leave_no_shift_applies(p_organisation_id, p_worker_id, f.day)', 2);
  perform private.patch_times(v_json, '  cross join (select private.leave_no_shift_from(p_organisation_id) as starts_on) s
', '');
  perform private.patch_times(v_expected, '''client_sites''', '''own_premises''');
  -- 12.7: the pay shown before an answer is confirmed also moves the rota's last day.
  perform private.patch_times(v_answer, '''leave_no_shift'', coalesce(private.leave_no_shift_json(',
    '''rota_days'', coalesce(private.office_rota_json( -- 12.7
          p_organisation_id, array[v_worker], v_run.period_start - 400, v_run.period_end
        ) -> v_worker::text -> ''rota_days'', ''[]''::jsonb),
        ''leave_no_shift'', coalesce(private.leave_no_shift_json(');
  perform private.patch_times(v_count, '''client_sites''', '''own_premises''');
  perform private.patch_times(v_count, 'n.day >= private.leave_no_shift_from(p_organisation_id)',
    'private.leave_no_shift_applies(p_organisation_id, p_worker_id, n.day)');
  perform private.patch_times(v_calendar, '''client_sites''', '''own_premises''');
  perform private.patch_times(v_calendar,
    '''starts_on'', private.leave_no_shift_from(p_organisation_id)',
    '''starts_on'', case when exists ( -- 12.7: there, from its first day
          select 1 from generate_series(p_from, p_to, interval ''1 day'') g
          where private.on_rota_day(p_organisation_id, v_worker, g::date)
        ) then ''2000-01-01'' else private.leave_no_shift_from(p_organisation_id) end');

  perform private.patch_times(v_severity, '''paid_here_again'', ''paye_gap_outside'', ''was_paid_outside''',
    '''paid_here_again'', ''paye_gap_outside'', ''was_paid_outside'',
      -- 12.7: at a place on the rota, the rota stops before the cycle does; or nothing was planned in
      -- it; or days were worked there without a shift and are paid as off days.
      ''rota_ends_early'', ''rota_nothing_planned'', ''rota_days_unrostered'',
      -- 12.7: under two weeks of the cycle there, with leave in it.
      ''rota_short_with_leave''');

  perform private.patch_times(v_authors, '  select v.created_by
  from before b', '  -- 12.7: and whoever set how working days count at one of the company''s own premises.
  select o.author
  from private.office_pay_authors(
    p_organisation_id, p_run_id, p_kind, p_start, p_end, p_approved_at
  ) o(author)
  union
  select v.created_by
  from before b');
end;
$patch$;

drop function private.patch_times(regprocedure, text, text, integer);
