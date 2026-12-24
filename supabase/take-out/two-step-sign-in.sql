-- Takes the two-step sign-in check out again (slice 2.6a). NOT a migration: it lives outside
-- supabase/migrations on purpose, so nothing runs it by itself.
--
-- When: managers can't get in and the code step is the reason. Paste the whole file into the SQL editor of
-- the live project and run it. docs/OPERATIONS.md "Two-step sign-in" says when, and what to do after.
--
-- What it does, in one step:
-- 1. private.session_trusted(), which every access rule reads, is again word for word what it was before
--    2.6a. The other rules stay: a signed-out session (9.0), a banned company (AP.3), Google (GS.1).
-- 2. private.two_step_enforced() says no, so the app stops asking for codes and someone half way through the
--    code page goes straight in.
-- What it leaves: who had it on, the companies' rules and people's phone apps, so it can come back later.
-- Nobody is signed out. The admin portal still asks for its own code.
--
-- tests/rls/two-step-take-out.test.ts runs this file and compares the function with the one of slice GS.1.

begin;

CREATE OR REPLACE FUNCTION private.session_trusted()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;

create or replace function private.two_step_enforced()
returns boolean
language sql
immutable
set search_path = ''
as $$ select false $$;

-- Stops here, and changes nothing, if the old check wouldn't work on this database.
do $$
begin
  if private.session_trusted() is distinct from true or not private.two_step_passed() then
    raise exception 'The check did not come out. Nothing was changed.';
  end if;
end;
$$;

commit;
