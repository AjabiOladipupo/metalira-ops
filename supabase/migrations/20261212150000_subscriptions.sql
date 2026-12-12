-- Slice 9.4: Metalira's own subscription billing (docs/PHASE_9.md "What 9.4 built",
-- docs/SUBSCRIPTION_MODEL.md, approved by the owner on 12 Dec 2026: "go with the subscription
-- proposal"; CLAUDE.md rules 1 to 7 and 9). Every function here is new; no migration in
-- production is edited. Metalira is the seller here: these invoices are a separate ledger from a
-- company's own client invoices (public.invoices) and never mix with them.
--
-- 1. subscription_plans: the four plans as dated versions (rule 3), the same for every company
--    (platform reference data, no organisation_id; read by every signed-in user, written only by
--    migrations). Equal to src/lib/subscriptions/plans.ts PLAN_VERSIONS_V1.
-- 2. company_subscriptions: one row a company, made by a trigger when the company is created (and
--    backfilled here): the trial (30 days of Complete, up to 50 workers, extendable once by 15 days),
--    the plan and cycle billed, the plan the owner chose for the next invoice, the billing period,
--    the status (trialing, active, past_due, grace, read_only, cancelled) and the per-company
--    discount only Metalira staff set (Q5, `private.set_subscription_discount`, no app path).
-- 3. subscription_worker_counts: insert-only, the active workers of one billing period, counted by
--    the database by the proposal's rule (a clock-in, a timesheet day, or a payslip in an approved
--    or released run, in the period).
-- 4. subscription_invoices and subscription_invoice_lines: Metalira's invoices to the company,
--    insert-only from the moment they are written (posted, rule 5), numbered in their own series
--    (MLS-000001), VAT at the rate passed by the server (Metalira's registration is server-only
--    env), totals checked here (MLSU8).
-- 5. subscription_checkouts (our own payment reference per attempt), subscription_payments (one
--    per invoice, unique transaction reference, a receipt number MLR-000001), lira_question_packs
--    (1,000 more questions for the month paid in).
-- 6. private.subscription_webhook_events: insert-only, one row per transaction reference with its
--    outcome; no body, no personal data. private.metalira_sales_ledger: Metalira's own copy of each
--    invoice and payment, kept when a company's data is deleted (no organisation_id column, so 9.2's
--    deletion doesn't reach it; how long Metalira keeps it is for the accountant).
-- 7. Read-only and the trial cap, in the database: one guard (`private.subscription_write_guard`)
--    on the inserts that start the paused actions (new payroll runs, invoices and credit notes,
--    adding people, publishing a roster, client emails, a manager login past a Services plan's 3),
--    and the Lira allowance guard on lira_usage. Everything else keeps working: clock-in, approvals, releasing
--    an approved run, statements and matching, exports, Settings > Subscription, sign-in.
--
-- Readers: owner, super admin and Finance, with Settings shown (CR.4 area rows). Members write
-- nothing directly: the server writes through the service-role definers below; owners choose the
-- plan and extend the trial through owner-only definers. Never through Lira (MLSU5).
--
-- Refusals (SQLSTATE):
--   MLSU1 paused until the subscription is paid (read-only)     MLSU2 the trial's 50 workers
--   MLSU3 the month's Lira questions are used                    MLSU4 the Services plan's limits
--   MLSU5 through Lira                                           MLSU6 the trial can't be extended
--   MLSU7 kept as written (insert-only)                          MLSU8 an invoice's sums
--   MLSU9 the invoice can't be paid now                          MLSUA the plan choice
--   42501 the wrong role
--
-- 9.2's deletion bypass: every trigger here that fires on DELETE carries
-- WHEN (NOT private.deleting_company_row(old.organisation_id)) on a table with organisation_id, else
-- WHEN (NOT private.deleting_company()).

-- ---------------------------------------------------------------------------------------------
-- 0. Shared guard
-- ---------------------------------------------------------------------------------------------

create function private.subscription_kept_as_written()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception '% is kept as written: rows are never changed or removed.', tg_table_name
    using errcode = 'MLSU7';
end;
$$;

revoke all on function private.subscription_kept_as_written() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 1. subscription_plans (platform reference data)
-- ---------------------------------------------------------------------------------------------

create table public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  code text not null
    constraint subscription_plans_code_value
      check (code in ('services', 'workforce', 'operations', 'complete')),
  name text not null constraint subscription_plans_name_text check (char_length(name) between 1 and 40),
  effective_from date not null,
  effective_to date,
  currency text not null default 'NGN' constraint subscription_plans_currency check (currency = 'NGN'),
  company_fee_kobo bigint not null constraint subscription_plans_fee check (company_fee_kobo >= 0),
  worker_rate_kobo bigint not null constraint subscription_plans_rate check (worker_rate_kobo >= 0),
  worker_rate_band2_kobo bigint not null
    constraint subscription_plans_rate2 check (worker_rate_band2_kobo between 0 and worker_rate_kobo),
  worker_rate_band3_kobo bigint not null
    constraint subscription_plans_rate3 check (worker_rate_band3_kobo between 0 and worker_rate_band2_kobo),
  band2_from integer not null default 301 constraint subscription_plans_band2 check (band2_from > 1),
  band3_from integer not null default 1001,
  includes_workers boolean not null,
  manager_logins integer constraint subscription_plans_logins check (manager_logins is null or manager_logins > 0),
  lira_questions integer not null constraint subscription_plans_lira check (lira_questions >= 0),
  worker_lira boolean not null,
  annual_months integer not null default 10
    constraint subscription_plans_annual check (annual_months between 1 and 12),
  created_at timestamptz not null default now(),
  constraint subscription_plans_bands check (band3_from > band2_from),
  constraint subscription_plans_dates check (effective_to is null or effective_to > effective_from),
  constraint subscription_plans_version_key unique (code, effective_from),
  constraint subscription_plans_workers check (includes_workers or worker_rate_kobo = 0)
);

comment on table public.subscription_plans is
  'Metalira''s subscription plans (slice 9.4, docs/SUBSCRIPTION_MODEL.md) as dated versions, before VAT, the same for every company. Written only by migrations: a price change is a new version from a later date; a version is closed only by setting effective_to once.';

-- A version is never edited or removed; the one exception is closing it once (effective_to set
-- from null, every other column unchanged), so a later version can start.
create function private.subscription_plans_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and old.effective_to is null
    and new.effective_to is not null
    and (to_jsonb(new) - 'effective_to') = (to_jsonb(old) - 'effective_to')
  then
    return new;
  end if;
  raise exception 'A plan version is kept as written; add a new version instead.' using errcode = 'MLSU7';
end;
$$;

revoke all on function private.subscription_plans_guard() from public, anon, authenticated;

create trigger subscription_plans_guard before update or delete on public.subscription_plans
  for each row
  when (not private.deleting_company())
  execute function private.subscription_plans_guard();
create trigger subscription_plans_no_truncate before truncate on public.subscription_plans
  for each statement execute function private.append_only_no_truncate();
alter table public.subscription_plans enable always trigger subscription_plans_guard;
alter table public.subscription_plans enable always trigger subscription_plans_no_truncate;

alter table public.subscription_plans enable row level security;

-- Every signed-in user reads the plans (as official_holidays): the prices aren't secret.
create policy subscription_plans_select on public.subscription_plans
  for select to authenticated
  using ((select private.session_uid()) is not null);

revoke all on table public.subscription_plans from public, anon, authenticated, service_role;
grant select on table public.subscription_plans to authenticated, service_role;

insert into public.subscription_plans (
  code, name, effective_from, company_fee_kobo, worker_rate_kobo, worker_rate_band2_kobo,
  worker_rate_band3_kobo, band2_from, band3_from, includes_workers, manager_logins,
  lira_questions, worker_lira, annual_months
) values
  ('services', 'Services', date '2026-12-01', 1500000, 0, 0, 0, 301, 1001, false, 3, 100, false, 10),
  ('workforce', 'Workforce', date '2026-12-01', 1500000, 80000, 64000, 52000, 301, 1001, true, null, 300, false, 10),
  ('operations', 'Operations', date '2026-12-01', 2500000, 120000, 96000, 78000, 301, 1001, true, null, 1500, true, 10),
  ('complete', 'Complete', date '2026-12-01', 4500000, 160000, 128000, 104000, 301, 1001, true, null, 4000, true, 10);

-- The version of a plan in force on a date.
create function private.subscription_plan_on(p_code text, p_date date)
returns public.subscription_plans
language sql
stable
security definer
set search_path = ''
as $$
  select p.*
  from public.subscription_plans p
  where p.code = p_code
    and p.effective_from <= p_date
    and (p.effective_to is null or p.effective_to > p_date)
  order by p.effective_from desc
  limit 1
$$;

revoke all on function private.subscription_plan_on(text, date) from public, anon;
grant execute on function private.subscription_plan_on(text, date) to authenticated, service_role;

-- Metalira's billing day: Lagos.
create function private.subscription_today()
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Africa/Lagos')::date
$$;

revoke all on function private.subscription_today() from public, anon;
grant execute on function private.subscription_today() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. company_subscriptions
-- ---------------------------------------------------------------------------------------------

create table public.company_subscriptions (
  id uuid not null default gen_random_uuid() constraint company_subscriptions_id_key unique,
  organisation_id uuid primary key references public.organisations (id),
  status text not null default 'trialing'
    constraint company_subscriptions_status_value
      check (status in ('trialing', 'active', 'past_due', 'grace', 'read_only', 'cancelled')),
  status_since date not null default private.subscription_today(),
  -- The plan and cycle billed now (the trial runs on Complete).
  plan_code text not null default 'complete'
    constraint company_subscriptions_plan_value
      check (plan_code in ('services', 'workforce', 'operations', 'complete')),
  cycle text not null default 'monthly'
    constraint company_subscriptions_cycle_value check (cycle in ('monthly', 'annual')),
  committed_workers integer
    constraint company_subscriptions_committed check (committed_workers is null or committed_workers between 0 and 1000000),
  -- What the owner chose, applied from the next invoice (or the trial's end).
  chosen_plan_code text
    constraint company_subscriptions_chosen_plan_value
      check (chosen_plan_code is null or chosen_plan_code in ('services', 'workforce', 'operations', 'complete')),
  chosen_cycle text
    constraint company_subscriptions_chosen_cycle_value check (chosen_cycle is null or chosen_cycle in ('monthly', 'annual')),
  chosen_committed_workers integer
    constraint company_subscriptions_chosen_committed
      check (chosen_committed_workers is null or chosen_committed_workers between 0 and 1000000),
  chosen_at timestamptz,
  chosen_by uuid,
  trial_started_on date not null,
  trial_ends_on date not null,
  trial_extended_at timestamptz,
  trial_extended_by uuid,
  -- Paid months are counted from the anchor (the trial's end): period k is anchor + k months.
  billing_anchor date,
  period_start date,
  period_end date,
  -- Annual: the year paid for.
  annual_start date,
  annual_end date,
  -- Q5: a percentage off subscription invoices that only Metalira sets (no app path).
  discount_bps integer not null default 0
    constraint company_subscriptions_discount check (discount_bps between 0 and 10000),
  discount_reason text
    constraint company_subscriptions_discount_reason check (
      discount_reason is null or (char_length(btrim(discount_reason)) between 3 and 200)
    ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_subscriptions_trial check (trial_ends_on > trial_started_on),
  constraint company_subscriptions_period check (
    (period_start is null) = (period_end is null)
    and (period_start is null or (period_end > period_start and billing_anchor is not null))
  ),
  constraint company_subscriptions_annual check (
    (annual_start is null) = (annual_end is null)
    and (cycle = 'monthly' or (annual_start is not null and committed_workers is not null))
  ),
  constraint company_subscriptions_chosen check ((chosen_plan_code is null) = (chosen_cycle is null)),
  constraint company_subscriptions_discount_why check (discount_bps = 0 or discount_reason is not null)
);

comment on table public.company_subscriptions is
  'A company''s subscription to Metalira (slice 9.4): trial, plan and cycle billed, the plan chosen for the next invoice, the billing period, status and Metalira''s discount. Written only by the definers in migration 20261212150000 (the server''s daily job and webhook, and the owner''s plan choice and trial extension).';

create trigger company_subscriptions_no_truncate before truncate on public.company_subscriptions
  for each statement execute function private.append_only_no_truncate();
alter table public.company_subscriptions enable always trigger company_subscriptions_no_truncate;

create trigger company_subscriptions_audit after insert or update on public.company_subscriptions
  for each row execute function private.audit_row_change();

alter table public.company_subscriptions enable row level security;

create policy company_subscriptions_select on public.company_subscriptions
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'finance'])));

revoke all on table public.company_subscriptions from public, anon, authenticated, service_role;
grant select on table public.company_subscriptions to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('company_subscriptions', '{settings}', null, null, false, null);

create policy company_subscriptions_area on public.company_subscriptions
  as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['settings'])));

-- Every company gets its trial when it is made; companies made before 9.4 start theirs today.
create function private.company_subscription_start()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := private.subscription_today();
begin
  insert into public.company_subscriptions (organisation_id, trial_started_on, trial_ends_on)
  values (new.id, v_today, v_today + 30)
  on conflict (organisation_id) do nothing;
  return null;
end;
$$;

revoke all on function private.company_subscription_start() from public, anon, authenticated;

create trigger organisations_subscription_start after insert on public.organisations
  for each row execute function private.company_subscription_start();

insert into public.company_subscriptions (organisation_id, trial_started_on, trial_ends_on)
select o.id, private.subscription_today(), private.subscription_today() + 30
from public.organisations o
on conflict (organisation_id) do nothing;

-- The status alone (no row means none yet: nothing is paused).
create function private.subscription_status_of(p_organisation_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.status from public.company_subscriptions s where s.organisation_id = p_organisation_id
$$;

revoke all on function private.subscription_status_of(uuid) from public, anon;
grant execute on function private.subscription_status_of(uuid) to authenticated, service_role;

-- Any member reads their company's status and trial end (for the paused notices and banners);
-- amounts and invoices stay with the billing readers.
create function private.my_subscription_status(p_organisation_id uuid)
returns table (status text, trial_ends_on date, plan_code text, status_since date)
language sql
stable
security definer
set search_path = ''
as $$
  select s.status, s.trial_ends_on, s.plan_code, s.status_since
  from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
    and p_organisation_id in (select private.user_org_ids())
$$;

create function public.my_subscription_status(p_organisation_id uuid)
returns table (status text, trial_ends_on date, plan_code text, status_since date)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.my_subscription_status(p_organisation_id)
$$;

revoke all on function private.my_subscription_status(uuid) from public, anon;
revoke all on function public.my_subscription_status(uuid) from public, anon;
grant execute on function private.my_subscription_status(uuid) to authenticated;
grant execute on function public.my_subscription_status(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Read-only, the trial cap and the Services plan's limits (one guard)
-- ---------------------------------------------------------------------------------------------

-- Fires before the writes that start a paused action. Read-only pauses them all. The trial's 50
-- workers and the Services plan's limits are checked only on requests through the Data API (a
-- signed-in user or the server's key), so migrations, the restore drill and direct test set-up
-- are not counted; the count is taken under a per-company lock, so two writes at once can't both
-- pass it (review L5). Enabled the default way: a data load with session_replication_role =
-- replica (the restore drill) skips it.
create function private.subscription_write_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
  v_api boolean := coalesce(current_setting('request.jwt.claims', true), '') <> '';
  v_services boolean;
  v_count integer;
begin
  select * into v_sub from public.company_subscriptions s where s.organisation_id = new.organisation_id;
  if not found then
    return new;
  end if;
  -- A login is never paused (sign-in and worker app logins keep working); only Services' limit.
  if v_sub.status = 'read_only' and tg_table_name <> 'memberships' then
    raise exception 'Paused until the subscription is paid. An owner can pay on Settings > Subscription; clock-in, approvals, payroll already approved and exports keep working.'
      using errcode = 'MLSU1';
  end if;
  if not v_api or tg_table_name not in ('workers', 'memberships') then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('subscription_limits:' || new.organisation_id::text, 0));
  v_services := v_sub.status <> 'trialing'
    and v_sub.plan_code = 'services'
    and coalesce(v_sub.chosen_plan_code, 'services') = 'services';
  if tg_table_name = 'workers' then
    -- Re-review M-A: Services chosen during the trial has no workers either.
    if v_services or (v_sub.status = 'trialing' and v_sub.chosen_plan_code = 'services') then
      raise exception 'The Services plan has no workers. An owner can choose another plan on Settings > Subscription first.'
        using errcode = 'MLSU4';
    end if;
    -- The trial's cap stops once an owner has chosen a paid plan with workers (review M4,
    -- re-review M-A): the extra workers are billed from the plan's first invoice. Local and CI databases only: supabase/seed.sql
    -- turns the cap off there, because the existing test suites add more than 50 workers to
    -- their trial companies. The hosted project gets migrations only, so the cap holds there.
    if v_sub.status = 'trialing'
      and (v_sub.chosen_plan_code is null or v_sub.chosen_plan_code = 'services')
      and not exists (
      select 1 from private.settings st where st.key = 'subscription_trial_cap' and st.value = 'off'
    ) then
      select count(*) into v_count
      from public.workers w
      where w.organisation_id = new.organisation_id and w.status = 'active' and w.id <> new.id;
      if v_count >= 50 then
        raise exception 'The trial covers up to 50 workers. An owner can choose a plan on Settings > Subscription to add more.'
          using errcode = 'MLSU2';
      end if;
    end if;
  elsif tg_table_name = 'memberships' then
    if v_services and new.role::text not in ('worker', 'client_approver') then
      select count(*) into v_count
      from public.memberships m
      where m.organisation_id = new.organisation_id
        and m.role::text not in ('worker', 'client_approver')
        and m.id <> new.id;
      if v_count >= 3 then
        raise exception 'The Services plan has 3 manager logins. An owner can choose another plan on Settings > Subscription.'
          using errcode = 'MLSU4';
      end if;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.subscription_write_guard() from public, anon, authenticated;

-- Review L3 and its re-review correction (Claude default under the owner's delegation, 12 Dec
-- 2026, flagged for the owner): new regular runs and off-cycle corrections and one-offs are paused
-- (a month's pay can't be run as off-cycle instead). Reversal rows, final pay and missed-worker
-- runs go on: workers are never harmed and a leaver's final pay has a due date (LW.1).
create trigger payroll_runs_subscription before insert on public.payroll_runs
  for each row
  when (
    new.kind = 'regular'
    or (new.kind = 'off_cycle' and coalesce(new.off_cycle_reason, '') not in ('final_pay', 'missed_worker'))
  )
  execute function private.subscription_write_guard();
create trigger invoices_subscription before insert on public.invoices
  for each row execute function private.subscription_write_guard();
-- Review L2: posting a draft made before read-only is a new invoice too.
create trigger invoices_subscription_post before update of lifecycle on public.invoices
  for each row
  when (new.lifecycle = 'posted' and old.lifecycle is distinct from 'posted')
  execute function private.subscription_write_guard();
create trigger credit_notes_subscription before insert on public.credit_notes
  for each row execute function private.subscription_write_guard();
create trigger workers_subscription before insert on public.workers
  for each row execute function private.subscription_write_guard();
-- Review L5: a worker made active again counts as one added.
create trigger workers_subscription_reactivate before update of status on public.workers
  for each row
  when (new.status = 'active' and old.status is distinct from 'active')
  execute function private.subscription_write_guard();
create trigger roster_publications_subscription before insert on public.roster_publications
  for each row execute function private.subscription_write_guard();
create trigger memberships_subscription before insert on public.memberships
  for each row execute function private.subscription_write_guard();
-- Client emails: every one is claimed under the billing caps first (claim_billing_email inserts a
-- pending invoice_sends row), so pausing that claim pauses invoices, credit notes, receipts and
-- reminders to clients. A receipt recorded as not emailed ('off', AC.1) is not a send and goes on.
create trigger invoice_sends_subscription before insert on public.invoice_sends
  for each row
  when (new.status = 'pending')
  execute function private.subscription_write_guard();

-- ---------------------------------------------------------------------------------------------
-- 4. Active workers
-- ---------------------------------------------------------------------------------------------

-- The proposal's rule: a worker counts in a period when they have a clock-in (recorded in the
-- period, Lagos days), a timesheet day in it, or a payslip in an approved or released run whose
-- period overlaps it. Managers without an employee record, ended workers with nothing in the
-- period and never-started workers have none of these, so they are free.
create function private.subscription_active_worker_ids(p_organisation_id uuid, p_from date, p_to date)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(x.worker_id order by x.worker_id), '{}'::uuid[])
  from (
    select p.worker_id
    from public.punches p
    where p.organisation_id = p_organisation_id
      and p.kind = 'in'
      and p.recorded_at >= (p_from::timestamp at time zone 'Africa/Lagos')
      and p.recorded_at < (p_to::timestamp at time zone 'Africa/Lagos')
    union
    select l.worker_id
    from public.timesheet_lines l
    where l.organisation_id = p_organisation_id
      and l.work_date >= p_from and l.work_date < p_to
    union
    select s.worker_id
    from public.payslips s
    join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
    where s.organisation_id = p_organisation_id
      and r.status in ('approved', 'released')
      and r.period_start < p_to and r.period_end >= p_from
  ) x
$$;

revoke all on function private.subscription_active_worker_ids(uuid, date, date) from public, anon, authenticated;
grant execute on function private.subscription_active_worker_ids(uuid, date, date) to service_role;

create table public.subscription_worker_counts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  period_start date not null,
  period_end date not null,
  worker_count integer not null constraint subscription_worker_counts_count check (worker_count >= 0),
  -- The workers behind the count (ids only; names are read on screen under RLS).
  worker_ids uuid[] not null,
  counted_at timestamptz not null default now(),
  constraint subscription_worker_counts_organisation_id_id_key unique (organisation_id, id),
  constraint subscription_worker_counts_period_key unique (organisation_id, period_start, period_end),
  constraint subscription_worker_counts_dates check (period_end > period_start),
  constraint subscription_worker_counts_ids check (cardinality(worker_ids) = worker_count)
);

comment on table public.subscription_worker_counts is
  'Active workers of one billing period (slice 9.4), counted by the database when the period''s invoice is made: a clock-in, a timesheet day or a payslip in an approved or released run in the period. Insert-only.';

create trigger subscription_worker_counts_guard before update or delete on public.subscription_worker_counts
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.subscription_kept_as_written();
create trigger subscription_worker_counts_no_truncate before truncate on public.subscription_worker_counts
  for each statement execute function private.append_only_no_truncate();
alter table public.subscription_worker_counts enable always trigger subscription_worker_counts_guard;
alter table public.subscription_worker_counts enable always trigger subscription_worker_counts_no_truncate;

create trigger subscription_worker_counts_audit after insert on public.subscription_worker_counts
  for each row execute function private.audit_row_change();

-- Counts a period once and returns the count's row (the same row on a second call).
create function private.subscription_count_active_workers(p_organisation_id uuid, p_from date, p_to date)
returns public.subscription_worker_counts
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.subscription_worker_counts;
  v_ids uuid[];
begin
  if p_from is null or p_to is null or p_to <= p_from then
    raise exception 'A period runs forward.' using errcode = '22023';
  end if;
  select * into v_row from public.subscription_worker_counts c
  where c.organisation_id = p_organisation_id and c.period_start = p_from and c.period_end = p_to;
  if found then
    return v_row;
  end if;
  v_ids := private.subscription_active_worker_ids(p_organisation_id, p_from, p_to);
  insert into public.subscription_worker_counts (organisation_id, period_start, period_end, worker_count, worker_ids)
  values (p_organisation_id, p_from, p_to, cardinality(v_ids), v_ids)
  on conflict (organisation_id, period_start, period_end) do nothing
  returning * into v_row;
  if v_row.id is null then
    select * into v_row from public.subscription_worker_counts c
    where c.organisation_id = p_organisation_id and c.period_start = p_from and c.period_end = p_to;
  end if;
  return v_row;
end;
$$;

create function public.subscription_count_active_workers(p_organisation_id uuid, p_from date, p_to date)
returns public.subscription_worker_counts
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.subscription_count_active_workers(p_organisation_id, p_from, p_to)
$$;

revoke all on function private.subscription_count_active_workers(uuid, date, date) from public, anon, authenticated;
revoke all on function public.subscription_count_active_workers(uuid, date, date) from public, anon, authenticated;
grant execute on function private.subscription_count_active_workers(uuid, date, date) to service_role;
grant execute on function public.subscription_count_active_workers(uuid, date, date) to service_role;

-- The billing readers see the workers counted so far this period, so the owner can check the
-- bill: staff IDs always, names only for a role that shows People (review L4); never contact
-- details or personal numbers.
create function private.subscription_active_workers_so_far(p_organisation_id uuid)
returns table (worker_id uuid, staff_id text, first_name text, last_name text, period_start date, period_end date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
  v_from date;
  v_to date;
  v_names boolean := p_organisation_id not in (select private.hidden_area_org_ids(array['people']));
begin
  if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance'])
    or p_organisation_id in (select private.hidden_area_org_ids(array['settings']))
  then
    raise exception 'Only owners, super admins and Finance read the subscription.' using errcode = '42501';
  end if;
  select * into v_sub from public.company_subscriptions s where s.organisation_id = p_organisation_id;
  if not found then
    return;
  end if;
  v_from := coalesce(v_sub.period_start, v_sub.trial_started_on);
  v_to := coalesce(v_sub.period_end, v_sub.trial_ends_on);
  return query
  select w.id, w.staff_id,
    case when v_names then w.first_name end,
    case when v_names then w.last_name end,
    v_from, v_to
  from unnest(private.subscription_active_worker_ids(p_organisation_id, v_from, v_to)) as a(id)
  join public.workers w on w.organisation_id = p_organisation_id and w.id = a.id
  order by w.staff_id, w.id
  limit 5000;
end;
$$;

create function public.subscription_active_workers_so_far(p_organisation_id uuid)
returns table (worker_id uuid, staff_id text, first_name text, last_name text, period_start date, period_end date)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.subscription_active_workers_so_far(p_organisation_id)
$$;

revoke all on function private.subscription_active_workers_so_far(uuid) from public, anon;
revoke all on function public.subscription_active_workers_so_far(uuid) from public, anon;
grant execute on function private.subscription_active_workers_so_far(uuid) to authenticated;
grant execute on function public.subscription_active_workers_so_far(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Invoices, lines, checkouts, payments, Lira packs
-- ---------------------------------------------------------------------------------------------

-- Metalira's document numbers: one series each, gapless (a row lock, never a sequence).
create table private.subscription_number_counters (
  series text primary key constraint subscription_number_counters_series check (series in ('MLS', 'MLR', 'MLC')),
  last_value bigint not null default 0
);
revoke all on table private.subscription_number_counters from public, anon, authenticated, service_role;
insert into private.subscription_number_counters (series) values ('MLS'), ('MLR'), ('MLC');

create function private.subscription_next_number(p_series text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_n bigint;
begin
  update private.subscription_number_counters c
  set last_value = c.last_value + 1
  where c.series = p_series
  returning c.last_value into v_n;
  if v_n is null then
    raise exception 'Unknown number series.' using errcode = '22023';
  end if;
  return p_series || '-' || lpad(v_n::text, 6, '0');
end;
$$;

revoke all on function private.subscription_next_number(text) from public, anon, authenticated;

create table public.subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  number text not null constraint subscription_invoices_number_key unique
    constraint subscription_invoices_number_format check (number ~ '^MLS-[0-9]{6,}$'),
  kind text not null
    constraint subscription_invoices_kind_value check (kind in ('subscription', 'extra_workers', 'lira_pack')),
  plan_code text not null
    constraint subscription_invoices_plan_value check (plan_code in ('services', 'workforce', 'operations', 'complete')),
  plan_version_id uuid not null references public.subscription_plans (id),
  cycle text not null constraint subscription_invoices_cycle_value check (cycle in ('monthly', 'annual')),
  period_start date not null,
  period_end date not null,
  issue_date date not null,
  due_date date not null,
  worker_count_id uuid,
  currency text not null default 'NGN' constraint subscription_invoices_currency check (currency = 'NGN'),
  subtotal_kobo bigint not null constraint subscription_invoices_subtotal check (subtotal_kobo >= 0),
  discount_bps integer not null constraint subscription_invoices_discount_bps check (discount_bps between 0 and 10000),
  discount_kobo bigint not null constraint subscription_invoices_discount check (discount_kobo >= 0),
  net_kobo bigint not null,
  vat_rate_bps integer not null constraint subscription_invoices_vat_bps check (vat_rate_bps between 0 and 2500),
  vat_kobo bigint not null constraint subscription_invoices_vat check (vat_kobo >= 0),
  total_kobo bigint not null constraint subscription_invoices_total check (total_kobo > 0),
  -- The seller as printed (Metalira's TIN and VAT registration from server env on the day).
  seller_vat_registered boolean not null,
  seller_tin text constraint subscription_invoices_seller_tin check (seller_tin is null or seller_tin ~ '^[0-9A-Za-z-]{6,20}$'),
  -- The buyer as printed on the day.
  buyer_name text not null constraint subscription_invoices_buyer_name check (char_length(buyer_name) between 1 and 200),
  buyer_tin text,
  buyer_address text,
  -- 'sandbox' while payments run on the provider's sandbox: no real money.
  provider_env text not null default 'sandbox'
    constraint subscription_invoices_env check (provider_env in ('sandbox', 'live')),
  requested_by uuid,
  -- Re-review L-E: cancelled by a credit note (set only by private.issue_subscription_credit_note,
  -- the one change the guard allows), so its period can be invoiced again.
  credited boolean not null default false,
  created_at timestamptz not null default now(),
  constraint subscription_invoices_organisation_id_id_key unique (organisation_id, id),
  constraint subscription_invoices_dates check (period_end > period_start and due_date >= issue_date),
  constraint subscription_invoices_count_fkey foreign key (organisation_id, worker_count_id)
    references public.subscription_worker_counts (organisation_id, id),
  -- MLSU8's sums, held by the table too.
  constraint subscription_invoices_sums check (
    net_kobo = subtotal_kobo - discount_kobo
    and discount_kobo = (subtotal_kobo * discount_bps + 5000) / 10000
    and vat_kobo = (net_kobo * vat_rate_bps + 5000) / 10000
    and total_kobo = net_kobo + vat_kobo
    and (seller_vat_registered or vat_rate_bps = 0)
    and (kind <> 'lira_pack' or discount_bps = 0)
  )
);

-- One invoice a period and kind (the daily job is idempotent); packs can repeat.
create unique index subscription_invoices_period_key
  on public.subscription_invoices (organisation_id, kind, period_start)
  where kind <> 'lira_pack' and not credited;
create index subscription_invoices_org_issue_idx
  on public.subscription_invoices (organisation_id, issue_date desc);

comment on table public.subscription_invoices is
  'Metalira''s own invoices to a customer company for its subscription (slice 9.4). Metalira is the seller; never mixed with the company''s client invoices. Posted when written: insert-only (rule 5), paid by a subscription_payments row. Numbered MLS-000001 in one series.';

-- Kept as written; the one change is `credited` set once by the credit note function, which marks
-- its transaction for that invoice (re-review L-E).
create function private.subscription_invoices_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and not old.credited and new.credited
    and (to_jsonb(new) - 'credited') = (to_jsonb(old) - 'credited')
    and coalesce(current_setting('metalira.subscription_credit', true), '') = old.id::text
  then
    return new;
  end if;
  raise exception '% is kept as written: rows are never changed or removed.', tg_table_name
    using errcode = 'MLSU7';
end;
$$;

revoke all on function private.subscription_invoices_guard() from public, anon, authenticated;

create trigger subscription_invoices_guard before update or delete on public.subscription_invoices
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.subscription_invoices_guard();
create trigger subscription_invoices_no_truncate before truncate on public.subscription_invoices
  for each statement execute function private.append_only_no_truncate();
alter table public.subscription_invoices enable always trigger subscription_invoices_guard;
alter table public.subscription_invoices enable always trigger subscription_invoices_no_truncate;
create trigger subscription_invoices_audit after insert on public.subscription_invoices
  for each row execute function private.audit_row_change();

create table public.subscription_invoice_lines (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  invoice_id uuid not null,
  line_no smallint not null constraint subscription_invoice_lines_no check (line_no between 1 and 50),
  kind text not null
    constraint subscription_invoice_lines_kind_value check (kind in ('company_fee', 'workers', 'extra_workers', 'lira_pack')),
  description text not null
    constraint subscription_invoice_lines_description check (
      char_length(description) between 1 and 200 and description !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  quantity integer not null constraint subscription_invoice_lines_quantity check (quantity between 1 and 10000000),
  unit_kobo bigint not null constraint subscription_invoice_lines_unit check (unit_kobo >= 0),
  amount_kobo bigint not null,
  constraint subscription_invoice_lines_amount check (amount_kobo = unit_kobo * quantity),
  constraint subscription_invoice_lines_line_key unique (invoice_id, line_no),
  constraint subscription_invoice_lines_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.subscription_invoices (organisation_id, id)
);

create index subscription_invoice_lines_org_invoice_idx
  on public.subscription_invoice_lines (organisation_id, invoice_id);

comment on table public.subscription_invoice_lines is
  'The lines of a Metalira subscription invoice (slice 9.4): company fee, active workers by band, workers above an annual commitment, a Lira pack. Insert-only with their invoice.';

create trigger subscription_invoice_lines_guard before update or delete on public.subscription_invoice_lines
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.subscription_kept_as_written();
create trigger subscription_invoice_lines_no_truncate before truncate on public.subscription_invoice_lines
  for each statement execute function private.append_only_no_truncate();
alter table public.subscription_invoice_lines enable always trigger subscription_invoice_lines_guard;
alter table public.subscription_invoice_lines enable always trigger subscription_invoice_lines_no_truncate;

create table public.subscription_checkouts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  invoice_id uuid not null,
  -- Our own reference for this attempt: the only thing a payment is attributed by (rule 7).
  payment_reference text not null constraint subscription_checkouts_reference_key unique
    constraint subscription_checkouts_reference_format check (payment_reference ~ '^MLSUB-[A-Za-z0-9-]{8,80}$'),
  amount_kobo bigint not null constraint subscription_checkouts_amount check (amount_kobo > 0),
  currency text not null default 'NGN' constraint subscription_checkouts_currency check (currency = 'NGN'),
  provider_env text not null constraint subscription_checkouts_env check (provider_env in ('sandbox', 'live')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint subscription_checkouts_organisation_id_id_key unique (organisation_id, id),
  constraint subscription_checkouts_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.subscription_invoices (organisation_id, id)
);

create index subscription_checkouts_org_invoice_idx on public.subscription_checkouts (organisation_id, invoice_id);

comment on table public.subscription_checkouts is
  'Each attempt to pay a subscription invoice through the payment provider''s checkout (slice 9.4), with our own payment reference. Insert-only. A confirmed payment is matched to its invoice only through this reference, read back from the provider.';

create trigger subscription_checkouts_guard before update or delete on public.subscription_checkouts
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.subscription_kept_as_written();
create trigger subscription_checkouts_no_truncate before truncate on public.subscription_checkouts
  for each statement execute function private.append_only_no_truncate();
alter table public.subscription_checkouts enable always trigger subscription_checkouts_guard;
alter table public.subscription_checkouts enable always trigger subscription_checkouts_no_truncate;
create trigger subscription_checkouts_audit after insert on public.subscription_checkouts
  for each row execute function private.audit_row_change();

create table public.subscription_payments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  invoice_id uuid not null,
  checkout_id uuid not null,
  provider text not null constraint subscription_payments_provider check (provider ~ '^[a-z]{2,20}$'),
  provider_env text not null constraint subscription_payments_env check (provider_env in ('sandbox', 'live')),
  -- The provider's reference: each one gives value at most once (rule 7).
  transaction_reference text not null constraint subscription_payments_transaction_key unique
    constraint subscription_payments_transaction_format check (transaction_reference ~ '^[A-Za-z0-9|_.-]{1,128}$'),
  amount_kobo bigint not null constraint subscription_payments_amount check (amount_kobo > 0),
  currency text not null constraint subscription_payments_currency check (currency = 'NGN'),
  paid_at timestamptz not null,
  method text constraint subscription_payments_method check (method is null or method ~ '^[A-Z_]{2,40}$'),
  receipt_number text not null constraint subscription_payments_receipt_key unique
    constraint subscription_payments_receipt_format check (receipt_number ~ '^MLR-[0-9]{6,}$'),
  recorded_at timestamptz not null default now(),
  constraint subscription_payments_organisation_id_id_key unique (organisation_id, id),
  constraint subscription_payments_invoice_key unique (invoice_id),
  constraint subscription_payments_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.subscription_invoices (organisation_id, id),
  constraint subscription_payments_checkout_fkey foreign key (organisation_id, checkout_id)
    references public.subscription_checkouts (organisation_id, id)
);

comment on table public.subscription_payments is
  'A confirmed payment of one subscription invoice (slice 9.4), recorded once per provider transaction reference after the webhook was verified and the transaction fetched again from the provider (rule 7). Also the receipt (MLR-000001). Insert-only.';

create trigger subscription_payments_guard before update or delete on public.subscription_payments
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.subscription_kept_as_written();
create trigger subscription_payments_no_truncate before truncate on public.subscription_payments
  for each statement execute function private.append_only_no_truncate();
alter table public.subscription_payments enable always trigger subscription_payments_guard;
alter table public.subscription_payments enable always trigger subscription_payments_no_truncate;
create trigger subscription_payments_audit after insert on public.subscription_payments
  for each row execute function private.audit_row_change();

create table public.lira_question_packs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  invoice_id uuid not null constraint lira_question_packs_invoice_key unique,
  questions integer not null constraint lira_question_packs_questions check (questions between 1 and 100000),
  -- The calendar month (Lagos) it is valid for: the month it was paid in.
  valid_month date not null constraint lira_question_packs_month check (extract(day from valid_month) = 1),
  granted_at timestamptz not null default now(),
  constraint lira_question_packs_organisation_id_id_key unique (organisation_id, id),
  constraint lira_question_packs_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.subscription_invoices (organisation_id, id)
);

comment on table public.lira_question_packs is
  'Lira questions bought on top of the plan''s allowance (slice 9.4): 1,000 for ₦10,000, valid for the calendar month paid in. Granted when its invoice is paid. Insert-only.';

create trigger lira_question_packs_guard before update or delete on public.lira_question_packs
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.subscription_kept_as_written();
create trigger lira_question_packs_no_truncate before truncate on public.lira_question_packs
  for each statement execute function private.append_only_no_truncate();
alter table public.lira_question_packs enable always trigger lira_question_packs_guard;
alter table public.lira_question_packs enable always trigger lira_question_packs_no_truncate;
create trigger lira_question_packs_audit after insert on public.lira_question_packs
  for each row execute function private.audit_row_change();

-- Notices sent once (claimed before sending; released if every email failed).
create table public.subscription_notices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  invoice_id uuid,
  kind text not null
    constraint subscription_notices_kind_value check (
      kind in ('trial_ending', 'trial_ended', 'invoice', 'reminder_3', 'reminder_7', 'reminder_12',
               'read_only', 'long_read_only', 'paid', 'plan_needs_change')
    ),
  claimed_at timestamptz not null default now(),
  constraint subscription_notices_organisation_id_id_key unique (organisation_id, id),
  constraint subscription_notices_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.subscription_invoices (organisation_id, id)
);

create unique index subscription_notices_once
  on public.subscription_notices (organisation_id, coalesce(invoice_id, '00000000-0000-0000-0000-000000000000'::uuid), kind);

comment on table public.subscription_notices is
  'Subscription emails to the company''s owners (slice 9.4): each kind once per invoice (or once per company), claimed before sending and released when every email failed.';

create trigger subscription_notices_no_truncate before truncate on public.subscription_notices
  for each statement execute function private.append_only_no_truncate();
alter table public.subscription_notices enable always trigger subscription_notices_no_truncate;

-- RLS: the billing readers, Settings shown; nobody writes directly.
do $$
declare
  t text;
begin
  foreach t in array array[
    'subscription_worker_counts', 'subscription_invoices', 'subscription_invoice_lines',
    'subscription_checkouts', 'subscription_payments', 'lira_question_packs', 'subscription_notices'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (organisation_id in '
      '(select private.role_org_ids(array[''owner'', ''super_admin'', ''finance''])))',
      t || '_select', t);
    execute format(
      'create policy %I on public.%I as restrictive for select to authenticated using '
      '(organisation_id not in (select private.hidden_area_org_ids(array[''settings''])))',
      t || '_area', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
    values (t, '{settings}', null, null, false, null);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Webhook events and Metalira's own ledger (private)
-- ---------------------------------------------------------------------------------------------

create table private.subscription_webhook_events (
  id uuid primary key default gen_random_uuid(),
  transaction_reference text not null
    constraint subscription_webhook_events_reference_format check (transaction_reference ~ '^[A-Za-z0-9|_.-]{1,128}$'),
  outcome text not null
    constraint subscription_webhook_events_outcome check (
      outcome in ('paid', 'unknown_reference', 'not_paid', 'needs_review', 'mismatch', 'already_paid')
    ),
  organisation_id uuid,
  invoice_id uuid,
  received_at timestamptz not null default now(),
  -- Review M2: one row per reference and outcome. Only subscription_payments is once-only, so a
  -- reference first seen as not paid or for review can still settle when a later fetch says paid.
  constraint subscription_webhook_events_outcome_key unique (transaction_reference, outcome)
);

comment on table private.subscription_webhook_events is
  'Each outcome a provider transaction reference was settled with (slice 9.4): one row per reference and outcome. No body, no payer details (rule 7). Insert-only. Value is given once per reference by the unique index on subscription_payments.';

create trigger subscription_webhook_events_guard before update or delete on private.subscription_webhook_events
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.subscription_kept_as_written();
create trigger subscription_webhook_events_no_truncate before truncate on private.subscription_webhook_events
  for each statement execute function private.append_only_no_truncate();
alter table private.subscription_webhook_events enable always trigger subscription_webhook_events_guard;
alter table private.subscription_webhook_events enable always trigger subscription_webhook_events_no_truncate;
revoke all on table private.subscription_webhook_events from public, anon, authenticated, service_role;

-- Metalira's sales ledger: its own copy of every invoice and payment as the seller. No
-- organisation_id column on purpose (buyer_organisation_id, no foreign key): 9.2's deletion of a
-- company's data leaves it, because Metalira keeps its own tax records (how long: for the
-- accountant, docs/RULES_NIGERIA.md). Company name and amounts only, no personal data.
create table private.metalira_sales_ledger (
  id uuid primary key default gen_random_uuid(),
  entry_kind text not null
    constraint metalira_sales_ledger_kind check (entry_kind in ('invoice', 'payment', 'credit_note')),
  document_number text not null constraint metalira_sales_ledger_number_key unique,
  invoice_number text not null,
  buyer_organisation_id uuid not null,
  buyer_name text not null,
  on_date date not null,
  net_kobo bigint not null,
  vat_kobo bigint not null,
  total_kobo bigint not null,
  currency text not null default 'NGN',
  transaction_reference text constraint metalira_sales_ledger_transaction_key unique,
  provider_env text not null,
  created_at timestamptz not null default now(),
  constraint metalira_sales_ledger_payment check ((entry_kind = 'payment') = (transaction_reference is not null))
);

create trigger metalira_sales_ledger_guard before update or delete on private.metalira_sales_ledger
  for each row
  when (not private.deleting_company())
  execute function private.subscription_kept_as_written();
create trigger metalira_sales_ledger_no_truncate before truncate on private.metalira_sales_ledger
  for each statement execute function private.append_only_no_truncate();
alter table private.metalira_sales_ledger enable always trigger metalira_sales_ledger_guard;
alter table private.metalira_sales_ledger enable always trigger metalira_sales_ledger_no_truncate;
revoke all on table private.metalira_sales_ledger from public, anon, authenticated, service_role;

-- Review M1: money that reached Metalira but gave no value (a second payment of an invoice already
-- paid, a part or overpayment, a wrong amount, currency or environment), with its amount, for
-- Metalira to review and refund by hand (docs/OPERATIONS.md "Subscription payments to review").
-- No organisation_id column on purpose (buyer_organisation_id): a refund owed outlives 9.2's
-- deletion of the company's data. Insert-only; one row per reference and outcome.
create table private.subscription_unapplied_payments (
  id uuid primary key default gen_random_uuid(),
  transaction_reference text not null
    constraint subscription_unapplied_payments_reference_format check (transaction_reference ~ '^[A-Za-z0-9|_.-]{1,128}$'),
  outcome text not null
    constraint subscription_unapplied_payments_outcome check (outcome in ('already_paid', 'needs_review', 'mismatch')),
  buyer_organisation_id uuid,
  invoice_id uuid,
  invoice_number text,
  payment_reference text,
  amount_kobo bigint,
  currency text,
  provider_env text,
  recorded_at timestamptz not null default now(),
  constraint subscription_unapplied_payments_key unique (transaction_reference, outcome)
);

create trigger subscription_unapplied_payments_guard before update or delete on private.subscription_unapplied_payments
  for each row
  when (not private.deleting_company())
  execute function private.subscription_kept_as_written();
create trigger subscription_unapplied_payments_no_truncate before truncate on private.subscription_unapplied_payments
  for each statement execute function private.append_only_no_truncate();
alter table private.subscription_unapplied_payments enable always trigger subscription_unapplied_payments_guard;
alter table private.subscription_unapplied_payments enable always trigger subscription_unapplied_payments_no_truncate;
revoke all on table private.subscription_unapplied_payments from public, anon, authenticated, service_role;

-- Re-review M-B: what still needs a look. A reference first seen for review (or with a wrong
-- amount) that later settled as paid gave value, so it is no longer money to refund.
create view private.subscription_payments_to_review
with (security_invoker = true)
as
  select u.*
  from private.subscription_unapplied_payments u
  where not exists (
    select 1 from public.subscription_payments p where p.transaction_reference = u.transaction_reference
  );

revoke all on private.subscription_payments_to_review from public, anon, authenticated, service_role;

-- Review M3: a credit note cancels a whole subscription invoice (a void, or the record of a refund
-- Metalira makes by hand), its VAT reversed with it. Numbered MLC-000001. Insert-only, one per
-- invoice, written only by private.issue_subscription_credit_note (service role or the database
-- owner in the SQL editor; no app screen). A credited invoice is never due again.
create table public.subscription_credit_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  invoice_id uuid not null constraint subscription_credit_notes_invoice_key unique,
  number text not null constraint subscription_credit_notes_number_key unique
    constraint subscription_credit_notes_number_format check (number ~ '^MLC-[0-9]{6,}$'),
  reason text not null
    constraint subscription_credit_notes_reason check (
      char_length(btrim(reason)) between 3 and 300 and reason !~ '[\x01-\x1f\x7f-\x9f<>]'
    ),
  net_kobo bigint not null constraint subscription_credit_notes_net check (net_kobo >= 0),
  vat_kobo bigint not null constraint subscription_credit_notes_vat check (vat_kobo >= 0),
  total_kobo bigint not null,
  -- The invoice was paid: Metalira owes the money back (refunded by hand, outside the app).
  refund_due boolean not null,
  issued_by text not null constraint subscription_credit_notes_by check (char_length(btrim(issued_by)) between 2 and 120),
  issue_date date not null,
  created_at timestamptz not null default now(),
  constraint subscription_credit_notes_organisation_id_id_key unique (organisation_id, id),
  constraint subscription_credit_notes_total check (total_kobo = net_kobo + vat_kobo),
  constraint subscription_credit_notes_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.subscription_invoices (organisation_id, id)
);

comment on table public.subscription_credit_notes is
  'Credit notes on Metalira''s subscription invoices (slice 9.4 review M3): a whole invoice cancelled, VAT reversed, for a void or a refund made by hand. Insert-only, service role or the database owner only.';

create trigger subscription_credit_notes_guard before update or delete on public.subscription_credit_notes
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.subscription_kept_as_written();
create trigger subscription_credit_notes_no_truncate before truncate on public.subscription_credit_notes
  for each statement execute function private.append_only_no_truncate();
alter table public.subscription_credit_notes enable always trigger subscription_credit_notes_guard;
alter table public.subscription_credit_notes enable always trigger subscription_credit_notes_no_truncate;
create trigger subscription_credit_notes_audit after insert on public.subscription_credit_notes
  for each row execute function private.audit_row_change();

alter table public.subscription_credit_notes enable row level security;
create policy subscription_credit_notes_select on public.subscription_credit_notes
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'finance'])));
create policy subscription_credit_notes_area on public.subscription_credit_notes
  as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['settings'])));
revoke all on table public.subscription_credit_notes from public, anon, authenticated, service_role;
grant select on table public.subscription_credit_notes to authenticated, service_role;
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('subscription_credit_notes', '{settings}', null, null, false, null);

-- An invoice still to pay: no payment and no credit note.
create function private.subscription_invoice_open(p_invoice_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.subscription_payments p where p.invoice_id = p_invoice_id)
    and not exists (select 1 from public.subscription_credit_notes c where c.invoice_id = p_invoice_id)
$$;

revoke all on function private.subscription_invoice_open(uuid) from public, anon, authenticated;
grant execute on function private.subscription_invoice_open(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. Status
-- ---------------------------------------------------------------------------------------------

-- Works the status out from the data and stores it when it changed. The oldest unpaid
-- subscription invoice (Lira packs never count) decides: due today past_due, days 1 to 14 grace,
-- day 15 on read_only. With none: trialing until the trial ends; after it, read_only when no plan
-- was ever started (no choice made), else active. An open account closure (9.2) is cancelled:
-- nothing is billed or paused while it is closed.
create function private.subscription_refresh_status(p_organisation_id uuid, p_today date)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
  v_due date;
  v_status text;
begin
  select * into v_sub from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
  for update;
  if not found then
    return null;
  end if;
  select min(i.due_date) into v_due
  from public.subscription_invoices i
  where i.organisation_id = p_organisation_id
    and i.kind <> 'lira_pack'
    and private.subscription_invoice_open(i.id);

  if exists (
    select 1 from public.company_closures c
    where c.organisation_id = p_organisation_id and c.cancelled_at is null
  ) then
    v_status := 'cancelled';
  elsif v_due is not null and p_today >= v_due then
    v_status := case
      when p_today - v_due = 0 then 'past_due'
      when p_today - v_due <= 14 then 'grace'
      else 'read_only'
    end;
  elsif v_sub.period_start is null then
    v_status := case when p_today < v_sub.trial_ends_on then 'trialing' else 'read_only' end;
  else
    v_status := 'active';
  end if;

  if v_status is distinct from v_sub.status then
    update public.company_subscriptions s
    set status = v_status, status_since = p_today, updated_at = now()
    where s.organisation_id = p_organisation_id;
  end if;
  return v_status;
end;
$$;

create function public.refresh_subscription_status(p_organisation_id uuid, p_today date)
returns text
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.subscription_refresh_status(p_organisation_id, p_today)
$$;

revoke all on function private.subscription_refresh_status(uuid, date) from public, anon, authenticated;
revoke all on function public.refresh_subscription_status(uuid, date) from public, anon, authenticated;
grant execute on function private.subscription_refresh_status(uuid, date) to service_role;
grant execute on function public.refresh_subscription_status(uuid, date) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 8. The owner's choices (owner only, never Lira)
-- ---------------------------------------------------------------------------------------------

create function private.subscription_assert_owner(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The subscription is changed on screen, not through Lira.' using errcode = 'MLSU5';
  end if;
  if private.session_uid() is null
    or not private.has_role(p_organisation_id, array['owner'])
  then
    raise exception 'Only an owner changes the plan.' using errcode = '42501';
  end if;
  if p_organisation_id in (select private.hidden_area_org_ids(array['settings'])) then
    raise exception 'Your role hides Settings.' using errcode = 'MLAR1';
  end if;
end;
$$;

revoke all on function private.subscription_assert_owner(uuid) from public, anon;
grant execute on function private.subscription_assert_owner(uuid) to authenticated;

-- The plan, cycle and (annual) committed workers for the next invoice, or for the trial's end.
-- Services needs no active worker and at most 3 manager logins (MLSU4).
create function private.choose_subscription_plan(
  p_organisation_id uuid,
  p_plan_code text,
  p_cycle text,
  p_committed_workers integer
)
returns public.company_subscriptions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.company_subscriptions;
  v_plan public.subscription_plans;
begin
  perform private.subscription_assert_owner(p_organisation_id);
  v_plan := private.subscription_plan_on(p_plan_code, private.subscription_today());
  if v_plan.id is null then
    raise exception 'Choose one of the plans.' using errcode = 'MLSUA';
  end if;
  if p_cycle is null or p_cycle not in ('monthly', 'annual') then
    raise exception 'Choose monthly or annual billing.' using errcode = 'MLSUA';
  end if;
  if p_cycle = 'annual' and v_plan.includes_workers
    and (p_committed_workers is null or p_committed_workers not between 0 and 1000000)
  then
    raise exception 'Annual billing needs the number of workers you commit to.' using errcode = 'MLSUA';
  end if;
  if p_cycle = 'monthly' and p_committed_workers is not null then
    raise exception 'Monthly billing counts active workers each month; no commitment.' using errcode = 'MLSUA';
  end if;
  if p_plan_code = 'services' then
    if exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.status = 'active'
    ) then
      raise exception 'The Services plan has no workers. End their employment first, or choose Workforce, Operations or Complete.'
        using errcode = 'MLSU4';
    end if;
    if (
      select count(*) from public.memberships m
      where m.organisation_id = p_organisation_id and m.role::text not in ('worker', 'client_approver')
    ) > 3 then
      raise exception 'The Services plan has 3 manager logins. Remove the others first, or choose another plan.'
        using errcode = 'MLSU4';
    end if;
  end if;

  update public.company_subscriptions s
  set chosen_plan_code = p_plan_code,
      chosen_cycle = p_cycle,
      chosen_committed_workers = case
        when p_cycle = 'annual' then case when v_plan.includes_workers then p_committed_workers else 0 end
      end,
      chosen_at = now(),
      chosen_by = private.session_uid(),
      updated_at = now()
  where s.organisation_id = p_organisation_id
  returning * into v_row;
  if not found then
    raise exception 'No subscription for this company.' using errcode = 'MLSUA';
  end if;
  return v_row;
end;
$$;

create function public.choose_subscription_plan(
  p_organisation_id uuid,
  p_plan_code text,
  p_cycle text,
  p_committed_workers integer
)
returns public.company_subscriptions
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.choose_subscription_plan(p_organisation_id, p_plan_code, p_cycle, p_committed_workers)
$$;

revoke all on function private.choose_subscription_plan(uuid, text, text, integer) from public, anon;
revoke all on function public.choose_subscription_plan(uuid, text, text, integer) from public, anon;
grant execute on function private.choose_subscription_plan(uuid, text, text, integer) to authenticated;
grant execute on function public.choose_subscription_plan(uuid, text, text, integer) to authenticated;

-- The trial, once, by 15 days, while it runs (to reach a first payday).
create function private.extend_subscription_trial(p_organisation_id uuid)
returns date
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
begin
  perform private.subscription_assert_owner(p_organisation_id);
  select * into v_sub from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
  for update;
  if not found or v_sub.status <> 'trialing' or v_sub.period_start is not null
    or private.subscription_today() >= v_sub.trial_ends_on
  then
    raise exception 'Only a trial that is still running can be extended.' using errcode = 'MLSU6';
  end if;
  if v_sub.trial_extended_at is not null then
    raise exception 'The trial was already extended once.' using errcode = 'MLSU6';
  end if;
  update public.company_subscriptions s
  set trial_ends_on = s.trial_ends_on + 15,
      trial_extended_at = now(),
      trial_extended_by = private.session_uid(),
      updated_at = now()
  where s.organisation_id = p_organisation_id;
  return v_sub.trial_ends_on + 15;
end;
$$;

create function public.extend_subscription_trial(p_organisation_id uuid)
returns date
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.extend_subscription_trial(p_organisation_id)
$$;

revoke all on function private.extend_subscription_trial(uuid) from public, anon;
revoke all on function public.extend_subscription_trial(uuid) from public, anon;
grant execute on function private.extend_subscription_trial(uuid) to authenticated;
grant execute on function public.extend_subscription_trial(uuid) to authenticated;

-- Review M4: "Start my plan now". An owner who has chosen a plan ends the trial today (or
-- tomorrow, for a trial that began today), so the paid plan, without the trial's 50-worker cap,
-- starts at the server's next step for the company (run at once by the action).
create function private.start_subscription_now(p_organisation_id uuid)
returns date
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
  v_end date;
begin
  perform private.subscription_assert_owner(p_organisation_id);
  select * into v_sub from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
  for update;
  if not found or v_sub.status <> 'trialing' or v_sub.period_start is not null then
    raise exception 'Only a running trial can end early.' using errcode = 'MLSU6';
  end if;
  if v_sub.chosen_plan_code is null then
    raise exception 'Choose a plan first.' using errcode = 'MLSUA';
  end if;
  v_end := greatest(private.subscription_today(), v_sub.trial_started_on + 1);
  if v_end < v_sub.trial_ends_on then
    update public.company_subscriptions s
    set trial_ends_on = v_end, updated_at = now()
    where s.organisation_id = p_organisation_id;
  end if;
  return least(v_end, v_sub.trial_ends_on);
end;
$$;

create function public.start_subscription_now(p_organisation_id uuid)
returns date
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.start_subscription_now(p_organisation_id)
$$;

revoke all on function private.start_subscription_now(uuid) from public, anon;
revoke all on function public.start_subscription_now(uuid) from public, anon;
grant execute on function private.start_subscription_now(uuid) to authenticated;
grant execute on function public.start_subscription_now(uuid) to authenticated;

-- Q5: Metalira staff only. No app path, no grant: run as the database owner in the SQL editor
-- (docs/PHASE_9.md "What 9.4 built"). Applies from the next invoice. Audited by the row trigger.
create function private.set_subscription_discount(p_organisation_id uuid, p_bps integer, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_bps is null or p_bps not between 0 and 10000 then
    raise exception 'A discount is 0 to 10,000 basis points.' using errcode = '22023';
  end if;
  update public.company_subscriptions s
  set discount_bps = p_bps,
      discount_reason = case when p_bps = 0 then null else btrim(p_reason) end,
      updated_at = now()
  where s.organisation_id = p_organisation_id;
  if not found then
    raise exception 'No subscription for this company.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function private.set_subscription_discount(uuid, integer, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 9. The server's writes (service role only)
-- ---------------------------------------------------------------------------------------------

-- Starts a paid period: the plan chosen (or kept), the cycle, the period and, for annual, the
-- year. Pinned to the period the server read (p_expected_start), so two runs never both move it.
create function private.start_subscription_period(
  p_organisation_id uuid,
  p_expected_start date,
  p_anchor date,
  p_start date,
  p_end date,
  p_plan_code text,
  p_cycle text,
  p_committed_workers integer,
  p_annual_start date,
  p_annual_end date
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- Re-review M-A: Services never starts while the company has active workers.
  if p_plan_code = 'services' and exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.status = 'active'
  ) then
    raise exception 'The Services plan has no workers; the company has active workers.' using errcode = 'MLSU4';
  end if;
  update public.company_subscriptions s
  set billing_anchor = p_anchor,
      period_start = p_start,
      period_end = p_end,
      plan_code = p_plan_code,
      cycle = p_cycle,
      committed_workers = case when p_cycle = 'annual' then p_committed_workers end,
      annual_start = case when p_cycle = 'annual' then p_annual_start end,
      annual_end = case when p_cycle = 'annual' then p_annual_end end,
      -- The choice is used up once it applies.
      chosen_plan_code = case
        when s.chosen_plan_code = p_plan_code and s.chosen_cycle = p_cycle then null
        else s.chosen_plan_code
      end,
      chosen_cycle = case
        when s.chosen_plan_code = p_plan_code and s.chosen_cycle = p_cycle then null
        else s.chosen_cycle
      end,
      chosen_committed_workers = case
        when s.chosen_plan_code = p_plan_code and s.chosen_cycle = p_cycle then null
        else s.chosen_committed_workers
      end,
      updated_at = now()
  where s.organisation_id = p_organisation_id
    and s.period_start is not distinct from p_expected_start;
  return found;
end;
$$;

create function public.start_subscription_period(
  p_organisation_id uuid, p_expected_start date, p_anchor date, p_start date, p_end date,
  p_plan_code text, p_cycle text, p_committed_workers integer, p_annual_start date, p_annual_end date
)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.start_subscription_period(p_organisation_id, p_expected_start, p_anchor, p_start,
    p_end, p_plan_code, p_cycle, p_committed_workers, p_annual_start, p_annual_end)
$$;

revoke all on function private.start_subscription_period(uuid, date, date, date, date, text, text, integer, date, date) from public, anon, authenticated;
revoke all on function public.start_subscription_period(uuid, date, date, date, date, text, text, integer, date, date) from public, anon, authenticated;
grant execute on function private.start_subscription_period(uuid, date, date, date, date, text, text, integer, date, date) to service_role;
grant execute on function public.start_subscription_period(uuid, date, date, date, date, text, text, integer, date, date) to service_role;

-- Writes one invoice with its lines, posted at once. The server prices it
-- (src/lib/subscriptions/pricing.ts); this checks every line and the sums (MLSU8), takes the
-- discount from the company's own row (never from the caller) and the expected total from the
-- caller, so the two prices must agree. Idempotent per company, kind and period start: a second
-- call returns the first invoice.
create function private.issue_subscription_invoice(
  p_organisation_id uuid,
  p_kind text,
  p_plan_code text,
  p_cycle text,
  p_period_start date,
  p_period_end date,
  p_issue_date date,
  p_due_date date,
  p_worker_count_id uuid,
  p_lines jsonb,
  p_vat_registered boolean,
  p_vat_rate_bps integer,
  p_seller_tin text,
  p_provider_env text,
  p_expected_total_kobo bigint,
  p_requested_by uuid
)
returns public.subscription_invoices
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_existing public.subscription_invoices;
  v_row public.subscription_invoices;
  v_plan public.subscription_plans;
  v_org public.organisations;
  v_discount integer;
  v_line jsonb;
  v_no integer := 0;
  v_subtotal bigint := 0;
  v_qty bigint;
  v_unit bigint;
  v_amount bigint;
  v_discount_kobo bigint;
  v_net bigint;
  v_vat bigint;
  v_rate integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('subscription_invoice:' || p_organisation_id::text, 0));
  if p_kind <> 'lira_pack' then
    select * into v_existing from public.subscription_invoices i
    where i.organisation_id = p_organisation_id and i.kind = p_kind and i.period_start = p_period_start
      and not i.credited;
    if found then
      return v_existing;
    end if;
  else
    -- Review M3: an unpaid pack invoice of the same Lagos month is handed back, never a second
    -- one; at most 3 unpaid pack invoices at any time (MLSU9).
    select * into v_existing from public.subscription_invoices i
    where i.organisation_id = p_organisation_id and i.kind = 'lira_pack'
      and date_trunc('month', i.issue_date) = date_trunc('month', p_issue_date)
      and private.subscription_invoice_open(i.id)
    order by i.created_at desc
    limit 1;
    if found then
      return v_existing;
    end if;
    if (
      select count(*) from public.subscription_invoices i
      where i.organisation_id = p_organisation_id and i.kind = 'lira_pack'
        and private.subscription_invoice_open(i.id)
    ) >= 3 then
      raise exception 'Pay or cancel the Lira question invoices already open first.' using errcode = 'MLSU9';
    end if;
  end if;
  select * into v_org from public.organisations o where o.id = p_organisation_id;
  if not found then
    raise exception 'No such company.' using errcode = '22023';
  end if;
  v_plan := private.subscription_plan_on(p_plan_code, p_issue_date);
  if v_plan.id is null then
    raise exception 'No plan version in force on the issue date.' using errcode = 'MLSU8';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 50 then
    raise exception 'An invoice has 1 to 50 lines.' using errcode = 'MLSU8';
  end if;
  if p_vat_registered is null or p_vat_rate_bps is null or p_vat_rate_bps not between 0 and 2500
    or (not p_vat_registered and p_vat_rate_bps <> 0)
  then
    raise exception 'VAT is charged only while Metalira is VAT registered.' using errcode = 'MLSU8';
  end if;
  v_rate := p_vat_rate_bps;
  select coalesce(s.discount_bps, 0) into v_discount
  from public.company_subscriptions s where s.organisation_id = p_organisation_id;
  if p_kind = 'lira_pack' then
    v_discount := 0;
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'quantity')::bigint;
    v_unit := (v_line ->> 'unit_kobo')::bigint;
    v_amount := (v_line ->> 'amount_kobo')::bigint;
    if v_qty is null or v_unit is null or v_amount is null or v_amount <> v_qty * v_unit then
      raise exception 'A line''s amount must be quantity times unit.' using errcode = 'MLSU8';
    end if;
    if (p_kind = 'lira_pack') <> ((v_line ->> 'kind') = 'lira_pack')
      or (p_kind = 'extra_workers') <> ((v_line ->> 'kind') = 'extra_workers')
    then
      raise exception 'A line doesn''t belong on this kind of invoice.' using errcode = 'MLSU8';
    end if;
    v_subtotal := v_subtotal + v_amount;
  end loop;

  v_discount_kobo := (v_subtotal * v_discount + 5000) / 10000;
  v_net := v_subtotal - v_discount_kobo;
  v_vat := (v_net * v_rate + 5000) / 10000;
  if p_expected_total_kobo is distinct from v_net + v_vat then
    raise exception 'The invoice''s total doesn''t match the price worked out by the server.'
      using errcode = 'MLSU8';
  end if;

  insert into public.subscription_invoices (
    organisation_id, number, kind, plan_code, plan_version_id, cycle, period_start, period_end,
    issue_date, due_date, worker_count_id, subtotal_kobo, discount_bps, discount_kobo, net_kobo,
    vat_rate_bps, vat_kobo, total_kobo, seller_vat_registered, seller_tin, buyer_name, buyer_tin,
    buyer_address, provider_env, requested_by
  ) values (
    p_organisation_id, private.subscription_next_number('MLS'), p_kind, p_plan_code, v_plan.id,
    p_cycle, p_period_start, p_period_end, p_issue_date, p_due_date, p_worker_count_id,
    v_subtotal, v_discount, v_discount_kobo, v_net, v_rate, v_vat, v_net + v_vat,
    p_vat_registered, nullif(btrim(coalesce(p_seller_tin, '')), ''),
    left(coalesce(nullif(btrim(v_org.legal_name), ''), v_org.name), 200), v_org.tin,
    left(v_org.address, 500), p_provider_env, p_requested_by
  )
  returning * into v_row;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_no := v_no + 1;
    insert into public.subscription_invoice_lines (
      organisation_id, invoice_id, line_no, kind, description, quantity, unit_kobo, amount_kobo
    ) values (
      p_organisation_id, v_row.id, v_no, v_line ->> 'kind', v_line ->> 'description',
      (v_line ->> 'quantity')::integer, (v_line ->> 'unit_kobo')::bigint, (v_line ->> 'amount_kobo')::bigint
    );
  end loop;

  insert into private.metalira_sales_ledger (
    entry_kind, document_number, invoice_number, buyer_organisation_id, buyer_name, on_date,
    net_kobo, vat_kobo, total_kobo, provider_env
  ) values (
    'invoice', v_row.number, v_row.number, p_organisation_id, v_row.buyer_name, v_row.issue_date,
    v_row.net_kobo, v_row.vat_kobo, v_row.total_kobo, v_row.provider_env
  );
  return v_row;
end;
$$;

create function public.issue_subscription_invoice(
  p_organisation_id uuid, p_kind text, p_plan_code text, p_cycle text, p_period_start date,
  p_period_end date, p_issue_date date, p_due_date date, p_worker_count_id uuid, p_lines jsonb,
  p_vat_registered boolean, p_vat_rate_bps integer, p_seller_tin text, p_provider_env text,
  p_expected_total_kobo bigint, p_requested_by uuid
)
returns public.subscription_invoices
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.issue_subscription_invoice(p_organisation_id, p_kind, p_plan_code, p_cycle,
    p_period_start, p_period_end, p_issue_date, p_due_date, p_worker_count_id, p_lines,
    p_vat_registered, p_vat_rate_bps, p_seller_tin, p_provider_env, p_expected_total_kobo,
    p_requested_by)
$$;

revoke all on function private.issue_subscription_invoice(uuid, text, text, text, date, date, date, date, uuid, jsonb, boolean, integer, text, text, bigint, uuid) from public, anon, authenticated;
revoke all on function public.issue_subscription_invoice(uuid, text, text, text, date, date, date, date, uuid, jsonb, boolean, integer, text, text, bigint, uuid) from public, anon, authenticated;
grant execute on function private.issue_subscription_invoice(uuid, text, text, text, date, date, date, date, uuid, jsonb, boolean, integer, text, text, bigint, uuid) to service_role;
grant execute on function public.issue_subscription_invoice(uuid, text, text, text, date, date, date, date, uuid, jsonb, boolean, integer, text, text, bigint, uuid) to service_role;

-- One checkout attempt for an unpaid invoice of this company (MLSU9 otherwise).
create function private.begin_subscription_checkout(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_payment_reference text,
  p_provider_env text,
  p_created_by uuid
)
returns public.subscription_checkouts
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_invoice public.subscription_invoices;
  v_row public.subscription_checkouts;
begin
  select * into v_invoice from public.subscription_invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'MLSU9';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('subscription_checkout:' || p_invoice_id::text, 0));
  if exists (select 1 from public.subscription_payments p where p.invoice_id = p_invoice_id) then
    raise exception 'That invoice is already paid.' using errcode = 'MLSU9';
  end if;
  if exists (select 1 from public.subscription_credit_notes c where c.invoice_id = p_invoice_id) then
    raise exception 'That invoice was cancelled by a credit note.' using errcode = 'MLSU9';
  end if;
  -- Review M1: one payment page at a time per invoice. The provider's checkout lasts 40 minutes,
  -- so a second one inside that window could take the invoice's money twice.
  if exists (
    select 1 from public.subscription_checkouts c
    where c.invoice_id = p_invoice_id and c.created_at > now() - interval '40 minutes'
  ) then
    raise exception 'A payment for this invoice was started in the last 40 minutes. Finish it on its page, or try again once it has expired.'
      using errcode = 'MLSU9';
  end if;
  if v_invoice.provider_env <> p_provider_env then
    raise exception 'That invoice was made for the other payment environment.' using errcode = 'MLSU9';
  end if;
  if (
    select count(*) from public.subscription_checkouts c
    where c.organisation_id = p_organisation_id and c.created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'Too many payment attempts in the last hour. Try again later.' using errcode = 'MLSU9';
  end if;
  insert into public.subscription_checkouts (
    organisation_id, invoice_id, payment_reference, amount_kobo, provider_env, created_by
  ) values (
    p_organisation_id, p_invoice_id, p_payment_reference, v_invoice.total_kobo, p_provider_env, p_created_by
  )
  returning * into v_row;
  return v_row;
end;
$$;

create function public.begin_subscription_checkout(
  p_organisation_id uuid, p_invoice_id uuid, p_payment_reference text, p_provider_env text, p_created_by uuid
)
returns public.subscription_checkouts
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.begin_subscription_checkout(p_organisation_id, p_invoice_id,
    p_payment_reference, p_provider_env, p_created_by)
$$;

revoke all on function private.begin_subscription_checkout(uuid, uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.begin_subscription_checkout(uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function private.begin_subscription_checkout(uuid, uuid, text, text, uuid) to service_role;
grant execute on function public.begin_subscription_checkout(uuid, uuid, text, text, uuid) to service_role;

-- Settles one transaction the server fetched again from the provider (rule 7). The company and
-- invoice come only from our own payment reference (subscription_checkouts). Value is given only
-- when the provider says paid in full and the amount, currency and environment equal the invoice
-- exactly. Once-only lives on subscription_payments alone (review M2): a reference that already
-- gave value returns 'duplicate' and changes nothing; one seen before as not paid or for review is
-- settled again (each outcome logged once), so a later PAID still gives value. A pending
-- transaction writes nothing. Money that gave no value (already_paid, needs_review, mismatch) is
-- kept with its amount in private.subscription_unapplied_payments for review (review M1).
create function private.record_subscription_payment(
  p_transaction_reference text,
  p_payment_reference text,
  p_status text,
  p_amount_kobo bigint,
  p_currency text,
  p_provider text,
  p_provider_env text,
  p_paid_at timestamptz default null,
  p_method text default null
)
returns table (outcome text, organisation_id uuid, invoice_id uuid, payment_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_checkout public.subscription_checkouts;
  v_invoice public.subscription_invoices;
  v_outcome text;
  v_payment public.subscription_payments;
  v_paid_day date;
begin
  if p_transaction_reference is null or p_transaction_reference !~ '^[A-Za-z0-9|_.-]{1,128}$' then
    raise exception 'Not a transaction reference.' using errcode = '22023';
  end if;
  if p_status is null or p_status not in ('successful', 'needs_review', 'failed', 'pending') then
    raise exception 'Not a status.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('subscription_tx:' || p_transaction_reference, 0));

  if exists (
    select 1 from public.subscription_payments p
    where p.transaction_reference = p_transaction_reference
  ) then
    return query select 'duplicate'::text, null::uuid, null::uuid, null::uuid;
    return;
  end if;
  if p_status = 'pending' then
    return query select 'pending'::text, null::uuid, null::uuid, null::uuid;
    return;
  end if;

  select * into v_checkout from public.subscription_checkouts c
  where c.payment_reference = p_payment_reference;
  if not found then
    v_outcome := 'unknown_reference';
  else
    select * into v_invoice from public.subscription_invoices i
    where i.organisation_id = v_checkout.organisation_id and i.id = v_checkout.invoice_id
    for update;
    if p_status = 'failed' then
      v_outcome := 'not_paid';
    elsif p_status = 'needs_review' then
      v_outcome := 'needs_review';
    elsif p_amount_kobo is distinct from v_invoice.total_kobo
      or p_currency is distinct from v_invoice.currency
      or p_provider_env is distinct from v_invoice.provider_env
    then
      v_outcome := 'mismatch';
    elsif not private.subscription_invoice_open(v_invoice.id) then
      v_outcome := 'already_paid';
    else
      v_outcome := 'paid';
    end if;
  end if;

  insert into private.subscription_webhook_events (transaction_reference, outcome, organisation_id, invoice_id)
  values (p_transaction_reference, v_outcome, v_checkout.organisation_id, v_checkout.invoice_id)
  on conflict on constraint subscription_webhook_events_outcome_key do nothing;

  if v_outcome in ('already_paid', 'needs_review', 'mismatch') then
    insert into private.subscription_unapplied_payments (
      transaction_reference, outcome, buyer_organisation_id, invoice_id, invoice_number,
      payment_reference, amount_kobo, currency, provider_env
    ) values (
      p_transaction_reference, v_outcome, v_checkout.organisation_id, v_checkout.invoice_id,
      v_invoice.number, p_payment_reference, p_amount_kobo, p_currency, p_provider_env
    )
    on conflict on constraint subscription_unapplied_payments_key do nothing;
  end if;

  if v_outcome = 'paid' then
    insert into public.subscription_payments (
      organisation_id, invoice_id, checkout_id, provider, provider_env, transaction_reference,
      amount_kobo, currency, paid_at, method, receipt_number
    ) values (
      v_invoice.organisation_id, v_invoice.id, v_checkout.id, p_provider, p_provider_env,
      p_transaction_reference, p_amount_kobo, p_currency, coalesce(p_paid_at, now()),
      case when p_method ~ '^[A-Z_]{2,40}$' then p_method end,
      private.subscription_next_number('MLR')
    )
    returning * into v_payment;
    insert into private.metalira_sales_ledger (
      entry_kind, document_number, invoice_number, buyer_organisation_id, buyer_name, on_date,
      net_kobo, vat_kobo, total_kobo, transaction_reference, provider_env
    ) values (
      'payment', v_payment.receipt_number, v_invoice.number, v_invoice.organisation_id,
      v_invoice.buyer_name, (v_payment.paid_at at time zone 'Africa/Lagos')::date,
      v_invoice.net_kobo, v_invoice.vat_kobo, v_invoice.total_kobo, p_transaction_reference,
      p_provider_env
    );
    if v_invoice.kind = 'lira_pack' then
      v_paid_day := (v_payment.paid_at at time zone 'Africa/Lagos')::date;
      insert into public.lira_question_packs (organisation_id, invoice_id, questions, valid_month)
      values (v_invoice.organisation_id, v_invoice.id, 1000, date_trunc('month', v_paid_day)::date);
    end if;
    perform private.subscription_refresh_status(v_invoice.organisation_id, private.subscription_today());
  end if;

  return query select v_outcome, v_checkout.organisation_id, v_checkout.invoice_id, v_payment.id;
end;
$$;

create function public.record_subscription_payment(
  p_transaction_reference text, p_payment_reference text, p_status text, p_amount_kobo bigint,
  p_currency text, p_provider text, p_provider_env text, p_paid_at timestamptz default null,
  p_method text default null
)
returns table (outcome text, organisation_id uuid, invoice_id uuid, payment_id uuid)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.record_subscription_payment(p_transaction_reference, p_payment_reference,
    p_status, p_amount_kobo, p_currency, p_provider, p_provider_env, p_paid_at, p_method)
$$;

revoke all on function private.record_subscription_payment(text, text, text, bigint, text, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.record_subscription_payment(text, text, text, bigint, text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function private.record_subscription_payment(text, text, text, bigint, text, text, text, timestamptz, text) to service_role;
grant execute on function public.record_subscription_payment(text, text, text, bigint, text, text, text, timestamptz, text) to service_role;

-- Review M1 (daily job): the checkouts of the last 48 hours on invoices still open, for the
-- server to ask the provider about (a confirmation whose webhook never arrived or was refused).
create function private.subscription_checkouts_to_reconcile()
returns table (organisation_id uuid, invoice_id uuid, payment_reference text)
language sql
stable
security definer
set search_path = ''
as $$
  select c.organisation_id, c.invoice_id, c.payment_reference
  from public.subscription_checkouts c
  where c.created_at > now() - interval '48 hours'
    and private.subscription_invoice_open(c.invoice_id)
  order by c.created_at
  limit 500
$$;

create function public.subscription_checkouts_to_reconcile()
returns table (organisation_id uuid, invoice_id uuid, payment_reference text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.subscription_checkouts_to_reconcile()
$$;

revoke all on function private.subscription_checkouts_to_reconcile() from public, anon, authenticated;
revoke all on function public.subscription_checkouts_to_reconcile() from public, anon, authenticated;
grant execute on function private.subscription_checkouts_to_reconcile() to service_role;
grant execute on function public.subscription_checkouts_to_reconcile() to service_role;

-- Review M3: cancels one whole invoice with a credit note (VAT reversed with it), for a void or a
-- refund made by hand. Service role (the server script) or the database owner in the SQL editor
-- (docs/OPERATIONS.md "Subscription credit notes and refunds"); never a member, never Lira. A paid
-- invoice's note says a refund is due; the refund itself is made outside the app.
create function private.issue_subscription_credit_note(p_invoice_id uuid, p_reason text, p_issued_by text)
returns public.subscription_credit_notes
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_invoice public.subscription_invoices;
  v_row public.subscription_credit_notes;
  v_paid boolean;
begin
  select * into v_invoice from public.subscription_invoices i where i.id = p_invoice_id for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'MLSU9';
  end if;
  if exists (select 1 from public.subscription_credit_notes c where c.invoice_id = p_invoice_id) then
    raise exception 'That invoice already has a credit note.' using errcode = 'MLSU9';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 or p_issued_by is null
    or char_length(btrim(p_issued_by)) < 2
  then
    raise exception 'A credit note needs a reason and who issued it.' using errcode = '22023';
  end if;
  -- Re-review L-B: the company's owners, super admins and Finance read both: no personal numbers.
  if private.has_personal_number(p_reason) or private.has_personal_number(p_issued_by) then
    raise exception 'Leave account numbers and other personal numbers out of a credit note.' using errcode = '22023';
  end if;
  v_paid := exists (select 1 from public.subscription_payments p where p.invoice_id = p_invoice_id);
  insert into public.subscription_credit_notes (
    organisation_id, invoice_id, number, reason, net_kobo, vat_kobo, total_kobo, refund_due,
    issued_by, issue_date
  ) values (
    v_invoice.organisation_id, v_invoice.id, private.subscription_next_number('MLC'), btrim(p_reason),
    v_invoice.net_kobo, v_invoice.vat_kobo, v_invoice.total_kobo, v_paid, btrim(p_issued_by),
    private.subscription_today()
  )
  returning * into v_row;
  perform set_config('metalira.subscription_credit', v_invoice.id::text, true);
  update public.subscription_invoices i set credited = true where i.id = v_invoice.id;
  perform set_config('metalira.subscription_credit', '', true);
  insert into private.metalira_sales_ledger (
    entry_kind, document_number, invoice_number, buyer_organisation_id, buyer_name, on_date,
    net_kobo, vat_kobo, total_kobo, provider_env
  ) values (
    'credit_note', v_row.number, v_invoice.number, v_invoice.organisation_id, v_invoice.buyer_name,
    v_row.issue_date, -v_row.net_kobo, -v_row.vat_kobo, -v_row.total_kobo, v_invoice.provider_env
  );
  perform private.subscription_refresh_status(v_invoice.organisation_id, private.subscription_today());
  return v_row;
end;
$$;

revoke all on function private.issue_subscription_credit_note(uuid, text, text) from public, anon, authenticated;
grant execute on function private.issue_subscription_credit_note(uuid, text, text) to service_role;

-- Notices: claim once, release when every email failed.
create function private.claim_subscription_notice(p_organisation_id uuid, p_invoice_id uuid, p_kind text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into public.subscription_notices (organisation_id, invoice_id, kind)
  values (p_organisation_id, p_invoice_id, p_kind)
  on conflict do nothing;
  return found;
end;
$$;

create function private.release_subscription_notice(p_organisation_id uuid, p_invoice_id uuid, p_kind text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.subscription_notices n
  where n.organisation_id = p_organisation_id
    and n.invoice_id is not distinct from p_invoice_id
    and n.kind = p_kind
$$;

create function public.claim_subscription_notice(p_organisation_id uuid, p_invoice_id uuid, p_kind text)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.claim_subscription_notice(p_organisation_id, p_invoice_id, p_kind)
$$;

create function public.release_subscription_notice(p_organisation_id uuid, p_invoice_id uuid, p_kind text)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.release_subscription_notice(p_organisation_id, p_invoice_id, p_kind)
$$;

revoke all on function private.claim_subscription_notice(uuid, uuid, text) from public, anon, authenticated;
revoke all on function private.release_subscription_notice(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.claim_subscription_notice(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.release_subscription_notice(uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.claim_subscription_notice(uuid, uuid, text) to service_role;
grant execute on function private.release_subscription_notice(uuid, uuid, text) to service_role;
grant execute on function public.claim_subscription_notice(uuid, uuid, text) to service_role;
grant execute on function public.release_subscription_notice(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 10. Lira: the plan's monthly allowance and packs
-- ---------------------------------------------------------------------------------------------

-- Questions this Lagos month (managers and supervisors share it) and what the plan and packs allow.
create function private.subscription_lira_allowance(p_organisation_id uuid)
returns table (allowance integer, used integer, pack_questions integer)
language sql
stable
security definer
set search_path = ''
as $$
  with m as (
    select date_trunc('month', private.subscription_today())::date as month_start
  ),
  s as (
    select coalesce(
      (select p.lira_questions
       from public.company_subscriptions c
       cross join lateral private.subscription_plan_on(c.plan_code, private.subscription_today()) p
       where c.organisation_id = p_organisation_id),
      4000) as plan_questions
  ),
  k as (
    select coalesce(sum(q.questions), 0)::integer as pack_questions
    from public.lira_question_packs q, m
    where q.organisation_id = p_organisation_id and q.valid_month = m.month_start
      -- Re-review L-A: a pack whose invoice was cancelled by a credit note gives nothing.
      and not exists (select 1 from public.subscription_credit_notes c where c.invoice_id = q.invoice_id)
  )
  select (s.plan_questions + k.pack_questions)::integer,
    (select count(*)::integer from public.lira_usage u, m
     where u.organisation_id = p_organisation_id
       and u.created_at >= (m.month_start::timestamp at time zone 'Africa/Lagos')),
    k.pack_questions
  from s, k
$$;

revoke all on function private.subscription_lira_allowance(uuid) from public, anon, authenticated;
grant execute on function private.subscription_lira_allowance(uuid) to service_role;

create function private.subscription_lira_usage(p_organisation_id uuid)
returns table (allowance integer, used integer, pack_questions integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.has_role(p_organisation_id, array['owner', 'super_admin', 'finance']) then
    raise exception 'Only owners, super admins and Finance read the subscription.' using errcode = '42501';
  end if;
  return query select * from private.subscription_lira_allowance(p_organisation_id);
end;
$$;

create function public.subscription_lira_usage(p_organisation_id uuid)
returns table (allowance integer, used integer, pack_questions integer)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.subscription_lira_usage(p_organisation_id)
$$;

revoke all on function private.subscription_lira_usage(uuid) from public, anon;
revoke all on function public.subscription_lira_usage(uuid) from public, anon;
grant execute on function private.subscription_lira_usage(uuid) to authenticated;
grant execute on function public.subscription_lira_usage(uuid) to authenticated;

-- Before each question is recorded: paused while read-only (MLSU1), and refused once the month's
-- allowance is used (MLSU3). The safety caps (per person, per company a day) stay as built.
create function private.lira_allowance_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowance integer;
  v_used integer;
begin
  if private.subscription_status_of(new.organisation_id) = 'read_only' then
    raise exception 'Lira is paused until the subscription is paid. An owner can pay on Settings > Subscription.'
      using errcode = 'MLSU1';
  end if;
  select a.allowance, a.used into v_allowance, v_used
  from private.subscription_lira_allowance(new.organisation_id) a;
  if v_used >= v_allowance then
    raise exception 'This month''s Lira questions are used. An owner can add 1,000 more on Settings > Subscription.'
      using errcode = 'MLSU3';
  end if;
  return new;
end;
$$;

revoke all on function private.lira_allowance_guard() from public, anon, authenticated;

create trigger lira_usage_allowance before insert on public.lira_usage
  for each row execute function private.lira_allowance_guard();

-- ---------------------------------------------------------------------------------------------
-- 11. Review L9: a receipt the daily job would retry while read-only is recorded as off
-- ---------------------------------------------------------------------------------------------

-- While the company is read-only its client emails are paused (the guard on invoice_sends), so the
-- daily receipt retry would keep failing and send every receipt late, in a burst, once the company
-- pays. Instead the server records it as not emailed ('off', as AC.1 does when receipt emails are
-- switched off), so it is never sent later. Service role only; only while read-only.
create function private.record_receipt_off_read_only(p_organisation_id uuid, p_receipt_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_client uuid;
  v_invoice uuid;
begin
  if private.subscription_status_of(p_organisation_id) is distinct from 'read_only' then
    return false;
  end if;
  -- Re-review L-C: the same lock every receipt send takes, so two runs record it once.
  perform pg_advisory_xact_lock(hashtextextended('receipt_send:' || p_receipt_id::text, 0));
  select r.client_id into v_client
  from public.receipts r
  where r.organisation_id = p_organisation_id and r.id = p_receipt_id;
  if v_client is null or exists (
    select 1 from public.receipt_cancellations c
    where c.organisation_id = p_organisation_id and c.receipt_id = p_receipt_id
  ) then
    return false;
  end if;
  select rl.invoice_id into v_invoice
  from public.receipt_lines rl
  where rl.organisation_id = p_organisation_id and rl.receipt_id = p_receipt_id
  order by rl.position
  limit 1;
  if v_invoice is null or exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.receipt_id = p_receipt_id
      and s.status in ('sent', 'not_configured', 'off', 'pending')
  ) then
    return false;
  end if;
  perform set_config('metalira.receipt_send', p_receipt_id::text, true);
  insert into public.invoice_sends (
    organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
    status, sent_by
  ) values (
    p_organisation_id, v_invoice, v_client, 'receipt', '{}'::uuid[], false, 0, 'off', null
  );
  perform set_config('metalira.receipt_send', '', true);
  return true;
end;
$$;

create function public.record_receipt_off_read_only(p_organisation_id uuid, p_receipt_id uuid)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_receipt_off_read_only(p_organisation_id, p_receipt_id)
$$;

revoke all on function private.record_receipt_off_read_only(uuid, uuid) from public, anon, authenticated;
revoke all on function public.record_receipt_off_read_only(uuid, uuid) from public, anon, authenticated;
grant execute on function private.record_receipt_off_read_only(uuid, uuid) to service_role;
grant execute on function public.record_receipt_off_read_only(uuid, uuid) to service_role;
