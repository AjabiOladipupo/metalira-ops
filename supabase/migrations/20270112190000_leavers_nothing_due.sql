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
alter table public.payroll_runs
  add column nothing_due uuid[] not null default '{}'
    constraint payroll_runs_nothing_due_regular check (kind = 'regular' or nothing_due = '{}');

comment on column public.payroll_runs.nothing_due is
  'PS.2: people who left before the cycle and are owed nothing, so this regular run has no payslip for them.';

do $do$
declare
  f constant regprocedure := 'private.save_payroll_results(uuid,uuid,uuid,jsonb,text)'::regprocedure;
  g constant regprocedure := 'private.payroll_runs_guard()'::regprocedure;
begin
  perform private.patch_once(f, '  v_sources private.payroll_result_source[];',
    '  v_sources private.payroll_result_source[];
  v_nothing_due uuid[]; -- PS.2');
  perform private.patch_once(f, '  get diagnostics v_slip_count = row_count;',
    '  get diagnostics v_slip_count = row_count;
  -- PS.2: nobody is dropped by this list who was employed in the cycle, has a payslip or an item on the run,
  -- or whose last standing payslip carried a deduction on.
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
