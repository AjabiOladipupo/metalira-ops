-- Slice AP.1: the Metalira admin portal's access and its action log (docs/ADMIN_PORTAL.md).
--
-- Platform admins are Metalira's own staff, not members of a customer company. Nothing here is
-- readable by a customer role: the tables live in schema private with no grants, and every read
-- or write goes through a definer that first asks private.platform_admin_role().
--
-- 1. private.platform_admins: one row per time a login held an admin role. A role change closes the
--    row (removed_at, once) and adds a new one, so the history is kept; rows are never deleted.
-- 2. private.platform_admin_requests: owner decision (13 Dec 2026, second-admin confirmation). Once
--    more than one admin is active, adding an admin, changing a role or removing one waits for a
--    second, different admin to confirm; with one admin it applies at once. Bans (AP.3) use it too.
-- 3. private.platform_admin_invites: owner decision (13 Dec 2026, update 2). An admin is added by
--    email, with or without a login: an applied "add" makes an invite, the server emails a link
--    (the token is made and hashed by the server with the secret key; no admin ever holds one),
--    and the person joins at /admin/join after signing in with a password (or choosing one, when
--    the address has no login) and a TOTP code. 7 days, one open invite an address, resend and
--    cancel by an owner, all logged.
-- 4. private.platform_admin_actions: the insert-only platform log of every admin action.
-- 5. An admin counts only at aal2 (a TOTP code checked in this session), on a password session, and
--    while private.session_trusted() holds (9.0: a revoked session counts for nothing).
-- 6. private.bootstrap_platform_admin: the first owner, by the table owner in the SQL editor only.
--
-- The tables carry no organisation_id column on purpose (subject_organisation_id has no foreign
-- key): 9.2's deletion of a company's data leaves the platform log, as private.metalira_sales_ledger
-- (9.4). Each trigger that fires on DELETE carries 9.2's bypass, `NOT private.deleting_company()`.
--
-- Refusal codes MLPA0 to MLPAH (docs/ADMIN_PORTAL.md "Refusals").

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

-- No foreign key to auth.users: an admin's history outlives their login (deleting a login is never
-- blocked by it), and a deleted login can't sign in, so its open row grants nothing.
create table private.platform_admins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  role text not null
    constraint platform_admins_role check (role in ('owner', 'support', 'billing', 'read_only')),
  -- Null only for the first owner, added by private.bootstrap_platform_admin.
  added_by uuid,
  added_at timestamptz not null default now(),
  -- Review L1: only a session started at or after this counts for the role. A role change keeps
  -- the earlier row's value; a bootstrap is now (its sessions are ended); a joiner's is the
  -- accepting session's start.
  since timestamptz not null default now(),
  -- The request a second admin confirmed, when there was one.
  request_id uuid,
  -- The invite the person accepted (an add), when there was one.
  invite_id uuid,
  removed_at timestamptz,
  removed_by uuid,
  removed_reason text
    constraint platform_admins_removed_reason check (removed_reason in ('removed', 'role_changed')),
  constraint platform_admins_removed check (
    (removed_at is null and removed_by is null and removed_reason is null)
    or (removed_at is not null and removed_reason is not null)
  )
);
create unique index platform_admins_active_key on private.platform_admins (user_id)
  where removed_at is null;
revoke all on table private.platform_admins from public, anon, authenticated, service_role;

create table private.platform_admin_requests (
  id uuid primary key default gen_random_uuid(),
  kind text not null
    constraint platform_admin_requests_kind check (kind in ('add', 'change_role', 'remove')),
  -- An add names an email address (there may be no login yet); the others name a login.
  target_user_id uuid,
  target_email text
    constraint platform_admin_requests_email check (
      target_email = lower(btrim(target_email)) and char_length(target_email) between 3 and 320
    ),
  -- The role asked for (add and change_role); null for a removal.
  role text
    constraint platform_admin_requests_role check (role in ('owner', 'support', 'billing', 'read_only')),
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  outcome text
    constraint platform_admin_requests_outcome check (outcome in ('confirmed', 'withdrawn', 'declined', 'lapsed')),
  decided_by uuid,
  decided_at timestamptz,
  constraint platform_admin_requests_target check (
    (kind = 'add' and target_email is not null and target_user_id is null)
    or (kind <> 'add' and target_user_id is not null and target_email is null)
  ),
  constraint platform_admin_requests_role_kind check ((kind = 'remove') = (role is null)),
  constraint platform_admin_requests_decided check (
    (outcome is null and decided_by is null and decided_at is null)
    or (outcome is not null and decided_by is not null and decided_at is not null)
  )
);
create index platform_admin_requests_open_user_idx on private.platform_admin_requests (target_user_id)
  where outcome is null;
create index platform_admin_requests_open_email_idx on private.platform_admin_requests (target_email)
  where outcome is null;
revoke all on table private.platform_admin_requests from public, anon, authenticated, service_role;

create table private.platform_admin_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null
    constraint platform_admin_invites_email check (
      email = lower(btrim(email)) and char_length(email) between 3 and 320
    ),
  role text not null
    constraint platform_admin_invites_role check (role in ('owner', 'support', 'billing', 'read_only')),
  invited_by uuid not null,
  request_id uuid,
  created_at timestamptz not null default now(),
  -- sha256 of the emailed token, set only by the server (secret key); null until issued.
  token_hash text constraint platform_admin_invites_token_key unique
    constraint platform_admin_invites_token check (token_hash ~ '^[0-9a-f]{64}$'),
  -- True while a link is owed (new, or a resend asked for); the server then issues one.
  issue_due boolean not null default true,
  issued_at timestamptz,
  expires_at timestamptz not null default now() + interval '7 days',
  sends integer not null default 0 constraint platform_admin_invites_sends check (sends between 0 and 5),
  accepted_at timestamptz,
  accepted_user_id uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancelled_reason text
    constraint platform_admin_invites_cancelled_reason check (cancelled_reason in ('cancelled', 'expired', 'inviter_left')),
  constraint platform_admin_invites_accepted check ((accepted_at is null) = (accepted_user_id is null)),
  constraint platform_admin_invites_cancelled check (
    (cancelled_at is null and cancelled_by is null and cancelled_reason is null)
    or (cancelled_at is not null and cancelled_by is not null and cancelled_reason is not null)
  ),
  constraint platform_admin_invites_one_end check (accepted_at is null or cancelled_at is null)
);
create unique index platform_admin_invites_open_key on private.platform_admin_invites (email)
  where accepted_at is null and cancelled_at is null;
revoke all on table private.platform_admin_invites from public, anon, authenticated, service_role;

create table private.platform_admin_actions (
  id bigint generated always as identity primary key,
  -- Null only for the bootstrap (run in the SQL editor, no signed-in user).
  actor_user_id uuid,
  action text not null
    constraint platform_admin_actions_action check (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  -- The customer company an action was about (AP.2 onwards); no foreign key, kept after 9.2.
  subject_organisation_id uuid,
  target_user_id uuid,
  target text constraint platform_admin_actions_target check (char_length(target) <= 320),
  before jsonb,
  after jsonb,
  reason text constraint platform_admin_actions_reason check (char_length(reason) <= 500),
  created_at timestamptz not null default now()
);
create index platform_admin_actions_org_idx on private.platform_admin_actions (subject_organisation_id, id desc)
  where subject_organisation_id is not null;
revoke all on table private.platform_admin_actions from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. Guards: history is kept
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_kept()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is kept as history: rows are never removed.', tg_table_name
    using errcode = 'MLPAE';
end;
$$;

revoke all on function private.platform_admin_kept() from public, anon, authenticated;

-- The log: nothing is ever changed.
create function private.platform_admin_actions_insert_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The platform log is insert-only.' using errcode = 'MLPAD';
end;
$$;

revoke all on function private.platform_admin_actions_insert_only() from public, anon, authenticated;

-- An admin row changes once: closed, with who and why. Nothing else on it ever changes.
create function private.platform_admins_close_once()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.removed_at is not null
    or new.removed_at is null
    or new.id is distinct from old.id
    or new.user_id is distinct from old.user_id
    or new.role is distinct from old.role
    or new.added_by is distinct from old.added_by
    or new.added_at is distinct from old.added_at
    or new.since is distinct from old.since
    or new.request_id is distinct from old.request_id
    or new.invite_id is distinct from old.invite_id then
    raise exception 'An admin row is only ever closed, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

revoke all on function private.platform_admins_close_once() from public, anon, authenticated;

-- A request is decided once; what was asked never changes.
create function private.platform_admin_requests_decide_once()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.outcome is not null
    or new.outcome is null
    or new.id is distinct from old.id
    or new.kind is distinct from old.kind
    or new.target_user_id is distinct from old.target_user_id
    or new.target_email is distinct from old.target_email
    or new.role is distinct from old.role
    or new.requested_by is distinct from old.requested_by
    or new.requested_at is distinct from old.requested_at then
    raise exception 'A request is only ever decided, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

revoke all on function private.platform_admin_requests_decide_once() from public, anon, authenticated;

-- An invite: what was asked never changes; once accepted or cancelled nothing changes; while open
-- only the link (token, issue, expiry, send count up) changes, or it ends.
create function private.platform_admin_invites_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.accepted_at is not null or old.cancelled_at is not null
    or new.id is distinct from old.id
    or new.email is distinct from old.email
    or new.role is distinct from old.role
    or new.invited_by is distinct from old.invited_by
    or new.request_id is distinct from old.request_id
    or new.created_at is distinct from old.created_at
    or new.sends < old.sends then
    raise exception 'An invite is only ever re-sent or ended, once.' using errcode = 'MLPAE';
  end if;
  return new;
end;
$$;

revoke all on function private.platform_admin_invites_guard() from public, anon, authenticated;

create trigger platform_admins_update_guard before update on private.platform_admins
  for each row execute function private.platform_admins_close_once();
create trigger platform_admins_delete_guard before delete on private.platform_admins
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_admins_no_truncate before truncate on private.platform_admins
  for each statement execute function private.append_only_no_truncate();

create trigger platform_admin_requests_update_guard before update on private.platform_admin_requests
  for each row execute function private.platform_admin_requests_decide_once();
create trigger platform_admin_requests_delete_guard before delete on private.platform_admin_requests
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_admin_requests_no_truncate before truncate on private.platform_admin_requests
  for each statement execute function private.append_only_no_truncate();

create trigger platform_admin_invites_update_guard before update on private.platform_admin_invites
  for each row execute function private.platform_admin_invites_guard();
create trigger platform_admin_invites_delete_guard before delete on private.platform_admin_invites
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_kept();
create trigger platform_admin_invites_no_truncate before truncate on private.platform_admin_invites
  for each statement execute function private.append_only_no_truncate();

create trigger platform_admin_actions_update_guard before update on private.platform_admin_actions
  for each row execute function private.platform_admin_actions_insert_only();
create trigger platform_admin_actions_delete_guard before delete on private.platform_admin_actions
  for each row
  when (not private.deleting_company())
  execute function private.platform_admin_actions_insert_only();
create trigger platform_admin_actions_no_truncate before truncate on private.platform_admin_actions
  for each statement execute function private.append_only_no_truncate();

alter table private.platform_admins enable always trigger platform_admins_update_guard;
alter table private.platform_admins enable always trigger platform_admins_delete_guard;
alter table private.platform_admins enable always trigger platform_admins_no_truncate;
alter table private.platform_admin_requests enable always trigger platform_admin_requests_update_guard;
alter table private.platform_admin_requests enable always trigger platform_admin_requests_delete_guard;
alter table private.platform_admin_requests enable always trigger platform_admin_requests_no_truncate;
alter table private.platform_admin_invites enable always trigger platform_admin_invites_update_guard;
alter table private.platform_admin_invites enable always trigger platform_admin_invites_delete_guard;
alter table private.platform_admin_invites enable always trigger platform_admin_invites_no_truncate;
alter table private.platform_admin_actions enable always trigger platform_admin_actions_update_guard;
alter table private.platform_admin_actions enable always trigger platform_admin_actions_delete_guard;
alter table private.platform_admin_actions enable always trigger platform_admin_actions_no_truncate;

-- ---------------------------------------------------------------------------------------------
-- 3. Who is an admin, and what each role may do
-- ---------------------------------------------------------------------------------------------

-- When the access token's session started (auth.sessions.created_at), or null.
create function private.platform_admin_session_started()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select s.created_at
  from auth.sessions s
  where coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and s.id = (auth.jwt() ->> 'session_id')::uuid
    and s.user_id = auth.uid()
$$;

revoke all on function private.platform_admin_session_started() from public, anon, authenticated;

-- The caller's active admin role, with no check of how they signed in. Used by platform_admin_me
-- (so the sign-in page can tell "not an admin" from "needs a code") and by the strict check below.
create function private.platform_admin_role_unchecked()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select a.role
  from private.platform_admins a
  where auth.uid() is not null and a.user_id = auth.uid() and a.removed_at is null
    and private.session_trusted()
    -- Review L1: a session from before the person became an admin never counts (it can't set
    -- up a code or open the portal); they sign in again.
    and coalesce(private.platform_admin_session_started(), '-infinity'::timestamptz) >= a.since
$$;

revoke all on function private.platform_admin_role_unchecked() from public, anon, authenticated;

-- True when the access token is a password sign-in with a TOTP code checked in this session:
-- aal2, and a 'password' method in amr (an email-link session never opens the portal).
create function private.platform_admin_session_ok()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    and coalesce(jsonb_typeof(auth.jwt() -> 'amr'), '') = 'array'
    and exists (
      select 1 from jsonb_array_elements(auth.jwt() -> 'amr') e where e ->> 'method' = 'password'
    )
$$;

revoke all on function private.platform_admin_session_ok() from public, anon, authenticated;

-- The caller's admin role when they count as an admin right now (active row, trusted session,
-- password plus TOTP at aal2), else null.
create function private.platform_admin_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.platform_admin_session_ok() then private.platform_admin_role_unchecked() end
$$;

revoke all on function private.platform_admin_role() from public, anon, authenticated;

-- What each role may do (the same table as src/lib/admin/roles.ts, pinned by a test). Owners can
-- do everything support and billing can (owner decision, 13 Dec 2026, update 2):
--   read           every admin (the portal's pages, the admin list, the log)
--   confirm        every admin (confirm or decline another admin's request)
--   manage_admins  owner
--   support        owner, support (AP.3 notes and AP.5's support desk)
--   billing        owner, billing (AP.3: plans, discounts, credit notes)
--   extend         owner, support, billing (AP.3: extend a trial or subscription)
--   suspend        owner (AP.3: suspend, and ban through a second admin)
create function private.platform_admin_role_can(p_role text, p_capability text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case p_capability
    when 'read' then p_role in ('owner', 'support', 'billing', 'read_only')
    when 'confirm' then p_role in ('owner', 'support', 'billing', 'read_only')
    when 'manage_admins' then p_role = 'owner'
    when 'support' then p_role in ('owner', 'support')
    when 'billing' then p_role in ('owner', 'billing')
    when 'extend' then p_role in ('owner', 'support', 'billing')
    when 'suspend' then p_role = 'owner'
    else false
  end
$$;

revoke all on function private.platform_admin_role_can(text, text) from public, anon, authenticated;

create function private.platform_admin_has(p_capability text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.platform_admin_role_can(private.platform_admin_role(), p_capability), false)
$$;

revoke all on function private.platform_admin_has(text) from public, anon, authenticated;

create function private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.platform_admin_role() is not null
$$;

revoke all on function private.is_platform_admin() from public, anon, authenticated;

-- Refuses through Lira (Lira is never involved in the portal).
create function private.platform_admin_no_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira is never used in the admin portal.' using errcode = 'MLPA0';
  end if;
end;
$$;

revoke all on function private.platform_admin_no_lira() from public, anon, authenticated;

-- Refuses unless the caller is an admin with the capability now. Returns the caller's id.
create function private.platform_admin_assert(p_capability text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_no_lira();
  if not private.platform_admin_has(p_capability) then
    raise exception 'Not allowed.' using errcode = 'MLPA1';
  end if;
  return auth.uid();
end;
$$;

revoke all on function private.platform_admin_assert(text) from public, anon, authenticated;

-- AP.3 onwards: an admin never acts on a customer company they belong to (any membership).
create function private.platform_admin_assert_outside(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is null or auth.uid() is null or exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = auth.uid()
  ) then
    raise exception 'You belong to this company, so another admin must do this.'
      using errcode = 'MLPAC';
  end if;
end;
$$;

revoke all on function private.platform_admin_assert_outside(uuid) from public, anon, authenticated;

create function private.platform_admin_log(
  p_action text,
  p_target_user_id uuid,
  p_target text,
  p_before jsonb,
  p_after jsonb,
  p_reason text default null,
  p_organisation_id uuid default null
)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into private.platform_admin_actions (
    actor_user_id, action, subject_organisation_id, target_user_id, target, before, after, reason
  ) values (
    auth.uid(), p_action, p_organisation_id, p_target_user_id, p_target, p_before, p_after, p_reason
  )
$$;

revoke all on function private.platform_admin_log(text, uuid, text, jsonb, jsonb, text, uuid)
  from public, anon, authenticated;

create function private.platform_admin_email(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select lower(u.email::text) from auth.users u where u.id = p_user_id
$$;

revoke all on function private.platform_admin_email(uuid) from public, anon, authenticated;

-- The login with this address (any case), or null.
create function private.platform_admin_login_of(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select u.id from auth.users u where lower(u.email::text) = lower(btrim(p_email))
  order by u.created_at limit 1
$$;

revoke all on function private.platform_admin_login_of(text) from public, anon, authenticated;

create function private.platform_admin_is_worker_login(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
    where u.id = p_user_id and coalesce(u.raw_app_meta_data ->> 'login', '') = 'worker'
  )
$$;

revoke all on function private.platform_admin_is_worker_login(uuid) from public, anon, authenticated;

-- A normalised address, or MLPA2.
create function private.platform_admin_clean_email(p_email text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := lower(btrim(coalesce(p_email, '')));
begin
  if char_length(v) not between 3 and 320 or v !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Give a valid email address.' using errcode = 'MLPA2';
  end if;
  return v;
end;
$$;

revoke all on function private.platform_admin_clean_email(text) from public, anon, authenticated;

-- An invite can still be accepted: open (neither accepted nor cancelled) and not past its expiry.
create function private.platform_admin_invite_live(p_invite private.platform_admin_invites)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_invite.accepted_at is null and p_invite.cancelled_at is null and p_invite.expires_at > now()
    -- Review L2: 14 days from the invite at most, whatever the resends.
    and p_invite.created_at > now() - interval '14 days'
$$;

revoke all on function private.platform_admin_invite_live(private.platform_admin_invites)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Reads
-- ---------------------------------------------------------------------------------------------

-- The caller's admin role whatever the session's level (null when not an admin), so the sign-in
-- page can send an admin to the code step. Writes nothing and reveals only the caller's own role.
create function private.platform_admin_me()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select private.platform_admin_role_unchecked()
$$;

revoke all on function private.platform_admin_me() from public, anon;
grant execute on function private.platform_admin_me() to authenticated;

-- The active admins (admins are Metalira staff: their emails are shown to each other).
create function private.platform_admins_list()
returns table (
  user_id uuid,
  email text,
  full_name text,
  role text,
  added_at timestamptz,
  added_by_email text,
  is_me boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
    select a.user_id, lower(u.email::text), nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      a.role, a.added_at, private.platform_admin_email(a.added_by), a.user_id = auth.uid()
    from private.platform_admins a
    left join auth.users u on u.id = a.user_id
    where a.removed_at is null
    order by case a.role when 'owner' then 0 when 'billing' then 1 when 'support' then 2 else 3 end,
      lower(u.email::text);
end;
$$;

revoke all on function private.platform_admins_list() from public, anon;
grant execute on function private.platform_admins_list() to authenticated;

-- Invites not yet accepted or cancelled (expired ones too, marked), never the token.
create function private.platform_admin_invites_list()
returns table (
  id uuid,
  email text,
  role text,
  invited_by_email text,
  created_at timestamptz,
  issued_at timestamptz,
  expires_at timestamptz,
  sends integer,
  issue_due boolean,
  live boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
    select i.id, i.email, i.role, private.platform_admin_email(i.invited_by), i.created_at,
      i.issued_at, i.expires_at, i.sends, i.issue_due, private.platform_admin_invite_live(i)
    from private.platform_admin_invites i
    where i.accepted_at is null and i.cancelled_at is null
    order by i.created_at;
end;
$$;

revoke all on function private.platform_admin_invites_list() from public, anon;
grant execute on function private.platform_admin_invites_list() to authenticated;

-- How far a role reaches, for "a move down": owner 3, billing and support 2, read only 1. Billing
-- and support are siblings, so a move between them is not down.
create function private.platform_admin_rank(p_role text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_role when 'owner' then 3 when 'billing' then 2 when 'support' then 2
    when 'read_only' then 1 else 0 end
$$;

revoke all on function private.platform_admin_rank(text) from public, anon, authenticated;

-- May the caller confirm this request? Never the person who asked. The admin a request is about
-- may confirm only their own removal or their own move down (never an add, a move up or a move
-- sideways for themselves): with two admins, the other one is the only possible second person.
create function private.platform_admin_may_confirm(p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select private.platform_admin_has('confirm')
      and r.requested_by <> auth.uid()
      and (
        r.target_user_id is distinct from auth.uid()
        or r.kind = 'remove'
        or (r.kind = 'change_role' and exists (
          select 1 from private.platform_admins a
          where a.user_id = auth.uid() and a.removed_at is null
            and private.platform_admin_rank(r.role) < private.platform_admin_rank(a.role)
        ))
      )
      -- An add for the caller's own address is the caller's own move up.
      and (r.target_email is null or r.target_email is distinct from private.platform_admin_email(auth.uid()))
    from private.platform_admin_requests r
    where r.id = p_request_id
  ), false)
$$;

revoke all on function private.platform_admin_may_confirm(uuid) from public, anon, authenticated;

-- Requests still waiting for a second admin (7 days at most; older ones lapse).
create function private.platform_admin_requests_list()
returns table (
  id uuid,
  kind text,
  target_user_id uuid,
  target_email text,
  role text,
  role_now text,
  requested_by_email text,
  requested_at timestamptz,
  expires_at timestamptz,
  mine boolean,
  can_confirm boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
    select r.id, r.kind, r.target_user_id,
      coalesce(r.target_email, private.platform_admin_email(r.target_user_id)), r.role,
      (select a.role from private.platform_admins a
        where a.user_id = r.target_user_id and a.removed_at is null),
      private.platform_admin_email(r.requested_by), r.requested_at,
      r.requested_at + interval '7 days',
      r.requested_by = auth.uid(),
      private.platform_admin_may_confirm(r.id)
    from private.platform_admin_requests r
    where r.outcome is null and r.requested_at > now() - interval '7 days'
    order by r.requested_at;
end;
$$;

revoke all on function private.platform_admin_requests_list() from public, anon;
grant execute on function private.platform_admin_requests_list() to authenticated;

-- The platform log, newest first, paged by id.
create function private.platform_admin_actions_list(p_limit integer default 50, p_before bigint default null)
returns table (
  id bigint,
  actor_user_id uuid,
  actor_email text,
  action text,
  subject_organisation_id uuid,
  target_user_id uuid,
  target text,
  before jsonb,
  after jsonb,
  reason text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return query
    select l.id, l.actor_user_id, private.platform_admin_email(l.actor_user_id), l.action,
      l.subject_organisation_id, l.target_user_id, l.target, l.before, l.after, l.reason, l.created_at
    from private.platform_admin_actions l
    where p_before is null or l.id < p_before
    order by l.id desc
    limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;

revoke all on function private.platform_admin_actions_list(integer, bigint) from public, anon;
grant execute on function private.platform_admin_actions_list(integer, bigint) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Changes to the admin team
-- ---------------------------------------------------------------------------------------------

create function private.platform_admin_active_count(p_role text default null)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  -- Review L4: a row whose login was deleted counts for nothing.
  select count(*)::integer from private.platform_admins a
  join auth.users u on u.id = a.user_id
  where a.removed_at is null and (p_role is null or a.role = p_role)
$$;

revoke all on function private.platform_admin_active_count(text) from public, anon, authenticated;

-- Every check a change must pass, at the request and again at the confirmation. Raises the
-- refusal; returns the target's current role (null for an add). The caller holds the team lock.
create function private.platform_admin_change_check(
  p_kind text,
  p_target uuid,
  p_email text,
  p_role text,
  p_requester uuid,
  p_request_id uuid default null
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_current text;
  v_login uuid;
begin
  if p_kind = 'add' then
    if p_email = private.platform_admin_email(p_requester) then
      raise exception 'Another admin must change your own access.' using errcode = 'MLPA4';
    end if;
    v_login := private.platform_admin_login_of(p_email);
    if v_login is not null and exists (
      select 1 from private.platform_admins a where a.user_id = v_login and a.removed_at is null
    ) then
      raise exception 'That login is already an admin.' using errcode = 'MLPA3';
    end if;
    if v_login is not null and private.platform_admin_is_worker_login(v_login) then
      raise exception 'That address is a worker app login and can''t be an admin.' using errcode = 'MLPA2';
    end if;
    if exists (
      select 1 from private.platform_admin_invites i
      where i.email = p_email and private.platform_admin_invite_live(i)
    ) or exists (
      select 1 from private.platform_admin_requests r
      where r.target_email = p_email and r.outcome is null
        and r.requested_at > now() - interval '7 days'
        and r.id is distinct from p_request_id
    ) then
      raise exception 'An invite or a change for this address is already waiting.' using errcode = 'MLPA8';
    end if;
    return null;
  end if;

  if p_target = p_requester then
    raise exception 'Another admin must change your own access.' using errcode = 'MLPA4';
  end if;
  select a.role into v_current
  from private.platform_admins a where a.user_id = p_target and a.removed_at is null;
  if v_current is null then
    raise exception 'That login is not an admin.' using errcode = 'MLPA6';
  end if;
  if p_kind = 'change_role' and v_current = p_role then
    raise exception 'That admin already has this role.' using errcode = 'MLPA7';
  end if;
  if exists (
    select 1 from private.platform_admin_requests r
    where r.target_user_id = p_target and r.outcome is null
      and r.requested_at > now() - interval '7 days'
      and r.id is distinct from p_request_id
  ) then
    raise exception 'A change for this admin is already waiting.' using errcode = 'MLPA8';
  end if;
  -- The last owner stays an owner.
  if v_current = 'owner' and (p_kind = 'remove' or p_role <> 'owner')
    and private.platform_admin_active_count('owner') <= 1 then
    raise exception 'The last owner can''t be removed or given another role.' using errcode = 'MLPA5';
  end if;
  return v_current;
end;
$$;

revoke all on function private.platform_admin_change_check(text, uuid, text, text, uuid, uuid)
  from public, anon, authenticated;

-- Review L2: closes the open invites and waiting requests an admin made, when they are removed or
-- stop being an owner. The caller holds the team lock.
create function private.platform_admin_close_left_behind(p_admin uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_by uuid := coalesce(auth.uid(), p_admin);
  v_count integer;
begin
  update private.platform_admin_invites i
  set cancelled_at = now(), cancelled_by = v_by, cancelled_reason = 'inviter_left', issue_due = false
  where i.invited_by = p_admin and i.accepted_at is null and i.cancelled_at is null;
  get diagnostics v_count = row_count;
  update private.platform_admin_requests r
  set outcome = 'lapsed', decided_by = v_by, decided_at = now()
  where r.requested_by = p_admin and r.outcome is null;
  if v_count > 0 or found then
    perform private.platform_admin_log(
      'admin_invite.closed_with_inviter', p_admin, private.platform_admin_email(p_admin), null,
      jsonb_build_object('invites', v_count), 'their invites and waiting requests were closed'
    );
  end if;
end;
$$;

revoke all on function private.platform_admin_close_left_behind(uuid) from public, anon, authenticated;

-- Applies a change already checked. The caller holds the team lock. An add makes an invite (an
-- expired open invite for the address is closed first); returns the invite's id for an add.
create function private.platform_admin_change_apply(
  p_kind text,
  p_target uuid,
  p_email text,
  p_role text,
  p_requester uuid,
  p_request_id uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_current text;
  v_invite uuid;
  v_since timestamptz;
  v_how text := case when p_request_id is null then 'applied at once: the only admin'
    else 'confirmed by a second admin' end;
begin
  if p_kind = 'add' then
    update private.platform_admin_invites i
    set cancelled_at = now(), cancelled_by = coalesce(auth.uid(), p_requester), cancelled_reason = 'expired'
    where i.email = p_email and i.accepted_at is null and i.cancelled_at is null
      and not private.platform_admin_invite_live(i);
    insert into private.platform_admin_invites (email, role, invited_by, request_id)
    values (p_email, p_role, p_requester, p_request_id)
    returning id into v_invite;
    perform private.platform_admin_log(
      'admin.invited', private.platform_admin_login_of(p_email), p_email, null,
      jsonb_build_object('role', p_role, 'invite_id', v_invite), v_how
    );
    return v_invite;
  end if;

  select a.role, a.since into v_current, v_since
  from private.platform_admins a where a.user_id = p_target and a.removed_at is null;
  update private.platform_admins a
  set removed_at = now(), removed_by = auth.uid(),
    removed_reason = case p_kind when 'remove' then 'removed' else 'role_changed' end
  where a.user_id = p_target and a.removed_at is null;
  if p_kind = 'change_role' then
    insert into private.platform_admins (user_id, role, added_by, request_id, since)
    values (p_target, p_role, p_requester, p_request_id, v_since);
  end if;
  -- Review L2: an owner who goes (or stops being an owner) leaves nothing waiting in their name.
  if v_current = 'owner' and (p_kind = 'remove' or p_role <> 'owner') then
    perform private.platform_admin_close_left_behind(p_target);
  end if;
  perform private.platform_admin_log(
    case p_kind when 'remove' then 'admin.removed' else 'admin.role_changed' end,
    p_target,
    private.platform_admin_email(p_target),
    jsonb_build_object('role', v_current),
    case when p_kind = 'remove' then null else jsonb_build_object('role', p_role) end,
    v_how
  );
  return null;
end;
$$;

revoke all on function private.platform_admin_change_apply(text, uuid, text, text, uuid, uuid)
  from public, anon, authenticated;

-- Asks for a change (owners only). With one active admin it applies at once; otherwise it waits
-- for a second, different admin (owner decision, 13 Dec 2026). Returns {status, request_id,
-- invite_id}.
create function private.platform_admin_request(p_kind text, p_target uuid, p_email text, p_role text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('manage_admins');
  v_current text;
  v_request uuid;
  v_invite uuid;
begin
  if (p_kind = 'remove') <> (p_role is null)
    or (p_role is not null and p_role not in ('owner', 'support', 'billing', 'read_only')) then
    raise exception 'Choose a role: owner, support, billing or read only.' using errcode = 'MLPA7';
  end if;
  -- One change to the team at a time, so the last-owner and one-admin checks hold.
  perform pg_advisory_xact_lock(hashtextextended('platform_admins', 0));
  -- Review L6: at most 10 new invites an owner in 24 hours (waiting adds and applied ones).
  if p_kind = 'add' and (
    (select count(*) from private.platform_admin_requests r
      where r.kind = 'add' and r.requested_by = v_me and r.requested_at > now() - interval '24 hours')
    + (select count(*) from private.platform_admin_invites i
      where i.request_id is null and i.invited_by = v_me and i.created_at > now() - interval '24 hours')
  ) >= 10 then
    raise exception 'You added 10 admins in the last 24 hours. Try again tomorrow.' using errcode = 'MLPAH';
  end if;
  v_current := private.platform_admin_change_check(p_kind, p_target, p_email, p_role, v_me);

  if private.platform_admin_active_count() <= 1 then
    v_invite := private.platform_admin_change_apply(p_kind, p_target, p_email, p_role, v_me, null);
    return jsonb_build_object('status', 'applied', 'request_id', null, 'invite_id', v_invite);
  end if;

  insert into private.platform_admin_requests (kind, target_user_id, target_email, role, requested_by)
  values (p_kind, p_target, p_email, p_role, v_me)
  returning id into v_request;
  perform private.platform_admin_log(
    'admin_request.raised', p_target, coalesce(p_email, private.platform_admin_email(p_target)),
    case when v_current is null then null else jsonb_build_object('role', v_current) end,
    jsonb_build_object('kind', p_kind, 'role', p_role, 'request_id', v_request),
    null
  );
  return jsonb_build_object('status', 'pending', 'request_id', v_request, 'invite_id', null);
end;
$$;

revoke all on function private.platform_admin_request(text, uuid, text, text) from public, anon, authenticated;

create function private.platform_admin_open_request(p_request_id uuid)
returns private.platform_admin_requests
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row private.platform_admin_requests;
begin
  select * into v_row from private.platform_admin_requests r where r.id = p_request_id for update;
  if v_row.id is null or v_row.outcome is not null
    or v_row.requested_at <= now() - interval '7 days' then
    raise exception 'That request is no longer waiting.' using errcode = 'MLPA9';
  end if;
  return v_row;
end;
$$;

revoke all on function private.platform_admin_open_request(uuid) from public, anon, authenticated;

-- A second, different admin confirms: every check runs again, then the change applies. Returns
-- {invite_id} (set for an add, so the server can email the link).
create function private.platform_admin_confirm(p_request_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('confirm');
  v_row private.platform_admin_requests;
  v_invite uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('platform_admins', 0));
  v_row := private.platform_admin_open_request(p_request_id);
  if not private.platform_admin_may_confirm(p_request_id) then
    raise exception 'A second, different admin must confirm this.' using errcode = 'MLPAA';
  end if;
  -- The person who asked must still be an owner.
  if not exists (
    select 1 from private.platform_admins a
    where a.user_id = v_row.requested_by and a.removed_at is null and a.role = 'owner'
  ) then
    raise exception 'That request is no longer waiting.' using errcode = 'MLPA9';
  end if;
  perform private.platform_admin_change_check(
    v_row.kind, v_row.target_user_id, v_row.target_email, v_row.role, v_row.requested_by, v_row.id
  );
  update private.platform_admin_requests r
  set outcome = 'confirmed', decided_by = v_me, decided_at = now()
  where r.id = p_request_id;
  v_invite := private.platform_admin_change_apply(
    v_row.kind, v_row.target_user_id, v_row.target_email, v_row.role, v_row.requested_by, v_row.id
  );
  return jsonb_build_object('invite_id', v_invite, 'kind', v_row.kind, 'target_user_id', v_row.target_user_id);
end;
$$;

revoke all on function private.platform_admin_confirm(uuid) from public, anon, authenticated;

-- The person who asked withdraws it, or any other admin declines it.
create function private.platform_admin_cancel(p_request_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('confirm');
  v_row private.platform_admin_requests;
  v_outcome text;
begin
  perform pg_advisory_xact_lock(hashtextextended('platform_admins', 0));
  v_row := private.platform_admin_open_request(p_request_id);
  v_outcome := case when v_row.requested_by = v_me then 'withdrawn' else 'declined' end;
  update private.platform_admin_requests r
  set outcome = v_outcome, decided_by = v_me, decided_at = now()
  where r.id = p_request_id;
  perform private.platform_admin_log(
    'admin_request.' || v_outcome, v_row.target_user_id,
    coalesce(v_row.target_email, private.platform_admin_email(v_row.target_user_id)),
    jsonb_build_object('kind', v_row.kind, 'role', v_row.role, 'request_id', v_row.id), null, null
  );
end;
$$;

revoke all on function private.platform_admin_cancel(uuid) from public, anon, authenticated;

create function private.platform_admin_add(p_email text, p_role text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('manage_admins');
  if p_role is null then
    raise exception 'Choose a role: owner, support, billing or read only.' using errcode = 'MLPA7';
  end if;
  return private.platform_admin_request('add', null, private.platform_admin_clean_email(p_email), p_role);
end;
$$;

create function private.platform_admin_change_role(p_user_id uuid, p_role text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('manage_admins');
  if p_role is null or p_user_id is null then
    raise exception 'Choose a role: owner, support, billing or read only.' using errcode = 'MLPA7';
  end if;
  return private.platform_admin_request('change_role', p_user_id, null, p_role);
end;
$$;

create function private.platform_admin_remove(p_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('manage_admins');
  if p_user_id is null then
    raise exception 'That login is not an admin.' using errcode = 'MLPA6';
  end if;
  return private.platform_admin_request('remove', p_user_id, null, null);
end;
$$;

-- Asks for a new link (owners only): the old link stops at once and the server issues a new one.
-- Only while the invite is live (an expired invite needs a new add, with its confirmation), and at
-- most 5 links an invite.
create function private.platform_admin_invite_resend(p_invite_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('manage_admins');
  v_row private.platform_admin_invites;
begin
  select * into v_row from private.platform_admin_invites i where i.id = p_invite_id for update;
  if v_row.id is null or not private.platform_admin_invite_live(v_row) then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;
  if v_row.sends >= 5 then
    raise exception 'This invite was sent 5 times. Cancel it and add the person again.'
      using errcode = 'MLPAG';
  end if;
  update private.platform_admin_invites i
  set token_hash = null, issue_due = true
  where i.id = p_invite_id;
  perform private.platform_admin_log(
    'admin_invite.resend_asked', private.platform_admin_login_of(v_row.email), v_row.email, null,
    jsonb_build_object('invite_id', v_row.id), null
  );
end;
$$;

-- Cancels an open invite (owners only; taking access away needs no second admin).
create function private.platform_admin_invite_cancel(p_invite_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.platform_admin_assert('manage_admins');
  v_row private.platform_admin_invites;
begin
  select * into v_row from private.platform_admin_invites i where i.id = p_invite_id for update;
  if v_row.id is null or v_row.accepted_at is not null or v_row.cancelled_at is not null then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;
  update private.platform_admin_invites i
  set cancelled_at = now(), cancelled_by = v_me, cancelled_reason = 'cancelled', issue_due = false
  where i.id = p_invite_id;
  perform private.platform_admin_log(
    'admin_invite.cancelled', private.platform_admin_login_of(v_row.email), v_row.email,
    jsonb_build_object('role', v_row.role, 'invite_id', v_row.id), null, null
  );
end;
$$;

-- Recorded once a session reaches the portal (after the code step), for the log.
create function private.platform_admin_record_sign_in()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  perform private.platform_admin_log(
    'session.started', auth.uid(), private.platform_admin_email(auth.uid()), null, null, null
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Joining by invite
-- ---------------------------------------------------------------------------------------------

-- Server only (secret key): sets the link's token hash on an invite that owes one, and starts its
-- 7 days. The token itself never reaches the database. Returns the address and role to email.
create function private.platform_admin_invite_issue(p_invite_id uuid, p_token_hash text)
returns table (email text, role text, expires_at timestamptz, login_user_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row private.platform_admin_invites;
  v_expires timestamptz;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'give a token hash' using errcode = '22023';
  end if;
  select * into v_row from private.platform_admin_invites i where i.id = p_invite_id for update;
  if v_row.id is null or not private.platform_admin_invite_live(v_row) or not v_row.issue_due
    or v_row.sends >= 5 then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;
  -- Review L2: 7 days from this link, never past 14 days from the invite.
  v_expires := least(now() + interval '7 days', v_row.created_at + interval '14 days');
  update private.platform_admin_invites i
  set token_hash = p_token_hash, issue_due = false, issued_at = now(),
    expires_at = v_expires, sends = i.sends + 1
  where i.id = p_invite_id;
  insert into private.platform_admin_actions (actor_user_id, action, target_user_id, target, after)
  values (null, 'admin_invite.sent', private.platform_admin_login_of(v_row.email), v_row.email,
    jsonb_build_object('invite_id', v_row.id, 'send', v_row.sends + 1));
  -- The login behind the address only for a real re-add (it held an admin role before and
  -- doesn't now): the server removes its old authenticator factors so the person sets up a fresh
  -- code (review L3). Any other login's factors are never touched (re-review L1).
  return query select v_row.email, v_row.role, v_expires,
    (select l.id from (select private.platform_admin_login_of(v_row.email) as id) l
      where l.id is not null
        and exists (
          select 1 from private.platform_admins a where a.user_id = l.id and a.removed_at is not null
        )
        and not exists (
          select 1 from private.platform_admins a where a.user_id = l.id and a.removed_at is null
        ));
end;
$$;

revoke all on function private.platform_admin_invite_issue(uuid, text) from public, anon, authenticated;
grant execute on function private.platform_admin_invite_issue(uuid, text) to service_role;

-- Server only (secret key): what a live invite's link opens, for the join page. Empty when the
-- link is unknown, used, cancelled or expired.
create function private.platform_admin_invite_lookup(p_token_hash text)
returns table (email text, role text, has_login boolean, worker_login boolean, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select i.email, i.role,
    private.platform_admin_login_of(i.email) is not null,
    coalesce(private.platform_admin_is_worker_login(private.platform_admin_login_of(i.email)), false),
    i.expires_at
  from private.platform_admin_invites i
  where p_token_hash ~ '^[0-9a-f]{64}$' and i.token_hash = p_token_hash
    and private.platform_admin_invite_live(i)
$$;

revoke all on function private.platform_admin_invite_lookup(text) from public, anon, authenticated;
grant execute on function private.platform_admin_invite_lookup(text) to service_role;

-- The invited person accepts, signed in as the invited address with a password and a TOTP code
-- (aal2). One generic refusal (MLPAF) for every reason the link can't be used.
create function private.platform_admin_invite_accept(p_token_hash text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row private.platform_admin_invites;
  v_me uuid := auth.uid();
begin
  perform private.platform_admin_no_lira();
  perform pg_advisory_xact_lock(hashtextextended('platform_admins', 0));
  select * into v_row from private.platform_admin_invites i
  where p_token_hash ~ '^[0-9a-f]{64}$' and i.token_hash = p_token_hash
  for update;
  if v_me is null or v_row.id is null
    or not private.platform_admin_invite_live(v_row)
    or not private.platform_admin_session_ok()
    or not private.session_trusted()
    or private.platform_admin_email(v_me) is distinct from v_row.email
    or private.platform_admin_is_worker_login(v_me)
    or exists (select 1 from private.platform_admins a where a.user_id = v_me and a.removed_at is null)
    -- Review L2: the person who invited is still an owner.
    or not exists (
      select 1 from private.platform_admins a join auth.users u on u.id = a.user_id
      where a.user_id = v_row.invited_by and a.removed_at is null and a.role = 'owner'
    )
    -- Review L1: a session started after this link was sent.
    or coalesce(private.platform_admin_session_started(), '-infinity'::timestamptz)
      < coalesce(v_row.issued_at, 'infinity'::timestamptz) then
    raise exception 'That invite can no longer be used.' using errcode = 'MLPAF';
  end if;
  update private.platform_admin_invites i
  set accepted_at = now(), accepted_user_id = v_me, issue_due = false
  where i.id = v_row.id;
  insert into private.platform_admins (user_id, role, added_by, request_id, invite_id, since)
  values (v_me, v_row.role, v_row.invited_by, v_row.request_id, v_row.id,
    least(now(), private.platform_admin_session_started()));
  perform private.platform_admin_log(
    'admin.joined', v_me, v_row.email, null,
    jsonb_build_object('role', v_row.role, 'invite_id', v_row.id), null
  );
  return v_row.role;
end;
$$;

revoke all on function private.platform_admin_add(text, text) from public, anon;
revoke all on function private.platform_admin_change_role(uuid, text) from public, anon;
revoke all on function private.platform_admin_remove(uuid) from public, anon;
revoke all on function private.platform_admin_record_sign_in() from public, anon;
revoke all on function private.platform_admin_confirm(uuid) from public, anon;
revoke all on function private.platform_admin_cancel(uuid) from public, anon;
revoke all on function private.platform_admin_invite_resend(uuid) from public, anon;
revoke all on function private.platform_admin_invite_cancel(uuid) from public, anon;
revoke all on function private.platform_admin_invite_accept(text) from public, anon;
grant execute on function private.platform_admin_add(text, text) to authenticated;
grant execute on function private.platform_admin_change_role(uuid, text) to authenticated;
grant execute on function private.platform_admin_remove(uuid) to authenticated;
grant execute on function private.platform_admin_record_sign_in() to authenticated;
grant execute on function private.platform_admin_confirm(uuid) to authenticated;
grant execute on function private.platform_admin_cancel(uuid) to authenticated;
grant execute on function private.platform_admin_invite_resend(uuid) to authenticated;
grant execute on function private.platform_admin_invite_cancel(uuid) to authenticated;
grant execute on function private.platform_admin_invite_accept(text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. The first owner
-- ---------------------------------------------------------------------------------------------

-- Run once in the production SQL editor (as the table owner) by the main session, with the
-- owner's existing login email (docs/ADMIN_PORTAL.md "Adding the first admin"). Refused for every
-- API role and for any signed-in caller, and once any admin is active.
create function private.bootstrap_platform_admin(p_email text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  if auth.uid() is not null
    or coalesce(auth.jwt() ->> 'role', '') in ('anon', 'authenticated', 'service_role')
    or current_user in ('anon', 'authenticated', 'service_role')
    or session_user in ('anon', 'authenticated', 'service_role', 'authenticator') then
    raise exception 'Only the database owner adds the first admin.' using errcode = 'MLPAB';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('platform_admins', 0));
  if private.platform_admin_active_count() > 0 then
    raise exception 'An admin already exists: add others in the portal.' using errcode = 'MLPAB';
  end if;
  v_user := private.platform_admin_login_of(private.platform_admin_clean_email(p_email));
  if v_user is null or private.platform_admin_is_worker_login(v_user) then
    raise exception 'No manager login with that email.' using errcode = 'MLPA2';
  end if;
  insert into private.platform_admins (user_id, role, added_by, since) values (v_user, 'owner', null, now());
  -- Review L1: every session the login had ends; the owner signs in again, then sets up a code.
  delete from auth.sessions s where s.user_id = v_user;
  insert into private.platform_admin_actions (actor_user_id, action, target_user_id, target, after, reason)
  values (null, 'admin.bootstrapped', v_user, private.platform_admin_email(v_user),
    jsonb_build_object('role', 'owner'), 'first owner, added in the SQL editor');
  return v_user;
end;
$$;

revoke all on function private.bootstrap_platform_admin(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 8. Invoker wrappers in public (the app calls these as the signed-in admin, or the server with
--    the secret key for the two invite-link functions)
-- ---------------------------------------------------------------------------------------------

create function public.platform_admin_me()
returns text
language sql stable security invoker set search_path = ''
as $$ select private.platform_admin_me() $$;

create function public.platform_admins_list()
returns table (
  user_id uuid, email text, full_name text, role text, added_at timestamptz,
  added_by_email text, is_me boolean
)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admins_list() $$;

create function public.platform_admin_invites_list()
returns table (
  id uuid, email text, role text, invited_by_email text, created_at timestamptz,
  issued_at timestamptz, expires_at timestamptz, sends integer, issue_due boolean, live boolean
)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_invites_list() $$;

create function public.platform_admin_requests_list()
returns table (
  id uuid, kind text, target_user_id uuid, target_email text, role text, role_now text,
  requested_by_email text, requested_at timestamptz, expires_at timestamptz,
  mine boolean, can_confirm boolean
)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_requests_list() $$;

create function public.platform_admin_actions_list(p_limit integer default 50, p_before bigint default null)
returns table (
  id bigint, actor_user_id uuid, actor_email text, action text, subject_organisation_id uuid,
  target_user_id uuid, target text, before jsonb, after jsonb, reason text, created_at timestamptz
)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_actions_list(p_limit, p_before) $$;

create function public.platform_admin_add(p_email text, p_role text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_add(p_email, p_role) $$;

create function public.platform_admin_change_role(p_user_id uuid, p_role text)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_change_role(p_user_id, p_role) $$;

create function public.platform_admin_remove(p_user_id uuid)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_remove(p_user_id) $$;

create function public.platform_admin_confirm(p_request_id uuid)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_confirm(p_request_id) $$;

create function public.platform_admin_cancel(p_request_id uuid)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_cancel(p_request_id) $$;

create function public.platform_admin_invite_resend(p_invite_id uuid)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_invite_resend(p_invite_id) $$;

create function public.platform_admin_invite_cancel(p_invite_id uuid)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_invite_cancel(p_invite_id) $$;

create function public.platform_admin_invite_accept(p_token_hash text)
returns text
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_invite_accept(p_token_hash) $$;

create function public.platform_admin_record_sign_in()
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_record_sign_in() $$;

create function public.platform_admin_invite_issue(p_invite_id uuid, p_token_hash text)
returns table (email text, role text, expires_at timestamptz, login_user_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.platform_admin_invite_issue(p_invite_id, p_token_hash) $$;

create function public.platform_admin_invite_lookup(p_token_hash text)
returns table (email text, role text, has_login boolean, worker_login boolean, expires_at timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.platform_admin_invite_lookup(p_token_hash) $$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.platform_admin_me()',
    'public.platform_admins_list()',
    'public.platform_admin_invites_list()',
    'public.platform_admin_requests_list()',
    'public.platform_admin_actions_list(integer, bigint)',
    'public.platform_admin_add(text, text)',
    'public.platform_admin_change_role(uuid, text)',
    'public.platform_admin_remove(uuid)',
    'public.platform_admin_confirm(uuid)',
    'public.platform_admin_cancel(uuid)',
    'public.platform_admin_invite_resend(uuid)',
    'public.platform_admin_invite_cancel(uuid)',
    'public.platform_admin_invite_accept(text)',
    'public.platform_admin_record_sign_in()'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array[
    'public.platform_admin_invite_issue(uuid, text)',
    'public.platform_admin_invite_lookup(text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. Review M2: wrong authenticator codes are capped per login
-- ---------------------------------------------------------------------------------------------

-- Supabase Auth limits code checks per address, and Server Actions come from the platform's
-- addresses, so the cap is per login: 5 wrong codes in 15 minutes lock the login's code step for
-- 15 minutes. Two counters, each locking on its own: the Auth hook below (every check, the Auth
-- API called directly included) and the app's own count (the portal's code pages), so the cap
-- holds even before the hook is switched on in a project. Rows older than a day are pruned.
create table private.mfa_verification_failures (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  source text not null constraint mfa_verification_failures_source check (source in ('hook', 'app')),
  at timestamptz not null default now()
);
create index mfa_verification_failures_user_idx on private.mfa_verification_failures (user_id, source, at);
create index mfa_verification_failures_at_idx on private.mfa_verification_failures (at);
revoke all on table private.mfa_verification_failures from public, anon, authenticated, service_role;

create table private.mfa_locks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  source text not null constraint mfa_locks_source check (source in ('hook', 'app')),
  locked_at timestamptz not null default now(),
  locked_until timestamptz not null,
  -- Set once the owner admins' email is handed out (or skipped: not an admin, or one sent for
  -- this login in the last 24 hours).
  notified_at timestamptz
);
create index mfa_locks_user_idx on private.mfa_locks (user_id, locked_until);
create index mfa_locks_pending_idx on private.mfa_locks (locked_at) where notified_at is null;
revoke all on table private.mfa_locks from public, anon, authenticated, service_role;

create function private.mfa_locked(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.mfa_locks l where l.user_id = p_user and l.locked_until > now()
  )
$$;

revoke all on function private.mfa_locked(uuid) from public, anon, authenticated;

-- Counts one wrong code; the fifth from one source in 15 minutes locks the login for 15 minutes
-- (logged in the platform log when the login is an admin). Returns true while locked.
create function private.mfa_record_failure(p_user uuid, p_source text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_user is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mfa_failures:' || p_user::text, 0));
  -- Re-review L4: nothing is counted while the login is locked.
  if private.mfa_locked(p_user) then
    return true;
  end if;
  delete from private.mfa_verification_failures f where f.at < now() - interval '1 day';
  insert into private.mfa_verification_failures (user_id, source) values (p_user, p_source);
  if not private.mfa_locked(p_user) and (
    select count(*) from private.mfa_verification_failures f
    where f.user_id = p_user and f.source = p_source and f.at > now() - interval '15 minutes'
  ) >= 5 then
    insert into private.mfa_locks (user_id, source, locked_until)
    values (p_user, p_source, now() + interval '15 minutes');
    if exists (select 1 from private.platform_admins a where a.user_id = p_user and a.removed_at is null) then
      insert into private.platform_admin_actions (actor_user_id, action, target_user_id, target, after, reason)
      values (null, 'mfa.locked', p_user, private.platform_admin_email(p_user),
        jsonb_build_object('source', p_source, 'minutes', 15), '5 wrong codes in 15 minutes');
    end if;
  end if;
  return private.mfa_locked(p_user);
end;
$$;

revoke all on function private.mfa_record_failure(uuid, text) from public, anon, authenticated;

-- The Supabase Auth "MFA verification attempt" hook (supabase/config.toml locally; the owner
-- switches it on in production, Authentication > Hooks). Refuses every check while the login is
-- locked, counts wrong codes, and a right code clears the hook's count.
create function private.hook_mfa_verification_attempt(event jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_reject jsonb := jsonb_build_object(
    'decision', 'reject',
    'message', 'Too many wrong codes. Wait 15 minutes and try again.'
  );
begin
  if coalesce(event ->> 'user_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return v_reject;
  end if;
  v_user := (event ->> 'user_id')::uuid;
  if private.mfa_locked(v_user) then
    return v_reject;
  end if;
  if coalesce((event ->> 'valid')::boolean, false) then
    delete from private.mfa_verification_failures f where f.user_id = v_user and f.source = 'hook';
    return jsonb_build_object('decision', 'continue');
  end if;
  if private.mfa_record_failure(v_user, 'hook') then
    return v_reject;
  end if;
  return jsonb_build_object('decision', 'continue');
end;
$$;

revoke all on function private.hook_mfa_verification_attempt(jsonb) from public, anon, authenticated, service_role;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.hook_mfa_verification_attempt(jsonb) to supabase_auth_admin;

-- The app's own count (the portal's code pages), for the signed-in login itself.
create function private.platform_admin_mfa_locked()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and private.mfa_locked(auth.uid())
$$;

create function private.platform_admin_mfa_failed()
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- Re-review L4: only a login the portal's code step is for (an admin, or the address of a live
  -- invite) is counted; anyone else gets false and nothing is written.
  if auth.uid() is null or not (
    exists (
      select 1 from private.platform_admins a where a.user_id = auth.uid() and a.removed_at is null
    )
    or exists (
      select 1 from private.platform_admin_invites i
      where i.email = private.platform_admin_email(auth.uid()) and private.platform_admin_invite_live(i)
    )
  ) then
    return false;
  end if;
  return private.mfa_record_failure(auth.uid(), 'app');
end;
$$;

-- A right code through the app clears the app's own count. Re-review L2: only a session that
-- has just passed the code step (aal2, a password session, trusted) may clear it.
create function private.platform_admin_mfa_passed()
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from private.mfa_verification_failures f
  where f.user_id = auth.uid() and f.source = 'app'
    and private.platform_admin_session_ok() and private.session_trusted()
$$;

revoke all on function private.platform_admin_mfa_locked() from public, anon;
revoke all on function private.platform_admin_mfa_failed() from public, anon;
revoke all on function private.platform_admin_mfa_passed() from public, anon;
grant execute on function private.platform_admin_mfa_locked() to authenticated;
grant execute on function private.platform_admin_mfa_failed() to authenticated;
grant execute on function private.platform_admin_mfa_passed() to authenticated;

-- Server only (secret key): the locks not yet told, each handed out once. An admin's lock gives
-- one row per owner admin to email, at most once a login in 24 hours; other locks are only marked.
create function private.platform_admin_mfa_lock_notices()
returns table (lock_id uuid, locked_email text, owner_email text, locked_until timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lock private.mfa_locks;
begin
  for v_lock in
    select * from private.mfa_locks l where l.notified_at is null order by l.locked_at for update skip locked
  loop
    update private.mfa_locks l set notified_at = now() where l.id = v_lock.id;
    if exists (
      select 1 from private.platform_admins a where a.user_id = v_lock.user_id and a.removed_at is null
    ) and not exists (
      select 1 from private.mfa_locks o
      where o.user_id = v_lock.user_id and o.id <> v_lock.id
        and o.notified_at > now() - interval '24 hours' and o.notified_at < now()
    ) then
      return query
        select v_lock.id, private.platform_admin_email(v_lock.user_id), lower(u.email::text), v_lock.locked_until
        from private.platform_admins a
        join auth.users u on u.id = a.user_id
        where a.removed_at is null and a.role = 'owner' and u.email is not null;
    end if;
  end loop;
end;
$$;

revoke all on function private.platform_admin_mfa_lock_notices() from public, anon, authenticated;
grant execute on function private.platform_admin_mfa_lock_notices() to service_role;

-- Review L3: the server removed a login's authenticator factors (secret key); logged.
create function private.platform_admin_log_factor_reset(p_user uuid, p_reason text, p_factors integer)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into private.platform_admin_actions (actor_user_id, action, target_user_id, target, after, reason)
  values (null, 'admin.factors_reset', p_user, private.platform_admin_email(p_user),
    jsonb_build_object('factors', p_factors), left(p_reason, 200))
$$;

revoke all on function private.platform_admin_log_factor_reset(uuid, text, integer) from public, anon, authenticated;
grant execute on function private.platform_admin_log_factor_reset(uuid, text, integer) to service_role;

create function public.platform_admin_mfa_locked()
returns boolean
language sql stable security invoker set search_path = ''
as $$ select private.platform_admin_mfa_locked() $$;

create function public.platform_admin_mfa_failed()
returns boolean
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_mfa_failed() $$;

create function public.platform_admin_mfa_passed()
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_mfa_passed() $$;

create function public.platform_admin_mfa_lock_notices()
returns table (lock_id uuid, locked_email text, owner_email text, locked_until timestamptz)
language sql volatile security invoker set search_path = ''
as $$ select * from private.platform_admin_mfa_lock_notices() $$;

create function public.platform_admin_log_factor_reset(p_user uuid, p_reason text, p_factors integer)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.platform_admin_log_factor_reset(p_user, p_reason, p_factors) $$;

revoke all on function public.platform_admin_mfa_locked() from public, anon;
revoke all on function public.platform_admin_mfa_failed() from public, anon;
revoke all on function public.platform_admin_mfa_passed() from public, anon;
grant execute on function public.platform_admin_mfa_locked() to authenticated;
grant execute on function public.platform_admin_mfa_failed() to authenticated;
grant execute on function public.platform_admin_mfa_passed() to authenticated;
revoke all on function public.platform_admin_mfa_lock_notices() from public, anon, authenticated;
revoke all on function public.platform_admin_log_factor_reset(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.platform_admin_mfa_lock_notices() to service_role;
grant execute on function public.platform_admin_log_factor_reset(uuid, text, integer) to service_role;
