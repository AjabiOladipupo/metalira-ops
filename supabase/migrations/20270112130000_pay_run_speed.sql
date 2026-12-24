-- Slice 14.1: a pay run that finishes, whatever the company's size or history.
-- (docs/PHASE_5.md "Pay run speed (14.1)".) What is read, saved and shown is the same as before; only how is new.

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
create function private.payroll_arrears_json(
  p_organisation_id uuid, p_worker_ids uuid[], p_from date, p_start date, p_run_id uuid, p_start_day integer
)
returns table (worker_id uuid, arrears jsonb)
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
      select x.worker_id, x.work_date from shift_days x
      union
      select x.worker_id, x.work_date from off_days x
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
  )
  from owed o
  left join week_shifts s on s.worker_id = o.worker_id and s.week = o.week
  left join week_offs f on f.worker_id = o.worker_id and f.week = o.week
  group by o.worker_id
$$;

revoke all on function
  private.payroll_arrears_json(uuid, uuid[], date, date, uuid, integer)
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
  v_owed uuid[] := '{}'; -- 14.1
  v_arrears jsonb; -- 14.1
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
      -- 14.1: somebody not employed in the cycle who is still owed a day, looked up for all of them at once.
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

  -- 14.1: approved days of posted cycles nobody has paid, with their week's shift days.
  select coalesce(jsonb_object_agg(a.worker_id, a.arrears), '{}'::jsonb) into v_arrears
  from private.payroll_arrears_json(
    p_organisation_id, v_workers, v_arrears_from, v_start, p_run_id, v_org.pay_cycle_start_day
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
              -- planned again each time (14.1).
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
          -- 14.1: worked out for everyone at once (private.payroll_arrears_json).
          'arrears', coalesce(v_arrears -> w.id::text, '[]'::jsonb),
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
          'arrears_shifts', coalesce((
            select jsonb_agg(
              jsonb_build_object('date', a.shift_date, 'on_leave', a.status = 'removed')
              order by a.shift_date, a.id
            )
            from public.shift_assignments a
            where a.organisation_id is not distinct from p_organisation_id and a.worker_id = w.id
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
      select p.part, p_after || jsonb_build_object(
        v_key, jsonb_agg(p.value order by p.n), 'part', p.part, 'parts', v_parts
      ) as row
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
