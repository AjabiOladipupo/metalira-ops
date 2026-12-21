-- Slice 11.15: measuring the first days (docs/PHASE_11.md "11.15", docs/ADMIN_PORTAL.md). In the
-- admin portal, per customer company: the days from sign-up to the first site, the first roster
-- published, the first clock-in, the first invoice posted and the first payroll released, and a
-- monthly funnel on the overview. Worked out from data the app already keeps (dates and counts
-- only, no tracking service, no personal data): no table, no column, no write.
--
-- 1. Three indexes, so each "first" is one index probe for a company (not a scan of the table):
--    roster publications and posted invoices by company and time. Punches, payroll runs and sites
--    already have a company-prefixed index.
-- 2. private.platform_admin_milestones(company): the five dates of one company. Closed to every
--    signed-in role; only the definer below calls it.
-- 3. private.platform_admin_activation(company, months) behind public.platform_admin_activation:
--    with a company, that company's five dates (the customer page); with none, the funnel by
--    sign-up month for the last p_months months (1 to 24, default 12), every company the portal
--    counts (AP.2's rule: test-labelled companies are left out), for the overview. Like AP.2's
--    reads: any active admin at aal2 (the 'read' capability); Lira refused (MLPA0); anyone else,
--    or an aal1 session, refused (MLPA1); a single company the admin belongs to is refused
--    (MLPAC, as the customer page); no such company (MLPAI). The funnel is a count across
--    companies, so it needs no own-company refusal.
--
-- Days are whole calendar days in Lagos time (Lagos has no daylight saving) from the sign-up date
-- to the milestone's date; a milestone dated before sign-up counts as day 0. A company is counted
-- in a window of N days only once it is N days old, so a company that signed up yesterday never
-- lowers the "within 7 days" rate. src/lib/admin/activation.ts works the same days and rates out
-- from these counts; tests/rls/platform-admin-activation.test.ts pins the two together.
--
-- "First site" is the first site that is not the company's Head office (the office every company
-- gets on sign-up: its earliest office) and not a services company's hidden "No fixed site".
-- "First clock-in" is the first punch of kind 'in' (by its server-corrected time, own or crew).
-- "First payroll released" is the first run that was released and not discarded.
--
-- No new refusal code: MLPA0, MLPA1, MLPAC and MLPAI are AP.1 to AP.3's.

-- ---------------------------------------------------------------------------------------------
-- 1. Indexes
-- ---------------------------------------------------------------------------------------------

create index roster_publications_org_published_idx
  on public.roster_publications (organisation_id, published_at);

create index invoices_org_posted_idx
  on public.invoices (organisation_id, posted_at)
  where lifecycle = 'posted';

-- ---------------------------------------------------------------------------------------------
-- 2. One company's five dates
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_milestones(p_organisation_id uuid)
returns table (
  first_site_at timestamptz,
  first_roster_at timestamptz,
  first_clock_in_at timestamptz,
  first_invoice_at timestamptz,
  first_payroll_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select s.created_at
     from public.sites s
     where s.organisation_id = p_organisation_id
       and not s.is_placeholder
       and s.id is distinct from (
         select h.id from public.sites h
         where h.organisation_id = p_organisation_id and h.kind = 'office'
         order by h.created_at, h.id
         limit 1
       )
     order by s.created_at, s.id
     limit 1),
    (select r.published_at
     from public.roster_publications r
     where r.organisation_id = p_organisation_id
     order by r.published_at
     limit 1),
    (select p.recorded_at
     from public.punches p
     where p.organisation_id = p_organisation_id and p.kind = 'in'
     order by p.recorded_at
     limit 1),
    (select i.posted_at
     from public.invoices i
     where i.organisation_id = p_organisation_id and i.lifecycle = 'posted'
     order by i.posted_at
     limit 1),
    (select pr.released_at
     from public.payroll_runs pr
     where pr.organisation_id = p_organisation_id
       and pr.released_at is not null and pr.discarded_at is null
     order by pr.released_at
     limit 1)
$$;

revoke all on function private.platform_admin_milestones(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. The read
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_activation(
  p_company_id uuid default null,
  p_months integer default 12
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := private.subscription_today();
  v_months integer := greatest(1, least(coalesce(p_months, 12), 24));
  v_first date;
  v_org public.organisations;
  v_ms record;
  v_cohorts jsonb;
begin
  perform private.platform_admin_assert('read');

  -- One company: the customer page's block.
  if p_company_id is not null then
    select o.* into v_org from private.platform_admin_companies_all() o where o.id = p_company_id;
    if not found then
      raise exception 'No such company.' using errcode = 'MLPAI';
    end if;
    perform private.platform_admin_assert_outside(p_company_id);
    select * into v_ms from private.platform_admin_milestones(p_company_id);
    return jsonb_build_object(
      'today', v_today,
      'organisation_id', v_org.id,
      'signed_up_at', v_org.created_at,
      'first_site_at', v_ms.first_site_at,
      'first_roster_at', v_ms.first_roster_at,
      'first_clock_in_at', v_ms.first_clock_in_at,
      'first_invoice_at', v_ms.first_invoice_at,
      'first_payroll_at', v_ms.first_payroll_at
    );
  end if;

  -- Every company the portal counts: the funnel by sign-up month.
  v_first := (date_trunc('month', v_today::timestamp) - make_interval(months => v_months - 1))::date;

  with c as (
    select o.id,
      (o.created_at at time zone 'Africa/Lagos')::date as signed_on
    from private.platform_admin_companies() o
    where (o.created_at at time zone 'Africa/Lagos')::date >= v_first
  ),
  x as (
    select c.id,
      date_trunc('month', c.signed_on::timestamp)::date as month,
      v_today - c.signed_on as age,
      (m.first_site_at at time zone 'Africa/Lagos')::date - c.signed_on as d_site,
      (m.first_roster_at at time zone 'Africa/Lagos')::date - c.signed_on as d_roster,
      (m.first_clock_in_at at time zone 'Africa/Lagos')::date - c.signed_on as d_clock,
      (m.first_invoice_at at time zone 'Africa/Lagos')::date - c.signed_on as d_invoice,
      (m.first_payroll_at at time zone 'Africa/Lagos')::date - c.signed_on as d_payroll
    from c
    cross join lateral private.platform_admin_milestones(c.id) m
  ),
  e as (
    select x.month,
      count(*) as signed_up,
      count(*) filter (where x.d_site is not null) as first_site,
      count(*) filter (where x.d_roster is not null) as first_roster,
      count(*) filter (where x.d_clock is not null) as first_clock_in,
      count(*) filter (where x.d_invoice is not null) as first_invoice,
      count(*) filter (where x.d_payroll is not null) as first_payroll
    from x
    group by x.month
  ),
  w as (
    select x.month, n.n,
      count(*) filter (where x.age >= n.n) as eligible,
      count(*) filter (where x.age >= n.n and x.d_site <= n.n) as first_site,
      count(*) filter (where x.age >= n.n and x.d_roster <= n.n) as first_roster,
      count(*) filter (where x.age >= n.n and x.d_clock <= n.n) as first_clock_in,
      count(*) filter (where x.age >= n.n and x.d_invoice <= n.n) as first_invoice,
      count(*) filter (where x.age >= n.n and x.d_payroll <= n.n) as first_payroll
    from x
    cross join (values (7), (14), (30)) as n (n)
    group by x.month, n.n
  ),
  wj as (
    select w.month,
      jsonb_object_agg(w.n::text, jsonb_build_object(
        'eligible', w.eligible,
        'first_site', w.first_site,
        'first_roster', w.first_roster,
        'first_clock_in', w.first_clock_in,
        'first_invoice', w.first_invoice,
        'first_payroll', w.first_payroll
      )) as windows
    from w
    group by w.month
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', ms.month,
      'signed_up', coalesce(e.signed_up, 0),
      'ever', jsonb_build_object(
        'first_site', coalesce(e.first_site, 0),
        'first_roster', coalesce(e.first_roster, 0),
        'first_clock_in', coalesce(e.first_clock_in, 0),
        'first_invoice', coalesce(e.first_invoice, 0),
        'first_payroll', coalesce(e.first_payroll, 0)
      ),
      'windows', coalesce(wj.windows, '{}'::jsonb)
    ) order by ms.month), '[]'::jsonb)
  into v_cohorts
  from (
    select generate_series(
      v_first::timestamp, date_trunc('month', v_today::timestamp), interval '1 month'
    )::date as month
  ) ms
  left join e on e.month = ms.month
  left join wj on wj.month = ms.month;

  return jsonb_build_object('today', v_today, 'cohorts', v_cohorts);
end;
$$;

revoke all on function private.platform_admin_activation(uuid, integer) from public, anon;
grant execute on function private.platform_admin_activation(uuid, integer) to authenticated;

create function public.platform_admin_activation(
  p_company_id uuid default null,
  p_months integer default 12
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.platform_admin_activation(p_company_id, p_months) $$;

revoke all on function public.platform_admin_activation(uuid, integer) from public, anon;
grant execute on function public.platform_admin_activation(uuid, integer) to authenticated;
