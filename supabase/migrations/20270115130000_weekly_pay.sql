-- Slice 3.9 weekly pay (docs/PHASE_12_WAVE_3.md "3.9"; docs/RULES_NIGERIA.md "Weekly pay").
-- Off until a company switches it on. A weekly-paid person is left out of the monthly runs by slice
-- 12.4's dated record (marked `weekly`) and paid by an off-cycle run of reason 'weekly', Monday to
-- Sunday, so approval, release, bank files, payslips and remittances are the ones that exist. A company
-- that leaves it off has nobody marked and no such run: nothing here runs for it.
-- Refusals: MLWK1 off, MLWK2 not paid by the day or hour, MLWK3 back to monthly pay mid-year,
-- MLWK4 the week or pay date, MLWK5 nobody to pay, MLWK6 the week already has an open run,
-- MLWK7 someone on the run isn't paid weekly, MLWK8 people are still weekly, MLWK9 an instalment,
-- MLWKA an approved expense claim waits, MLWKB monthly pay or an opening balance in the tax year,
-- MLWKC weekly pay already covers days from that date.
-- A day left to weekly pay is never "left out" (12.4): unpaid, it is owed once they are monthly.

alter table public.organisations add column weekly_pay_enabled boolean not null default false;
alter table public.worker_pay_exclusions
  add column weekly boolean not null default false,
  add constraint worker_pay_exclusions_weekly check (excluded or not weekly);

alter table public.payroll_runs drop constraint payroll_runs_off_cycle_reason_value;
alter table public.payroll_runs add constraint payroll_runs_off_cycle_reason_value
  check (off_cycle_reason in ('final_pay', 'missed_worker', 'correction', 'one_off', 'weekly'));

-- Whether someone is paid by the week on a date (the newest version that has started decides).
create function private.pay_weekly(p_organisation_id uuid, p_worker_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select e.weekly from public.worker_pay_exclusions e
    where e.organisation_id = p_organisation_id and e.worker_id = p_worker_id
      and e.effective_from <= p_date
    order by e.version desc
    limit 1
  ), false)
$$;
revoke all on function private.pay_weekly(uuid, uuid, date) from public, anon, authenticated;

-- A person is on a week if they are paid by the week on any day of it.
create function private.pay_weekly_in(p_organisation_id uuid, p_worker_id uuid, p_from date, p_to date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from generate_series(p_from, p_to, interval '1 day') d
    where private.pay_weekly(p_organisation_id, p_worker_id, d::date)
  )
$$;
revoke all on function private.pay_weekly_in(uuid, uuid, date, date) from public, anon, authenticated;

create function private.worker_pay_weekly_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pay date;
begin
  new.weekly := new.excluded and coalesce(current_setting('metalira.weekly', true), '') = 'on';
  if new.weekly then
    if not (select o.weekly_pay_enabled from public.organisations o where o.id = new.organisation_id) then
      raise exception 'Weekly pay is off for this company.' using errcode = 'MLWK1';
    end if;
    if coalesce((
      select r.pay_type::text from public.pay_rates r
      where r.organisation_id = new.organisation_id and r.worker_id = new.worker_id
        and (r.effective_to is null or r.effective_to >= new.effective_from)
      order by r.effective_from desc
      limit 1
    ), '') not in ('daily', 'hourly') then
      raise exception 'Weekly pay is for people paid by the day or the hour. Set their pay rate first.'
        using errcode = 'MLWK2';
    end if;
    -- Cumulative PAYE has no rule for a year paid partly by month and partly by week.
    select p.pay_date into v_pay
    from private.payroll_period_for(new.organisation_id, new.effective_from) p;
    if exists (
      select 1 from public.payslips s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = new.organisation_id and s.worker_id = new.worker_id
        and r.off_cycle_reason is distinct from 'weekly' and r.kind <> 'reversal'
        and r.status in ('approved', 'released')
        and extract(year from r.pay_date) >= extract(year from v_pay)
    ) or exists (
      select 1 from private.payroll_opening_in_force(
        new.organisation_id, new.worker_id, extract(year from v_pay)::integer
      ) b
      where b.id is not null
    ) then
      raise exception 'They''ve been paid by the month, or have an opening balance, in that tax year. Move them from 1 January.'
        using errcode = 'MLWKB';
    end if;
    if exists (
      select 1 from public.expense_claims c
      where c.organisation_id = new.organisation_id and c.worker_id = new.worker_id
        and private.expense_status(c) = 'approved'
        and not exists (
          select 1 from public.payslip_sources s
          join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
          where s.organisation_id = c.organisation_id and s.source_kind = 'expense_claim'
            and s.source_id = c.id and s.stands and r.status in ('approved', 'released')
        )
    ) then
      raise exception 'They have an approved expense claim waiting to be paid. Pay it first.'
        using errcode = 'MLWKA';
    end if;
  elsif private.pay_weekly(new.organisation_id, new.worker_id, new.effective_from) then
    -- Cumulative PAYE has no rule for a year paid partly by week and partly by month.
    select p.pay_date into v_pay
    from private.payroll_period_for(new.organisation_id, new.effective_from) p;
    if exists (
      select 1 from public.payslips s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = new.organisation_id and s.worker_id = new.worker_id
        and r.off_cycle_reason = 'weekly' and r.status in ('approved', 'released')
        and extract(year from r.pay_date) >= extract(year from v_pay)
    ) then
      raise exception 'They''ve been paid by the week this tax year. Choose a pay cycle paid next year.'
        using errcode = 'MLWK3';
    end if;
    if exists (
      select 1 from public.payslip_sources s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = new.organisation_id and s.worker_id = new.worker_id
        and r.off_cycle_reason = 'weekly' and r.discarded_at is null and r.status <> 'reversed'
        -- An item added by hand is dated to the week's end: it pays no day of work.
        and s.stands and s.source_kind <> 'adjustment' and s.to_date >= new.effective_from
    ) or exists (
      select 1 from public.payroll_run_workers x
      join public.payroll_runs r on r.organisation_id = x.organisation_id and r.id = x.run_id
      where x.organisation_id = new.organisation_id and x.worker_id = new.worker_id
        and r.off_cycle_reason = 'weekly' and r.discarded_at is null
        and r.status in ('draft', 'review') and r.period_end >= new.effective_from
    ) then
      raise exception 'Weekly pay already covers days from that date. Choose a later pay cycle.'
        using errcode = 'MLWKC';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.worker_pay_weekly_guard() from public, anon, authenticated;
create trigger worker_pay_exclusions_weekly before insert on public.worker_pay_exclusions
  for each row execute function private.worker_pay_weekly_guard();
alter table public.worker_pay_exclusions enable always trigger worker_pay_exclusions_weekly;

-- Approved days of weekly pay that no approved payslip has paid and nobody settled outside.
create function private.weekly_unpaid_days(p_organisation_id uuid)
returns table (worker_id uuid, work_date date)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct l.worker_id, l.work_date
  from public.timesheet_lines l
  where l.organisation_id = p_organisation_id
    and l.worker_id in (
      select e.worker_id from public.worker_pay_exclusions e
      where e.organisation_id = p_organisation_id and e.weekly
    )
    and l.status = 'approved' and l.worked_minutes + l.ot_minutes > 0
    and private.pay_weekly(p_organisation_id, l.worker_id, l.work_date)
    and not exists (
      select 1 from public.payslip_sources s
      join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
      where s.organisation_id = p_organisation_id and s.worker_id = l.worker_id
        and s.source_kind = 'timesheet_line' and s.source_id = l.id and s.stands
        and r.status in ('approved', 'released')
    )
    and not exists (
      select 1 from public.worker_pay_settlements t
      where t.organisation_id = p_organisation_id and t.worker_id = l.worker_id
        and l.work_date = any (t.days)
        and not exists (
          select 1 from public.worker_pay_settlements u
          where u.organisation_id = p_organisation_id and u.undoes = t.id
        )
    )
$$;
revoke all on function private.weekly_unpaid_days(uuid) from public, anon, authenticated;

-- What weekly pay would otherwise leave unnoticed: unpaid days of past weeks, weekly people with a
-- last day (no final-pay run for them) and approved expense claims a weekly run never pays.
create function private.weekly_attention(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_monday date;
  v_weekly uuid[];
begin
  perform private.require_payroll_reader(p_organisation_id);
  if not exists (
    select 1 from public.worker_pay_exclusions e
    where e.organisation_id = p_organisation_id and e.weekly
  ) then
    return jsonb_build_object('unpaid', '[]'::jsonb, 'leavers', '[]'::jsonb, 'claims', '[]'::jsonb);
  end if;
  v_today := private.org_today(p_organisation_id);
  v_monday := date_trunc('week', v_today)::date;
  select coalesce(array_agg(w.id), '{}') into v_weekly from public.workers w
  where w.organisation_id = p_organisation_id
    and private.pay_weekly(p_organisation_id, w.id, v_today);
  return jsonb_build_object(
    'unpaid', coalesce((
      select jsonb_agg(to_jsonb(u) order by u.week_start, u.name)
      from (
        select btrim(w.first_name || ' ' || w.last_name) as name,
          date_trunc('week', d.work_date)::date as week_start, count(*)::integer as days
        from private.weekly_unpaid_days(p_organisation_id) d
        join public.workers w on w.organisation_id = p_organisation_id and w.id = d.worker_id
        where d.work_date < v_monday
        group by w.id, 2
        limit 50
      ) u
    ), '[]'::jsonb),
    'leavers', coalesce((
      select jsonb_agg(btrim(w.first_name || ' ' || w.last_name) order by w.first_name, w.id)
      from public.workers w
      where w.organisation_id = p_organisation_id and w.id = any (v_weekly)
        and w.end_date >= v_today - 60
    ), '[]'::jsonb),
    'claims', coalesce((
      select jsonb_agg(distinct btrim(w.first_name || ' ' || w.last_name))
      from public.expense_claims c
      join public.workers w on w.organisation_id = c.organisation_id and w.id = c.worker_id
      where c.organisation_id = p_organisation_id and c.worker_id = any (v_weekly)
        and private.expense_status(c) = 'approved'
        and not exists (
          select 1 from public.payslip_sources s
          join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
          where s.organisation_id = p_organisation_id and s.source_kind = 'expense_claim'
            and s.source_id = c.id and s.stands and r.status in ('approved', 'released')
        )
    ), '[]'::jsonb)
  );
end;
$$;
create function public.weekly_attention(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.weekly_attention(p_organisation_id) $$;

-- The company's switch.
create function private.set_weekly_pay(p_organisation_id uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_before boolean;
begin
  if not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or super admin switches weekly pay on or off.' using errcode = '42501';
  end if;
  select o.weekly_pay_enabled into v_before from public.organisations o
  where o.id = p_organisation_id for update;
  if not p_enabled and (exists (
    select 1 from public.worker_pay_exclusions e
    join public.workers w on w.organisation_id = e.organisation_id and w.id = e.worker_id
    where e.organisation_id = p_organisation_id and e.weekly
      and (w.end_date is null or w.end_date >= private.org_today(p_organisation_id))
      -- Weekly today, or from a later cycle.
      and private.pay_weekly(p_organisation_id, e.worker_id,
        greatest(e.effective_from, private.org_today(p_organisation_id)))
  ) or exists (select 1 from private.weekly_unpaid_days(p_organisation_id))) then
    raise exception 'People are still paid by the week, or have weekly days not yet paid. Pay those weeks and move everyone to monthly pay first.'
      using errcode = 'MLWK8';
  end if;
  if v_before is distinct from p_enabled then
    update public.organisations set weekly_pay_enabled = p_enabled where id = p_organisation_id;
    perform private.log_audit_impl(
      p_organisation_id, 'payroll.weekly_pay_set', 'organisations', p_organisation_id,
      jsonb_build_object('weekly_pay_enabled', v_before),
      jsonb_build_object('weekly_pay_enabled', p_enabled), null
    );
  end if;
end;
$$;
create function public.set_weekly_pay(p_organisation_id uuid, p_enabled boolean)
returns void language sql set search_path = ''
as $$ select private.set_weekly_pay(p_organisation_id, p_enabled) $$;

-- One person, from a monthly pay cycle's first day: every check of slice 12.4's record applies.
create function private.set_worker_weekly_pay(
  p_organisation_id uuid, p_worker_id uuid, p_weekly boolean, p_effective_from date
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_weekly is null then
    raise exception 'Choose weekly or monthly pay.' using errcode = '22023';
  end if;
  perform set_config('metalira.weekly', case when p_weekly then 'on' else '' end, true);
  perform private.set_worker_pay_exclusion(
    p_organisation_id, p_worker_id, p_weekly, p_effective_from,
    case when p_weekly then 'Paid by the week' else 'Back to monthly pay' end, false, false
  );
  perform set_config('metalira.weekly', '', true);
end;
$$;
create function public.set_worker_weekly_pay(
  p_organisation_id uuid, p_worker_id uuid, p_weekly boolean, p_effective_from date
)
returns void language sql set search_path = ''
as $$ select private.set_worker_weekly_pay(p_organisation_id, p_worker_id, p_weekly, p_effective_from) $$;

-- A week's run for everyone paid by the week and employed in it. Run again after it is approved, it
-- pays only what no payslip has paid (a day approved late).
create function private.create_weekly_run(p_organisation_id uuid, p_week_start date, p_pay_date date)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_payroll_preparer(p_organisation_id);
  v_end date := p_week_start + 6;
  v_workers uuid[];
  v_rule_set uuid;
  v_id uuid;
begin
  if not (select o.weekly_pay_enabled from public.organisations o where o.id = p_organisation_id) then
    raise exception 'Weekly pay is off for this company.' using errcode = 'MLWK1';
  end if;
  if p_week_start is null or p_pay_date is null or extract(isodow from p_week_start) <> 1
    or p_pay_date < p_week_start or p_pay_date > v_end + 14
    or p_week_start > private.org_today(p_organisation_id) then
    raise exception 'Choose a week by its Monday, and a pay date in it or up to 14 days after it.'
      using errcode = 'MLWK4';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('payroll_runs:' || p_organisation_id::text, 0));
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = p_organisation_id and r.off_cycle_reason = 'weekly'
      and r.period_start = p_week_start and r.status in ('draft', 'review') and r.discarded_at is null
  ) then
    raise exception 'That week already has a run that isn''t approved. Finish or discard it first.'
      using errcode = 'MLWK6';
  end if;
  select coalesce(array_agg(w.id order by w.id), '{}') into v_workers
  from public.workers w
  where w.organisation_id = p_organisation_id
    and w.start_date <= v_end and (w.end_date is null or w.end_date >= p_week_start)
    and private.pay_weekly_in(p_organisation_id, w.id, p_week_start, v_end);
  if cardinality(v_workers) = 0 then
    raise exception 'Nobody is paid by the week in that week.' using errcode = 'MLWK5';
  end if;
  if cardinality(v_workers) > 500 then
    raise exception 'Weekly pay takes up to 500 people.' using errcode = 'MLWK5';
  end if;
  perform private.ensure_tax_rule_set(p_organisation_id);
  select t.id into v_rule_set from private.tax_rule_set_on(p_organisation_id, p_pay_date) t;
  if v_rule_set is null then
    raise exception 'No payroll rules are in force on the pay date.' using errcode = '22023';
  end if;
  insert into public.payroll_runs (
    organisation_id, kind, period_start, period_end, pay_date, rule_set_id, prepared_by,
    off_cycle_reason, off_cycle_note
  )
  values (
    p_organisation_id, 'off_cycle', p_week_start, v_end, p_pay_date, v_rule_set, v_uid,
    'weekly', 'Weekly pay'
  )
  returning id into v_id;
  insert into public.payroll_run_workers (organisation_id, run_id, worker_id, created_by)
  select p_organisation_id, v_id, x, v_uid from unnest(v_workers) x;
  perform private.log_audit_long(
    p_organisation_id, 'payroll.run_created', 'payroll_runs', v_id, null,
    jsonb_build_object(
      'kind', 'off_cycle', 'off_cycle_reason', 'weekly', 'period_start', p_week_start,
      'period_end', v_end, 'pay_date', p_pay_date, 'rule_set_id', v_rule_set,
      'worker_ids', to_jsonb(v_workers)
    ),
    null
  );
  return v_id;
end;
$$;
create function public.create_weekly_run(p_organisation_id uuid, p_week_start date, p_pay_date date)
returns uuid language sql set search_path = ''
as $$ select private.create_weekly_run(p_organisation_id, p_week_start, p_pay_date) $$;

do $$
declare
  v_name text;
begin
  foreach v_name in array array[
    'weekly_attention(uuid)', 'set_weekly_pay(uuid, boolean)', 'set_worker_weekly_pay(uuid, uuid, boolean, date)',
    'create_weekly_run(uuid, date, date)'
  ] loop
    execute format('revoke all on function private.%s from public, anon', v_name);
    execute format('revoke all on function public.%s from public, anon', v_name);
    execute format('grant execute on function private.%s to authenticated', v_name);
    execute format('grant execute on function public.%s to authenticated', v_name);
  end loop;
end;
$$;

-- A weekly run pays only weekly people; its items are one week's (no instalments).
create function private.payroll_weekly_people_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = new.organisation_id and r.id = new.run_id
      and r.off_cycle_reason = 'weekly'
      and not private.pay_weekly_in(new.organisation_id, new.worker_id, r.period_start, r.period_end)
  ) then
    raise exception 'Someone on this run isn''t paid by the week.' using errcode = 'MLWK7';
  end if;
  return new;
end;
$$;
create trigger payroll_run_workers_weekly before insert on public.payroll_run_workers
  for each row execute function private.payroll_weekly_people_guard();
create trigger payslips_weekly before insert on public.payslips
  for each row execute function private.payroll_weekly_people_guard();
alter table public.payroll_run_workers enable always trigger payroll_run_workers_weekly;
alter table public.payslips enable always trigger payslips_weekly;

create function private.payroll_weekly_status_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.payslips s
    where s.organisation_id = new.organisation_id and s.run_id = new.id
      and not private.pay_weekly_in(new.organisation_id, s.worker_id, new.period_start, new.period_end)
  ) then
    raise exception 'Someone on this run is no longer paid by the week. Discard it and prepare the week again.'
      using errcode = 'MLWK7';
  end if;
  return new;
end;
$$;
create trigger payroll_runs_weekly before update of status on public.payroll_runs
  for each row
  when (new.off_cycle_reason = 'weekly' and new.status in ('review', 'approved')
    and new.status is distinct from old.status)
  execute function private.payroll_weekly_status_guard();
alter table public.payroll_runs enable always trigger payroll_runs_weekly;

create function private.payroll_weekly_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.instalment_count > 1 and exists (
    select 1 from public.payroll_runs r
    where r.organisation_id = new.organisation_id and r.id = new.run_id
      and r.off_cycle_reason = 'weekly'
  ) then
    raise exception 'A weekly run takes one-off items only. Add each week''s amount on its run.'
      using errcode = 'MLWK9';
  end if;
  return new;
end;
$$;
create trigger payroll_adjustments_weekly before insert on public.payroll_adjustments
  for each row execute function private.payroll_weekly_items_guard();
alter table public.payroll_adjustments enable always trigger payroll_adjustments_weekly;

revoke all on function private.payroll_weekly_people_guard(), private.payroll_weekly_status_guard(),
  private.payroll_weekly_items_guard() from public, anon, authenticated;

-- The definitions in force, patched once each (never an old body copied).
create function pg_temp.patch(p_function regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old) <> 1 then
    raise exception '%: expected exactly once: %', p_function, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

do $$
declare
  v_inputs constant regprocedure := 'private.payroll_run_inputs(uuid,date,uuid[],uuid)'::regprocedure;
begin
  -- 3.9: a weekly run's period is its own seven days, not a monthly cycle.
  perform pg_temp.patch(v_inputs, $old$  v_rota jsonb; -- 12.7
begin$old$, $new$  v_rota jsonb; -- 12.7
  v_weekly boolean := false; -- 3.9
begin$new$);
  perform pg_temp.patch(v_inputs,
    $old$  select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay_date
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  if v_start <> p_period_start then$old$,
    $new$  select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay_date
  from private.payroll_period_for(p_organisation_id, p_period_start) p;
  select true, r.period_start, r.period_end, r.pay_date into v_weekly, v_start, v_end, v_pay_date -- 3.9
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.id = p_run_id
    and r.off_cycle_reason = 'weekly' and r.period_start = p_period_start;
  v_weekly := coalesce(v_weekly, false);
  if not v_weekly then -- 3.9: the select above clears these when the run isn't weekly
    select p.period_start, p.period_end, p.pay_date into v_start, v_end, v_pay_date
    from private.payroll_period_for(p_organisation_id, p_period_start) p;
  end if;
  if v_start <> p_period_start then$new$);
  -- Weekly people are the ones left out of monthly pay.
  perform pg_temp.patch(v_inputs, $old$  if v_any_excluded then
    select$old$, $new$  if v_any_excluded and not v_weekly then -- 3.9
    select$new$);
  -- A week's run pays late days of their monthly time as arrears; a late weekly day is paid by
  -- running its week again. Its lines are only the days they were weekly.
  perform pg_temp.patch(v_inputs, $old$jsonb_build_object('arrears', a.arrears, 'cycles', a.cycles)$old$,
    $new$jsonb_build_object('arrears', case when v_weekly then coalesce(( -- 3.9
        select jsonb_agg(x.j order by x.n) from jsonb_array_elements(a.arrears) with ordinality x(j, n)
        where not private.pay_weekly(p_organisation_id, a.worker_id, (x.j ->> 'work_date')::date)
      ), '[]'::jsonb) else a.arrears end, 'cycles', a.cycles)$new$);
  perform pg_temp.patch(v_inputs, $old$              and l.work_date between v_context_from and v_end$old$,
    $new$              and l.work_date between v_context_from and v_end
              and (not v_weekly or private.pay_weekly(p_organisation_id, w.id, l.work_date)) -- 3.9$new$);

  -- Slice 12.4's guards: a weekly run is what pays the people they leave out.
  perform pg_temp.patch('private.pay_exclusion_row_guard()'::regprocedure,
    $old$and r.kind <> 'reversal'$old$,
    $new$and r.kind <> 'reversal' and r.off_cycle_reason is distinct from 'weekly'$new$);
  perform pg_temp.patch('private.payroll_runs_pay_exclusions()'::regprocedure,
    $old$  ) or exists (
    select 1 from public.payslips s
    where s.organisation_id = new.organisation_id and s.run_id = new.id$old$,
    $new$  ) or exists (
    select 1 from public.payslips s
    where s.organisation_id = new.organisation_id and s.run_id = new.id
      and new.off_cycle_reason is distinct from 'weekly' -- 3.9$new$);
end;
$$;

-- A weekly payslip carries a deduction on to the next week, as a whole run's does.
do $$
declare
  v_def text := pg_get_functiondef('private.save_payroll_results(uuid,uuid,uuid,jsonb,text)'::regprocedure);
  v_old constant text := $old$or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
        order by r.period_start desc, r.created_at desc$old$;
begin
  if position(v_old in v_def) = 0 then
    raise exception 'save_payroll_results: the carried deduction wasn''t found';
  end if;
  execute replace(v_def, v_old,
    $new$or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker', 'weekly')))
        order by r.period_start desc, r.created_at desc$new$);
end;
$$;

-- A cycle left to weekly runs was never "missed", paid outside or waiting to be settled (12.4).
do $$
begin
  perform pg_temp.patch('private.payroll_anomaly_severity(text)'::regprocedure,
    $old$'overpayment_window_passed',$old$, $new$'overpayment_window_passed', 'weekly_left_off',$new$);
  perform pg_temp.patch('private.pay_day_left_out(uuid,uuid,date)'::regprocedure,
    'where e.excluded', 'where e.excluded and not e.weekly');
  perform pg_temp.patch('private.payroll_unpaid_lines(uuid,uuid[],date,date,uuid)'::regprocedure,
    'where x.excluded', 'where x.excluded and not x.weekly');
  perform pg_temp.patch('private.pay_runs_left_out(uuid,uuid)'::regprocedure,
    'where e.excluded', 'where e.excluded and not e.weekly');
  perform pg_temp.patch('private.payroll_left_out_people(uuid,date,date,uuid)'::regprocedure,
    'e.worker_id, e.id, e.excluded', 'e.worker_id, e.id, e.excluded, e.weekly');
  perform pg_temp.patch('private.payroll_left_out_people(uuid,date,date,uuid)'::regprocedure,
    'select x.worker_id, x.id, c.approved_days, c.open_days, c.leave_days, c.earlier_days',
    'select x.worker_id, x.id, case when x.weekly then 0 else c.approved_days end,
    case when x.weekly then 0 else c.open_days end, case when x.weekly then 0 else c.leave_days end,
    case when x.weekly then 0 else c.earlier_days end');
  perform pg_temp.patch('private.payroll_brought_back(uuid,date,uuid)'::regprocedure,
    'where l.excluded', 'where l.excluded and not l.weekly');
  perform pg_temp.patch('private.payroll_brought_back(uuid,date,uuid)'::regprocedure,
    'where v_left.id is not null and e.excluded',
    'where v_left.id is not null and e.excluded and not e.weekly');
end;
$$;

-- The worker app says they're paid by the week, not that they're paid outside Metalira.
do $$
begin
  perform pg_temp.patch('private.my_pay_estimate_inputs(uuid)'::regprocedure,
    'elsif private.pay_excluded(p_organisation_id, v_worker.id, v_start)',
    'elsif private.pay_weekly(p_organisation_id, v_worker.id, v_start) then -- 3.9
    v_state := ''weekly'';
  elsif private.pay_excluded(p_organisation_id, v_worker.id, v_start)');
end;
$$;

-- Approval counts a weekly payslip's year in weeks, as the server did (src/lib/payroll/ytd.ts).
create function private.payroll_ytd_weeks(
  p_organisation_id uuid, p_worker_id uuid, p_pay_date date, p_run_id uuid
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  -- Distinct weeks paid, this run's included: a week run again counts once.
  select least(52, count(distinct r.period_start))::integer
  from (select x.period_start from public.payroll_runs x
      where x.organisation_id = p_organisation_id and x.id = p_run_id
    union all
    select x.period_start
    from public.payslips o
    join public.payroll_runs x on x.organisation_id = o.organisation_id and x.id = o.run_id
    where o.organisation_id = p_organisation_id and o.worker_id = p_worker_id and o.run_id <> p_run_id
      and x.off_cycle_reason = 'weekly' and x.status in ('approved', 'released')
      and extract(year from x.pay_date) = extract(year from p_pay_date)
      and not (o.employment_type = 'daily' and exists (
        select 1 from public.tax_rule_sets t
        where t.organisation_id = x.organisation_id and t.id = x.rule_set_id
          and t.rules ->> 'daily_workers_exempt' = 'true'
      ))
  ) r
$$;
revoke all on function private.payroll_ytd_weeks(uuid, uuid, date, uuid) from public, anon, authenticated;

do $$
begin
  perform pg_temp.patch('private.approve_payroll_run(uuid,uuid)'::regprocedure,
    $old$<> private.payroll_ytd_months(p_organisation_id, m.worker_id, v_run.pay_date, p_run_id)::text$old$,
    $new$<> (case when v_run.off_cycle_reason = 'weekly' -- 3.9
          then private.payroll_ytd_weeks(p_organisation_id, m.worker_id, v_run.pay_date, p_run_id)
          else private.payroll_ytd_months(p_organisation_id, m.worker_id, v_run.pay_date, p_run_id)
        end)::text$new$);
end;
$$;

insert into private.audit_database_events (name) values ('payroll.weekly_pay_set');
