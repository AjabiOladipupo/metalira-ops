-- Slice 12.8c (docs/PHASE_12.md "Late leave, made safe"): follow-ups from the money review of
-- 20270110140000.
--
-- 1. After a missed-worker or final-pay run, only leave decided from now on is taken back by itself. HR
--    may have put older leave right by hand (a correction, or cash) and nothing links the two, so it is
--    named to them as a warning instead (leave_by_hand), once. The same warning when somebody added a
--    deduction that corrects that very payslip, whenever the leave was decided.
-- 2. The worker's pay estimate: a cycle a payslip here already pays is never "not paid here", even with
--    late days in it settled outside.
--
-- Each function changes by one named line at a time, marked "12.8c", so the 12.4 to 12.10 lines stay.

-- From when. Written once here, as private.payroll_lw1_at.
do $do$
begin
  execute format(
    'create function private.late_leave_from() returns timestamptz language sql immutable '
    'set search_path = '''' as %L',
    'select ' || quote_literal(clock_timestamp()::text) || '::timestamptz'
  );
end;
$do$;

revoke all on function private.late_leave_from() from public, anon, authenticated;
comment on function private.late_leave_from() is
  'Slice 12.8c: leave decided from this moment on is taken back after a missed-worker or final-pay run; older leave is named to HR.';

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

do $patch$
declare
  v_late constant regprocedure :=
    'private.payroll_leave_corrections(uuid, date, uuid[], uuid)'::regprocedure;
  v_cycles constant regprocedure :=
    'private.leave_paid_cycles(uuid, date, date, uuid[], uuid)'::regprocedure;
  v_days constant regprocedure := 'private.leave_answer_days(uuid, uuid)'::regprocedure;
  v_estimate constant regprocedure := 'private.my_pay_estimate_inputs(uuid)'::regprocedure;
  v_severity constant regprocedure := 'private.payroll_anomaly_severity(text)'::regprocedure;
begin
  perform private.patch_once(v_late, 'then jsonb_build_object(''pay_date'', r.pay_date) else ''{}''::jsonb end as item',
    'then jsonb_build_object(''pay_date'', r.pay_date)
          -- 12.8c: no later payslip takes it from someone who has had their final pay. Asked once: by
          -- the first run approved with the warning on it.
          || case when r.off_cycle_reason = ''final_pay''
            then jsonb_build_object(''final_pay'', true, ''asked'', exists (
              select 1
              from public.payroll_anomalies a
              join public.payroll_runs ar
                on ar.organisation_id = a.organisation_id and ar.id = a.run_id
              where a.organisation_id = p_organisation_id and a.worker_id = q.worker_id
                and a.code = ''leave_correction_pending'' and a.detail -> ''requests'' ? q.id::text
                and ar.status in (''approved'', ''released'')
                and (p_run_id is null or ar.id <> p_run_id)
            )) else ''{}''::jsonb end
        else ''{}''::jsonb end as item');
  perform private.patch_once(v_late, '          and r.off_cycle_reason in (''final_pay'', ''missed_worker'')
          and exists (
            select 1 from public.workers w
', '          and r.off_cycle_reason in (''final_pay'', ''missed_worker'')
          and q.decided_at >= private.late_leave_from() -- 12.8c
          and exists (
            select 1 from public.workers w
');
  -- What to check by hand. Never in a worker's own pay estimate.
  perform private.patch_once(v_late, '  people as (
    select a.worker_id from arrears a
    union', '  by_hand as ( -- 12.8c
    select x.worker_id, x.period_start, x.start_date, x.id, jsonb_build_object(
      ''request_id'', x.id, ''period_start'', x.period_start, ''period_end'', x.period_end,
      ''from'', greatest(x.start_date, x.period_start), ''to'', least(x.end_date, x.period_end),
      ''older'', x.older, ''corrected'', x.kobo is not null
    ) || case when x.kobo is null then ''{}''::jsonb
      else jsonb_build_object(''correction_kobo'', x.kobo::text, ''correction_runs'', x.runs) end as item
    from (
      select q.id, q.worker_id, q.start_date, q.end_date, r.period_start, r.period_end,
        q.decided_at < private.late_leave_from() as older, fixed.kobo, fixed.runs
      from public.leave_requests q
      join public.workers w on w.organisation_id = q.organisation_id and w.id = q.worker_id
      left join public.leave_request_pay lp
        on lp.organisation_id = q.organisation_id and lp.request_id = q.id
      join public.payroll_runs r on r.organisation_id = q.organisation_id
        and r.kind = ''off_cycle'' and r.off_cycle_reason in (''final_pay'', ''missed_worker'')
        and r.status in (''approved'', ''released'') and r.period_end < v_start
        and r.approved_at < q.decided_at
        and greatest(q.start_date, r.period_start, w.start_date)
          <= least(q.end_date, r.period_end, w.end_date)
      join public.payslips s on s.organisation_id = r.organisation_id and s.run_id = r.id
        and s.worker_id = q.worker_id
      -- What was taken off by hand for that very payslip, and on which cycles'' runs.
      cross join lateral (
        select sum(j.amount_kobo) as kobo,
          jsonb_agg(distinct jr.period_start || ''/'' || jr.period_end) as runs
        from public.payroll_adjustments j
        join public.payroll_runs jr on jr.organisation_id = j.organisation_id and jr.id = j.run_id
        where j.organisation_id = p_organisation_id and j.worker_id = q.worker_id
          and j.kind = ''deduction'' and j.corrects_payslip_id = s.id
          and jr.status <> ''reversed'' and jr.discarded_at is null
      ) fixed
      where coalesce(current_setting(''metalira.own_pay_estimate'', true), '''') = ''''
        and q.organisation_id = p_organisation_id and q.status = ''approved''
        and (p_worker_ids is null or q.worker_id = any (p_worker_ids))
        and q.start_date < v_start and q.end_date >= v_from
        and (lp.request_id is null or lp.pay_percent < 100 or lp.pay_below_service)
        and private.pay_run_paid_cycle(p_organisation_id, q.worker_id, r.id, r.period_start)
        and not private.payroll_source_paid(
          p_organisation_id, ''leave_request'', q.id,
          greatest(q.start_date, r.period_start), least(q.end_date, r.period_end), p_run_id
        )
    ) x
    where x.kobo is not null and not x.older
      -- Older leave: asked once, by the first run approved with the warning on it.
      or x.older and not exists (
        select 1
        from public.payroll_anomalies a
        join public.payroll_runs ar on ar.organisation_id = a.organisation_id and ar.id = a.run_id
        where a.organisation_id = p_organisation_id and a.worker_id = x.worker_id
          and a.code = ''leave_by_hand'' and a.detail ->> ''request_id'' = x.id::text
          and a.detail ->> ''period_start'' = x.period_start::text
          and ar.status in (''approved'', ''released'')
          and (p_run_id is null or ar.id <> p_run_id)
      )
  ),
  people as (
    select a.worker_id from arrears a
    union
    select h.worker_id from by_hand h -- 12.8c
    union');
  perform private.patch_once(v_late, '          from cycles c where c.worker_id = p.worker_id having count(*) > 0
        ), ''{}''::jsonb)', '          from cycles c where c.worker_id = p.worker_id having count(*) > 0
        ), ''{}''::jsonb) || coalesce(( -- 12.8c
          select jsonb_build_object(
            ''leave_by_hand'', jsonb_agg(h.item order by h.period_start, h.start_date, h.id)
          )
          from by_hand h where h.worker_id = p.worker_id having count(*) > 0
        ), ''{}''::jsonb)');

  perform private.patch_once(v_cycles, '        or (r.kind = ''off_cycle'' and r.off_cycle_reason in (''final_pay'', ''missed_worker'')))
', '        or (r.kind = ''off_cycle'' and r.off_cycle_reason in (''final_pay'', ''missed_worker'')
          and q.decided_at >= private.late_leave_from())) -- 12.8c
');
  -- Older leave is never taken back by a run, so an answer about its days would change nothing.
  perform private.patch_once(v_days, 'case when /* 12.8: either kind */ q.decided_at',
    'case when (p.kind = ''regular'' or q.decided_at >= private.late_leave_from()) -- 12.8c
        and q.decided_at');

  perform private.patch_once(v_estimate,
    '    and not private.pay_settled_in(p_organisation_id, v_worker.id, v_prev_start, v_prev_end) -- 12.8
', '    and not (private.pay_settled_in(p_organisation_id, v_worker.id, v_prev_start, v_prev_end) -- 12.8
      -- 12.8c: a payslip here already pays it; only late days were settled outside.
      and not private.pay_cycle_paid(p_organisation_id, v_worker.id, v_prev_start))
');
  perform private.patch_once(v_estimate,
    '    or private.pay_settled_in(p_organisation_id, v_worker.id, v_start, v_end) then -- 12.8
', '    or (private.pay_settled_in(p_organisation_id, v_worker.id, v_start, v_end) -- 12.8
      and not private.pay_cycle_paid(p_organisation_id, v_worker.id, v_start)) then -- 12.8c
');

  perform private.patch_once(v_severity, '''leave_over_taken''', '''leave_over_taken'', ''leave_by_hand''');
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);
