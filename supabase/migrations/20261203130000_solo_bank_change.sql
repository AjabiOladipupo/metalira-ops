-- Freelancer pack FP.3: the solo path to change the company bank account (docs/FREELANCER_PACK.md
-- section a; owner's answers of 2 Dec 2026).
--
-- Today every change after the first account needs a second approver: an owner or finance user
-- who is not the requester (migration 20261119110000, CLAUDE.md rule 10). A freelancer has
-- nobody else. This adds one narrow exception, decided and enforced here, in the database:
--
--   pending ──requester confirms alone──▶ approved (solo_change) ──7 days──▶ active
--                                            │
--                                            ├──cancel link in the email (no sign-in)──▶ cancelled
--                                            ├──stopped in the app (owner or finance)──▶ cancelled
--                                            └──a second owner or finance user joins──▶ pending
--
-- * When the path is open (private.solo_bank_change_blocker, read under the organisation row
--   lock): the requester confirms their own pending request; they are an owner; they are the
--   ONLY member with a role that approves (owner or finance), so a finance-only company never
--   gets it; the company already has an account in force (the first account keeps its own path);
--   their membership is at least 7 days old; no email change was asked for on their sign-in in
--   the last 14 days (auth.users.email_change_sent_at); and no other solo change in the company
--   was confirmed in the last 30 days (a cancelled one doesn't count).
-- * Fresh password sign-in (security review H1): the access token's amr claim has a `password`
--   entry from the last 5 minutes and no `recovery` entry, and its session still exists and
--   started that recently (private.fresh_password_sign_in). The app asks for the password again
--   just before confirming, at most 5 times in 15 minutes per user (private.solo_reauth_allowed).
--   The path is closed for 14 days after a recovery or emailed sign-in link, or a password chosen
--   from one (private.solo_recent_recovery).
-- * An approver removed or demoted (security review H2): recorded by a trigger on memberships
--   (private.company_bank_approver_departures); the path is closed for 30 days after, and the
--   person who left is emailed when one approver or none is left.
-- * Live sessions (security review, medium): every write to organisation_bank_accounts by a
--   signed-in user needs the token's session to still exist (private.session_live), so signing
--   out everywhere stops an access token at once here.
-- * Reminder (owner decision, 3 Dec 2026): about 24 hours before the hold ends, to every owner,
--   with the cancel link, once per hold (private.solo_bank_reminders).
-- * post_invoice reads the bank account under a row lock, at the clock (section 7b).
-- * Hold: applies_after = decided_at + 7 days. public.org_bank_account_as_of and
--   private.org_bank_account_in_force answer by moment from the rows, so invoices posted during
--   the hold keep printing the old account. The app shows a banner during the hold.
-- * Cancel link: the server emails the owner a link (src/server/billing/solo-bank-change.ts). Its
--   token is `<id>.<secret>`; only sha256(secret) is stored, in private.solo_bank_cancel_tokens
--   (no grants, RLS on, no policies: nobody but the server's definer functions reads it). One per
--   change and owner, single-use, expiring when the hold ends. The server compares the hash in
--   constant time, then private.cancel_solo_bank_change_by_token checks it again, marks it used,
--   cancels the change and ends every session of that owner, in one transaction. The link works
--   without signing in, so someone holding the owner's session can't stop the real owner.
-- * A second approver during the hold: an ENABLE ALWAYS trigger on memberships moves the change
--   back to `pending`, so it needs that person's approval and then the normal 72-hour hold.
-- * Audit: billing.bank_account_solo_change on confirm, then ..._cancelled (with the channel),
--   ..._applied or ..._reverted. Written only by these triggers (public.log_audit refuses them).
--   No account number or last four digits reach audit_log.
-- * Lira is never involved: every capability here is agent: false (src/server/capabilities).
-- * A new member (owner decision, 3 Dec 2026; money review L1): a change approved when the
--   approver OR the requester joined the company less than 7 days before the approval gets the
--   same 7-day hold, cancel link to every owner and reminder as a solo change
--   (new_approver_hold), instead of 72 hours. The trigger decides from the requester's
--   memberships.created_at and the approver's memberships.approver_since (when they became an
--   owner or finance user, kept by a trigger: security re-review M-A), never from the caller.
-- * Every guard trigger here is ENABLE ALWAYS, so session_replication_role = replica doesn't skip
--   it.
--
-- Refusals: MLOB1 (the solo path isn't open because someone else can approve, or the requester
-- isn't an owner: the two-person rule applies), MLOS1 (sign in again first), MLOS2 (solo path
-- closed for another reason, message says which), MLOS6 (cancel link not valid, used or
-- expired, or sent for an earlier hold), MLOS7 (nothing on hold to cancel), MLOS8 (departure and
-- reminder history can't be changed).

-- ---------------------------------------------------------------------------
-- 1. Column and status rules
-- ---------------------------------------------------------------------------

alter table public.organisation_bank_accounts
  add column solo_change boolean not null default false;

comment on column public.organisation_bank_accounts.solo_change is
  'True when the requester confirmed it alone as the company''s only approver (FP.3): no approved_by, a 7-day hold, a cancel link emailed to the owner. Set only by the trigger.';

alter table public.organisation_bank_accounts
  add column new_approver_hold boolean not null default false;

comment on column public.organisation_bank_accounts.new_approver_hold is
  'True when the approver or the requester had joined the company less than 7 days before the approval (owner decision, 3 Dec 2026): a 7-day hold instead of 72 hours, a cancel link and a reminder to every owner. Set only by the trigger.';

alter table public.organisation_bank_accounts
  drop constraint organisation_bank_accounts_status_columns;

alter table public.organisation_bank_accounts
  add constraint organisation_bank_accounts_status_columns check (
    case status
      when 'pending' then
        not single_approver and not solo_change and not new_approver_hold
        and num_nonnulls(approved_by, rejected_by, cancelled_by, decided_at, applies_after,
          activated_at, retired_at, cancelled_at, applied_notified_at) = 0
      when 'approved' then
        not single_approver
        and decided_at is not null
        and num_nonnulls(rejected_by, cancelled_by, activated_at, retired_at, cancelled_at,
          applied_notified_at) = 0
        and (
          (not solo_change and not new_approver_hold and approved_by is not null
            and applies_after = decided_at + interval '72 hours')
          or (not solo_change and new_approver_hold and approved_by is not null
            and applies_after = decided_at + interval '7 days')
          or (solo_change and not new_approver_hold and approved_by is null
            and applies_after = decided_at + interval '7 days')
        )
      when 'rejected' then
        not single_approver and not solo_change and not new_approver_hold
        and rejected_by is not null and decided_at is not null
        and num_nonnulls(approved_by, cancelled_by, applies_after, activated_at, retired_at,
          cancelled_at, applied_notified_at) = 0
      when 'cancelled' then
        not single_approver
        and cancelled_by is not null and cancelled_at is not null
        and num_nonnulls(rejected_by, activated_at, retired_at, applied_notified_at) = 0
        and (
          approved_by is null or cancelled_at < applies_after
          -- FP.3 (security review M2): a held change whose email never went, stopped late.
          or (new_approver_hold and approved_notified_at is null)
        )
        and (
          not solo_change
          or (approved_by is null and decided_at is not null
            and applies_after = decided_at + interval '7 days'
            and (cancelled_at < applies_after or approved_notified_at is null))
        )
        and (
          not new_approver_hold
          or (not solo_change and approved_by is not null and decided_at is not null
            and applies_after = decided_at + interval '7 days'
            and (cancelled_at < applies_after or approved_notified_at is null))
        )
      else
        -- active or retired: it took effect, after two people, as the first account, or after
        -- a solo change's 7-day hold.
        decided_at is not null and applies_after is not null
        and activated_at >= applies_after
        and num_nonnulls(rejected_by, cancelled_by, cancelled_at) = 0
        and (
          (not single_approver and not solo_change and not new_approver_hold
            and approved_by is not null
            and applies_after = decided_at + interval '72 hours')
          or (not single_approver and not solo_change and new_approver_hold
            and approved_by is not null
            and applies_after = decided_at + interval '7 days')
          or (single_approver and not solo_change and not new_approver_hold
            and approved_by is null
            and applies_after = decided_at)
          or (solo_change and not single_approver and not new_approver_hold
            and approved_by is null
            and applies_after = decided_at + interval '7 days')
        )
        and (
          (status = 'active' and retired_at is null)
          or (status = 'retired' and retired_at >= activated_at)
        )
    end
  );

-- At most one solo change confirmed per company at a time is already given by
-- organisation_bank_accounts_one_open_key; the 30-day rule is read by the blocker below.
create index organisation_bank_accounts_solo_idx
  on public.organisation_bank_accounts (organisation_id, decided_at desc)
  where solo_change;

-- ---------------------------------------------------------------------------
-- 2. Cancel tokens (server only)
-- ---------------------------------------------------------------------------

create table private.solo_bank_cancel_tokens (
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  account_id uuid not null,
  -- The owner the link was emailed to; cancelling ends their sessions.
  user_id uuid not null,
  -- sha256 of the secret half of the token. The secret itself is never stored.
  token_hash bytea not null
    constraint solo_bank_cancel_tokens_hash_length check (octet_length(token_hash) = 32),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  constraint solo_bank_cancel_tokens_account_fkey
    foreign key (organisation_id, account_id)
    references public.organisation_bank_accounts (organisation_id, id),
  -- One link per change, owner and hold: expires_at is the hold's end (applies_after when it was
  -- issued), so a link from an earlier hold of the same request never cancels a later one.
  constraint solo_bank_cancel_tokens_one_per_hold unique (account_id, user_id, expires_at),
  constraint solo_bank_cancel_tokens_used_in_time check (used_at is null or used_at < expires_at)
);

comment on table private.solo_bank_cancel_tokens is
  'FP.3: the cancel links emailed for a solo bank account change. Hash only, single-use, expiring at the end of the hold. No grants: only the definer functions in migration 20261203130000 read or write it.';

alter table private.solo_bank_cancel_tokens enable row level security;
revoke all on table private.solo_bank_cancel_tokens from public, anon, authenticated, service_role;

-- Insert-only, except marking a token used once. Never deleted.
create function private.solo_bank_cancel_tokens_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.id, new.organisation_id, new.account_id, new.user_id, new.token_hash, new.expires_at,
        new.created_at)
      is not distinct from
       (old.id, old.organisation_id, old.account_id, old.user_id, old.token_hash, old.expires_at,
        old.created_at)
      and old.used_at is null and new.used_at is not null then
      return new;
    end if;
    raise exception 'A cancel link is used once and never changed.' using errcode = 'MLOS6';
  end if;
  raise exception 'Cancel links are kept as history.' using errcode = 'MLOS6';
end;
$$;

create trigger solo_bank_cancel_tokens_guard
  before update or delete on private.solo_bank_cancel_tokens
  for each row execute function private.solo_bank_cancel_tokens_guard();
create trigger solo_bank_cancel_tokens_no_truncate
  before truncate on private.solo_bank_cancel_tokens
  for each statement execute function private.solo_bank_cancel_tokens_guard();
alter table private.solo_bank_cancel_tokens enable always trigger solo_bank_cancel_tokens_guard;
alter table private.solo_bank_cancel_tokens enable always trigger solo_bank_cancel_tokens_no_truncate;

-- ---------------------------------------------------------------------------
-- 2b. Approvers who left (security review H2)
-- ---------------------------------------------------------------------------
-- Every owner or finance user removed from a company, or given a role that doesn't approve, is
-- recorded here by a trigger on memberships, whatever path made the change. For 30 days after,
-- the solo path stays closed in that company (private.solo_bank_change_blocker), so a hijacked
-- owner account can't remove the other approver and then change the account alone. When the
-- change leaves the company with one approver or none, the person who left is emailed
-- (src/server/billing/company-bank-notices.ts) so they can raise the alarm.

create table private.company_bank_approver_departures (
  id uuid primary key default gen_random_uuid(),
  -- No foreign key: the history outlives the membership and the user.
  organisation_id uuid not null,
  user_id uuid not null,
  old_role text not null constraint company_bank_approver_departures_old_role
    check (old_role in ('owner', 'finance')),
  -- Null when removed from the company.
  new_role text,
  -- Owners and finance users left after the change.
  approvers_left integer not null check (approvers_left >= 0),
  departed_at timestamptz not null default now(),
  notified_at timestamptz
);

create index company_bank_approver_departures_org_idx
  on private.company_bank_approver_departures (organisation_id, departed_at desc);
create index company_bank_approver_departures_due_idx
  on private.company_bank_approver_departures (departed_at)
  where notified_at is null;

comment on table private.company_bank_approver_departures is
  'FP.3 (security review H2): owners and finance users removed or demoted. Closes the solo bank account path for 30 days; the person is emailed when one approver or none is left. No grants: only definer functions read or write it.';

alter table private.company_bank_approver_departures enable row level security;
revoke all on table private.company_bank_approver_departures
  from public, anon, authenticated, service_role;

-- Insert-only, except marking the email sent, once. Never deleted.
create function private.company_bank_approver_departures_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and (new.id, new.organisation_id, new.user_id, new.old_role, new.new_role,
         new.approvers_left, new.departed_at)
      is not distinct from
        (old.id, old.organisation_id, old.user_id, old.old_role, old.new_role,
         old.approvers_left, old.departed_at)
    and old.notified_at is null and new.notified_at is not null then
    return new;
  end if;
  raise exception 'Departures are kept as history.' using errcode = 'MLOS8';
end;
$$;

create trigger company_bank_approver_departures_guard
  before update or delete on private.company_bank_approver_departures
  for each row execute function private.company_bank_approver_departures_guard();
create trigger company_bank_approver_departures_no_truncate
  before truncate on private.company_bank_approver_departures
  for each statement execute function private.company_bank_approver_departures_guard();
alter table private.company_bank_approver_departures
  enable always trigger company_bank_approver_departures_guard;
alter table private.company_bank_approver_departures
  enable always trigger company_bank_approver_departures_no_truncate;

-- Security re-review M-A: when a member became an owner or finance user. The new-member hold and
-- the solo path's 7-day wait count from it, so a long-standing supervisor or admin promoted to
-- finance today is new as an approver. Kept only by the trigger below: on insert it is the
-- membership's start for an owner or finance role; a role change into owner or finance sets it to
-- the clock; staying in one of them keeps it; any other role clears it. Nobody writes it
-- directly (signed-in users have no insert or update on memberships; definer functions and the
-- secret key go through the trigger, which is ENABLE ALWAYS).
alter table public.memberships add column approver_since timestamptz;
comment on column public.memberships.approver_since is
  'When this member became an owner or finance user (null for other roles). Set by trigger only; read as coalesce(approver_since, created_at).';

-- Existing owners and finance users became approvers when they joined. A schema backfill, not a
-- change by anyone, so the row audit trigger is paused for it.
alter table public.memberships disable trigger memberships_audit;
update public.memberships
set approver_since = created_at
where role::text in ('owner', 'finance');
alter table public.memberships enable trigger memberships_audit;

-- BEFORE INSERT or UPDATE on memberships: keeps approver_since.
create function private.memberships_set_approver_since()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.role::text not in ('owner', 'finance') then
    new.approver_since := null;
  elsif tg_op = 'INSERT' then
    new.approver_since := new.created_at;
  elsif old.role::text in ('owner', 'finance') then
    new.approver_since := old.approver_since;
  else
    new.approver_since := clock_timestamp();
  end if;
  return new;
end;
$$;

create trigger memberships_set_approver_since
  before insert or update on public.memberships
  for each row execute function private.memberships_set_approver_since();
alter table public.memberships enable always trigger memberships_set_approver_since;

-- AFTER DELETE or UPDATE OF role on memberships: records an approver leaving.
create function private.memberships_record_approver_departure()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new text := case when tg_op = 'UPDATE' then new.role::text end;
begin
  if old.role::text not in ('owner', 'finance') then
    return null;
  end if;
  -- Still an approver, as the same person in the same company: nobody left.
  if tg_op = 'UPDATE' and v_new in ('owner', 'finance')
    and new.user_id = old.user_id and new.organisation_id = old.organisation_id then
    return null;
  end if;
  insert into private.company_bank_approver_departures (
    organisation_id, user_id, old_role, new_role, approvers_left
  )
  values (
    old.organisation_id, old.user_id, old.role::text, v_new,
    (select count(distinct m.user_id)::integer
     from public.memberships m
     where m.organisation_id = old.organisation_id
       and m.role::text in ('owner', 'finance'))
  );
  return null;
end;
$$;

create trigger memberships_record_approver_departure
  after delete or update of role, user_id, organisation_id on public.memberships
  for each row execute function private.memberships_record_approver_departure();
alter table public.memberships enable always trigger memberships_record_approver_departure;

-- For the email sweep (secret key): departures that left one approver or none, not yet
-- announced, from the last 7 days (a failed send is retried that long). The server looks the
-- address up itself.
create function private.company_bank_approver_departures_due(p_organisation_id uuid)
returns table (
  id uuid,
  organisation_id uuid,
  user_id uuid,
  old_role text,
  new_role text,
  departed_at timestamptz,
  organisation_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server reads departures.' using errcode = '42501';
  end if;
  return query
  select d.id, d.organisation_id, d.user_id, d.old_role, d.new_role, d.departed_at, o.name
  from private.company_bank_approver_departures d
  join public.organisations o on o.id = d.organisation_id
  where d.notified_at is null
    and d.approvers_left <= 1
    and d.departed_at > now() - interval '7 days'
    and (p_organisation_id is null or d.organisation_id = p_organisation_id)
  order by d.departed_at
  limit 200;
end;
$$;

create function private.mark_company_bank_approver_departure_notified(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server marks departures.' using errcode = '42501';
  end if;
  update private.company_bank_approver_departures d
  set notified_at = now()
  where d.id = p_id and d.notified_at is null;
end;
$$;

create function public.company_bank_approver_departures_due(p_organisation_id uuid)
returns table (
  id uuid,
  organisation_id uuid,
  user_id uuid,
  old_role text,
  new_role text,
  departed_at timestamptz,
  organisation_name text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.company_bank_approver_departures_due(p_organisation_id)
$$;

create function public.mark_company_bank_approver_departure_notified(p_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.mark_company_bank_approver_departure_notified(p_id)
$$;

-- ---------------------------------------------------------------------------
-- 2c. Reminder emails, about 24 hours before the hold ends (owner decision, 3 Dec 2026)
-- ---------------------------------------------------------------------------
-- One row per change and hold once its reminder went: insert-only, so each hold is reminded
-- once (the sweep also sends with an idempotency key per change, hold and owner).

create table private.solo_bank_reminders (
  account_id uuid not null,
  organisation_id uuid not null,
  hold_ends_at timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (account_id, hold_ends_at),
  constraint solo_bank_reminders_account_fkey
    foreign key (organisation_id, account_id)
    references public.organisation_bank_accounts (organisation_id, id)
);

comment on table private.solo_bank_reminders is
  'FP.3: the reminder email sent about 24 hours before a solo change''s 7-day hold ends, once per hold. No grants.';

alter table private.solo_bank_reminders enable row level security;
revoke all on table private.solo_bank_reminders from public, anon, authenticated, service_role;

create function private.solo_bank_reminders_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Reminders are kept as history.' using errcode = 'MLOS8';
end;
$$;

create trigger solo_bank_reminders_guard
  before update or delete on private.solo_bank_reminders
  for each row execute function private.solo_bank_reminders_guard();
create trigger solo_bank_reminders_no_truncate
  before truncate on private.solo_bank_reminders
  for each statement execute function private.solo_bank_reminders_guard();
alter table private.solo_bank_reminders enable always trigger solo_bank_reminders_guard;
alter table private.solo_bank_reminders enable always trigger solo_bank_reminders_no_truncate;

-- Solo changes on hold whose hold ends within the next 36 hours and whose reminder hasn't gone.
-- The scheduled job runs daily, so one run always falls between 36 and 12 hours before the end:
-- the email arrives about a day ahead. (Sweeps after changes and page loads may send it sooner,
-- never more than 36 hours ahead.)
create function private.solo_bank_reminders_due(p_organisation_id uuid)
returns table (
  account_id uuid,
  organisation_id uuid,
  applies_after timestamptz,
  bank_name text,
  bank_account_last4 text,
  organisation_name text,
  new_approver_hold boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server sends reminders.' using errcode = '42501';
  end if;
  return query
  select a.id, a.organisation_id, a.applies_after, a.bank_name, a.bank_account_last4, o.name,
    a.new_approver_hold
  from public.organisation_bank_accounts a
  join public.organisations o on o.id = a.organisation_id
  where a.status = 'approved'
    and (a.solo_change or a.new_approver_hold)
    and a.applies_after > clock_timestamp()
    and a.applies_after <= clock_timestamp() + interval '36 hours'
    and (p_organisation_id is null or a.organisation_id = p_organisation_id)
    and not exists (
      select 1 from private.solo_bank_reminders r
      where r.account_id = a.id and r.hold_ends_at = a.applies_after
    )
  order by a.applies_after
  limit 200;
end;
$$;

-- Records that a hold's reminder went. False when that hold is no longer running.
create function private.mark_solo_bank_reminder_sent(p_account_id uuid, p_hold_ends_at timestamptz)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if auth.uid() is not null then
    raise exception 'Only the server sends reminders.' using errcode = '42501';
  end if;
  select a.organisation_id into v_org
  from public.organisation_bank_accounts a
  where a.id = p_account_id
    and a.status = 'approved'
    and (a.solo_change or a.new_approver_hold)
    and a.applies_after = p_hold_ends_at;
  if not found then
    return false;
  end if;
  insert into private.solo_bank_reminders (account_id, organisation_id, hold_ends_at)
  values (p_account_id, v_org, p_hold_ends_at)
  on conflict (account_id, hold_ends_at) do nothing;
  return true;
end;
$$;

create function public.solo_bank_reminders_due(p_organisation_id uuid)
returns table (
  account_id uuid,
  organisation_id uuid,
  applies_after timestamptz,
  bank_name text,
  bank_account_last4 text,
  organisation_name text,
  new_approver_hold boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.solo_bank_reminders_due(p_organisation_id)
$$;

create function public.mark_solo_bank_reminder_sent(p_account_id uuid, p_hold_ends_at timestamptz)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.mark_solo_bank_reminder_sent(p_account_id, p_hold_ends_at)
$$;

-- ---------------------------------------------------------------------------
-- 2d. Re-authentication attempts (security review, medium)
-- ---------------------------------------------------------------------------
-- The server counts every password re-entry for confirming alone, per user (the key is a hash),
-- before it asks Supabase Auth: 5 in 15 minutes. The server fails closed.

create table private.solo_reauth_attempts (
  id bigint generated always as identity primary key,
  key text not null constraint solo_reauth_attempts_key_length
    check (char_length(key) between 8 and 200),
  attempted_at timestamptz not null default now()
);
create index solo_reauth_attempts_key_idx on private.solo_reauth_attempts (key, attempted_at);
alter table private.solo_reauth_attempts enable row level security;
revoke all on table private.solo_reauth_attempts from public, anon, authenticated, service_role;

create function private.solo_reauth_allowed(p_key text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server counts sign-in attempts.' using errcode = '42501';
  end if;
  if p_key is null or char_length(p_key) not between 8 and 200 then
    raise exception 'give one key' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('solo_reauth:' || p_key, 0));
  if (
    select count(*) from private.solo_reauth_attempts a
    where a.key = p_key and a.attempted_at > now() - interval '15 minutes'
  ) >= 5 then
    return false;
  end if;
  insert into private.solo_reauth_attempts (key) values (p_key);
  delete from private.solo_reauth_attempts a where a.attempted_at < now() - interval '1 day';
  return true;
end;
$$;

create function public.solo_reauth_allowed(p_key text)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.solo_reauth_allowed(p_key)
$$;

-- ---------------------------------------------------------------------------
-- 2e. Live sessions only, for every write to the company bank account (security review, medium)
-- ---------------------------------------------------------------------------

create function private.organisation_bank_accounts_live_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not private.session_live() then
    raise exception 'Sign in again to change the company bank account.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger organisation_bank_accounts_live_session
  before insert or update on public.organisation_bank_accounts
  for each row execute function private.organisation_bank_accounts_live_session();

-- ---------------------------------------------------------------------------
-- 3. When the solo path is open
-- ---------------------------------------------------------------------------

-- How many members can approve a company bank account (owner or finance), counting people.
create function private.company_bank_approver_count(p_organisation_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct m.user_id)::integer
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.role::text in ('owner', 'finance')
$$;

-- Why p_user_id can't use the solo path in this company now, or null when it is open. Callers
-- that act on the answer hold the organisation row lock. Fresh sign-in is checked separately.
create function private.solo_bank_change_blocker(p_organisation_id uuid, p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_joined timestamptz;
begin
  -- Security re-review M-A: counted from when they became an owner, not when they joined.
  select coalesce(m.approver_since, m.created_at) into v_joined
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.user_id = p_user_id
    and m.role::text = 'owner';
  if not found then
    return 'not_owner';
  end if;
  if exists (
    select 1
    from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id <> p_user_id
      and m.role::text in ('owner', 'finance')
  ) then
    return 'other_approver';
  end if;
  -- Security review H2: removing or demoting the other approver must not open the path at once
  -- (a hijacked owner account could remove the finance user, then change the account alone).
  if exists (
    select 1
    from private.company_bank_approver_departures d
    where d.organisation_id = p_organisation_id
      and d.departed_at > now() - interval '30 days'
  ) then
    return 'approver_left';
  end if;
  if not exists (
    select 1 from private.org_bank_account_in_force(p_organisation_id, now())
  ) then
    return 'no_account';
  end if;
  if v_joined > now() - interval '7 days' then
    return 'too_new';
  end if;
  if exists (
    select 1
    from auth.users u
    where u.id = p_user_id
      and u.email_change_sent_at is not null
      and u.email_change_sent_at > now() - interval '14 days'
  ) then
    return 'email_changed';
  end if;
  -- Security review H1: someone who reached the mailbox can reset the password through an
  -- emailed link, then sign in with it. Any recovery or sign-in link in the last 14 days, or a
  -- password chosen from one, closes the path.
  if private.solo_recent_recovery(p_user_id) then
    return 'recent_recovery';
  end if;
  -- Security review M1 (second pass): a change stopped from an emailed cancel link means
  -- someone else may hold the sign-in, so the path stays closed for 30 days after.
  if exists (
    select 1
    from private.solo_bank_cancel_tokens t
    where t.organisation_id = p_organisation_id
      and t.used_at is not null
      and t.used_at > now() - interval '30 days'
  ) then
    return 'cancelled_by_link';
  end if;
  if exists (
    select 1
    from public.organisation_bank_accounts a
    where a.organisation_id = p_organisation_id
      and a.solo_change
      and a.status in ('approved', 'active', 'retired')
      and a.decided_at > now() - interval '30 days'
  ) then
    return 'recent_solo_change';
  end if;
  return null;
end;
$$;

-- True when p_user_id recovered or reset their sign-in in the last 14 days: a recovery or
-- sign-in link was sent (auth.users.recovery_sent_at; Supabase Auth sets it for password
-- recovery and for email sign-in links), a session was opened from a recovery link
-- (auth.mfa_amr_claims), or a password was chosen from an emailed link
-- (app_metadata.password_set_at, slice 1.13). Fails closed on a value it can't read.
create function private.solo_recent_recovery(p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_recovery timestamptz;
  v_password_set text;
  v_since timestamptz := now() - interval '14 days';
begin
  select u.recovery_sent_at, u.raw_app_meta_data ->> 'password_set_at'
  into v_recovery, v_password_set
  from auth.users u
  where u.id = p_user_id;
  if not found then
    return true;
  end if;
  if v_recovery is not null and v_recovery > v_since then
    return true;
  end if;
  if v_password_set is not null then
    begin
      if v_password_set::timestamptz > v_since then
        return true;
      end if;
    exception when others then
      return true;
    end;
  end if;
  -- Security review H1 (second pass): a password changed on any path, including straight
  -- against Supabase Auth with a stolen token (which never reaches /set-password), is recorded
  -- by a trigger on auth.users (section 10b).
  if exists (
    select 1 from private.password_changes c
    where c.user_id = p_user_id and c.changed_at > v_since
  ) then
    return true;
  end if;
  return exists (
    select 1
    from auth.mfa_amr_claims c
    join auth.sessions s on s.id = c.session_id
    where s.user_id = p_user_id
      and c.authentication_method = 'recovery'
      and c.created_at > v_since
  );
end;
$$;

-- The caller's session as the database sees it right now: the access token's session_id must
-- still be a row of auth.sessions for this user. Signing out everywhere (the cancel link) deletes
-- those rows, so an access token issued before it stops working here at once, not when it
-- expires (security review, medium). Used by every write to the company bank account.
create function private.session_live()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_session uuid;
begin
  if auth.uid() is null then
    return false;
  end if;
  begin
    v_session := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  exception when invalid_text_representation then
    return false;
  end;
  if v_session is null then
    return false;
  end if;
  return exists (
    select 1
    from auth.sessions s
    where s.id = v_session
      and s.user_id = auth.uid()
  );
end;
$$;

-- True when the caller signed in with their PASSWORD within p_window, in a session that still
-- exists (security review H1): the access token's amr claim has a `password` entry whose
-- timestamp is that recent, no `recovery` entry, and its session started that recently too. An
-- emailed sign-in link (otp, magiclink, recovery) never counts, and refreshing a token keeps the
-- old timestamps, so only typing the password again does.
create function private.fresh_password_sign_in(p_window interval)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_session uuid;
  v_amr jsonb;
  v_since timestamptz := clock_timestamp() - p_window;
begin
  if not private.session_live() then
    return false;
  end if;
  v_session := (auth.jwt() ->> 'session_id')::uuid;
  v_amr := auth.jwt() -> 'amr';
  if jsonb_typeof(v_amr) is distinct from 'array' then
    return false;
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_amr) e where e ->> 'method' = 'recovery'
  ) then
    return false;
  end if;
  if not exists (
    select 1
    from jsonb_array_elements(v_amr) e
    where e ->> 'method' = 'password'
      and jsonb_typeof(e -> 'timestamp') = 'number'
      and to_timestamp((e ->> 'timestamp')::double precision) >= v_since
  ) then
    return false;
  end if;
  return exists (
    select 1
    from auth.sessions s
    where s.id = v_session
      and s.user_id = auth.uid()
      and s.created_at >= v_since
  );
end;
$$;

-- For the app: whether the signed-in caller may use the solo path in this company now, and if
-- not, why. Owner, admin and finance only (the people who see the bank account page's requests).
create function private.solo_bank_change_status(p_organisation_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
begin
  if v_actor is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance']) then
    raise exception 'Only an owner, an admin or finance can see this.' using errcode = '42501';
  end if;
  return coalesce(private.solo_bank_change_blocker(p_organisation_id, v_actor), 'open');
end;
$$;

create function public.solo_bank_change_status(p_organisation_id uuid)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.solo_bank_change_status(p_organisation_id)
$$;

-- ---------------------------------------------------------------------------
-- 4. The BEFORE UPDATE trigger, with the solo path
-- ---------------------------------------------------------------------------
-- As in 20261119110000, with the parts marked "FP.3".

create or replace function private.organisation_bank_accounts_before_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
  v_approver boolean;
  v_blocker text;
  v_token_user uuid;
begin
  if auth.uid() is not null and v_actor is null then
    raise exception 'Sign in again to change the company bank account.' using errcode = '42501';
  end if;
  if (
    new.id, new.organisation_id, new.requested_by, new.bank_name, new.account_name,
    new.bank_account_enc, new.bank_account_last4, new.reason, new.single_approver, new.created_at
  ) is distinct from (
    old.id, old.organisation_id, old.requested_by, old.bank_name, old.account_name,
    old.bank_account_enc, old.bank_account_last4, old.reason, old.single_approver, old.created_at
  ) then
    raise exception 'A bank account request can''t be edited. Reject it and raise a new one.'
      using errcode = 'MLOB4';
  end if;

  if new.status = old.status then
    -- The only change without a status move: marking the email that fits the status as sent,
    -- once (waiting: requested; on hold: approved; in use: applied). Nothing else may change.
    if (
        new.approved_by, new.rejected_by, new.cancelled_by, new.decided_at, new.decision_note,
        new.applies_after, new.activated_at, new.retired_at, new.cancelled_at, new.solo_change,
        new.new_approver_hold
      ) is not distinct from (
        old.approved_by, old.rejected_by, old.cancelled_by, old.decided_at, old.decision_note,
        old.applies_after, old.activated_at, old.retired_at, old.cancelled_at, old.solo_change,
        old.new_approver_hold
      )
      and (
        (old.status = 'pending'
          and old.requested_notified_at is null and new.requested_notified_at is not null
          and (new.approved_notified_at, new.applied_notified_at)
            is not distinct from (old.approved_notified_at, old.applied_notified_at))
        or (old.status = 'approved'
          and old.approved_notified_at is null and new.approved_notified_at is not null
          and (new.requested_notified_at, new.applied_notified_at)
            is not distinct from (old.requested_notified_at, old.applied_notified_at)
          -- FP.3 (security review M2; re-review L-2): a held change's email counts only when it
          -- went at least 24 hours before the hold ends, so the owners always have a day to use
          -- the cancel link. Later, it stays out of force (section 10a) until an approver stops it.
          and (not (old.solo_change or old.new_approver_hold)
            or clock_timestamp() <= old.applies_after - interval '24 hours'))
        or (old.status in ('active', 'retired')
          and old.applied_notified_at is null and new.applied_notified_at is not null
          and (new.requested_notified_at, new.approved_notified_at)
            is not distinct from (old.requested_notified_at, old.approved_notified_at))
      ) then
      return new;
    end if;
    raise exception 'This request has already been decided.' using errcode = 'MLOB4';
  end if;

  -- From here the status moves. Everything but the note is set here, never by the caller.
  new.approved_by := old.approved_by;
  new.rejected_by := old.rejected_by;
  new.cancelled_by := old.cancelled_by;
  new.decided_at := old.decided_at;
  new.applies_after := old.applies_after;
  new.activated_at := old.activated_at;
  new.retired_at := old.retired_at;
  new.cancelled_at := old.cancelled_at;
  new.requested_notified_at := old.requested_notified_at;
  new.approved_notified_at := old.approved_notified_at;
  new.applied_notified_at := old.applied_notified_at;
  -- FP.3: only the branches below change them.
  new.solo_change := old.solo_change;
  new.new_approver_hold := old.new_approver_hold;

  v_approver := v_actor is not null
    and private.has_role(old.organisation_id, array['owner', 'finance']);

  if old.status = 'pending' and new.status in ('approved', 'rejected') then
    if not v_approver then
      raise exception 'Only an owner or finance can approve or reject a company bank account.'
        using errcode = '42501';
    end if;
    if v_actor = old.requested_by then
      -- FP.3: the requester confirming their own request alone. Open only to an owner who is
      -- the company's only approver, under the organisation row lock (a second approver joining
      -- at the same moment waits, then moves it back to pending; see section 5).
      if new.status = 'approved' then
        perform 1 from public.organisations o where o.id = old.organisation_id for update;
        v_blocker := private.solo_bank_change_blocker(old.organisation_id, v_actor);
      end if;
      if new.status <> 'approved' or v_blocker in ('not_owner', 'other_approver') then
        raise exception 'You raised this request, so someone else must approve or reject it.'
          using errcode = 'MLOB1';
      end if;
      if v_blocker is not null then
        raise exception '%', case v_blocker
            when 'no_account' then 'The company has no account in use yet, so this needs a second approver.'
            when 'too_new' then 'You joined this company less than 7 days ago, so you can''t change its bank account alone yet.'
            when 'email_changed' then 'Your sign-in email was changed in the last 14 days, so you can''t change the bank account alone yet.'
            when 'recent_solo_change' then 'The bank account was changed alone in the last 30 days. Wait, or add a second owner or finance user to approve it.'
            when 'approver_left' then 'An owner or finance user was removed or given another role in the last 30 days, so this needs a second approver for now.'
            when 'recent_recovery' then 'Your password was reset or changed, or you signed in with an emailed link, in the last 14 days, so you can''t change the bank account alone yet.'
            when 'cancelled_by_link' then 'A change was cancelled from the emailed link in the last 30 days, so this needs a second approver for now.'
            else 'You can''t change the bank account alone right now.'
          end
          using errcode = 'MLOS2';
      end if;
      if not private.fresh_password_sign_in(interval '5 minutes') then
        raise exception 'Sign in again (enter your password) to confirm a change on your own.'
          using errcode = 'MLOS1';
      end if;
      new.solo_change := true;
      new.decided_at := now();
      new.applies_after := new.decided_at + interval '7 days';
      new.decision_note := coalesce(new.decision_note, old.decision_note);
      return new;
    end if;
    -- A request from someone who has since left, or no longer raises requests, can only be
    -- rejected (as for owner changes, MLOW5).
    if new.status = 'approved' and not exists (
      select 1
      from public.memberships m
      where m.organisation_id = old.organisation_id
        and m.user_id = old.requested_by
        and m.role in ('owner', 'admin', 'finance')
    ) then
      raise exception 'The person who raised this request no longer manages the company bank account. Reject it.'
        using errcode = 'MLOB5';
    end if;
    new.decided_at := now();
    if new.status = 'approved' then
      new.approved_by := v_actor;
      -- FP.3 (owner decision, 3 Dec 2026; money review L1): when the approver OR the requester
      -- joined the company less than 7 days ago, the change gets the solo path's safeguards
      -- (7-day hold, cancel link and reminder to every owner). Someone who took over an owner's
      -- sign-in can invite an accomplice who either approves the owner's request or raises one
      -- the owner approves; neither gets the 72-hour hold. Read from the membership rows, never
      -- from the caller. A requester who has left can't have a request approved (MLOB5 above).
      -- Security re-review M-A: the approver counts from when they became an owner or finance
      -- user (approver_since), so promoting a long-standing member doesn't skip the hold; the
      -- requester from when they joined.
      if exists (
        select 1
        from public.memberships m
        where m.organisation_id = old.organisation_id
          and (
            (m.user_id = v_actor
              and coalesce(m.approver_since, m.created_at) > clock_timestamp() - interval '7 days')
            or (m.user_id = old.requested_by
              and m.created_at > clock_timestamp() - interval '7 days')
          )
      ) then
        new.new_approver_hold := true;
        new.applies_after := new.decided_at + interval '7 days';
      else
        new.applies_after := new.decided_at + interval '72 hours';
      end if;
    else
      new.rejected_by := v_actor;
    end if;

  elsif old.status = 'pending' and new.status = 'cancelled' then
    if v_actor is null or v_actor <> old.requested_by then
      raise exception 'Only the person who raised this request can withdraw it. Reject it instead.'
        using errcode = '42501';
    end if;
    new.cancelled_by := v_actor;
    new.cancelled_at := now();
    new.decision_note := old.decision_note;

  elsif old.status = 'approved' and new.status = 'cancelled' then
    -- FP.3: the clock, not the transaction's start, so a cancel that began just before the hold
    -- ended can't commit after an invoice already printed the new account (post_invoice locks
    -- these rows and reads the clock too).
    -- FP.3 (security review M2): a held change whose email never went is not in force, so an
    -- owner or finance user may still stop it in the app after its hold.
    if clock_timestamp() >= old.applies_after and not (
      v_actor is not null
      and (old.solo_change or old.new_approver_hold)
      and old.approved_notified_at is null
    ) then
      raise exception 'The hold has ended, so this account is in use. Raise a new change instead.'
        using errcode = 'MLOB3';
    end if;
    if v_actor is null then
      -- FP.3: the cancel link, used inside private.cancel_solo_bank_change_by_token (it marks the
      -- token used in this transaction, first, and names it). Without that token, for this
      -- change and this hold, there is nobody to act.
      select t.user_id into v_token_user
      from private.solo_bank_cancel_tokens t
      where t.id = nullif(current_setting('metalira.solo_cancel_token', true), '')::uuid
        and t.account_id = old.id
        and t.expires_at = old.applies_after
        and t.used_at is not null;
      if not (old.solo_change or old.new_approver_hold) or v_token_user is null then
        raise exception 'Only an owner or finance can stop an approved bank account change.'
          using errcode = '42501';
      end if;
      new.cancelled_by := v_token_user;
    else
      if not v_approver then
        raise exception 'Only an owner or finance can stop an approved bank account change.'
          using errcode = '42501';
      end if;
      new.cancelled_by := v_actor;
    end if;
    new.cancelled_at := now();
    -- The approver's note stays; a note given when stopping is used only when there was none
    -- (the row audit keeps both).
    new.decision_note := coalesce(old.decision_note, new.decision_note);

  elsif old.status = 'approved' and new.status = 'pending' then
    -- FP.3: a solo change goes back to waiting for a second person once one exists, during the
    -- hold only (after it, the account is already in force for invoices).
    if not old.solo_change then
      raise exception 'This request has already been decided.' using errcode = 'MLOB4';
    end if;
    -- The clock, not the transaction's start (money review M1): a revert that waited on
    -- post_invoice's lock past the end of the hold must not send back an account an invoice
    -- has just printed.
    if clock_timestamp() >= old.applies_after then
      raise exception 'The hold has ended, so this account is in use.' using errcode = 'MLOB3';
    end if;
    if private.company_bank_approver_count(old.organisation_id) < 2 then
      raise exception 'A change made alone goes back to waiting only when a second owner or finance user joins.'
        using errcode = 'MLOB4';
    end if;
    new.solo_change := false;
    new.decided_at := null;
    new.applies_after := null;
    -- Announce it again, now to the new approver.
    new.requested_notified_at := null;
    new.approved_notified_at := null;
    new.decision_note := old.decision_note;

  elsif old.status = 'approved' and new.status = 'active' then
    if now() < old.applies_after then
      raise exception 'This account is still on hold.' using errcode = 'MLOB3';
    end if;
    -- FP.3 (security review M2): never without the email that carried the cancel link.
    if (old.solo_change or old.new_approver_hold) and old.approved_notified_at is null then
      raise exception 'The email about this change wasn''t sent, so it can''t take effect. Stop it and raise it again.'
        using errcode = 'MLOB3';
    end if;
    new.activated_at := now();
    new.decision_note := old.decision_note;

  elsif old.status = 'active' and new.status = 'retired' then
    -- An account is retired only by the one that replaces it: an approved account of the same
    -- company whose hold has ended (private.apply_due_org_bank_accounts retires, then activates).
    if not exists (
      select 1
      from public.organisation_bank_accounts a
      where a.organisation_id = old.organisation_id
        and a.status = 'approved'
        and a.applies_after <= now()
        and not ((a.solo_change or a.new_approver_hold) and a.approved_notified_at is null)
    ) then
      raise exception 'An account is retired only when an approved account replaces it.'
        using errcode = 'MLOB4';
    end if;
    new.retired_at := now();
    new.decision_note := old.decision_note;

  else
    raise exception 'This request has already been decided.' using errcode = 'MLOB4';
  end if;

  return new;
end;
$$;

-- The first account's insert path sets solo_change false whatever is sent.
create or replace function private.organisation_bank_accounts_solo_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.solo_change := false;
  new.new_approver_hold := false;
  return new;
end;
$$;

create trigger organisation_bank_accounts_solo_insert
  before insert on public.organisation_bank_accounts
  for each row execute function private.organisation_bank_accounts_solo_insert();

-- AFTER UPDATE: the solo change's own audit events, in the same transaction. Never the account
-- number or its last four digits.
create function private.organisation_bank_accounts_solo_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
  v_action text;
  v_after jsonb;
  v_reason text;
begin
  if old.status = 'pending' and new.status = 'approved' and new.solo_change then
    v_action := 'billing.bank_account_solo_change';
    v_after := jsonb_build_object(
      'bank_name', new.bank_name, 'account_name', new.account_name,
      'applies_after', new.applies_after
    );
    v_reason := 'Confirmed alone by the company''s only approver after signing in again; 7-day hold and a cancel link emailed to the owner (owner decision, 2 Dec 2026).';
  elsif old.status = 'pending' and new.status = 'approved' and new.new_approver_hold then
    v_action := 'billing.bank_account_new_approver_hold';
    v_after := jsonb_build_object(
      'bank_name', new.bank_name, 'account_name', new.account_name,
      'approved_by', new.approved_by, 'applies_after', new.applies_after
    );
    v_reason := 'Approved when the approver or the requester had joined less than 7 days before; 7-day hold and a cancel link emailed to every owner (owner decision, 3 Dec 2026).';
  elsif old.status = 'approved' and old.new_approver_hold and new.status = 'cancelled'
    and v_actor is null then
    v_action := 'billing.bank_account_new_approver_hold_cancelled';
    v_after := jsonb_build_object('channel', 'email_link', 'cancelled_by', new.cancelled_by);
  elsif old.status = 'approved' and old.solo_change and new.status = 'cancelled' then
    v_action := 'billing.bank_account_solo_change_cancelled';
    v_after := jsonb_build_object(
      'channel', case when v_actor is null then 'email_link' else 'app' end,
      'cancelled_by', new.cancelled_by
    );
  elsif old.status = 'approved' and old.solo_change and new.status = 'active' then
    v_action := 'billing.bank_account_solo_change_applied';
    v_after := jsonb_build_object('activated_at', new.activated_at);
  elsif old.status = 'approved' and old.solo_change and new.status = 'pending' then
    v_action := 'billing.bank_account_solo_change_reverted';
    v_after := jsonb_build_object('status', 'pending');
    v_reason := 'A second owner or finance user joined during the hold, so the change needs their approval.';
  else
    return null;
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (
    new.organisation_id, v_actor, v_action, 'organisation_bank_accounts', new.id,
    jsonb_build_object('status', old.status), v_after, v_reason
  );
  return null;
end;
$$;

create trigger organisation_bank_accounts_solo_audit
  after update on public.organisation_bank_accounts
  for each row execute function private.organisation_bank_accounts_solo_audit();

-- The guards fire whatever session_replication_role says. The request trigger
-- (organisation_bank_accounts_before_insert, slice 2.3) keeps its normal setting: only a superuser
-- can use replica mode, and test seeds use it to insert an account already in force. A new row
-- still can't claim the solo path: organisation_bank_accounts_solo_insert fires always.
alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_solo_insert;
alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_live_session;
alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_before_update;
alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_solo_audit;
alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_no_delete;
alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_no_truncate;

-- ---------------------------------------------------------------------------
-- 5. A second approver joining during the hold
-- ---------------------------------------------------------------------------

-- AFTER INSERT or UPDATE OF role on memberships: when the company now has two or more people
-- who approve, every solo change still on hold goes back to pending. Takes the organisation row
-- lock first, so a confirm running at the same moment either sees this member (and is refused)
-- or commits first (and is moved back here).
create function private.memberships_solo_bank_revert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role::text not in ('owner', 'finance') then
    return null;
  end if;
  perform 1 from public.organisations o where o.id = new.organisation_id for update;
  if private.company_bank_approver_count(new.organisation_id) < 2 then
    return null;
  end if;
  update public.organisation_bank_accounts a
  set status = 'pending'
  where a.organisation_id = new.organisation_id
    and a.status = 'approved'
    and a.solo_change
    -- The clock (money review M1): re-read after waiting on a row lock.
    and a.applies_after > clock_timestamp();
  return null;
end;
$$;

create trigger memberships_solo_bank_revert
  after insert or update of role on public.memberships
  for each row execute function private.memberships_solo_bank_revert();
alter table public.memberships enable always trigger memberships_solo_bank_revert;

-- ---------------------------------------------------------------------------
-- 6. Confirming alone (run as the caller: RLS, grants and the trigger apply)
-- ---------------------------------------------------------------------------

create function public.confirm_solo_org_bank_account(p_organisation_id uuid, p_id uuid)
returns table (
  id uuid,
  status public.org_bank_account_status,
  applies_after timestamptz,
  bank_account_last4 text
)
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  update public.organisation_bank_accounts a
  set status = 'approved'
  where a.id = p_id
    and a.organisation_id = p_organisation_id
    and a.status = 'pending'
  returning a.id, a.status, a.applies_after, a.bank_account_last4;
  if not found then
    raise exception 'That request wasn''t found, or someone has already decided it.'
      using errcode = 'P0002';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Cancel links (server secret key only)
-- ---------------------------------------------------------------------------

-- Records the link for one owner of a solo change on hold, or returns the one already recorded
-- (the server derives the secret from the id, so a second sweep sends the same link). Returns
-- the stored token id.
create function private.issue_solo_bank_cancel_token(
  p_account_id uuid,
  p_user_id uuid,
  p_token_id uuid,
  p_token_hash bytea
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  a record;
  v_id uuid;
begin
  if auth.uid() is not null then
    raise exception 'Only the server issues cancel links.' using errcode = '42501';
  end if;
  select x.organisation_id, x.applies_after into a
  from public.organisation_bank_accounts x
  where x.id = p_account_id
    and x.status = 'approved'
    and (x.solo_change or x.new_approver_hold)
    and x.applies_after > now();
  if not found then
    raise exception 'There is no change on hold to cancel.' using errcode = 'MLOS7';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = a.organisation_id
      and m.user_id = p_user_id
      and m.role::text = 'owner'
  ) then
    raise exception 'Cancel links go to owners only.' using errcode = '42501';
  end if;
  insert into private.solo_bank_cancel_tokens as t (
    id, organisation_id, account_id, user_id, token_hash, expires_at
  )
  values (p_token_id, a.organisation_id, p_account_id, p_user_id, p_token_hash, a.applies_after)
  on conflict (account_id, user_id, expires_at) do nothing;
  -- This hold's link only: a link from an earlier hold of the same request is never reused.
  select t.id into v_id
  from private.solo_bank_cancel_tokens t
  where t.account_id = p_account_id
    and t.user_id = p_user_id
    and t.expires_at = a.applies_after;
  return v_id;
end;
$$;

-- What the cancel page shows, once the server has checked the hash. Returns no row for an
-- unknown id.
create function private.solo_bank_cancel_token_lookup(p_token_id uuid)
returns table (
  token_hash bytea,
  expires_at timestamptz,
  used_at timestamptz,
  account_id uuid,
  status public.org_bank_account_status,
  solo_change boolean,
  new_approver_hold boolean,
  applies_after timestamptz,
  bank_name text,
  bank_account_last4 text,
  organisation_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'Only the server reads cancel links.' using errcode = '42501';
  end if;
  return query
  select t.token_hash, t.expires_at, t.used_at, a.id, a.status, a.solo_change, a.new_approver_hold,
    a.applies_after,
    a.bank_name, a.bank_account_last4, o.name
  from private.solo_bank_cancel_tokens t
  join public.organisation_bank_accounts a
    on a.organisation_id = t.organisation_id and a.id = t.account_id
  join public.organisations o on o.id = t.organisation_id
  where t.id = p_token_id;
end;
$$;

-- Uses a cancel link: checks the hash again, marks the link used, cancels the change and ends
-- every session of the owner it was sent to, in one transaction.
create function private.cancel_solo_bank_change_by_token(p_token_id uuid, p_token_hash bytea)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  t record;
  a record;
begin
  if auth.uid() is not null then
    raise exception 'Only the server uses cancel links.' using errcode = '42501';
  end if;
  select x.id, x.account_id, x.organisation_id, x.user_id, x.token_hash, x.expires_at, x.used_at
  into t
  from private.solo_bank_cancel_tokens x
  where x.id = p_token_id
  for update;
  if not found
    or p_token_hash is null
    or t.token_hash <> p_token_hash
    or t.used_at is not null
    or t.expires_at <= clock_timestamp() then
    raise exception 'This link can''t be used. It may have been used already or expired.'
      using errcode = 'MLOS6';
  end if;
  select x.status, x.solo_change, x.new_approver_hold, x.applies_after into a
  from public.organisation_bank_accounts x
  where x.organisation_id = t.organisation_id and x.id = t.account_id
  for update;
  if a.status is distinct from 'approved' or not (a.solo_change or a.new_approver_hold)
    or clock_timestamp() >= a.applies_after then
    raise exception 'This change is no longer on hold, so there is nothing to cancel here.'
      using errcode = 'MLOS7';
  end if;
  -- The link belongs to one hold: the change went back to waiting and was confirmed again since
  -- it was sent, so the owner has a newer link for the newer hold.
  if t.expires_at is distinct from a.applies_after then
    raise exception 'This link can''t be used. It may have been used already or expired.'
      using errcode = 'MLOS6';
  end if;

  update private.solo_bank_cancel_tokens x set used_at = clock_timestamp() where x.id = t.id;
  -- Names the token for the bank account trigger, for this statement's transaction only.
  perform set_config('metalira.solo_cancel_token', t.id::text, true);
  update public.organisation_bank_accounts x
  set status = 'cancelled'
  where x.organisation_id = t.organisation_id and x.id = t.account_id;
  perform set_config('metalira.solo_cancel_token', '', true);
  -- Ends every session of that owner. Refresh tokens stop working, and so does an access token
  -- already issued, for every write to the company bank account (private.session_live).
  delete from auth.sessions s where s.user_id = t.user_id;
  -- Security review M1 (second pass): the password no longer counts, so whoever used it must
  -- choose a new one from an emailed link (slice 1.13: password_set_at must follow the email
  -- confirmation), which also closes the solo path for 14 days.
  update auth.users u
  set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) - 'password_set_at'
  where u.id = t.user_id;
  return t.account_id;
end;
$$;

create function public.issue_solo_bank_cancel_token(
  p_account_id uuid,
  p_user_id uuid,
  p_token_id uuid,
  p_token_hash bytea
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.issue_solo_bank_cancel_token(p_account_id, p_user_id, p_token_id, p_token_hash)
$$;

create function public.solo_bank_cancel_token_lookup(p_token_id uuid)
returns table (
  token_hash bytea,
  expires_at timestamptz,
  used_at timestamptz,
  account_id uuid,
  status public.org_bank_account_status,
  solo_change boolean,
  new_approver_hold boolean,
  applies_after timestamptz,
  bank_name text,
  bank_account_last4 text,
  organisation_name text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.solo_bank_cancel_token_lookup(p_token_id)
$$;

create function public.cancel_solo_bank_change_by_token(p_token_id uuid, p_token_hash bytea)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.cancel_solo_bank_change_by_token(p_token_id, p_token_hash)
$$;

-- ---------------------------------------------------------------------------
-- 7b. post_invoice reads the bank account under lock, at the clock (security review, medium)
-- ---------------------------------------------------------------------------
-- As in migration 20261127130000, with the parts marked "FP.3". A solo change can be cancelled
-- by link right up to the end of its hold; without the lock, a posting that started just as the
-- hold ended could print an account whose cancel was committing at the same moment.

create or replace function private.post_invoice(
  p_organisation_id uuid,
  p_actor uuid,
  p_invoice_id uuid,
  p_issue_date date,
  p_inputs_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.invoices%rowtype;
  v_org public.organisations%rowtype;
  v_client public.clients%rowtype;
  v_contract public.contracts%rowtype;
  v_today date;
  v_latest date;
  v_number text;
  v_value bigint;
  v_terms integer;
  v_bank uuid;
  v_vat_id uuid;
  v_vat_bps integer;
  v_bad integer;
  -- FP.3: when it is posted (the clock, after the bank account lock), and the moment the bank
  -- account is read at (that, or the end of a backdated issue day).
  v_posted_at timestamptz;
  v_at timestamptz;
  v_bank_now uuid;
  v_bank_changed timestamptz;
begin
  perform private.invoice_server_actor(
    p_organisation_id, p_actor, array['owner', 'finance'],
    'Only an owner or Finance posts invoices.'
  );
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'draft' then
    raise exception 'This invoice is already %.', v_inv.lifecycle using errcode = 'MLINF';
  end if;
  -- The contract row first, then the advisory lock, in the order add_rate_card_version takes them
  -- (contract FOR UPDATE, then the lock): one posting or backdated rate change at a time.
  select c.* into v_contract from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = v_inv.contract_id
  for share;
  perform pg_advisory_xact_lock(hashtextextended('invoice_contract:' || v_inv.contract_id::text, 0));
  if p_inputs_sha256 is null or p_inputs_sha256 <> v_inv.inputs_sha256 then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_issue_date is null or p_issue_date > v_today or p_issue_date < v_today - 7 then
    raise exception 'The issue date is today or up to 7 days back.' using errcode = 'MLINA';
  end if;
  if p_issue_date < v_inv.period_to then
    raise exception 'The issue date can''t be before the period ends (%).',
      to_char(v_inv.period_to, 'FMDD Mon YYYY') using errcode = 'MLINA';
  end if;

  select cl.* into v_client from public.clients cl
  where cl.organisation_id = p_organisation_id and cl.id = v_inv.client_id
  for share;

  -- The sources, under row locks: still approved billable work, with the minutes billed, each
  -- day still under the line's rate card version. A reopen waits for this posting, then refuses.
  perform 1 from public.work_units u
  where u.organisation_id = p_organisation_id
    and u.id in (
      select s.work_unit_id from public.invoice_line_sources s
      where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
        and s.kind = 'work_unit'
    )
  order by u.id
  for share of u;
  select count(*) into v_bad
  from public.invoice_line_sources s
  join public.invoice_lines l on l.organisation_id = s.organisation_id and l.id = s.line_id
  join public.rate_cards rc on rc.organisation_id = l.organisation_id and rc.id = l.rate_card_id
  left join public.work_units u on u.organisation_id = s.organisation_id and u.id = s.work_unit_id
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
    and (
      (s.kind = 'work_unit' and (
        u.status <> 'approved' or not u.billable
        or (s.part = 'normal' and s.minutes <> u.quantity_minutes)
        or (s.part = 'overtime' and s.ot_minutes <> u.ot_minutes)
        or rc.effective_from > u.work_date
        or (rc.effective_to is not null and rc.effective_to < u.work_date)
        or (v_contract.end_date is not null and u.work_date > v_contract.end_date)
      ))
      or (s.kind = 'fixed_period' and (
        rc.effective_from > s.period_from
        or (rc.effective_to is not null and rc.effective_to < s.period_to)
        or (v_contract.end_date is not null and s.period_to > v_contract.end_date)
      ))
    );
  if v_bad > 0 then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;

  -- The VAT treatment and rate on the issue date, and the client's tax settings, are the draft's.
  select r.id, r.rate_bps into v_vat_id, v_vat_bps
  from private.invoice_vat_rate(p_organisation_id, p_issue_date) r;
  if private.invoice_vat_treatment(p_organisation_id, v_inv.contract_id, p_issue_date)
      is distinct from v_inv.vat_treatment
    or v_vat_bps is distinct from v_inv.vat_rate_bps
    or v_client.deducts_wht <> v_inv.client_deducts_wht
    or v_client.withholds_vat <> v_inv.client_withholds_vat
    or (v_inv.vat_treatment in ('exempt', 'zero_rated')
        and v_contract.vat_reference is distinct from v_inv.vat_reference) then
    raise exception 'The VAT or the client''s tax settings on that issue date aren''t the draft''s: refresh it.'
      using errcode = 'MLIN9';
  end if;

  select o.* into v_org from public.organisations o where o.id = p_organisation_id;
  if v_org.tin is null then
    raise exception 'Add your company''s TIN in Settings > Company first: every invoice prints it.'
      using errcode = 'MLINC';
  end if;
  if not exists (
    select 1 from public.client_contacts cc
    where cc.organisation_id = p_organisation_id and cc.client_id = v_inv.client_id
      and cc.status = 'active' and cc.role in ('billing', 'ops')
  ) then
    raise exception 'Add a billing contact for this client first.' using errcode = 'MLIND';
  end if;
  -- FP.3 (security review, medium): lock the company's bank account rows that can change state
  -- (on hold or in use) before reading which one is in force, so a cancel or an activation in
  -- flight finishes first; then read at the clock, not the transaction's start, so an account
  -- whose hold ended while this waited is read as it now stands. posted_at is that clock moment,
  -- so the PDF, which reads at least(posted_at, end of the issue day), reads the same account
  -- (private.invoice_document_bank_at). Rows on hold are locked before the one in use, the order
  -- private.apply_due_org_bank_accounts takes them in, so the two never deadlock.
  perform 1
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id
    and a.status in ('approved', 'active')
  order by a.status = 'active', a.id
  for share;
  -- posted_at is the clock moment read after the lock above (money review L3), not now(): the
  -- PDF reads the account in force at posted_at, so it reads the one this posting checked.
  v_posted_at := clock_timestamp();
  v_at := least(
    v_posted_at,
    ((p_issue_date + 1)::timestamp at time zone coalesce(v_org.timezone, 'Africa/Lagos'))
      - interval '1 microsecond'
  );
  select a.id into v_bank
  from private.org_bank_account_in_force(p_organisation_id, v_at) a;
  if v_bank is null then
    raise exception 'Your company has no bank account in force on that day. Add it in Settings first.'
      using errcode = 'MLINE';
  end if;
  -- FP.3 (money review M3): a backdated issue date must not print an account that another has
  -- since replaced (clients would pay into an account the company has moved off). The account
  -- in force on the issue day must still be the one in force now, at the same clock.
  select a.id, a.applies_after into v_bank_now, v_bank_changed
  from private.org_bank_account_in_force(p_organisation_id, v_posted_at) a;
  if v_bank_now is distinct from v_bank then
    raise exception 'Your company bank account changed on %, after this issue date. Use today''s date, or % or later, so the invoice shows the account in use.',
      to_char(v_bank_changed at time zone coalesce(v_org.timezone, 'Africa/Lagos'), 'FMDD Mon YYYY'),
      to_char(v_bank_changed at time zone coalesce(v_org.timezone, 'Africa/Lagos'), 'FMDD Mon YYYY')
      using errcode = 'MLINO';
  end if;

  -- The number, inside this transaction: the sequence row stays locked until commit, so postings
  -- are one at a time and a refusal after this point gives the number back.
  v_number := private.next_billing_number(p_organisation_id, 'invoice');
  v_value := substring(v_number from '[0-9]+$')::bigint;
  select max(i.issue_date) into v_latest
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.lifecycle = 'posted';
  if v_latest is not null and p_issue_date < v_latest then
    raise exception 'The issue date can''t be before the latest posted invoice''s (%).',
      to_char(v_latest, 'FMDD Mon YYYY') using errcode = 'MLINA';
  end if;
  v_terms := coalesce(v_contract.billing_terms_days, v_client.billing_terms_days, v_org.payment_terms_days);

  perform set_config('metalira.audit_channel', 'web', true);
  perform set_config('metalira.invoice_write', 'on', true);
  update public.invoices i
  set lifecycle = 'posted',
      number = v_number,
      number_value = v_value,
      issue_date = p_issue_date,
      terms_days = v_terms,
      due_date = p_issue_date + v_terms,
      organisation_bank_account_id = v_bank,
      -- The version in force on the issue date (the rate is the draft's, checked above).
      vat_rate_id = v_vat_id,
      supplier_legal_name = coalesce(v_org.legal_name, v_org.name),
      supplier_trading_name = v_org.trading_name,
      supplier_rc_number = v_org.rc_number,
      supplier_tin = v_org.tin,
      supplier_address = v_org.address,
      client_legal_name = coalesce(v_client.legal_name, v_client.name),
      client_address = v_client.billing_address,
      client_tin = v_client.tin,
      contract_reference = v_contract.reference,
      contract_name = v_contract.name,
      posted_by = p_actor,
      posted_at = v_posted_at
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  perform set_config('metalira.invoice_write', '', true);

  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'invoice.posted', 'invoices', p_invoice_id,
    jsonb_build_object('lifecycle', 'draft'),
    jsonb_build_object(
      'lifecycle', 'posted', 'number', v_number, 'issue_date', p_issue_date,
      'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text,
      'inputs_sha256', v_inv.inputs_sha256
    )
  );
  return jsonb_build_object(
    'invoice_id', p_invoice_id, 'number', v_number, 'issue_date', p_issue_date,
    'due_date', p_issue_date + v_terms, 'total_kobo', v_inv.total_kobo::text
  );
end;
$$;

revoke all on function private.post_invoice(uuid, uuid, uuid, date, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7c. The bank account a draft would print (money review L2 and M3)
-- ---------------------------------------------------------------------------
-- For a draft issued on p_issue_date: the account in force on that day (read as post_invoice
-- reads it) and, when another account has replaced it since, when that one took effect. The
-- server puts the account id in the draft's hash, so a draft can't post a different account
-- than it showed, and warns, as post_invoice refuses (MLINO), when the issue day's account has
-- been replaced. Ids only: no names or digits. Same roles as public.invoice_draft_inputs.
create function private.invoice_issue_bank(p_organisation_id uuid, p_issue_date date)
returns table (account_id uuid, replaced_on timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_issue uuid;
  v_now uuid;
  v_now_from timestamptz;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance', 'ops_manager']) then
    raise exception 'Your role can''t see invoices.' using errcode = '42501';
  end if;
  select a.id into v_issue
  from private.org_bank_account_in_force(
    p_organisation_id, private.invoice_bank_moment(p_organisation_id, p_issue_date)
  ) a;
  select a.id, a.applies_after into v_now, v_now_from
  from private.org_bank_account_in_force(p_organisation_id, now()) a;
  account_id := v_issue;
  replaced_on := case when v_issue is not null and v_now is distinct from v_issue then v_now_from end;
  return next;
end;
$$;

create function public.invoice_issue_bank(p_organisation_id uuid, p_issue_date date)
returns table (account_id uuid, replaced_on timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.invoice_issue_bank(p_organisation_id, p_issue_date)
$$;

-- ---------------------------------------------------------------------------
-- 8. public.log_audit refuses the solo change's events (U.4's version, migration
--    20261122300000, with the one addition marked "FP.3"). The grants stand.
-- ---------------------------------------------------------------------------

create or replace function public.log_audit(
  p_organisation_id uuid,
  p_action text,
  p_entity text,
  p_entity_id uuid default null,
  p_before jsonb default null,
  p_after jsonb default null,
  p_reason text default null
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_action in (
    'payroll.bank_file_downloaded', 'payroll.supplementary_file_downloaded',
    'payroll.instalment_not_carried', 'payroll.results_saved', 'payroll.run_created',
    'payroll.run_submitted', 'payroll.adjustment_added', 'payroll.adjustment_removed',
    'payroll.anomalies_acknowledged', 'payroll.instalment_carried', 'worker_auth.locked',
    'people.bank_details_single_approver',
    -- Slice 5.10.
    'payroll.rent_declared_set'
  )
  -- Slice U.4: only the self-onboarding functions write these.
  or p_action like 'onboarding.%'
  -- FP.3: only the bank account triggers write these.
  or p_action like 'billing.bank\_account\_solo\_change%'
  or p_action like 'billing.bank\_account\_new\_approver\_hold%' then
    raise exception 'That audit event is written only by the change it records.'
      using errcode = '42501';
  end if;
  return private.log_audit_impl(
    p_organisation_id, p_action, p_entity, p_entity_id, p_before, p_after, p_reason
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Function grants
-- ---------------------------------------------------------------------------

revoke all on function private.solo_bank_cancel_tokens_guard() from public, anon, authenticated;
revoke all on function private.organisation_bank_accounts_solo_insert() from public, anon, authenticated;
revoke all on function private.organisation_bank_accounts_solo_audit() from public, anon, authenticated;
revoke all on function private.memberships_solo_bank_revert() from public, anon, authenticated;
revoke all on function private.company_bank_approver_count(uuid) from public, anon, authenticated;
revoke all on function private.solo_bank_change_blocker(uuid, uuid) from public, anon, authenticated;
revoke all on function private.session_live() from public, anon, authenticated;
revoke all on function private.fresh_password_sign_in(interval) from public, anon, authenticated;
revoke all on function private.solo_recent_recovery(uuid) from public, anon, authenticated;

revoke all on function private.solo_bank_change_status(uuid) from public, anon;
grant execute on function private.solo_bank_change_status(uuid) to authenticated;
revoke all on function public.solo_bank_change_status(uuid) from public, anon;
grant execute on function public.solo_bank_change_status(uuid) to authenticated;

revoke all on function public.confirm_solo_org_bank_account(uuid, uuid) from public, anon;
grant execute on function public.confirm_solo_org_bank_account(uuid, uuid) to authenticated;

revoke all on function private.issue_solo_bank_cancel_token(uuid, uuid, uuid, bytea) from public, anon, authenticated;
grant execute on function private.issue_solo_bank_cancel_token(uuid, uuid, uuid, bytea) to service_role;
revoke all on function public.issue_solo_bank_cancel_token(uuid, uuid, uuid, bytea) from public, anon, authenticated;
grant execute on function public.issue_solo_bank_cancel_token(uuid, uuid, uuid, bytea) to service_role;

revoke all on function private.solo_bank_cancel_token_lookup(uuid) from public, anon, authenticated;
grant execute on function private.solo_bank_cancel_token_lookup(uuid) to service_role;
revoke all on function public.solo_bank_cancel_token_lookup(uuid) from public, anon, authenticated;
grant execute on function public.solo_bank_cancel_token_lookup(uuid) to service_role;

revoke all on function private.company_bank_approver_departures_guard() from public, anon, authenticated;
revoke all on function private.memberships_record_approver_departure() from public, anon, authenticated;
revoke all on function private.memberships_set_approver_since() from public, anon, authenticated;
revoke all on function private.solo_bank_reminders_guard() from public, anon, authenticated;
revoke all on function private.organisation_bank_accounts_live_session() from public, anon, authenticated;

revoke all on function private.company_bank_approver_departures_due(uuid) from public, anon, authenticated;
grant execute on function private.company_bank_approver_departures_due(uuid) to service_role;
revoke all on function public.company_bank_approver_departures_due(uuid) from public, anon, authenticated;
grant execute on function public.company_bank_approver_departures_due(uuid) to service_role;
revoke all on function private.mark_company_bank_approver_departure_notified(uuid) from public, anon, authenticated;
grant execute on function private.mark_company_bank_approver_departure_notified(uuid) to service_role;
revoke all on function public.mark_company_bank_approver_departure_notified(uuid) from public, anon, authenticated;
grant execute on function public.mark_company_bank_approver_departure_notified(uuid) to service_role;

revoke all on function private.solo_bank_reminders_due(uuid) from public, anon, authenticated;
grant execute on function private.solo_bank_reminders_due(uuid) to service_role;
revoke all on function public.solo_bank_reminders_due(uuid) from public, anon, authenticated;
grant execute on function public.solo_bank_reminders_due(uuid) to service_role;
revoke all on function private.mark_solo_bank_reminder_sent(uuid, timestamptz) from public, anon, authenticated;
grant execute on function private.mark_solo_bank_reminder_sent(uuid, timestamptz) to service_role;
revoke all on function public.mark_solo_bank_reminder_sent(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.mark_solo_bank_reminder_sent(uuid, timestamptz) to service_role;

revoke all on function private.solo_reauth_allowed(text) from public, anon, authenticated;
grant execute on function private.solo_reauth_allowed(text) to service_role;
revoke all on function public.solo_reauth_allowed(text) from public, anon, authenticated;
grant execute on function public.solo_reauth_allowed(text) to service_role;

revoke all on function private.cancel_solo_bank_change_by_token(uuid, bytea) from public, anon, authenticated;
grant execute on function private.cancel_solo_bank_change_by_token(uuid, bytea) to service_role;
revoke all on function public.cancel_solo_bank_change_by_token(uuid, bytea) from public, anon, authenticated;
grant execute on function public.cancel_solo_bank_change_by_token(uuid, bytea) to service_role;

revoke all on function private.invoice_issue_bank(uuid, date) from public, anon;
grant execute on function private.invoice_issue_bank(uuid, date) to authenticated;
revoke all on function public.invoice_issue_bank(uuid, date) from public, anon;
grant execute on function public.invoice_issue_bank(uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- 10a. A held change takes effect only once its email went (security review M2, second pass)
-- ---------------------------------------------------------------------------
-- A change on the 7-day hold (solo, or with a new member) is useful to an attacker only if the
-- owner never hears of it. So it is in force, and the apply job activates it, only once the
-- server has marked its email (with the cancel link) as sent, which the trigger allows only
-- while the hold runs. A held change whose email never went stays out of force and can be
-- stopped in the app. As in migration 20261119110000, with the line marked "FP.3".

create or replace function private.org_bank_account_in_force(p_organisation_id uuid, p_at timestamptz)
returns setof public.organisation_bank_accounts
language sql
stable
security definer
set search_path = ''
as $$
  select a.*
  from public.organisation_bank_accounts a
  where a.organisation_id = p_organisation_id
    and a.status in ('approved', 'active', 'retired')
    and a.applies_after <= p_at
    -- FP.3: a held change whose email never went is not in force.
    and not (a.status = 'approved' and (a.solo_change or a.new_approver_hold)
      and a.approved_notified_at is null)
  order by a.applies_after desc
  limit 1
$$;

create or replace function private.apply_due_org_bank_accounts(p_organisation_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r record;
  v_count integer := 0;
begin
  if auth.uid() is not null and (
    p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'finance'])
  ) then
    raise exception 'Only an owner, an admin or finance can apply the company bank account.'
      using errcode = '42501';
  end if;

  for r in
    select a.id, a.organisation_id
    from public.organisation_bank_accounts a
    where a.status = 'approved'
      and a.applies_after <= now()
      -- FP.3: a held change whose email never went stays as it is.
      and not ((a.solo_change or a.new_approver_hold) and a.approved_notified_at is null)
      and (p_organisation_id is null or a.organisation_id = p_organisation_id)
    order by a.applies_after
    for update
  loop
    update public.organisation_bank_accounts a
    set status = 'retired'
    where a.organisation_id = r.organisation_id and a.status = 'active';

    update public.organisation_bank_accounts a
    set status = 'active'
    where a.id = r.id and a.status = 'approved';
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10b. Every password change, on any path (security review H1, second pass)
-- ---------------------------------------------------------------------------
-- Supabase Auth lets a signed-in token change its password straight away (PUT /auth/v1/user),
-- which never reaches the app's /set-password. This records each change of the stored hash,
-- whatever made it, so private.solo_recent_recovery closes the solo path for 14 days after.
-- Insert-only; no grants (server definer functions read it).

create table private.password_changes (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  changed_at timestamptz not null default clock_timestamp()
);

comment on table private.password_changes is
  'FP.3: when each account''s password hash changed, on any path. Insert-only. No grants.';

create index password_changes_user_idx on private.password_changes (user_id, changed_at desc);
alter table private.password_changes enable row level security;
revoke all on table private.password_changes from public, anon, authenticated, service_role;

create function private.password_changes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Password changes are kept as history.' using errcode = 'MLOS8';
end;
$$;

create trigger password_changes_guard
  before update or delete on private.password_changes
  for each row execute function private.password_changes_guard();
create trigger password_changes_no_truncate
  before truncate on private.password_changes
  for each statement execute function private.password_changes_guard();
alter table private.password_changes enable always trigger password_changes_guard;
alter table private.password_changes enable always trigger password_changes_no_truncate;

create function private.auth_users_record_password_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.encrypted_password is distinct from old.encrypted_password then
    insert into private.password_changes (user_id) values (new.id);
  end if;
  return null;
end;
$$;

create trigger auth_users_record_password_change
  after update of encrypted_password on auth.users
  for each row execute function private.auth_users_record_password_change();
-- auth.users belongs to Supabase Auth, so the trigger keeps its normal setting (as
-- on_auth_user_created does); replica mode is for superusers only.

revoke all on function private.password_changes_guard() from public, anon, authenticated;
revoke all on function private.auth_users_record_password_change() from public, anon, authenticated;
