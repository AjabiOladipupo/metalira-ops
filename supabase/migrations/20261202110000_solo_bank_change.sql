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
-- * Fresh sign-in: the session the request is confirmed with started in the last 5 minutes
--   (auth.sessions.created_at for the token's session_id; a refresh keeps it, so only signing in
--   again counts). The app asks for the password again just before confirming.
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
-- * Every guard trigger here is ENABLE ALWAYS, so session_replication_role = replica doesn't skip
--   it.
--
-- Refusals: MLOB1 (the solo path isn't open because someone else can approve, or the requester
-- isn't an owner: the two-person rule applies), MLOS1 (sign in again first), MLOS2 (solo path
-- closed for another reason, message says which), MLOS6 (cancel link not valid, used or
-- expired), MLOS7 (nothing on hold to cancel).

-- ---------------------------------------------------------------------------
-- 1. Column and status rules
-- ---------------------------------------------------------------------------

alter table public.organisation_bank_accounts
  add column solo_change boolean not null default false;

comment on column public.organisation_bank_accounts.solo_change is
  'True when the requester confirmed it alone as the company''s only approver (FP.3): no approved_by, a 7-day hold, a cancel link emailed to the owner. Set only by the trigger.';

alter table public.organisation_bank_accounts
  drop constraint organisation_bank_accounts_status_columns;

alter table public.organisation_bank_accounts
  add constraint organisation_bank_accounts_status_columns check (
    case status
      when 'pending' then
        not single_approver and not solo_change
        and num_nonnulls(approved_by, rejected_by, cancelled_by, decided_at, applies_after,
          activated_at, retired_at, cancelled_at, applied_notified_at) = 0
      when 'approved' then
        not single_approver
        and decided_at is not null
        and num_nonnulls(rejected_by, cancelled_by, activated_at, retired_at, cancelled_at,
          applied_notified_at) = 0
        and (
          (not solo_change and approved_by is not null
            and applies_after = decided_at + interval '72 hours')
          or (solo_change and approved_by is null
            and applies_after = decided_at + interval '7 days')
        )
      when 'rejected' then
        not single_approver and not solo_change
        and rejected_by is not null and decided_at is not null
        and num_nonnulls(approved_by, cancelled_by, applies_after, activated_at, retired_at,
          cancelled_at, applied_notified_at) = 0
      when 'cancelled' then
        not single_approver
        and cancelled_by is not null and cancelled_at is not null
        and num_nonnulls(rejected_by, activated_at, retired_at, applied_notified_at) = 0
        and (approved_by is null or cancelled_at < applies_after)
        and (
          not solo_change
          or (approved_by is null and decided_at is not null
            and applies_after = decided_at + interval '7 days'
            and cancelled_at < applies_after)
        )
      else
        -- active or retired: it took effect, after two people, as the first account, or after
        -- a solo change's 7-day hold.
        decided_at is not null and applies_after is not null
        and activated_at >= applies_after
        and num_nonnulls(rejected_by, cancelled_by, cancelled_at) = 0
        and (
          (not single_approver and not solo_change and approved_by is not null
            and applies_after = decided_at + interval '72 hours')
          or (single_approver and not solo_change and approved_by is null
            and applies_after = decided_at)
          or (solo_change and not single_approver and approved_by is null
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
  constraint solo_bank_cancel_tokens_one_per_owner unique (account_id, user_id),
  constraint solo_bank_cancel_tokens_used_in_time check (used_at is null or used_at < expires_at)
);

comment on table private.solo_bank_cancel_tokens is
  'FP.3: the cancel links emailed for a solo bank account change. Hash only, single-use, expiring at the end of the hold. No grants: only the definer functions in migration 20261202110000 read or write it.';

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
  select m.created_at into v_joined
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

-- True when the caller's session (the token's session_id) started in the last p_window: they
-- signed in again, not just refreshed a token.
create function private.session_started_within(p_window interval)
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
      and s.created_at >= now() - p_window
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
        new.applies_after, new.activated_at, new.retired_at, new.cancelled_at, new.solo_change
      ) is not distinct from (
        old.approved_by, old.rejected_by, old.cancelled_by, old.decided_at, old.decision_note,
        old.applies_after, old.activated_at, old.retired_at, old.cancelled_at, old.solo_change
      )
      and (
        (old.status = 'pending'
          and old.requested_notified_at is null and new.requested_notified_at is not null
          and (new.approved_notified_at, new.applied_notified_at)
            is not distinct from (old.approved_notified_at, old.applied_notified_at))
        or (old.status = 'approved'
          and old.approved_notified_at is null and new.approved_notified_at is not null
          and (new.requested_notified_at, new.applied_notified_at)
            is not distinct from (old.requested_notified_at, old.applied_notified_at))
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
  -- FP.3: only the branches below change it.
  new.solo_change := old.solo_change;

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
            else 'You can''t change the bank account alone right now.'
          end
          using errcode = 'MLOS2';
      end if;
      if not private.session_started_within(interval '5 minutes') then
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
      new.applies_after := new.decided_at + interval '72 hours';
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
    if now() >= old.applies_after then
      raise exception 'The hold has ended, so this account is in use. Raise a new change instead.'
        using errcode = 'MLOB3';
    end if;
    if v_actor is null then
      -- FP.3: the cancel link, used inside private.cancel_solo_bank_change_by_token (it marks the
      -- token used in this transaction, first). Without a used token there is nobody to act.
      select t.user_id into v_token_user
      from private.solo_bank_cancel_tokens t
      where t.account_id = old.id and t.used_at is not null
      order by t.used_at desc
      limit 1;
      if not old.solo_change or v_token_user is null then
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
    if now() >= old.applies_after then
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

-- The guards fire whatever session_replication_role says.
alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_before_insert;
alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_solo_insert;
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
    and a.applies_after > now();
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
    and x.solo_change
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
  on conflict (account_id, user_id) do nothing;
  select t.id into v_id
  from private.solo_bank_cancel_tokens t
  where t.account_id = p_account_id and t.user_id = p_user_id;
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
  select t.token_hash, t.expires_at, t.used_at, a.id, a.status, a.solo_change, a.applies_after,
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
    or t.expires_at <= now() then
    raise exception 'This link can''t be used. It may have been used already or expired.'
      using errcode = 'MLOS6';
  end if;
  select x.status, x.solo_change, x.applies_after into a
  from public.organisation_bank_accounts x
  where x.organisation_id = t.organisation_id and x.id = t.account_id
  for update;
  if a.status is distinct from 'approved' or not a.solo_change or now() >= a.applies_after then
    raise exception 'This change is no longer on hold, so there is nothing to cancel here.'
      using errcode = 'MLOS7';
  end if;

  update private.solo_bank_cancel_tokens x set used_at = now() where x.id = t.id;
  update public.organisation_bank_accounts x
  set status = 'cancelled'
  where x.organisation_id = t.organisation_id and x.id = t.account_id;
  -- Ends every session of that owner (refresh tokens stop working; an access token already
  -- issued lasts until it expires).
  delete from auth.sessions s where s.user_id = t.user_id;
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
  or p_action like 'billing.bank\_account\_solo\_change%' then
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
revoke all on function private.session_started_within(interval) from public, anon, authenticated;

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

revoke all on function private.cancel_solo_bank_change_by_token(uuid, bytea) from public, anon, authenticated;
grant execute on function private.cancel_solo_bank_change_by_token(uuid, bytea) to service_role;
revoke all on function public.cancel_solo_bank_change_by_token(uuid, bytea) from public, anon, authenticated;
grant execute on function public.cancel_solo_bank_change_by_token(uuid, bytea) to service_role;
