-- Slice GS.3: the database refuses a Google identity that isn't the login's own verified address
-- (GS.2 independent security review L1 and L2; docs/GOOGLE_SIGN_IN.md "GS.3").
--
-- Why. "Allow manual linking" off only guards Supabase Auth's /user/identities endpoints. Its
-- id_token grant with `link_identity: true` plus any valid access token of the login links a Google
-- identity straight to that login (GoTrue's linkIdentityToUser, internal/api/token_oidc.go), and the
-- hosted /authorize flow still works for anyone who calls it. So someone holding a stolen manager
-- session and a Google ID token for our client could attach their own Google account. GS.1's
-- private.google_session_trusted already refuses such a login (no trusted session), but the victim's
-- own Google sign-in would stop working until it was unlinked. Now the insert itself is refused.
--
-- The rule, for every `google` identity written (insert, and an update of its data or owner):
--   * Google marked the address verified (identity_data.email_verified is JSON true or "true");
--   * the identity's address, lower(trim(identity_data.email)), equals the login's own,
--     lower(trim(auth.users.email)), as google_session_trusted compares them;
--   * the login's address is confirmed (email_confirmed_at), unless the login row was created in
--     this same transaction (a brand-new Google sign-up, below).
-- Refused with MLGS2 "This Google account doesn't match the sign-in address".
--
-- How GoTrue orders a Google sign-in (internal/api/external.go createAccountFromExternalIdentity,
-- which the id_token grant and the hosted callback both use; one database transaction):
--   * New sign-up (CreateAccount): signupNewUser inserts the auth.users row (email = Google's
--     primary address, email_confirmed_at null), then createNewIdentity inserts the identity, and
--     only then, Google having verified the address, user.Confirm sets email_confirmed_at. So at
--     the identity insert the login isn't confirmed yet. The AFTER INSERT trigger on auth.users below
--     records the new login's id in a transaction-local setting, and the identity check accepts an
--     unconfirmed login only when it is that one. An unverified Google address is refused anyway, so
--     GoTrue's confirm always follows in the same transaction.
--   * Auto-linking to an existing login with the same verified address (LinkAccount): the identity
--     is inserted against the existing row, then GoTrue removes the login's unconfirmed identities and
--     confirms it if it wasn't. Accepted only when the login was already confirmed: an existing login
--     whose own address was never confirmed is refused (a stranger may have signed that address up
--     first with a password).
--   * Repeat sign-in (AccountExists): the identity row is updated (identity_data, last_sign_in_at)
--     with Google's current claims. Checked the same way, so a Google account whose address changed
--     away from the login's can't keep signing in; an unchanged sign-in passes.
--   * Linking with a session (`link_identity: true`, linkIdentityToUser): the identity is inserted
--     against the session's login; refused unless it is the login's own confirmed, verified address.
--
-- Not ENABLE ALWAYS: replica-mode writes are restores and the restore-drill copies (9.1), which
-- must copy auth.identities as they are, as GS.1's triggers on auth tables.

-- The new login's id for the rest of this transaction (set_config is_local). Only this trigger
-- writes the setting; GoTrue's connection never sets it. A list, should one transaction ever make
-- more than one login.
create function private.mark_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform set_config(
    'metalira.auth_users_created',
    coalesce(nullif(current_setting('metalira.auth_users_created', true), ''), '') || ',' || new.id::text,
    true
  );
  return null;
end;
$$;

revoke all on function private.mark_auth_user_created() from public, anon, authenticated;

create trigger auth_users_mark_created
  after insert on auth.users
  for each row
  execute function private.mark_auth_user_created();

create function private.google_identity_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_confirmed_at timestamptz;
  v_identity_email text := lower(trim(coalesce(new.identity_data ->> 'email', '')));
  v_new_login boolean;
begin
  v_new_login := position(
    ',' || new.user_id::text in coalesce(current_setting('metalira.auth_users_created', true), '')
  ) > 0;

  select lower(trim(coalesce(u.email, ''))), u.email_confirmed_at
  into v_email, v_confirmed_at
  from auth.users u
  where u.id = new.user_id;

  if coalesce(v_email, '') = ''
    or v_identity_email <> v_email
    or lower(coalesce(new.identity_data ->> 'email_verified', '')) <> 'true'
    or (v_confirmed_at is null and not v_new_login) then
    raise exception 'This Google account doesn''t match the sign-in address'
      using errcode = 'MLGS2';
  end if;
  return new;
end;
$$;

revoke all on function private.google_identity_guard() from public, anon, authenticated;

comment on function private.google_identity_guard() is
  'Slice GS.3 (GS.2 review L1): a google identity only for the login''s own confirmed address, verified by Google (a login made in the same transaction may still be unconfirmed). MLGS2.';

create trigger auth_identities_google_guard
  before insert on auth.identities
  for each row
  when (new.provider = 'google')
  execute function private.google_identity_guard();

create trigger auth_identities_google_guard_update
  before update of identity_data, user_id, provider on auth.identities
  for each row
  when (new.provider = 'google')
  execute function private.google_identity_guard();
