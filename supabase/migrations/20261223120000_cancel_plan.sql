-- Slice 11.16: "Cancel my plan" (owner, 21 Dec 2026: "Yes to all your recommendations, build and
-- merge"; decision 6: stop at the end of the paid period, no refunds for part periods, confirm with
-- the accountant). docs/PHASE_11.md "11.16", "What 11.16 built". Claude defaults under the owner's
-- delegation, 21 Dec 2026, are listed there.
--
-- No new table (so no new RLS, area_tables row, truncate guard or DELETE trigger: the existing
-- policies, `company_subscriptions_area`, the audit trigger and the truncate guard already cover the
-- new columns; members still have select only and nobody writes the table over the Data API).
--
-- 1. company_subscriptions: a cancel request (cancel_requested_at, cancel_requested_by,
--    cancel_effective_on = the end of the paid period, or the trial's end during a trial), when the
--    daily job ended the subscription (cancel_applied_at), and a count of cancel/undo changes in
--    a Lagos day (cancel_changes_on, cancel_changes: at most 4 a day, so the owners' emails stay
--    few). The request is *pending* while requested and not applied.
-- 2. A guard trigger on company_subscriptions while a cancel is pending (defence in depth under the
--    screen): the next plan can't be chosen (undo the cancel first), the trial can't be ended early,
--    and no period can start at or after the effective date. A trial's effective date follows the
--    trial's end when it is extended (by the owner or by Metalira's admin portal).
-- 3. cancel_subscription / undo_cancel_subscription (owner only, on screen, never Lira: the same
--    check as the plan choice, `subscription_assert_owner`: MLSU5 through Lira, 42501 not an owner,
--    MLAR1 Settings hidden). Written only by these definers behind public invoker wrappers; each
--    update is audited by the table's existing row trigger.
-- 4. apply_subscription_cancel (service role only, the daily job): when the effective date has come
--    and nothing paid-for is left, the subscription goes back to "no paid period" (period, anchor and
--    year cleared, monthly, the chosen next plan cleared) exactly like a trial that ended without a
--    plan. Nothing is deleted. The job never raises the next period's invoice for a pending cancel.
-- 5. subscription_refresh_status restated with one more branch: a company whose cancel was applied
--    and has no paid period is read-only, whatever invoices are open (the 9.4 read-only guard,
--    MLSU1, then pauses the same things as for an unpaid account; every other line is unchanged).
--
-- Refusals (all plain words in src/lib/refusals.ts):
--   MLSY1 nothing to cancel (read-only, closing or closed account, no subscription),
--   MLSY2 already cancelled, MLSY3 no cancel to undo, MLSY4 a plan can't be chosen or a period
--   started while a cancel is pending, MLSY5 too many cancel changes today, MLSY6 the paid period
--   ends today or has ended and is being renewed; plus MLSU5, 42501 and MLAR1 from the owner check.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

alter table public.company_subscriptions
  add column cancel_requested_at timestamptz,
  add column cancel_requested_by uuid,
  add column cancel_effective_on date,
  add column cancel_applied_at timestamptz,
  add column cancel_changes_on date,
  add column cancel_changes integer not null default 0
    constraint company_subscriptions_cancel_changes check (cancel_changes between 0 and 100),
  add constraint company_subscriptions_cancel_request check (
    (cancel_requested_at is null) = (cancel_effective_on is null)
    and (cancel_applied_at is null or cancel_requested_at is not null)
  );

comment on column public.company_subscriptions.cancel_requested_at is
  'Slice 11.16: when an owner asked to cancel the plan. Pending until cancel_applied_at is set. Cleared by an undo.';
comment on column public.company_subscriptions.cancel_effective_on is
  'Slice 11.16: the first day without the plan: the end of the paid period (the annual year''s end for annual billing), or the trial''s end during a trial. Access runs to the day before.';
comment on column public.company_subscriptions.cancel_applied_at is
  'Slice 11.16: when the daily job ended the subscription at the effective date: no paid period, read-only until a plan is chosen. Nothing is deleted.';

-- ---------------------------------------------------------------------------------------------
-- 2. The guard while a cancel is pending
-- ---------------------------------------------------------------------------------------------

create function private.company_subscriptions_cancel_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if old.cancel_requested_at is not null and old.cancel_applied_at is null
    and new.cancel_requested_at is not null and new.cancel_applied_at is null
  then
    -- A NEW CHOICE is refused. Both ways of choosing (the owner's and Metalira's admin portal)
    -- stamp chosen_at; 9.4's start_subscription_period only clears chosen_* when the chosen plan
    -- becomes the running one ("choice used up"), which is not a choice and never touches
    -- chosen_at. Comparing chosen_* alone would stop an annual plan's month step every night
    -- (security review M1).
    if new.chosen_at is distinct from old.chosen_at
      or new.chosen_by is distinct from old.chosen_by
      or (new.chosen_plan_code is not null and new.chosen_plan_code is distinct from old.chosen_plan_code)
      or (new.chosen_cycle is not null and new.chosen_cycle is distinct from old.chosen_cycle)
      or (new.chosen_committed_workers is not null
        and new.chosen_committed_workers is distinct from old.chosen_committed_workers)
    then
      raise exception 'Undo the cancel before you choose a plan.' using errcode = 'MLSY4';
    end if;
    if new.period_start is null and new.trial_ends_on < old.trial_ends_on then
      raise exception 'Undo the cancel before you end the trial early.' using errcode = 'MLSY4';
    end if;
    if new.period_start is not null
      and new.period_start is distinct from old.period_start
      and new.period_start >= new.cancel_effective_on
    then
      raise exception 'No new period starts after a cancel.' using errcode = 'MLSY4';
    end if;
    -- During a trial the effective date is the trial's end, whoever extends it.
    if new.period_start is null and new.trial_ends_on is distinct from old.trial_ends_on then
      new.cancel_effective_on := new.trial_ends_on;
    end if;
  end if;
  -- Security review L4: a cancel that has ended is forgotten once a new paid period starts, so the
  -- next cancel starts clean and the screen never shows an old "ended" request beside a running plan.
  -- The audit trigger keeps the before and after.
  if old.cancel_applied_at is not null and old.period_start is null and new.period_start is not null
  then
    new.cancel_requested_at := null;
    new.cancel_requested_by := null;
    new.cancel_effective_on := null;
    new.cancel_applied_at := null;
  end if;
  return new;
end;
$$;

revoke all on function private.company_subscriptions_cancel_guard() from public, anon, authenticated;

create trigger company_subscriptions_cancel_guard before update on public.company_subscriptions
  for each row execute function private.company_subscriptions_cancel_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. Cancel and undo (owner only, on screen)
-- ---------------------------------------------------------------------------------------------

create function private.cancel_subscription(p_organisation_id uuid)
returns date
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
  v_today date := private.subscription_today();
  v_end date;
begin
  perform private.subscription_assert_owner(p_organisation_id);
  select * into v_sub from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
  for update;
  if not found
    or v_sub.status not in ('trialing', 'active', 'past_due', 'grace')
    or exists (
      select 1 from public.company_closures c
      where c.organisation_id = p_organisation_id and c.cancelled_at is null
    )
  then
    raise exception 'There is no running plan to cancel.' using errcode = 'MLSY1';
  end if;
  if v_sub.cancel_requested_at is not null and v_sub.cancel_applied_at is null then
    raise exception 'The plan is already cancelled.' using errcode = 'MLSY2';
  end if;
  if v_sub.cancel_changes_on = v_today and v_sub.cancel_changes >= 4 then
    raise exception 'Too many cancel changes today.' using errcode = 'MLSY5';
  end if;
  -- The end of what is paid for: the trial's end, the annual year's end, or the monthly period's end.
  if v_sub.period_start is null then
    if v_sub.status <> 'trialing' then
      raise exception 'There is no running plan to cancel.' using errcode = 'MLSY1';
    end if;
    v_end := v_sub.trial_ends_on;
  elsif v_sub.cycle = 'annual' then
    v_end := v_sub.annual_end;
  else
    v_end := v_sub.period_end;
  end if;
  if v_end is null or v_end <= v_today then
    raise exception 'The paid period ends today.' using errcode = 'MLSY6';
  end if;
  update public.company_subscriptions s
  set cancel_requested_at = now(),
      cancel_requested_by = private.session_uid(),
      cancel_effective_on = v_end,
      cancel_applied_at = null,
      cancel_changes_on = v_today,
      cancel_changes = case when s.cancel_changes_on = v_today then s.cancel_changes + 1 else 1 end,
      updated_at = now()
  where s.organisation_id = p_organisation_id;
  return v_end;
end;
$$;

create function public.cancel_subscription(p_organisation_id uuid)
returns date
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.cancel_subscription(p_organisation_id)
$$;

create function private.undo_cancel_subscription(p_organisation_id uuid)
returns date
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
  v_today date := private.subscription_today();
begin
  perform private.subscription_assert_owner(p_organisation_id);
  select * into v_sub from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
  for update;
  if not found or v_sub.cancel_requested_at is null or v_sub.cancel_applied_at is not null then
    raise exception 'There is no cancel to undo.' using errcode = 'MLSY3';
  end if;
  if v_sub.cancel_changes_on = v_today and v_sub.cancel_changes >= 4 then
    raise exception 'Too many cancel changes today.' using errcode = 'MLSY5';
  end if;
  update public.company_subscriptions s
  set cancel_requested_at = null,
      cancel_requested_by = null,
      cancel_effective_on = null,
      cancel_changes_on = v_today,
      cancel_changes = case when s.cancel_changes_on = v_today then s.cancel_changes + 1 else 1 end,
      updated_at = now()
  where s.organisation_id = p_organisation_id;
  return v_sub.cancel_effective_on;
end;
$$;

create function public.undo_cancel_subscription(p_organisation_id uuid)
returns date
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.undo_cancel_subscription(p_organisation_id)
$$;

revoke all on function private.cancel_subscription(uuid) from public, anon, service_role;
revoke all on function public.cancel_subscription(uuid) from public, anon, service_role;
revoke all on function private.undo_cancel_subscription(uuid) from public, anon, service_role;
revoke all on function public.undo_cancel_subscription(uuid) from public, anon, service_role;
grant execute on function private.cancel_subscription(uuid) to authenticated;
grant execute on function public.cancel_subscription(uuid) to authenticated;
grant execute on function private.undo_cancel_subscription(uuid) to authenticated;
grant execute on function public.undo_cancel_subscription(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The job ends a cancelled subscription (service role only)
-- ---------------------------------------------------------------------------------------------

-- Pinned to the period the server read (p_expected_start), so two runs never both apply it, and
-- never early: only on or after the effective date. The subscription returns to "no paid period":
-- the same state as a trial that ended without a plan. The invoices stay as they are; nothing is
-- deleted; no refund or credit note is made.
create function private.apply_subscription_cancel(
  p_organisation_id uuid,
  p_expected_start date,
  p_today date
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.company_subscriptions;
begin
  select * into v_sub from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
  for update;
  if not found
    or v_sub.cancel_requested_at is null
    or v_sub.cancel_applied_at is not null
    or v_sub.period_start is distinct from p_expected_start
    or p_today is null
    or p_today < v_sub.cancel_effective_on
  then
    return false;
  end if;
  update public.company_subscriptions s
  set period_start = null,
      period_end = null,
      billing_anchor = null,
      annual_start = null,
      annual_end = null,
      cycle = 'monthly',
      committed_workers = null,
      chosen_plan_code = null,
      chosen_cycle = null,
      chosen_committed_workers = null,
      chosen_at = null,
      chosen_by = null,
      cancel_applied_at = now(),
      updated_at = now()
  where s.organisation_id = p_organisation_id;
  return true;
end;
$$;

create function public.apply_subscription_cancel(
  p_organisation_id uuid,
  p_expected_start date,
  p_today date
)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.apply_subscription_cancel(p_organisation_id, p_expected_start, p_today)
$$;

revoke all on function private.apply_subscription_cancel(uuid, date, date) from public, anon, authenticated;
revoke all on function public.apply_subscription_cancel(uuid, date, date) from public, anon, authenticated;
grant execute on function private.apply_subscription_cancel(uuid, date, date) to service_role;
grant execute on function public.apply_subscription_cancel(uuid, date, date) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 5a. The member's status read says whether the plan was cancelled and has ended
-- ---------------------------------------------------------------------------------------------

-- Review L5: after a cancel has ended the screens say "Plan cancelled. Choose a plan to start
-- again." instead of the trial's words. One more column, nothing else changed (any member still
-- reads status only).
drop function public.my_subscription_status(uuid);
drop function private.my_subscription_status(uuid);

create function private.my_subscription_status(p_organisation_id uuid)
returns table (status text, trial_ends_on date, plan_code text, status_since date, plan_cancelled boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select s.status, s.trial_ends_on, s.plan_code, s.status_since,
    (s.cancel_applied_at is not null and s.period_start is null)
  from public.company_subscriptions s
  where s.organisation_id = p_organisation_id
    and p_organisation_id in (select private.user_org_ids())
$$;

create function public.my_subscription_status(p_organisation_id uuid)
returns table (status text, trial_ends_on date, plan_code text, status_since date, plan_cancelled boolean)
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
-- 5. The status, with one more branch (9.4's function otherwise line for line)
-- ---------------------------------------------------------------------------------------------

create or replace function private.subscription_refresh_status(p_organisation_id uuid, p_today date)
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
  elsif v_sub.cancel_applied_at is not null and v_sub.period_start is null
    and p_today >= v_sub.trial_ends_on
  then
    -- Slice 11.16: a plan that was cancelled and has ended is read-only until a plan is chosen,
    -- even while a last invoice (the final month's workers) is still open. A trial that Metalira
    -- extended after the cancel ended it (trial_ends_on still ahead) is a trial again (security
    -- review L3): that case falls through to the trial branch below.
    v_status := 'read_only';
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
