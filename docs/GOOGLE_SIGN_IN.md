# Sign in with Google (slice GS.1)

Managers and owners can sign in, sign up and accept a team invite with "Continue with Google". Approved by
the owner on 16 Dec 2026 ("Build and merge"; merge once CI is green and the security review is addressed).

## Owner decisions (16 Dec 2026)

1. **Who.** Managers and owners only: owners, super admins, admins, HR, Finance, ops managers, line
   managers, custom roles, and new company sign-up. Workers and supervisors in the worker app (`/m`) keep
   staff ID and PIN: no Google there. The Metalira admin portal (`/admin`) keeps password and TOTP: no
   Google there, and a Google session never satisfies `private.platform_admin_role()` (it needs `password`
   in amr).
2. **Sensitive owner steps keep the password.** Every step that needs "a password typed in the last 5
   minutes" (`private.fresh_password_sign_in`) still needs it: FP.3's solo company bank-account change,
   MC.3's sole-owner self-link, 9.2's company closure and reopening, and 9.5's solo bank verification. A
   Google sign-in never counts as a fresh password. An owner who only uses Google sets a password once in
   Settings > Your account; those steps tell them so in plain words.
3. **No company rules for Google.** Companies can't require Google or restrict sign-in to their own domain
   (not now).
4. **Lira is never involved.**

## What GS.1 built

**Database** (migration `20261216100000_google_sign_in.sql`):

- `private.google_session_trusted()`: true only when every amr method of the access token is `oauth`, the
  login is not a worker's phone login, its address is confirmed, and it has a `google` identity whose
  address is the login's own (case-insensitive) and which Google marked `email_verified`.
- `private.session_trusted()` restated from AP.3: a Google session counts when
  `google_session_trusted()` holds; the 9.0 live-session check and the AP.3 ban check still come first, so
  sign-out everywhere, the FP.3 cancel link and a banned company end a Google session as any other. A worker
  login with any `oauth` method is never trusted.
- `private.accept_membership_invite_impl()` restated from AP.3: MLPW1 also passes for a trusted Google
  session. The invite's address must still equal the login's confirmed address.
- Not changed, on purpose: `private.fresh_password_sign_in` (needs a `password` amr entry),
  `private.platform_admin_session_ok` / `platform_admin_role` (need `password` and aal2) and
  `private.solo_recent_recovery`.

**App:**

- `supabase/config.toml`: `[auth.external.google]` (client id and secret from
  `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`, nonce check on,
  Supabase's default Google scopes: openid, email, profile) and `enable_manual_linking = true`.
- The switch: the server-only `GOOGLE_SIGN_IN_ENABLED`, exactly `true` (never `NEXT_PUBLIC_`). Off by
  default, so nothing shows until the owner has finished the setup below. The end-to-end build uses a test
  cookie on CI only (`GOOGLE_SIGN_IN_TEST`, as the maintenance page's spec).
- "Continue with Google" (Google's "G" mark drawn inline, a neutral button) on `/sign-in` (keeps `?next=`),
  `/sign-up` and the team invite page `/join/<token>` when signed out. Never on `/m` or `/admin`.
- `/auth/google` starts the flow: Supabase's `signInWithOAuth` with PKCE (the code verifier in this
  browser's cookies), back to `/auth/callback?next=…` on the same site. Capped at 20 starts an hour per
  visitor address (the email links' counter, its own hashed key).
- `/auth/callback` (shared with email links) exchanges the code, applies the AP.3 ban check, then for a
  Google session `googleLanding` (`src/lib/auth/google.ts`):
  - a worker login is signed out ("Staff sign in on their phone…");
  - the Google address must be verified and be the login's own address, else signed out; a Google identity
    linked with another address is unlinked first;
  - an invite is accepted only by the invited address: otherwise signed out and back to the invite page with
    "This invite is for a different email address";
  - a login whose only memberships are worker logins gets the no-access page;
  - a login with no company and no invite or onboarding page to go to names its company on
    `/create-company` (name, company name, the DPA when approved). Nothing is created until they do, and
    no membership is ever made without an invite or that sign-up;
  - otherwise `next`, as the email-link and password sign-ins.
  The Google photo link Supabase copies into `user_metadata` is cleared on each Google sign-in; the app
  keeps the name (`profiles.full_name`) and the address only.
- The proxy never sends a Google session to `/set-password`; `/set-password` explains a Google session needs
  no password and points to Settings > Your account.
- **Settings > Your account** (`/app/settings/account`, every manager role, no area; from the account menu
  and the Settings list), "Ways you sign in":
  - Password: set or not. Not set: "Set a password" emails a link to the login's own address that lands on
    `/set-password`, the existing secure path (slice 1.13). Set: change it with the current password (5
    tries in 15 minutes, the password re-entry counter); other sessions end.
  - Google: linked address, "Link Google" (Supabase `linkIdentity`; kept only for the login's own verified
    address) or "Unlink Google" (refused while no password stays).
  - Email link: always on.
- The four password steps (FP.3, MC.3, 9.2, 9.5) answer a login with no password yet with "You sign in with
  Google and haven't set a password yet. This step needs your password, so set a password in Settings >
  Your account first, then come back." before asking for one.
- The customer DPA draft (`docs/legal/customer-dpa.md`, section 4) has a paragraph on Google sign-in for the
  lawyer to confirm; the served text is synced (`scripts/legal/sync-texts.mjs`).

**Tests:** `tests/unit/identity/google-sign-in.test.ts` (amr, the switch, addresses, the landing rules, the
callback with a mocked client, the start route, the password-step message), `tests/rls/google-sign-in.test.ts`
(trust, no fresh password, no admin portal, ban, revoked session, worker login, invites),
`tests/e2e/google-sign-in.spec.ts` (button hidden when off, shown when on, never on `/m` or `/admin`,
Settings > Your account). Google is never called.

Checked locally (16 Dec 2026): typecheck, lint and prettier on the diff; the whole unit suite (6,095);
`supabase db reset` with the migration; RLS: google-sign-in plus isolation, memberships, owners,
security-hardening, session, sole-owner-clock-link, solo-bank-change, platform-admins,
admin-customer-actions, data-export, bank-verification and super-admin; e2e on a production build:
google-sign-in, auth, password-trust, team-invites, owners and navigation at 390 and 1440.

## Claude defaults under the owner's delegation, 16 Dec 2026

1. **A Google sign-in doesn't close the solo path.** FP.3 closes the solo path for 14 days after an emailed
   sign-in link or a password reset, because those are recovery paths through the mailbox. A Google sign-in
   isn't a recovery path, so it doesn't close it. Setting or changing a password still does (as today).
2. **Linking to an existing login with the same address.** Supabase links a Google sign-in to an existing
   login with the same address automatically, and removes that login's unconfirmed identities first (its
   guard against pre-account takeover). The app can't refuse before Supabase links. It relies on that guard
   and on its own rules: a password set before the address was confirmed is never trusted (slice 1.13), a
   company name parked on the login is never used for a Google sign-up (`/create-company` asks again), and
   the Google address must be verified.
3. **A Google-only owner sets their first password by an emailed link**, the existing `/set-password` path,
   not inside the Google session ("Require current password" stays on in production and is skipped only for
   email-link sessions).
4. **Unlinking Google needs a trusted password**, even though email links always work.
5. **Mixed sessions don't count as Google.** A session counts as Google only when every amr method is
   `oauth`.
6. **No sign-in audit row.** The app doesn't audit sign-ins today (worker PIN sign-ins have their own
   counters), so none was added for Google.
7. **The start route is a GET link**, so the button works before scripts load; a forged start only sends
   the visitor to Google's own account chooser. Linking from Settings is a POST (a Server Action).

## Owner setup (all free)

Do these in order. Nothing changes on the live site until the last step.

1. **Google Cloud project.** At console.cloud.google.com, create a project (for example "Metalira Ops").
2. **OAuth consent screen** (APIs and services > OAuth consent screen, or Google Auth Platform > Branding):
   User type External; app name **Metalira Ops**; your support email; authorised domain
   **metaliratech.com** (the site is ops.metaliratech.com); scopes **openid**, **email** and **profile**
   only. Publish the app (moving it out of Testing) so anyone with a Google account can sign in.
3. **OAuth client** (Credentials > Create credentials > OAuth client ID): type **Web application**.
   Authorised JavaScript origin `https://ops.metaliratech.com`. Authorised redirect URI: your production
   Supabase project's callback, `https://<project-ref>.supabase.co/auth/v1/callback` (find `<project-ref>`
   in the Supabase dashboard's project settings; don't write it in the repo). Copy the client ID and
   client secret.
4. **Supabase dashboard > Authentication > Sign In / Providers > Google:** turn it on, paste the client ID
   and secret, save. Leave "Skip nonce check" off.
5. **Supabase dashboard > Authentication > URL Configuration:** Site URL `https://ops.metaliratech.com`;
   the redirect allow list includes `https://ops.metaliratech.com/auth/callback` (keep the entries already
   there).
6. **Supabase dashboard > Authentication > Sign In / Providers:** turn on **Allow manual linking** (for
   "Link Google" in Settings > Your account). Keep "Secure password change" and "Require current password
   when updating" on (FP.3).
7. **Vercel:** add `GOOGLE_SIGN_IN_ENABLED` = `true` (Production; not `NEXT_PUBLIC_`), then redeploy.
   To turn the button off again, remove it and redeploy.

## Security review (GS.1)

The `security-reviewer` brief (`.claude/agents/security-reviewer.md`) was applied to the whole diff by the
building agent itself: the subagent tool wasn't available in its session. The coordinator may run the
`security-reviewer` subagent on the pull request as well. No High.

- **M1, fixed:** `google_session_trusted` first asked only that *a* Google identity on the login had the
  login's own verified address. The access token doesn't say which identity opened the session, so someone
  holding a stolen session could link their own Google account straight through the Auth API (never
  reaching the app's callback) and later sign in with it as the victim, while the victim's own Google
  identity kept the check true. Now every Google identity on the login must be verified and on the login's
  address, in the database and in `googleIdentitiesUsable` (TS); the callback unlinks each Google identity
  with another address. Tests: RLS "another Google identity with another address", unit "needs every Google
  identity usable".
- **L1, accepted:** on the invite page the Google start carries `next=/join/<token>`, which Supabase keeps
  in its OAuth state (sent through Google). The token is single use, expires in 7 days, and is accepted
  only by a login whose confirmed address is the invited one, so seeing it gives nothing.
- **L2, accepted:** "Unlink Google" needs no fresh sign-in, so a stolen session could unlink the owner's
  Google. It leaves the password (unlinking is refused without one), and a stolen session can already do
  more than that.
- **L3, accepted:** the e2e test cookie (`ml_google_test`) turns the button on only where
  `GOOGLE_SIGN_IN_TEST=1`, `CI=true` and not Vercel, as the maintenance page's test scope; it only shows a
  button, and the database still decides every session.
- **L4, accepted:** the start route's cap (20 an hour per address) counts nothing without `x-real-ip`
  (local runs); Vercel always sets it.
- Checked, no change: `next` always goes through `safeNextPath`; PKCE binds the code to the browser that
  started (no login CSRF); the ban (AP.3), revoked sessions (9.0), sign-out everywhere and the FP.3 cancel
  link apply to Google sessions (RLS tests); `fresh_password_sign_in` and `platform_admin_role` refuse
  Google (RLS tests); worker logins are refused in the callback and the database; no secret is in
  `NEXT_PUBLIC_` or committed; no new table; the Google photo isn't stored in the app's tables.
