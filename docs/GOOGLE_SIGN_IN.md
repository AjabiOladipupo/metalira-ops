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

- `private.google_session_trusted()`: true only when the access token's amr has an `oauth` method and
  nothing but `oauth` and `totp`, the login is not a worker's phone login, its address is confirmed, it has
  a `google` identity, and every `google` identity has the login's own address (case-insensitive) and was
  marked `email_verified` by Google.
- `private.session_trusted()` restated from AP.3: a session with any `oauth` method counts only when
  `google_session_trusted()` holds, and never falls through to the account's password state; the 9.0 live-session check and the AP.3 ban check still come first, so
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
  Supabase's default Google scopes: openid, email, profile). `enable_manual_linking` stays `false`: a
  manager links Google by signing in with Google once with the login's own verified address, which
  Supabase links automatically. (Manual linking off guards only Supabase's `/user/identities`
  endpoints, not the `id_token` grant's `link_identity`; since GS.3 the database refuses any Google
  identity that isn't the login's own verified address. See "GS.3".)
- The switch: the server-only `GOOGLE_SIGN_IN_ENABLED`, exactly `true` (never `NEXT_PUBLIC_`). Off by
  default, so nothing shows until the owner has finished the setup below. The end-to-end build uses a test
  cookie on CI only (`GOOGLE_SIGN_IN_TEST`, as the maintenance page's spec).
- "Continue with Google" (Google's "G" mark drawn inline, a neutral button) on `/sign-in` (keeps `?next=`),
  `/sign-up` and the team invite page `/join/<token>` when signed out. Never on `/m` or `/admin`.
- `/auth/google` starts the flow (replaced in GS.2 by our own Google step, below): Supabase's `signInWithOAuth` with PKCE (the code verifier in this
  browser's cookies), back to `/auth/callback?next=…` on the same site. Capped at 20 starts an hour per
  visitor address (the email links' counter, its own hashed key).
- `/auth/callback` (shared with email links; a convenience only: the database is the boundary, and a
  Google sign-in that skips the callback, by Supabase's implicit flow, gets no more than the database
  allows; independent review L5) exchanges the code, applies the AP.3 ban check, then for a
  Google session `googleLanding` (`src/lib/auth/google.ts`):
  - a worker login is signed out ("Staff sign in on their phone…");
  - the Google address must be verified and be the login's own address, else signed out; a Google identity
    with another address is unlinked first;
  - on a first Google link, every owner of each company the login manages is emailed once (names and the
    address; after the response, inside the shared manager email caps, kind `google_linked`);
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
  - Google: every linked Google address, and "Unlink Google", which removes every Google identity (refused
    while no password stays). Not linked: "sign out and choose Continue with Google once, with the Google
    account that uses <your address>" (Supabase links the same verified address automatically).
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
5. **Mixed sessions.** A session counts as Google only when its amr has `oauth` and nothing but `oauth`
   and `totp` (independent review L4).
6. **No sign-in audit row.** The app doesn't audit sign-ins today (worker PIN sign-ins have their own
   counters), so none was added for Google.
7. **The start route is a GET link**, so the button works before scripts load; a forged start only sends
   the visitor to Google's own account chooser.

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
6. **Supabase dashboard > Authentication > Sign In / Providers:** keep **Allow manual linking OFF**
   (independent review L1; it doesn't stop every link, GS.3's database rule does). Keep "Secure password change" and "Require current password when updating"
   on (FP.3).
7. **Vercel:** add `GOOGLE_SIGN_IN_ENABLED` = `true` (Production; not `NEXT_PUBLIC_`), then redeploy.

**Turning Google off (independent review L2).** `GOOGLE_SIGN_IN_ENABLED` only shows or hides the button.
It does not stop Google sign-ins: someone can still start one against Supabase directly. The real switch is
in Supabase: **Authentication > Sign In / Providers > Google: off**. To stop Google sign-ins entirely, turn
the provider off there (and remove the Vercel variable to hide the button).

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

## Independent security review (16 Dec 2026)

The `security-reviewer` subagent reviewed PR #231 (head 4068ed5). Fixed in the same migration (not yet in
production), with tests:

- **H1, fixed.** In the restated `session_trusted`, a session with `oauth` that failed
  `google_session_trusted` fell through to the account's password state (`password_trusted`), which says
  nothing about how the session signed in. With manual linking on, someone holding one stolen session could
  link their own Google account through the Auth API, later sign in with it by Supabase's implicit flow
  (skipping `/auth/callback`) and be trusted for good. Now any `oauth` method means
  `google_session_trusted()` only. A Google session that isn't trusted also accepts no invite (42501).
  Tests: a login with a trusted password plus a second Google identity on another address is untrusted with
  amr `[oauth]` and `[oauth, totp]`, its password session still counts, and the invite is refused.
  Not done: requiring a `password` amr entry in the password branch. Twelve RLS test files and the
  server's own claims rely on that branch without an amr claim, and with the `oauth` branch closed it isn't
  needed for this attack; the email-link list is unchanged from AP.3.
- **M1, fixed.** Using an FP.3 or 9.5 cancel link (both mark `private.solo_bank_cancel_tokens.used_at`)
  now deletes every Google identity of that owner in the same transaction (trigger
  `solo_bank_cancel_tokens_drop_google`, ENABLE ALWAYS), beside ending their sessions and the password.
  The owner signs in with Google again afterwards and Supabase links it automatically (same verified
  address only). Owners are emailed when a Google account is first linked to a manager login
  (`src/server/identity/google-notices.ts`). Not done, recorded as a follow-up: the support desk's "sign
  out everywhere" and a password reset don't remove Google identities (both would need their functions
  restated; a reset that silently unlinks Google would also surprise owners who set their first password).
- **L1, done.** Manual linking is off (`enable_manual_linking = false`); "Link Google" and
  `linkGoogleAction` are removed; Settings explains linking by signing in with Google once. Owner setup step
  6: keep "Allow manual linking" OFF.
- **L2, done.** Documented above: the Supabase provider toggle is the real switch.
- **L3, done.** Settings lists every Google identity; Unlink removes each.
- **L4, done.** `totp` beside `oauth` counts as a Google session (SQL and TS), with tests.
- **L5, done.** The docs and tests treat the callback as a convenience; the RLS tests sign in by claims
  directly, as the implicit flow would.

Checked after the fixes: typecheck, lint and prettier on the diff; the whole unit suite (6,097);
`supabase db reset`; RLS google-sign-in, session, security-hardening, solo-bank-change, platform-admins,
bank-verification, memberships and owners (212); e2e google-sign-in and auth at 390 and 1440 (24).

### Re-review (16 Dec 2026, head 0457775)

H1 closed. One Medium and four Lows, fixed in the same migration:

- **M-R1, fixed.** Deleting a login's Google identities on a cancel by link didn't hold: Supabase links
  the same verified address again on the next Google sign-in, so whoever controls that Google account was
  trusted again during FP.3's 30-day closure. The boundary is now a per-login block in the database,
  `private.google_sign_in_blocks`, checked by `google_session_trusted()` through
  `private.google_sign_in_blocked()`. While a block stands, no Google session of that login is trusted: for
  30 days, and after that while any Google identity on the login was made since the block (since the third
  review: with no time limit, until the person turns it back on), until the person
  turns Google back on with `public.reenable_google_sign_in()` from a session where they typed their password
  in the last 5 minutes (`fresh_password_sign_in`, MLGS1 otherwise). Settings > Your account shows the block
  and a "Turn Google back on" form with the password (counted 5 in 15 minutes, as the other password steps).
  The cancel still deletes the Google identities as well. RLS test: cancel, a new Google identity with the
  same address is untrusted (also 31 days on), a stale password session can't turn it back on, a fresh
  one can, and Google is trusted again.
- **L-R4, done without restating those functions.** The block is also set by AP.5's "sign out everywhere"
  (a trigger on its platform log row, action `support.signed_out`) and by a password reset: a trigger on
  `auth.users` when an existing password is replaced within an hour of a recovery or sign-in link
  (`recovery_sent_at`). A Google-only login choosing its first password, and a change typed with the
  current password in Settings, don't block. RLS tests for both.
- **L-R1, done.** A trigger on `auth.identities` (provider `google`) records every new Google identity in
  `private.google_link_notices`, whatever path made it. The daily job `/api/cron/bank-detail-changes`
  (already wrapped by `cronRoute`) emails the owners through the same `notifyGoogleLinked` code and marks
  the row done. The callback still sends at once; both claim the same `claim_manager_email` ref per company
  and identity, so nothing goes twice.
- **L-R2, Claude default under the owner's delegation, 16 Dec 2026.** A cancel blocks the login of the owner
  who used the link (the token's owner), as FP.3's sign-out does. The change's requester isn't blocked: on
  the solo path it is that same owner, and a second approver's own login isn't the one in doubt.
- **L-R3, done.** A comment on `session_trusted`'s password branch says why it is safe, and
  `tests/unit/auth-providers.test.ts` pins the enabled sign-in providers in `supabase/config.toml` (email and
  Google only; anonymous sign-ins and manual linking off; no SAML or phone), so turning one on fails the
  test and forces a revisit.

Checked: typecheck, lint and prettier; the whole unit suite (6,101); `supabase db reset`; RLS google-sign-in
(17), session, security-hardening, solo-bank-change, bank-verification, platform-admins, admin-support,
memberships; e2e google-sign-in and auth at 390 and 1440 (24).

### Third review (16 Dec 2026, head 2c02e9e)

Clean for High and Medium. Four Lows, fixed in the same migration:

- **L1, fixed.** The support sign-out and password-reset blocks lapsed after 30 days (they don't delete
  identities, and the old identity predates the block). The block now has no time part for any cause: a
  login's Google sessions are untrusted while `re_enabled_at is null or re_enabled_at < blocked_at`, until
  the person turns Google back on in Settings > Your account with their password. `blocked_until` is gone.
  RLS: 31 days after a recovery-triggered block with the old identity, still untrusted; after a
  fresh-password re-enable, trusted.
- **L2, fixed.** The `auth.identities` notice trigger swallows its own failure (a warning), so a notice
  never breaks a Google sign-in. The `auth.users` password-reset trigger still fails closed. Comments on
  both say why neither is ENABLE ALWAYS (replica-mode writes are restores, not sign-ins or resets).
- **L3, fixed.** `google.blocked` and `google.reenabled` audit rows (entity `profiles`, the login's id;
  `after` holds only the cause) in each company the login manages, from the block helper and
  `reenable_google_sign_in`, as MC.3 does. RLS test.
- **L4, done.** docs/ADMIN_PORTAL.md (AP.5 "Sign out everywhere") and the support desk's confirmation
  text say it also turns off Sign in with Google for that login until they turn it back on with their
  password.

Checked after the third review: typecheck, lint and prettier; the whole unit suite (6,101); `supabase db
reset`; RLS google-sign-in, session, solo-bank-change, admin-support and audit-reserved (84); e2e
google-sign-in and auth at 390 and 1440 (24).

CI fix (16 Dec 2026): every security-definer function the migration makes lives in `private`, with a public
security-invoker wrapper of the same signature (`reenable_google_sign_in`, `my_google_sign_in_block`, and
the coordinator's move of the two outbox functions), as `tests/rls/isolation.test.ts` requires; the audit
test orders rows by time. Full RLS suite locally: 162 files, 5,064 tests passed.

## GS.2 own Google step (owner, 16 Dec 2026: "Go with our own Google step, build and merge")

**Why.** GS.1 sent people through Supabase's hosted Google page, so Google's consent screen said "to
continue to `<project-ref>.supabase.co`". The owner wants it to name **ops.metaliratech.com** (and, after
Google's brand verification, which needs every authorised domain to be Metalira's own, "Metalira Ops").

**What changed (no migration).**

- `/auth/google` (same URL, same `intent`, `next` and invite handling, same 20-an-hour cap per address)
  now goes straight to Google (`accounts.google.com/o/oauth2/v2/auth`): authorisation code flow, scope
  `openid email profile`, `prompt=select_account`, a fresh random `state`, PKCE with S256, and a nonce.
  The state, the raw nonce, the PKCE verifier, `next` and the intent are kept in one cookie,
  `ml_google_flow`: sealed with AES-256-GCM under a server-only subkey of the personal data key
  (`google-oauth-flow`), httpOnly, SameSite=Lax, Secure on https, path `/auth/google`, 10 minutes.
  The redirect URI is `NEXT_PUBLIC_APP_URL` + `/auth/google/callback`; only off Vercel (local runs and
  CI) may it fall back to the request's own origin, so a forged Host header never picks it.
- `/auth/google/callback` (new, on our domain): opens the cookie (refused if missing, altered or older
  than 10 minutes), compares `state` in constant time, clears the cookie whatever happens, answers
  Google's `error` plainly ("Google sign-in was cancelled" for `access_denied`), swaps the code for
  tokens at `oauth2.googleapis.com/token` on the server (client secret and PKCE verifier, 10-second
  timeout), then calls Supabase's `signInWithIdToken({ provider: "google", token, nonce, access_token })`
  with the cookie-writing server client, so the session lands in our cookies. Then exactly GS.1's landing
  runs (`finishGoogleSignIn`: worker refusal, every Google identity verified and on the login's own
  address, invite address match, no-access, `/create-company`, photo link cleared, owners' first-link
  email) and the browser goes to `next` through `safeNextPath`. A session that somehow isn't a Google one
  is signed out. No code, token, nonce, state or address is logged (failures log an HTTP status or an
  error name only).
- **The nonce.** Google gets the SHA-256 of the raw nonce in lower-case hex; Supabase gets the raw nonce.
  Supabase Auth (GoTrue's `id_token` grant, `internal/api/token_oidc.go`) hashes the raw nonce it is
  given the same way and refuses the token unless it equals the token's `nonce` ("Nonces mismatch"); it
  also checks Google's signature and issuer and that the token's audience is one of the Google provider's
  client IDs. So a token minted for another site, or replayed without its raw nonce, is refused.
- **The session's `amr` is unchanged.** GoTrue's `id_token` grant issues the session with
  `models.OAuth`, the same `oauth` amr method as GS.1's hosted flow, so every GS.1 database rule applies
  as it is: trusted only through `private.google_session_trusted()`, the per-login Google block, never
  `fresh_password_sign_in`, never `platform_admin_role`. No migration was needed.
- **Credentials.** Server-only `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` (never
  `NEXT_PUBLIC_`), read only in `src/server/identity/google-oauth.ts` (pinned by
  `tests/unit/google-oauth-boundary.test.ts`). They are the same values the Supabase Google provider
  holds. The button shows only when `GOOGLE_SIGN_IN_ENABLED` is `true` **and** both are set, so a deploy
  before they are added hides Google (it pauses) rather than breaking it.
- `signInWithOAuth` is no longer called anywhere in the app (pinned by the boundary test). The
  Supabase Google provider stays on: `signInWithIdToken` needs it. **Supabase's own `/authorize`
  endpoint still works** for anyone who calls it directly, and `/auth/callback` still applies GS.1's
  landing to such a return; as before, the database rules are the boundary, not the app's routes.
- **Turning Google off** is unchanged: the Supabase provider toggle stops every Google sign-in (ours and
  Supabase's own endpoint); removing the Vercel variables only hides the button and stops our routes.
- Vercel previews: Google sign-in works only on the domain registered with Google
  (`https://ops.metaliratech.com/auth/google/callback`), so it doesn't work on preview URLs.
- CSP: the start is a link and the redirects are navigations, so `form-action 'self'` and the rest of the
  report-only policy need no change.

**Tests.** `tests/unit/identity/google-own-step.test.ts` (start: switch and client checks, Vercel without
an app URL, the configured redirect URI, Google's URL with state, S256 challenge and hashed nonce, the
sealed cookie's attributes and contents, fresh values each time; the sealed flow: altered, foreign-key,
expired and far-future cookies; callback: no cookie, state mismatch, expired cookie, Google's errors, the
switch off, token exchange failures (HTTP error, no ID token, timeout, bad JSON), success calling
`signInWithIdToken` with the raw nonce and landing on `next`, Supabase refusing the token, a non-Google
session signed out; nothing secret logged), `tests/unit/google-oauth-boundary.test.ts`, and two e2e checks
in `tests/e2e/google-sign-in.spec.ts` (the callback refuses without its cookie; the start refuses without
the OAuth client even with the test cookie). Google and Supabase production are never called.

### Owner steps for GS.2 (all free)

1. **Google Cloud > Google Auth Platform > Clients > the "Metalira Ops" web client:** add the Authorised
   redirect URI `https://ops.metaliratech.com/auth/google/callback`. Keep the Supabase one
   (`https://<project-ref>.supabase.co/auth/v1/callback`) until you have checked a Google sign-in works
   after step 4, then remove it.
2. **Google Auth Platform > Branding:** after the switch-over is checked, remove `<project-ref>.supabase.co`
   from the authorised domains (keep `metaliratech.com`).
3. **Supabase > Authentication > Sign In / Providers > Google:** keep it **on**. Make sure the web client's
   Client ID is in the "Client IDs" field (it already is from GS.1; Supabase accepts ID tokens only for
   the client IDs listed there). Keep **"Skip nonce check" OFF**.
4. **Vercel:** add `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` (Production; the same values
   as in Supabase; not `NEXT_PUBLIC_`), then redeploy. Until both are set, "Continue with Google" stays
   hidden.
5. **Optional, for "Metalira Ops" on Google's screen:** verify `metaliratech.com` in Google Search Console,
   then submit the branding (app name and logo) for verification in Google Auth Platform > Branding.

### Claude defaults under the owner's delegation, 16 Dec 2026 (GS.2)

1. The flow cookie is sealed with a subkey of the personal data key (as the report and export links)
   rather than a new secret, so there is nothing new to set.
2. 10 minutes for a flow; a second start in the same browser replaces the first (the older tab then
   fails with "Google sign-in didn't finish").
3. Google's `access_denied` gets its own plain message ("Google sign-in was cancelled"); every other
   failure says "Google sign-in didn't finish".
4. Google's access token is passed to Supabase with the ID token (so Supabase checks its `at_hash`); it
   is never stored or logged by the app.
5. No migration: the `id_token` grant records `oauth`, as GS.1's flow did.
6. `/auth/callback` keeps handling a Google return from Supabase's own endpoint (nothing in the app
   starts one), so a sign-in started that way still gets GS.1's landing rules.

Checked locally (16 Dec 2026): typecheck, lint and prettier on the diff; the whole unit suite (331 files,
6,117 tests); `supabase db reset`; the full RLS suite including isolation (162 files, 5,064 tests); e2e on a
production (webpack) build: google-sign-in and auth at 390 and 1440 (28). No live Google sign-in was tried
(no Google client in the test build). The coordinator runs the independent security review.

## GS.3 identity guard (GS.2 independent security review L1 and L2, 17 Dec 2026)

**L1, fixed.** "Allow manual linking" off only guards Supabase Auth's `/user/identities` endpoints. Its
`id_token` grant with `link_identity: true` and any valid access token of the login links a Google identity
straight to that login (GoTrue's `linkIdentityToUser`), so someone holding a stolen manager session and a
Google ID token for our client could attach their own Google account. GS.1's `google_session_trusted`
already gave such a login no trusted session, but the victim's own Google sign-in stopped working until
it was unlinked. Migration `20261217100000_google_identity_guard.sql` now refuses the write itself:

- `auth_identities_google_guard` (BEFORE INSERT) and `auth_identities_google_guard_update` (BEFORE UPDATE
  of `identity_data`, `user_id`, `provider`) on `auth.identities`, for `provider = 'google'`, run
  `private.google_identity_guard()` (security definer, `search_path = ''`, no execute for anyone). A
  Google identity is written only when Google marked the address verified (`email_verified` JSON `true`
  or `"true"`), `lower(trim(identity_data.email))` equals `lower(trim(auth.users.email))` (as
  `google_session_trusted` compares them) and the login's address is confirmed. Otherwise
  `MLGS2` "This Google account doesn't match the sign-in address". Supabase Auth answers the sign-in
  with an error and the callback shows "Google sign-in didn't finish" (unchanged).
- **How Supabase Auth orders a Google sign-in** (GoTrue `createAccountFromExternalIdentity`, used by
  the `id_token` grant and the hosted callback, one transaction): a new sign-up inserts the
  `auth.users` row (unconfirmed), then the identity, and only then confirms the login, because Google
  verified the address. So `auth_users_mark_created` (AFTER INSERT on `auth.users`) records the new
  login's id in a transaction-local setting, and the guard accepts an unconfirmed login only when it was
  made in the same transaction. Auto-linking to an existing login inserts the identity against that
  login, then confirms it if it wasn't: accepted only for an already confirmed login. A repeat sign-in
  updates the identity's `identity_data` with Google's current claims: the same check, so an unchanged
  sign-in passes and a Google account whose address changed away from the login's is refused.
- Cases covered by `tests/rls/google-identity-guard.test.ts`, written as `supabase_auth_admin` in
  GoTrue's order: a new Google sign-up (passes), auto-linking with the same verified address (passes),
  another address (refused, also beside the login's own Google identity), an unverified or missing
  address (refused), an existing unconfirmed login (refused), a repeat sign-in (passes), a Google
  address change or a move to another login (refused), replica mode (skipped). GS.1's tests that need
  a mismatched Google identity write it in replica mode, as a row from before GS.3 or a restore, which
  `google_session_trusted` still refuses.
- Not ENABLE ALWAYS: replica-mode writes are restores and the restore-drill copies (9.1), which must
  copy `auth.identities` as they are (as GS.1's triggers on auth tables).

**L2, recorded.** After GS.2 the app never calls Supabase's hosted `/authorize`, but it still works for
anyone who calls it directly (the Supabase Google provider must stay on for `signInWithIdToken`). The
database rules (`google_session_trusted`, the per-login block and now the identity guard) are the
boundary, not the app's routes. **Owner:** Google branding is verified as "Metalira Ops" and the
switch-over is done (17 Dec 2026); once a Google sign-in through ops.metaliratech.com has been checked,
remove the Supabase redirect URI (`https://<project-ref>.supabase.co/auth/v1/callback`) from the web
client in Google Auth Platform > Clients (GS.2 owner step 1). The hosted flow then fails at Google.

### Claude defaults under the owner's delegation, 17 Dec 2026 (GS.3)

1. An existing login whose address was never confirmed can't add Google: someone who started an email
   sign-up and never used the link confirms it first (or a stranger may have signed the address up with
   a password). Supabase Auth would otherwise confirm it from Google's verified address.
2. A login whose address changed (Settings or support) keeps its old Google identity, which no longer
   signs in (refused at the repeat sign-in's update, as `google_session_trusted` refuses it); the person
   unlinks it in Settings > Your account and signs in with Google again.
3. The refusal is one plain message ("Google sign-in didn't finish"): Supabase Auth returns its own
   generic error for a refused database write, so the app can't tell this refusal from any other.
4. The migration doesn't check or remove identities already in the database: GS.1's callback removes
   a mismatched one at sign-in, and any that remained still gives no trusted session
   (`google_session_trusted`) and is refused at its next sign-in's update.

Checked locally (17 Dec 2026): typecheck, lint and prettier on the diff; the whole unit suite (331 files,
6,117 tests); `supabase db reset`; the full RLS suite including isolation (163 files, 5,073 tests); e2e on
a production (webpack) build: google-sign-in and auth at 390 and 1440 (28). No live Google sign-in was
tried. The coordinator runs the independent security review.

### Independent security review of GS.3 (17 Dec 2026)

No High or Medium. Neither trigger can break ordinary sign-ups or sign-ins: the AFTER INSERT on `auth.users` only sets a
transaction-local setting, and the guard fires only for `provider = 'google'` (email identities, deletes and user
deletion cascades are untouched). The transaction-local setting can't be spoofed by a client (no client writes
`auth.identities`; PostgREST doesn't expose `set_config`), and a refusal leaks no address (MLGS2, a generic error from
Supabase Auth, the callback logs only the error code). Lows, handled as follows:

- **L1 and L2, accepted and documented:** a login whose own address was never confirmed, and a brand-new Google sign-up
  whose Google address isn't verified, now get "Google sign-in didn't finish" (Supabase Auth returns a generic error, so
  the app can't show a more specific one). What to tell the person: confirm the address from the email Metalira sent, or
  ask for an emailed sign-in link, then use Google.
- **L3, documented:** after a manager changes their login email, their old Google identity no longer signs in. They
  unlink Google in Settings > Your account and sign in with Google again under the new address.
- **L4, checked before merging:** a read-only production query found 0 of the 2 existing Google identities that would be
  refused at their next sign-in (address, verified flag and confirmed login all match).
