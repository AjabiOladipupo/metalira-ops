-- Test oracle only (tests/rls/helpers/pay-run-read.ts): private.payroll_run_inputs as it was before slice PS.1
-- (20270112145000_pay_run_speed.sql), word for word, under another name. Never change it with the read.
CREATE OR REPLACE FUNCTION private.payroll_run_inputs_old(p_organisation_id uuid, p_period_start date, p_worker_ids uuid[], p_run_id uuid)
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

  -- 12.9: empty for a company where everyone clocks in, so its runs keep their inputs (and hash).
  v_attendance := private.payroll_attendance_extras(
    p_organisation_id, v_workers, v_arrears_from, v_end
  );
  -- 12.7: empty unless one of the company's own premises follows its rota, so every other run
  -- keeps its inputs (and hash).
  v_rota := private.office_rota_json(p_organisation_id, v_workers, v_arrears_from, v_end);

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
                    and not private.on_usual_office_day(p_organisation_id, w.id, l2.work_date)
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
                    and not private.on_usual_office_day(p_organisation_id, w.id, l2.work_date)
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
                    and not private.on_usual_office_day(p_organisation_id, w.id, s.from_date)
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
