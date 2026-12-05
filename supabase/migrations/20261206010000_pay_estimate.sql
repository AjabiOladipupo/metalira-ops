-- Slice PE.1: the worker's own pay estimate, "Pay so far this cycle" (owner, 4 Dec 2026;
-- docs/LIRA.md "Worker pay estimate" and "What PE.1 built"), and the worker app notice's version
-- 2.0 (security review M2).
--
-- One read for the signed-in worker: `public.my_pay_estimate_inputs(p_organisation_id)`. It
-- gathers exactly what the payroll run reads for one worker (the run's own definer reads, for the
-- caller's own worker record only), plus the days still waiting for approval, the company's
-- payroll rules in the window the engine needs and the worker's own released payslips of the tax
-- year. The server (`src/server/payroll/pay-estimate.ts`) runs the payroll engine on it through
-- the same per-worker code as the run (`src/lib/payroll/worker-calculation.ts`); nothing here
-- works out pay.
--
-- How the run's reads are reused. `private.payroll_run_inputs`, `private.payroll_rotation_days`,
-- `private.payroll_leave_corrections` and `private.payroll_tax_context` each start with
-- `private.require_payroll_reader` (owner, HR, finance, or the secret key). Rather than copy those
-- reads (and let a copy drift from the run), the gate lets them pass while, and only while,
-- `private.my_pay_estimate_inputs` runs: it sets a transaction-local setting naming the signed-in
-- user, the company and the caller's own worker record, calls the four reads with that worker id
-- and nothing else, then clears it. PostgREST never lets a client set an arbitrary setting, so only
-- this function can; it is cleared before the function returns and rolled back with any error.
-- Hardened (security review L1, re-review L-1): in estimate mode the one-argument gate refuses
-- every call, and the four reads call a two-argument gate, `require_payroll_reader(org,
-- worker_ids)`, which lets them through only for exactly the worker the setting names, the
-- caller's own in that company (`private.assert_estimate_scope`). The four reads are patched in
-- place (their gate line only) from whatever definition is current, so a payroll-law change in
-- another migration is never overwritten by a copy here, and a later body that goes back to the
-- one-argument gate refuses the estimate (fails closed). Check after deploy: each of the four
-- bodies holds `perform private.require_payroll_reader(p_organisation_id, p_worker_ids);` once
-- and the one-argument gate not at all (the RLS test tests/rls/pay-estimate.test.ts checks it).
-- A per-person limit (re-review L-6): 10 estimates a minute and 60 an hour (MLPE1).
--
-- What a worker gets back is their own data only: their pay rates, timesheet days, leave, shifts,
-- statutory flags (whether a TIN or RSA PIN is on file, never the numbers), their own released
-- payslips' totals, and the company's payroll rules and calendar. Company figures stay home: the
-- headcount is capped at the most employees any of the company's rule sets asks for pension (so
-- only "pension applies or not" can be told from it), the ITF turnover switch and the go-live month
-- are left out. Approved payslips not yet released come back only as one year-to-date total, not
-- as rows (security review L4); they are the worker's own figures.
-- No writes in the estimate, so no audit row (CLAUDE.md: pure reads).

-- ---------------------------------------------------------------------------
-- 1. Estimate mode: the gate and the scope check
-- ---------------------------------------------------------------------------

-- Refuses a payroll read in estimate mode unless it is for exactly the worker the setting names,
-- and that worker is the caller's own in this company. Outside estimate mode it does nothing.
create function private.assert_estimate_scope(p_organisation_id uuid, p_worker_ids uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_setting text := coalesce(current_setting('metalira.own_pay_estimate', true), '');
begin
  if v_setting = '' then
    return;
  end if;
  if p_organisation_id is null or p_worker_ids is null or cardinality(p_worker_ids) <> 1
    or p_worker_ids[1] is null
    or v_setting is distinct from
      private.session_uid()::text || '/' || p_organisation_id::text || '/' || p_worker_ids[1]::text
    or not exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.id = p_worker_ids[1]
        and w.id in (select private.my_worker_ids())
    ) then
    raise exception 'Only your own pay can be read here.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.assert_estimate_scope(uuid, uuid[]) from public, anon;
grant execute on function private.assert_estimate_scope(uuid, uuid[]) to authenticated, service_role;

-- The gate: as its last definition (20261205100000_custom_role_areas.sql), and refusing every call
-- in estimate mode (security re-review L-1). Only the run's four reads, patched below to call the
-- two-argument gate, may pass in estimate mode, so a later body that goes back to this one-argument
-- gate refuses the estimate rather than widening it.
create or replace function private.require_payroll_reader(p_organisation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- Slice PE.1: `private.my_pay_estimate_inputs` sets this only around the run's four reads.
  if coalesce(current_setting('metalira.own_pay_estimate', true), '') <> '' then
    raise exception 'Only your own pay can be read here.' using errcode = '42501';
  end if;
  if coalesce(auth.role(), '') = 'service_role' and auth.uid() is null then
    return;
  end if;
  if p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'hr', 'finance']) then
    raise exception 'Only the owner, HR or finance can read payroll.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['payroll']);
end;
$function$;

-- The gate for the run's four reads, which know the workers they read: outside estimate mode, the
-- one-argument gate; in estimate mode, only for exactly the worker the setting names, the caller's
-- own in this company (`private.assert_estimate_scope`).
create function private.require_payroll_reader(p_organisation_id uuid, p_worker_ids uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.own_pay_estimate', true), '') <> '' then
    perform private.assert_estimate_scope(p_organisation_id, p_worker_ids);
    return;
  end if;
  perform private.require_payroll_reader(p_organisation_id);
end;
$$;

revoke all on function private.require_payroll_reader(uuid, uuid[]) from public, anon, authenticated;

-- Each of the run's four reads calls the two-argument gate (security re-review L-1), patched into
-- the current definition so no payroll rule is copied here: the gate line is replaced, nothing
-- else. Check after deploy: each of the four bodies holds
-- `perform private.require_payroll_reader(p_organisation_id, p_worker_ids);` once and the
-- one-argument gate not at all (tests/rls/pay-estimate.test.ts checks it too).
do $$
declare
  v_fn text;
  v_def text;
  v_gate constant text := 'perform private.require_payroll_reader(p_organisation_id);';
  v_new_gate constant text :=
    'perform private.require_payroll_reader(p_organisation_id, p_worker_ids);';
begin
  foreach v_fn in array array[
    'private.payroll_run_inputs(uuid, date, uuid[], uuid)',
    'private.payroll_rotation_days(uuid, date, uuid[], uuid)',
    'private.payroll_leave_corrections(uuid, date, uuid[], uuid)',
    'private.payroll_tax_context(uuid, date, uuid[])'
  ]
  loop
    v_def := pg_get_functiondef(v_fn::regprocedure);
    if (length(v_def) - length(replace(v_def, v_gate, ''))) / length(v_gate) <> 1 then
      raise exception 'Expected the payroll gate once in %', v_fn;
    end if;
    execute replace(v_def, v_gate, v_new_gate);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. The worker's own estimate inputs
-- ---------------------------------------------------------------------------

-- The worker's standing payslips of a tax year, as the run's yearPayslips reads them (approved or
-- released runs of any kind but a reversal), less the given cycle's own regular run. Internal:
-- only `private.my_pay_estimate_inputs` calls it.
create function private.pay_estimate_year_slips(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_year integer,
  p_period_start date
)
returns table (
  id uuid,
  status text,
  pay_date date,
  gross_kobo bigint,
  chargeable_kobo bigint,
  paye_kobo bigint,
  exempt boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, r.status::text, r.pay_date, s.gross_kobo,
    (coalesce((
      select sum(pl.amount_kobo)
      from public.payslip_lines pl
      where pl.organisation_id = s.organisation_id and pl.payslip_id = s.id
        and pl.kind = 'earning' and pl.taxable
    ), 0) - s.pension_employee_kobo - s.nhf_kobo)::bigint,
    s.paye_kobo,
    s.employment_type::text = 'daily'
      and coalesce((t.rules ->> 'daily_workers_exempt')::boolean, false)
  from public.payslips s
  join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
  left join public.tax_rule_sets t
    on t.organisation_id = r.organisation_id and t.id = r.rule_set_id
  where s.organisation_id = p_organisation_id and s.worker_id = p_worker_id
    and r.status in ('approved', 'released')
    and r.kind <> 'reversal'
    and r.pay_date between make_date(p_year, 1, 1) and make_date(p_year, 12, 31)
    and not (r.kind = 'regular' and r.period_start = p_period_start)
$$;

revoke all on function private.pay_estimate_year_slips(uuid, uuid, integer, date)
  from public, anon, authenticated;

-- Security re-review L-6: a per-person limit, as the report downloads' (20261205210000): who and
-- when only; private, no grants.
create table private.pay_estimate_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  at timestamptz not null default now()
);
create index pay_estimate_attempts_user_at_idx on private.pay_estimate_attempts (user_id, at);
revoke all on table private.pay_estimate_attempts from public, anon, authenticated, service_role;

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
  -- Money review L5 (Claude default under the owner's delegation, 4 Dec 2026): the cycle before
  -- stays on the card until the worker's payslip for it is released or its pay day has passed.
  select p.period_start, p.period_end, p.pay_date into v_prev_start, v_prev_end, v_prev_pay
  from private.payroll_period_for(p_organisation_id, v_start - 1) p;
  if v_prev_start is not null and v_today <= v_prev_pay and v_worker.start_date <= v_prev_end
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

-- ---------------------------------------------------------------------------
-- 3. The worker app notice, version 2.0 (security review M2)
-- ---------------------------------------------------------------------------
-- The notice a worker reads before using the app (the invite screen, src/lib/messages/consent.ts
-- APP_NOTICE) now says what Lira sends to the AI service. It is a notice, not consent: the worker
-- reads it, nothing is agreed to and nothing can be withdrawn. Each reading is recorded with its
-- time and version as a worker_consents row of kind 'app_notice' (the table already holds every
-- notice's version history; for this kind a later version's reading closes the earlier one by
-- setting withdrawn_at, which here means "superseded"). Version 1.0 is the invite notice before
-- 4 Dec 2026, never recorded; a worker with no reading of 2.0 or later is shown the notice once
-- at their next visit to the worker app, and the acknowledgement is recorded then. Wording from
-- the employment lawyer (4 Dec 2026).
--
-- The incident photo notice (L2.17) gets the lawyer's wording too, as version 2.0: each worker
-- acknowledges it once more the next time they add a photo. The database's own check on a photo
-- (MLINA) asks for 2.0, but still accepts 1.0 for an incident reported before 18 December 2026,
-- so a photo waiting in a phone's offline queue isn't refused for the new wording (security
-- re-review L-2).

alter table public.worker_consents
  drop constraint worker_consents_kind_value,
  add constraint worker_consents_kind_value
    check (kind in ('location', 'selfie', 'incident_photo', 'app_notice'));

create or replace function private.consent_notice_known(p_kind text, p_version text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_kind, p_version) in (values
    ('location', '1.0'),
    ('selfie', '1.0'),
    ('incident_photo', '2.0'),
    ('app_notice', '2.0')
  )
$$;

create or replace function private.consent_notice_major(p_kind text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_kind
    when 'location' then 1 when 'selfie' then 1 when 'incident_photo' then 2
    when 'app_notice' then 2
  end
$$;

revoke all on function private.consent_notice_known(text, text) from public, anon, authenticated;
revoke all on function private.consent_notice_major(text) from public, anon, authenticated;

-- As slice 3.1's, except that the app notice is never "agreed to" here: it has its own reading.
create or replace function private.accept_worker_consent(
  p_organisation_id uuid,
  p_kind text,
  p_notice_version text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_id uuid;
begin
  if p_kind is null or p_notice_version is null or p_kind = 'app_notice'
    or not private.consent_notice_known(p_kind, p_notice_version) then
    raise exception 'Unknown consent or notice.' using errcode = 'MLCN3';
  end if;
  v_worker := private.my_worker_in(p_organisation_id);
  perform set_config('metalira.audit_channel', 'worker_app', true);
  -- Serialise this worker's consent changes, so two taps can't race the one-open rule.
  perform pg_advisory_xact_lock(hashtextextended('worker_consents:' || v_worker::text, 0));

  select c.id into v_id
  from public.worker_consents c
  where c.worker_id = v_worker and c.kind = p_kind and c.withdrawn_at is null
    and private.consent_version_major(c.notice_version) = private.consent_notice_major(p_kind);
  if v_id is not null then
    return v_id;
  end if;
  -- An open consent to an older meaning of the notice is closed before the new one starts.
  update public.worker_consents c
  set withdrawn_at = greatest(now(), c.accepted_at)
  where c.worker_id = v_worker and c.kind = p_kind and c.withdrawn_at is null;

  insert into public.worker_consents (organisation_id, worker_id, kind, notice_version, created_by)
  values (p_organisation_id, v_worker, p_kind, p_notice_version, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- Records that the signed-in worker read the app notice of this version (once per major version;
-- a repeat returns the reading already recorded). A worker who has left may still read it.
create function private.record_app_notice_reading(
  p_organisation_id uuid,
  p_notice_version text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_id uuid;
begin
  if p_notice_version is null or not private.consent_notice_known('app_notice', p_notice_version)
  then
    raise exception 'Unknown notice.' using errcode = 'MLCN3';
  end if;
  select m.worker_id into v_worker
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = (select private.session_uid())
    and m.role = 'worker'
    and m.worker_id is not null;
  if v_worker is null then
    raise exception 'Only the worker can do this, signed in to the worker app.' using errcode = 'MLCN1';
  end if;
  perform set_config('metalira.audit_channel', 'worker_app', true);
  perform pg_advisory_xact_lock(hashtextextended('worker_consents:' || v_worker::text, 0));

  select c.id into v_id
  from public.worker_consents c
  where c.worker_id = v_worker and c.kind = 'app_notice' and c.withdrawn_at is null
    and private.consent_version_major(c.notice_version)
      >= private.consent_version_major(p_notice_version);
  if v_id is not null then
    return v_id;
  end if;
  -- An earlier version's reading is superseded.
  update public.worker_consents c
  set withdrawn_at = greatest(now(), c.accepted_at)
  where c.worker_id = v_worker and c.kind = 'app_notice' and c.withdrawn_at is null;

  insert into public.worker_consents (organisation_id, worker_id, kind, notice_version, created_by)
  values (p_organisation_id, v_worker, 'app_notice', p_notice_version, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.record_app_notice_reading(uuid, text) from public, anon;
grant execute on function private.record_app_notice_reading(uuid, text) to authenticated;

create function public.record_app_notice_reading(p_organisation_id uuid, p_notice_version text)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_app_notice_reading(p_organisation_id, p_notice_version)
$$;

revoke all on function public.record_app_notice_reading(uuid, text) from public, anon;
grant execute on function public.record_app_notice_reading(uuid, text) to authenticated;

comment on table public.worker_consents is
  'Consents a worker gave in the worker app (location, selfie, incident_photo) and readings of the worker app notice (app_notice), with the notice version. Insert-only history; withdrawing (or, for app_notice, a later version''s reading) sets withdrawn_at once. At most one open row per worker and kind.';

-- Security re-review L-2: a photo needs the worker's open acknowledgement of the current photo
-- notice (2.0). An acknowledgement of 1.0 still counts for an incident reported before
-- 18 December 2026 (14 days), so a photo already waiting in a phone's offline queue isn't refused
-- for the new wording; after that the worker reads 2.0 first (MLINA). `private.worker_has_consent`
-- keeps its major-version rule.
create function private.incident_photo_notice_read(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_reported_at timestamptz
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.worker_has_consent(p_organisation_id, p_worker_id, 'incident_photo')
    or (
      p_reported_at < timestamptz '2026-12-18 00:00:00+01'
      and exists (
        select 1
        from public.worker_consents c
        where c.organisation_id = p_organisation_id
          and c.worker_id = p_worker_id
          and c.kind = 'incident_photo'
          and c.withdrawn_at is null
          and private.consent_version_major(c.notice_version) = 1
      )
    )
$$;

revoke all on function private.incident_photo_notice_read(uuid, uuid, timestamptz)
  from public, anon, authenticated;

-- `private.attach_incident_photo` asks the rule above, patched into its current definition (the
-- MLINA check only).
do $$
declare
  v_def text := pg_get_functiondef(
    'private.attach_incident_photo(uuid, uuid, smallint, text)'::regprocedure
  );
  v_old constant text := E'not private.worker_has_consent(\n      p_organisation_id, v_incident.reporter_worker_id, \'incident_photo\'\n    )';
  v_new constant text := E'not private.incident_photo_notice_read(\n      p_organisation_id, v_incident.reporter_worker_id, v_incident.reported_at\n    )';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'Expected the photo notice check once in attach_incident_photo';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;
