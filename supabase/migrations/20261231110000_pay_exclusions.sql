-- Slice 12.4: people not paid through payroll (docs/PHASE_12.md 12.4).
--
-- 1. public.worker_pay_exclusions: "Not paid through Metalira" for one person, from a pay cycle,
--    with a reason. Dated versions, insert-only: the state for a pay cycle is the newest version
--    whose effective_from is on or before the cycle's first day, so each version overrides what
--    was said before from its own cycle on, and nothing is ever edited. Nobody is excluded until
--    someone says so: existing companies see no change.
-- 2. private.pay_excluded(org, worker, cycle): that state, read by everything below.
-- 3. set_worker_pay_exclusion(org, worker, excluded, from, reason, dry run): owner, super admin
--    and HR (their packs) whose role shows Payroll; never one's own record, however it is linked
--    (MLPOW, private.assert_not_own_pay); never through Lira (MLNP0). It takes the per-company
--    payroll lock and then the run rows it touches, so it can't cross a run being made, submitted
--    or approved. A draft it affects must be recalculated.
-- 4. Restated from their latest definitions, every line kept (the lines marked "12.4" are the
--    only changes): private.payroll_run_inputs, private.create_payroll_run,
--    private.payroll_run_touchers, private.payroll_anomaly_severity,
--    private.my_pay_estimate_inputs.
-- 5. Guards: an excluded person is never put on an off-cycle run, given an adjustment or given a
--    payslip for that cycle (MLNP7); a run is submitted or approved only when no exclusion that
--    affects it was written since it was worked out (MLPRD, MLPRF).
-- 6. payroll_left_out(org, cycle, run): who a run leaves out, why, and what they have in the
--    cycle that would otherwise be paid. For payroll readers.
-- 7. payroll_brought_back(org, cycle, run): who is paid here again, why, and what is still owed.
-- 8. public.worker_pay_settlements: "settled outside Metalira", one record for named owed days or a
--    whole returned cycle, with a reason; undone by another record. Written only by
--    settle_worker_pay, with the same roles and refusals. Nothing owed ever drops off a list
--    until it is paid or settled. worker_pay_open(org, worker) is that list for one person.
-- 9. public.log_audit restated: nobody writes this slice's own audit events by hand.
-- Late days follow one rule (private.pay_day_left_out): what a posted run did decides, never
-- today's versions or today's pay calendar.
--
-- Refusals: MLNP0 through Lira; MLNP1 the history is kept as written; MLNP2 the cycle, date or
-- reason isn't usable; MLNP3 a run from that cycle on is submitted, approved or released; MLNP4
-- they are already paid here; MLNP5 an off-cycle run holds them; MLNP6 a draft holds items for
-- them; MLNP7 they aren't paid here in that cycle; MLNP8 there is nothing like that to settle or
-- undo; MLNP9 the cycle was settled outside; MLNPA nobody would be left to approve payroll and the
-- person hasn't said they know.

-- ---------------------------------------------------------------------------------------------
-- 1. worker_pay_exclusions
-- ---------------------------------------------------------------------------------------------

create table public.worker_pay_exclusions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  version integer not null constraint worker_pay_exclusions_version check (version >= 1),
  excluded boolean not null,
  -- The first day of the pay cycle it applies from.
  effective_from date not null
    constraint worker_pay_exclusions_from check (effective_from between '2000-01-01' and '2100-12-31'),
  reason text not null
    constraint worker_pay_exclusions_reason check (char_length(reason) between 3 and 300),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint worker_pay_exclusions_organisation_id_id_key unique (organisation_id, id),
  constraint worker_pay_exclusions_version_key unique (organisation_id, worker_id, version),
  constraint worker_pay_exclusions_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);

comment on table public.worker_pay_exclusions is
  'People the company pays outside Metalira, from a pay cycle, with a reason (slice 12.4). Insert-only versions: the newest version from the cycle''s first day or before is in force. Written only by set_worker_pay_exclusion.';

create function private.worker_pay_exclusions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Who is paid outside Metalira is kept as it was written. Add a change instead.'
      using errcode = 'MLNP1';
  end if;
  -- The statement's clock, as a run compares it with when it was worked out.
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.worker_pay_exclusions_guard() from public, anon, authenticated;

create trigger worker_pay_exclusions_stamp before insert or update on public.worker_pay_exclusions
  for each row execute function private.worker_pay_exclusions_guard();
create trigger worker_pay_exclusions_guard before delete on public.worker_pay_exclusions
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_pay_exclusions_guard();
create trigger worker_pay_exclusions_no_truncate before truncate on public.worker_pay_exclusions
  for each statement execute function private.append_only_no_truncate();
alter table public.worker_pay_exclusions enable always trigger worker_pay_exclusions_stamp;
alter table public.worker_pay_exclusions enable always trigger worker_pay_exclusions_guard;
alter table public.worker_pay_exclusions enable always trigger worker_pay_exclusions_no_truncate;

alter table public.worker_pay_exclusions enable row level security;
create policy worker_pay_exclusions_select on public.worker_pay_exclusions
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
create policy worker_pay_exclusions_area on public.worker_pay_exclusions as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['payroll'])));
revoke all on table public.worker_pay_exclusions from anon, authenticated, service_role;
grant select on table public.worker_pay_exclusions to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('worker_pay_exclusions', '{payroll}', '{payroll}', null, false, null);

create trigger worker_pay_exclusions_area_ins after insert on public.worker_pay_exclusions
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger worker_pay_exclusions_area_upd after update on public.worker_pay_exclusions
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger worker_pay_exclusions_area_del after delete on public.worker_pay_exclusions
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.worker_pay_exclusions enable always trigger worker_pay_exclusions_area_ins;
alter table public.worker_pay_exclusions enable always trigger worker_pay_exclusions_area_upd;
alter table public.worker_pay_exclusions enable always trigger worker_pay_exclusions_area_del;

-- ---------------------------------------------------------------------------------------------
-- 1b. worker_pay_settlements
-- ---------------------------------------------------------------------------------------------

create table public.worker_pay_settlements (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  -- Exactly one: the approved run whose cycle was settled outside; the owed days that were; or the
  -- record this one undoes.
  run_id uuid,
  days date[],
  undoes uuid,
  reason text not null
    constraint worker_pay_settlements_reason check (char_length(reason) between 3 and 300),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint worker_pay_settlements_one check (num_nonnulls(run_id, days, undoes) = 1),
  constraint worker_pay_settlements_days check (
    days is null or (cardinality(days) between 1 and 1000 and array_position(days, null) is null)
  ),
  constraint worker_pay_settlements_organisation_id_id_key unique (organisation_id, id),
  constraint worker_pay_settlements_undone_once unique (organisation_id, undoes),
  constraint worker_pay_settlements_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint worker_pay_settlements_run_fkey foreign key (organisation_id, run_id)
    references public.payroll_runs (organisation_id, id),
  constraint worker_pay_settlements_undoes_fkey foreign key (organisation_id, undoes)
    references public.worker_pay_settlements (organisation_id, id)
);

create index worker_pay_settlements_worker_idx
  on public.worker_pay_settlements (organisation_id, worker_id);

comment on table public.worker_pay_settlements is
  'Owed days, or a returned pay cycle, the company settled outside Metalira (slice 12.4). Insert-only: a mistake is undone by a new record. Written only by settle_worker_pay.';

create trigger worker_pay_settlements_stamp before insert or update on public.worker_pay_settlements
  for each row execute function private.worker_pay_exclusions_guard();
create trigger worker_pay_settlements_guard before delete on public.worker_pay_settlements
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_pay_exclusions_guard();
create trigger worker_pay_settlements_no_truncate before truncate on public.worker_pay_settlements
  for each statement execute function private.append_only_no_truncate();
alter table public.worker_pay_settlements enable always trigger worker_pay_settlements_stamp;
alter table public.worker_pay_settlements enable always trigger worker_pay_settlements_guard;
alter table public.worker_pay_settlements enable always trigger worker_pay_settlements_no_truncate;

alter table public.worker_pay_settlements enable row level security;
create policy worker_pay_settlements_select on public.worker_pay_settlements
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'hr', 'finance'])));
create policy worker_pay_settlements_area on public.worker_pay_settlements as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['payroll'])));
revoke all on table public.worker_pay_settlements from anon, authenticated, service_role;
grant select on table public.worker_pay_settlements to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('worker_pay_settlements', '{payroll}', '{payroll}', null, false, null);

create trigger worker_pay_settlements_area_ins after insert on public.worker_pay_settlements
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger worker_pay_settlements_area_upd after update on public.worker_pay_settlements
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger worker_pay_settlements_area_del after delete on public.worker_pay_settlements
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.worker_pay_settlements enable always trigger worker_pay_settlements_area_ins;
alter table public.worker_pay_settlements enable always trigger worker_pay_settlements_area_upd;
alter table public.worker_pay_settlements enable always trigger worker_pay_settlements_area_del;

-- ---------------------------------------------------------------------------------------------
-- 2. The state for a pay cycle
-- ---------------------------------------------------------------------------------------------

-- The version in force for a pay cycle (its first day): the newest one from that day or before, as
-- it stood at p_as_of (null: now).
create function private.pay_exclusion_at(
  p_organisation_id uuid, p_worker_id uuid, p_cycle_start date, p_as_of timestamptz
)
returns setof public.worker_pay_exclusions
language sql
stable
security definer
set search_path = ''
as $$
  select e.*
  from public.worker_pay_exclusions e
  where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
    and e.effective_from <= p_cycle_start
    and (p_as_of is null or e.created_at <= p_as_of)
  order by e.version desc
  limit 1
$$;

revoke all on function private.pay_exclusion_at(uuid, uuid, date, timestamptz)
  from public, anon, authenticated;

-- Whether this person is paid outside Metalira in the pay cycle starting that day.
create function private.pay_excluded(
  p_organisation_id uuid, p_worker_id uuid, p_cycle_start date
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select e.excluded
    from private.pay_exclusion_at(p_organisation_id, p_worker_id, p_cycle_start, null) e
  ), false)
$$;

revoke all on function private.pay_excluded(uuid, uuid, date) from public, anon, authenticated;

-- Whether a payslip that stands (regular, final pay or missed worker) paid them for the cycle that
-- starts that day.
create function private.pay_cycle_paid(p_organisation_id uuid, p_worker_id uuid, p_start date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.payslips s
    join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
    where s.organisation_id = p_organisation_id and s.worker_id = p_worker_id
      and r.status in ('approved', 'released') and r.period_start = p_start
      and (r.kind = 'regular'
        or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
  )
$$;

revoke all on function private.pay_cycle_paid(uuid, uuid, date) from public, anon, authenticated;

-- The posted regular runs that left this person out as not paid here (as it stood when each was
-- approved, whatever was written since) and that no payslip has paid them for since.
create function private.pay_runs_left_out(p_organisation_id uuid, p_worker_id uuid)
returns table (run_id uuid, period_start date, period_end date, pay_date date)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.period_start, r.period_end, r.pay_date
  from public.payroll_runs r
  join public.workers w on w.organisation_id = r.organisation_id and w.id = p_worker_id
  where r.organisation_id = p_organisation_id and r.kind = 'regular'
    and r.status in ('approved', 'released')
    and w.start_date <= r.period_end and (w.end_date is null or w.end_date >= r.period_start)
    and exists (
      select 1
      from private.pay_exclusion_at(
        p_organisation_id, p_worker_id, r.period_start, r.approved_at
      ) e
      where e.excluded
    )
    and not private.pay_cycle_paid(p_organisation_id, p_worker_id, r.period_start)
$$;

revoke all on function private.pay_runs_left_out(uuid, uuid) from public, anon, authenticated;

-- One rule for late days (12.4 review): what a posted run did decides, never today's versions or
-- today's pay calendar. The posted regular run whose period covers the day (the earliest, if the
-- pay calendar moved and two do) left this person out as not paid here, and no payslip has paid
-- them for that cycle since: the day was settled outside, and it is never arrears here. A
-- missed-worker run for the cycle is the way to pay it here; once that is posted, a later day
-- follows the normal rules again. A day someone recorded as settled outside is never arrears either.
create function private.pay_day_left_out(p_organisation_id uuid, p_worker_id uuid, p_day date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.worker_pay_settlements t
    where t.organisation_id = p_organisation_id and t.worker_id = p_worker_id
      and p_day = any (t.days)
      and not exists (
        select 1 from public.worker_pay_settlements u
        where u.organisation_id = p_organisation_id and u.undoes = t.id
      )
  )
  or coalesce((
    select not private.pay_cycle_paid(p_organisation_id, p_worker_id, c.period_start)
      and exists (
        select 1
        from private.pay_exclusion_at(
          p_organisation_id, p_worker_id, c.period_start, c.approved_at
        ) e
        where e.excluded
      )
    from (
      select r.period_start, r.approved_at
      from public.payroll_runs r
      where r.organisation_id = p_organisation_id and r.kind = 'regular'
        and r.status in ('approved', 'released')
        and p_day between r.period_start and r.period_end
      order by r.period_start, r.approved_at
      limit 1
    ) c
  ), false)
$$;

revoke all on function private.pay_day_left_out(uuid, uuid, date) from public, anon, authenticated;

-- Whether anything a run for this cycle would pay was recorded as settled outside: the whole cycle,
-- or (with p_end) days in it. Such a run refuses the person (MLNP9) rather than leave days out: a monthly salary
-- doesn't come from its days, and they also count towards the weekly off day.
create function private.pay_settled_in(
  p_organisation_id uuid, p_worker_id uuid, p_start date, p_end date
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.worker_pay_settlements t
    left join public.payroll_runs r on r.organisation_id = t.organisation_id and r.id = t.run_id
    where t.organisation_id = p_organisation_id and t.worker_id = p_worker_id
      and (r.period_start = p_start
        or exists (select 1 from unnest(t.days) d where d between p_start and p_end))
      and not exists (
        select 1 from public.worker_pay_settlements u
        where u.organisation_id = p_organisation_id and u.undoes = t.id
      )
  )
$$;

revoke all on function private.pay_settled_in(uuid, uuid, date, date) from public, anon, authenticated;

-- Approved days before a date that are still owed here: worked in posted cycles they were paid
-- here in, not on any payslip that stands and not settled outside, for the pay types arrears pay.
-- However old: a run's own arrears reach back 400 days, and older ones stay listed until settled.
create function private.pay_owed_days(
  p_organisation_id uuid, p_worker_id uuid, p_before date, p_run_id uuid
)
returns setof date
language sql
stable
security definer
set search_path = ''
as $$
  select distinct l.work_date
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
    and l.status = 'approved' and l.worked_minutes + l.ot_minutes > 0
    and l.work_date < p_before
    and private.timesheet_period_posted(p_organisation_id, l.work_date)
    and not private.pay_day_left_out(p_organisation_id, p_worker_id, l.work_date)
    and not private.payroll_source_paid(
      p_organisation_id, 'timesheet_line', l.id, l.work_date, l.work_date, p_run_id
    )
    -- A monthly salary was paid with its own cycle: only overtime is still owed.
    and (l.ot_minutes > 0 or exists (
      select 1 from public.pay_rates r
      where r.organisation_id = p_organisation_id and r.worker_id = p_worker_id
        and r.pay_type <> 'monthly' and r.effective_from <= l.work_date
        and (r.effective_to is null or r.effective_to >= l.work_date)
    ))
$$;

revoke all on function private.pay_owed_days(uuid, uuid, date, uuid)
  from public, anon, authenticated;

create function private.pay_days_owed(
  p_organisation_id uuid, p_worker_id uuid, p_before date, p_run_id uuid
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from private.pay_owed_days(p_organisation_id, p_worker_id, p_before, p_run_id)
$$;

revoke all on function private.pay_days_owed(uuid, uuid, date, uuid)
  from public, anon, authenticated;

-- Whether an earlier approved run covers the day too (the pay calendar moved and two cycles
-- overlap): that run decides the day, so the later cycle never counts it.
create function private.pay_day_earlier_run(p_organisation_id uuid, p_day date, p_start date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular'
      and r.status in ('approved', 'released')
      and p_day between r.period_start and r.period_end and r.period_start < p_start
  )
$$;

revoke all on function private.pay_day_earlier_run(uuid, date, date)
  from public, anon, authenticated;

-- Approved days they have in a cycle.
create function private.pay_days_approved(
  p_organisation_id uuid, p_worker_id uuid, p_start date, p_end date
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct l.work_date)::integer from public.timesheet_lines l
  where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
    and l.work_date between p_start and p_end and l.status = 'approved'
    and l.worked_minutes + l.ot_minutes > 0
    and not private.pay_day_earlier_run(p_organisation_id, l.work_date, p_start)
$$;

revoke all on function private.pay_days_approved(uuid, uuid, date, date)
  from public, anon, authenticated;

-- Cycles an approved run left them out of that they're now said to be paid here in (p_from: or
-- would be, after a return from that cycle), with no payslip and no settlement yet. Said whatever
-- their state today, however long ago. can_run: whether a missed-worker run can still pay it (its
-- pay date is at most 45 days after the cycle, the cycle is one the pay calendar still has, and
-- none of its days was paid here or marked settled).
create function private.pay_missed_cycles(
  p_organisation_id uuid, p_worker_id uuid, p_from date, p_as_of timestamptz
)
returns table (run_id uuid, period_start date, period_end date, days integer, can_run boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select m.run_id, m.period_start, m.period_end,
    private.pay_days_approved(p_organisation_id, p_worker_id, m.period_start, m.period_end),
    private.org_today(p_organisation_id) <= m.period_end + 45
      and exists (
        select 1 from private.payroll_period_for(p_organisation_id, m.period_start) p
        where p.period_start = m.period_start and p.period_end = m.period_end
      )
      and not exists (
        select 1
        from public.payslip_sources s
        join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
        where s.organisation_id = p_organisation_id and s.worker_id = p_worker_id and s.stands
          and s.source_kind in ('pay_rate', 'timesheet_line', 'leave_request')
          and daterange(s.from_date, s.to_date, '[]')
            && daterange(m.period_start, m.period_end, '[]')
          and r.status in ('approved', 'released')
      )
      and not private.pay_settled_in(
        p_organisation_id, p_worker_id, m.period_start, m.period_end
      )
  from private.pay_runs_left_out(p_organisation_id, p_worker_id) m
  where not private.pay_settled_in(p_organisation_id, p_worker_id, m.period_start, null)
    and (coalesce(m.period_start >= p_from, false) or not coalesce((
      select n.excluded
      from private.pay_exclusion_at(p_organisation_id, p_worker_id, m.period_start, p_as_of) n
    ), false))
$$;

revoke all on function private.pay_missed_cycles(uuid, uuid, date, timestamptz)
  from public, anon, authenticated;

create function private.pay_missed_json(
  p_organisation_id uuid, p_worker_id uuid, p_from date, p_as_of timestamptz, p_before date
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object('run_id', m.run_id, 'start', m.period_start, 'end', m.period_end,
      'days', m.days, 'can_run', m.can_run)
    order by m.period_start
  ), '[]'::jsonb)
  from private.pay_missed_cycles(p_organisation_id, p_worker_id, p_from, p_as_of) m
  where p_before is null or m.period_start < p_before
$$;

revoke all on function private.pay_missed_json(uuid, uuid, date, timestamptz, date)
  from public, anon, authenticated;

-- What a person has when a run leaves them out: the cycle's approved and open days and days of
-- approved leave (calendar days), which the company settles outside; and earlier days still owed
-- here, which wait until they're paid here again.
create function private.pay_left_out_counts(
  p_organisation_id uuid, p_worker_id uuid, p_start date, p_end date, p_run_id uuid
)
returns table (approved_days integer, open_days integer, leave_days integer, earlier_days integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    private.pay_days_approved(p_organisation_id, p_worker_id, p_start, p_end),
    (
      select count(distinct l.work_date)::integer from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
        and l.work_date between p_start and p_end and l.status in ('pending', 'disputed')
        and not private.pay_day_earlier_run(p_organisation_id, l.work_date, p_start)
    ),
    (
      select count(distinct d.day)::integer
      from public.leave_requests q
      cross join lateral generate_series(
        greatest(q.start_date, p_start), least(q.end_date, p_end), interval '1 day'
      ) as d(day)
      where q.organisation_id = p_organisation_id and q.worker_id = p_worker_id
        and q.status = 'approved' and q.start_date <= p_end and q.end_date >= p_start
        and not private.pay_day_earlier_run(p_organisation_id, d.day::date, p_start)
    ),
    private.pay_days_owed(p_organisation_id, p_worker_id, p_start, p_run_id)
$$;

revoke all on function private.pay_left_out_counts(uuid, uuid, date, date, uuid)
  from public, anon, authenticated;

-- The items a draft made while someone was left out never got, for when they're paid here again on
-- it: exactly what create_payroll_run would have given them. p_from_reversed: the items of the
-- period's latest reversed run; otherwise the next instalment of each running loan or recurring
-- item, from the series' latest posted instalment.
create function private.pay_return_items(
  p_organisation_id uuid, p_worker_id uuid, p_run_id uuid, p_from_reversed boolean
)
returns table (
  kind text, label text, amount_kobo bigint, pensionable boolean, taxable boolean,
  series_id uuid, instalment_number integer, instalment_count integer, reason text,
  corrects_payslip_id uuid, deduction_basis text
)
language sql
stable
security definer
set search_path = ''
as $$
  with run as (
    select r.* from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id and r.kind = 'regular'
  ),
  reversed as (
    select x.id from public.payroll_runs x, run
    where x.organisation_id = p_organisation_id and x.kind = 'regular'
      and x.period_start = run.period_start and x.status = 'reversed'
    order by x.created_at desc
    limit 1
  ),
  latest as (
    select distinct on (a.series_id) a.*
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    cross join run
    where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
      and r.status in ('approved', 'released') and r.period_start < run.period_start
    order by a.series_id, a.instalment_number desc
  ),
  items as (
    select a.kind, a.label, a.amount_kobo, a.pensionable, a.taxable, a.series_id,
      a.instalment_number, a.instalment_count, a.reason, a.corrects_payslip_id, a.deduction_basis
    from public.payroll_adjustments a
    join reversed x on x.id = a.run_id
    where p_from_reversed and a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
    union all
    select l.kind, l.label, l.amount_kobo, l.pensionable, l.taxable, l.series_id,
      l.instalment_number + 1, l.instalment_count, l.reason, null, l.deduction_basis
    from latest l
    where not p_from_reversed and l.instalment_number < l.instalment_count
  )
  select i.*
  from items i
  cross join run
  join public.workers w on w.organisation_id = p_organisation_id and w.id = p_worker_id
  where w.start_date <= run.period_end and (w.end_date is null or w.end_date >= run.period_start)
    and not exists (
      select 1
      from public.payroll_adjustments x
      join public.payroll_runs xr on xr.organisation_id = x.organisation_id and xr.id = x.run_id
      where x.series_id = i.series_id and x.instalment_number = i.instalment_number
        and xr.status <> 'reversed'
    )
    -- LW.1 review (money M1), as create_payroll_run: never a series set off on a standing run.
    and not exists (
      select 1
      from public.payroll_adjustments so
      join public.payroll_runs sr on sr.organisation_id = so.organisation_id and sr.id = so.run_id
      where so.organisation_id = p_organisation_id and so.set_off_series_id = i.series_id
        and sr.status <> 'reversed' and sr.kind <> 'reversal' and sr.discarded_at is null
    )
$$;

revoke all on function private.pay_return_items(uuid, uuid, uuid, boolean)
  from public, anon, authenticated;

-- A missed-worker or final-pay run: it pays a cycle in full, with earlier owed days.
create function private.pay_run_whole_cycle(p_organisation_id uuid, p_run_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id and r.kind = 'off_cycle'
      and r.off_cycle_reason in ('final_pay', 'missed_worker')
  )
$$;

revoke all on function private.pay_run_whole_cycle(uuid, uuid) from public, anon, authenticated;

-- Everyone who took back that a person's cycle, or a day in it, was settled outside, unless it was
-- settled again since (then the next undo decides). Without that a run for the cycle would refuse them.
create function private.pay_undo_authors(
  p_organisation_id uuid, p_worker_id uuid, p_start date, p_end date, p_approved_at timestamptz
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct t.created_by
  from public.worker_pay_settlements t
  join public.worker_pay_settlements k on k.organisation_id = t.organisation_id and k.id = t.undoes
  left join public.payroll_runs r on r.organisation_id = k.organisation_id and r.id = k.run_id
  where t.organisation_id = p_organisation_id and t.worker_id = p_worker_id
    and (r.period_start = p_start
      or exists (select 1 from unnest(k.days) d where d between p_start and p_end))
    and (p_approved_at is null or t.created_at <= p_approved_at)
    and not exists (
      select 1 from public.worker_pay_settlements n
      where n.organisation_id = p_organisation_id and n.worker_id = p_worker_id
        and n.undoes is null and n.created_at > t.created_at
        and (p_approved_at is null or n.created_at <= p_approved_at)
        and (n.run_id = k.run_id or n.days @> k.days)
    )
$$;

revoke all on function private.pay_undo_authors(uuid, uuid, date, date, timestamptz)
  from public, anon, authenticated;

-- Who changed what a run pays through this slice, so they can't approve it.
-- 1. Exclusions: only people the run concerns (employed in its cycle, on it, or with days owed
--    before it; an off-cycle run's own people). For each, compare whether they're paid here now
--    with what the last approved regular run that listed them did. The same: nobody decided
--    anything. Different: everyone who wrote a version since it last matched. So a person who takes
--    their own change back is clear again, and someone else can then make it.
-- 2. Settlements since the last approved regular run, unless undone since too: anyone's on a regular
--    run, and the owed days of its own people on a missed-worker or final-pay run.
-- 3. Everyone who took back that this very cycle, or a day in it, was settled outside for one of the
--    run's people, however long ago, unless it was settled again since: without that the run would be
--    refused.
-- An approved run keeps to what was written by its approval. p_run_id null: a run not made yet.
create function private.pay_change_authors(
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
        select 1 from public.worker_pay_exclusions e
        where e.organisation_id = p_organisation_id and e.worker_id = w.id
      )
      and (
        exists (
          select 1 from public.payslips s
          where s.organisation_id = p_organisation_id and s.run_id = p_run_id
            and s.worker_id = w.id
        )
        or exists (
          select 1 from public.payroll_run_workers x
          where x.organisation_id = p_organisation_id and x.run_id = p_run_id
            and x.worker_id = w.id
        )
        or (p_kind = 'regular' and (
          (w.start_date <= p_end and (w.end_date is null or w.end_date >= p_start))
          or private.pay_days_owed(p_organisation_id, w.id, p_start, p_run_id) > 0
        ))
      )
  ),
  before as (
    select w.id, coalesce((
      select x.excluded
      from (
        select a.period_start, a.approved_at
        from public.payroll_runs a
        where a.organisation_id = p_organisation_id and a.kind = 'regular'
          and a.status in ('approved', 'released') and a.id is distinct from p_run_id
          and a.period_start <= p_start
          and (p_approved_at is null or a.approved_at < p_approved_at)
          and (
            (w.start_date <= a.period_end
              and (w.end_date is null or w.end_date >= a.period_start))
            or exists (
              select 1 from public.payslips s
              where s.organisation_id = p_organisation_id and s.run_id = a.id
                and s.worker_id = w.id
            )
          )
        order by a.period_start desc, a.approved_at desc
        limit 1
      ) last
      cross join lateral private.pay_exclusion_at(
        p_organisation_id, w.id, last.period_start, last.approved_at
      ) x
    ), false) as excluded
    from people w
  ),
  versions as (
    select e.worker_id, e.version, e.excluded, e.created_by
    from public.worker_pay_exclusions e
    where e.organisation_id = p_organisation_id and e.effective_from <= p_start
      and (p_approved_at is null or e.created_at <= p_approved_at)
  )
  select v.created_by
  from before b
  join versions v on v.worker_id = b.id
  where v.version > coalesce((
    select max(n.version) from versions n
    where n.worker_id = b.id and n.excluded = b.excluded
  ), 0)
  union
  select t.created_by
  from public.worker_pay_settlements t
  cross join (
    select max(a.approved_at) as approved_at
    from public.payroll_runs a
    where a.organisation_id = p_organisation_id and a.kind = 'regular'
      and a.status in ('approved', 'released') and a.id is distinct from p_run_id
      and (p_approved_at is null or a.approved_at < p_approved_at)
  ) last
  where t.organisation_id = p_organisation_id
    and (p_kind = 'regular' or (
      private.pay_run_whole_cycle(p_organisation_id, p_run_id)
      and exists (
        select 1 from public.worker_pay_settlements k
        where k.organisation_id = p_organisation_id and k.id = coalesce(t.undoes, t.id)
          and k.days is not null
      )
      and exists (
        select 1 from public.payroll_run_workers x
        where x.organisation_id = p_organisation_id and x.run_id = p_run_id
          and x.worker_id = t.worker_id
      )
    ))
    and (last.approved_at is null or t.created_at > last.approved_at)
    and (p_approved_at is null or t.created_at <= p_approved_at)
    and not exists (
      select 1 from public.worker_pay_settlements u
      where u.organisation_id = p_organisation_id
        and (u.undoes = t.id
          or (u.id = t.undoes and (last.approved_at is null or u.created_at > last.approved_at)))
    )
  union
  select u.created_by
  from (
    select rw.worker_id from public.payroll_run_workers rw
    where rw.organisation_id = p_organisation_id and rw.run_id = p_run_id
    union
    select s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
  ) x
  cross join lateral private.pay_undo_authors(
    p_organisation_id, x.worker_id, p_start, p_end, p_approved_at
  ) u (created_by)
  where p_kind = 'regular' or private.pay_run_whole_cycle(p_organisation_id, p_run_id)
$$;

revoke all on function private.pay_change_authors(uuid, uuid, text, date, date, timestamptz)
  from public, anon, authenticated;

-- Whether payroll from a cycle on can still be prepared by one person and approved by another: a
-- confirmed approver who changed nothing in this slice and nothing on that cycle's run, if made.
-- With a person (undoing what was settled for them): the run that pays them p_from's own cycle, made
-- or not. If that cycle's regular run is approved, that is a missed-worker run of theirs.
create function private.pay_change_leaves_approver(
  p_organisation_id uuid, p_from date, p_worker_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start date;
  v_end date;
  v_run public.payroll_runs%rowtype;
  v_out uuid[];
begin
  select p.period_start, p.period_end into v_start, v_end
  from private.payroll_period_for(p_organisation_id, greatest(p_from, (
    select max(r.period_end) + 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular'
      and r.status in ('approved', 'released') and p_worker_id is null
  ))) p;
  select r.* into v_run from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.period_start = v_start
    and r.status in ('draft', 'review') and r.discarded_at is null
  limit 1;
  select coalesce(array_agg(a), '{}') into v_out
  from private.pay_change_authors(p_organisation_id, v_run.id, 'regular', v_start, v_end, null) a
  where p_worker_id is null or not exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular'
      and r.period_start = v_start and r.status in ('approved', 'released')
  );
  if p_worker_id is not null then
    v_out := v_out || array(
      select private.pay_undo_authors(p_organisation_id, p_worker_id, v_start, v_end, null)
    );
  end if;
  if v_run.id is not null then
    v_out := v_out || private.payroll_run_touchers(p_organisation_id, v_run.id);
  end if;
  return exists (
    select 1
    from public.memberships m
    join public.memberships y
      on y.organisation_id = m.organisation_id and y.user_id <> m.user_id
      and y.packs && array['owner', 'super_admin', 'hr']::public.membership_role[]
    where m.organisation_id = p_organisation_id
      and private.payroll_approver_confirmed(p_organisation_id, m.user_id)
      and not (m.user_id = any (v_out))
      and not private.member_area_hidden(p_organisation_id, y.user_id, 'payroll')
  );
end;
$$;

revoke all on function private.pay_change_leaves_approver(uuid, date, uuid)
  from public, anon, authenticated;

-- Who may write either record, and the reason, cleaned.
create function private.pay_change_start(
  p_organisation_id uuid, p_worker_id uuid, p_reason text, out by_user uuid, out reason text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Who is paid outside Metalira is set on their page, not through Lira.'
      using errcode = 'MLNP0';
  end if;
  by_user := private.require_payroll_preparer(p_organisation_id);
  if p_worker_id is null then
    raise exception 'Name the person, the change and the pay cycle.' using errcode = '22023';
  end if;
  perform private.assert_not_own_pay(array[p_worker_id]);
  reason := private.tax_clean_text(p_reason, 300);
  if reason is null or char_length(reason) < 3 or private.has_personal_number(reason)
    -- Characters nobody can see or that turn the text round (Unicode format characters, the set custom
    -- role names refuse): the reason is read by whoever approves.
    or reason ~ '[\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]'
    or reason ~ '[\u2028\u2029]' then
    raise exception 'Give a reason of 3 to 300 characters, without links, long numbers or hidden characters.'
      using errcode = 'MLNP2';
  end if;
  -- One at a time with every payroll run made for the company (create_payroll_run,
  -- create_off_cycle_run and reversals take the same lock).
  perform pg_advisory_xact_lock(hashtextextended('payroll_runs:' || p_organisation_id::text, 0));
  if not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ) then
    raise exception 'That person wasn''t found.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function private.pay_change_start(uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. set_worker_pay_exclusion
-- ---------------------------------------------------------------------------------------------

create function private.set_worker_pay_exclusion(
  p_organisation_id uuid, p_worker_id uuid, p_excluded boolean, p_effective_from date,
  p_reason text, p_dry_run boolean, p_no_approver_known boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_worker public.workers%rowtype;
  v_start date;
  v_end date;
  v_this date;
  v_reason text;
  v_before boolean;
  v_posted boolean;
  v_items integer;
  v_version integer;
  v_id uuid;
  v_counts jsonb;
  v_more jsonb := '{}';
  -- The drafts this puts them back on, and how many items they get there.
  v_drafts uuid[] := '{}';
  v_draft uuid;
  v_items_back integer := 0;
  v_approver boolean;
begin
  if p_excluded is null or p_effective_from is null then
    raise exception 'Name the person, the change and the pay cycle.' using errcode = '22023';
  end if;
  select c.by_user, c.reason into v_uid, v_reason
  from private.pay_change_start(p_organisation_id, p_worker_id, p_reason) c;
  select w.* into v_worker from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  select p.period_start, p.period_end into v_start, v_end
  from private.payroll_period_for(p_organisation_id, p_effective_from) p;
  select p.period_start into v_this
  from private.payroll_period_for(p_organisation_id, private.org_today(p_organisation_id)) p;
  -- A cycle an approved run left them out of is always one they can be put back into, even when the
  -- pay calendar moved since.
  if not p_excluded and v_start is distinct from p_effective_from then
    select m.period_start, m.period_end into v_start, v_end
    from private.pay_runs_left_out(p_organisation_id, p_worker_id) m
    where m.period_start = p_effective_from;
  end if;
  if v_start is null or v_start <> p_effective_from
    or p_effective_from not between (v_this - interval '1 year')::date
      and (v_this + interval '1 year')::date then
    raise exception 'Choose a pay cycle by its first day, up to a year back or ahead.'
      using errcode = 'MLNP2';
  end if;

  v_before := private.pay_excluded(p_organisation_id, p_worker_id, p_effective_from);
  if not p_excluded and not v_before then
    raise exception 'They''re already paid here in that pay cycle.' using errcode = 'MLNP4';
  end if;
  if p_excluded and v_worker.end_date is not null and v_worker.end_date < p_effective_from then
    raise exception 'They left before that pay cycle starts.' using errcode = 'MLNP2';
  end if;

  -- The runs from that cycle on, held until this commits: a run being submitted or approved at
  -- this moment either finishes first (and is seen below) or waits and is refused as changed.
  perform 1 from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind in ('regular', 'off_cycle')
    and r.period_start >= p_effective_from and r.status in ('draft', 'review')
    and r.discarded_at is null
  order by r.id
  for update;

  v_posted := exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular'
      and r.period_start >= p_effective_from and r.status in ('approved', 'released')
  );
  if p_excluded then
    if exists (
      select 1 from public.payroll_runs r
      where r.organisation_id = p_organisation_id and r.kind = 'regular'
        and r.period_start >= p_effective_from and r.discarded_at is null
        and r.status in ('review', 'approved', 'released')
    ) then
      raise exception 'The payroll run for that pay cycle, or a later one, is already submitted, approved or released.'
        using errcode = 'MLNP3';
    end if;
    if exists (
      select 1
      from public.payroll_run_workers x
      join public.payroll_runs r on r.organisation_id = x.organisation_id and r.id = x.run_id
      where x.organisation_id = p_organisation_id and x.worker_id = p_worker_id
        and r.kind = 'off_cycle' and r.period_start >= p_effective_from
        and r.discarded_at is null and r.status <> 'reversed'
    ) then
      raise exception 'An off-cycle run from that pay cycle on already holds them.'
        using errcode = 'MLNP5';
    end if;
    select count(*)::integer into v_items
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
      and r.kind = 'regular' and r.status = 'draft' and r.discarded_at is null
      and r.period_start >= p_effective_from;
    if v_items > 0 then
      raise exception 'The draft run holds % for them. Remove % on the run first.',
        case when v_items = 1 then '1 item' else v_items || ' items' end,
        case when v_items = 1 then 'it' else 'them' end
        using errcode = 'MLNP6';
    end if;
  else
    -- A run waiting for approval without them can't take them back: it goes back to HR first.
    if exists (
      select 1 from public.payroll_runs r
      where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.status = 'review'
        and r.discarded_at is null and r.period_start >= p_effective_from
        and private.pay_excluded(p_organisation_id, p_worker_id, r.period_start)
    ) then
      raise exception 'A payroll run that leaves them out is waiting for approval. Ask for it to be returned to HR first, or choose a later pay cycle.'
        using errcode = 'MLNP3';
    end if;
    select coalesce(array_agg(r.id order by r.period_start), '{}') into v_drafts
    from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.status = 'draft'
      and r.discarded_at is null and r.period_start >= p_effective_from
      and private.pay_excluded(p_organisation_id, p_worker_id, r.period_start);
    -- Every series those drafts may get an item of, in series order, before reading them: the locks
    -- create_payroll_run and add_final_set_off take.
    if cardinality(v_drafts) > 0 then
      perform pg_advisory_xact_lock(hashtextextended('payroll_series:' || c.series_id::text, 0))
      from (
        select distinct a.series_id from public.payroll_adjustments a
        where a.organisation_id = p_organisation_id and a.worker_id = p_worker_id
          and a.series_id is not null
        order by a.series_id
      ) c;
    end if;
    select count(*)::integer into v_items_back
    from (
      select distinct i.series_id, i.instalment_number
      from unnest(v_drafts) d(id)
      cross join (values (true), (false)) f(from_reversed)
      cross join lateral private.pay_return_items(
        p_organisation_id, p_worker_id, d.id, f.from_reversed
      ) i
    ) x;
    v_more := jsonb_build_object(
      -- Owed from cycles they were paid here in: paid on the next run they're on.
      'owed_days', private.pay_days_owed(
        p_organisation_id, p_worker_id,
        greatest(v_start, coalesce((
          select max(r.period_end) + 1 from public.payroll_runs r
          where r.organisation_id = p_organisation_id and r.kind = 'regular'
            and r.status in ('approved', 'released')
        ), v_start)),
        null
      ),
      -- And the cycles before it, settled outside: their days stay unpaid here.
      'settled_days', (
        select count(distinct l.work_date)::integer
        from public.timesheet_lines l
        join private.pay_runs_left_out(p_organisation_id, p_worker_id) m
          on l.work_date between m.period_start and m.period_end
        where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id
          and l.status = 'approved' and l.worked_minutes + l.ot_minutes > 0
          and m.period_start < p_effective_from
          and private.pay_excluded(p_organisation_id, p_worker_id, m.period_start)
      )
    );
  end if;
  v_more := v_more || jsonb_build_object(
    -- Approved runs left them out of cycles they're said to be paid here in (or will be, with this
    -- return), and nothing has paid those yet. Said for a stop too: it changes nothing about them.
    'missed', private.pay_missed_json(
      p_organisation_id, p_worker_id, case when not p_excluded then p_effective_from end, null, null
    ),
    'items_back', v_items_back,
    -- What this overrides: changes already written for a later cycle that say the opposite.
    'cancels', coalesce((
      select jsonb_agg(
        jsonb_build_object('excluded', e.excluded, 'from', e.effective_from)
        order by e.effective_from
      )
      from public.worker_pay_exclusions e
      where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
        and e.effective_from > p_effective_from and e.excluded <> p_excluded
        and not exists (
          select 1 from public.worker_pay_exclusions n
          where n.organisation_id = p_organisation_id and n.worker_id = p_worker_id
            and n.version > e.version and n.effective_from <= e.effective_from
        )
    ), '[]'::jsonb),
    -- A deduction still being recovered from earlier pay.
    'carried_kobo', coalesce((
      select s.carried_forward_kobo
      from public.payslips s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = p_organisation_id and s.worker_id = p_worker_id
        and r.status in ('approved', 'released')
        and (r.kind = 'regular'
          or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
      order by r.period_start desc, r.approved_at desc nulls last, r.id desc
      limit 1
    ), 0)::text
  );

  select to_jsonb(c) into v_counts
  from private.pay_left_out_counts(p_organisation_id, p_worker_id, v_start, v_end, null) c;
  select coalesce(max(e.version), 0) + 1 into v_version
  from public.worker_pay_exclusions e
  where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id;
  -- Whether anyone could still approve payroll once this is written (tried and taken back here).
  v_approver := not private.pay_change_leaves_approver(p_organisation_id, p_effective_from, null);
  if not v_approver then
    begin
      insert into public.worker_pay_exclusions (
        organisation_id, worker_id, version, excluded, effective_from, reason, created_by
      )
      values (
        p_organisation_id, p_worker_id, v_version, p_excluded, p_effective_from, v_reason, v_uid
      );
      v_approver := private.pay_change_leaves_approver(p_organisation_id, p_effective_from, null);
      raise exception 'tried' using errcode = 'NPTRY';
    exception when sqlstate 'NPTRY' then null;
    end;
  end if;
  v_more := v_more || jsonb_build_object('no_approver', not v_approver);
  if not coalesce(p_dry_run, false) then
    if not v_approver and not coalesce(p_no_approver_known, false) then
      raise exception 'After this, nobody could approve payroll: everyone who can has changed who it pays. Tick that you know, or ask someone who doesn''t approve payroll to make the change.'
        using errcode = 'MLNPA';
    end if;
    insert into public.worker_pay_exclusions (
      organisation_id, worker_id, version, excluded, effective_from, reason, created_by
    )
    values (
      p_organisation_id, p_worker_id, v_version, p_excluded, p_effective_from, v_reason, v_uid
    )
    returning id into v_id;
    -- Back on a draft made without them: the items it never got, as create_payroll_run gives them.
    foreach v_draft in array v_drafts loop
      for v_n in 1..2 loop
        insert into public.payroll_adjustments (
          organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
          series_id, instalment_number, instalment_count, reason, created_by, corrects_payslip_id,
          deduction_basis
        )
        select p_organisation_id, v_draft, p_worker_id, i.kind, i.label, i.amount_kobo,
          i.pensionable, i.taxable, i.series_id, i.instalment_number, i.instalment_count, i.reason,
          v_uid, i.corrects_payslip_id, i.deduction_basis
        from private.pay_return_items(p_organisation_id, p_worker_id, v_draft, v_n = 1) i;
      end loop;
    end loop;
    -- Every draft it can change is worked out again before it goes on.
    update public.payroll_runs r set needs_recalculation = true
    where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.status = 'draft'
      and r.discarded_at is null and r.period_start >= p_effective_from
      and not r.needs_recalculation;
    perform private.log_audit_impl(
      p_organisation_id,
      case when p_excluded then 'payroll.exclusion_started' else 'payroll.exclusion_ended' end,
      'worker_pay_exclusions', v_id,
      jsonb_build_object('worker_id', p_worker_id, 'excluded', v_before),
      jsonb_build_object(
        'worker_id', p_worker_id, 'excluded', p_excluded, 'effective_from', p_effective_from,
        'version', v_version, 'items_back', v_items_back, 'drafts', to_jsonb(v_drafts)
      ),
      v_reason
    );
  end if;
  return jsonb_build_object(
    'id', v_id, 'excluded_before', v_before, 'posted', v_posted,
    'period', jsonb_build_object('start', v_start, 'end', v_end)
  ) || v_counts || v_more;
end;
$$;

revoke all on function private.set_worker_pay_exclusion(uuid, uuid, boolean, date, text, boolean, boolean)
  from public, anon;
grant execute on function private.set_worker_pay_exclusion(uuid, uuid, boolean, date, text, boolean, boolean)
  to authenticated;

create function public.set_worker_pay_exclusion(
  p_organisation_id uuid, p_worker_id uuid, p_excluded boolean, p_effective_from date,
  p_reason text, p_dry_run boolean default false, p_no_approver_known boolean default false
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.set_worker_pay_exclusion(
    p_organisation_id, p_worker_id, p_excluded, p_effective_from, p_reason, p_dry_run,
    p_no_approver_known
  )
$$;

revoke all on function public.set_worker_pay_exclusion(uuid, uuid, boolean, date, text, boolean, boolean)
  from public, anon;
grant execute on function public.set_worker_pay_exclusion(uuid, uuid, boolean, date, text, boolean, boolean)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The run's own functions, restated (every line kept; the changes say "12.4")
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.payroll_run_inputs(p_organisation_id uuid, p_period_start date, p_worker_ids uuid[], p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org public.organisations%rowtype;
  v_start date;
  v_end date;
  v_pay_date date;
  v_context_from date;
  v_arrears_from date;
  v_workers uuid[];
  v_result jsonb;
  -- 12.4: whether anyone is, was or will be paid outside Metalira, and who is left out.
  v_any_excluded boolean;
  v_excluded jsonb;
begin
  perform private.require_payroll_reader(p_organisation_id, p_worker_ids);
  if p_period_start is null then
    raise exception 'Choose the pay period.' using errcode = '22023';
  end if;
  if p_worker_ids is not null and cardinality(p_worker_ids) > 2000 then
    raise exception 'Ask for 2000 workers or fewer at a time.' using errcode = '22023';
  end if;

  select * into v_org from public.organisations o where o.id = p_organisation_id;
  if not found then
    raise exception 'That company wasn''t found.' using errcode = '22023';
  end if;
  if p_run_id is not null and not exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
  ) then
    raise exception 'That payroll run wasn''t found.' using errcode = '22023';
  end if;

  select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay_date
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start <> p_period_start then
    raise exception 'A pay period starts on day % of the month.', v_org.pay_cycle_start_day
      using errcode = '22023';
  end if;
  v_context_from := v_start - 6;
  v_arrears_from := v_start - 400;
  -- 12.4: nothing below changes for a company that has never left anyone out.
  v_any_excluded := exists (
    select 1 from public.worker_pay_exclusions e
    where e.organisation_id = p_organisation_id
  );

  select coalesce(array_agg(w.id order by w.id), '{}') into v_workers
  from public.workers w
  where w.organisation_id = p_organisation_id
    and (p_worker_ids is null or w.id = any (p_worker_ids))
    and (
      p_worker_ids is not null
      or (w.start_date <= v_end and (w.end_date is null or w.end_date >= v_start))
      or exists (
        select 1
        from public.timesheet_lines l
        where l.organisation_id = p_organisation_id and l.worker_id = w.id
          and l.status = 'approved'
          and l.work_date >= v_arrears_from and l.work_date < v_start
          and private.timesheet_period_posted(p_organisation_id, l.work_date)
          and not private.payroll_source_paid(
            p_organisation_id, 'timesheet_line', l.id, l.work_date, l.work_date, p_run_id
          )
          -- 12.4: a day whose posted run left them out as not paid here is never owed here.
          and not (v_any_excluded
            and private.pay_day_left_out(p_organisation_id, w.id, l.work_date))
      )
    );
  if cardinality(v_workers) > 2000 then
    raise exception 'This company has more than 2000 workers in the period: ask for them in batches.'
      using errcode = '22023';
  end if;
  -- 12.4: people paid outside Metalira in this cycle never reach the engine; the run is told who.
  if v_any_excluded then
    select
      coalesce(array_agg(c.id order by c.id) filter (where not coalesce(x.excluded, false)), '{}'),
      jsonb_agg(
        jsonb_build_object('worker_id', c.id, 'exclusion_id', x.id, 'since', x.effective_from)
        order by c.id
      ) filter (where x.excluded)
    into v_workers, v_excluded
    from unnest(v_workers) as c(id)
    left join lateral (
      select e.id, e.excluded, e.effective_from
      from public.worker_pay_exclusions e
      where e.organisation_id = p_organisation_id and e.worker_id = c.id
        and e.effective_from <= v_start
      order by e.version desc
      limit 1
    ) x on true;
  end if;

  select jsonb_build_object(
    'version', 1,
    'organisation', jsonb_build_object(
      'pay_cycle_start_day', v_org.pay_cycle_start_day,
      'pay_day', v_org.pay_day,
      'standard_shift_minutes', v_org.standard_shift_minutes,
      'hourly_rate_divisor_days', v_org.hourly_rate_divisor_days,
      'work_days_per_week', v_org.work_days_per_week,
      'default_work_days', to_jsonb(v_org.default_work_days),
      'shifts_enabled', v_org.shifts_enabled
    ),
    'period', jsonb_build_object('start', v_start, 'end', v_end, 'pay_date', v_pay_date),
    'holidays', coalesce((
      select jsonb_agg(distinct h.holiday_date order by h.holiday_date)
      from public.public_holidays h
      where h.organisation_id = p_organisation_id and h.removed_at is null
        and h.holiday_date between v_arrears_from and v_end
    ), '[]'::jsonb),
    'workers', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'worker_id', w.id,
          'employment_type', w.employment_type,
          'start_date', w.start_date,
          'end_date', w.end_date,
          'status', w.status,
          'usual_work_days', to_jsonb(w.usual_work_days),
          'statutory', jsonb_build_object(
            'tax_state', w.tax_state,
            'pfa_name', w.pfa_name,
            'nhf_opt_in', w.nhf_opt_in,
            'annual_rent_declared_kobo', w.annual_rent_declared_kobo::text,
            'has_tin', w.tin is not null,
            'has_rsa_pin', w.rsa_pin_enc is not null
          ),
          'pay_rates', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', r.id,
                'pay_type', r.pay_type,
                'currency', r.currency,
                'basic_kobo', r.basic_kobo::text,
                'housing_kobo', r.housing_kobo::text,
                'transport_kobo', r.transport_kobo::text,
                'other_allowances_kobo', r.other_allowances_kobo::text,
                'daily_rate_kobo', r.daily_rate_kobo::text,
                'hourly_rate_kobo', r.hourly_rate_kobo::text,
                'effective_from', r.effective_from,
                'effective_to', r.effective_to
              ) order by r.effective_from, r.id
            )
            from public.pay_rates r
            where r.organisation_id = p_organisation_id and r.worker_id = w.id
              and r.effective_from <= v_end
              and (r.effective_to is null or r.effective_to >= v_arrears_from)
          ), '[]'::jsonb),
          'shifts', coalesce((
            select jsonb_agg(
              jsonb_build_object('date', a.shift_date, 'on_leave', a.status = 'removed')
              order by a.shift_date, a.id
            )
            from public.shift_assignments a
            where a.organisation_id = p_organisation_id and a.worker_id = w.id
              and a.shift_date between v_start and v_end
              and (a.status = 'assigned' or a.removed_reason = 'on_leave')
          ), '[]'::jsonb),
          -- Slice HO.2 (money re-check M1): the last rostered day off an office day only, so
          -- office shifts (past or beyond the period) never decide a field day's calendar.
          'last_rostered', (
            select max(a.shift_date)
            from public.shift_assignments a
            where a.organisation_id = p_organisation_id and a.worker_id = w.id
              and (a.status = 'assigned' or a.removed_reason = 'on_leave')
              and not private.on_office_day(p_organisation_id, w.id, a.shift_date)
          ),
          'lines', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', l.id,
                'work_date', l.work_date,
                'worked_minutes', l.worked_minutes,
                'ot_minutes', l.ot_minutes,
                'has_shift', l.shift_assignment_id is not null,
                'project_id', u.project_id
              ) order by l.work_date, l.id
            )
            from public.timesheet_lines l
            left join public.work_units u
              on u.organisation_id = l.organisation_id and u.id = l.work_unit_id
            where l.organisation_id = p_organisation_id and l.worker_id = w.id
              and l.status = 'approved'
              and l.work_date between v_context_from and v_end
          ), '[]'::jsonb),
          'arrears', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', l.id,
                'work_date', l.work_date,
                'worked_minutes', l.worked_minutes,
                'ot_minutes', l.ot_minutes,
                'has_shift', l.shift_assignment_id is not null,
                'project_id', u.project_id,
                'period_start', private.timesheet_period_start(l.work_date, v_org.pay_cycle_start_day),
                'week_shift_rank', (
                  select count(distinct l2.work_date)
                  from public.timesheet_lines l2
                  where l2.organisation_id = p_organisation_id and l2.worker_id = w.id
                    and l2.status = 'approved'
                    and l2.shift_assignment_id is not null
                    and l2.worked_minutes + l2.ot_minutes > 0
                    and date_trunc('week', l2.work_date) = date_trunc('week', l.work_date)
                    and l2.work_date <= l.work_date
                    and not private.on_office_day(p_organisation_id, w.id, l2.work_date)
                ),
                -- Only days before the cycle: a week that runs into the cycle has its off day paid by
                -- the current run's own off-day rule (money review M1).
                'week_shift_days', (
                  select count(distinct l2.work_date)
                  from public.timesheet_lines l2
                  where l2.organisation_id = p_organisation_id and l2.worker_id = w.id
                    and l2.status = 'approved'
                    and l2.shift_assignment_id is not null
                    and l2.worked_minutes + l2.ot_minutes > 0
                    and date_trunc('week', l2.work_date) = date_trunc('week', l.work_date)
                    and l2.work_date < v_start
                    and not private.on_office_day(p_organisation_id, w.id, l2.work_date)
                ),
                -- Shift days of this ISO week another standing payslip paid as off-day work.
                'week_off_days_paid', (
                  select count(distinct s.from_date)
                  from public.payslip_sources s
                  join public.timesheet_lines l3
                    on l3.organisation_id = s.organisation_id and l3.id = s.source_id
                  where s.organisation_id = p_organisation_id and s.worker_id = w.id
                    and s.source_kind = 'timesheet_line'
                    and s.off_day and s.stands
                    and (p_run_id is null or s.run_id <> p_run_id)
                    and l3.shift_assignment_id is not null
                    and date_trunc('week', s.from_date) = date_trunc('week', l.work_date)
                    and not private.on_office_day(p_organisation_id, w.id, s.from_date)
                )
              ) order by l.work_date, l.id
            )
            from public.timesheet_lines l
            left join public.work_units u
              on u.organisation_id = l.organisation_id and u.id = l.work_unit_id
            where l.organisation_id = p_organisation_id and l.worker_id = w.id
              and l.status = 'approved'
              and l.work_date >= v_arrears_from and l.work_date < v_start
              and private.timesheet_period_posted(p_organisation_id, l.work_date)
              and not private.payroll_source_paid(
                p_organisation_id, 'timesheet_line', l.id, l.work_date, l.work_date, p_run_id
              )
              -- 12.4: a day whose posted run left them out as not paid here is never owed here.
              and not (v_any_excluded
                and private.pay_day_left_out(p_organisation_id, w.id, l.work_date))
          ), '[]'::jsonb),
          'no_show_dates', coalesce((
            select jsonb_agg(distinct l.work_date order by l.work_date)
            from public.timesheet_lines l
            where l.organisation_id = p_organisation_id and l.worker_id = w.id
              and l.work_date between v_start and v_end
              and (l.status = 'rejected' or 'no_show' = any (l.exceptions))
          ), '[]'::jsonb),
          'open_line_count', (
            select count(*)
            from public.timesheet_lines l
            where l.organisation_id = p_organisation_id and l.worker_id = w.id
              and l.work_date between v_start and v_end
              and l.status in ('pending', 'disputed')
          ),
          -- Slice 6.11 (money review H1-b): the days the worker's site of record is an office;
          -- the engine counts their working days by the usual days, never by client shifts.
          'office_days', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'from', greatest(wa.effective_from, v_arrears_from),
                'to', least(coalesce(wa.effective_to, v_end), v_end)
              ) order by wa.effective_from, wa.id
            )
            from public.worker_assignments wa
            join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
            where wa.organisation_id = p_organisation_id and wa.worker_id = w.id
              and s.kind = 'office'
              and wa.effective_from <= v_end
              and (wa.effective_to is null or wa.effective_to >= v_arrears_from)
          ), '[]'::jsonb),
          -- Slice 6.11 (money review H1-a): shifts in the posted periods arrears come from, so a
          -- no-shift arrears day is an off day only when its own period's calendar has it off.
          'arrears_shifts', coalesce((
            select jsonb_agg(
              jsonb_build_object('date', a.shift_date, 'on_leave', a.status = 'removed')
              order by a.shift_date, a.id
            )
            from public.shift_assignments a
            where a.organisation_id = p_organisation_id and a.worker_id = w.id
              and a.shift_date >= v_arrears_from and a.shift_date < v_start
              and (a.status = 'assigned' or a.removed_reason = 'on_leave')
          ), '[]'::jsonb),
          'leave', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'request_id', q.id,
                'type_code', t.code,
                'counting', t.counting,
                'start_date', q.start_date,
                'end_date', q.end_date,
                'pay_percent', p.pay_percent,
                'pay_below_service', p.pay_below_service
              ) order by q.start_date, q.id
            )
            from public.leave_requests q
            join public.leave_types t
              on t.organisation_id = q.organisation_id and t.id = q.leave_type_id
            left join public.leave_request_pay p
              on p.organisation_id = q.organisation_id and p.request_id = q.id
            where q.organisation_id = p_organisation_id and q.worker_id = w.id
              and q.status = 'approved'
              and q.start_date <= v_end and q.end_date >= v_start
              and not private.payroll_source_paid(
                p_organisation_id, 'leave_request', q.id,
                greatest(q.start_date, v_start), least(q.end_date, v_end), p_run_id
              )
          ), '[]'::jsonb)
        ) order by w.id
      )
      from public.workers w
      where w.organisation_id = p_organisation_id and w.id = any (v_workers)
    ), '[]'::jsonb)
  ) into v_result;

  -- 12.4: present only when someone is left out, so every other run keeps its inputs (and hash).
  if v_excluded is not null then
    v_result := v_result || jsonb_build_object('excluded', v_excluded);
  end if;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.create_payroll_run(p_organisation_id uuid, p_period_start date, p_pay_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_start date;
  v_end date;
  v_pay date;
  v_rule_set uuid;
  v_id uuid;
  v_carried integer;
  v_from_reversed integer;
begin
  if p_period_start is null then
    raise exception 'Choose the pay period.' using errcode = '22023';
  end if;
  select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start is null or v_start <> p_period_start then
    raise exception 'Choose a pay period by its first day.' using errcode = '22023';
  end if;
  v_pay := coalesce(p_pay_date, v_pay);
  if v_pay < v_start or v_pay > v_end + 45 then
    raise exception 'The pay date falls in the period or up to 45 days after it.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('payroll_runs:' || p_organisation_id::text, 0));
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.period_start = v_start
      and r.status <> 'reversed'
      -- PR.1: a discarded draft no longer holds its period.
      and r.discarded_at is null
  ) then
    raise exception 'A payroll run for this period already exists.' using errcode = 'MLPRA';
  end if;

  perform private.ensure_tax_rule_set(p_organisation_id);
  select t.id into v_rule_set from private.tax_rule_set_on(p_organisation_id, v_pay) t;
  if v_rule_set is null then
    raise exception 'No payroll rules are in force on the pay date.' using errcode = '22023';
  end if;

  insert into public.payroll_runs (
    organisation_id, kind, period_start, period_end, pay_date, rule_set_id, prepared_by
  )
  values (p_organisation_id, 'regular', v_start, v_end, v_pay, v_rule_set, v_uid)
  returning id into v_id;

  -- LW.1 re-review (L2): take the lock of every series this run may copy or carry, in series order,
  -- before reading them, the same lock add_final_set_off takes. A set-off added at the same moment
  -- then either lands first (and the series is skipped below) or waits for this run.
  perform pg_advisory_xact_lock(hashtextextended('payroll_series:' || c.series_id::text, 0))
  from (
    select distinct a.series_id
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    where a.organisation_id = p_organisation_id
      and (
        (r.kind = 'regular' and r.period_start = v_start and r.status = 'reversed')
        or (r.status in ('approved', 'released') and r.period_start < v_start
          and a.instalment_number < a.instalment_count)
      )
    order by a.series_id
  ) c;

  -- Money review H1 (slice 5.7a): the period's latest reversed regular run's adjustments come
  -- across as they were (one-offs, recurring instalments with the same series and number, and
  -- corrections naming the same payslip), for workers employed in the period. The reversed run's
  -- rows no longer hold their instalment numbers (payroll_adjustments_series_once).
  with reversed as (
    select r.id from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular'
      and r.period_start = v_start and r.status = 'reversed'
    order by r.created_at desc
    limit 1
  )
  insert into public.payroll_adjustments (
    organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
    series_id, instalment_number, instalment_count, reason, created_by, corrects_payslip_id,
    deduction_basis
  )
  select a.organisation_id, v_id, a.worker_id, a.kind, a.label, a.amount_kobo, a.pensionable,
    a.taxable, a.series_id, a.instalment_number, a.instalment_count, a.reason, v_uid,
    a.corrects_payslip_id,
    -- LW.1 re-review (L3): the deduction's basis comes across with it.
    a.deduction_basis
  from public.payroll_adjustments a
  join reversed x on x.id = a.run_id
  join public.workers w on w.organisation_id = a.organisation_id and w.id = a.worker_id
  where a.organisation_id = p_organisation_id
    and w.start_date <= v_end and (w.end_date is null or w.end_date >= v_start)
    -- 12.4: nobody paid outside Metalira in this cycle.
    and not private.pay_excluded(p_organisation_id, w.id, v_start)
    -- LW.1 review (money M1): never a series with a set-off on a standing run (the rest of the loan
    -- is on the leaver's final pay; payroll_adjustments_set_off_series_check would refuse it).
    and not exists (
      select 1
      from public.payroll_adjustments so
      join public.payroll_runs sr on sr.organisation_id = so.organisation_id and sr.id = so.run_id
      where so.organisation_id = p_organisation_id and so.set_off_series_id = a.series_id
        and sr.status <> 'reversed' and sr.kind <> 'reversal' and sr.discarded_at is null
    )
  order by a.created_at, a.id;
  get diagnostics v_from_reversed = row_count;

  -- Recurring adjustments: the next instalment of each series whose latest instalment was paid
  -- in a posted run of an earlier period.
  with latest as (
    select distinct on (a.series_id) a.*
    from public.payroll_adjustments a
    join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
    where a.organisation_id = p_organisation_id
      and r.status in ('approved', 'released')
      and r.period_start < v_start
    order by a.series_id, a.instalment_number desc
  )
  insert into public.payroll_adjustments (
    organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
    series_id, instalment_number, instalment_count, reason, created_by, deduction_basis
  )
  select l.organisation_id, v_id, l.worker_id, l.kind, l.label, l.amount_kobo, l.pensionable,
    l.taxable, l.series_id, l.instalment_number + 1, l.instalment_count, l.reason, v_uid,
    -- LW.1 re-review (L3): every instalment keeps the basis the series was added with.
    l.deduction_basis
  from latest l
  join public.workers w on w.organisation_id = l.organisation_id and w.id = l.worker_id
  where l.instalment_number < l.instalment_count
    and (w.end_date is null or w.end_date >= v_start)
    -- 12.4: a running loan or recurring item waits while they're paid outside Metalira, and goes on
    -- from the same instalment in the first cycle they're paid here again.
    and not private.pay_excluded(p_organisation_id, w.id, v_start)
    and not exists (
      select 1
      from public.payroll_adjustments x
      join public.payroll_runs xr on xr.organisation_id = x.organisation_id and xr.id = x.run_id
      where x.series_id = l.series_id and x.instalment_number = l.instalment_number + 1
        and xr.status <> 'reversed'
    )
    -- LW.1 review (money M1): never a series with a set-off on a standing run (the rest of the loan
    -- is on the leaver's final pay; payroll_adjustments_set_off_series_check would refuse it).
    and not exists (
      select 1
      from public.payroll_adjustments so
      join public.payroll_runs sr on sr.organisation_id = so.organisation_id and sr.id = so.run_id
      where so.organisation_id = p_organisation_id and so.set_off_series_id = l.series_id
        and sr.status <> 'reversed' and sr.kind <> 'reversal' and sr.discarded_at is null
    );
  get diagnostics v_carried = row_count;

  perform private.log_audit_impl(
    p_organisation_id, 'payroll.run_created', 'payroll_runs', v_id, null,
    jsonb_build_object(
      'period_start', v_start, 'period_end', v_end, 'pay_date', v_pay,
      'rule_set_id', v_rule_set, 'recurring_adjustments', v_carried,
      'from_reversed_run', v_from_reversed
    ),
    null
  );
  return v_id;
exception
  when unique_violation then
    raise exception 'A payroll run for this period already exists.' using errcode = 'MLPRA';
end;
$function$;

CREATE OR REPLACE FUNCTION private.payroll_run_touchers(p_organisation_id uuid, p_run_id uuid)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with run as (
    select extract(year from r.pay_date)::integer as yr
    from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
  ),
  ws as (
    select s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    union
    select a.worker_id from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
  )
  select coalesce(array_agg(distinct t.uid) filter (where t.uid is not null), '{}')
  from (
    select r.prepared_by as uid from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
    union all
    select r.calculated_by from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
    union all
    select r.submitted_by from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
    union all
    select d.actor_id from public.payroll_run_decisions d
    where d.organisation_id = p_organisation_id and d.run_id = p_run_id
      and d.decision = 'submitted'
    union all
    select a.created_by from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    union all
    select a.acknowledged_by from public.payroll_anomalies a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    union all
    select l.actor_id from public.audit_log l
    where l.organisation_id = p_organisation_id and l.entity = 'payroll_runs'
      and l.entity_id = p_run_id
      and l.action in ('payroll.results_saved', 'payroll.run_created', 'payroll.run_submitted',
        'payroll.adjustment_added', 'payroll.adjustment_removed', 'payroll.anomalies_acknowledged',
        'payroll.instalment_carried')
    -- Slice 5.10 (security review round 2, L1): the tax records of the run's workers in its tax
    -- year.
    union all
    select b.created_by
    from public.payroll_opening_balances b, run
    where b.organisation_id = p_organisation_id and b.tax_year = run.yr
      and b.worker_id in (select worker_id from ws)
    union all
    select d.created_by
    from public.payroll_relief_declarations d, run
    where d.organisation_id = p_organisation_id and d.tax_year = run.yr
      and d.worker_id in (select worker_id from ws)
    union all
    select p.checked_by
    from public.payroll_relief_proofs p
    join public.payroll_relief_declarations d
      on d.organisation_id = p.organisation_id and d.id = p.declaration_id
    cross join run
    where p.organisation_id = p_organisation_id and d.tax_year = run.yr
      and p.worker_id in (select worker_id from ws)
    union all
    select v.created_by
    from public.payroll_relief_verifications v
    join public.payroll_relief_declarations d
      on d.organisation_id = v.organisation_id and d.id = v.declaration_id
    cross join run
    where v.organisation_id = p_organisation_id and d.tax_year = run.yr
      and v.worker_id in (select worker_id from ws)
    -- Whoever set the declared rent now on file in the run's tax year (Lagos dates), read from
    -- the row's own stamp (security review round 2, M-1), never from the audit log.
    union all
    select w.rent_declared_by
    from public.workers w, run
    where w.organisation_id = p_organisation_id and w.id in (select worker_id from ws)
      and extract(year from (w.rent_declared_at at time zone 'Africa/Lagos'))::integer = run.yr
    -- And whoever saved or removed the NHF number on file (NHF is taken only with one).
    union all
    select n.created_by
    from (
      select distinct on (nn.worker_id) nn.created_by
      from public.payroll_nhf_numbers nn
      where nn.organisation_id = p_organisation_id
        and nn.worker_id in (select worker_id from ws)
      order by nn.worker_id, nn.created_at desc, nn.id desc
    ) n
    -- LW.1 review (security M1, money L3): whoever attested an agreement a set-off in the run
    -- relies on.
    union all
    select g.attested_by
    from public.payroll_adjustments a
    join public.worker_set_off_agreements g
      on g.organisation_id = a.organisation_id and g.id = a.set_off_agreement_id
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    -- LW.1 review (security L3): whoever set the annual working days a leave-in-lieu item of the
    -- run was worked out on (the row in force on the worker's last day, as the pre-fill reads it).
    union all
    select d.created_by
    from public.payroll_final_pay_items i
    join public.payroll_runs r on r.organisation_id = i.organisation_id and r.id = i.run_id
    join public.workers w on w.organisation_id = i.organisation_id and w.id = i.worker_id
    cross join lateral (
      select a.created_by
      from public.payroll_annual_working_days a
      where a.organisation_id = p_organisation_id
        and a.effective_from <= coalesce(w.end_date, r.period_end)
      order by a.effective_from desc, a.created_at desc
      limit 1
    ) d
    where i.organisation_id = p_organisation_id and i.run_id = p_run_id
      and i.item_type = 'leave_in_lieu' and i.annual_working_days is not null
    -- 12.4: whoever decided, since the last approved run, who this run pays or what was settled
    -- outside (private.pay_change_authors).
    union all
    select c.author
    from public.payroll_runs r
    cross join lateral private.pay_change_authors(
      p_organisation_id, r.id, r.kind, r.period_start, r.period_end, r.approved_at
    ) c(author)
    where r.organisation_id = p_organisation_id and r.id = p_run_id and r.kind <> 'reversal'
  ) t
$function$;

CREATE OR REPLACE FUNCTION private.payroll_anomaly_severity(p_code text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_code in (
      'no_pay_rate', 'no_rostered_days', 'no_tax_state', 'calculation_failed',
      'previous_not_posted'
    ) then 'blocking'
    when p_code in (
      'roster_pattern_unknown', 'leave_pay_missing', 'open_timesheet_days', 'no_show_days',
      'bank_missing', 'bank_in_hold', 'bank_not_checked', 'bank_unreadable', 'bank_shared',
      'bank_shared_unchecked', 'first_pay', 'final_pay', 'net_change', 'deduction_cut',
      'no_pension_details', 'recurring_not_carried', 'on_off_cycle_run',
      'leave_correction_pending', 'carry_settled_later', 'refund_uncollected_carry',
      'deduction_capped', 'paye_overwithheld', 'nhf_not_deducted', 'rent_relief_unverified',
      'paye_not_withheld', 'recovery_carried',
      -- Slice 5.10 (money review round 2, M2 and M3).
      'no_opening_balance', 'leaver_carry_unrecoverable',
      -- Slice L2.19 (owner decision 13): a rotation worker's unapproved days off, deducted, or
      -- not deducted without the contract clause; an arrears day worked on a deducted day; leave
      -- waiting over a deducted day.
      'rotation_days_deducted', 'rotation_days_not_deducted', 'rotation_day_worked_later',
      'rotation_leave_refused',
      -- Slice LW.1 (employment lawyer, answer 4): a carried overpayment past the window, written off.
      'overpayment_window_passed',
      -- 12.4: someone paid outside Metalira has approved days, leave or earlier days still owed;
      -- someone is paid here again (and what a missed-worker run still has to pay); months paid
      -- elsewhere in the middle of the tax year; a missed-worker or final-pay run for a cycle an
      -- approved run left the person out of as paid outside.
      'not_paid_here_has_days', 'paid_here_again', 'paye_gap_outside', 'was_paid_outside'
    ) then 'warning'
  end
$function$;

CREATE OR REPLACE FUNCTION private.my_pay_estimate_inputs(p_organisation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.session_uid();
  v_worker public.workers%rowtype;
  v_today date;
  v_start date;
  v_end date;
  v_pay_date date;
  v_prev_start date;
  v_prev_end date;
  v_prev_pay date;
  v_year integer;
  v_state text := 'open';
  v_inputs jsonb;
  v_rotation jsonb;
  v_corrections jsonb;
  v_tax jsonb;
  v_cap integer;
  v_opening_after date;
  v_prev_run uuid;
  v_prev_status text;
  v_carried bigint;
  v_run uuid;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to the worker app to see your pay.' using errcode = '42501';
  end if;
  -- At most 10 a minute and 60 an hour per person, in any company (security re-review L-6).
  perform pg_advisory_xact_lock(hashtextextended('pay_estimate:' || v_uid::text, 0));
  if (
    select count(*) from private.pay_estimate_attempts a
    where a.user_id = v_uid and a.at > now() - interval '1 minute'
  ) >= 10
  or (
    select count(*) from private.pay_estimate_attempts a
    where a.user_id = v_uid and a.at > now() - interval '1 hour'
  ) >= 60 then
    raise exception 'Too many refreshes. Try again in a minute.' using errcode = 'MLPE1';
  end if;
  insert into private.pay_estimate_attempts (user_id) values (v_uid);
  delete from private.pay_estimate_attempts a
  where a.user_id = v_uid and a.at < now() - interval '1 day';
  -- The caller's own worker record in this company: the one employed today, else the latest.
  v_today := private.org_today(p_organisation_id);
  select w.* into v_worker
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.id in (select private.my_self_worker_ids())
  order by (w.start_date <= v_today and (w.end_date is null or w.end_date >= v_today)) desc,
    w.start_date desc, w.id
  limit 1;
  if not found then
    raise exception 'Sign in to the worker app to see your pay.' using errcode = '42501';
  end if;

  select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay_date
  from private.payroll_period_for(p_organisation_id, v_today) p;
  if v_start is null then
    raise exception 'No pay period for today.' using errcode = '22023';
  end if;
  -- Money review L5 (Claude default under the owner's delegation, 4 Dec 2026): the cycle before
  -- stays on the card until the worker's payslip for it is released or its pay day has passed.
  select p.period_start, p.period_end, p.pay_date into v_prev_start, v_prev_end, v_prev_pay
  from private.payroll_period_for(p_organisation_id, v_start - 1) p;
  if v_prev_start is not null and v_today <= v_prev_pay and v_worker.start_date <= v_prev_end
    -- 12.4: no payslip is coming for a cycle they were paid outside Metalira in.
    and not private.pay_excluded(p_organisation_id, v_worker.id, v_prev_start)
    and not exists (
      select 1
      from public.payslips s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = p_organisation_id and s.worker_id = v_worker.id
        and r.period_start = v_prev_start and r.status = 'released'
        and (r.kind = 'regular'
          or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
    ) then
    v_start := v_prev_start;
    v_end := v_prev_end;
    v_pay_date := v_prev_pay;
  end if;
  v_year := extract(year from v_pay_date)::integer;

  -- Released: a released payslip pays this cycle (the regular run, or a final-pay or
  -- missed-worker run); the card points to it. Preparing (money review L2, as the run's
  -- paidOffCycle): a final-pay or missed-worker run of the cycle holds the worker, not discarded
  -- or reversed, whatever its status; the regular run leaves them out.
  if exists (
    select 1
    from public.payslips s
    join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
    where s.organisation_id = p_organisation_id and s.worker_id = v_worker.id
      and r.period_start = v_start and r.status = 'released'
      and (r.kind = 'regular'
        or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
  ) then
    v_state := 'released';
  elsif exists (
    select 1
    from public.payroll_run_workers rw
    join public.payroll_runs r on r.organisation_id = rw.organisation_id and r.id = rw.run_id
    where rw.organisation_id = p_organisation_id and rw.worker_id = v_worker.id
      and r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')
      and r.period_start = v_start and r.discarded_at is null and r.status <> 'reversed'
  ) then
    v_state := 'preparing';
  -- 12.4: paid outside Metalira this cycle: nothing is worked out, and no reason is given.
  elsif private.pay_excluded(p_organisation_id, v_worker.id, v_start) then
    v_state := 'not_paid_here';
  end if;
  if v_state <> 'open' then
    return jsonb_build_object(
      'version', 2,
      'worker_id', v_worker.id,
      'today', v_today,
      'state', v_state,
      'period', jsonb_build_object('start', v_start, 'end', v_end, 'pay_date', v_pay_date)
    );
  end if;

  -- Money re-review M1: the cycle's standing regular run (a saved draft, in review or approved),
  -- passed as the run reads' p_run_id, so its own sources aren't counted as already paid and the
  -- estimate matches the payslip it would hold.
  select r.id into v_run
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.period_start = v_start
    and r.discarded_at is null and r.status <> 'reversed'
  order by r.created_at desc
  limit 1;

  -- The run's own reads, for this worker only (see the header).
  perform set_config(
    'metalira.own_pay_estimate',
    v_uid::text || '/' || p_organisation_id::text || '/' || v_worker.id::text,
    true
  );
  v_inputs := private.payroll_run_inputs(p_organisation_id, v_start, array[v_worker.id], v_run);
  v_rotation := private.payroll_rotation_days(
    p_organisation_id, v_start, array[v_worker.id], v_run
  );
  v_corrections := private.payroll_leave_corrections(
    p_organisation_id, v_start, array[v_worker.id], v_run
  );
  v_tax := private.payroll_tax_context(p_organisation_id, v_pay_date, array[v_worker.id]);
  perform set_config('metalira.own_pay_estimate', '', true);

  -- Money review L4: the headcount capped at the most employees any rule set (or the starting
  -- rules, 3) asks for pension, so the engine's own pensionAppliesFor decides and no company
  -- figure beyond "at least that many" reaches the phone.
  select greatest(3, coalesce(max((t.rules -> 'adviser' ->> 'pension_min_employees')::integer), 3))
  into v_cap
  from public.tax_rule_sets t
  where t.organisation_id = p_organisation_id
    and jsonb_typeof(t.rules -> 'adviser') = 'object';
  v_tax := (v_tax - 'headcount' - 'itf_turnover_over_50m' - 'go_live_month')
    || jsonb_build_object(
      'headcount', least((v_tax ->> 'headcount')::integer, v_cap),
      'itf_turnover_over_50m', null,
      'go_live_month', null
    );

  -- Payslips paid after the opening balance's month only (as src/lib/payroll/ytd.ts counts).
  v_opening_after := (
    date_trunc('month', (v_tax -> 'workers' -> 0 -> 'opening' ->> 'as_of_month')::date)
    + interval '1 month'
  )::date;

  -- Money review L3: the carried deduction as the run's workerHistory takes it: the worker's
  -- payslip on the regular run of the cycle just before, when that run is posted; else their own
  -- latest posted payslip of a run that pays a cycle (regular, final pay, missed worker).
  select r.id, r.status::text into v_prev_run, v_prev_status
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.period_start < v_start
  order by r.period_start desc, (r.status <> 'reversed') desc, r.created_at desc
  limit 1;
  if v_prev_run is not null and v_prev_status in ('approved', 'released') then
    select s.carried_forward_kobo into v_carried
    from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = v_prev_run
      and s.worker_id = v_worker.id;
  end if;
  if v_carried is null then
    select s.carried_forward_kobo into v_carried
    from public.payslips s
    join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
    where s.organisation_id = p_organisation_id and s.worker_id = v_worker.id
      and r.status in ('approved', 'released')
      and r.period_start < v_start
      and (r.kind = 'regular'
        or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
    order by r.period_start desc, r.created_at desc
    limit 1;
  end if;

  return jsonb_build_object(
    'version', 2,
    'worker_id', v_worker.id,
    'today', v_today,
    'state', v_state,
    'period', jsonb_build_object('start', v_start, 'end', v_end, 'pay_date', v_pay_date),
    'inputs', v_inputs,
    'rotation', v_rotation,
    'corrections', v_corrections,
    'tax', v_tax,
    -- Money review M2: each posted regular run's pay-date year, for the leave arrears of its
    -- period (as the run's postedPayYears).
    'arrears_pay_years', coalesce((
      select jsonb_object_agg(x.period_start, x.pay_year)
      from (
        select distinct on (r.period_start) r.period_start,
          extract(year from r.pay_date)::integer as pay_year
        from public.payroll_runs r
        where r.organisation_id = p_organisation_id and r.kind = 'regular'
          and r.status in ('approved', 'released')
          and r.period_start in (
            select (a ->> 'period_start')::date
            from jsonb_array_elements(coalesce(v_corrections -> 'workers', '[]'::jsonb)) w,
              jsonb_array_elements(coalesce(w -> 'leave_arrears', '[]'::jsonb)) a
          )
        order by r.period_start, r.created_at desc
      ) x
    ), '{}'::jsonb),
    -- The days still waiting for approval in the cycle (pending or disputed), shown apart.
    'pending', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', l.id,
          'work_date', l.work_date,
          'worked_minutes', l.worked_minutes,
          'ot_minutes', l.ot_minutes,
          'has_shift', l.shift_assignment_id is not null,
          'project_id', u.project_id
        ) order by l.work_date, l.id
      )
      from public.timesheet_lines l
      left join public.work_units u
        on u.organisation_id = l.organisation_id and u.id = l.work_unit_id
      where l.organisation_id = p_organisation_id and l.worker_id = v_worker.id
        and l.status in ('pending', 'disputed')
        and l.work_date between v_start and v_end
    ), '[]'::jsonb),
    -- Money review L6 and re-review L1, L3: earlier cycles' days still waiting (the last 400
    -- days), posted cycle or not, so they never drop off the card. Counted, never priced.
    'pending_arrears_days', (
      select count(distinct l.work_date)
      from public.timesheet_lines l
      where l.organisation_id = p_organisation_id and l.worker_id = v_worker.id
        and l.status in ('pending', 'disputed')
        and l.work_date >= v_start - 400 and l.work_date < v_start
        -- 12.4: never a day whose posted run left them out.
        and not private.pay_day_left_out(p_organisation_id, v_worker.id, l.work_date)
    ),
    -- The company's payroll rules, every dated version (no personal data; money re-review L2).
    'rule_sets', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', t.id, 'name', t.name, 'effective_from', t.effective_from,
          'effective_to', t.effective_to, 'rules', t.rules, 'policy', t.policy
        ) order by t.effective_from, t.id
      )
      from public.tax_rule_sets t
      where t.organisation_id = p_organisation_id
    ), '[]'::jsonb),
    'holiday_rates', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', h.id, 'effective_from', h.effective_from,
          'multiplier_bps', h.multiplier_bps)
        order by h.effective_from, h.id
      )
      from public.payroll_holiday_pay_rates h
      where h.organisation_id = p_organisation_id
    ), '[]'::jsonb),
    -- The worker's own released payslips of the tax year (cumulative PAYE), as the run counts
    -- them (money review L1: every standing run of the year but the cycle's own regular run,
    -- which the estimate stands in for). Chargeable is taxable pay less employee pension and NHF;
    -- exempt is a daily worker's payslip under a rule set that exempted them.
    'year_slips', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', y.id,
          'pay_date', y.pay_date,
          'gross_kobo', y.gross_kobo::text,
          'chargeable_kobo', y.chargeable_kobo::text,
          'paye_kobo', y.paye_kobo::text,
          'exempt', y.exempt
        ) order by y.id
      )
      from private.pay_estimate_year_slips(p_organisation_id, v_worker.id, v_year, v_start) y
      where y.status = 'released'
    ), '[]'::jsonb),
    -- Approved payslips not released yet: one total inside the year to date, never rows
    -- (security review L4).
    'unreleased_ytd', (
      select jsonb_build_object(
        'count', count(*) filter (where not y.exempt
          and (v_opening_after is null or y.pay_date >= v_opening_after)),
        'gross_kobo', coalesce(sum(y.gross_kobo) filter (where not y.exempt
          and (v_opening_after is null or y.pay_date >= v_opening_after)), 0)::text,
        'chargeable_kobo', coalesce(sum(y.chargeable_kobo) filter (where not y.exempt
          and (v_opening_after is null or y.pay_date >= v_opening_after)), 0)::text,
        'paye_kobo', coalesce(sum(y.paye_kobo) filter (where not y.exempt
          and (v_opening_after is null or y.pay_date >= v_opening_after)), 0)::text,
        'latest_pay_date', max(y.pay_date) filter (where not y.exempt
          and (v_opening_after is null or y.pay_date >= v_opening_after)),
        'latest_exempt_pay_date', max(y.pay_date) filter (where y.exempt)
      )
      from private.pay_estimate_year_slips(p_organisation_id, v_worker.id, v_year, v_start) y
      where y.status = 'approved'
    ),
    'carried_kobo', coalesce(v_carried, 0)::text,
    -- Money re-review M3 (slice LW.1, Labour Act s.5(5)): the run measures a carried overpayment
    -- again against its pay date and writes off the parts outside the window. The run's
    -- loadCarryLotSlips reads, for a worker who brings a carried balance in, their posted payslips
    -- of runs that carry (regular, final pay, missed worker; never this cycle's own run), in the
    -- carry order. Here the same payslips in the same order, reduced to what the shared replay
    -- (src/lib/payroll/overpayment-window.ts) needs: what each settled, what it wrote off (its
    -- `carry_window_passed` trace step), what it carried forward, and the part of each correction
    -- it couldn't take with the overpaid payslip's pay date. Nothing when nothing is carried.
    'carry_slips', case when coalesce(v_carried, 0) > 0 then coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'settled_kobo', (
            select coalesce(sum(l.amount_kobo), 0)
            from public.payslip_lines l
            where l.organisation_id = p_organisation_id and l.payslip_id = s.id
              and l.code = 'carried_deduction'
          )::text,
          'written_off_kobo', (
            select coalesce(sum((st ->> 'value_kobo')::bigint), 0)
            from jsonb_array_elements(
              case when jsonb_typeof(s.trace -> 'steps') = 'array' then s.trace -> 'steps'
                else '[]'::jsonb end
            ) st
            where jsonb_typeof(st) = 'object' and st ->> 'step' = 'carry_window_passed'
              and jsonb_typeof(st -> 'value_kobo') = 'string'
              and st ->> 'value_kobo' ~ '^[0-9]{1,16}$'
          )::text,
          'carried_forward_kobo', s.carried_forward_kobo::text,
          'corrections', coalesce((
            select jsonb_agg(
              jsonb_build_object('overpaid_on', c.overpaid_on, 'kobo', c.kobo::text)
              order by c.source_row
            )
            from (
              select ps.id as source_row, o_run.pay_date as overpaid_on,
                a.amount_kobo - coalesce((
                  select sum(abs(pl.amount_kobo))
                  from unnest(coalesce(ps.line_positions, '{}'::integer[])) pos(n)
                  join public.payslip_lines pl
                    on pl.organisation_id = p_organisation_id and pl.payslip_id = s.id
                    and pl.position = pos.n and pl.code in ('clawback', 'deduction')
                ), 0) as kobo
              from public.payslip_sources ps
              join public.payroll_adjustments a
                on a.organisation_id = ps.organisation_id and a.id = ps.source_id
                and a.kind = 'deduction' and a.corrects_payslip_id is not null
              join public.payslips o
                on o.organisation_id = a.organisation_id and o.id = a.corrects_payslip_id
              join public.payroll_runs o_run
                on o_run.organisation_id = o.organisation_id and o_run.id = o.run_id
              where ps.organisation_id = p_organisation_id and ps.payslip_id = s.id
                and ps.source_kind = 'adjustment'
            ) c
            where c.kobo > 0
          ), '[]'::jsonb)
        )
        order by r.period_start, r.approved_at nulls first, r.id::text collate "C"
      )
      from public.payslips s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = p_organisation_id and s.worker_id = v_worker.id
        and r.status in ('approved', 'released')
        and r.period_start <= v_start
        and r.id is distinct from v_run
        and (r.kind = 'regular'
          or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
    ), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 5. Guards
-- ---------------------------------------------------------------------------------------------

-- Someone paid outside Metalira in a run's cycle is never put on it, whoever writes the row (the
-- payslips are written with the secret key). A reversal copies what was already paid.
create function private.pay_exclusion_row_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = new.organisation_id and r.id = new.run_id
      and r.kind <> 'reversal'
      and private.pay_excluded(new.organisation_id, new.worker_id, r.period_start)
  ) then
    raise exception 'Someone on this run isn''t paid through Metalira in this pay cycle.'
      using errcode = 'MLNP7';
  end if;
  -- A cycle recorded as settled outside, or with a day that was, is never paid here as a whole again,
  -- until that is undone.
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = new.organisation_id and r.id = new.run_id
      and (r.kind = 'regular' or r.off_cycle_reason in ('final_pay', 'missed_worker'))
      and private.pay_settled_in(
        new.organisation_id, new.worker_id, r.period_start, r.period_end
      )
  ) then
    raise exception 'Someone on this run has this pay cycle, or days in it, marked as settled outside Metalira. If they were paid outside, leave them out of this cycle. If they weren''t, undo that record on their page.'
      using errcode = 'MLNP9';
  end if;
  return new;
end;
$$;

revoke all on function private.pay_exclusion_row_guard() from public, anon, authenticated;

create trigger payroll_run_workers_pay_exclusion before insert on public.payroll_run_workers
  for each row execute function private.pay_exclusion_row_guard();
create trigger payroll_adjustments_pay_exclusion before insert on public.payroll_adjustments
  for each row execute function private.pay_exclusion_row_guard();
create trigger payslips_pay_exclusion before insert on public.payslips
  for each row execute function private.pay_exclusion_row_guard();
alter table public.payroll_run_workers enable always trigger payroll_run_workers_pay_exclusion;
alter table public.payroll_adjustments enable always trigger payroll_adjustments_pay_exclusion;
alter table public.payslips enable always trigger payslips_pay_exclusion;

-- Who an approved regular run left out, as at its approval: ids and day counts, never pay or reasons.
alter table public.payroll_runs
  add column left_out jsonb
  constraint payroll_runs_left_out check (left_out is null or approved_at is not null);
comment on column public.payroll_runs.left_out is
  'Who the run left out as paid outside Metalira, with their days, as at approval (slice 12.4). Set by the approval only.';

-- Who a regular run leaves out: people employed in its cycle, or with earlier days still owed here,
-- whom the company pays outside Metalira in it, with what they have. Worked out for a run still open;
-- at approval it is kept on the run.
create function private.payroll_left_out_people(
  p_organisation_id uuid, p_start date, p_end date, p_run_id uuid
)
returns table (
  worker_id uuid, exclusion_id uuid, approved_days integer, open_days integer, leave_days integer,
  earlier_days integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select x.worker_id, x.id, c.approved_days, c.open_days, c.leave_days, c.earlier_days
  from (
    select distinct on (e.worker_id) e.worker_id, e.id, e.excluded
    from public.worker_pay_exclusions e
    where e.organisation_id = p_organisation_id and e.effective_from <= p_start
    order by e.worker_id, e.version desc
  ) x
  join public.workers w on w.organisation_id = p_organisation_id and w.id = x.worker_id
  cross join lateral private.pay_left_out_counts(
    p_organisation_id, x.worker_id, p_start, p_end, p_run_id
  ) c
  where x.excluded
    and ((w.start_date <= p_end and (w.end_date is null or w.end_date >= p_start))
      or c.earlier_days > 0)
$$;

revoke all on function private.payroll_left_out_people(uuid, date, date, uuid)
  from public, anon, authenticated;

-- Submitting and approving: refused when an exclusion that reaches the run was written after it
-- was worked out, or when a payslip is there for someone now paid elsewhere. At approval, who was
-- left out is kept on the run, which never changes after (payroll_runs_guard), and in the audit log.
create function private.payroll_runs_pay_exclusions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_left jsonb;
begin
  if exists (
    select 1 from public.worker_pay_exclusions e
    where e.organisation_id = new.organisation_id and e.effective_from <= new.period_start
      and e.created_at > new.calculated_at
      and (new.kind = 'regular' or exists (
        select 1 from public.payroll_run_workers x
        where x.organisation_id = new.organisation_id and x.run_id = new.id
          and x.worker_id = e.worker_id
      ))
  ) or exists (
    select 1 from public.worker_pay_settlements t
    where t.organisation_id = new.organisation_id and t.created_at > new.calculated_at
      and (new.kind = 'regular' or (
        private.pay_run_whole_cycle(new.organisation_id, new.id) and exists (
          select 1 from public.payroll_run_workers x
          where x.organisation_id = new.organisation_id and x.run_id = new.id
            and x.worker_id = t.worker_id
        )
      ))
  ) or exists (
    select 1 from public.payslips s
    where s.organisation_id = new.organisation_id and s.run_id = new.id
      and private.pay_excluded(new.organisation_id, s.worker_id, new.period_start)
  ) then
    if new.status = 'approved' then
      raise exception 'Who is paid outside Metalira has changed since this run was worked out. Return it to HR to recalculate.'
        using errcode = 'MLPRF';
    end if;
    raise exception 'Who is paid outside Metalira has changed. Recalculate the run before submitting it.'
      using errcode = 'MLPRD';
  end if;
  if new.status = 'approved' and new.kind = 'regular' then
    select jsonb_agg(to_jsonb(x) order by x.worker_id) into v_left
    from private.payroll_left_out_people(
      new.organisation_id, new.period_start, new.period_end, new.id
    ) x;
    new.left_out := v_left;
    if v_left is not null then
      insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
      values (
        new.organisation_id, coalesce(auth.uid(), new.approved_by), 'payroll.run_left_out',
        'payroll_runs', new.id, jsonb_build_object('people', v_left)
      );
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.payroll_runs_pay_exclusions() from public, anon, authenticated;

create trigger payroll_runs_pay_exclusions before update of status on public.payroll_runs
  for each row
  when (
    new.kind <> 'reversal'
    and ((old.status = 'draft' and new.status = 'review')
      or (old.status = 'review' and new.status = 'approved'))
  )
  execute function private.payroll_runs_pay_exclusions();
alter table public.payroll_runs enable always trigger payroll_runs_pay_exclusions;

-- ---------------------------------------------------------------------------------------------
-- 6. payroll_left_out
-- ---------------------------------------------------------------------------------------------

-- Who a pay cycle's regular run leaves out: people employed in it, or with earlier days still
-- owed here, whom the company pays outside Metalira. An approved run shows the list kept on it at
-- approval, whatever changed since. Payroll readers only; names, reasons and day counts, never pay.
create function private.payroll_left_out(
  p_organisation_id uuid, p_period_start date, p_run_id uuid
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
  v_run public.payroll_runs%rowtype;
begin
  perform private.require_payroll_reader(p_organisation_id);
  select p.period_start, p.period_end into v_start, v_end
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if p_run_id is not null then
    select r.* into v_run from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id;
    if not found then
      raise exception 'That payroll run wasn''t found.' using errcode = '22023';
    end if;
    if v_run.kind <> 'regular' then
      return '[]'::jsonb;
    end if;
    v_start := v_run.period_start;
    v_end := v_run.period_end;
  end if;
  if v_start is null then
    raise exception 'Choose the pay period.' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'worker_id', w.id,
        'name', btrim(w.first_name || ' ' || w.last_name),
        'staff_id', w.staff_id,
        'since', x.effective_from,
        'reason', x.reason,
        'set_at', x.created_at,
        'approved_days', t.approved_days,
        'open_days', t.open_days,
        'leave_days', t.leave_days,
        'earlier_days', t.earlier_days
      ) order by w.first_name, w.last_name, w.id
    )
    from (
      select l.*
      from private.payroll_left_out_people(p_organisation_id, v_start, v_end, p_run_id) l
      where v_run.approved_at is null
      union all
      select k.*
      from jsonb_to_recordset(v_run.left_out) k(
        worker_id uuid, exclusion_id uuid, approved_days integer, open_days integer,
        leave_days integer, earlier_days integer
      )
    ) t
    join public.worker_pay_exclusions x
      on x.organisation_id = p_organisation_id and x.id = t.exclusion_id
    join public.workers w on w.organisation_id = p_organisation_id and w.id = t.worker_id
  ), '[]'::jsonb);
end;
$$;

revoke all on function private.payroll_left_out(uuid, date, uuid) from public, anon;
grant execute on function private.payroll_left_out(uuid, date, uuid) to authenticated, service_role;

create function public.payroll_left_out(
  p_organisation_id uuid, p_period_start date, p_run_id uuid default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.payroll_left_out(p_organisation_id, p_period_start, p_run_id)
$$;

revoke all on function public.payroll_left_out(uuid, date, uuid) from public, anon;
grant execute on function public.payroll_left_out(uuid, date, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. payroll_brought_back
-- ---------------------------------------------------------------------------------------------

-- The other side of the list (12.4 review): everyone the company paid outside Metalira before with
-- something this run's preparer and approver must see. Who, whether this run leaves them out, from
-- when, why and by whom, with:
--   since_last: the last approved regular run left them out and this one pays them;
--   missed: private.pay_missed_cycles, run after run until paid or settled;
--   gap: cycles of the run's tax year they were left out of after they'd already been paid here
--     that year. An opening balance can't hold that pay (MLYA3);
--   owed_days: earlier days from cycles they were paid here in, which this run pays; old_days: more
--     than 400 days before it, which no run reaches;
--   settled: what was recorded as settled outside, or undone, since the last approved run; on a
--     missed-worker or final-pay run also everything ever said about its own cycle;
--   outside: a missed-worker or final-pay run only (or one not made yet): the approved run of the
--     same cycle left them out as paid outside, by whom and why.
-- For an approved run, by the versions as they stood when it was approved. Payroll readers only;
-- never pay.
create function private.payroll_brought_back(
  p_organisation_id uuid, p_period_start date, p_run_id uuid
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
  v_pay date;
  v_run public.payroll_runs%rowtype;
  v_last public.payroll_runs%rowtype;
  v_left public.payroll_runs%rowtype;
  v_whole boolean;
  v_since timestamptz;
begin
  perform private.require_payroll_reader(p_organisation_id);
  if not exists (
    select 1 from public.worker_pay_exclusions e where e.organisation_id = p_organisation_id
  ) then
    return '[]'::jsonb;
  end if;
  select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if p_run_id is not null then
    select r.* into v_run from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id;
    if not found then
      raise exception 'That payroll run wasn''t found.' using errcode = '22023';
    end if;
    v_start := v_run.period_start;
    v_end := v_run.period_end;
    v_pay := v_run.pay_date;
  end if;
  if v_start is null then
    raise exception 'Choose the pay period.' using errcode = '22023';
  end if;
  select r.* into v_last from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind = 'regular'
    and r.status in ('approved', 'released') and r.period_start < v_start
  order by r.period_start desc
  limit 1;
  if v_run.id is null or v_run.off_cycle_reason in ('final_pay', 'missed_worker') then
    select r.* into v_left from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular'
      and r.status in ('approved', 'released') and r.period_start = v_start
    order by r.approved_at desc
    limit 1;
  end if;
  -- A missed-worker or final-pay run, or one not made yet (its cycle's regular run is approved).
  v_whole := v_run.kind = 'off_cycle' and v_run.off_cycle_reason in ('final_pay', 'missed_worker')
    or (v_run.id is null and v_left.id is not null);
  v_since := v_last.approved_at;
  if v_whole then
    select max(r.approved_at) into v_since from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular'
      and r.status in ('approved', 'released')
      and (v_run.approved_at is null or r.approved_at < v_run.approved_at);
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(p) - 'employed' order by p.name, p.worker_id)
    from (
      select w.id as worker_id, btrim(w.first_name || ' ' || w.last_name) as name, w.staff_id,
        coalesce(x.excluded and x.effective_from <= v_start, false) as excluded,
        x.effective_from as since, x.reason, x.created_at as set_at,
        nullif(btrim(pr.full_name), '') as set_by,
        (v_last.id is not null and not (x.excluded and x.effective_from <= v_start) and exists (
          select 1
          from private.pay_exclusion_at(
            p_organisation_id, w.id, v_last.period_start, v_last.approved_at
          ) l
          where l.excluded
        )) as since_last,
        private.pay_missed_json(
          p_organisation_id, w.id, null, v_run.approved_at, v_start
        ) as missed,
        coalesce((
          select jsonb_agg(
            jsonb_build_object('start', m.period_start, 'end', m.period_end)
            order by m.period_start
          )
          from private.pay_runs_left_out(p_organisation_id, w.id) m
          where not (x.excluded and x.effective_from <= v_start) and m.period_start < v_start
            and extract(year from m.pay_date) = extract(year from v_pay)
            and exists (
              select 1
              from public.payslips s
              join public.payroll_runs r
                on r.organisation_id = s.organisation_id and r.id = s.run_id
              where s.organisation_id = p_organisation_id and s.worker_id = w.id
                and r.kind <> 'reversal' and r.status in ('approved', 'released')
                and extract(year from r.pay_date) = extract(year from v_pay)
                and r.pay_date < m.pay_date
            )
        ), '[]'::jsonb) as gap,
        o.owed_days, o.old_days,
        coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'undone', t.undoes is not null, 'days', cardinality(k.days),
              'start', kr.period_start, 'end', kr.period_end, 'reason', t.reason,
              'set_by', nullif(btrim(tp.full_name), '')
            ) order by t.created_at, t.id
          )
          from public.worker_pay_settlements t
          -- What it settles, or what the record it undoes did.
          join public.worker_pay_settlements k
            on k.organisation_id = t.organisation_id and k.id = coalesce(t.undoes, t.id)
          left join public.payroll_runs kr
            on kr.organisation_id = k.organisation_id and kr.id = k.run_id
          left join public.profiles tp on tp.user_id = t.created_by
          where t.organisation_id = p_organisation_id and t.worker_id = w.id
            and case
              when v_whole then kr.period_start = v_start
                or exists (select 1 from unnest(k.days) d where d between v_start and v_end)
                or (k.days is not null and (v_since is null or t.created_at > v_since))
              else coalesce(v_run.kind, 'regular') = 'regular'
                and (v_since is null or t.created_at > v_since)
            end
            and (v_run.approved_at is null or t.created_at <= v_run.approved_at)
        ), '[]'::jsonb) as settled,
        (
          select jsonb_build_object(
            'start', v_left.period_start, 'end', v_left.period_end, 'reason', e.reason,
            'set_at', e.created_at, 'set_by', nullif(btrim(ep.full_name), '')
          )
          from private.pay_exclusion_at(
            p_organisation_id, w.id, v_left.period_start, v_left.approved_at
          ) e
          left join public.profiles ep on ep.user_id = e.created_by
          where v_left.id is not null and e.excluded
        ) as outside,
        w.start_date <= v_end and (w.end_date is null or w.end_date >= v_start) as employed
      from public.workers w
      -- The version in force for this cycle, or the next one to come when none is yet.
      cross join lateral (
        select e.*
        from public.worker_pay_exclusions e
        where e.organisation_id = p_organisation_id and e.worker_id = w.id
          and (v_run.approved_at is null or e.created_at <= v_run.approved_at)
        order by (e.effective_from <= v_start) desc, e.version desc
        limit 1
      ) x
      cross join lateral (
        select count(*) filter (where d >= v_start - 400)::integer as owed_days,
          count(*) filter (where d < v_start - 400)::integer as old_days
        from private.pay_owed_days(p_organisation_id, w.id, v_start, p_run_id) d
      ) o
      left join public.profiles pr on pr.user_id = x.created_by
      where w.organisation_id = p_organisation_id
        and (v_run.id is null or v_run.kind = 'regular' or exists (
          select 1 from public.payroll_run_workers rw
          where rw.organisation_id = p_organisation_id and rw.run_id = v_run.id
            and rw.worker_id = w.id
        ))
    ) p
    where jsonb_array_length(p.missed) > 0 or jsonb_array_length(p.settled) > 0
      or p.outside is not null
      or (not p.excluded and (p.old_days > 0
        or (p.since_last and (p.employed or p.owed_days > 0))
        or (p.employed and jsonb_array_length(p.gap) > 0)))
  ), '[]'::jsonb);
end;
$$;

revoke all on function private.payroll_brought_back(uuid, date, uuid) from public, anon;
grant execute on function private.payroll_brought_back(uuid, date, uuid)
  to authenticated, service_role;

create function public.payroll_brought_back(
  p_organisation_id uuid, p_period_start date, p_run_id uuid default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.payroll_brought_back(p_organisation_id, p_period_start, p_run_id)
$$;

revoke all on function public.payroll_brought_back(uuid, date, uuid) from public, anon;
grant execute on function public.payroll_brought_back(uuid, date, uuid)
  to authenticated, service_role;

-- Who a run for a cycle can't pay because all or part of it is marked as settled outside, so the app
-- names them before anything is saved (MLNP9 names nobody). employed and excluded: whether a regular
-- run would take them. Payroll readers only; names and day counts, never pay.
create function private.pay_settled_people(
  p_organisation_id uuid, p_start date, p_end date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_payroll_reader(p_organisation_id);
  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'worker_id', w.id, 'name', btrim(w.first_name || ' ' || w.last_name),
        'staff_id', w.staff_id,
        'due', w.start_date <= p_end and (w.end_date is null or w.end_date >= p_start)
          and not private.pay_excluded(p_organisation_id, w.id, p_start)
      ) order by w.first_name, w.last_name, w.id
    )
    from (
      select distinct t.worker_id from public.worker_pay_settlements t
      where t.organisation_id = p_organisation_id and t.undoes is null
    ) t
    join public.workers w on w.organisation_id = p_organisation_id and w.id = t.worker_id
    where private.pay_settled_in(p_organisation_id, w.id, p_start, p_end)
  ), '[]'::jsonb);
end;
$$;

revoke all on function private.pay_settled_people(uuid, date, date) from public, anon;
grant execute on function private.pay_settled_people(uuid, date, date)
  to authenticated, service_role;

create function public.pay_settled_people(p_organisation_id uuid, p_start date, p_end date)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.pay_settled_people(p_organisation_id, p_start, p_end)
$$;

revoke all on function public.pay_settled_people(uuid, date, date) from public, anon;
grant execute on function public.pay_settled_people(uuid, date, date)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 8. settle_worker_pay and worker_pay_open
-- ---------------------------------------------------------------------------------------------

-- Records that named owed days (p_days), or a whole returned cycle (p_run_id, the approved run that
-- left them out), were settled outside Metalira; or undoes such a record (p_undoes). Exactly one.
create function private.settle_worker_pay(
  p_organisation_id uuid, p_worker_id uuid, p_run_id uuid, p_days date[], p_undoes uuid,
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
  v_days date[];
  v_start date;
  v_end date;
  v_draft uuid;
  v_this date;
  v_cycles date[];
  v_approver boolean;
  v_id uuid;
begin
  select c.by_user, c.reason into v_uid, v_reason
  from private.pay_change_start(p_organisation_id, p_worker_id, p_reason) c;
  if num_nonnulls(p_run_id, p_days, p_undoes) <> 1 then
    raise exception 'Choose the owed days, the pay cycle or the record to undo.' using errcode = '22023';
  end if;
  perform 1 from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind in ('regular', 'off_cycle')
    and r.status in ('draft', 'review') and r.discarded_at is null
  order by r.id
  for update;
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.status = 'review'
      and r.discarded_at is null
  ) then
    raise exception 'A payroll run is waiting for approval. Do this once it''s approved or returned to HR.'
      using errcode = 'MLNP3';
  end if;
  if p_days is not null then
    select array_agg(distinct d order by d) into v_days from unnest(p_days) d where d is not null;
    select r.id into v_draft from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.status = 'draft'
      and r.discarded_at is null
    order by r.period_start desc limit 1;
    if v_days is null or cardinality(v_days) > 1000 or not v_days <@ coalesce((
      select array_agg(o.d)
      from private.pay_owed_days(p_organisation_id, p_worker_id, (
        select max(r.period_end) + 1 from public.payroll_runs r
        where r.organisation_id = p_organisation_id and r.kind = 'regular'
          and r.status in ('approved', 'released')
      ), v_draft) o(d)
    ), '{}') or not exists (
      select 1 from public.worker_pay_exclusions e
      where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
    ) then
      raise exception 'Those days aren''t owed here any more. Reload the page.' using errcode = 'MLNP8';
    end if;
  elsif p_run_id is not null then
    select m.period_start, m.period_end into v_start, v_end
    from private.pay_missed_cycles(p_organisation_id, p_worker_id, null, null) m
    where m.run_id = p_run_id;
    if v_start is null then
      raise exception 'That pay cycle isn''t waiting to be paid here. Reload the page.'
        using errcode = 'MLNP8';
    end if;
    if exists (
      select 1
      from public.payroll_run_workers x
      join public.payroll_runs r on r.organisation_id = x.organisation_id and r.id = x.run_id
      where x.organisation_id = p_organisation_id and x.worker_id = p_worker_id
        and r.off_cycle_reason in ('final_pay', 'missed_worker') and r.period_start = v_start
        and r.discarded_at is null and r.status <> 'reversed'
    ) then
      raise exception 'A missed-worker or final-pay run for that pay cycle already holds them. Discard it first.'
        using errcode = 'MLNP5';
    end if;
  elsif not exists (
    select 1 from public.worker_pay_settlements t
    where t.organisation_id = p_organisation_id and t.worker_id = p_worker_id and t.id = p_undoes
      and t.undoes is null
      and not exists (
        select 1 from public.worker_pay_settlements u
        where u.organisation_id = p_organisation_id and u.undoes = t.id
      )
  ) then
    raise exception 'That record was already undone, or isn''t theirs. Reload the page.'
      using errcode = 'MLNP8';
  end if;

  select p.period_start into v_this
  from private.payroll_period_for(p_organisation_id, private.org_today(p_organisation_id)) p;
  -- Undoing: the cycles the record belongs to, whose runs can pay them again.
  select coalesce(array_agg(distinct p.period_start), '{}') into v_cycles
  from public.worker_pay_settlements k
  left join public.payroll_runs r on r.organisation_id = k.organisation_id and r.id = k.run_id
  cross join lateral unnest(coalesce(k.days, array[r.period_start])) d(day)
  cross join lateral private.payroll_period_for(p_organisation_id, d.day) p
  where k.organisation_id = p_organisation_id and k.id = p_undoes;
  v_approver := not (private.pay_change_leaves_approver(p_organisation_id, v_this, null)
    and not exists (
      select 1 from unnest(v_cycles) c
      where not private.pay_change_leaves_approver(p_organisation_id, c, p_worker_id)
    ));
  if not v_approver then
    begin
      insert into public.worker_pay_settlements (
        organisation_id, worker_id, run_id, days, undoes, reason, created_by
      )
      values (p_organisation_id, p_worker_id, p_run_id, v_days, p_undoes, v_reason, v_uid);
      v_approver := private.pay_change_leaves_approver(p_organisation_id, v_this, null)
        and not exists (
          select 1 from unnest(v_cycles) c
          where not private.pay_change_leaves_approver(p_organisation_id, c, p_worker_id)
        );
      raise exception 'tried' using errcode = 'NPTRY';
    exception when sqlstate 'NPTRY' then null;
    end;
  end if;
  if not coalesce(p_dry_run, false) then
    if not v_approver and not coalesce(p_no_approver_known, false) then
      raise exception 'After this, nobody could approve payroll: everyone who can has changed who it pays. Tick that you know, or ask someone who doesn''t approve payroll to make the change.'
        using errcode = 'MLNPA';
    end if;
    insert into public.worker_pay_settlements (
      organisation_id, worker_id, run_id, days, undoes, reason, created_by
    )
    values (p_organisation_id, p_worker_id, p_run_id, v_days, p_undoes, v_reason, v_uid)
    returning id into v_id;
    update public.payroll_runs r set needs_recalculation = true
    where r.organisation_id = p_organisation_id and r.status = 'draft'
      and r.discarded_at is null and not r.needs_recalculation
      and (r.kind = 'regular' or (
        private.pay_run_whole_cycle(p_organisation_id, r.id) and exists (
          select 1 from public.payroll_run_workers x
          where x.organisation_id = p_organisation_id and x.run_id = r.id
            and x.worker_id = p_worker_id
        )
      ));
    perform private.log_audit_impl(
      p_organisation_id,
      case when p_undoes is null then 'payroll.settlement_recorded'
        else 'payroll.settlement_undone' end,
      'worker_pay_settlements', v_id, null,
      jsonb_build_object('worker_id', p_worker_id, 'run_id', p_run_id, 'days', to_jsonb(v_days),
        'undoes', p_undoes),
      v_reason
    );
  end if;
  return jsonb_build_object('id', v_id, 'start', v_start, 'end', v_end, 'days', cardinality(v_days),
    'no_approver', not v_approver);
end;
$$;

revoke all on function
  private.settle_worker_pay(uuid, uuid, uuid, date[], uuid, text, boolean, boolean)
  from public, anon;
grant execute on function
  private.settle_worker_pay(uuid, uuid, uuid, date[], uuid, text, boolean, boolean)
  to authenticated;

create function public.settle_worker_pay(
  p_organisation_id uuid, p_worker_id uuid, p_reason text, p_run_id uuid default null,
  p_days date[] default null, p_undoes uuid default null, p_dry_run boolean default false,
  p_no_approver_known boolean default false
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.settle_worker_pay(
    p_organisation_id, p_worker_id, p_run_id, p_days, p_undoes, p_reason, p_dry_run,
    p_no_approver_known
  )
$$;

revoke all on function
  public.settle_worker_pay(uuid, uuid, text, uuid, date[], uuid, boolean, boolean)
  from public, anon;
grant execute on function
  public.settle_worker_pay(uuid, uuid, text, uuid, date[], uuid, boolean, boolean)
  to authenticated;

-- What is still open for one person: returned cycles nothing has paid, days owed here, and the
-- cycles approved runs left them out of. Payroll readers only; dates, never pay.
create function private.worker_pay_open(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_before date;
  v_draft uuid;
begin
  perform private.require_payroll_reader(p_organisation_id);
  if not exists (
    select 1 from public.worker_pay_exclusions e
    where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
  ) then
    return jsonb_build_object('missed', '[]'::jsonb, 'owed', '[]'::jsonb, 'left_out', '[]'::jsonb);
  end if;
  select max(r.period_end) + 1 into v_before from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind = 'regular'
    and r.status in ('approved', 'released');
  select r.id into v_draft from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.kind = 'regular' and r.status = 'draft'
    and r.discarded_at is null
  order by r.period_start desc limit 1;
  return jsonb_build_object(
    'missed', private.pay_missed_json(p_organisation_id, p_worker_id, null, null, null),
    'owed', coalesce((
      select jsonb_agg(o.d order by o.d)
      from private.pay_owed_days(p_organisation_id, p_worker_id, v_before, v_draft) o(d)
    ), '[]'::jsonb),
    'left_out', coalesce((
      select jsonb_agg(
        jsonb_build_object('start', m.period_start, 'end', m.period_end) order by m.period_start
      )
      from private.pay_runs_left_out(p_organisation_id, p_worker_id) m
      where private.pay_excluded(p_organisation_id, p_worker_id, m.period_start)
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.worker_pay_open(uuid, uuid) from public, anon;
grant execute on function private.worker_pay_open(uuid, uuid) to authenticated, service_role;

create function public.worker_pay_open(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.worker_pay_open(p_organisation_id, p_worker_id)
$$;

revoke all on function public.worker_pay_open(uuid, uuid) from public, anon;
grant execute on function public.worker_pay_open(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 9. log_audit, restated from 20261203130000 (the lines marked "12.4" are the only change)
-- ---------------------------------------------------------------------------------------------

create or replace function public.log_audit(
  p_organisation_id uuid,
  p_action text,
  p_entity text,
  p_entity_id uuid default null,
  p_before jsonb default null,
  p_after jsonb default null,
  p_reason text default null
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_action in (
    'payroll.bank_file_downloaded', 'payroll.supplementary_file_downloaded',
    'payroll.instalment_not_carried', 'payroll.results_saved', 'payroll.run_created',
    'payroll.run_submitted', 'payroll.adjustment_added', 'payroll.adjustment_removed',
    'payroll.anomalies_acknowledged', 'payroll.instalment_carried', 'worker_auth.locked',
    'people.bank_details_single_approver',
    -- Slice 5.10.
    'payroll.rent_declared_set'
  )
  -- Slice U.4: only the self-onboarding functions write these.
  or p_action like 'onboarding.%'
  -- FP.3: only the bank account triggers write these.
  or p_action like 'billing.bank\_account\_solo\_change%'
  or p_action like 'billing.bank\_account\_new\_approver\_hold%'
  -- 12.4: only the change itself writes who a run left out, or was paid or settled outside.
  or p_action = 'payroll.run_left_out'
  or p_action like 'payroll.exclusion\_%'
  or p_action like 'payroll.settlement\_%' then
    raise exception 'That audit event is written only by the change it records.'
      using errcode = '42501';
  end if;
  return private.log_audit_impl(
    p_organisation_id, p_action, p_entity, p_entity_id, p_before, p_after, p_reason
  );
end;
$$;
