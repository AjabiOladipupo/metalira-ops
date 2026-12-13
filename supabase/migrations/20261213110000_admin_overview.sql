-- Slice AP.2: the admin portal's overview and customers, read only (docs/ADMIN_PORTAL.md
-- "What AP.2 built"). Every read is a private definer behind a public invoker wrapper; each
-- starts with private.platform_admin_assert (which refuses Lira, MLPA0, and anyone who isn't an
-- admin at aal2 now, MLPA1). Company-level details and counts only: no worker names, pay, bank
-- details, ID numbers, locations or selfies; the customer owner's name and email for contact.
--
-- 1. Customers lost with a reason (owner, 13 Dec 2026, update 1): company_closures.reason, chosen
--    when an owner closes the account (close_company gains p_reason), and private.company_departures,
--    Metalira's own copy of each closure (no organisation_id column, so 9.2's deletion of a company's
--    data leaves it, as private.metalira_sales_ledger).
-- 2. private.metalira_sales_ledger.invoice_kind, filled on insert from the invoice, so Lira pack
--    income stays apart after a company's data is deleted.
-- 3. platform_admin_overview(): counts by subscription status, sign-ups by week and month, customers
--    lost by month with reasons, Lira questions by month, and (owner and billing admins only) revenue.
-- 4. platform_admin_customers(...): the customer list with the raw counts the health score and the
--    at-risk flags are worked out from (src/lib/admin/health.ts).
-- 5. platform_admin_customer(id): one company; refused on a company the admin belongs to (MLPAC);
--    each view is written to the platform log (customer.viewed).
--
-- Refusals: MLPAI no such company; MLCLB a closure reason not on the list.

-- ---------------------------------------------------------------------------------------------
-- 1. Customers lost, with a reason
-- ---------------------------------------------------------------------------------------------

alter table public.company_closures
  add column reason text
    constraint company_closures_reason_value check (
      reason is null or reason in (
        'too_expensive', 'missing_features', 'not_using', 'moved_elsewhere', 'business_closed',
        'support_or_reliability', 'other'
      )
    );

comment on column public.company_closures.reason is
  'Slice AP.2: why the owner closed the account, chosen from a list (no free text). Null on closures made before AP.2.';

-- The guard from 9.2, restated: the reason is kept as chosen too.
create or replace function private.company_closures_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A closure is kept.' using errcode = 'MLCL6';
  end if;
  if old.cancelled_at is not null
    or new.cancelled_at is null
    or new.id is distinct from old.id
    or new.organisation_id is distinct from old.organisation_id
    or new.closed_by is distinct from old.closed_by
    or new.closed_at is distinct from old.closed_at
    or new.closed_on is distinct from old.closed_on
    or new.deletion_due_on is distinct from old.deletion_due_on
    or new.reason is distinct from old.reason then
    raise exception 'A closure is only ever reopened, once.' using errcode = 'MLCL6';
  end if;
  return new;
end;
$$;

revoke all on function private.company_closures_guard() from public, anon, authenticated;

-- close_company gains the reason (optional in the database so earlier callers keep working; the
-- screen requires one). The body is 9.2's, line for line, plus the reason.
drop function public.close_company(uuid);
drop function private.close_company(uuid);

create function private.close_company(p_organisation_id uuid, p_reason text default null)
returns table (closure_id uuid, closed_on date, deletion_due_on date)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.assert_closure_owner(p_organisation_id);
  v_today date;
  v_id uuid;
begin
  if p_reason is not null and p_reason not in (
    'too_expensive', 'missing_features', 'not_using', 'moved_elsewhere', 'business_closed',
    'support_or_reliability', 'other'
  ) then
    raise exception 'Choose a reason from the list.' using errcode = 'MLCLB';
  end if;
  -- Review fix L1: as FP.3's solo path, no closing within 14 days of a password reset or an
  -- emailed sign-in link (a stolen inbox can't close the account). Reopening isn't held back.
  if private.solo_recent_recovery(v_uid) then
    raise exception 'You reset your password or signed in with an emailed link in the last 14 days. Close the account after that.'
      using errcode = 'MLCLA';
  end if;
  perform 1 from public.organisations o where o.id = p_organisation_id for update;
  if exists (
    select 1 from public.company_closures c
    where c.organisation_id = p_organisation_id and c.cancelled_at is null
  ) then
    raise exception 'The account is already closed.' using errcode = 'MLCL3';
  end if;
  select (now() at time zone coalesce(o.timezone, 'Africa/Lagos'))::date into v_today
  from public.organisations o where o.id = p_organisation_id;
  insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on, reason)
  values (p_organisation_id, v_uid, v_today, (v_today + interval '3 months')::date, p_reason)
  returning id into v_id;
  return query select v_id, v_today, (v_today + interval '3 months')::date;
end;
$$;

revoke all on function private.close_company(uuid, text) from public, anon, service_role;
grant execute on function private.close_company(uuid, text) to authenticated;

create function public.close_company(p_organisation_id uuid, p_reason text default null)
returns table (closure_id uuid, closed_on date, deletion_due_on date)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.close_company(p_organisation_id, p_reason)
$$;

revoke all on function public.close_company(uuid, text) from public, anon, service_role;
grant execute on function public.close_company(uuid, text) to authenticated;

-- Metalira's own record of each closure. No organisation_id column on purpose
-- (subject_organisation_id, no foreign key): 9.2's deletion of the company's data leaves it, so the
-- monthly count of customers lost stays true after the data is gone. Company id, dates and the
-- reason code only.
create table private.company_departures (
  closure_id uuid primary key,
  subject_organisation_id uuid not null,
  closed_on date not null,
  closed_at timestamptz not null,
  reason text,
  reopened_at timestamptz
);

revoke all on table private.company_departures from public, anon, authenticated, service_role;

create function private.company_departures_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and old.reopened_at is null and new.reopened_at is not null
    and (to_jsonb(new) - 'reopened_at') = (to_jsonb(old) - 'reopened_at')
  then
    return new;
  end if;
  raise exception 'A departure is kept as written; only its reopening is recorded, once.'
    using errcode = 'MLCL6';
end;
$$;

revoke all on function private.company_departures_guard() from public, anon, authenticated;

-- The table has no organisation_id, so 9.2's deletion never deletes from it and the bypass below
-- never opens anything; it is there because every trigger that fires on DELETE must carry it (the
-- deletion bypass test in tests/rls/data-export.test.ts).
create trigger company_departures_guard before update or delete on private.company_departures
  for each row
  when (not private.deleting_company())
  execute function private.company_departures_guard();
create trigger company_departures_no_truncate before truncate on private.company_departures
  for each statement execute function private.append_only_no_truncate();
alter table private.company_departures enable always trigger company_departures_guard;
alter table private.company_departures enable always trigger company_departures_no_truncate;

create function private.company_closures_departure()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into private.company_departures (
      closure_id, subject_organisation_id, closed_on, closed_at, reason, reopened_at
    ) values (new.id, new.organisation_id, new.closed_on, new.closed_at, new.reason, new.cancelled_at)
    on conflict (closure_id) do nothing;
  elsif new.cancelled_at is not null and old.cancelled_at is null then
    update private.company_departures d
    set reopened_at = new.cancelled_at
    where d.closure_id = new.id and d.reopened_at is null;
  end if;
  return null;
end;
$$;

revoke all on function private.company_closures_departure() from public, anon, authenticated;

create trigger company_closures_departure after insert or update on public.company_closures
  for each row execute function private.company_closures_departure();
-- Review L6: fires under any replication role too (as the closure's own guard).
alter table public.company_closures enable always trigger company_closures_departure;

-- Closures made before AP.2 (no reason recorded).
insert into private.company_departures (
  closure_id, subject_organisation_id, closed_on, closed_at, reason, reopened_at
)
select c.id, c.organisation_id, c.closed_on, c.closed_at, c.reason, c.cancelled_at
from public.company_closures c
on conflict (closure_id) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 2. The ledger keeps the invoice's kind
-- ---------------------------------------------------------------------------------------------

alter table private.metalira_sales_ledger
  add column invoice_kind text
    constraint metalira_sales_ledger_invoice_kind check (
      invoice_kind is null or invoice_kind in ('subscription', 'extra_workers', 'lira_pack')
    );

create function private.metalira_sales_ledger_kind()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.invoice_kind is null then
    select i.kind into new.invoice_kind
    from public.subscription_invoices i
    where i.number = new.invoice_number;
  end if;
  return new;
end;
$$;

revoke all on function private.metalira_sales_ledger_kind() from public, anon, authenticated;

create trigger metalira_sales_ledger_kind before insert on private.metalira_sales_ledger
  for each row execute function private.metalira_sales_ledger_kind();
alter table private.metalira_sales_ledger enable always trigger metalira_sales_ledger_kind;

-- Review L2: rows written before AP.2 keep invoice_kind null. The ledger's 9.4 guard
-- (subscription_kept_as_written, ENABLE ALWAYS) has no bypass for an update, and this migration
-- doesn't open one, so they are not backfilled: the revenue reads fall back to the invoice's own
-- kind while the company's data exists (every such row is a sandbox row today, so no live figure
-- depends on it). docs/ADMIN_PORTAL.md "Review fixes (AP.2)".

-- ---------------------------------------------------------------------------------------------
-- 3. Shared pieces
-- ---------------------------------------------------------------------------------------------

-- The companies the portal counts. Test accounts are left out once AP.3 adds customer labels
-- (the "test" label); until then every company counts. Keep every AP.2 read going through here.
create function private.platform_admin_companies()
returns setof public.organisations
language sql
stable
security definer
set search_path = ''
as $$
  select o.* from public.organisations o
$$;

revoke all on function private.platform_admin_companies() from public, anon, authenticated;

-- A sum of kobo (whole numbers) as a JSON string: kobo never goes through a JSON number.
create function private.platform_admin_kobo(p numeric)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select to_jsonb(coalesce(p, 0)::bigint::text)
$$;

revoke all on function private.platform_admin_kobo(numeric) from public, anon, authenticated;

-- A month's recurring revenue from one subscription invoice: monthly as invoiced (before VAT),
-- annual as a twelfth, rounded half up per invoice before summing (integer kobo).
create function private.platform_admin_monthly_kobo(p_cycle text, p_net bigint)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case when p_cycle = 'annual' then (p_net + 6) / 12 else p_net end
$$;

revoke all on function private.platform_admin_monthly_kobo(text, bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The overview
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_first date;
  v_week date;
  v_statuses jsonb;
  v_signups jsonb;
  v_weeks jsonb;
  v_lost jsonb;
  v_lira jsonb;
  v_revenue jsonb := null;
  v_to_review bigint;
begin
  perform private.platform_admin_assert('read');
  v_today := private.subscription_today();
  v_first := (date_trunc('month', v_today) - interval '11 months')::date;
  v_week := (date_trunc('week', v_today) - interval '11 weeks')::date;

  with c as (
    select o.id, s.status, s.trial_ends_on,
      exists (
        select 1 from public.company_closures cl
        where cl.organisation_id = o.id and cl.cancelled_at is null
      ) as closing
    from private.platform_admin_companies() o
    left join public.company_subscriptions s on s.organisation_id = o.id
  )
  select jsonb_build_object(
    'total', count(*),
    'trialing', count(*) filter (where not closing and status = 'trialing'),
    'trial_ending_7', count(*) filter (
      where not closing and status = 'trialing' and trial_ends_on - v_today between 0 and 7),
    'active', count(*) filter (where not closing and status = 'active'),
    'past_due', count(*) filter (where not closing and status = 'past_due'),
    'grace', count(*) filter (where not closing and status = 'grace'),
    'read_only', count(*) filter (where not closing and status = 'read_only'),
    'closing', count(*) filter (where closing)
  ) into v_statuses
  from c;

  select coalesce(jsonb_agg(jsonb_build_object('month', m.month, 'count', coalesce(n.count, 0))
    order by m.month), '[]'::jsonb)
  into v_signups
  from (
    select generate_series(v_first, date_trunc('month', v_today)::date, interval '1 month')::date as month
  ) m
  left join (
    select date_trunc('month', (o.created_at at time zone 'Africa/Lagos'))::date as month, count(*) as count
    from private.platform_admin_companies() o
    group by 1
  ) n on n.month = m.month;

  select coalesce(jsonb_agg(jsonb_build_object('week', w.week, 'count', coalesce(n.count, 0))
    order by w.week), '[]'::jsonb)
  into v_weeks
  from (
    select generate_series(v_week, date_trunc('week', v_today)::date, interval '1 week')::date as week
  ) w
  left join (
    select date_trunc('week', (o.created_at at time zone 'Africa/Lagos'))::date as week, count(*) as count
    from private.platform_admin_companies() o
    group by 1
  ) n on n.week = w.week;

  -- Customers lost: closures still closed (a reopened account isn't lost), by the closing month,
  -- from Metalira's own copy, so companies whose data was deleted still count.
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', m.month,
      'count', coalesce(l.count, 0),
      'reasons', coalesce(l.reasons, '{}'::jsonb)
    ) order by m.month), '[]'::jsonb)
  into v_lost
  from (
    select generate_series(v_first, date_trunc('month', v_today)::date, interval '1 month')::date as month
  ) m
  left join (
    select r.month, sum(r.n) as count, jsonb_object_agg(r.reason, r.n) as reasons
    from (
      select date_trunc('month', d.closed_on)::date as month,
        coalesce(d.reason, 'not_given') as reason, count(*) as n
      from private.company_departures d
      where d.reopened_at is null
      group by 1, 2
    ) r
    group by r.month
  ) l on l.month = m.month;

  -- Lira questions by month (counts only), by who asked.
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', m.month,
      'manager', coalesce(u.manager, 0),
      'supervisor', coalesce(u.supervisor, 0),
      'worker', coalesce(u.worker, 0)
    ) order by m.month), '[]'::jsonb)
  into v_lira
  from (
    select generate_series(v_first, date_trunc('month', v_today)::date, interval '1 month')::date as month
  ) m
  left join (
    select date_trunc('month', (q.created_at at time zone 'Africa/Lagos'))::date as month,
      count(*) filter (where q.audience = 'manager') as manager,
      count(*) filter (where q.audience = 'supervisor') as supervisor,
      count(*) filter (where q.audience = 'worker') as worker
    from public.lira_usage q
    where q.created_at >= (v_first::timestamp at time zone 'Africa/Lagos')
      and q.organisation_id in (select o.id from private.platform_admin_companies() o)
    group by 1
  ) u on u.month = m.month;

  -- Review L3: subscription payments waiting for review (live), counted for every admin; the
  -- amount is in the revenue (billing only).
  select count(*) into v_to_review
  from private.subscription_payments_to_review u
  where u.provider_env = 'live';

  if private.platform_admin_has('billing') then
    v_revenue := private.platform_admin_revenue(v_today);
  end if;

  return jsonb_build_object(
    'today', v_today,
    'statuses', v_statuses,
    'signups_by_month', v_signups,
    'signups_by_week', v_weeks,
    'lost_by_month', v_lost,
    'lira_by_month', v_lira,
    'payments_to_review', v_to_review,
    'revenue', v_revenue
  );
end;
$$;

-- Each payment in Metalira's sales ledger, and each credit note on an invoice that was paid (a
-- refund, negative amounts), by environment, Lagos month and kind (packs or subscriptions).
create function private.platform_admin_money()
returns table (env text, month date, kind text, net bigint, vat bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select l.provider_env, date_trunc('month', l.on_date)::date,
    case when coalesce(l.invoice_kind, i.kind) = 'lira_pack' then 'packs' else 'subscriptions' end,
    l.net_kobo, l.vat_kobo
  from private.metalira_sales_ledger l
  left join public.subscription_invoices i on i.number = l.invoice_number
  where l.entry_kind = 'payment'
     or (l.entry_kind = 'credit_note' and exists (
       select 1 from private.metalira_sales_ledger p
       where p.entry_kind = 'payment' and p.invoice_number = l.invoice_number
         and p.provider_env = l.provider_env
     ))
$$;

revoke all on function private.platform_admin_money() from public, anon, authenticated;

-- Revenue (owner, 13 Dec 2026, update 3): owner and billing admins only (checked by the caller and
-- again here). Live payments only: sandbox payments are no real money and are shown apart.
--   Collected: each payment in Metalira's sales ledger (net and VAT as invoiced), less each credit
--   note on an invoice that was paid (a refund), in the month of the payment or the credit note.
--   Lira packs apart by the invoice's kind.
--   Monthly recurring revenue: each subscription invoice (not credited) whose period holds the
--   day, monthly before VAT, annual as a twelfth rounded half up per invoice; the current figure
--   only for companies whose subscription runs now (active, past due or grace, not closing).
-- Review M1 and L1: the monthly recurring revenue on one day, one row a company. Each company counts
-- once, by its subscription invoice (live, not credited) whose period holds the day, the latest
-- period_start first. For the current day (p_current) only companies whose subscription runs now
-- count (paying, payment due or grace, not closing); for an earlier month's last day only an
-- invoice that was paid (a live payment exists for it).
create function private.platform_admin_mrr_rows(p_day date, p_current boolean)
returns table (organisation_id uuid, plan_code text, mrr bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (i.organisation_id)
    i.organisation_id, i.plan_code, private.platform_admin_monthly_kobo(i.cycle, i.net_kobo)
  from public.subscription_invoices i
  where i.kind = 'subscription' and i.provider_env = 'live' and not i.credited
    and i.period_start <= p_day and p_day < i.period_end
    and i.organisation_id in (select o.id from private.platform_admin_companies() o)
    and (
      (p_current
        and exists (
          select 1 from public.company_subscriptions s
          where s.organisation_id = i.organisation_id and s.status in ('active', 'past_due', 'grace')
        )
        and not exists (
          select 1 from public.company_closures cl
          where cl.organisation_id = i.organisation_id and cl.cancelled_at is null
        ))
      or (not p_current
        and exists (
          select 1 from public.subscription_payments p
          where p.invoice_id = i.id and p.provider_env = 'live'
        ))
    )
  order by i.organisation_id, i.period_start desc, i.number desc
$$;

revoke all on function private.platform_admin_mrr_rows(date, boolean) from public, anon, authenticated;

create function private.platform_admin_revenue(p_today date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_first date := (date_trunc('month', p_today) - interval '11 months')::date;
  v_to_date jsonb;
  v_months jsonb;
  v_mrr jsonb;
  v_mrr_months jsonb;
  v_sandbox jsonb;
  v_review jsonb;
begin
  perform private.platform_admin_assert('billing');

  select jsonb_build_object(
    'net', private.platform_admin_kobo(sum(net)),
    'vat', private.platform_admin_kobo(sum(vat)),
    'total', private.platform_admin_kobo(sum(net + vat)),
    'subscriptions_net', private.platform_admin_kobo(sum(net) filter (where kind = 'subscriptions')),
    'packs_net', private.platform_admin_kobo(sum(net) filter (where kind = 'packs'))
  ) into v_to_date
  from private.platform_admin_money() where env = 'live';

  select coalesce(jsonb_agg(jsonb_build_object(
      'month', m.month,
      'net', private.platform_admin_kobo(x.net),
      'vat', private.platform_admin_kobo(x.vat),
      'total', private.platform_admin_kobo(x.net + x.vat),
      'subscriptions_net', private.platform_admin_kobo(x.subs),
      'packs_net', private.platform_admin_kobo(x.packs)
    ) order by m.month), '[]'::jsonb)
  into v_months
  from (
    select generate_series(v_first, date_trunc('month', p_today)::date, interval '1 month')::date as month
  ) m
  left join (
    select month, sum(net) as net, sum(vat) as vat,
      sum(net) filter (where kind = 'subscriptions') as subs,
      sum(net) filter (where kind = 'packs') as packs
    from private.platform_admin_money() where env = 'live'
    group by month
  ) x on x.month = m.month;

  select jsonb_build_object(
    'payments', count(*) filter (where net > 0),
    'total', private.platform_admin_kobo(sum(net + vat))
  ) into v_sandbox
  from private.platform_admin_money() where env = 'sandbox';

  with running as (
    select r.organisation_id, r.plan_code, r.mrr
    from private.platform_admin_mrr_rows(p_today, true) r
  )
  select jsonb_build_object(
    'total', private.platform_admin_kobo(sum(mrr)),
    'companies', count(distinct organisation_id),
    'by_plan', jsonb_build_object(
      'services', private.platform_admin_kobo(sum(mrr) filter (where plan_code = 'services')),
      'workforce', private.platform_admin_kobo(sum(mrr) filter (where plan_code = 'workforce')),
      'operations', private.platform_admin_kobo(sum(mrr) filter (where plan_code = 'operations')),
      'complete', private.platform_admin_kobo(sum(mrr) filter (where plan_code = 'complete'))
    )
  ) into v_mrr
  from running;

  -- Each earlier month on its last day, from the paid invoices (review M1); this month is today's.
  select coalesce(jsonb_agg(jsonb_build_object(
      'month', m.month,
      'mrr', private.platform_admin_kobo(case when m.month = date_trunc('month', p_today)::date
        then (v_mrr ->> 'total')::bigint else r.mrr end)
    ) order by m.month), '[]'::jsonb)
  into v_mrr_months
  from (
    select generate_series(v_first, date_trunc('month', p_today)::date, interval '1 month')::date as month
  ) m
  left join lateral (
    select sum(x.mrr) as mrr
    from private.platform_admin_mrr_rows((m.month + interval '1 month' - interval '1 day')::date, false) x
    where m.month < date_trunc('month', p_today)::date
  ) r on true;

  -- Review L3: money that reached Metalira but gave no value and still needs a look (9.4 M1, M-B),
  -- live only, next to Collected.
  select jsonb_build_object(
    'count', count(*),
    'amount', private.platform_admin_kobo(sum(u.amount_kobo))
  ) into v_review
  from private.subscription_payments_to_review u
  where u.provider_env = 'live';

  return jsonb_build_object(
    'to_date', v_to_date,
    'months', v_months,
    'mrr', v_mrr,
    'mrr_by_month', v_mrr_months,
    'sandbox', v_sandbox,
    'to_review', v_review
  );
end;
$$;

revoke all on function private.platform_admin_revenue(date) from public, anon, authenticated;
-- Called only from platform_admin_overview (a definer); never by a signed-in role directly.

revoke all on function private.platform_admin_overview() from public, anon;
grant execute on function private.platform_admin_overview() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. The customer list
-- ---------------------------------------------------------------------------------------------

-- Raw counts per company for the list and the at-risk list; the health score and the flags are
-- worked out from them in src/lib/admin/health.ts. "Managers" are a company's logins that are not
-- worker app or client approver logins. Manager actions are the company's audit rows by a manager
-- (sign-ins aren't kept as history; auth keeps only each login's last sign-in).
-- Review L4: the at-risk test in SQL, so the overview and the "at risk only" filter read only the
-- companies at risk. The twin of the flags in src/lib/admin/health.ts (customerHealth().atRisk),
-- pinned by tests/rls/platform-admin-overview.test.ts over a grid of cases.
create function private.platform_admin_at_risk(
  p_status text, p_closing boolean, p_trial_ends_on date, p_chosen_plan text, p_today date,
  p_signed_30 integer, p_active_7 integer, p_actions_7 integer, p_actions_28 integer,
  p_clock_ins_7 integer, p_clock_ins_28 integer
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(not coalesce(p_closing, false) and (
    (p_actions_28 >= 8 and p_actions_7 * 8 < p_actions_28)
    or (p_clock_ins_28 >= 20 and p_clock_ins_7 * 8 < p_clock_ins_28)
    or (p_signed_30 >= 2 and p_active_7 = 0)
    or coalesce(p_status in ('past_due', 'grace', 'read_only'), false)
    or coalesce(p_status = 'trialing' and p_trial_ends_on is not null and p_chosen_plan is null
        and p_trial_ends_on - p_today <= 3, false)
  ), false)
$$;

revoke all on function private.platform_admin_at_risk(
  text, boolean, date, text, date, integer, integer, integer, integer, integer, integer
) from public, anon, authenticated;

create function private.platform_admin_customers(
  p_search text default null,
  p_status text default null,
  p_plan text default null,
  p_business_type text default null,
  p_limit integer default 50,
  p_after_name text default null,
  p_after_id uuid default null,
  p_at_risk boolean default false
)
returns table (
  organisation_id uuid,
  name text,
  business_type text,
  plan_code text,
  cycle text,
  status text,
  closing boolean,
  trial_ends_on date,
  period_end date,
  chosen_plan_code text,
  created_at timestamptz,
  owners integer,
  managers integer,
  managers_signed_in_7 integer,
  managers_signed_in_30 integer,
  managers_active_7 integer,
  last_sign_in_at timestamptz,
  active_workers integer,
  clock_ins_7 integer,
  clock_ins_prev_28 integer,
  last_clock_in_at timestamptz,
  manager_actions_7 integer,
  manager_actions_prev_28 integer,
  invoices_posted_30 integer,
  payroll_runs_30 integer,
  is_mine boolean,
  today date
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_today date := private.subscription_today();
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 500);
begin
  perform private.platform_admin_assert('read');
  if v_search is not null and char_length(v_search) > 100 then
    v_search := left(v_search, 100);
  end if;
  if p_status is not null and p_status not in (
    'trialing', 'trial_ending', 'active', 'past_due', 'grace', 'read_only', 'closing'
  ) then
    raise exception 'Not a status.' using errcode = '22023';
  end if;
  if p_plan is not null and p_plan not in ('services', 'workforce', 'operations', 'complete') then
    raise exception 'Not a plan.' using errcode = '22023';
  end if;
  if p_business_type is not null and p_business_type not in ('workforce', 'services') then
    raise exception 'Not a business type.' using errcode = '22023';
  end if;

  return query
  with base as (
    select o.id, o.name, o.business_type, o.created_at,
      s.plan_code, s.cycle, s.status, s.trial_ends_on, s.period_end, s.chosen_plan_code,
      exists (
        select 1 from public.company_closures cl
        where cl.organisation_id = o.id and cl.cancelled_at is null
      ) as closing
    from private.platform_admin_companies() o
    left join public.company_subscriptions s on s.organisation_id = o.id
    where (v_search is null or o.name ilike '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%')
      and (p_after_name is null
        or (lower(o.name), o.id) > (lower(p_after_name), coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
  ),
  cust as (
    select b.id, b.name, b.business_type, b.plan_code, b.cycle, b.status, b.closing,
      b.trial_ends_on, b.period_end, b.chosen_plan_code, b.created_at,
      mg.owners, mg.managers, mg.signed_7, mg.signed_30, mg.active_7, mg.last_sign_in,
      (select count(*)::integer from public.workers w
        where w.organisation_id = b.id and w.status = 'active') as active_workers,
      (select count(*)::integer from public.punches p
        where p.organisation_id = b.id and p.kind = 'in'
          and p.recorded_at >= now() - interval '7 days') as c7,
      (select count(*)::integer from public.punches p
        where p.organisation_id = b.id and p.kind = 'in'
          and p.recorded_at >= now() - interval '35 days' and p.recorded_at < now() - interval '7 days') as c28,
      (select max(p.recorded_at) from public.punches p
        where p.organisation_id = b.id and p.kind = 'in') as last_clock_in,
      act.a7, act.a28,
      (select count(*)::integer from public.invoices i
        where i.organisation_id = b.id and i.lifecycle = 'posted'
          and i.posted_at >= now() - interval '30 days') as invoices_30,
      (select count(*)::integer from public.payroll_runs r
        where r.organisation_id = b.id and r.created_at >= now() - interval '30 days') as runs_30,
      exists (
        select 1 from public.memberships m where m.organisation_id = b.id and m.user_id = auth.uid()
      ) as mine
    from base b
    cross join lateral (
      select
        count(*) filter (where 'owner'::public.membership_role = any (m.packs))::integer as owners,
        count(*)::integer as managers,
        count(*) filter (where u.last_sign_in_at >= now() - interval '7 days')::integer as signed_7,
        count(*) filter (where u.last_sign_in_at >= now() - interval '30 days')::integer as signed_30,
        -- Review L5: signed in or acted in the last 7 days (a refreshed session keeps working
        -- without a new sign-in, so a sign-in alone undercounts).
        count(*) filter (
          where u.last_sign_in_at >= now() - interval '7 days'
            or exists (
              select 1 from public.audit_log a
              where a.organisation_id = b.id and a.actor_id = m.user_id
                and a.at >= now() - interval '7 days'
            )
        )::integer as active_7,
        max(u.last_sign_in_at) as last_sign_in
      from public.memberships m
      left join auth.users u on u.id = m.user_id
      where m.organisation_id = b.id and m.role <> 'worker'
        and not (m.packs && array['worker', 'client_approver']::public.membership_role[])
    ) mg
    cross join lateral (
      select
        count(*) filter (where a.at >= now() - interval '7 days')::integer as a7,
        count(*) filter (where a.at < now() - interval '7 days')::integer as a28
      from public.audit_log a
      where a.organisation_id = b.id
        and a.at >= now() - interval '35 days'
        and a.actor_id in (
          select m.user_id from public.memberships m
          where m.organisation_id = b.id and m.role <> 'worker'
            and not (m.packs && array['worker', 'client_approver']::public.membership_role[])
        )
    ) act
    where (p_plan is null or b.plan_code = p_plan)
      and (p_business_type is null or b.business_type = p_business_type)
      and (
        p_status is null
        or (p_status = 'closing' and b.closing)
        or (p_status = 'trial_ending' and not b.closing and b.status = 'trialing'
            and b.trial_ends_on - v_today between 0 and 7)
        or (p_status not in ('closing', 'trial_ending') and not b.closing and b.status = p_status)
      )
  )
  select r.id, r.name, r.business_type, r.plan_code, r.cycle, r.status, r.closing,
    r.trial_ends_on, r.period_end, r.chosen_plan_code, r.created_at,
    r.owners, r.managers, r.signed_7, r.signed_30, r.active_7, r.last_sign_in,
    r.active_workers, r.c7, r.c28, r.last_clock_in, r.a7, r.a28, r.invoices_30, r.runs_30,
    r.mine, v_today
  from cust r
  where not coalesce(p_at_risk, false)
    or private.platform_admin_at_risk(
      r.status, r.closing, r.trial_ends_on, r.chosen_plan_code, v_today,
      r.signed_30, r.active_7, r.a7, r.a28, r.c7, r.c28
    )
  order by lower(r.name), r.id
  limit v_limit;
end;
$$;

revoke all on function private.platform_admin_customers(text, text, text, text, integer, text, uuid, boolean)
  from public, anon;
grant execute on function private.platform_admin_customers(text, text, text, text, integer, text, uuid, boolean)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. One customer
-- ---------------------------------------------------------------------------------------------

-- One company's details. Refused on a company the admin belongs to (MLPAC, for reads too: Claude
-- default under the owner's delegation, 13 Dec 2026). Each view is written to the platform log
-- (customer.viewed); the company's own audit_log is written only for changes (AP.3, AP.5).
-- Subscription invoice amounts only for owner and billing admins (as the revenue).
create function private.platform_admin_customer(p_organisation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := private.subscription_today();
  v_org public.organisations;
  v_billing boolean;
  v_sub jsonb;
  v_owners jsonb;
  v_counts jsonb;
  v_runs jsonb;
  v_invoices jsonb;
  v_sub_invoices jsonb;
  v_credit_notes jsonb;
  v_closure jsonb;
  v_lira jsonb;
begin
  perform private.platform_admin_assert('read');
  select o.* into v_org from private.platform_admin_companies() o where o.id = p_organisation_id;
  if not found then
    raise exception 'No such company.' using errcode = 'MLPAI';
  end if;
  perform private.platform_admin_assert_outside(p_organisation_id);
  v_billing := private.platform_admin_has('billing');

  select jsonb_build_object(
    'status', s.status, 'status_since', s.status_since, 'plan_code', s.plan_code, 'cycle', s.cycle,
    'committed_workers', s.committed_workers, 'chosen_plan_code', s.chosen_plan_code,
    'chosen_cycle', s.chosen_cycle, 'trial_started_on', s.trial_started_on,
    'trial_ends_on', s.trial_ends_on, 'trial_extended', s.trial_extended_at is not null,
    'period_start', s.period_start, 'period_end', s.period_end,
    'annual_start', s.annual_start, 'annual_end', s.annual_end,
    'discount_bps', case when v_billing then s.discount_bps end
  ) into v_sub
  from public.company_subscriptions s where s.organisation_id = p_organisation_id;

  -- The owners' names and emails, for contact (owner decision, 13 Dec 2026).
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      'email', lower(u.email::text),
      'since', m.created_at
    ) order by m.created_at), '[]'::jsonb)
  into v_owners
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.organisation_id = p_organisation_id and 'owner'::public.membership_role = any (m.packs);

  select jsonb_build_object(
    'active_workers', (select count(*) from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'active'),
    'ended_workers', (select count(*) from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'ended'),
    'managers', mg.managers,
    'managers_signed_in_7', mg.signed_7,
    'managers_signed_in_30', mg.signed_30,
    'last_sign_in_at', mg.last_sign_in,
    'sites', (select count(*) from public.sites st where st.organisation_id = p_organisation_id),
    'clock_ins_7', (select count(*) from public.punches p
      where p.organisation_id = p_organisation_id and p.kind = 'in'
        and p.recorded_at >= now() - interval '7 days'),
    'last_clock_in_at', (select max(p.recorded_at) from public.punches p
      where p.organisation_id = p_organisation_id and p.kind = 'in'),
    'last_manager_action_at', (select max(a.at) from public.audit_log a
      where a.organisation_id = p_organisation_id and a.actor_id in (
        select m.user_id from public.memberships m
        where m.organisation_id = p_organisation_id and m.role <> 'worker'
          and not (m.packs && array['worker', 'client_approver']::public.membership_role[])))
  ) into v_counts
  from (
    select count(*) as managers,
      count(*) filter (where u.last_sign_in_at >= now() - interval '7 days') as signed_7,
      count(*) filter (where u.last_sign_in_at >= now() - interval '30 days') as signed_30,
      max(u.last_sign_in_at) as last_sign_in
    from public.memberships m
    left join auth.users u on u.id = m.user_id
    where m.organisation_id = p_organisation_id and m.role <> 'worker'
      and not (m.packs && array['worker', 'client_approver']::public.membership_role[])
  ) mg;

  select coalesce(jsonb_object_agg(r.status, r.n), '{}'::jsonb) into v_runs
  from (
    select pr.status, count(*) as n from public.payroll_runs pr
    where pr.organisation_id = p_organisation_id and pr.discarded_at is null
    group by pr.status
  ) r;

  select coalesce(jsonb_object_agg(r.lifecycle, r.n), '{}'::jsonb) into v_invoices
  from (
    select i.lifecycle, count(*) as n from public.invoices i
    where i.organisation_id = p_organisation_id
    group by i.lifecycle
  ) r;

  select coalesce(jsonb_agg(jsonb_build_object(
      'number', i.number, 'kind', i.kind, 'plan_code', i.plan_code, 'cycle', i.cycle,
      'period_start', i.period_start, 'period_end', i.period_end,
      'issue_date', i.issue_date, 'due_date', i.due_date, 'provider_env', i.provider_env,
      'credited', i.credited,
      'paid_on', (select (p.paid_at at time zone 'Africa/Lagos')::date
        from public.subscription_payments p where p.invoice_id = i.id),
      'receipt_number', (select p.receipt_number
        from public.subscription_payments p where p.invoice_id = i.id),
      'net_kobo', case when v_billing then private.platform_admin_kobo(i.net_kobo) end,
      'vat_kobo', case when v_billing then private.platform_admin_kobo(i.vat_kobo) end,
      'total_kobo', case when v_billing then private.platform_admin_kobo(i.total_kobo) end
    ) order by i.issue_date desc, i.number desc), '[]'::jsonb)
  into v_sub_invoices
  from (
    select * from public.subscription_invoices i
    where i.organisation_id = p_organisation_id
    order by i.issue_date desc, i.number desc
    limit 24
  ) i;

  select coalesce(jsonb_agg(jsonb_build_object(
      'number', c.number,
      'invoice_number', (select i.number from public.subscription_invoices i where i.id = c.invoice_id),
      'issue_date', c.issue_date, 'refund_due', c.refund_due,
      'total_kobo', case when v_billing then private.platform_admin_kobo(c.total_kobo) end
    ) order by c.issue_date desc), '[]'::jsonb)
  into v_credit_notes
  from public.subscription_credit_notes c
  where c.organisation_id = p_organisation_id;

  select jsonb_build_object(
    'closed_on', c.closed_on, 'deletion_due_on', c.deletion_due_on, 'reason', c.reason
  ) into v_closure
  from public.company_closures c
  where c.organisation_id = p_organisation_id and c.cancelled_at is null;

  select jsonb_build_object(
    'this_month', count(*) filter (
      where q.created_at >= (date_trunc('month', v_today)::timestamp at time zone 'Africa/Lagos')),
    'last_30_days', count(*) filter (where q.created_at >= now() - interval '30 days')
  ) into v_lira
  from public.lira_usage q
  where q.organisation_id = p_organisation_id and q.created_at >= now() - interval '62 days';

  perform private.platform_admin_log(
    'customer.viewed', null, v_org.name, null, null, null, p_organisation_id
  );

  return jsonb_build_object(
    'organisation_id', v_org.id,
    'name', v_org.name,
    'business_type', v_org.business_type,
    'industry', v_org.industry,
    'head_office_state', v_org.head_office_state,
    'created_at', v_org.created_at,
    'setup_completed_at', v_org.setup_completed_at,
    'expected_workers', v_org.expected_workers,
    'modules', jsonb_build_object(
      'shifts', v_org.shifts_enabled, 'people', v_org.people_enabled,
      'payroll', v_org.payroll_enabled, 'lira', v_org.lira_enabled
    ),
    'subscription', v_sub,
    'owners', v_owners,
    'counts', v_counts,
    'payroll_runs', v_runs,
    'client_invoices', v_invoices,
    'subscription_invoices', v_sub_invoices,
    'subscription_credit_notes', v_credit_notes,
    'closure', v_closure,
    'lira', v_lira,
    'amounts_shown', v_billing,
    'today', v_today
  );
end;
$$;

revoke all on function private.platform_admin_customer(uuid) from public, anon;
grant execute on function private.platform_admin_customer(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Invoker wrappers
-- ---------------------------------------------------------------------------------------------

create function public.platform_admin_overview()
returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.platform_admin_overview() $$;

create function public.platform_admin_customers(
  p_search text default null,
  p_status text default null,
  p_plan text default null,
  p_business_type text default null,
  p_limit integer default 50,
  p_after_name text default null,
  p_after_id uuid default null,
  p_at_risk boolean default false
)
returns table (
  organisation_id uuid, name text, business_type text, plan_code text, cycle text, status text,
  closing boolean, trial_ends_on date, period_end date, chosen_plan_code text,
  created_at timestamptz, owners integer, managers integer, managers_signed_in_7 integer,
  managers_signed_in_30 integer, managers_active_7 integer, last_sign_in_at timestamptz,
  active_workers integer,
  clock_ins_7 integer, clock_ins_prev_28 integer, last_clock_in_at timestamptz,
  manager_actions_7 integer, manager_actions_prev_28 integer, invoices_posted_30 integer,
  payroll_runs_30 integer, is_mine boolean, today date
)
language sql stable security invoker set search_path = ''
as $$
  select * from private.platform_admin_customers(
    p_search, p_status, p_plan, p_business_type, p_limit, p_after_name, p_after_id, p_at_risk
  )
$$;

create function public.platform_admin_customer(p_organisation_id uuid)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_customer(p_organisation_id) $$;

revoke all on function public.platform_admin_overview() from public, anon;
revoke all on function public.platform_admin_customers(text, text, text, text, integer, text, uuid, boolean)
  from public, anon;
revoke all on function public.platform_admin_customer(uuid) from public, anon;
grant execute on function public.platform_admin_overview() to authenticated;
grant execute on function public.platform_admin_customers(text, text, text, text, integer, text, uuid, boolean)
  to authenticated;
grant execute on function public.platform_admin_customer(uuid) to authenticated;
