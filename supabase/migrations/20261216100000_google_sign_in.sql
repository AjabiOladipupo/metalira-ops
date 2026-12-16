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
-- Independent security review M1: a cancel by link drops every Google sign-in of that owner
-- ---------------------------------------------------------------------------------------------
-- FP.3's cancel link (and 9.5's, which uses the same token table) ends every session of the owner
-- and makes them choose a new password. Whoever controls a Google account linked to that login
-- could still sign straight back in, so the login's Google identities go too, in the same
-- transaction. The owner signs in with Google again afterwards: Supabase links a Google account
-- automatically only when it has the login's own verified address (manual linking is off).
create function private.solo_cancel_drop_google()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from auth.identities i where i.user_id = new.user_id and i.provider = 'google';
  return null;
end;
$$;

revoke all on function private.solo_cancel_drop_google() from public, anon, authenticated;

create trigger solo_bank_cancel_tokens_drop_google
  after update of used_at on private.solo_bank_cancel_tokens
  for each row
  when (old.used_at is null and new.used_at is not null)
  execute function private.solo_cancel_drop_google();
alter table private.solo_bank_cancel_tokens enable always trigger solo_bank_cancel_tokens_drop_google;

do $$
begin
  if not has_table_privilege(current_user, 'auth.identities', 'DELETE') then
    raise exception 'slice GS.1 needs DELETE on auth.identities for %', current_user;
  end if;
end;
$$;
