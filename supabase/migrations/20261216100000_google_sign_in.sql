-- Slice GS.1: Sign in with Google for managers and owners (owner, 16 Dec 2026; docs/GOOGLE_SIGN_IN.md).
--
-- Until now a manager session was trusted when it came from an emailed link (it proves the
-- mailbox) or when the account's password was chosen after its address was confirmed
-- (private.password_trusted, slice 1.13). A Google session now counts too, but only when:
--   * every amr method of the access token is `oauth` or `totp`, with at least one `oauth` (Google is
--     the only external provider; review L4);
--   * the login is not a worker's phone login (app_metadata.login = 'worker'); a worker login with
--     any `oauth` method is never trusted (workers keep staff ID and PIN, owner decision 1);
--   * the login's address is confirmed and the login has a `google` identity whose address is the
--     login's own address (case-insensitive) and which Google marked verified (email_verified), and
--     no Google identity with another address or unverified (security review M1).
-- A Google identity linked with another address (manual linking) therefore opens nothing; the app
-- also removes such a link at once (src/server/identity/google.ts).
--
-- Unchanged on purpose (owner decision 2): private.fresh_password_sign_in still needs a `password`
-- amr entry typed in the window, so a Google sign-in never counts as a fresh password (FP.3 solo
-- bank change, MC.3 self-link, 9.2 closure, 9.5 solo verification); private.platform_admin_role()
-- still needs `password` in amr and aal2, so a Google session never opens the admin portal; and
-- private.solo_recent_recovery is not touched: a Google sign-in is not a recovery path and does not
-- close the solo path (Claude default under the owner's delegation, 16 Dec 2026).
-- Banned companies (AP.3), revoked sessions (9.0 session_live) and sign-out everywhere apply to a
-- Google session exactly as to any other: those checks come first in session_trusted.

-- ---------------------------------------------------------------------------------------------
-- Independent re-review M-R1 and L-R4: Google blocked for a login
-- ---------------------------------------------------------------------------------------------
-- Deleting a login's Google identities isn't enough on its own: Supabase links the same verified
-- address again on the next Google sign-in. So the database keeps a per-login block. While it
-- stands, no Google session of that login is trusted, with no time limit (third review L1), until
-- the person turns Google back on from a session where they typed their password in the last 5
-- minutes (public.reenable_google_sign_in). Set by a cancel by link (FP.3 and 9.5), support's "sign out
-- everywhere" (AP.5) and a password changed within an hour of a recovery or sign-in link.
-- Per login, not per company: no organisation_id (like private.password_changes). No grants.
create table private.google_sign_in_blocks (
  user_id uuid primary key,
  blocked_at timestamptz not null,
  reason text not null
    constraint google_sign_in_blocks_reason
      check (reason in ('cancel_link', 'support_sign_out', 'password_recovery')),
  re_enabled_at timestamptz
);

comment on table private.google_sign_in_blocks is
  'Slice GS.1 (independent re-review M-R1, third review L1): Google sign-in blocked for a login until turned back on from a fresh password session. No grants.';

alter table private.google_sign_in_blocks enable row level security;
revoke all on table private.google_sign_in_blocks from public, anon, authenticated, service_role;

create function private.google_sign_in_blocked(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.google_sign_in_blocks b
    where b.user_id = p_user_id
      and (b.re_enabled_at is null or b.re_enabled_at < b.blocked_at)
  )
$$;

revoke all on function private.google_sign_in_blocked(uuid) from public, anon, authenticated;

create function private.block_google_sign_in(p_user_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into private.google_sign_in_blocks as b (user_id, blocked_at, reason)
  values (p_user_id, clock_timestamp(), p_reason)
  on conflict (user_id) do update
  set blocked_at = clock_timestamp(),
      reason = excluded.reason,
      re_enabled_at = null;
  -- Third review L3: one audit row in each company the login manages (as MC.3 does). The actor
  -- is whoever caused it (null for a cancel link or a reset, where nobody is signed in to the app).
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  select m.organisation_id, auth.uid(), 'google.blocked', 'profiles', p_user_id, null,
    jsonb_build_object('cause', p_reason)
  from public.memberships m
  where m.user_id = p_user_id and m.role <> 'worker';
end;
$$;

revoke all on function private.block_google_sign_in(uuid, text) from public, anon, authenticated;

create function private.google_session_trusted()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with t as (select auth.jwt() as jwt, auth.uid() as uid)
  select coalesce((
    select
      jsonb_typeof(t.jwt -> 'amr') = 'array'
      and jsonb_array_length(t.jwt -> 'amr') > 0
      and not exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(t.jwt -> 'amr') = 'array' then t.jwt -> 'amr' else '[]'::jsonb end
        ) e
        where coalesce(e ->> 'method', '') not in ('oauth', 'totp')
      )
      and exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(t.jwt -> 'amr') = 'array' then t.jwt -> 'amr' else '[]'::jsonb end
        ) e
        where e ->> 'method' = 'oauth'
      )
      and coalesce(u.raw_app_meta_data ->> 'login', '') <> 'worker'
      and u.email_confirmed_at is not null
      and coalesce(u.email, '') <> ''
      and exists (
        select 1
        from auth.identities i
        where i.user_id = u.id
          and i.provider = 'google'
          and lower(coalesce(i.identity_data ->> 'email', '')) = lower(u.email)
          and lower(coalesce(i.identity_data ->> 'email_verified', '')) = 'true'
      )
      -- Security review M1: every Google identity on the login must be so. The token doesn't say
      -- which identity opened the session, so a second Google identity with another address (linked
      -- straight through the Auth API with a stolen session, never through the app's callback)
      -- would otherwise sign in as this login.
      and not exists (
        select 1
        from auth.identities i
        where i.user_id = u.id
          and i.provider = 'google'
          and (
            lower(coalesce(i.identity_data ->> 'email', '')) <> lower(u.email)
            or lower(coalesce(i.identity_data ->> 'email_verified', '')) <> 'true'
          )
      )
      -- Independent re-review M-R1: not while Google is blocked for this login (a cancel by link,
      -- support's sign-out everywhere, a password reset through a recovery link).
      and not private.google_sign_in_blocked(u.id)
    from auth.users u
    where u.id = t.uid
  ), false)
  from t
$$;

comment on function private.google_session_trusted() is
  'Slice GS.1: the caller''s access token is a Google (oauth) session of a non-worker login whose confirmed address equals a verified Google identity''s address. Never a fresh password (fresh_password_sign_in) and never the admin portal (platform_admin_role).';

revoke all on function private.google_session_trusted() from public, anon;
grant execute on function private.google_session_trusted() to authenticated, service_role;

-- Restated from 20261213120000_admin_customer_actions.sql; the changes: a worker login with an
-- oauth method is untrusted, and a session with any oauth method counts only when it is a trusted
-- Google session (GS.1, independent review H1: never through the password branch).
create or replace function private.session_trusted()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with t as (select auth.jwt() as jwt, auth.uid() as uid)
  select case
    when t.uid is null then true
    -- Slice 9.0 (security review M3): the access token's session must still exist.
    when not private.session_live() then false
    -- Slice AP.3 (owner decision 2): a login with a membership in a banned company counts for
    -- nothing anywhere: manager, worker app and admin portal sessions alike.
    when private.login_banned(t.uid) then false
    -- Slice GS.1: workers sign in with staff ID and PIN only; a Google session of a worker login
    -- (which can't happen: their address is a reserved .invalid one) counts for nothing.
    when (t.jwt -> 'app_metadata' ->> 'login') = 'worker' then not exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof(t.jwt -> 'amr') = 'array' then t.jwt -> 'amr' else '[]'::jsonb end
      ) e
      where e ->> 'method' = 'oauth'
    )
    -- Slice GS.1 (independent security review H1): a session with any `oauth` method counts only
    -- as a Google session (private.google_session_trusted) and never falls through to the
    -- account's password state below, which says nothing about how this session signed in.
    when exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof(t.jwt -> 'amr') = 'array' then t.jwt -> 'amr' else '[]'::jsonb end
      ) e
      where e ->> 'method' = 'oauth'
    ) then private.google_session_trusted()
    -- An email-link session: every amr method is one of these (the same list as
    -- EMAIL_LINK_METHODS in src/lib/auth/amr.ts). Anything else, unknown methods included,
    -- needs a trusted password.
    when jsonb_typeof(t.jwt -> 'amr') = 'array'
      and jsonb_array_length(t.jwt -> 'amr') > 0
      and not exists (
        select 1
        from jsonb_array_elements(t.jwt -> 'amr') e
        where coalesce(e ->> 'method', '') not in ('otp', 'magiclink', 'recovery', 'email/signup', 'invite')
      ) then true
    -- Independent re-review L-R3: this branch trusts the account's password state, not how the
    -- session signed in. It is safe only while the project's sign-in methods are email (password,
    -- links), Google (handled above) and TOTP; tests/unit/auth-providers.test.ts pins them, so
    -- turning on SAML, phone, web3 or anonymous sign-ins fails that test and forces a revisit here.
    else coalesce((
      select private.password_trusted(u.raw_app_meta_data ->> 'password_set_at', u.email_confirmed_at)
      from auth.users u
      where u.id = t.uid
    ), false)
  end
  from t
$$;

-- Restated from 20261213120000_admin_customer_actions.sql; the changes: an untrusted Google session
-- is refused, and MLPW1 also passes for a Google session (GS.1). The invite's address must still equal the login's confirmed address.
create or replace function private.accept_membership_invite_impl(p_token text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  inv public.membership_invites%rowtype;
  v_email text;
  v_confirmed_at timestamptz;
  v_login text;
  v_existing public.membership_role;
  v_inviter_role public.membership_role;
  v_inviter_packs public.membership_role[];
  v_usable text;
  v_org uuid;
  v_password_set_at text;
begin
  if uid is null then
    raise exception 'sign in to accept the invite' using errcode = '42501';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'this invite link is not valid' using errcode = '22023';
  end if;

  -- Owner invites: the organisation lock first, then the invite row (the order every owner
  -- change takes).
  select i.organisation_id into v_org
  from public.membership_invites i
  where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and i.role = 'owner';
  if v_org is not null then
    perform private.lock_owners(v_org);
  end if;

  select *
  into inv
  from public.membership_invites i
  where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
  for update;

  if not found then
    raise exception 'this invite link is not valid' using errcode = '22023';
  end if;
  if inv.accepted_at is not null then
    raise exception 'this invite has already been used' using errcode = 'MLTM3';
  end if;
  if inv.revoked_at is not null then
    raise exception 'this invite was cancelled' using errcode = 'MLTM5';
  end if;
  if inv.expires_at <= now() then
    raise exception 'this invite has expired' using errcode = 'MLTM4';
  end if;
  -- Slice AP.3 review L3: nobody joins a banned company, and a banned login joins nothing.
  if private.company_banned(inv.organisation_id) or private.login_banned(uid) then
    raise exception 'this invite is no longer valid' using errcode = '42501';
  end if;
  if not (inv.role = any (private.team_roles()) or inv.role in ('owner', 'custom')) then
    raise exception 'this invite is no longer valid' using errcode = '42501';
  end if;
  if inv.role = 'custom' and not exists (
    select 1 from public.custom_roles r
    where r.organisation_id = inv.organisation_id and r.id = inv.custom_role_id
      and r.archived_at is null
  ) then
    raise exception 'this invite is no longer valid' using errcode = '42501';
  end if;

  select lower(u.email), u.email_confirmed_at, u.raw_app_meta_data ->> 'login',
    u.raw_app_meta_data ->> 'password_set_at'
  into v_email, v_confirmed_at, v_login, v_password_set_at
  from auth.users u
  where u.id = uid;

  if v_login = 'worker' then
    raise exception 'a worker''s sign-in can''t join as a manager' using errcode = 'MLTM2';
  end if;

  if v_email is distinct from inv.email or v_confirmed_at is null then
    raise exception 'this invite is for a different email address' using errcode = '42501';
  end if;

  -- Slice 1.13: an account's password is trusted only once it was chosen after the address was
  -- confirmed, from an email-link session (app_metadata.password_set_at, written by the server
  -- with the secret key; backfilled for accounts confirmed before this migration). Otherwise
  -- it may be a password someone else chose by signing the address up first.
  -- Slice GS.1 (independent review H1): a Google session that isn't trusted (another address, a
  -- revoked session) accepts nothing, whatever the account's password state. Other sessions keep
  -- the MLPW1 answer below.
  if exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end
      ) e
      where e ->> 'method' = 'oauth'
    ) and not private.session_trusted() then
    raise exception 'sign in to accept the invite' using errcode = '42501';
  end if;

  -- Slice GS.1: or a live Google session whose verified Google address is the login's own
  -- (private.google_session_trusted): Google has shown the person holds the address.
  if not private.password_trusted(v_password_set_at, v_confirmed_at)
    and not (private.session_trusted() and private.google_session_trusted()) then
    raise exception 'choose your password from the link we emailed you, then accept'
      using errcode = 'MLPW1';
  end if;

  -- Slice AP.3: an owner invite Metalira support made with a new company (no inviter in the
  -- company): usable while the company has no owner yet and isn't banned or suspended by a ban.
  if inv.provisioned then
    if inv.role <> 'owner' or private.owner_count(inv.organisation_id) > 0
      or private.company_banned(inv.organisation_id) then
      raise exception 'this invite is no longer valid' using errcode = '42501';
    end if;
  else
  -- The inviter must still be able to give this role (CR.2): an owner anything; a super admin
  -- anything but owner and super admin; anyone with the admin pack ops_manager or line_manager.
  select m.role, m.packs
  into v_inviter_role, v_inviter_packs
  from public.memberships m
  where m.organisation_id = inv.organisation_id
    and m.user_id = inv.created_by
  for share;
  if inv.created_by is null
    or v_inviter_role is null
    or not (
      v_inviter_role = 'owner'
      or (v_inviter_role = 'super_admin' and inv.role not in ('owner', 'super_admin'))
      or ('admin' = any (v_inviter_packs) and inv.role in ('ops_manager', 'line_manager'))
    ) then
    raise exception 'this invite is no longer valid' using errcode = '42501';
  end if;

  end if;

  if inv.role = 'owner' and not inv.provisioned then
    v_usable := private.owner_invite_usable(inv);
    if v_usable = 'needs_approval' then
      raise exception 'this owner invite now needs a second owner''s approval' using errcode = 'MLOW6';
    elsif v_usable <> 'ok' then
      raise exception 'this invite is no longer valid' using errcode = '42501';
    end if;
  end if;

  select m.role
  into v_existing
  from public.memberships m
  where m.organisation_id = inv.organisation_id
    and m.user_id = uid;
  if v_existing = 'worker' then
    raise exception 'your sign-in is a worker''s at this company' using errcode = 'MLTM2';
  elsif v_existing is not null then
    raise exception 'you are already a member of this organisation' using errcode = 'MLTM1';
  end if;

  insert into public.memberships (organisation_id, user_id, role, created_by, custom_role_id)
  values (inv.organisation_id, uid, inv.role, case when inv.provisioned then uid else inv.created_by end,
    inv.custom_role_id);

  update public.membership_invites i
  set accepted_at = now(),
      accepted_by = uid
  where i.id = inv.id;

  return inv.organisation_id;
end;
$function$;



-- ---------------------------------------------------------------------------------------------
-- Independent review M1 and re-review M-R1: what sets the block
-- ---------------------------------------------------------------------------------------------
-- FP.3's cancel link (and 9.5's, which uses the same token table) ends every session of the owner
-- the link was emailed to and makes them choose a new password. Their Google identities go too,
-- and Google is blocked for that login (the owner who used the link; Claude default under the
-- owner's delegation, 16 Dec 2026, as FP.3 signs out only that owner).
create function private.solo_cancel_block_google()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from auth.identities i where i.user_id = new.user_id and i.provider = 'google';
  perform private.block_google_sign_in(new.user_id, 'cancel_link');
  return null;
end;
$$;

revoke all on function private.solo_cancel_block_google() from public, anon, authenticated;

create trigger solo_bank_cancel_tokens_block_google
  after update of used_at on private.solo_bank_cancel_tokens
  for each row
  when (old.used_at is null and new.used_at is not null)
  execute function private.solo_cancel_block_google();
alter table private.solo_bank_cancel_tokens enable always trigger solo_bank_cancel_tokens_block_google;

-- AP.5's "sign out everywhere" writes one platform log row (action support.signed_out); the block
-- hangs on that row, so the support desk's function isn't restated.
create function private.support_sign_out_block_google()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.target_user_id is not null then
    perform private.block_google_sign_in(new.target_user_id, 'support_sign_out');
  end if;
  return null;
end;
$$;

revoke all on function private.support_sign_out_block_google() from public, anon, authenticated;

create trigger platform_admin_actions_block_google
  after insert on private.platform_admin_actions
  for each row
  when (new.action = 'support.signed_out')
  execute function private.support_sign_out_block_google();
alter table private.platform_admin_actions enable always trigger platform_admin_actions_block_google;

-- A password reset: a password that existed is replaced within an hour of a recovery or sign-in
-- link (Supabase sets recovery_sent_at for both). A Google-only login choosing its first password
-- (no password before) and a change typed with the current password don't count.
create function private.password_reset_block_google()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.block_google_sign_in(new.id, 'password_recovery');
  return null;
end;
$$;

revoke all on function private.password_reset_block_google() from public, anon, authenticated;

-- Fails closed: if the block can't be written, the password change fails with it. Not ENABLE
-- ALWAYS: replica-mode writes are restores and the restore-drill copies (9.1), not password resets
-- (third review L2).
create trigger auth_users_password_reset_block_google
  after update of encrypted_password on auth.users
  for each row
  when (
    coalesce(old.encrypted_password, '') <> ''
    and new.encrypted_password is distinct from old.encrypted_password
    and new.recovery_sent_at is not null
    and new.recovery_sent_at > now() - interval '1 hour'
  )
  execute function private.password_reset_block_google();

-- Turning Google back on: only the login itself, from a trusted session where the password was
-- typed in the last 5 minutes (FP.3's fresh_password_sign_in), never Lira (MLGS0 is the generic
-- refusal; no card exists). Records when.
create function private.reenable_google_sign_in_impl()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or not private.fresh_password_sign_in(interval '5 minutes') then
    raise exception 'Sign in with your password again, then turn Google back on.'
      using errcode = 'MLGS1';
  end if;
  update private.google_sign_in_blocks b
  set re_enabled_at = clock_timestamp()
  where b.user_id = v_uid and (b.re_enabled_at is null or b.re_enabled_at < b.blocked_at);
  if found then
    -- Third review L3: the audit row, in each company the login manages.
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
    select m.organisation_id, v_uid, 'google.reenabled', 'profiles', v_uid, null,
      jsonb_build_object('cause', (select b.reason from private.google_sign_in_blocks b where b.user_id = v_uid))
    from public.memberships m
    where m.user_id = v_uid and m.role <> 'worker';
  end if;
end;
$$;

revoke all on function private.reenable_google_sign_in_impl() from public, anon;
grant execute on function private.reenable_google_sign_in_impl() to authenticated;

-- The public entry point is an invoker wrapper (definers live in private, isolation test).
create function public.reenable_google_sign_in()
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.reenable_google_sign_in_impl()
$$;

revoke all on function public.reenable_google_sign_in() from public, anon;
grant execute on function public.reenable_google_sign_in() to authenticated;

-- The signed-in login's own block, for Settings > Your account.
create function private.my_google_sign_in_block_impl()
returns table (blocked boolean, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select private.google_sign_in_blocked(auth.uid()), b.reason
  from private.google_sign_in_blocks b
  where b.user_id = auth.uid()
$$;

revoke all on function private.my_google_sign_in_block_impl() from public, anon;
grant execute on function private.my_google_sign_in_block_impl() to authenticated;

create function public.my_google_sign_in_block()
returns table (blocked boolean, reason text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.my_google_sign_in_block_impl()
$$;

revoke all on function public.my_google_sign_in_block() from public, anon;
grant execute on function public.my_google_sign_in_block() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Independent re-review L-R1: the "Google linked" owner email, from the database
-- ---------------------------------------------------------------------------------------------
-- Every Google identity made (any path, the app's callback or not) leaves an outbox row; the daily
-- job (/api/cron/bank-detail-changes) emails the owners through the same code as the callback,
-- idempotent on the identity id (public.claim_manager_email's ref).
create table private.google_link_notices (
  identity_id uuid primary key,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  done_at timestamptz
);

comment on table private.google_link_notices is
  'Slice GS.1 (independent re-review L-R1): Google identities linked, for the owners'' email. No grants; read and marked by the secret key through definers.';

alter table private.google_link_notices enable row level security;
revoke all on table private.google_link_notices from public, anon, authenticated, service_role;

create function private.google_identity_link_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Third review L2: a notice is a courtesy; never let it break a Google sign-in.
  begin
    insert into private.google_link_notices (identity_id, user_id)
    values (new.id, new.user_id)
    on conflict (identity_id) do nothing;
  exception when others then
    raise warning 'google_link_notice failed: %', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function private.google_identity_link_notice() from public, anon, authenticated;

-- Not ENABLE ALWAYS: Supabase's own replication or restore paths (session_replication_role replica)
-- needn't queue courtesy emails, and a failure is swallowed above (third review L2).
create trigger auth_identities_google_link_notice
  after insert on auth.identities
  for each row
  when (new.provider = 'google')
  execute function private.google_identity_link_notice();

-- The daily job's reads of the outbox: security-definer bodies in private (isolation test rule),
-- reached by the secret key through invoker wrappers in public.
create function private.google_link_notices_due(p_limit integer)
returns table (identity_id uuid, user_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select n.identity_id, n.user_id
  from private.google_link_notices n
  where n.done_at is null and n.created_at > now() - interval '7 days'
  order by n.created_at
  limit least(greatest(coalesce(p_limit, 50), 1), 200)
$$;

create function private.google_link_notice_done(p_identity_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update private.google_link_notices n set done_at = now()
  where n.identity_id = p_identity_id and n.done_at is null
$$;

revoke all on function private.google_link_notices_due(integer) from public, anon, authenticated;
revoke all on function private.google_link_notice_done(uuid) from public, anon, authenticated;
grant execute on function private.google_link_notices_due(integer) to service_role;
grant execute on function private.google_link_notice_done(uuid) to service_role;

create function public.google_link_notices_due(p_limit integer)
returns table (identity_id uuid, user_id uuid)
language sql stable security invoker set search_path = ''
as $$ select * from private.google_link_notices_due(p_limit) $$;

create function public.google_link_notice_done(p_identity_id uuid)
returns void
language sql volatile security invoker set search_path = ''
as $$ select private.google_link_notice_done(p_identity_id) $$;

revoke all on function public.google_link_notices_due(integer) from public, anon, authenticated;
revoke all on function public.google_link_notice_done(uuid) from public, anon, authenticated;
grant execute on function public.google_link_notices_due(integer) to service_role;
grant execute on function public.google_link_notice_done(uuid) to service_role;

do $$
begin
  if not has_table_privilege(current_user, 'auth.identities', 'DELETE') then
    raise exception 'slice GS.1 needs DELETE on auth.identities for %', current_user;
  end if;
end;
$$;
