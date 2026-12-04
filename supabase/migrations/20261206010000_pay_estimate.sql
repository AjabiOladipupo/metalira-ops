-- Slice PE.1: the worker's own pay estimate, "Pay so far this cycle" (owner, 4 Dec 2026;
-- docs/LIRA.md "Worker pay estimate" and "What PE.1 built").
--
-- One read for the signed-in worker: `public.my_pay_estimate_inputs(p_organisation_id)`. It
-- gathers exactly what the payroll run reads for one worker (the run's own definer reads, for the
-- caller's own worker record only, for the cycle holding today in the company's time zone), plus
-- the days still waiting for approval, the company's payroll rules and the worker's own standing
-- payslips of the tax year. The server (`src/server/payroll/pay-estimate.ts`) runs the payroll
-- engine on it; nothing here works out pay.
--
-- How the run's reads are reused. `private.payroll_run_inputs`, `private.payroll_rotation_days`,
-- `private.payroll_leave_corrections` and `private.payroll_tax_context` each start with
-- `private.require_payroll_reader` (owner, HR, finance, or the secret key). Rather than copy those
-- reads (and let a copy drift from the run), this migration lets the gate pass while, and only
-- while, `private.my_pay_estimate_inputs` runs: it sets a transaction-local setting naming the
-- signed-in user and the company, calls the four reads with the caller's own worker id and nothing
-- else, then clears it. The gate checks the setting against `private.session_uid()` and the
-- company asked about. PostgREST never lets a client set an arbitrary setting, so only this
-- function can; it is cleared before the function returns (and rolled back with any error).
--
-- What a worker gets back is their own data only: their pay rates, timesheet days, leave, shifts,
-- statutory flags (whether a TIN or RSA PIN is on file, never the numbers), their own payslips'
-- totals, and the company's payroll rules and calendar. The company's headcount and ITF turnover
-- are replaced by one yes or no (pension applies), so no company figure reaches the phone.
-- No writes, so no audit row (CLAUDE.md: pure reads).

-- ---------------------------------------------------------------------------
-- 1. The gate: as its last definition (20261205100000_custom_role_areas.sql), plus the worker's
--    own estimate in progress.
-- ---------------------------------------------------------------------------

create or replace function private.require_payroll_reader(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if coalesce(auth.role(), '') = 'service_role' and auth.uid() is null then
    return;
  end if;
  -- Slice PE.1: only `private.my_pay_estimate_inputs` sets this, around the run's own reads for
  -- the caller's own worker record; it names the signed-in user and the company.
  if p_organisation_id is not null and private.session_uid() is not null
    and coalesce(current_setting('metalira.own_pay_estimate', true), '')
      = private.session_uid()::text || '/' || p_organisation_id::text then
    return;
  end if;
  if p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr', 'finance']) then
    raise exception 'Only the owner, HR or finance can read payroll.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The worker's own estimate inputs
-- ---------------------------------------------------------------------------

create function private.my_pay_estimate_inputs(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_worker public.workers%rowtype;
  v_today date;
  v_start date;
  v_end date;
  v_pay_date date;
  v_year integer;
  v_inputs jsonb;
  v_rotation jsonb;
  v_corrections jsonb;
  v_tax jsonb;
  v_headcount integer;
  v_rules jsonb;
  v_pension_applies boolean;
  v_paid text;
  v_result jsonb;
begin
  if v_uid is null or p_organisation_id is null then
    raise exception 'Sign in to the worker app to see your pay.' using errcode = '42501';
  end if;
  -- The caller's own worker record in this company: the one employed today, else the latest.
  v_today := private.org_today(p_organisation_id);
  select w.* into v_worker
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.id in (select private.my_worker_ids())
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
  v_year := extract(year from v_pay_date)::integer;

  -- A standing payslip already pays this worker's cycle (the regular run, or a final-pay or
  -- missed-worker run): the card points to it instead of estimating.
  select r.status into v_paid
  from public.payslips s
  join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
  where s.organisation_id = p_organisation_id and s.worker_id = v_worker.id
    and r.period_start = v_start
    and r.status in ('approved', 'released')
    and (r.kind = 'regular'
      or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
  order by (r.status = 'released') desc
  limit 1;

  -- The run's own reads, for this worker only (see the header).
  perform set_config(
    'metalira.own_pay_estimate', v_uid::text || '/' || p_organisation_id::text, true
  );
  v_inputs := private.payroll_run_inputs(p_organisation_id, v_start, array[v_worker.id], null);
  v_rotation := private.payroll_rotation_days(p_organisation_id, v_start, array[v_worker.id], null);
  v_corrections := private.payroll_leave_corrections(
    p_organisation_id, v_start, array[v_worker.id], null
  );
  v_tax := private.payroll_tax_context(p_organisation_id, v_pay_date, array[v_worker.id]);
  perform set_config('metalira.own_pay_estimate', '', true);

  -- Pension applies on the pay date (the rule set in force then; none: the starting rules, 3).
  v_headcount := (v_tax ->> 'headcount')::integer;
  select t.rules into v_rules
  from public.tax_rule_sets t
  where t.organisation_id = p_organisation_id
    and t.effective_from <= v_pay_date
    and (t.effective_to is null or t.effective_to >= v_pay_date)
  order by t.effective_from desc
  limit 1;
  v_pension_applies := case
    when v_rules is not null and v_rules -> 'adviser' is null then true
    when v_rules is not null and jsonb_typeof(v_rules -> 'adviser') = 'null' then true
    else v_headcount >= coalesce((v_rules -> 'adviser' ->> 'pension_min_employees')::integer, 3)
  end;

  select jsonb_build_object(
    'version', 1,
    'worker_id', v_worker.id,
    'today', v_today,
    'paid_status', v_paid,
    'inputs', v_inputs,
    'rotation', v_rotation,
    'corrections', v_corrections,
    -- No company figures: the headcount and ITF turnover become one yes or no.
    'tax', (v_tax - 'headcount' - 'itf_turnover_over_50m')
      || jsonb_build_object('headcount', 0, 'itf_turnover_over_50m', null),
    'pension_applies', v_pension_applies,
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
    -- The company's payroll rules (no personal data), as the run reads them.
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
    -- The worker's own standing payslips of the tax year (cumulative PAYE), as the run counts
    -- them, less any of this cycle's own (the card points to those instead).
    'year_slips', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'pay_date', r.pay_date,
          'rule_set_id', r.rule_set_id,
          'employment_type', s.employment_type,
          'gross_kobo', s.gross_kobo::text,
          'paye_kobo', s.paye_kobo::text,
          'pension_employee_kobo', s.pension_employee_kobo::text,
          'nhf_kobo', s.nhf_kobo::text,
          'taxable_kobo', coalesce((
            select sum(pl.amount_kobo)
            from public.payslip_lines pl
            where pl.organisation_id = s.organisation_id and pl.payslip_id = s.id
              and pl.kind = 'earning' and pl.taxable
          ), 0)::text
        ) order by s.id
      )
      from public.payslips s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = p_organisation_id and s.worker_id = v_worker.id
        and r.status in ('approved', 'released')
        and r.kind <> 'reversal'
        and r.pay_date between make_date(v_year, 1, 1) and make_date(v_year, 12, 31)
        and r.period_start <> v_start
    ), '[]'::jsonb),
    -- What the worker's latest standing payslip carried forward (taken from this cycle's pay).
    'carried_kobo', coalesce((
      select s.carried_forward_kobo
      from public.payslips s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = p_organisation_id and s.worker_id = v_worker.id
        and r.status in ('approved', 'released')
        and r.period_start < v_start
        and (r.kind = 'regular'
          or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
      order by r.period_start desc, r.created_at desc
      limit 1
    ), 0)::text
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function private.my_pay_estimate_inputs(uuid) from public, anon;
grant execute on function private.my_pay_estimate_inputs(uuid) to authenticated;

create function public.my_pay_estimate_inputs(p_organisation_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.my_pay_estimate_inputs(p_organisation_id)
$$;

revoke all on function public.my_pay_estimate_inputs(uuid) from public, anon;
grant execute on function public.my_pay_estimate_inputs(uuid) to authenticated;
