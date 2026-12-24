-- Slice PS.2: somebody who left and is owed nothing isn't on the pay run any more, or on the subscription.
-- (docs/PHASE_5.md "Leavers with nothing due (PS.2)".)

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
-- 1. Metalira's own subscription
-- ---------------------------------------------------------------------------------------------
-- A run gave a monthly-paid person a payslip of 0 for about a year after they left, and any payslip of a month
-- counted them as active in it. One that pays nothing now counts only for somebody employed in the month.
-- Clocking in and timesheet days count as before.
do $do$
begin
  perform private.patch_once('private.subscription_active_worker_ids(uuid,date,date)'::regprocedure,
    'and r.period_start < p_to and r.period_end >= p_from',
    'and r.period_start < p_to and r.period_end >= p_from
      and (s.gross_kobo <> 0 or exists ( -- PS.2: a payslip of 0 of somebody who had left counts for nobody
        select 1 from public.workers w
        where w.organisation_id = s.organisation_id and w.id = s.worker_id
          and w.start_date < p_to and (w.end_date is null or w.end_date >= p_from)
      ))');
end;
$do$;

-- ---------------------------------------------------------------------------------------------
-- 2. The run
-- ---------------------------------------------------------------------------------------------
-- The people a regular run worked out and left off: they left before the cycle and nothing is due either way.
-- Decided by the engine after the whole calculation (src/lib/payroll/nothing-due.ts); kept on the run so the
-- page and the previews name them, and checked here again as far as the database can.

-- Somebody whose standing salary was paid past their last day (they left before the money went, or the ending was
-- recorded late) has been paid too much. The run says so until a person marks the warning on a posted run, for that
-- last day and that paid period; a changed last day, or more salary paid past it, brings it back. A correction of
-- those payslips never handles it by itself, since it may be for something else: what was corrected is said with it.
-- p_worker_ids null: everybody of the company. p_before: only last days before it.
create function private.paid_after_leaving(
  p_organisation_id uuid, p_worker_ids uuid[], p_run_id uuid, p_before date default null
)
returns table (worker_id uuid, last_day date, paid_to date, corrected_kobo text, handled boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select x.id, x.end_date, x.paid_to,
    (
      select coalesce(sum(c.amount_kobo), 0)::text
      from public.payroll_adjustments c
      join public.payroll_runs r on r.organisation_id = c.organisation_id and r.id = c.run_id
      where c.organisation_id = p_organisation_id and c.worker_id = x.id and c.kind = 'deduction'
        and c.corrects_payslip_id = any (x.slips) and c.run_id is distinct from p_run_id
        and r.status in ('approved', 'released') and r.kind <> 'reversal'
    ),
    exists (
      select 1
      from public.payroll_anomalies a
      join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
      where a.organisation_id = p_organisation_id and a.worker_id = x.id and a.code = 'paid_after_leaving'
        and a.acknowledged_at is not null and a.run_id is distinct from p_run_id
        and r.status in ('approved', 'released') and r.kind <> 'reversal'
        and a.detail ->> 'last_day' = x.end_date::text and a.detail ->> 'paid_to' = x.paid_to::text
    )
  from (
    select w.id, w.end_date, max(s.to_date) as paid_to, array_agg(distinct s.payslip_id) as slips
    from public.workers w
    join public.payslip_sources s
      on s.worker_id = w.id and s.organisation_id is not distinct from w.organisation_id
        and s.source_kind = 'pay_rate' and s.stands and s.to_date > w.end_date
    join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
    where w.organisation_id = p_organisation_id and w.end_date is not null
      and (p_worker_ids is null or w.id = any (p_worker_ids)) and (p_before is null or w.end_date < p_before)
      and r.status in ('approved', 'released') and r.kind <> 'reversal'
    group by w.id, w.end_date
  ) x
$$;

revoke all on function private.paid_after_leaving(uuid, uuid[], uuid, date) from public, anon, authenticated;

-- Everybody who left before a cycle, for its run, as the person working it out.
create function private.payroll_paid_after_leaving(p_organisation_id uuid, p_before date, p_run_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_payroll_reader(p_organisation_id);
  if p_before is null then
    raise exception 'Choose the pay period.' using errcode = '22023';
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(x) order by x.worker_id), '[]'::jsonb)
    from private.paid_after_leaving(p_organisation_id, null, p_run_id, p_before) x
  );
end;
$$;

create function public.payroll_paid_after_leaving(p_organisation_id uuid, p_before date, p_run_id uuid default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.payroll_paid_after_leaving(p_organisation_id, p_before, p_run_id)
$$;

-- Who a run left off, by name, with what this run didn't look at: a loan or other recurring item that still has
-- instalments to come, and timesheet days waiting for approval.
create function private.payroll_nothing_due_people(p_organisation_id uuid, p_worker_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_payroll_reader(p_organisation_id);
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'worker_id', w.id, 'name', btrim(w.first_name || ' ' || w.last_name), 'staff_id', w.staff_id,
      'end_date', w.end_date,
      'waiting_days', (
        select count(*) from public.timesheet_lines l
        where l.organisation_id is not distinct from p_organisation_id and l.worker_id = w.id
          and l.status in ('pending', 'disputed') and l.worked_minutes + l.ot_minutes > 0
      ),
      -- As a set-off counts it: less what a final pay already set off.
      'running_item', exists (
        select 1
        from (
          select distinct a.series_id
          from public.payroll_adjustments a
          join public.payroll_runs r on r.organisation_id = a.organisation_id and r.id = a.run_id
          where a.organisation_id is not distinct from p_organisation_id and a.worker_id = w.id
            and a.instalment_count > 1 and r.status in ('approved', 'released') and r.kind <> 'reversal'
        ) q
        where (private.set_off_series_left(p_organisation_id, q.series_id, null) ->> 'left')::integer > 0
      )
    ) order by w.first_name, w.last_name, w.staff_id), '[]'::jsonb)
    from public.workers w
    where w.organisation_id = p_organisation_id and w.id = any (p_worker_ids)
  );
end;
$$;

create function public.payroll_nothing_due_people(p_organisation_id uuid, p_worker_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.payroll_nothing_due_people(p_organisation_id, p_worker_ids)
$$;

revoke all on function private.payroll_paid_after_leaving(uuid, date, uuid) from public, anon;
revoke all on function private.payroll_nothing_due_people(uuid, uuid[]) from public, anon;
revoke all on function public.payroll_paid_after_leaving(uuid, date, uuid) from public, anon;
revoke all on function public.payroll_nothing_due_people(uuid, uuid[]) from public, anon;
grant execute on function private.payroll_paid_after_leaving(uuid, date, uuid) to authenticated, service_role;
grant execute on function private.payroll_nothing_due_people(uuid, uuid[]) to authenticated, service_role;
grant execute on function public.payroll_paid_after_leaving(uuid, date, uuid) to authenticated, service_role;
grant execute on function public.payroll_nothing_due_people(uuid, uuid[]) to authenticated, service_role;

alter table public.payroll_runs
  add column nothing_due uuid[] not null default '{}'
    constraint payroll_runs_nothing_due_regular check (kind = 'regular' or nothing_due = '{}');

comment on column public.payroll_runs.nothing_due is
  'PS.2: people who left before the cycle and are owed nothing, so this regular run has no payslip for them.';

do $do$
declare
  f constant regprocedure := 'private.save_payroll_results(uuid,uuid,uuid,jsonb,text)'::regprocedure;
  g constant regprocedure := 'private.payroll_runs_guard()'::regprocedure;
  a constant regprocedure := 'private.approve_payroll_run(uuid,uuid)'::regprocedure;
begin
  perform private.patch_once(f, '  v_sources private.payroll_result_source[];',
    '  v_sources private.payroll_result_source[];
  v_nothing_due uuid[]; -- PS.2');
  perform private.patch_once(f, '  get diagnostics v_slip_count = row_count;',
    '  get diagnostics v_slip_count = row_count;
  -- PS.2: nobody is dropped by this list who was employed in the cycle, has a payslip or an item on the run,
  -- whose last standing payslip carried a deduction on, or who was paid past their last day and nobody has said so.
  if jsonb_typeof(coalesce(p_results -> ''nothing_due'', ''[]''::jsonb)) <> ''array'' then
    raise exception ''The people with nothing due aren''''t in the expected shape.'' using errcode = ''MLPR6'';
  end if;
  begin
    select coalesce(array_agg(distinct x::uuid), ''{}'') into v_nothing_due
    from jsonb_array_elements_text(coalesce(p_results -> ''nothing_due'', ''[]''::jsonb)) x;
  exception when invalid_text_representation then
    raise exception ''The people with nothing due aren''''t in the expected shape.'' using errcode = ''MLPR6'';
  end;
  if exists (
    select 1 from unnest(v_nothing_due) n(id)
    where v_run.kind <> ''regular''
      or not exists (
        select 1 from public.workers w
        where w.organisation_id = p_organisation_id and w.id = n.id and w.end_date < v_run.period_start
      )
      or exists (select 1 from public.payslips s where s.run_id = p_run_id and s.worker_id = n.id)
      or exists (
        select 1 from public.payroll_adjustments a
        where a.organisation_id = p_organisation_id and a.run_id = p_run_id and a.worker_id = n.id
      )
      or coalesce((
        select s.carried_forward_kobo
        from public.payslips s
        join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
        where s.organisation_id is not distinct from p_organisation_id and s.worker_id = n.id
          and s.run_id <> p_run_id and r.status in (''approved'', ''released'')
          and (r.kind = ''regular''
            or (r.kind = ''off_cycle'' and r.off_cycle_reason in (''final_pay'', ''missed_worker'')))
        order by r.period_start desc, r.created_at desc
        limit 1
      ), 0) <> 0
  ) or exists (
    select 1 from private.paid_after_leaving(p_organisation_id, v_nothing_due, p_run_id) x where not x.handled
  ) then
    raise exception ''Somebody listed as having nothing due is still to be paid or has a balance.''
      using errcode = ''MLPR6'';
  end if;');
  perform private.patch_once(f, 'carried_forward_kobo = v_totals.carried, worker_count = v_totals.n,',
    'carried_forward_kobo = v_totals.carried, worker_count = v_totals.n,
      nothing_due = v_nothing_due, -- PS.2');
  perform private.patch_once(g, '    new.worker_count
  ) is distinct from (', '    new.worker_count, new.nothing_due -- PS.2
  ) is distinct from (');
  perform private.patch_once(g, '    old.worker_count
  ) and not', '    old.worker_count, old.nothing_due
  ) and not');

  -- Approving looks at them as at everybody on the run: a day, leave or tax record that changed while it is being
  -- approved refuses it.
  perform private.patch_once(a, '    with scope as (
      select s.worker_id from public.payslips s
      where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      union', '    with scope as (
      select n.id as worker_id from unnest(v_run.nothing_due) n(id) -- PS.2
      union
      select s.worker_id from public.payslips s
      where s.organisation_id = p_organisation_id and s.run_id = p_run_id
      union');
  perform private.patch_once(a, '    select distinct s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    order by s.worker_id
  loop
    perform pg_advisory_xact_lock(hashtextextended(''leave_requests:''',
    '    select s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    union select n.id from unnest(v_run.nothing_due) n(id) -- PS.2
    order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(''leave_requests:''');
  perform private.patch_once(a, '    select distinct s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    order by s.worker_id
  loop
    perform private.payroll_year_lock(',
    '    select s.worker_id from public.payslips s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id
    union select n.id from unnest(v_run.nothing_due) n(id) -- PS.2
    order by 1
  loop
    perform private.payroll_year_lock(');
  -- Whoever changed their tax records may have taken them off the run, so they count as having changed it.
  perform private.patch_once('private.payroll_run_touchers(uuid,uuid)'::regprocedure, '  ws as (
', '  ws as (
    select unnest(r.nothing_due) as worker_id from public.payroll_runs r -- PS.2
    where r.organisation_id = p_organisation_id and r.id = p_run_id
    union
');
  perform private.patch_once('private.payroll_anomaly_severity(text)'::regprocedure,
    '''leave_over_taken'', ''leave_by_hand''',
    '''leave_over_taken'', ''leave_by_hand'',
      -- PS.2: salary was paid past the last day of somebody who left.
      ''paid_after_leaving''');
  perform private.patch_once('private.submit_payroll_run(uuid,uuid)'::regprocedure,
    '    raise exception ''The run has no payslips.'' using errcode = ''MLPRD'';',
    '    if cardinality(v_run.nothing_due) > 0 then -- PS.2
      raise exception ''Nobody is due anything. Discard this draft.'' using errcode = ''MLPRD'';
    end if;
    raise exception ''The run has no payslips.'' using errcode = ''MLPRD'';');
end;
$do$;

-- ---------------------------------------------------------------------------------------------
-- 3. A log entry with a long list in what was there before
-- ---------------------------------------------------------------------------------------------
-- PS.1 shares a long list in "after" over several rows. A discarded run keeps its items in "before", so more than
-- about 54 of them still refused the discard. Now either side is shared out the same way.

-- One side of an entry in as many pieces as it needs: one when it fits or has no list to share.
create function private.audit_parts(p_entry jsonb)
returns jsonb[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_key text;
  v_list jsonb;
  v_parts integer := 1;
  v_rows jsonb[];
begin
  select e.key, e.value into v_key, v_list
  from jsonb_each(case when jsonb_typeof(p_entry) = 'object' then p_entry else '{}'::jsonb end) e
  where jsonb_typeof(e.value) = 'array' and octet_length(p_entry::text) > 16384
  order by octet_length(e.value::text) desc
  limit 1;
  -- It fits, or there is no list to share out (refused by the log itself, as before).
  if v_key is null then
    return array[p_entry];
  end if;
  loop
    v_parts := v_parts * 2;
    select array_agg(x.row order by x.part) into v_rows
    from (
      -- How many there were is said once: each row counts its own, and any other number is on the first.
      select p.part, case when p.part = 1 then p_entry
          else p_entry - array['count', 'changed', 'approved', 'skipped', 'payslips', 'anomalies', 'adjustments',
            'worker_count', 'gross_kobo', 'net_kobo', 'employer_cost_kobo'] end
        || jsonb_build_object(
          v_key, jsonb_agg(p.value order by p.n), 'part', p.part, 'parts', v_parts
        )
        || case when p_entry ->> 'count' = jsonb_array_length(v_list)::text
          then jsonb_build_object('count', count(*)) else '{}'::jsonb end as row
      from (
        select a.value, a.n, 1 + (a.n - 1) * v_parts / jsonb_array_length(v_list) as part
        from jsonb_array_elements(v_list) with ordinality a(value, n)
      ) p
      group by p.part
    ) x;
    -- One item too long on its own is refused by the log itself, as before.
    exit when v_parts > jsonb_array_length(v_list)
      or not exists (select 1 from unnest(v_rows) r where octet_length(r::text) > 16384);
  end loop;
  return v_rows;
end;
$$;

revoke all on function private.audit_parts(jsonb) from public, anon, authenticated;

create or replace function private.log_audit_long(
  p_organisation_id uuid, p_action text, p_entity text, p_entity_id uuid, p_before jsonb, p_after jsonb, p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb[] := private.audit_parts(p_before);
  v_after jsonb[] := private.audit_parts(p_after);
begin
  -- A side that needs fewer rows than the other is empty on the rest: said once, never repeated.
  for i in 1 .. greatest(cardinality(v_before), cardinality(v_after)) loop
    perform private.log_audit_impl(
      p_organisation_id, p_action, p_entity, p_entity_id, v_before[i], v_after[i], p_reason
    );
  end loop;
end;
$$;

drop function private.patch_once(regprocedure, text, text);
