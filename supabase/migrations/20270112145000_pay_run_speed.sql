-- Slice PS.1: a pay run that finishes, whatever the company's size or history.
-- (docs/PHASE_5.md "Pay run speed (PS.1)".) Everybody is paid the same as before; only how is new.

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

-- ---------------------------------------------------------------------------------------------
-- 1. Reading what a run is worked out from
-- ---------------------------------------------------------------------------------------------
-- Approved days of past cycles that no payslip pays (arrears) were looked at one by one, each with its own
-- calls for the week's other days, and a monthly-paid person's rostered days come back every month, since
-- their salary pays them. After some months the read passed the 8-second limit, at 50 people in the eighth.
-- They are now worked out for everyone at once.
--
-- One person's rows are always looked up by the person: "is not distinct from" on the company can't use an
-- index, and neither side is ever null, so it means "=" (20270111120000); so does the one on a source's kind.
-- Each look-up is kept apart with "offset 0", and everything after it is joined by hash.

-- Approved days before a cycle, in a posted one, that no standing payslip pays and that weren't left out of
-- pay on purpose (12.4): private.timesheet_period_posted, private.payroll_source_paid and
-- private.pay_day_left_out, for many people at once. A source always names its line's own worker
-- (private.save_payroll_results refuses another's; a reversal copies it).
create function private.payroll_unpaid_lines(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_before date, p_run_id uuid
)
returns table (
  worker_id uuid, id uuid, work_date date, worked_minutes integer, ot_minutes integer, has_shift boolean,
  work_unit_id uuid
)
language sql
stable
security definer
set search_path = ''
set enable_nestloop = off
as $$
  with people as materialized (
    select distinct p as id from unnest(p_worker_ids) p
  ),
  posted as materialized (
    select d::date as day
    from generate_series(p_from, p_before - 1, interval '1 day') d
    where private.timesheet_period_posted(p_organisation_id, d::date)
  ),
  days as materialized (
    select l.*
    from people p
    cross join lateral (
      select l.worker_id, l.id, l.work_date, l.worked_minutes, l.ot_minutes,
        l.shift_assignment_id is not null as has_shift, l.work_unit_id
      from public.timesheet_lines l
      where l.organisation_id is not distinct from p_organisation_id and l.worker_id = p.id
        and l.status = 'approved' and l.work_date >= p_from and l.work_date < p_before
      offset 0
    ) l
    join posted d on d.day = l.work_date
  ),
  paid as materialized (
    select s.source_id, s.from_date, s.to_date
    from people p
    cross join lateral (
      select s.source_id, s.from_date, s.to_date
      from public.payslip_sources s
      where s.organisation_id = p_organisation_id and s.worker_id = p.id
        and s.source_kind is not distinct from 'timesheet_line' and s.stands
        and s.from_date < p_before and s.to_date >= p_from
        and (p_run_id is null or s.run_id <> p_run_id)
      offset 0
    ) s
  ),
  unpaid as materialized (
    select d.*
    from days d
    where not exists (
      select 1 from paid s
      where s.source_id = d.id and s.from_date <= d.work_date and s.to_date >= d.work_date
    )
  ),
  -- 12.4: a day whose posted run left them out as not paid here is never owed here. The cycle's earliest
  -- approved run decides, once for each person and cycle; only people ever left out are asked about.
  runs as materialized (
    select d.day, c.period_start, c.approved_at
    from posted d
    cross join lateral (
      select r.period_start, r.approved_at
      from public.payroll_runs r
      where r.organisation_id = p_organisation_id and r.kind = 'regular'
        and r.status in ('approved', 'released')
        and d.day between r.period_start and r.period_end
      order by r.period_start, r.approved_at
      limit 1
    ) c
    where exists (
      select 1 from public.worker_pay_exclusions e where e.organisation_id = p_organisation_id
    )
  ),
  ever_out as materialized (
    select distinct e.worker_id from public.worker_pay_exclusions e
    where e.organisation_id = p_organisation_id
  ),
  cycles_out as materialized (
    select c.worker_id, c.period_start
    from (
      select distinct u.worker_id, r.period_start, r.approved_at
      from unpaid u
      join ever_out e on e.worker_id = u.worker_id
      join runs r on r.day = u.work_date
    ) c
    where not private.pay_cycle_paid(p_organisation_id, c.worker_id, c.period_start)
      and exists (
        select 1
        from private.pay_exclusion_at(p_organisation_id, c.worker_id, c.period_start, c.approved_at) x
        where x.excluded
      )
  ),
  left_out as materialized (
    select o.worker_id, r.day
    from cycles_out o
    join runs r on r.period_start = o.period_start
    union
    select t.worker_id, x.day
    from public.worker_pay_settlements t
    cross join lateral unnest(t.days) as x(day)
    where t.organisation_id = p_organisation_id
      and exists (select 1 from ever_out)
      and not exists (
        select 1 from public.worker_pay_settlements u
        where u.organisation_id = p_organisation_id and u.undoes = t.id
      )
  )
  select u.*
  from unpaid u
  where not exists (
    select 1 from left_out o where o.worker_id = u.worker_id and o.day = u.work_date
  )
$$;

revoke all on function private.payroll_unpaid_lines(uuid, uuid[], date, date, uuid)
  from public, anon, authenticated;

-- Those days as the run's inputs carry them, for each person who has any, with what the engine needs of
-- their ISO week: which shift day of it each is, how many it has before the cycle, and how many of them a
-- standing payslip paid as off-day work. Days on the usual days at one of the company's own premises
-- (private.on_usual_office_day) are nobody's shift days.
--
-- A monthly-paid person's rostered day that their salary already paid owes nothing and is left out: without
-- this every past month came along with every run. A day stays whenever anything could still be owed, or be
-- said, for it. All of this must hold for it to go:
--   - it has a shift, no overtime, isn't a public holiday, and isn't at one of the company's own premises;
--   - a standing payslip of a posted run pays a salary for that very day, on the monthly rate in force then
--     (so a reversed run, a cycle they were left out of, the days before joining or after leaving, and a
--     change from daily or hourly pay all keep it);
--   - its week owes no off day, and nothing else of the same date stays;
--   - no posted run deducted it (a rotation's unapproved day off);
--   - the person was never left out of pay, settled outside or switched off clocking in (p_keep).
-- A correction run keeps every day (p_keep null): having one is what puts someone on it.
create function private.payroll_arrears_json(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_start date, p_run_id uuid, p_start_day integer,
  p_work_days_per_week integer, p_keep uuid[]
)
returns table (worker_id uuid, arrears jsonb, cycles date[])
language sql
stable
security definer
set search_path = ''
set enable_nestloop = off
as $$
  with owed as materialized (
    select u.*, date_trunc('week', u.work_date)::date as week
    from private.payroll_unpaid_lines(p_organisation_id, p_worker_ids, p_from, p_start, p_run_id) u
  ),
  people as materialized (select distinct o.worker_id as id from owed o),
  weeks as materialized (select distinct o.worker_id, o.week from owed o),
  offices as materialized (
    select wa.worker_id, wa.effective_from as f, coalesce(wa.effective_to, 'infinity') as t
    from public.worker_assignments wa
    join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
    where wa.organisation_id = p_organisation_id and s.kind = 'office'
      and wa.worker_id in (select p.id from people p)
  ),
  -- Days at such a place where the rota decides (12.7), unless they are on their usual days that cycle.
  on_rota as materialized (
    select wa.worker_id, greatest(wa.effective_from, r.from_date) as f,
      least(coalesce(wa.effective_to, 'infinity'), r.to_date) as t
    from private.office_rota_ranges(p_organisation_id) r
    join public.worker_assignments wa
      on wa.organisation_id = p_organisation_id and wa.site_id = r.site_id
    where wa.worker_id in (select p.id from people p)
  ),
  by_hand as materialized (
    select distinct on (e.worker_id, e.period_start) e.worker_id, e.period_start, e.usual_days
    from public.rota_pay_exceptions e
    where e.organisation_id = p_organisation_id
    order by e.worker_id, e.period_start, e.version desc
  ),
  -- Every worked shift day of those weeks, those that run into the cycle included.
  shift_days as materialized (
    select distinct l.worker_id, l.work_date, date_trunc('week', l.work_date)::date as week
    from people p
    cross join lateral (
      select l.worker_id, l.work_date
      from public.timesheet_lines l
      where l.organisation_id is not distinct from p_organisation_id and l.worker_id = p.id
        and l.status = 'approved' and l.shift_assignment_id is not null
        and l.worked_minutes + l.ot_minutes > 0
        and l.work_date >= p_from - 7 and l.work_date < p_start
      offset 0
    ) l
  ),
  -- Shift days another standing payslip paid as off-day work.
  off_days as materialized (
    select distinct s.worker_id, s.from_date as work_date, date_trunc('week', s.from_date)::date as week
    from people p
    cross join lateral (
      select s.worker_id, s.from_date
      from public.payslip_sources s
      where s.organisation_id = p_organisation_id and s.worker_id = p.id
        and s.source_kind is not distinct from 'timesheet_line' and s.off_day and s.stands
        and s.from_date >= p_from - 7 and s.from_date < p_start + 7
        and (p_run_id is null or s.run_id <> p_run_id)
        -- A plain value, so it stays one look-up by id for each source.
        and (
          select l.shift_assignment_id is not null from public.timesheet_lines l
          where l.organisation_id = s.organisation_id and l.id = s.source_id
        )
      offset 0
    ) s
  ),
  usual_office as materialized (
    select d.worker_id, d.work_date
    from (
      -- Most companies have nobody mapped to an office: then there is nothing to go through.
      select x.worker_id, x.work_date from shift_days x where (select count(*) from offices) > 0
      union
      select x.worker_id, x.work_date from off_days x where (select count(*) from offices) > 0
    ) d
    where exists (
        select 1 from offices o where o.worker_id = d.worker_id and d.work_date between o.f and o.t
      )
      and (
        not exists (
          select 1 from on_rota r where r.worker_id = d.worker_id and d.work_date between r.f and r.t
        )
        or exists (
          select 1 from by_hand h
          where h.worker_id = d.worker_id and h.usual_days
            and h.period_start = private.timesheet_period_start(d.work_date, p_start_day)
        )
      )
  ),
  week_shifts as materialized (
    select w.worker_id, w.week, array_agg(d.work_date) as days
    from weeks w
    join shift_days d on d.worker_id = w.worker_id and d.week = w.week
    where not exists (
      select 1 from usual_office u where u.worker_id = d.worker_id and u.work_date = d.work_date
    )
    group by w.worker_id, w.week
  ),
  week_offs as materialized (
    select d.worker_id, d.week, count(*) as n
    from off_days d
    where not exists (
      select 1 from usual_office u where u.worker_id = d.worker_id and u.work_date = d.work_date
    )
    group by d.worker_id, d.week
  ),
  -- What each person's standing payslips say about past days: salary paid on a rate, or a day deducted.
  salaries as materialized (
    select s.worker_id, s.source_kind, s.source_id, s.from_date, s.to_date
    from people p
    cross join lateral (
      select s.worker_id, s.source_kind, s.source_id, s.from_date, s.to_date
      from public.payslip_sources s
      where s.organisation_id = p_organisation_id and s.worker_id = p.id
        and s.source_kind || '' in ('pay_rate', 'rotation_day') and s.stands
        and s.from_date < p_start and s.to_date >= p_from
        and (p_run_id is null or s.run_id <> p_run_id)
        and (
          select r.status in ('approved', 'released') and r.kind <> 'reversal'
          from public.payroll_runs r
          where r.organisation_id = s.organisation_id and r.id = s.run_id
        )
      offset 0
    ) s
  ),
  rates as materialized (
    select r.id, r.worker_id, r.effective_from as f, coalesce(r.effective_to, 'infinity') as t
    from people p
    cross join lateral (
      select r.id, r.worker_id, r.effective_from, r.effective_to
      from public.pay_rates r
      where r.organisation_id is not distinct from p_organisation_id and r.worker_id = p.id
        and r.pay_type = 'monthly'
      offset 0
    ) r
  ),
  settled as materialized (
    select o.id, o.worker_id, o.work_date
    from owed o
    left join week_shifts s on s.worker_id = o.worker_id and s.week = o.week
    left join week_offs f on f.worker_id = o.worker_id and f.week = o.week
    where p_keep is not null and not (o.worker_id = any (p_keep))
      and o.has_shift and o.ot_minutes = 0
      and coalesce(cardinality(s.days), 0) - p_work_days_per_week - coalesce(f.n, 0) <= 0
      and exists (
        select 1
        from salaries p
        join rates r on r.id = p.source_id and r.worker_id = p.worker_id
        where p.worker_id = o.worker_id and p.source_kind = 'pay_rate'
          and o.work_date between p.from_date and p.to_date and o.work_date between r.f and r.t
      )
      and not exists (
        select 1 from salaries p
        where p.worker_id = o.worker_id and p.source_kind = 'rotation_day'
          and o.work_date between p.from_date and p.to_date
      )
      and not exists (
        select 1 from offices x where x.worker_id = o.worker_id and o.work_date between x.f and x.t
      )
      and not exists (
        select 1 from public.public_holidays h
        where h.organisation_id = p_organisation_id and h.removed_at is null
          and h.holiday_date = o.work_date
      )
  ),
  -- A date goes as a whole or not at all: the engine reads its lines together.
  covered as materialized (
    select c.id
    from settled c
    where not exists (
      select 1 from owed o
      where o.worker_id = c.worker_id and o.work_date = c.work_date
        and not exists (select 1 from settled x where x.id = o.id)
    )
  )
  select o.worker_id, jsonb_agg(
    jsonb_build_object(
      'id', o.id,
      'work_date', o.work_date,
      'worked_minutes', o.worked_minutes,
      'ot_minutes', o.ot_minutes,
      'has_shift', o.has_shift,
      'project_id', case when o.work_unit_id is not null then (
        select u.project_id from public.work_units u
        where u.organisation_id = p_organisation_id and u.id = o.work_unit_id
      ) end,
      'period_start', private.timesheet_period_start(o.work_date, p_start_day),
      'week_shift_rank', (select count(*) from unnest(s.days) d where d <= o.work_date),
      -- Only days before the cycle: a week that runs into the cycle has its off day paid by
      -- the current run's own off-day rule (money review M1).
      'week_shift_days', coalesce(cardinality(s.days), 0),
      'week_off_days_paid', coalesce(f.n, 0)
    ) order by o.work_date, o.id
  ),
  array_agg(distinct private.timesheet_period_start(o.work_date, p_start_day))
  from owed o
  left join week_shifts s on s.worker_id = o.worker_id and s.week = o.week
  left join week_offs f on f.worker_id = o.worker_id and f.week = o.week
  where not exists (select 1 from covered c where c.id = o.id)
  group by o.worker_id
$$;

revoke all on function
  private.payroll_arrears_json(uuid, uuid[], date, date, uuid, integer, integer, uuid[])
  from public, anon, authenticated;

create or replace function private.payroll_run_inputs(p_organisation_id uuid, p_period_start date, p_worker_ids uuid[], p_run_id uuid)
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
  v_owed uuid[] := '{}'; -- PS.1
  v_arrears jsonb; -- PS.1
  v_keep uuid[]; -- PS.1
  v_result jsonb;
  -- 12.4: whether anyone is, was or will be paid outside Metalira, and who is left out.
  v_any_excluded boolean;
  v_excluded jsonb;
  v_attendance jsonb; -- 12.9
  v_rota jsonb; -- 12.7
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

  if p_worker_ids is null then
    v_owed := array(
      select distinct u.worker_id
      from private.payroll_unpaid_lines(
        p_organisation_id,
        array(
          select w.id from public.workers w
          where w.organisation_id = p_organisation_id
            and not (w.start_date <= v_end and (w.end_date is null or w.end_date >= v_start))
        ),
        v_arrears_from, v_start, p_run_id
      ) u
    );
  end if;
  select coalesce(array_agg(w.id order by w.id), '{}') into v_workers
  from public.workers w
  where w.organisation_id = p_organisation_id
    and (p_worker_ids is null or w.id = any (p_worker_ids))
    and (
      p_worker_ids is not null
      or (w.start_date <= v_end and (w.end_date is null or w.end_date >= v_start))
      -- PS.1: somebody not employed in the cycle who is still owed a day, looked up for all of them at once.
      or w.id = any (v_owed)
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

  -- 12.9: empty for a company where everyone clocks in, so its runs keep their inputs (and hash).
  v_attendance := private.payroll_attendance_extras(
    p_organisation_id, v_workers, v_arrears_from, v_end
  );
  -- 12.7: empty unless one of the company's own premises follows its rota, so every other run
  -- keeps its inputs (and hash).
  v_rota := private.office_rota_json(p_organisation_id, v_workers, v_arrears_from, v_end);

  -- PS.1: approved days of posted cycles nobody has paid, with their week's shift days.
  -- Days a salary already paid stay out, except of a correction run, and of people whose past days are
  -- anybody's question: left out of pay, settled outside, or switched off clocking in.
  if not exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
      and r.kind = 'off_cycle' and r.off_cycle_reason not in ('final_pay', 'missed_worker')
  ) then
    v_keep := array(
      select e.worker_id from public.worker_pay_exclusions e where e.organisation_id = p_organisation_id
      union
      select t.worker_id from public.worker_pay_settlements t where t.organisation_id = p_organisation_id
      union
      select k::uuid from jsonb_object_keys(v_attendance) k
    );
  end if;
  select coalesce(
    jsonb_object_agg(a.worker_id, jsonb_build_object('arrears', a.arrears, 'cycles', a.cycles)), '{}'::jsonb
  ) into v_arrears
  from private.payroll_arrears_json(
    p_organisation_id, v_workers, v_arrears_from, v_start, p_run_id, v_org.pay_cycle_start_day,
    v_org.work_days_per_week, v_keep
  ) a;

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
            where r.organisation_id is not distinct from p_organisation_id and r.worker_id = w.id
              and r.effective_from <= v_end
              and (r.effective_to is null or r.effective_to >= v_arrears_from)
          ), '[]'::jsonb),
          'shifts', coalesce((
            select jsonb_agg(
              jsonb_build_object('date', a.shift_date, 'on_leave', a.status = 'removed')
              order by a.shift_date, a.id
            )
            from public.shift_assignments a
            where a.organisation_id is not distinct from p_organisation_id and a.worker_id = w.id
              and a.shift_date between v_start and v_end
              and (a.status = 'assigned' or a.removed_reason = 'on_leave')
          ), '[]'::jsonb),
          -- Slice HO.2 (money re-check M1): the last rostered day off an office day only, so
          -- office shifts (past or beyond the period) never decide a field day's calendar.
          'last_rostered', (
            select a.shift_date
            from public.shift_assignments a
            where a.organisation_id is not distinct from p_organisation_id and a.worker_id = w.id
              and (a.status = 'assigned' or a.removed_reason = 'on_leave')
              -- private.on_office_day, written out: asked of every shift someone ever had, it was
              -- planned again each time (PS.1).
              and not exists (
                select 1
                from public.worker_assignments wa
                join public.sites s on s.organisation_id = wa.organisation_id and s.id = wa.site_id
                where wa.organisation_id = p_organisation_id and wa.worker_id = w.id
                  and s.kind = 'office'
                  and wa.effective_from <= a.shift_date
                  and (wa.effective_to is null or wa.effective_to >= a.shift_date)
              )
            order by a.shift_date desc
            limit 1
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
            where l.organisation_id is not distinct from p_organisation_id and l.worker_id = w.id
              and l.status = 'approved'
              and l.work_date between v_context_from and v_end
          ), '[]'::jsonb),
          -- PS.1: worked out for everyone at once (private.payroll_arrears_json).
          'arrears', coalesce(v_arrears -> w.id::text -> 'arrears', '[]'::jsonb),
          'no_show_dates', coalesce((
            select jsonb_agg(distinct l.work_date order by l.work_date)
            from public.timesheet_lines l
            where l.organisation_id is not distinct from p_organisation_id and l.worker_id = w.id
              and l.work_date between v_start and v_end
              and (l.status = 'rejected' or 'no_show' = any (l.exceptions))
          ), '[]'::jsonb),
          'open_line_count', (
            select count(*)
            from public.timesheet_lines l
            where l.organisation_id is not distinct from p_organisation_id and l.worker_id = w.id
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
          -- PS.1: only the cycles a day above is from, the only ones the engine asks about.
          'arrears_shifts', coalesce((
            select jsonb_agg(
              jsonb_build_object('date', a.shift_date, 'on_leave', a.status = 'removed')
              order by a.shift_date, a.id
            )
            from jsonb_array_elements_text(v_arrears -> w.id::text -> 'cycles') c
            cross join lateral (
              select a.shift_date, a.status, a.id
              from public.shift_assignments a
              where a.organisation_id is not distinct from p_organisation_id and a.worker_id = w.id
                and a.shift_date between greatest(c::date, v_arrears_from)
                  and least(private.timesheet_period_end(c::date), v_start - 1)
                and (a.status = 'assigned' or a.removed_reason = 'on_leave')
              offset 0
            ) a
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
            where q.organisation_id is not distinct from p_organisation_id and q.worker_id = w.id
              and q.status = 'approved'
              and q.start_date <= v_end and q.end_date >= v_start
              and not private.payroll_source_paid(
                p_organisation_id, 'leave_request', q.id,
                greatest(q.start_date, v_start), least(q.end_date, v_end), p_run_id
              )
          ), '[]'::jsonb)
        ) || coalesce(v_attendance -> w.id::text, '{}'::jsonb) -- 12.9
          || coalesce(v_rota -> w.id::text, '{}'::jsonb) -- 12.7
          || coalesce((
            select jsonb_build_object('leave_no_shift', n.j)
            from private.leave_no_shift_json(p_organisation_id, w.id, v_start, v_end) as n(j)
            where n.j is not null
          ), '{}'::jsonb) order by w.id -- 12.10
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

-- ---------------------------------------------------------------------------------------------
-- 2. The bank file's plan, for more than 1,000 people
-- ---------------------------------------------------------------------------------------------
-- The API answers at most 1,000 rows of a list, so above that the plan came back short and the file was
-- refused (rightly: private.make_payout_batch checks it against every payslip, and still does). The same
-- plan, by the same functions with the same checks, as one document: nobody can be left off it.

create function public.payout_plan_document(
  p_organisation_id uuid, p_run_id uuid, p_with_ciphertext boolean default false
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb)
  from private.payout_plan(p_organisation_id, p_run_id, p_with_ciphertext) p
$$;

revoke all on function public.payout_plan_document(uuid, uuid, boolean) from public, anon;
grant execute on function public.payout_plan_document(uuid, uuid, boolean) to authenticated, service_role;

create function public.payout_supplement_plan_document(
  p_organisation_id uuid, p_run_id uuid, p_with_ciphertext boolean default false
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb)
  from private.payout_supplement_plan(p_organisation_id, p_run_id, p_with_ciphertext) p
$$;

revoke all on function public.payout_supplement_plan_document(uuid, uuid, boolean) from public, anon;
grant execute on function public.payout_supplement_plan_document(uuid, uuid, boolean)
  to authenticated, service_role;

-- And the payments still to be found on a bank statement: one for each person paid.
create function public.payout_match_candidates_document(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb)
  from public.payout_match_candidates(p_organisation_id) c
$$;

revoke all on function public.payout_match_candidates_document(uuid) from public, anon;
grant execute on function public.payout_match_candidates_document(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. Log entries with a long list
-- ---------------------------------------------------------------------------------------------
-- The activity log takes 16 KB a row: about 400 ids. Marking 500 warnings as checked (what the app sends at
-- a time) was refused for that, and so were discarding a run with many items and bulk changes to more than
-- about 400 people. Such an entry is now several rows with every item on one of them, marked "part x of y".

-- As private.log_audit_impl, and the same row whenever it fits.
create function private.log_audit_long(
  p_organisation_id uuid, p_action text, p_entity text, p_entity_id uuid, p_before jsonb, p_after jsonb,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
  v_list jsonb;
  v_parts integer := 1;
  v_rows jsonb[];
begin
  select e.key, e.value into v_key, v_list
  from jsonb_each(p_after) e
  where jsonb_typeof(e.value) = 'array' and octet_length(p_after::text) > 16384
  order by octet_length(e.value::text) desc
  limit 1;
  -- It fits, or there is no list to share out (refused there, as before).
  if v_key is null then
    perform private.log_audit_impl(
      p_organisation_id, p_action, p_entity, p_entity_id, p_before, p_after, p_reason
    );
    return;
  end if;
  loop
    v_parts := v_parts * 2;
    select array_agg(x.row order by x.part) into v_rows
    from (
      -- How many there were is said once: each row counts its own, and any other number is on the first.
      select p.part, case when p.part = 1 then p_after
          else p_after - array['count', 'changed', 'approved', 'skipped'] end
        || jsonb_build_object(
          v_key, jsonb_agg(p.value order by p.n), 'part', p.part, 'parts', v_parts
        )
        || case when p_after ->> 'count' = jsonb_array_length(v_list)::text
          then jsonb_build_object('count', count(*)) else '{}'::jsonb end as row
      from (
        select a.value, a.n, 1 + (a.n - 1) * v_parts / jsonb_array_length(v_list) as part
        from jsonb_array_elements(v_list) with ordinality a(value, n)
      ) p
      group by p.part
    ) x;
    -- One item too long on its own is refused below, as before.
    exit when v_parts > jsonb_array_length(v_list)
      or not exists (select 1 from unnest(v_rows) r where octet_length(r::text) > 16384);
  end loop;
  for v_parts in 1 .. cardinality(v_rows) loop
    perform private.log_audit_impl(
      p_organisation_id, p_action, p_entity, p_entity_id, p_before, v_rows[v_parts], p_reason
    );
  end loop;
end;
$$;

revoke all on function private.log_audit_long(uuid, text, text, uuid, jsonb, jsonb, text)
  from public, anon, authenticated;

do $$
declare
  v_name text;
  v_function regprocedure;
  v_def text;
begin
  foreach v_name in array array[
    'acknowledge_payroll_anomalies', 'acknowledge_payroll_anomaly_batch', 'create_off_cycle_run',
    'discard_off_cycle_run', 'discard_regular_run', 'make_payout_supplement', 'bulk_approve_leave',
    'bulk_end_employment', 'bulk_map_workers', 'bulk_set_department', 'bulk_set_line_manager'
  ] loop
    select p.oid into strict v_function
    from pg_catalog.pg_proc p
    where p.pronamespace = 'private'::regnamespace and p.proname = v_name;
    v_def := pg_catalog.pg_get_functiondef(v_function);
    if position('perform private.log_audit_impl(' in v_def) = 0 then
      raise exception '%: no log entry found', v_name;
    end if;
    execute replace(v_def, 'perform private.log_audit_impl(', 'perform private.log_audit_long(');
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Saving what a run worked out
-- ---------------------------------------------------------------------------------------------

-- Every source of every line in the results, as the run's payslips name them. The results of 1,500 people are
-- some 15 MB, so they are read through once and the sources kept, not read again for each check.
create type private.payroll_result_source as (
  slip bigint, worker_id uuid, "position" integer, code text,
  line jsonb, -- an adjustment's only
  source_kind text, source_id uuid, from_date date, to_date date, off_day boolean
);

create function private.payroll_result_sources(p_payslips jsonb)
returns setof private.payroll_result_source
language sql
stable
set search_path = ''
as $$
  select p.n, (p.e ->> 'worker_id')::uuid, l.n::integer, l.e ->> 'code',
    case when s ->> 'kind' = 'adjustment' then l.e - 'sources' end, s ->> 'kind',
    (s ->> 'id')::uuid, (s ->> 'from')::date, (s ->> 'to')::date,
    coalesce((s ->> 'off_day')::boolean, false)
  from jsonb_array_elements(p_payslips) with ordinality as p(e, n)
  cross join lateral jsonb_array_elements(p.e -> 'lines') with ordinality as l(e, n)
  cross join lateral jsonb_array_elements(l.e -> 'sources') as s
$$;

revoke all on function private.payroll_result_sources(jsonb) from public, anon, authenticated;

-- Asked again for every row a run saves or takes away: the same answers, planned once a session.
create or replace function private.payroll_run_status(p_organisation_id uuid, p_run_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (
    select r.status from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.id = p_run_id
  );
end;
$$;

create or replace function private.payroll_off_cycle_run(p_organisation_id uuid, p_run_id uuid)
returns public.payroll_runs
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_run public.payroll_runs%rowtype;
begin
  select r.* into v_run from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.id = p_run_id and r.kind = 'off_cycle';
  return v_run;
end;
$$;

create or replace function private.deleting_company()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.deleting_org', true), '') = '' then
    return false;
  end if;
  return exists (
    select 1 from private.company_deletion_runs r
    where r.xact = pg_current_xact_id()
      and r.company_id::text = current_setting('metalira.deleting_org', true)
  );
end;
$$;

-- The guard on who may write a part of the app asks who is signed in: private.session_uid(), which is
-- auth.uid() or nothing, else auth.uid(). That is auth.uid() either way, but the session was checked in full
-- to find out, for every statement, the server's own included.
do $$
begin
  if pg_get_functiondef('private.session_uid()'::regprocedure)
    !~ 'select case when private\.session_trusted\(\) then auth\.uid\(\) end' then
    raise exception 'private.session_uid() is no longer auth.uid() or nothing';
  end if;
  perform private.patch_once('private.area_write_guard()'::regprocedure,
    'coalesce(private.session_uid(), auth.uid())', 'auth.uid()');
end;
$$;

-- Every earning line names what it pays, checked at the end for each line: the line's own payslip's sources, not
-- the company's.
do $$
begin
  perform private.patch_once('private.payslip_lines_need_source()'::regprocedure,
    'where s.organisation_id = new.organisation_id and s.payslip_id = new.payslip_id',
    'where s.organisation_id is not distinct from new.organisation_id and s.payslip_id = new.payslip_id -- PS.1');
end;
$$;

-- p_results is as before (20261122120000 and later), and so is every refusal.
create or replace function private.save_payroll_results(p_organisation_id uuid, p_run_id uuid, p_actor uuid, p_results jsonb, p_inputs_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_run public.payroll_runs%rowtype;
  v_line jsonb;
  v_src jsonb;
  v_slip_id uuid;
  v_worker uuid;
  v_code text;
  v_amount bigint;
  v_src_id uuid;
  v_src_kind text;
  v_amounts jsonb;
  v_old_acks jsonb;
  v_before jsonb;
  v_totals record;
  v_anomaly_count integer := 0;
  v_text text;
  v_slip_count integer := 0;
  v_adj public.payroll_adjustments%rowtype;
  -- Slice 5.7c: a leave refund pays back exactly what the leave deduction took.
  v_refund bigint;
  v_owed bigint;
  v_mismatch boolean;
  -- Slice 5.10 (L3): this run's clawbacks so far per corrected payslip.
  v_clawed jsonb := '{}'::jsonb;
  v_corrected uuid;
  -- PS.1: the payslips without their explanations, and every line's sources, read through once.
  v_slips jsonb;
  v_sources private.payroll_result_source[];
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server saves payroll results.' using errcode = '42501';
  end if;
  if p_organisation_id is null or p_run_id is null or p_actor is null then
    raise exception 'Name the company, the run and who recalculated it.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.packs && array['owner', 'hr']::public.membership_role[]
  ) then
    raise exception 'Only an owner or HR can recalculate payroll.' using errcode = '42501';
  end if;
  if p_inputs_sha256 is null or p_inputs_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The inputs hash isn''t a SHA-256.' using errcode = 'MLPR6';
  end if;
  if p_results is null or jsonb_typeof(p_results) <> 'object'
    or jsonb_typeof(p_results -> 'payslips') <> 'array'
    or jsonb_typeof(p_results -> 'anomalies') <> 'array'
    or jsonb_typeof(p_results -> 'totals') <> 'object'
    or jsonb_typeof(p_results -> 'itf_applies') <> 'boolean' then
    raise exception 'The results aren''t in the expected shape.' using errcode = 'MLPR6';
  end if;
  if jsonb_array_length(p_results -> 'payslips') > 5000
    or jsonb_array_length(p_results -> 'anomalies') > 20000 then
    raise exception 'The results are too large.' using errcode = 'MLPR6';
  end if;

  v_run := private.payroll_lock_run(p_organisation_id, p_run_id);
  if v_run.status <> 'draft' then
    raise exception 'Only a draft run is recalculated.' using errcode = 'MLPRD';
  end if;
  perform set_config('metalira.audit_channel', 'web', true);
  -- Slice 5.10 (money review round 2, L3): one run at a time per corrected payslip, in uuid
  -- order, so two runs saving clawbacks of the same payslip can't both use the same room.
  for v_corrected in
    select distinct a.corrects_payslip_id from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and a.kind = 'deduction' and a.corrects_payslip_id is not null
    order by a.corrects_payslip_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('payroll_clawback:' || v_corrected::text, 0));
  end loop;

  v_before := jsonb_build_object(
    'gross_kobo', v_run.gross_kobo::text, 'net_kobo', v_run.net_kobo::text,
    'worker_count', v_run.worker_count, 'inputs_sha256', v_run.inputs_sha256
  );

  -- Acknowledged warnings, to carry over to identical anomalies.
  select coalesce(jsonb_agg(jsonb_build_object(
    'worker_id', a.worker_id, 'code', a.code, 'detail', a.detail,
    'by', a.acknowledged_by, 'at', a.acknowledged_at
  )), '[]'::jsonb) into v_old_acks
  from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id
    and a.acknowledged_at is not null;

  delete from public.payroll_anomalies a
  where a.organisation_id = p_organisation_id and a.run_id = p_run_id;
  -- PS.1: the draft's sources and lines first, all at once; left to the payslips they go person by person.
  delete from public.payslip_sources s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;
  delete from public.payslip_lines l
  where l.organisation_id = p_organisation_id and l.run_id = p_run_id;
  delete from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;

  -- PS.1: worked out as sets, one statement for everyone's payslips, one for their lines, one for their
  -- sources, instead of one for each row. The checks are the ones made before, row by row; anything wrong
  -- still refuses the whole save.
  if exists (
    select 1 from jsonb_array_elements(p_results -> 'payslips') e
    where jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'lines') is distinct from 'array'
      or jsonb_typeof(e -> 'days') is distinct from 'object'
      or jsonb_typeof(e -> 'pay_rate_ids') is distinct from 'array'
  ) then
    raise exception 'A payslip isn''t in the expected shape.' using errcode = 'MLPR6';
  end if;
  select coalesce(jsonb_agg(e - 'trace' order by n), '[]'::jsonb) into v_slips
  from jsonb_array_elements(p_results -> 'payslips') with ordinality as p(e, n);
  begin
    if exists (
      select 1 from jsonb_array_elements(v_slips) e
      where not exists (
        select 1 from public.workers w
        where w.organisation_id = p_organisation_id and w.id = (e ->> 'worker_id')::uuid
      )
    ) then
      raise exception 'A payslip names a worker outside the company.' using errcode = 'MLPR6';
    end if;
  exception when invalid_text_representation then
    raise exception 'A payslip names no worker.' using errcode = 'MLPR6';
  end;
  begin
    if exists (
      select 1
      from jsonb_array_elements(v_slips) e
      cross join lateral jsonb_array_elements_text(e -> 'pay_rate_ids') x
      where not exists (
        select 1 from public.pay_rates r
        where r.organisation_id = p_organisation_id and r.worker_id = (e ->> 'worker_id')::uuid
          and r.id = x::uuid
      )
    ) then
      raise exception 'A payslip names a pay rate that isn''t this worker''s.' using errcode = 'MLPR6';
    end if;
  exception when invalid_text_representation then
    raise exception 'A payslip names a pay rate that isn''t an id.' using errcode = 'MLPR6';
  end;

  begin
    insert into public.payslips (
      organisation_id, run_id, worker_id, gross_kobo, paye_kobo, pension_employee_kobo,
      pension_employer_kobo, nhf_kobo, other_deductions_kobo, net_kobo, carried_forward_kobo,
      nsitf_kobo, itf_kobo, employer_cost_kobo, rule_set_id, pay_rate_ids, employment_type,
      tax_state, pfa_name, cycle_days, rostered_days, employed_rostered_days,
      leave_deducted_days, trace, trace_version
    )
    select
      p_organisation_id, p_run_id, (e ->> 'worker_id')::uuid,
      private.payroll_kobo(e -> 'gross_kobo', false, 'gross pay'),
      private.payroll_kobo(e -> 'paye_kobo', false, 'PAYE'),
      private.payroll_kobo(e -> 'pension_employee_kobo', false, 'employee pension'),
      private.payroll_kobo(e -> 'pension_employer_kobo', false, 'employer pension'),
      private.payroll_kobo(e -> 'nhf_kobo', false, 'NHF'),
      private.payroll_kobo(e -> 'other_deductions_kobo', false, 'other deductions'),
      private.payroll_kobo(e -> 'net_kobo', false, 'net pay'),
      private.payroll_kobo(e -> 'carried_forward_kobo', false, 'the carried deduction'),
      private.payroll_kobo(e -> 'nsitf_kobo', false, 'NSITF'),
      private.payroll_kobo(e -> 'itf_kobo', false, 'ITF'),
      private.payroll_kobo(e -> 'employer_cost_kobo', false, 'employer cost'),
      v_run.rule_set_id,
      (select coalesce(array_agg(x::uuid), '{}') from jsonb_array_elements_text(e -> 'pay_rate_ids') x),
      e ->> 'employment_type',
      nullif(btrim(e ->> 'tax_state'), ''),
      nullif(btrim(e ->> 'pfa_name'), ''),
      (e -> 'days' ->> 'cycle')::integer,
      (e -> 'days' ->> 'rostered')::integer,
      (e -> 'days' ->> 'employed_rostered')::integer,
      (e -> 'days' ->> 'leave_deducted')::integer,
      e -> 'trace',
      (e -> 'trace' ->> 'trace_version')::integer
    from jsonb_array_elements(p_results -> 'payslips') e;
  exception
    when unique_violation then
      raise exception 'A worker has two payslips in the results.' using errcode = 'MLPR6';
    when check_violation or not_null_violation or invalid_text_representation
      or numeric_value_out_of_range or foreign_key_violation then
      raise exception 'A payslip breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
  end;
  get diagnostics v_slip_count = row_count;
  -- The table's own rules hold these too; said in their own words.
  if exists (
    select 1 from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      and (s.net_kobo <> s.gross_kobo - s.paye_kobo - s.pension_employee_kobo - s.nhf_kobo
          - s.other_deductions_kobo
        or s.employer_cost_kobo <> s.gross_kobo + s.pension_employer_kobo + s.nsitf_kobo + s.itf_kobo)
  ) then
    raise exception 'A payslip''s net pay or employer cost doesn''t add up.' using errcode = 'MLPR6';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(v_slips) e
    cross join lateral jsonb_array_elements(e -> 'lines') l
    where jsonb_typeof(l -> 'pensionable') is distinct from 'boolean'
      or jsonb_typeof(l -> 'taxable') is distinct from 'boolean'
      or jsonb_typeof(l -> 'sources') is distinct from 'array'
  ) then
    raise exception 'A payslip line isn''t in the expected shape.' using errcode = 'MLPR6';
  end if;
  begin
    -- Slice 5.9a: an earning line's regular flag (NSITF's base), as the engine decided it; a pre-tax
    -- clawback is negative, as a leave deduction.
    insert into public.payslip_lines (
      organisation_id, payslip_id, run_id, position, code, kind, label, amount_kobo,
      pensionable, taxable, regular
    )
    select
      p_organisation_id,
      (
        select s.id from public.payslips s
        where s.run_id = p_run_id and s.worker_id = (p.slip ->> 'worker_id')::uuid
      ),
      p_run_id, l.n, l.e ->> 'code', l.e ->> 'kind', l.e ->> 'label',
      private.payroll_kobo(
        l.e -> 'amount_kobo', coalesce(l.e ->> 'code' in ('leave_deduction', 'clawback'), false),
        'a line''s amount'
      ),
      (l.e ->> 'pensionable')::boolean, (l.e ->> 'taxable')::boolean,
      case when l.e ->> 'kind' = 'earning' and jsonb_typeof(l.e -> 'regular') = 'boolean'
        then (l.e ->> 'regular')::boolean end
    from jsonb_array_elements(v_slips) as p(slip)
    cross join lateral jsonb_array_elements(p.slip -> 'lines') with ordinality as l(e, n);
  exception
    when check_violation or not_null_violation then
      raise exception 'A payslip line breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
  end;

  -- Slice 5.9a: a clawback line pays exactly one adjustment too.
  if exists (
    select 1
    from jsonb_array_elements(v_slips) e
    cross join lateral jsonb_array_elements(e -> 'lines') l
    where l ->> 'code' in ('adjustment_earning', 'deduction', 'clawback')
      and not (jsonb_array_length(l -> 'sources') = 1
        and coalesce(l -> 'sources' -> 0 ->> 'kind' = 'adjustment', false))
  ) then
    raise exception 'An adjustment line pays exactly one adjustment.' using errcode = 'MLPR6';
  end if;
  -- Slice 5.7c: a leave refund line pays exactly one refund, and only refund lines pay one.
  if exists (
    select 1
    from jsonb_array_elements(v_slips) e
    cross join lateral jsonb_array_elements(e -> 'lines') l
    where l ->> 'code' = 'leave_refund'
      and not (jsonb_array_length(l -> 'sources') = 1
        and coalesce(l -> 'sources' -> 0 ->> 'kind' = 'leave_refund', false))
  ) then
    raise exception 'A leave refund line pays exactly one refund.' using errcode = 'MLPR6';
  end if;
  begin
    select array_agg(x) into v_sources from private.payroll_result_sources(v_slips) x;
    if exists (
      select 1 from unnest(v_sources) x
      where x.source_kind = 'leave_refund' and x.code <> 'leave_refund'
    ) then
      raise exception 'Only a leave refund line pays a refund.' using errcode = 'MLPR6';
    end if;
    if exists (
      select 1 from unnest(v_sources) x
      where x.source_id is null or x.from_date is null or x.to_date is null or x.to_date < x.from_date
    ) then
      raise exception 'A payslip source isn''t in the expected shape.' using errcode = 'MLPR6';
    end if;
  exception
    when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
      raise exception 'A payslip source isn''t in the expected shape.' using errcode = 'MLPR6';
  end;
  select x.source_kind into v_src_kind
  from unnest(v_sources) x
  where not coalesce(case x.source_kind
      when 'timesheet_line' then x.from_date = x.to_date and exists (
        select 1 from public.timesheet_lines l
        where l.organisation_id = p_organisation_id and l.id = x.source_id
          and l.worker_id = x.worker_id and l.status = 'approved' and l.work_date = x.from_date
      )
      when 'leave_request' then exists (
        select 1 from public.leave_requests q
        where q.organisation_id = p_organisation_id and q.id = x.source_id
          and q.worker_id = x.worker_id and q.status = 'approved'
          and q.start_date <= x.from_date and q.end_date >= x.to_date
      )
      when 'pay_rate' then exists (
        select 1 from public.pay_rates r
        where r.organisation_id = p_organisation_id and r.id = x.source_id
          and r.worker_id = x.worker_id
          and r.effective_from <= x.from_date and (r.effective_to is null or r.effective_to >= x.to_date)
      )
      when 'adjustment' then exists (
        select 1 from public.payroll_adjustments a
        where a.organisation_id = p_organisation_id and a.id = x.source_id
          and a.run_id = p_run_id and a.worker_id = x.worker_id
      ) and x.from_date = v_run.period_start and x.to_date = v_run.period_end
      -- Slice 5.7c: leave cancelled after a posted payslip deducted these days; the refund
      -- names the deduction's exact days.
      when 'leave_refund' then exists (
        select 1 from public.leave_requests q
        where q.organisation_id = p_organisation_id and q.id = x.source_id
          and q.worker_id = x.worker_id and q.status = 'cancelled'
      ) and exists (
        select 1
        from public.payslip_sources o
        join public.payroll_runs orun
          on orun.organisation_id = o.organisation_id and orun.id = o.run_id
        where o.organisation_id = p_organisation_id and o.source_kind = 'leave_request'
          and o.source_id = x.source_id and o.worker_id = x.worker_id and o.stands
          and o.run_id <> p_run_id and orun.status in ('approved', 'released')
          and orun.kind = 'regular'
          and o.from_date = x.from_date and o.to_date = x.to_date
      )
      -- Slice L2.19 (review H1): a rotation's unapproved day off, deducted once: one day of
      -- the worker's own rotation version, on a leave deduction line only.
      -- Review L-c: a day of the run's own period, on a regular, final-pay or missed-worker
      -- run (a correction or one-off run never deducts one).
      when 'rotation_day' then x.code = 'leave_deduction' and x.from_date = x.to_date
        and x.from_date between v_run.period_start and v_run.period_end
        and (v_run.kind = 'regular'
          or (v_run.kind = 'off_cycle' and v_run.off_cycle_reason in ('final_pay', 'missed_worker')))
        and exists (
        select 1 from public.worker_rotations w
        where w.organisation_id = p_organisation_id and w.id = x.source_id
          and w.worker_id = x.worker_id and w.effective_from <= x.from_date
          and (w.effective_to is null or w.effective_to >= x.to_date)
      )
      else false
    end, false)
  limit 1;
  if found then
    raise exception 'A payslip pays a source that isn''t this worker''s to pay (%).', v_src_kind
      using errcode = 'MLPR6';
  end if;

  -- Items added to the run, in the order they were added up before: a clawback's room counts this run's
  -- earlier ones.
  for v_worker, v_code, v_src_id, v_amount, v_line in
    select x.worker_id, x.code, x.source_id,
      private.payroll_kobo(x.line -> 'amount_kobo', x.code in ('leave_deduction', 'clawback'), 'a line''s amount'),
      x.line
    from unnest(v_sources) x
    where x.source_kind = 'adjustment'
    order by x.slip, x.position
  loop
    select a.* into v_adj from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.id = v_src_id;
    if not (
      (v_code = 'adjustment_earning' and v_adj.kind = 'earning' and v_amount = v_adj.amount_kobo
        -- Slice 5.10 (L4): regular pay only when HR marked the allowance regular.
        and coalesce((v_line ->> 'regular')::boolean, false) = v_adj.regular)
      or (v_code = 'deduction' and v_adj.kind = 'deduction' and v_amount <= v_adj.amount_kobo)
      -- Slice 5.9a: a deduction correcting an earning of a payslip in the same tax year as
      -- this run, recovered before tax up to what that payslip's taxable earnings paid (the
      -- rest carried after tax: money review M2, M6; security review L1), with the
      -- correction's pensionable flag (add_payroll_correction checks it against the
      -- corrected payslip's pensionable pay).
      or (v_code = 'clawback' and v_adj.kind = 'deduction'
        and v_adj.corrects_payslip_id is not null
        and v_amount <= 0
        and -v_amount <= least(v_adj.amount_kobo, greatest(coalesce((
          select sum(cl.amount_kobo)
          from public.payslip_lines cl
          where cl.organisation_id = p_organisation_id
            and cl.payslip_id = v_adj.corrects_payslip_id
            and cl.kind = 'earning' and cl.taxable
        ), 0)
          -- Slice 5.10 (money review round 2, L3): less what earlier corrections of the
          -- same payslip clawed back before tax on other runs whose payslips stand.
          - private.payroll_clawed_back_kobo(
            p_organisation_id, v_adj.corrects_payslip_id, p_run_id
          )
          -- and less this run's earlier clawbacks of it.
          - coalesce((v_clawed ->> v_adj.corrects_payslip_id::text)::bigint, 0), 0))
        and exists (
          select 1
          from public.payslips cs
          join public.payroll_runs cr
            on cr.organisation_id = cs.organisation_id and cr.id = cs.run_id
          where cs.organisation_id = p_organisation_id and cs.id = v_adj.corrects_payslip_id
            and extract(year from cr.pay_date) = extract(year from v_run.pay_date)
        )
        and (v_line ->> 'pensionable')::boolean = v_adj.pensionable
        and (v_line ->> 'taxable')::boolean)
    ) then
      raise exception 'A payslip line doesn''t pay its adjustment''s amount.' using errcode = 'MLPR6';
    end if;
    if v_code = 'clawback' then
      v_clawed := jsonb_set(
        v_clawed, array[v_adj.corrects_payslip_id::text],
        to_jsonb(coalesce((v_clawed ->> v_adj.corrects_payslip_id::text)::bigint, 0) - v_amount)
      );
    end if;
  end loop;
  if exists (
    select 1 from unnest(v_sources) x
    where x.source_kind = 'adjustment'
    group by x.slip, x.source_id, x.from_date, x.to_date
    having count(*) > 1
  ) then
    raise exception 'An adjustment is paid on two lines.' using errcode = 'MLPR6';
  end if;

  -- Slice 5.7c: a refund is exactly what the deduction took, never more. (Money review H1: a source is
  -- keyed by kind, id and days, so one leave request can back this period's leave and an earlier period's
  -- arrears on one payslip.)
  for v_worker, v_slip_id, v_src in
    select x.worker_id, (
        select s.id from public.payslips s where s.run_id = p_run_id and s.worker_id = x.worker_id
      ),
      jsonb_build_object(
        'id', x.source_id, 'from', x.from_date, 'to', x.to_date,
        'positions', jsonb_agg(x.position order by x.position)
      )
    from unnest(v_sources) x
    where x.source_kind = 'leave_refund'
    group by x.worker_id, x.source_id, x.from_date, x.to_date
  loop
    -- Line by line (money review L3): the refund's lines, in order, pay back the posted lines
    -- in order; a leave deduction's earning line with its own taxable and pensionable flags, an
    -- after-tax leave arrears line outside tax and pension.
    with mine as (
      select l.amount_kobo, l.taxable, l.pensionable,
        row_number() over (order by l.position) as n
      from public.payslip_lines l
      where l.organisation_id = p_organisation_id and l.payslip_id = v_slip_id
        and l.position in (select x::integer from jsonb_array_elements_text(v_src -> 'positions') x)
    ),
    -- Slice 5.9a: a pre-tax leave deduction cut to fit (money review M2) carried its rest after
    -- tax; its refund pays that rest back after tax, after the pre-tax lines, so the worker
    -- nets ₦0 for the cancelled days (5.7c's case D under NTA 2025 v2).
    posted as (
      select ol.*
      from public.payslip_sources o
      join public.payroll_runs orun
        on orun.organisation_id = o.organisation_id and orun.id = o.run_id
      join public.payslip_lines ol
        on ol.organisation_id = o.organisation_id and ol.payslip_id = o.payslip_id
          and ol.position = any (o.line_positions)
          and ol.code in ('leave_deduction', 'leave_arrears')
      where o.organisation_id = p_organisation_id and o.source_kind = 'leave_request'
        and o.source_id = (v_src ->> 'id')::uuid and o.worker_id = v_worker and o.stands
        and o.run_id <> p_run_id and orun.status in ('approved', 'released')
        and orun.kind = 'regular'
        and o.from_date = (v_src ->> 'from')::date and o.to_date = (v_src ->> 'to')::date
    ),
    expected as (
      select 0 as grp, p.position,
        case
          when p.code = 'leave_arrears'
            then coalesce(
              private.leave_arrears_wanted(p.organisation_id, p.payslip_id, p.label),
              p.amount_kobo
            )
          else -p.amount_kobo
        end as amount_kobo,
        case when p.code = 'leave_arrears' then false else p.taxable end as taxable,
        case when p.code = 'leave_arrears' then false else p.pensionable end as pensionable
      from posted p
      union all
      select 1 as grp, p.position,
        private.recovery_carried_kobo(p.organisation_id, p.payslip_id, p.label),
        false, false
      from posted p
      where p.code = 'leave_deduction'
    ),
    theirs as (
      select e.amount_kobo, e.taxable, e.pensionable,
        row_number() over (order by e.grp, e.position) as n
      from expected e
      where e.amount_kobo > 0
    )
    -- One statement: the CTEs above are visible to it alone.
    select coalesce((select sum(amount_kobo) from mine), 0),
           coalesce((select sum(amount_kobo) from theirs), 0),
           exists (
             select 1 from mine m full join theirs t on t.n = m.n
             where m.n is null or t.n is null
               or m.amount_kobo <> t.amount_kobo
               or m.taxable <> t.taxable or m.pensionable <> t.pensionable
           )
    into v_refund, v_owed, v_mismatch;
    if v_refund <= 0 or v_refund <> v_owed or v_mismatch then
      raise exception 'A leave refund isn''t what the leave deduction took.' using errcode = 'MLPR6';
    end if;
  end loop;

  -- One row per source per payslip, naming every line it backs.
  begin
    insert into public.payslip_sources (
      organisation_id, payslip_id, run_id, worker_id, source_kind, source_id, from_date,
      to_date, off_day, line_positions
    )
    select p_organisation_id, (
        select s.id from public.payslips s where s.run_id = p_run_id and s.worker_id = x.worker_id
      ),
      p_run_id, x.worker_id, x.source_kind, x.source_id, x.from_date, x.to_date,
      bool_or(x.off_day), array_agg(x.position order by x.position)
    from unnest(v_sources) x
    group by x.worker_id, x.source_kind, x.source_id, x.from_date, x.to_date;
  exception
    when exclusion_violation then
      raise exception 'A source in these results is already paid by another payslip.'
        using errcode = 'MLPRC';
    when check_violation then
      raise exception 'A payslip source breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
  end;

  if exists (
    select 1
    from public.payslips s
    cross join lateral (
      select
        coalesce(sum(l.amount_kobo) filter (where l.kind = 'earning'), 0) as earn,
        coalesce(sum(l.amount_kobo) filter (where l.code = 'paye'), 0) as paye,
        coalesce(sum(l.amount_kobo) filter (where l.code = 'pension_employee'), 0) as pee,
        coalesce(sum(l.amount_kobo) filter (where l.code = 'nhf'), 0) as nhf,
        coalesce(sum(l.amount_kobo) filter (where l.kind = 'deduction'), 0) as ded,
        coalesce(sum(l.amount_kobo) filter (where l.code = 'pension_employer'), 0) as per,
        coalesce(sum(l.amount_kobo) filter (where l.code = 'nsitf'), 0) as nsitf,
        coalesce(sum(l.amount_kobo) filter (where l.code = 'itf'), 0) as itf
      from public.payslip_lines l
      where l.payslip_id = s.id
    ) t
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      and (t.earn, t.paye, t.pee, t.nhf, t.ded, t.per, t.nsitf, t.itf) is distinct from (
        s.gross_kobo, s.paye_kobo, s.pension_employee_kobo, s.nhf_kobo, s.other_deductions_kobo,
        s.pension_employer_kobo, s.nsitf_kobo, s.itf_kobo
      )
  ) then
    raise exception 'A payslip''s lines don''t add up to its totals.' using errcode = 'MLPR6';
  end if;

  select
    coalesce(sum(s.gross_kobo), 0) as gross, coalesce(sum(s.paye_kobo), 0) as paye,
    coalesce(sum(s.pension_employee_kobo), 0) as pee, coalesce(sum(s.pension_employer_kobo), 0) as per,
    coalesce(sum(s.nhf_kobo), 0) as nhf, coalesce(sum(s.other_deductions_kobo), 0) as other,
    coalesce(sum(s.net_kobo), 0) as net, coalesce(sum(s.nsitf_kobo), 0) as nsitf,
    coalesce(sum(s.itf_kobo), 0) as itf, coalesce(sum(s.employer_cost_kobo), 0) as cost,
    coalesce(sum(s.carried_forward_kobo), 0) as carried, count(*)::integer as n
  into v_totals
  from public.payslips s
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id;

  v_amounts := p_results -> 'totals';
  if private.payroll_kobo(v_amounts -> 'gross_kobo', false, 'total gross') <> v_totals.gross
    or private.payroll_kobo(v_amounts -> 'paye_kobo', false, 'total PAYE') <> v_totals.paye
    or private.payroll_kobo(v_amounts -> 'pension_employee_kobo', false, 'total employee pension') <> v_totals.pee
    or private.payroll_kobo(v_amounts -> 'pension_employer_kobo', false, 'total employer pension') <> v_totals.per
    or private.payroll_kobo(v_amounts -> 'nhf_kobo', false, 'total NHF') <> v_totals.nhf
    or private.payroll_kobo(v_amounts -> 'other_deductions_kobo', false, 'total other deductions') <> v_totals.other
    or private.payroll_kobo(v_amounts -> 'net_kobo', false, 'total net') <> v_totals.net
    or private.payroll_kobo(v_amounts -> 'nsitf_kobo', false, 'total NSITF') <> v_totals.nsitf
    or private.payroll_kobo(v_amounts -> 'itf_kobo', false, 'total ITF') <> v_totals.itf
    or private.payroll_kobo(v_amounts -> 'employer_cost_kobo', false, 'total employer cost') <> v_totals.cost
    or private.payroll_kobo(v_amounts -> 'carried_forward_kobo', false, 'total carried') <> v_totals.carried
    or (v_amounts ->> 'worker_count') is distinct from v_totals.n::text then
    raise exception 'The run''s totals don''t reconcile with its payslips.' using errcode = 'MLPR6';
  end if;

  if exists (
    select 1
    from (
      select distinct e ->> 'code' as code from jsonb_array_elements(p_results -> 'anomalies') e
    ) c
    where private.payroll_anomaly_severity(c.code) is null
  ) then
    raise exception 'An anomaly has a code payroll doesn''t know.' using errcode = 'MLPR6';
  end if;
  begin
    -- A warning acknowledged before, word for word the same, stays acknowledged.
    insert into public.payroll_anomalies (
      organisation_id, run_id, worker_id, code, severity, detail, acknowledged_by, acknowledged_at
    )
    select p_organisation_id, p_run_id, n.worker_id, n.code, n.severity, n.detail,
      case when n.severity = 'warning' then a.by end, case when n.severity = 'warning' then a.at end
    from (
      select x.n, x.e ->> 'code' as code,
        case when jsonb_typeof(x.e -> 'worker_id') = 'string' then (x.e ->> 'worker_id')::uuid end
          as worker_id,
        private.payroll_anomaly_severity(x.e ->> 'code') as severity,
        coalesce(x.e -> 'detail', '{}'::jsonb) as detail
      from jsonb_array_elements(p_results -> 'anomalies') with ordinality x(e, n)
    ) n
    left join (
      select distinct on (o ->> 'worker_id', o ->> 'code', o -> 'detail')
        coalesce(o ->> 'worker_id', '') as worker_id, o ->> 'code' as code, o -> 'detail' as detail,
        (o ->> 'by')::uuid as by, (o ->> 'at')::timestamptz as at
      from jsonb_array_elements(v_old_acks) o
      order by o ->> 'worker_id', o ->> 'code', o -> 'detail'
    ) a on a.worker_id = coalesce(n.worker_id::text, '') and a.code = n.code and a.detail = n.detail
    order by n.n;
  exception
    when invalid_text_representation then
      raise exception 'An anomaly names no worker.' using errcode = 'MLPR6';
    when check_violation or not_null_violation or foreign_key_violation then
      raise exception 'An anomaly breaks a payroll rule (%).', sqlerrm using errcode = 'MLPR6';
  end;
  get diagnostics v_anomaly_count = row_count;

  -- Every adjustment of the run is paid on its worker's payslip, unless the engine refused that
  -- worker (no payslip and a blocking anomaly naming them): the run can't be submitted then.
  if exists (
    select 1 from public.payroll_adjustments a
    where a.organisation_id = p_organisation_id and a.run_id = p_run_id
      and not exists (
        select 1 from public.payslip_sources s
        where s.organisation_id = p_organisation_id and s.run_id = p_run_id
          and s.source_kind = 'adjustment' and s.source_id = a.id and s.worker_id = a.worker_id
      )
      and not (
        not exists (
          select 1 from public.payslips p
          where p.organisation_id = p_organisation_id and p.run_id = p_run_id
            and p.worker_id = a.worker_id
        )
        and exists (
          select 1 from public.payroll_anomalies x
          where x.organisation_id = p_organisation_id and x.run_id = p_run_id
            and x.worker_id = a.worker_id and x.severity = 'blocking'
        )
      )
  ) then
    raise exception 'An adjustment of this run isn''t on its worker''s payslip.' using errcode = 'MLPR6';
  end if;

  update public.payroll_runs r
  set gross_kobo = v_totals.gross, paye_kobo = v_totals.paye,
      pension_employee_kobo = v_totals.pee, pension_employer_kobo = v_totals.per,
      nhf_kobo = v_totals.nhf, other_deductions_kobo = v_totals.other, net_kobo = v_totals.net,
      nsitf_kobo = v_totals.nsitf, itf_kobo = v_totals.itf, employer_cost_kobo = v_totals.cost,
      carried_forward_kobo = v_totals.carried, worker_count = v_totals.n,
      itf_applies = (p_results ->> 'itf_applies')::boolean,
      inputs_sha256 = p_inputs_sha256,
      needs_recalculation = false,
      calculated_at = now(),
      calculated_by = p_actor
  where r.id = p_run_id;

  v_text := 'payroll.results_saved';
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, v_text, 'payroll_runs', p_run_id, v_before,
    jsonb_build_object(
      'gross_kobo', v_totals.gross::text, 'net_kobo', v_totals.net::text,
      'paye_kobo', v_totals.paye::text, 'employer_cost_kobo', v_totals.cost::text,
      'worker_count', v_totals.n, 'anomalies', v_anomaly_count,
      'inputs_sha256', p_inputs_sha256
    )
  );

  return jsonb_build_object(
    'payslips', v_slip_count,
    'anomalies', v_anomaly_count,
    'gross_kobo', v_totals.gross::text,
    'net_kobo', v_totals.net::text
  );
end;
$function$;

-- ---------------------------------------------------------------------------------------------
-- 5. A run's own days, looked up one by one
-- ---------------------------------------------------------------------------------------------
-- Approving locks each day, rate and leave request the run pays, and looks at each again. On tables whose
-- statistics are behind (just after a month's days are written), the database matched them by company, every day
-- with every paid day, and passed the 8-second limit at 1,100 people. Now each is found by its own id: "is not
-- distinct from" on the company can't lead the search, and neither side is ever null, so it means "=".
do $do$
declare
  f constant regprocedure := 'private.approve_payroll_run(uuid,uuid)'::regprocedure;
begin
  perform private.patch_once(f, 'on s.organisation_id = r.organisation_id and s.source_id = r.id',
    'on s.organisation_id is not distinct from r.organisation_id and s.source_id = r.id -- PS.1');
  perform private.patch_once(f, 'on s.organisation_id = l.organisation_id and s.source_id = l.id',
    'on s.organisation_id is not distinct from l.organisation_id and s.source_id = l.id -- PS.1');
  perform private.patch_once(f, 'on s.organisation_id = q.organisation_id and s.source_id = q.id',
    'on s.organisation_id is not distinct from q.organisation_id and s.source_id = q.id -- PS.1');
  -- Days decided, and shifts added or taken off, since the run was read: each person's own, not the company's.
  perform private.patch_once(f, 'on l.organisation_id = d.organisation_id and l.id = d.line_id
    where d.organisation_id = p_organisation_id',
    'on l.organisation_id is not distinct from d.organisation_id and l.id = d.line_id -- PS.1
    where d.organisation_id is not distinct from p_organisation_id');
  perform private.patch_once(f, 'from public.shift_assignments a
    where a.organisation_id = p_organisation_id',
    'from public.shift_assignments a -- PS.1
    where a.organisation_id is not distinct from p_organisation_id');
  -- Each payslip's explanation is opened once, not for each thing compared with it.
  perform private.patch_once(f, 'with mine as (', 'with mine as materialized ( -- PS.1');
  perform private.patch_once(f, 'on s.source_kind = ''timesheet_line'' and l.organisation_id = s.organisation_id',
    'on s.source_kind = ''timesheet_line'' and l.organisation_id is not distinct from s.organisation_id -- PS.1');
  perform private.patch_once(f, 'on s.source_kind = ''leave_request'' and q.organisation_id = s.organisation_id',
    'on s.source_kind = ''leave_request'' and q.organisation_id is not distinct from s.organisation_id -- PS.1');
  perform private.patch_once(f, 'on s.source_kind = ''pay_rate'' and r.organisation_id = s.organisation_id',
    'on s.source_kind = ''pay_rate'' and r.organisation_id is not distinct from s.organisation_id -- PS.1');
end;
$do$;

-- Only the server calls this, and it saves everybody or nobody, so stopping it at 8 seconds would leave a large
-- company with no way to pay. The API takes a function's own limit for the request.
alter function public.save_payroll_results(uuid, uuid, uuid, jsonb, text) set statement_timeout = '20s';

-- Working a run out again takes its old payslips away, and the database looks for lines and sources left on each
-- one. Without these it could look through the whole company's, every month so far, for each payslip.
create index payslip_lines_payslip_idx on public.payslip_lines (organisation_id, payslip_id);
create index payslip_sources_payslip_idx on public.payslip_sources (organisation_id, payslip_id);

drop function private.patch_once(regprocedure, text, text);
