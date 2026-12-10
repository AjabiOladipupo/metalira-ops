-- Slice 7.0: labour cost by site (docs/PHASE_7.md "Definitions", the 7.0 row and "What 7.0
-- built"; CLAUDE.md rules 1, 2 and 9). No new table, no write.
--
-- 1. `private.labour_bucket(site_id, site_kind)`: which bucket an approved day goes to: `site` (a
--    client site), `office` (an office, overhead: no site, no contract) or `unallocated` (no site).
-- 2. `private.labour_cost_split(cost, fallback_month, lines)`: one payslip's loaded cost shared
--    across its period's approved days by minutes (worked + overtime), by calendar month, bucket,
--    site and contract, with largest-remainder rounding (5.x's `private.allocate_kobo`, ties to
--    the earlier bucket in "C" order of `month|bucket|site|contract`), so the shares add up to the
--    cost exactly. No minutes: the whole cost in one `unallocated` bucket in `fallback_month`.
--    Mirrors src/lib/revenue/labour.ts (`splitPayslipCost`); both run
--    fixtures/revenue/labour-split.json (tests/unit/revenue and tests/rls/labour-cost.test.ts).
-- 3. `labour_cost_lines(organisation, from, to)` (public invoker wrapper over a private definer,
--    as `payroll_inputs`): per worker, month, bucket, site and contract, the approved minutes and
--    the loaded labour cost.
--    * Actual: each payslip of a released regular or off-cycle run (any reason) whose period
--      overlaps the range. Its `employer_cost_kobo` already is gross + employer pension + NSITF +
--      ITF (the payslips_employer_cost check), worked out by the engine when the run was saved:
--      nothing is added here. Shared by approved minutes in the run's own period; only months in
--      the range are returned. Released runs never change, and a reversed run's status is
--      'reversed', so a reversal drops out of actual cost.
--    * Estimate: approved days not paid by a released run, bucketed and summed with `cost_kobo`
--      null and the whole pay period returned (months outside the range too). A day is paid when a
--      standing source (payslip_sources, stands) of a released payslip names it, or when it falls
--      in the period of a worker's released regular, final-pay or missed-worker payslip (those pay
--      the whole period, office days included). A day's pay period is its timesheet's (the period
--      it was recorded in), never today's cycle setting. The server prices each worker's period
--      with the payroll engine (`calculateRun` preview: the pay rate in force, the dated rule set's
--      employer rates) and shares it with labour.ts, then drops months outside the range
--      (src/server/revenue/labour-cost.ts). No pay maths in SQL (decision 5).
--    The range is widened to whole months: at most 12 of them (22023).
--    Paging (review H1): rows come ordered by `line_key` (unique, "C" order); `p_after` returns
--    the rows after a key and `p_limit` caps a page, so the server reads every row past the API's
--    1,000-row cap (src/server/supabase/read-all.ts).
--
-- Readers: owner, super admin, HR and Finance, with the Payroll area shown
-- (`private.require_payroll_reader`: the people who see pay on screen). Everyone else, and other
-- companies, get 42501. The definer reads payslips, timesheet days and Work Units the readers can't
-- all read under RLS (Finance has no timesheet days, HR no Work Units), and returns only ids,
-- minutes and kobo: no names, no personal numbers.

-- ---------------------------------------------------------------------------
-- 1. The bucket of a day
-- ---------------------------------------------------------------------------

create function private.labour_bucket(p_site_id uuid, p_site_kind text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_site_id is null then 'unallocated'
    when p_site_kind = 'office' then 'office'
    else 'site'
  end
$$;

revoke all on function private.labour_bucket(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. One payslip's cost shared across its days
-- ---------------------------------------------------------------------------

-- p_lines: a jsonb array of {workDate, siteId, siteKind, contractId, minutes}.
create function private.labour_cost_split(p_cost bigint, p_fallback_month date, p_lines jsonb)
returns table (
  month date,
  bucket text,
  site_id uuid,
  contract_id uuid,
  minutes bigint,
  cost_kobo bigint
)
language plpgsql
immutable
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_months date[];
  v_buckets text[];
  v_sites uuid[];
  v_contracts uuid[];
  v_minutes bigint[];
  v_parts bigint[];
begin
  if p_cost is null or p_cost < 0 or p_fallback_month is null then
    raise exception 'labour_cost_split: a cost of 0 or more and a month are needed.'
      using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'labour_cost_split: lines must be an array.' using errcode = '22023';
  end if;

  with l as (
    select
      (e ->> 'workDate')::date as d,
      private.labour_bucket((e ->> 'siteId')::uuid, e ->> 'siteKind') as b,
      (e ->> 'siteId')::uuid as s,
      (e ->> 'contractId')::uuid as c,
      (e ->> 'minutes')::bigint as m
    from jsonb_array_elements(p_lines) as e
  ),
  g as (
    select
      date_trunc('month', l.d)::date as mo,
      l.b,
      case when l.b = 'site' then l.s end as s,
      case when l.b = 'site' then l.c end as c,
      sum(l.m)::bigint as m
    from l
    where l.m > 0
    group by 1, 2, 3, 4
  ),
  k as (
    select g.*,
      to_char(g.mo, 'YYYY-MM-DD') || '|' || g.b || '|' || coalesce(g.s::text, '') || '|'
        || coalesce(g.c::text, '') as sort_key
    from g
  )
  select
    array_agg(k.mo order by k.sort_key collate "C"),
    array_agg(k.b order by k.sort_key collate "C"),
    array_agg(k.s order by k.sort_key collate "C"),
    array_agg(k.c order by k.sort_key collate "C"),
    array_agg(k.m order by k.sort_key collate "C")
  into v_months, v_buckets, v_sites, v_contracts, v_minutes
  from k;

  if v_minutes is null then
    return query select date_trunc('month', p_fallback_month)::date, 'unallocated'::text,
      null::uuid, null::uuid, 0::bigint, p_cost;
    return;
  end if;

  v_parts := private.allocate_kobo(p_cost, v_minutes);
  return query
    select u.mo, u.b, u.s, u.c, u.m, u.p
    from unnest(v_months, v_buckets, v_sites, v_contracts, v_minutes, v_parts)
      as u(mo, b, s, c, m, p);
end;
$$;

revoke all on function private.labour_cost_split(bigint, date, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The read
-- ---------------------------------------------------------------------------

create function private.labour_cost_lines(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_after text default null,
  p_limit integer default null
)
returns table (
  line_key text,
  worker_id uuid,
  month date,
  bucket text,
  site_id uuid,
  contract_id uuid,
  period_start date,
  period_end date,
  approved_minutes bigint,
  cost_kobo bigint,
  basis text,
  run_id uuid,
  currency text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_from date;
  v_to date;
  v_lo date;
  v_hi date;
begin
  perform private.require_payroll_reader(p_organisation_id);
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a start on or before the end.' using errcode = '22023';
  end if;
  v_from := date_trunc('month', p_from)::date;
  v_to := (date_trunc('month', p_to) + interval '1 month')::date - 1;
  -- At most 12 whole months (review L5).
  if v_to >= (v_from + interval '12 months')::date then
    raise exception 'Choose 12 months or less.' using errcode = '22023';
  end if;
  if p_limit is not null and (p_limit < 1 or p_limit > 1000) then
    raise exception 'A page is 1 to 1,000 rows.' using errcode = '22023';
  end if;
  -- Pay periods are at most a month long: days this far out cover every period that overlaps.
  v_lo := v_from - 62;
  v_hi := v_to + 62;

  return query
  with lines as (
    select
      l.id as lid,
      l.worker_id as w,
      l.work_date as d,
      l.site_id as s,
      st.kind as k,
      wu.contract_id as c,
      t.period_start as tps,
      t.period_end as tpe,
      (l.worked_minutes + l.ot_minutes)::bigint as m
    from public.timesheet_lines l
    join public.timesheets t
      on t.organisation_id = l.organisation_id and t.id = l.timesheet_id
    left join public.sites st
      on st.organisation_id = l.organisation_id and st.id = l.site_id
    left join public.work_units wu
      on wu.organisation_id = l.organisation_id
      and wu.timesheet_line_id = l.id
      and wu.status = 'approved'
    where l.organisation_id = p_organisation_id
      and l.status = 'approved'
      and l.work_date between v_lo and v_hi
      and l.worked_minutes + l.ot_minutes > 0
  ),
  slips as (
    select
      r.id as rid,
      r.period_start as ps,
      r.period_end as pe,
      p.worker_id as w,
      p.employer_cost_kobo as cost,
      (r.kind = 'regular' or r.off_cycle_reason in ('final_pay', 'missed_worker')) as full_pay
    from public.payroll_runs r
    join public.payslips p on p.organisation_id = r.organisation_id and p.run_id = r.id
    where r.organisation_id = p_organisation_id
      and r.status = 'released'
      and r.kind in ('regular', 'off_cycle')
      and r.period_start <= v_hi
      and r.period_end >= v_lo
  ),
  actual as (
    select sl.w, sl.ps, sl.pe, sl.rid, x.month as mo, x.bucket as b, x.site_id as s,
      x.contract_id as c, x.minutes as m, x.cost_kobo as kobo
    from slips sl
    cross join lateral private.labour_cost_split(
      sl.cost,
      date_trunc('month', sl.pe)::date,
      coalesce(
        (
          select jsonb_agg(jsonb_build_object(
            'workDate', li.d, 'siteId', li.s, 'siteKind', li.k, 'contractId', li.c, 'minutes', li.m
          ))
          from lines li
          where li.w = sl.w and li.d between sl.ps and sl.pe
        ),
        '[]'::jsonb
      )
    ) as x
    where sl.ps <= v_to and sl.pe >= v_from
  ),
  open_days as (
    select li.*
    from lines li
    where li.tps <= v_to
      and li.tpe >= v_from
      -- Paid by name: a standing source of a released payslip (review L1).
      and not exists (
        select 1
        from public.payslip_sources ps
        join public.payroll_runs r on r.organisation_id = ps.organisation_id and r.id = ps.run_id
        where ps.organisation_id = p_organisation_id
          and ps.source_kind = 'timesheet_line'
          and ps.source_id = li.lid
          and ps.stands
          and r.status = 'released'
      )
      -- Paid with the whole period (salary, office days).
      and not exists (
        select 1 from slips sl
        where sl.full_pay and sl.w = li.w and li.d between sl.ps and sl.pe
      )
  ),
  estimate as (
    select
      o.w,
      o.tps as ps,
      o.tpe as pe,
      date_trunc('month', o.d)::date as mo,
      private.labour_bucket(o.s, o.k) as b,
      case when private.labour_bucket(o.s, o.k) = 'site' then o.s end as s,
      case when private.labour_bucket(o.s, o.k) = 'site' then o.c end as c,
      sum(o.m)::bigint as m
    from open_days o
    group by 1, 2, 3, 4, 5, 6, 7
  ),
  rows_out as (
    select a.w, a.mo, a.b, a.s, a.c, a.ps, a.pe, a.m, a.kobo, 'actual'::text as basis, a.rid
    from actual a
    where a.mo between v_from and v_to
    union all
    select e.w, e.mo, e.b, e.s, e.c, e.ps, e.pe, e.m, null::bigint, 'estimate'::text, null::uuid
    from estimate e
  ),
  keyed as (
    select o.*,
      o.basis || '|' || to_char(o.ps, 'YYYY-MM-DD') || '|' || o.w::text || '|'
        || coalesce(o.rid::text, '') || '|' || to_char(o.mo, 'YYYY-MM-DD') || '|' || o.b || '|'
        || coalesce(o.s::text, '') || '|' || coalesce(o.c::text, '') as k
    from rows_out o
  )
  select kk.k, kk.w, kk.mo, kk.b, kk.s, kk.c, kk.ps, kk.pe, kk.m, kk.kobo, kk.basis, kk.rid,
    'NGN'::text
  from keyed kk
  where p_after is null or kk.k collate "C" > p_after collate "C"
  order by kk.k collate "C"
  limit p_limit;
end;
$$;

revoke all on function private.labour_cost_lines(uuid, date, date, text, integer) from public, anon;
grant execute on function private.labour_cost_lines(uuid, date, date, text, integer)
  to authenticated, service_role;

create function public.labour_cost_lines(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_after text default null,
  p_limit integer default null
)
returns table (
  line_key text,
  worker_id uuid,
  month date,
  bucket text,
  site_id uuid,
  contract_id uuid,
  period_start date,
  period_end date,
  approved_minutes bigint,
  cost_kobo bigint,
  basis text,
  run_id uuid,
  currency text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.labour_cost_lines(p_organisation_id, p_from, p_to, p_after, p_limit)
$$;

revoke all on function public.labour_cost_lines(uuid, date, date, text, integer) from public, anon;
grant execute on function public.labour_cost_lines(uuid, date, date, text, integer)
  to authenticated, service_role;

comment on function public.labour_cost_lines(uuid, date, date, text, integer) is
  'Slice 7.0: loaded labour cost (gross + employer pension + NSITF + ITF) per worker, month, site and contract. Actual rows share a released payslip''s employer_cost_kobo by approved minutes (largest remainder); estimate rows carry minutes only and are priced by the server with the payroll engine. Paged by line_key. Owner, super admin, HR and Finance with Payroll shown.';
