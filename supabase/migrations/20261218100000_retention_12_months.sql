-- Slice DR.1: data is kept 12 months after a company leaves, then deleted (owner, 18 Dec 2026,
-- the lawyer's and accountant's answer to "Data retention: how long to keep data after a company
-- leaves": "12 months"; docs/RULES_NIGERIA.md "Data retention after a company leaves").
--
-- 9.2 set the deletion date 3 calendar months after the closing day. From this migration:
-- 1. A closure's deletion date is 12 calendar months after its closing day (same date maths:
--    closed_on + interval '12 months', so 31 Mar closes to 31 Mar a year on, 29 Feb to 28 Feb).
--    `company_closures_three_months` becomes `company_closures_retention`; a reopened closure made
--    before this migration keeps the 3-month date it had (history is not rewritten).
-- 2. `private.close_company` (an owner closing, AP.2's latest body) and
--    `private.platform_company_ban_apply` (a ban's closure, AP.3's body) are restated whole, line
--    for line, with 12 months in place of 3.
-- 3. Closures still open move to 12 months from their own closing day (Claude default under the
--    owner's delegation, 18 Dec 2026: the owner's rule now says 12 months, and nothing has been
--    deleted yet; COMPANY_DELETION_ENABLED has never been on). The move is one audited update
--    (audit_log `company_closures.update`, before and after); the closure guard is switched off
--    for that statement only and switched back on ENABLE ALWAYS. The 14-day and 1-day reminders an
--    owner already had for the old date are released so they go again before the new date (a
--    ban's closure keeps its reminders marked sent: the ban's own notice replaced them). The
--    closing email is not sent again. Nothing is deleted from any company's data.
--
-- No new table, no new trigger (so no DELETE-firing trigger needs 9.2's bypass), no change to the
-- daily job's functions: they read deletion_due_on as stored.

-- ---------------------------------------------------------------------------------------------
-- 1. The rule: 12 calendar months
-- ---------------------------------------------------------------------------------------------

alter table public.company_closures drop constraint company_closures_three_months;

-- ---------------------------------------------------------------------------------------------
-- 2. Closures still open move to 12 months from their closing day
-- ---------------------------------------------------------------------------------------------

-- The reminders sent for the old date go again before the new one (bookkeeping rows of the daily
-- job only, as `release_company_closure_notice` does; a ban's pre-marked reminders stay).
delete from private.company_closure_notices n
using public.company_closures c
where n.closure_id = c.id
  and n.kind in ('reminder_14', 'reminder_1')
  and c.cancelled_at is null
  and c.reason is distinct from 'banned'
  and c.deletion_due_on is distinct from (c.closed_on + interval '12 months')::date;

alter table public.company_closures disable trigger company_closures_guard;

update public.company_closures c
set deletion_due_on = (c.closed_on + interval '12 months')::date
where c.cancelled_at is null
  and c.deletion_due_on is distinct from (c.closed_on + interval '12 months')::date;

alter table public.company_closures enable always trigger company_closures_guard;

alter table public.company_closures
  add constraint company_closures_retention check (
    deletion_due_on = (closed_on + interval '12 months')::date
    -- 9.2's 3-month closures that were reopened before DR.1 keep the date they had.
    or (cancelled_at is not null and deletion_due_on = (closed_on + interval '3 months')::date)
  );

comment on table public.company_closures is
  'Slice 9.2: the company account closed by an owner (or by a ban, AP.3); data due for deletion 12 months later (DR.1, owner, 18 Dec 2026, the lawyer''s and accountant''s answer). Reopened by an owner before then.';

-- ---------------------------------------------------------------------------------------------
-- 3. An owner closing: AP.2's body, line for line, with 12 months
-- ---------------------------------------------------------------------------------------------

create or replace function private.close_company(p_organisation_id uuid, p_reason text default null)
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
  -- DR.1: 12 months (owner, 18 Dec 2026).
  insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on, reason)
  values (p_organisation_id, v_uid, v_today, (v_today + interval '12 months')::date, p_reason)
  returning id into v_id;
  return query select v_id, v_today, (v_today + interval '12 months')::date;
end;
$$;

revoke all on function private.close_company(uuid, text) from public, anon, service_role;
grant execute on function private.close_company(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. A ban's closure: AP.3's body, line for line, with 12 months
-- ---------------------------------------------------------------------------------------------

-- Applies a ban already checked (directly with one admin, or at a second admin's confirmation).
-- A suspension in force is replaced. A closure opens (reason 'banned', no person as closer) unless
-- one is open already, so 9.2's daily job deletes the data 12 months later (DR.1); its own owner
-- emails are marked sent (the ban's notice replaces them). Every member's sessions end.
create or replace function private.platform_company_ban_apply(
  p_organisation_id uuid,
  p_reason text,
  p_placed_by uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org public.organisations := private.platform_admin_company_for_action(p_organisation_id);
  v_prev private.platform_company_holds;
  v_closure uuid;
  v_today date;
  v_sessions integer;
  v_hold uuid;
begin
  select * into v_prev from private.platform_company_holds h
  where h.subject_organisation_id = p_organisation_id and h.lifted_at is null
  for update;
  if v_prev.kind = 'ban' then
    raise exception 'The company is already banned.' using errcode = 'MLPAN';
  end if;
  if v_prev.id is not null then
    update private.platform_company_holds h
    set lifted_at = now(), lifted_by = coalesce(auth.uid(), p_placed_by), lift_reason = 'Replaced by a ban'
    where h.id = v_prev.id;
  end if;
  if not exists (
    select 1 from public.company_closures c
    where c.organisation_id = p_organisation_id and c.cancelled_at is null
  ) then
    v_today := (now() at time zone coalesce(v_org.timezone, 'Africa/Lagos'))::date;
    insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on, reason)
    values (p_organisation_id, null, v_today, (v_today + interval '12 months')::date, 'banned')
    returning id into v_closure;
    insert into private.company_closure_notices (closure_id, kind)
    values (v_closure, 'closed'), (v_closure, 'reminder_14'), (v_closure, 'reminder_1')
    on conflict do nothing;
  end if;
  insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by, request_id, closure_id)
  values (p_organisation_id, 'ban', p_reason, p_placed_by, p_request_id, v_closure)
  returning id into v_hold;
  delete from auth.sessions s
  where s.user_id in (select m.user_id from public.memberships m where m.organisation_id = p_organisation_id);
  get diagnostics v_sessions = row_count;
  -- Review L3: the company's waiting invites end (lifting the ban doesn't bring them back).
  update public.membership_invites i set revoked_at = now(), revoked_by = null
  where i.organisation_id = p_organisation_id and i.accepted_at is null and i.revoked_at is null;
  update public.worker_invites i set revoked_at = now()
  where i.organisation_id = p_organisation_id and i.used_at is null and i.revoked_at is null;
  update public.onboarding_invites i set status = 'cancelled', decided_at = now()
  where i.organisation_id = p_organisation_id and i.status in ('sent', 'opened');
  perform private.subscription_refresh_status(p_organisation_id, private.subscription_today());
  perform private.platform_admin_company_audit(p_organisation_id, 'metalira_support.company_banned',
    jsonb_build_object('hold', v_prev.kind), jsonb_build_object('hold', 'ban', 'closure_id', v_closure));
  perform private.platform_admin_log('company.banned', null, v_org.name,
    jsonb_build_object('hold', v_prev.kind),
    jsonb_build_object('hold', 'ban', 'closure_id', v_closure, 'request_id', p_request_id,
      'requested_by', private.platform_admin_email(p_placed_by), 'sessions_ended', v_sessions),
    p_reason, p_organisation_id);
  return jsonb_build_object('status', 'applied', 'hold_id', v_hold, 'organisation_id', p_organisation_id,
    'organisation_name', v_org.name, 'owners', private.platform_company_owner_contacts(p_organisation_id));
end;
$$;

revoke all on function private.platform_company_ban_apply(uuid, text, uuid, uuid) from public, anon, authenticated;
