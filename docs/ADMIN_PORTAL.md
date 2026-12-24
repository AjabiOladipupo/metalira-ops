# Metalira admin portal

The admin portal is Metalira's own back office: the developer (the owner of Meta Lira Technology LTD)
and the staff they add sign in to see every customer company, provision accounts, see each company's
health and subscription, switch modules, extend subscriptions, and suspend or ban fraudulent
companies, without ever viewing personal data. It lives at `/admin` in the same app, apart from the
customer app (`/app`) and the worker app (`/m`).

## Owner decisions (13 Dec 2026)

Recorded as the owner gave them.

1. **Modules.** Adding a module switches it on for the company straight away. Removing it turns it
   off, and the company's owner can't turn it back on. Nothing is deleted.
2. **Ban.** Nobody in a banned company can sign in, workers included. The company's owner is emailed.
   Data is kept and deleted on the usual closure schedule (9.2): 12 months from DR.1 (owner, 18 Dec 2026; it was
   3 months). A ban can be lifted.
3. **No looking inside.** Admins never look inside a customer account: no impersonation, ever, and no
   viewing of customer screens.
4. **Merges.** Standing merge approval for AP.1 to AP.5 once CI is green and the money and security
   reviews are addressed.
5. **Second-admin confirmation (update 1).** Once more than one admin is active, adding an admin,
   changing an admin's role, removing an admin (and, in AP.3, a ban) needs a second, different admin
   to confirm. With only one admin it applies at once.
6. **Support staff are invited (update 2).** Support desk staff are Metalira employees an owner admin
   adds from `/admin/admins` with the Support role. Adding works for an address with no login: the
   person gets an invite, sets a password and sets up TOTP on the first visit. The invite works for
   7 days; one waiting invite an address; resend and cancel; all logged; the second-admin rule still
   applies. Owner admins can do everything support can.
7. **The first admin's login** currently owns the pilot company. The owner will transfer that
   company's ownership to another email, after which that login is admin-only. The refusal on a
   company the admin belongs to stays regardless.
8. **Plan additions ("Add them all", update 1):** AP.2 adds an at-risk list and monthly customers lost
   with reasons; AP.3 adds customer labels; AP.4 adds per-company feature off-switches and a
   maintenance page switch. **AP.5 Support desk** ("Support desk only"): see the slices below.
9. **Revenue on the overview (update 3, AP.2):** see AP.2 below.

## Claude defaults under the owner's delegation (13 Dec 2026)

Each is "Claude default under the owner's delegation, 13 Dec 2026", for the owner to confirm or change.

- The portal is at `/admin` in the same app and deployment.
- Admins never see worker names, pay, payslips, bank details, ID numbers, locations or selfies:
  company-level details and counts only, plus the customer owner's name and email for contact.
  AP.5's support desk shows only the looked-up person's name, email and role.
- A platform admin's login may also be a member of a customer company, but admin actions on a company
  the admin belongs to are refused (`MLPAC`, `private.platform_admin_assert_outside`, built in AP.1
  for AP.3 onwards).
- Lira is never involved: every portal function refuses the Lira channel (`MLPA0`), and there is no
  Lira tool or card for it.
- Every admin action is written to the insert-only platform log; from AP.3 every action on a company
  is also written to that company's own `audit_log` with the actor shown as "Metalira support".
- Roles: **owner** (everything, manages the admin team, can do everything support and billing can),
  **support** (read, support desk, notes, extend trials), **billing** (read, plans, discounts, credit
  notes, extend), **read_only** (read; can confirm another admin's request).
- Admin rows are history: a role change closes the old row and adds a new one; nothing is deleted.
- An admin may not change their own access (`MLPA4`); another owner does it.
- Who confirms: any other active admin, any role, never the person who asked. The admin a request is
  about may confirm only their own removal or their own move down (owner 3, billing and support 2,
  read only 1); never an add, a move up or a sideways move for themselves. This keeps a two-admin
  team from getting stuck (with two admins the other one is the only possible second person).
- A waiting request lapses after 7 days. The person who asked withdraws it; any other admin declines
  it. At the confirmation every check runs again, and the person who asked must still be an owner.
- Every add is an invite, even for an address that already has a login: the person must open the
  emailed link, sign in as that address and pass the TOTP step, so nobody becomes an admin without
  showing they hold the inbox and the password.
- The invite token is made on the server and only its sha256 reaches the database, through a function
  only the secret key may call; no admin ever holds a token, so nobody can plant one. Resend stops the
  old link at once and makes a new one with a fresh 7 days, at most 5 links an invite, and only while
  the invite is still live (an expired invite needs a new add, with its own confirmation). Cancelling
  an invite needs no second admin (it takes access away).
- An address with no login chooses its password on the join page; the server makes the login with
  the secret key, marks the address confirmed (the link proves the inbox) and the password trusted
  (slice 1.13). An address that has a login signs in with its own password; the join page never sets
  a password for an existing login.
- Worker app logins can never be admins (`MLPA2`).
- Sign-in uses 9.0's password attempt counter (the same limits as the manager sign-in). A login that
  isn't an admin gets the same line as a wrong password and is signed out of that browser only.
- An admin counts only on a password session with a TOTP code checked in that session (aal2, and
  `password` in the token's `amr`): an emailed sign-in link never opens the portal, even with a code.
- A lost authenticator: an owner admin removes and re-adds the person (who sets up a new code). No
  self-service reset.
- Idle timeout: the project's JWT expiry stays as it is (900 seconds, project-wide, not changed). The
  portal checks the session with the database on every request (`private.session_trusted`, 9.0), so a
  session signed out elsewhere stops at once. The owner may turn on Supabase's session inactivity
  timeout (Authentication > Sessions, Pro plan), which applies to every login.

## Access

Every check runs in the database, in every function, as the signed-in person (publishable key, their
session), and again in the app (the portal layout, each page and each Server Function):

- `private.platform_admin_role()`: the caller's active role when `private.platform_admin_session_ok()`
  (aal2 and `password` in `amr`) and `private.session_trusted()` (9.0: a revoked session counts for
  nothing), else null.
- `private.platform_admin_role_can(role, capability)` and `private.platform_admin_has(capability)`:
  `read` and `confirm` (every role), `manage_admins` (owner), `support` (owner, support), `billing`
  (owner, billing), `extend` (owner, support, billing), `suspend` (owner). The same table is
  `src/lib/admin/roles.ts`, pinned to the database by `tests/rls/platform-admins.test.ts`.
- `private.platform_admin_assert(capability)`: refuses Lira (`MLPA0`) and anyone without the
  capability (`MLPA1`).
- `platform_admin_me()` returns the caller's role at any level (or null), so the sign-in page can tell
  "not an admin" from "needs a code". It reveals only the caller's own role.

Sign-in: `/admin/sign-in` (email and password) → `/admin/mfa/enroll` (first time: QR code and key,
then a code) or `/admin/mfa/verify` (a code) → `/admin`. TOTP is on in `supabase/config.toml`
(`[auth.mfa.totp]`); **the owner confirms it is on in production** (Supabase dashboard, Authentication >
Multi-factor: TOTP is on by default).

## Tables (migration `20261213100000_platform_admins.sql`)

All in schema `private`, with no grants to `anon`, `authenticated` or `service_role`: no customer
role can read them, and the Data API can't reach them. No `organisation_id` column on purpose
(`subject_organisation_id` has no foreign key), so 9.2's company deletion leaves them, as
`private.metalira_sales_ledger` (9.4). Every trigger that fires on DELETE carries 9.2's bypass
(`NOT private.deleting_company()`); each table has a no-truncate guard (`MLTRN`).

| Table | What | Kept how |
|---|---|---|
| `platform_admins` | One row per time a login held an admin role: role, added by, the request and invite behind it, closed (`removed_at`, `removed_by`, `removed_reason` removed or role_changed). One open row a login. No foreign key to `auth.users`: history outlives a login. | Closed once, never changed otherwise or deleted (`MLPAE`). |
| `platform_admin_requests` | A change waiting for a second admin: add (an email), change_role or remove (a login), who asked, the outcome (confirmed, withdrawn, declined), who decided. | Decided once (`MLPAE`). |
| `platform_admin_invites` | An add that applied: email, role, who invited, the token's sha256 (set by the server only), whether a link is owed, issued, expires (7 days from the link), sends (at most 5), accepted (by which login) or cancelled (cancelled or expired). One open invite an address. | What was asked never changes; ends once (`MLPAE`). |
| `platform_admin_actions` | The platform log: actor (null only for the bootstrap and the server's link issue), action, company (`subject_organisation_id`, from AP.2), target login and address, before, after, reason. | Insert-only (`MLPAD`). |

## Functions

Definers in `private`, invoker wrappers in `public` (the app calls the wrappers):

| Function | Who | What |
|---|---|---|
| `platform_admin_me()` | signed in | The caller's role at any level, or null. |
| `platform_admins_list()` | read | Active admins with email, name, role, since, added by. |
| `platform_admin_invites_list()` | read | Open invites (expired ones marked), never the token. |
| `platform_admin_requests_list()` | read | Waiting requests, whether the caller may confirm. |
| `platform_admin_actions_list(limit, before)` | read | The log, newest first, 1 to 200 a page. |
| `platform_admin_add(email, role)` | owner | Applied at once (one admin: an invite) or waiting for a second admin. Returns `{status, request_id, invite_id}`. |
| `platform_admin_change_role(user_id, role)` | owner | Same rule. Never oneself, never the last owner. |
| `platform_admin_remove(user_id)` | owner | Same rule. Never oneself, never the last owner. |
| `platform_admin_confirm(request_id)` | any other admin | Checks everything again, applies. Returns `{invite_id}` for an add. |
| `platform_admin_cancel(request_id)` | any admin | Withdrawn by the asker, declined by another. |
| `platform_admin_invite_resend(invite_id)` | owner | Stops the old link; the server issues a new one. |
| `platform_admin_invite_cancel(invite_id)` | owner | Ends the invite. |
| `platform_admin_invite_accept(token_hash)` | the invited address at aal2 | Adds the admin row. One generic refusal (`MLPAF`). |
| `platform_admin_record_sign_in()` | read | Logs `session.started` after the code step. |
| `platform_admin_invite_issue(invite_id, token_hash)` | secret key only | Sets the link's hash and its 7 days, counts the send. |
| `platform_admin_invite_lookup(token_hash)` | secret key only | What a live link opens, for the join page. |
| `private.bootstrap_platform_admin(email)` | database owner only | The first owner (below). |
| `private.platform_admin_assert_outside(organisation_id)` | definers (AP.3 on) | Refuses a company the admin belongs to (`MLPAC`). |

## Refusals

| Code | Meaning |
|---|---|
| `MLPA0` | Lira is never used in the admin portal. |
| `MLPA1` | Not an admin with this capability now (not an admin, aal1, an email-link session, a revoked session, or a role that can't). |
| `MLPA2` | Not a valid address, or a worker app login (never an admin); the bootstrap's address has no manager login. |
| `MLPA3` | That login is already an admin. |
| `MLPA4` | Another admin must change your own access. |
| `MLPA5` | The last owner can't be removed or given another role. |
| `MLPA6` | That login is not an admin. |
| `MLPA7` | Not a role, or the same role. |
| `MLPA8` | A change or invite for this person is already waiting. |
| `MLPA9` | That request is no longer waiting (decided, lapsed after 7 days, or the asker is no longer an owner). |
| `MLPAA` | A second, different admin must confirm this. |
| `MLPAB` | Only the database owner adds the first admin, and only while there is none. |
| `MLPAC` | You belong to this company, so another admin must do this (AP.3 on). |
| `MLPAD` | The platform log is insert-only. |
| `MLPAE` | Admin rows, requests and invites are kept as history. |
| `MLPAF` | That invite can no longer be used (unknown, used, cancelled, expired, wrong login, not at aal2). |
| `MLPAG` | An invite was sent 5 times. |
| `MLPAH` | An owner added 10 admins in the last 24 hours (review L6). |
| `MLPAI` | No such company (AP.2, the customer page). |
| `MLPAJ` | Give a reason: 3 to 500 characters, plain text, no account or ID numbers (AP.3). |
| `MLPAK` | The trial can't be extended: 1 to 90 days, only before the first paid period, at most 365 days from its start. |
| `MLPAL` | 20 companies set up by this admin in 24 hours. |
| `MLPAM` | That module change can't be made: already so, or Shifts and Payroll need People. |
| `MLPAN` | Already suspended or banned, neither, or banned or closing (lift the ban first). |
| `MLPAO` | That label can't be added or removed (already on, not on, 10 custom labels, not plain text). |
| `MLPAP` | A note is 1 to 2,000 characters with no account or ID numbers. |
| `MLPAQ` | That payment isn't waiting for review. |
| `MLPAR` | That invoice isn't this company's, or it already has a credit note. |
| `MLPAS` | A new company's details are wrong (name, business type, owner, trial length, modules). |
| `MLPAT` | No owner invite to send (the company has an owner, is banned, wasn't set up here, or 5 sends today). |
| `MLPAV` | A discount is 0% to 100%, and different from the one now. |
| `MLPAW` | 6 suspensions and lifts a company in 24 hours (review L8; a ban is never held back, re-review L-c). |
| `MLPAX` | An announcement's details are wrong: title 3 to 80, message 1 to 500, plain text (no HTML, links or ID numbers), info or warning, every company or 1 to 50 real ones, starting within 30 days and ending within 90 days of its start (AP.4). |
| `MLPAY` | That feature switch can't be made: not a feature on the list, or already so (AP.4). |
| `MLPAZ` | The maintenance page can't be switched so: a plain-text message of 3 to 300 and an end time within 7 days, or it is already off (AP.4). |
| `MLPX1` | 5 announcements are already live or scheduled (AP.4; the MLPA range ends at MLPAZ). |
| `MLPX2` | The customer list was exported 10 times by this admin in the last hour (AP.4). |
| `MLPX3` | That announcement is already withdrawn or over (AP.4). |
| `MLPX4` | 60 support desk look-ups by this admin in the last hour (AP.5). |
| `MLPX5` | A look-up needs an exact email address or staff ID (AP.5). |
| `MLPX6` | That person can't be changed from the support desk: not in this company, a Metalira admin's login, or the fix doesn't apply to that kind of login (AP.5). |
| `MLPX7` | No invite support can send again: expired, accepted or cancelled, for an owner, super admin, Admin, HR or Finance role (a custom role holding Admin, HR or Finance included), already signed up, no email address, never invited, or a banned company (AP.5, review M1). |
| `MLPX8` | Sign-in isn't locked (AP.5). |
| `MLPX9` | A worker's PIN is held after 3 lockouts in 24 hours: a new PIN from an HR invite (AP.5). |
| `MLPXA` | A support limit: 30 fixes an hour an admin; for one login 3 password links, 2 sign-in unlocks or 3 sign-outs in 24 hours; one worker invite a worker a day; or the company's invite and email caps (AP.5). |
| `MLMO5` | (Customer app) Metalira support turned this module off; the company's owner can't turn it back on. |
| `MLFK1` | (Customer app) A feature paused by Metalira support for the company (AP.4). |

## Adding the first admin

The first owner admin is added once, in the production SQL editor, by the main session, after this
migration is in production and the owner has signed in to the app at least once with the login's
password (the MFA verification attempt hook is not a prerequisite: see "For the owner"). It is refused for every API role, for any signed-in caller and once any admin exists:

```sql
select private.bootstrap_platform_admin('<the owner''s login email>');
```

No real address is written in the repo. The owner then opens `/admin/sign-in`, signs in with that
login's password and sets up an authenticator app. Everyone after is added from `/admin/admins`.

## Routes and screens (AP.1)

| Route | What |
|---|---|
| `/admin/sign-in` | Email and password (9.0's attempt counter); not an admin → the wrong-password line. |
| `/admin/mfa/enroll` | First code set-up: QR code and key from Supabase Auth, then a code. |
| `/admin/mfa/verify` | A code from the authenticator app. "Use another login" signs out. |
| `/admin/join/<token>` | The emailed link (a route, review M1): puts the token in an httpOnly cookie on `/admin` (30 minutes) and sends the browser to `/admin/join`, so the token leaves the address bar at once. |
| `/admin/join` | The invite: sign in (address with a login) or choose a name and password (none), then the code step accepts the invite. |
| `/admin` | Overview (AP.2): status tiles, at-risk list, sign-ups and customers lost, Lira questions, revenue for owner and billing admins. |
| `/admin/customers` | Customer list (AP.2): search, filters, health, at risk, 50 a page. |
| `/admin/customers/<id>` | One customer (AP.2): company details, owner contact, subscription, counts; from AP.3 its actions by capability. |
| `/admin/customers/new` | Set up a company (AP.3, owner admins). |
| `/admin/payments` | Subscription payments waiting for review, Mark as reviewed (AP.3, owner and billing admins). |
| `/admin/admins` | The team, waiting requests (Confirm, Withdraw or Decline), invites (Resend, Cancel), Invite an admin. Owner admins change the team; others read it. |
| `/admin/activity` | The platform log, newest first, 50 a page (Older, Newest). |
| `/admin/support` | Support desk (AP.5, owner and support admins): choose a company, find one person by exact email or staff ID, sign-in status and fixes; the company's problems. |

The portal has its own shell (sidebar at 1440px, a wrapped menu at 390px) per `docs/DESIGN_SYSTEM.md`;
Customers is live from AP.2. Every portal page is `noindex`, outside the sitemap and disallowed
in `robots.txt`; 9.0's security headers and CSP cover it (they apply to every route). The proxy
refreshes the session on `/admin` and leaves the decisions to the portal's layout.

## Tests (AP.1)

- `tests/rls/platform-admins.test.ts`: customer roles and the secret key read none of the tables;
  the bootstrap is refused to every API role and once an admin exists; the role at any level from
  `platform_admin_me`; aal1, email-link and revoked sessions refused; a real Supabase Auth TOTP
  enrolment reaching aal2; one admin applies at once, two need a second admin; invites issued by the
  server only, accepted only by the invited address at aal2 (with and without a login before), used
  once, resent, cancelled, expired, capped at 5; own move down confirmed by the person, never a move
  up; the last owner kept at request and confirmation; worker logins refused; Lira refused; the log
  and history guards; no `organisation_id` column; the own-company refusal; the role table equals
  `src/lib/admin/roles.ts`.
- `tests/unit/admin/admin-portal.test.tsx`: roles, every refusal code has a line, every logged action
  has a label, the invite token and its hash, the invite email, robots and the proxy.
- `tests/e2e/admin-portal.spec.ts`: sign in, set up TOTP (codes made with Node crypto in
  `tests/e2e/helpers/totp.ts`), reach the portal, the team and the log, sign out and back in with a
  code; a non-admin gets the wrong-password line; `noindex`.

## Slices

### AP.1 Access and the admin action log (built)

Everything above.

### AP.2 Overview and customers (read only, built: see "What AP.2 built")

- Overview: companies by status (trial, trial ending in 7 days, paying, past due, grace, read-only,
  suspended, banned, closing), sign-ups by week and month, Lira use by month (questions, counts only).
- **Revenue (owner, update 3), owner and billing admins only:** money collected to date and per month
  from Metalira's own sales ledger and subscription payments, net of credit notes, VAT shown apart;
  current monthly recurring revenue from running paid subscriptions (annual plans counted as 1/12),
  by plan and by month; Lira pack income apart; trials and test accounts left out. Integer kobo,
  `formatNaira()` at the edge.
- **At-risk list (update 1):** companies whose sign-ins or clock-ins dropped sharply against their own
  recent weeks, or with a subscription payment overdue.
- **Customers lost (update 1):** a monthly count of companies that closed or cancelled, with the
  reason captured when a company closes or cancels (a new reason field on the closure and
  cancellation flows).
- Customer list with a health score (sign-ins, clock-ins, invoices, payroll runs in the last 30 days;
  counts only), search and filters. Customer page: company details, owner's name and email for
  contact, plan, subscription status and invoices, modules, counts (workers, managers, sites), last
  activity dates. Read only. Nothing about any person but the owner's name and email.

### AP.3 Provision and act on a company (built: see "What AP.3 built")

- Provision a company: name, business type, owner name and email (an invite), trial or plan, modules,
  test-account flag.
- Subscription actions: extend the trial or give free days, change plan, a discount through the
  existing `set_subscription_discount`, a credit note, clear payments to review.
- Module entitlements: Shifts, People, Payroll, Lira, Projects, Revenue, Costs, Stores, as new
  admin-locked switches (owner decision 1).
- Suspend (read-only) and ban (sign-in blocked everywhere, workers included; owner decision 2); a ban
  needs a second admin (owner decision 5); unban.
- **Customer labels (update 1):** pilot, test, VIP, at risk, and custom labels.
- Notes on a company. Every action refused on the admin's own company (`MLPAC`), written to the
  platform log and to the company's `audit_log` as "Metalira support".

### AP.4 System health (built: see "What AP.4 built")

- Cron jobs' last runs, email failures, webhook problems, Lira spend, data requests, closures and
  deletions due.
- An announcements banner shown in the customer app.
- CSV export of the customer list.
- **Per-company feature off-switches (update 1):** kill one feature for one company.
- **Maintenance page switch (update 1).**

### AP.5 Support desk (owner, update 1: "Support desk only"; built: see "What AP.5 built")

No viewing of customer screens, ever.

- Find a person by email or staff ID within a chosen company.
- Show: login status (invited, signed up, never signed in), last sign-in, locked by 9.0's attempt
  counter, role and areas; for workers, PIN set or locked, last clock-in time (no location), notices
  read, recent clock-in refusal reasons (codes only).
- Actions: resend an invite, send a password reset link to the person's own email (an admin never sets
  or sees a password), unlock a sign-in or PIN lockout, sign out everywhere.
- Company level: recent errors, bounced emails, failed jobs, payroll runs or invoices stuck at a step
  (status only).
- Each lookup and fix is logged in the platform log and in the company's `audit_log` as "Metalira
  support". Only the looked-up person's name, email and role are shown: no personal numbers, pay,
  bank details, selfies or locations. The own-company refusal applies. Owner and support admins.

## Review fixes (security review of PR #215, 13 Dec 2026)

No High. Each fix is in the same migration (not yet in production) and tested.

- **M1, the join token in logs and Referer.** `scrubPathTokens` removes `/admin/join/<token>` from
  every Sentry path (URLs, breadcrumbs, transaction and span names, headers including `referer` and
  `next-url`; `tests/unit/sentry-scrub.test.ts`). The link is now a route that moves the token into
  an httpOnly cookie on `/admin` and redirects (303) to `/admin/join`, so the token leaves the address
  bar before any page renders; the route sends `Referrer-Policy: no-referrer` and the page sets
  `referrer: "no-referrer"`. The forms no longer carry the token. *Claude default under the owner's
  delegation, 13 Dec 2026:* the cookie is SameSite=Lax, not Strict, and its path is `/admin`, not
  `/admin/join`: the link is opened from an email (another site), and a Strict cookie set on that
  navigation isn't sent on the redirect that follows it; the code pages under `/admin/mfa` need it to
  accept the invite.
- **M2, wrong codes per login.** 5 wrong authenticator codes in 15 minutes lock a login's code step
  for 15 minutes (`private.mfa_verification_failures`, pruned after a day, and `private.mfa_locks`).
  Two counts, each locking on its own: the Supabase Auth "MFA verification attempt" hook
  `private.hook_mfa_verification_attempt(event jsonb)` (every code check, the Auth API called
  directly included; refuses every check while locked; only `supabase_auth_admin` may run it, with
  usage on schema `private`; on in `supabase/config.toml`), and the app's own count in the code
  pages (`platform_admin_mfa_locked`, `platform_admin_mfa_failed`, `platform_admin_mfa_passed`), so
  the cap holds before the hook is on in a project. An admin's lock is logged (`mfa.locked`). When
  the app sees the lock it signs that login out everywhere. Owner admins are emailed about an admin's
  lock at most once a login in 24 hours (`platform_admin_mfa_lock_notices`, secret key, each lock
  handed out once); *Claude default:* the emails go from the app, after a lock it sees and on every
  admin sign-in attempt, so a lock made by codes sent straight to the Auth API is in the log at once
  and emailed at the next admin sign-in attempt. The lock applies to every login with TOTP.
- **L1, sessions from before.** The bootstrap ends every session of the login. An admin row has a
  `since`; only a session started at or after it counts for the role (a role change keeps the
  earlier `since`; a joiner's is the accepting session's start), so an older session can't set up a
  code or open the portal. Accepting an invite needs a session started after its link was sent.
- **L2, invites outlive their sender.** When an owner is removed or stops being an owner, the
  invites they sent are cancelled (`inviter_left`) and their waiting requests lapse (`lapsed`).
  Accepting needs the inviter to still be an active owner. An invite lives 14 days from when it was
  made at most, whatever the resends (a link's 7 days are cut to that).
- **L3, lost authenticators.** The server (secret key, `resetAdminFactors` in
  `src/server/admin/invites.ts`) deletes a login's MFA factors when an admin is removed, and when an
  invite link is issued for a login that isn't an admin now (a re-add), logged as
  `admin.factors_reset`. *Claude default:* at the link, not at the acceptance, because the person
  sets up their new code before accepting.
- **L4, deleted logins.** Active counts and the last-owner check count only rows whose login exists.
- **L5.** Tested: an aal1 session of a login with a verified factor can neither add a factor nor
  remove the verified one (Supabase Auth refuses both).
- **L6.** At most 10 new invites an owner in 24 hours, waiting adds included (`MLPAH`).
- **L7, accepted.** TOTP is switched on for every login of the project (Supabase's setting is
  project-wide); only the admin portal asks for it. Recorded as accepted.

## Re-review fixes (13 Dec 2026)

No High or Medium. Four Lows, fixed in the same migration and tested:

- **L1.** The server resets a login's authenticator factors at an invite link only for a real re-add:
  the login held an admin role before (a closed `platform_admins` row) and holds none now. Any other
  login, a customer's included, is never touched (`platform_admin_invite_issue` returns no login
  otherwise).
- **L2.** `platform_admin_mfa_passed` clears the app's count only for a session that has just passed
  the code step (aal2, a password session, trusted); an aal1 or email-link call clears nothing.
- **L3.** After a right code, the join cookie is deleted either way, and an invite is tried only
  for a login that is not already an admin, so a planted cookie never stops an admin signing in
  (`tests/unit/admin/after-code.test.ts`).
- **L4.** `platform_admin_mfa_failed` counts only for a login with an active admin row or the
  address of a live invite; for anyone else it returns false and writes nothing. Nothing is counted
  while a login is locked (the hook's count too).

## For the owner

- Confirm TOTP is on in production (Authentication > Multi-factor).
- When the project is on Supabase's Team plan or higher, switch on the MFA verification attempt hook
  (Authentication > Hooks > MFA verification attempt, type Postgres, schema `private`, function
  `hook_mfa_verification_attempt`; review M2). The hook needs the Team or Enterprise plan;
  production is on Free (Pro planned at launch), so it can't be switched on now. Until then the
  portal's own code-step counter (5 wrong codes in 15 minutes) is the cap, and codes sent straight
  to the Auth API rely on Supabase's per-IP limits: an accepted residual risk (Claude default under
  the owner's delegation, 13 Dec 2026). It is not needed before the first admin is added.
- Then the main session adds the first owner admin with the statement above.
- Transfer the pilot company's ownership to another email; the own-company refusal applies until then
  and after.
- Optional: Supabase's session inactivity timeout (Authentication > Sessions) for every login.

## What AP.2 built

Slice AP.2 (branch `slice/ap-2-overview`, migration `20261213110000_admin_overview.sql`): the overview,
the customer list and the customer page, read only. Every read is a private definer behind a public
invoker wrapper, starts with `private.platform_admin_assert` (Lira refused, `MLPA0`; an admin at aal2
now, `MLPA1`) and returns company-level fields and counts only. No worker names, pay, bank details, ID
numbers, locations or selfies, and no client names (client invoices are counts by state); the
customer owner's name and email are shown for contact.

**Database.**
- `platform_admin_overview()` (jsonb): companies by subscription status (trial, trial ending in 7
  days, paying, payment due today, grace, read-only, closing; suspended and banned come with AP.3),
  sign-ups by month (12) and week (12), customers lost by month with reason counts, Lira questions by
  month by who asked (managers, supervisors, workers), and `revenue` (null unless the caller has the
  `billing` capability: owner and billing admins).
- Revenue (`private.platform_admin_revenue`, `private.platform_admin_money`): from Metalira's own
  sales ledger, so a company's later deletion (9.2) never changes it. Collected = each live payment
  (net and VAT as invoiced) less each credit note on an invoice that was paid (a refund), in the
  payment's or the credit note's Lagos month; VAT apart; Lira packs apart (by the invoice's kind,
  which the ledger now keeps: `metalira_sales_ledger.invoice_kind`, filled by a BEFORE INSERT
  trigger). Sandbox payments (no real money) are left out and counted apart. Monthly recurring
  revenue: each live subscription invoice, not credited, whose period holds the day, monthly before
  VAT, annual as net ÷ 12 **rounded half up per invoice before summing** (`(net + 6) / 12`, integer
  kobo), one invoice a company (the latest period start); the current figure only for companies whose
  subscription runs now (paying, payment due or grace, not closing); earlier months on their last day,
  from invoices that were paid; by plan (review M1, L1 below). Amounts reach the
  app as strings and become `bigint` there; `formatNaira()` only in the page.
- `platform_admin_customers(search, status, plan, business type, limit 1 to 500, after name, after
  id)`: one row a company in name order (keyset paging) with the raw counts behind the health score:
  owners, managers (logins that aren't worker or client approver logins), managers signed in within
  7 and 30 days (auth's last sign-in), active workers, clock-ins in the last 7 days and the 28 before,
  manager actions (the company's audit rows by a manager) in the same windows, client invoices posted
  and payroll runs started in 30 days, last sign-in and clock-in, and whether the admin belongs to it.
- `platform_admin_customer(id)` (jsonb, volatile): name, business type, industry, state, created, set
  up, module switches (Shifts, People, Payroll, Lira), subscription (plan, cycle, status, trial and
  period dates, the plan chosen next, discount for billing admins), the owners' names and emails,
  counts (workers active and ended, managers, sign-ins, sites, clock-ins, last activity), payroll
  runs by status, client invoices by state, the last 24 subscription invoices and credit notes
  (numbers, dates, paid or credited; amounts only for owner and billing admins), the closure, and
  Lira questions this month. Refused on a company the admin belongs to (`MLPAC`) and for an unknown
  id (`MLPAI`). Each view writes `customer.viewed` to the platform log with the company.
- **Customers lost (update 1).** `company_closures.reason` (a code from a list, no free text; null on
  earlier closures, shown "Not given"), chosen on Settings > Data and export when an owner closes the
  account (`close_company(p_organisation_id, p_reason)`, refusal `MLCLB`; the screen requires it). The
  closure guard keeps the reason as chosen. `private.company_departures` is Metalira's own copy of each
  closure (company id, dates, reason, reopened), written by a trigger and backfilled, with no
  `organisation_id` column so 9.2's deletion leaves it; its guard allows only the reopening, once
  (`MLCL6`), with 9.2's bypass. Lost = closed and not reopened, by the closing month. There is no
  separate cancellation flow: a subscription is `cancelled` only by a closure (9.4).
- Test accounts: every AP.2 read goes through `private.platform_admin_companies()`, the hook AP.3's
  "test" label will filter; until then every company counts.
- Grants: definers revoked from public and anon; the helpers (`platform_admin_revenue`,
  `platform_admin_money`, `platform_admin_companies`, `platform_admin_kobo`,
  `platform_admin_monthly_kobo`) from signed-in users too.

**Health score and at risk** (`src/lib/admin/health.ts`, from the raw counts; unit tested). Score 0
to 100 over the parts that apply: sign-ins 30 (share of managers signed in within 30 days), manager
activity 25 and clock-ins 25 (last 7 days against the weekly average of the 28 before), work done 10
(an invoice posted or a payroll run started in 30 days), subscription 10 (trial or paying 10, due 5,
grace 2, read-only or closing 0). Bands: 70 healthy, 40 watch, below 40 at risk. At risk: manager
actions or clock-ins in 7 days under half their weekly average (bases 8 and 20 in the 28 days), no
manager signed in or acted this week after 2 or more signed in within 30 days, payment due or in grace, read-only, or a trial
ending within 3 days with no plan chosen; a closing company is never "at risk" (it is lost).

**Screens.** `/admin` (status tiles linking to the filtered list, the 20 lowest-scoring at-risk
companies, sign-ups and lost by month with reasons and simple bars, sign-ups by week, Lira questions,
and for owner and billing admins the Revenue section: collected to date and this month with VAT apart,
MRR with its company count, Lira packs, MRR by plan, a 12-month table; "₦0 until subscription payments
start" while there are none). `/admin/customers` (name search, status, plan and business type
filters, "at risk only", health badge as a word and a dot, 50 a page). `/admin/customers/<id>`. Tables
and bars only (the app draws trends as tables, slice 7.5); 390px and 1440px.

**Claude defaults under the owner's delegation, 13 Dec 2026** (for the owner to confirm or change):
1. Only live payments count as revenue; sandbox payments are shown apart as "no real money".
2. MRR's annual twelfth is rounded half up per invoice before summing.
3. MRR counts paying, payment-due and grace companies (their subscription still runs), not
   read-only or closing ones; extra-worker invoices of annual plans are not recurring revenue.
4. Collected is net of refunds only (a credit note on an unpaid invoice never reached the bank).
5. Sign-ins aren't kept as history (auth keeps each login's last one), so "sign-ins dropped" uses
   manager actions in the company's audit log against its own recent weeks, plus "no manager
   sign-in this week".
6. The health score's weights, bands and drop bases above.
7. The customer page is refused on the admin's own company too (reads, not only changes), for
   consistency with `MLPAC`; the list still shows it, marked "your company".
8. Customer page views are logged in the platform log only; the company's own `audit_log` gets
   rows only for changes (AP.3, AP.5). List and overview loads are not logged.
9. Subscription invoice amounts and the discount on the customer page only for owner and billing
   admins, as the revenue.
10. Client company names are left out of the customer page (counts by state only).
11. The closure reasons list (7 codes, no free text) and "Not given" for earlier closures.
12. Lost customers are counted from Metalira's own copy of each closure, so they survive the
    company's deletion; sign-ups come from the companies that still exist.

**Tests.** `tests/rls/platform-admin-overview.test.ts` (customers, aal1 and Lira refused; grants;
read-only and support get no revenue, billing and owner do; revenue equal to
`fixtures/admin/revenue.json` to the kobo; the twelfth's rounding; list and page keys pinned, no
personal data; own company `MLPAC`, unknown `MLPAI`; the view logged; a closure counted with its
reason and taken out when reopened; reasons checked); `tests/unit/admin/health.test.ts` (score,
bands, flags and their edges, the fixture's sums, formatting); `tests/e2e/admin-overview.spec.ts`
(an owner admin with TOTP sees the overview, finds a customer and opens its page; a read-only admin
sees no revenue at 390px).

## Review fixes (AP.2)

Review of PR #217: one Medium, no High. Fixed in the same migration (not yet in production), with tests.

- **M1, past months' MRR counted unpaid invoices.** `private.platform_admin_mrr_rows(day, current)`:
  for an earlier month's last day an invoice counts only when a live payment exists for it (and it
  isn't credited); the current month keeps the running-subscription rule. The fixture
  (`fixtures/admin/revenue.json`) adds a paid invoice three months back (counted) and an unpaid one
  for another company the same month (left out); the RLS test asserts that month's history.
- **L1, overlapping invoices.** One invoice a company, the latest period start (`distinct on`), and
  `mrr.companies` is `count(distinct organisation_id)`. The fixture adds an earlier overlapping
  invoice to a running company and to the paid company three months back; neither counts.
- **L2, ledger rows from before AP.2** keep `invoice_kind` null. The 9.4 ledger guard
  (`subscription_kept_as_written`, ENABLE ALWAYS) has no bypass for an update and this migration
  doesn't open one, so there is no backfill: the revenue reads fall back to the invoice's own kind
  while the company's data exists. Every such row is a sandbox row today, so no live figure depends
  on it; once a company with such rows is deleted, its old pack income would count as subscriptions.
- **L3, payments waiting for review.** The overview counts live rows of
  `private.subscription_payments_to_review` for every admin ("Payments to review" tile); the revenue
  adds their count and amount next to Collected ("Waiting for review", owner and billing admins).
  They are not in Collected.
- **L4, the overview no longer loads every company.** `platform_admin_customers(..., p_at_risk)` and
  `private.platform_admin_at_risk(...)`, the SQL twin of `customerHealth().atRisk`, return only the
  companies at risk (at most 500 on the overview; the list's "At risk only" filter pages as usual). A
  test compares the SQL and the TypeScript over 1,500 generated cases (it found a null-status case
  returning null, fixed with `coalesce`).
- **L5, "no sign-in".** `managers_active_7`: managers who signed in or acted (an audit row) in the
  last 7 days, since a refreshed session keeps working without a new sign-in. The flag (now "No
  manager active this week") needs 2 or more managers signed in within 30 days and none active in 7.
- **L6.** A comment on `company_departures_guard`'s bypass (the table has no `organisation_id`, so
  9.2's deletion never reaches it; the bypass is there because the test requires it on every DELETE
  trigger). `company_closures_departure` and `metalira_sales_ledger_kind` are ENABLE ALWAYS.
- **CI build.** The portal menu reads the path (`usePathname`), which `/admin/customers/[id]` doesn't
  know while prerendering: the menu now sits behind its own Suspense boundary in the portal layout,
  as the customer app's nav does. `next build --webpack` passes for every `/admin` route.

## What AP.3 built

Slice AP.3 (branch `slice/ap-3-customer-actions`, migration `20261213120000_admin_customer_actions.sql`):
the portal acts on a company. Every action is a private definer behind a public invoker wrapper that
starts with `private.platform_admin_assert(<capability>)` (Lira refused, `MLPA0`; aal2 now, `MLPA1`),
locks the company (`private.platform_admin_company_for_action`: `MLPAI` unknown, `MLPAC` one the admin
belongs to), writes the platform log (actor, company, before, after, the admin's reason) and one row in
the company's own `audit_log`. All registry entries are `agent: false`.

**Capabilities.** AP.1's table gains `modules` and `provision` (owner admins), pinned in
`src/lib/admin/roles.ts`. Support: extend trials, labels, notes. Billing: plans, discounts, credit
notes, payments to review, extend. Owner: everything, with suspend, ban, modules and provisioning.

**"Metalira support" in the company's log.** A BEFORE INSERT trigger on `audit_log`
(`audit_log_support_actor`, after `audit_log_set_channel`) sets `actor_id` null and `channel`
`metalira_support` (a new value of the channel check) for every row written inside a portal action (the
transaction-local `metalira.platform_support`, set only by the portal's definers) by an admin at aal2.
The row triggers' own rows (organisations, company_subscriptions, closures, invites, credit notes) are
caught too, so no admin's id reaches the customer. Named rows are `metalira_support.<action>` with the
reason "Metalira support"; the admin's free-text reason stays in the platform log.

**Tables** (schema `private`, no grants, `subject_organisation_id` and no `organisation_id`, so 9.2's
deletion leaves them; 9.2's bypass on every DELETE trigger; no-truncate guards; `MLPAE` history):
`platform_company_holds` (suspend or ban, one open a company, lifted once), `platform_company_labels`
(removed once), insert-only `platform_company_notes`, `platform_company_provisions`,
`platform_owner_invite_issues` and `platform_payment_reviews`.

**Provisioning** (`platform_admin_provision_company`, `/admin/customers/new`). Name, business type,
owner's name and email, trial days (1 to 90, 30 by default) or a plan for the trial's end (as an owner's
own choice; 9.4's job prices and invoices it), the modules it starts with (none locked; Lira always starts
off), test-account label. The company is made with no owner (`created_by` null) and an owner invite
(`membership_invites.provisioned`, `created_by` null, role owner). The token is made and hashed on the
server; `platform_owner_invite_issue` (secret key only, once an invite) sets the hash and its 7 days.
The email is the customer app's own team invite, from "Metalira", as Owner; the invitee uses the usual
`/join/<token>` page (sign in, or confirm by email link and choose their own password; nobody else sets
it). `accept_membership_invite` accepts a provisioned invite while the company has no owner and isn't
banned. Resend (owner admins) stops the old link; 5 links a company a day (`MLPAT`). 20 companies an
admin a day (`MLPAL`). A worker app login can't own one (`MLPA2`).

**Subscription.** Trial extension (`platform_admin_extend_trial`): 1 to 90 days an action, before the
first paid period only, never past 365 days from the trial's start (`MLPAK`); a trial that ran out runs
again (status refreshed); the owner's own one-time extension is left for them. Next plan
(`platform_admin_set_plan`): 9.4's `choose_subscription_plan` rules (`MLSUA`, `MLSU4`) on the chosen
plan, applied by 9.4's job from the next invoice; posted invoices never change. Discount
(`platform_admin_set_discount`): 9.4's `set_subscription_discount`, basis points typed as a percentage
read as text (`percentToBps`, never a float), with a reason. Credit note (`platform_admin_credit_invoice`):
9.4's `issue_subscription_credit_note` on one whole invoice of the company, issued by "Metalira support",
VAT reversed, refund owed when it was paid (made by hand). This replaces "SQL editor only".
Payments to review (`platform_admin_payments_to_review`, `platform_admin_review_payment`, `/admin/payments`
and the customer page): marked as reviewed with a note; 9.4's view `subscription_payments_to_review`
leaves reviewed ones out; money never moves.

**Modules** (`platform_admin_set_module`). Shifts, People, Payroll, Lira, Projects, Revenue, Costs and
Stores. Adding switches the module on and unlocks it; removing switches it off and adds it to
`organisations.modules_locked`. `set_company_modules`, `set_company_lira` and the setup's business-type
reset refuse or keep off a locked module (`MLMO5`); Settings > Company > Modules shows "Turned off by
Metalira support". Shifts and Payroll need People (`MLPAM`); Shifts can't go while shifts are on the
roster ahead (`MLMO3`). New switches `projects_enabled`, `revenue_enabled`, `costs_enabled`,
`stores_enabled` (on for every company): off hides the area for everyone in the company in the database
(`member_area_hidden`, `hidden_area_org_ids`, `assert_area_visible`, `assert_any_area_visible` and the
write guard `area_write_guard`, restated) and in the app (the session folds them into each member's
areas, so the menu, the page gate, `mutate()` and Lira's tools follow).

**Suspend** (`platform_admin_suspend`). 9.4's read-only guard (`subscription_write_guard`, MLSU1) and
Lira's guard pause the same writes with their own sentence ("Paused by Metalira support"); sign-in,
clock-in, approvals and exports go on; the server's paused checks and the sidebar's plan card read it
(`my_company_hold`, `company_hold_of`). One owner admin; lifted by one.

**Ban** (`platform_admin_ban`). With one active admin it applies at once; otherwise a request (AP.1's
`platform_admin_requests`, kind `ban`, the company and the reason) waits up to 7 days for a second,
different admin, who must be outside the company (`MLPAC`), listed on Admins and the customer page
(`platform_admin_ban_requests_list`; AP.1's list leaves bans out). Applying: a suspension is replaced;
`private.session_trusted` is false for any login with a membership in a banned company
(`private.login_banned`), so every policy and function refuses it at once, managers, worker app and
admin portal alike; every member's sessions are deleted; the manager sign-in, the email-link finish, the
worker PIN sign-in and the worker invite refuse with one line (`ACCOUNT_CLOSED`); a closure opens
(reason `banned`, no person as closer, 9.2's deletion clock, 12 months from DR.1 (18 Dec 2026), 3 months before; its own owner emails marked sent,
the ban's notice replaces them) unless one is open; the subscription is cancelled while it is closed.
Lifting (`platform_admin_lift_hold`, one owner admin) reopens the ban's own closure (no person named).

**Labels and notes.** Pilot, test, VIP, at risk and up to 10 custom labels (`platform_admin_add_label`,
`platform_admin_remove_label`); notes insert-only (`platform_admin_add_note`). Support and owner admins.
The "test" label leaves a company out of AP.2's figures: `platform_admin_companies()` (overview counts,
sign-ups, MRR), `platform_admin_money()` (collected) and the at-risk list; the customer list
(`platform_admin_companies_all()`, filter "Test accounts", labels and hold per row through
`platform_admin_company_flags`) and the customer page still show it. The overview counts suspended and
banned companies.

**Emails.** The owner invite (above) and a notice to every owner when a company is suspended, banned or
either is lifted (`src/server/email/templates/company-hold.tsx`): what happened, never why or who.

**Claude defaults under the owner's delegation, 13 Dec 2026** (for the owner to confirm or change):
1. Lira: adding it unlocks it and the company's owner turns it on (Lira stays off by default, since it
   sends names to the AI service); removing it switches it off and locks it. Every other module is on at
   once when added (owner decision 1).
2. A provisioned company has no owner until the invite is accepted; the invite is the customer app's own
   (7 days, the usual join page), from "Metalira"; resend stops the old link, 5 a company a day.
3. An address that already owns a company may be invited to own another (owners of several companies
   already exist); a worker app login can't.
4. A new company's modules are its starting switches, none locked; Lira always starts off.
5. At most 20 companies an admin in 24 hours.
6. Free days are for the trial only (before the first paid period), 1 to 90 an action, at most 365 days
   from the trial's start; a paying company gets a credit note or a discount instead.
7. A plan change sets the next plan (applied by 9.4's job), never a running period or a posted invoice.
8. Labels and notes are Metalira's own records: in the platform log, never in the company's audit log
   (labels like "at risk" and note text would reach the customer).
9. The company's audit rows carry the action and the switches or statuses; the admin's free-text reason
   stays in the platform log; the reason column reads "Metalira support".
10. A login that belongs to a banned company is blocked everywhere, its other companies and the admin
    portal included, until the ban is lifted (simplest rule with no gap; the own-company refusal keeps an
    admin from banning their own company).
11. A ban's closure has no named closer and its 9.2 owner emails are replaced by the ban notice;
    lifting the ban reopens only the closure the ban opened.
12. Lifting a ban or a suspension needs one owner admin, no second admin.
13. A ban is confirmed by any other active admin (any role, as AP.1's requests), who must be outside the
    company.
14. Modules, plan and trial actions are refused on a banned company until the ban is lifted; labels and
    notes are not.
15. The four new switches are set from the portal only (no owner switch yet); every existing company
    keeps them on.
16. Owner notices name no reason and no admin.

**Tests.** `tests/rls/admin-customer-actions.test.ts` (capabilities, Lira, MLPAC, reasons; provisioning
with the secret-key issue, the join path's accept as owner, the cap; modules locked for the owner, Lira,
the area switches in the database; suspend with MLSU1's sentence; ban through a second admin, sessions
ended, a new session and a worker login refused everywhere, the closure and its lifting, the solo path;
trial bounds, plan, discount, credit note to the kobo with the ledger, payment review; labels, notes, the
test label out of revenue; both logs and no admin id in the company's), `tests/unit/admin/customer-actions.test.tsx`
(capabilities, area folding, `percentToBps`, the forms' rules, log labels, refusals, the owners' notice),
`tests/e2e/admin-customer-actions.spec.ts` (set up a company, label, note, suspend and lift; 390px).
Updated: AP.2's pinned customer page keys and status filter, `role-reads` allow-list, the registry and
the area-free admin actions.

## Review fixes (AP.3)

Review of PR #218: one High, one Medium, eight Lows. Each fix is in the same migration
(`20261213120000_admin_customer_actions.sql`, not yet in production) and tested
(`tests/rls/admin-customer-actions.test.ts` "review fixes (AP.3)", `tests/unit/admin/hold-notices.test.ts`).

- **H1, a banned company kept emailing its clients.** A ban sets the subscription to cancelled and
  replaces any suspension, so the read-only guard let client emails through. Now every hold, suspend
  or ban, pauses the 9.4 guard's writes (`subscription_write_guard`: invoices, posting, credit notes,
  pending client emails, payroll runs, workers, roster publishing) and Lira's guard; the reminder job
  reads no held company (`reminder_candidates` restated); a receipt the daily job would retry is
  recorded as not emailed (`record_receipt_off_read_only`); the server's paused check counts a ban
  (`subscriptionReadOnly`). The signed-out client and onboarding links refuse a banned company with
  their usual generic refusal: the phase review accept link (`project_review_link_usable`) and the
  self-onboarding link (`self_onboarding_lookup`, `submit_self_onboarding`). The company's own bank
  cancel links keep working. There is no quote-accept route in the app.
- **M1, worker Lira after Lira was removed.** `set_worker_lira` refuses switching worker Lira on while
  Lira is locked (`MLMO5`); `lira_begin_worker_question` (`MLWL1`) and `worker_lira_allowed_for`
  need the company's Lira on (`private.company_lira_on`: `lira_enabled` and not locked).
  *Claude default under the owner's delegation, 13 Dec 2026:* worker Lira needs the company's own Lira
  switch on as well (it didn't before).
- **L1.** The owner's own one-time 15-day trial extension stops at 365 days from the trial's start too
  (`extend_subscription_trial` restated; refused, `MLSU6`, once it is there).
- **L2.** A discount's and a credit note's reasons reach the customer (owners and Finance read the
  subscription row and the credit note): both fields read "Reason, shown to the customer".
- **L3.** `accept_membership_invite` refuses every invite of a banned company and every invite for a
  banned login. A ban ends the company's waiting manager, worker and self-onboarding invites; lifting
  the ban doesn't bring them back (send new ones).
- **L4.** `hidden_all_area_org_ids` also returns a company that switched off every one of the areas
  asked (so tables read only from Projects, Revenue, Costs or Stores are hidden); the 8.1 overdue-task
  reminders and the 7.2 low-stock email skip a company with the area switched off or held.
- **L5.** Only owner and billing admins add or remove the "test" label (it changes the revenue).
- **L6.** A test account is out of the customers lost by month and the payments-to-review counts.
- **L7.** The customer page's "Confirm the ban" follows the list's rule (never for an admin who
  belongs to the company).
- **L8.** At most 6 suspensions and lifts a company in 24 hours (`MLPAW`); the owners' notice goes
  once an address, keyed by the hold and the kind.

Re-review of a6bf0ba (no High or Medium), three Lows fixed in the same migration and tested:

- **L-a.** `worker_lira_state` reports worker Lira available only while Lira is on for the company
  (`private.company_lira_on`); `set_worker_lira` refuses turning worker Lira on while the company's
  Lira is off (`MLWL1`) as well as removed (`MLMO5`); Settings > Company > Lira shows "Needs Lira on
  for the company." and keeps the worker switch from turning on.
- **L-b.** `hidden_all_area_org_ids` is one check a membership: hidden when the areas the member sees
  (their custom role's, or every area for a built-in role) less the company's switched-off areas share
  nothing with the table's areas (so a role showing only Projects in a company with Projects off sees
  no table read from Projects and Revenue).
- **L-c.** The rate limit never blocks a ban: bans asked, confirmed or applied at once are neither
  held back nor counted; the cap of 6 a day holds for suspensions and lifts.

## What AP.4 built

Slice AP.4 (branch `slice/ap-4-platform`, migration `20261213130000_admin_platform.sql`): the portal's
platform tools. As before: private definers behind public invoker wrappers that start with
`private.platform_admin_assert(<capability>)` (Lira refused, `MLPA0`; aal2, `MLPA1`); every change in the
platform log; a company-affecting change also in the company's own `audit_log` as "Metalira support"
(`MLPAC` on the admin's own company). New tables are in schema `private` with no grants and no
`organisation_id` column, a no-truncate guard and 9.2's bypass on every DELETE-firing trigger. All
registry entries are `agent: false`.

**Capabilities.** AP.1's table gains `announce` (owner and support admins), `features` and `maintenance`
(owner admins), pinned in `src/lib/admin/roles.ts`. The system health page and the export are for any admin.

**System health (`/admin/system`, any admin).** `platform_admin_system_health()` returns counts and company
names only:
- Daily jobs: `private.platform_job_runs` (job, started, finished, ok, HTTP status, a counts-only summary:
  numbers and true/false under plain keys, at most 40). Each cron route's `GET` is now
  `cronRoute("<job>", handle)` (`src/server/ops/cron-runs.ts`): the handler is unchanged; a request that isn't
  the cron's goes straight to it (its empty 404) and records nothing; the run is started and finished with
  the secret key (`platform_job_run_start`, `platform_job_run_finish`, service role only); recording never
  fails or slows a job. A run is finished once (`MLPAE`); at most 100 starts a job a day; each start prunes
  runs older than 90 days. The page shows each job's last run (OK, failed, started and never finished after
  15 minutes, or late after 26 hours), its last OK, failures in 7 days and the last run's counts. The job list
  is `private.platform_job_names()` and `src/lib/admin/jobs.ts`, pinned to `vercel.json` and every cron route.
- Emails in 7 days: client emails (`invoice_sends`) by kind and outcome (sent, failed, capped, not set up,
  off), and counts sent of manager emails, subscription notices, team invites, sign-in links and closure
  notices. No address anywhere.
- Subscription payments: 9.4's webhook outcomes in 7 days (paid apart from the problems: unknown reference,
  not paid, needs review, mismatch, already paid) and payments waiting for review.
- Lira: questions by audience, failures and tokens by day (14 days, Lagos), this month's questions and
  tokens, and companies at 80% or more of their month's allowance. The model service's cost isn't recorded
  (tokens are what it bills).
- Data requests waiting (oldest, over 30 days); companies closing (name, closed, deletion due, banned),
  deletions due and deletions done in 30 days.
- The maintenance switch, features paused and announcements live.

**Announcements (`/admin/announcements`).** `private.platform_announcements`: title (3 to 80), message (up to
500), info or warning, every company or 1 to 50 chosen companies, from a start (now or up to 30 days ahead) to
an end within 90 days; plain text checked in the database (`private.platform_plain_text`: no control
characters, no `<` or `>`, no links or `](`, no ID numbers, `MLPAX`) and in the form; at most 5 live or
scheduled (`MLPX1`); withdrawn once (`MLPX3`, guard `MLPAE`), never edited or removed. Managers read them only
through `public.my_announcements()`: live ones for every company or one of their companies (a non-worker
membership), at most 5, no admin's name. The manager app shows them at the top of every page
(`src/components/shell/announcement-banner.tsx`), as text only, "From Metalira", each dismissible; dismissals
are kept in that browser's localStorage, every read and write wrapped (blocked storage shows it again).

**Feature off-switches.** `private.platform_feature_kills`: insert-only versions of a feature paused or
resumed for one company or for every company (`subject_organisation_id` null), with the owner admin's reason;
the latest row decides, for the company and for every company (`private.feature_killed`). Owner admins switch
on the customer page (Features) and on the System page (every company). Each feature is refused in the
database at its existing choke point with `MLFK1` and the customer's sentence "… paused by Metalira support.
Contact Metalira support for more." (`private.feature_kill_guard`), and in the app (the refusal is shown by
`mutate()`'s subscription refusals and Lira's "capped" answer; the Lira button hides while Lira is paused):

| Feature | Choke point | What pausing does |
|---|---|---|
| `lira` | `lira_usage` insert (manager and supervisor questions, before the model is called), `lira_cards` issue and confirm | No question, no card. |
| `worker_lira` | the same, audience `worker` | No worker question or card. |
| `client_emails` | a pending `invoice_sends` row (every invoice, credit note, receipt and reminder email is claimed this way first); `reminder_candidates` skips the company; `contract_welcome_allowed` returns no contacts (review M1) | No email to clients. Invoices still post. Receipts made while paused are recorded as not emailed (`off`) and never go later; one can be sent again by hand once resumed (review L1). |
| `payment_reminders` | a pending `invoice_sends` row of kind `reminder`; `reminder_candidates` skips the company | No automatic reminder; other client emails go. |
| `imports` | `import_batches` insert and its commit | No new employee file and no commit; people can still be added one by one. |
| `self_onboarding` | `onboarding_invites` insert, its submission and a resend (a new `token_hash`, review L2) | No new self-onboarding invite, no resend and no submission. |
| `chat` (slice 14.0) | `private.chat_company_state`, which every chat function and policy reads | Nobody opens, reads or sends in team chat, and no owner turns it on. Messages already sent are kept. |

Never on the list: payroll (final pay, reversals and every run), bank files, and a company's own data export
(a customer's right). `private.my_paused_features(org)` gives a member their own company's paused features.

**Maintenance page.** `private.platform_maintenance`: insert-only versions (on with a plain-text message of 3
to 300 and an optional end within 7 days; on again changes the message; off; `MLPAZ`), owner admins on the
System page. While on, `src/proxy.ts` rewrites `/app`, `/m`, `/sign-in`, `/sign-up`, `/no-access`,
`/set-password`, `/join/*` and `/onboard/*` to `/updating` (HTTP 503, Retry-After 300): "We're updating
Metalira Ops", the message and the end time, in the not-found page's frame and scene. The admin portal, the
cron jobs, the payment webhook, `/legal`, `/auth` and the marketing pages stay up (outside these paths).

**Customer list export (`/admin/customers/export`).** Any admin; the list's filters (search, status with the
test-account filter, plan, business type, at risk); `platform_admin_customers_export_begin` logs
`customers.exported` with the filters only and allows 10 an hour an admin (`MLPX2`) before the first row.
Streamed in pages of 500 (at most 20,000 companies), CSV with a byte order mark and CRLF: company, business
type, plan, cycle, subscription, trial and period ends, customer since, owners, managers, managers signed in
in 30 days, active workers, clock-ins in 7 days, last activity, health score and band, at-risk reasons,
suspended or banned, labels. No person's name or address. Every cell but a plain number goes through the
shared `csvCell`, so one starting with `=`, `+`, `-`, `@`, tab or carriage return opens as text.

**Claude defaults under the owner's delegation, 13 Dec 2026** (for the owner to confirm or change):
1. Owner and support admins post announcements; billing and read-only admins read them.
2. Announcements are for managers only (the manager app, `/app`), not the worker app; dismissed per browser
   (localStorage), not per person.
3. Announcements are Metalira's own records: in the platform log, not in a company's audit log; the own-company
   refusal doesn't apply (an announcement changes nothing in the company).
4. At most 5 live or scheduled; a window of at most 90 days, starting within 30 days.
5. Feature switches are owner admins' only, with no second admin; per company (MLPAC, both logs) or for
   every company (platform log only).
6. The six features above, each at a single existing choke point; payroll, bank files and a company's own
   export are never paused.
7. Paused client emails are not queued: receipts made while paused are recorded as not emailed (review L1);
   reminders follow their usual schedule once resumed.
8. Maintenance is app level only: the database doesn't refuse writes while it is on; jobs keep running.
9. The proxy reads the switch with the secret key (no database function is callable signed out, 9.0 review L7),
   at most every 30 seconds per server instance, and **fails open** (a failed or slow read, 1.5 seconds,
   counts as off and is logged by name), so a broken read never takes the app down; turning it on or off takes
   up to 30 seconds to reach every instance.
10. The maintenance page covers sign-in and join pages too, so nobody starts a session halfway through.
11. The end-to-end build (`METALIRA_MAINTENANCE_TEST=1`, ignored on Vercel) covers only a browser with the
    test cookie, with no cache, so its spec never takes the app down for the others.
12. The export is for any admin (counts and company details only, like the list), 10 an hour, no owner's
    name or address; at most 20,000 companies.
13. Job runs: at most 100 a job a day, kept 90 days, summaries only numbers and true/false; a request without
    the cron secret records nothing.
14. The Lira figures are questions and tokens; cost isn't estimated (no price is stored).

**Tests.** `tests/rls/admin-platform.test.ts` (capabilities, Lira and customers refused, nothing callable
signed out; job runs by the secret key, finished once, summaries, pruning, the job list; announcements' plain
text, companies, visibility, withdrawal, the cap and guards; every choke point refusing with MLFK1 per company
and for every company in a rolled-back transaction, the other company untouched, MLPAC, MLPAY, both logs, the
switches insert-only; maintenance switching, the end time, the log; the export's log and limit; health keys
and no address), `tests/unit/admin/platform.test.ts` (capabilities, labels, jobs against vercel.json and every
route, summaries, the CSV's columns and formula guard, features, MLFK1's sentence, the forms, the maintenance
paths, cache, fail-open and timeout), `tests/e2e/admin-platform.spec.ts` (an announcement seen and dismissed by
a manager, the maintenance page shown to a manager while /admin works, the export downloaded; the system page at
390px; not run locally). Updated: AP.1's refusal test (MLPX codes), the registry, the area-free admin actions.

## Review fixes (AP.4)

Security review of PR #219: no High, one Medium, seven Lows. Each fix is in the same migration
(`20261213130000_admin_platform.sql`, section 9, not yet in production) and tested
(`tests/rls/admin-platform.test.ts` "review fixes (AP.4)", `tests/unit/admin/platform.test.ts`,
`tests/e2e/admin-platform.spec.ts`).

- **M1, the contract welcome email went out while client emails were paused.** `contract_welcome_allowed`
  (restated) returns no contacts while `client_emails` is paused or the company is suspended or banned;
  `sendContractWelcome` also checks (`featurePaused`, `src/server/billing/feature-pause.ts`). Every email
  addressed to a client or a client contact, and its gate:

  | Email | Where it is sent | Gate |
  |---|---|---|
  | Invoice | `src/server/business/invoicing/invoice-sends.ts` | `claim_billing_email` writes a pending `invoice_sends` row (MLFK1, held: MLSU1) |
  | Credit note | `src/server/business/collections/credit-note-documents.tsx` | the same claim |
  | Receipt (on payment and the daily retry) | `src/server/business/collections/receipts.ts` | `claim_receipt_email`'s pending row; the retry records `off` while paused or held |
  | Payment reminder | `src/server/business/collections/reminders.ts` | `reminder_candidates` skips the company; `claim_reminder_email`'s pending row |
  | Contract welcome | `src/server/business/activation.ts` → `src/server/email/contract-welcome.ts` | `contract_welcome_allowed` returns no contacts; `sendContractWelcome` checks the pause and the hold |

  No other `sendEmail` call is addressed to a client (the rest go to the company's own managers, workers,
  owners or Metalira's admins). The phase review accept link and the quote accept link are shown to the
  manager, never emailed to the client by the app.
- **L1.** A receipt made while client emails are paused is recorded as not emailed (`off`), as while read-only
  (`record_receipt_off_read_only` restated; the daily retry checks `feature_paused_for` with the secret key), so it
  never goes late, and the 14-day retry window can't drop it silently. Said on the switch (Features card and
  System page) and above.
- **L2.** A self-onboarding resend makes a new link (`token_hash`): a trigger refuses it while
  `self_onboarding` is paused (MLFK1). Opening and cancelling still go.
- **L3.** The maintenance test scope needs `METALIRA_MAINTENANCE_TEST=1`, `CI=true` and no `VERCEL`, and logs
  once when it is on (`maintenanceTestScope`). The e2e maintenance check runs on CI only.
- **L4.** The export refuses a request whose `Sec-Fetch-Site` is `cross-site` or `same-site` (403,
  `exportFetchAllowed`), so another site can't start one in an admin's browser; `same-origin` (a link on the
  portal) and `none` (a download the browser starts itself) go on. The stream reads with the admin's client made
  while the request is in scope (reading cookies after the route returned cancelled the download in CI).
- **L5.** The feature form names its scope: `company` needs the company's id; `all` (every company) carries none and
  comes only from the System page's form.
- **L6.** While maintenance is on, anything but a GET or HEAD under the covered paths (a Server Function's POST
  included) gets a plain 503 from the proxy before it reaches the app; the e2e check posts a Server Function
  call under `/app` and finds a 503 and no new audit row. Paths deliberately left up during maintenance (outside
  `isMaintenancePath`): `/admin/*` (the portal, to switch it off), `/api/cron/*` (the daily jobs),
  `/api/billing/provider/webhook` (subscription payments, rule 7), every other `/api/*` route, `/auth/*` (email
  link and sign-out handlers), `/legal/*`, `/updating` itself, the marketing pages (`/`, `/for/*`), the signed-out
  links (`/phase-review/accept/*`, and a job offer's `/letter/*`, slice 2.2b), robots, sitemap and icons. A worker app request is covered (`/m`).
- **L7.** MLFK1 shows the database's sentence everywhere a paused feature can refuse: invoice posting and
  sending (`fromInvoiceDbError`'s plain codes), the credit note and receipt sends (`MutationError` with the
  sentence), the manager's, supervisor's and worker's Lira questions ("off" with the sentence, never "try again
  later") and Lira's cards ("off").

## What AP.5 built

Slice AP.5 (branch `slice/ap-5-support-desk`, migration `20261214090000_admin_support_desk.sql`): the
support desk. As before: private definers behind public invoker wrappers that start with
`private.platform_admin_assert('support')` (owner and support admins; Lira refused, `MLPA0`; aal2,
`MLPA1`), lock the company through `private.platform_admin_company_for_action` (`MLPAI` unknown,
`MLPAC` a company the admin belongs to), and write the platform log and one row in the company's own
`audit_log` as "Metalira support" (actor null, channel `metalira_support`, reason "Metalira support";
the admin's reason stays in the platform log). No customer screen is ever shown. All registry entries
are `agent: false`.

**Find a person** (`platform_admin_support_find(org, query)`, `/admin/support`). One chosen company;
an exact email address (any case: a manager login, else a worker's email, and a pending manager invite
when there is no login) or an exact staff ID (any case; a manager login linked to that record by MC.1
comes with it). No lists of people. 60 look-ups an admin an hour (`MLPX4`); anything else typed is
refused (`MLPX5`). Every look-up, found or not, is in the platform log (`support.person_looked_up`,
the typed text as target) and the company's log (`metalira_support.person_looked_up`: found, by email
or staff ID, the person as the entity). It returns exactly these fields (`src/lib/admin/support.ts`,
pinned by the RLS and unit tests; the server's schemas are strict):

- the person: name, email, found, by, refused (re-review N-L2);
- a manager login: roles (packs) and custom role name, areas (a custom role's; every area of a
  built-in role), signed up or never signed in, member since, last sign-in, 9.0's password lock (until
  when) and wrong passwords in the last 15 minutes;
- a pending manager invite: role, sent, expires, expired, whether support may send it again;
- a worker: staff ID, employed or left, PIN set (when), PIN locked (until when), held after 3
  lockouts, wrong PINs, last worker app sign-in, last clock-in time and site name (never
  coordinates), the worker invite's state, the notices read (kind, version, when, switched off),
  lockouts in 7 days, and the flags on their clock-ins in 7 days (codes; a refused clock-in is never
  written, so the refusals themselves aren't stored anywhere).

Never pay, bank details, NIN, BVN, RSA PIN, phone, date of birth, address, selfies, locations,
documents or MFA.

**Fixes** (each a confirm with a reason, `MLPAJ`; 30 fixes an admin an hour, `MLPXA`; both logs):

| Fix | Function | What it does, and only that |
|---|---|---|
| Send a manager invite again | `platform_admin_support_resend_manager_invite` | Re-delivery only (review M1): a pending, unexpired invite for a team role of this company, never owner, super admin, Admin, HR or Finance (built in or through a custom role) (`MLPX7` otherwise, or a banned company); counted by the customer app's own team invite limits (`record_team_invite_send`: 50 a company and 20 a sender a day, the admin as sender; `MLPXA`). The server then issues, emails and commits the link (below). |
| Send a worker invite again | `platform_admin_support_resend_worker_invite` | An active worker with an email address, invited before and not signed up (`MLPX7`); the customer app's resend rules: one a worker a day, 20 a company a day, the shared manager email caps (`MLPXA`). The server makes the new invite and its link; the worker's open invites are cancelled then. |
| Issue and commit the link | `platform_support_invite_issue(link, hash)`, `platform_support_invite_commit(link)` | Secret key only. Issue, within 15 minutes of the ask, once: the hash and its 7 days are kept on the support row. The server emails the customer app's own invite (team or worker). Commit, only after the email went, within 15 minutes, once (`MLPAF`): the manager invite takes the new hash, its 7 days and its custom role's packs as they are now; for a worker the open invites are cancelled and the new one is made. The token is made on the server and only its sha256 reaches the database; the old link works until the commit (review L3). |
| Password link | `platform_admin_support_reset_link` | Manager logins of this company only (not a worker app login, not a platform admin, `MLPX6`); 3 a login a day (`MLPXA`, links that didn't go not counted). A dry run checks everything, then the customer app's own email link limit (5 an address an hour), then the logged call (review L2). The server asks Supabase Auth, with the secret key and a client that keeps no session, to email the person's own address the customer app's set-password sign-in link. The admin never sees or sets a password. Sending it closes the person's solo paths for 14 days (review L1). |
| Unlock sign-in | `platform_admin_support_unlock_sign_in` | 9.0's lock on that login's address ends now and that address's attempt rows are cleared (what a right password clears); the network address's count and every other address are untouched. `MLPX8` when not locked; 2 a login in 24 hours (`MLPXA`); the login's own address is emailed (review M2). |
| Unlock PIN | `platform_admin_support_unlock_pin` | Exactly what "Unlock sign-in" on the worker page clears (`unlock_worker_sign_in_impl`): wrong tries to 0 and the 15-minute lock lifted; never a hold (`MLPX9`) or a leaver (`MLPX8`). |
| Sign out everywhere | `platform_admin_support_sign_out` | Deletes every `auth.sessions` row of that one login (its refresh tokens go with them; 9.0 makes its access tokens worthless at once); a manager or worker app login of this company; 3 a login in 24 hours (`MLPXA`); a manager login's own address is emailed (review L7). Slice GS.1: it also turns off Sign in with Google for that login until they turn it back on in Settings > Your account with their password. Returns the count. |

Every login fix is refused for a platform admin's login (`MLPX6`) and for a login that is the admin's
own or shares any company with the admin (`MLPAC`), not only the chosen one.
`private.platform_support_invite_links` (schema private, no grants, no `organisation_id`, issued once,
`MLPAE`, 9.2's bypass on its delete guard, no truncate) records each invite support asked to send
again until the server issues it.

**Company problems** (`platform_admin_support_problems(org)`, owner and support admins, `MLPAC`, read
only and not logged): the company's name, client emails that didn't go in 7 days by kind and outcome
(failed, held back by a limit, email not set up), manager emails and team invites sent in 7 days,
daily jobs that failed in 7 days (every company: jobs aren't per company), and items waiting longer
than usual, each a count and the oldest date: payroll runs in review or approved but not released for
3 days, invoice drafts older than 14 days, employee files uploaded but not finished for a day, worker
bank-detail changes, company bank-account changes and staff ID corrections waiting for 3 days. No
amounts, names or addresses. Shown on the support desk and on the customer page ("Support desk" card
with a link to the desk for that company).

**Screens.** `/admin/support` (menu "Support desk"): choose a company by name (your own company is
listed but not openable), then the search box; the result card shows the manager login, the invite and
the worker sections with their fixes, each opened, given a reason and confirmed; the company's problems
beside it (below it at 390px). The customer page links to it. Read-only and billing admins are sent to
the overview.

**Claude defaults under the owner's delegation, 14 Dec 2026** (for the owner to confirm or change):
1. The look-up matches exactly (email in any case, staff ID in any case) and returns one person: a
   manager login first, else a worker record, with a pending invite only when there is no login.
2. Every look-up counts and is logged in both logs, found or not; the company's row names the person
   (or the company when nobody was found), never the admin.
3. Shown: the fields above. Phone is hidden; MFA isn't shown; site names are shown, never
   coordinates; clock-in refusals aren't stored, so the flags on recent clock-ins stand in for them.
4. Limits: 60 look-ups and 30 fixes an admin an hour, 3 password links a login a day; invites keep
   the customer app's own limits (team invites, worker invite resends and the shared email caps).
5. Owner invites are never sent again from the desk (owner changes have their own approvals; a
   provisioned company's owner invite is resent from the customer page, AP.3).
6. A resent manager invite keeps its original inviter (named in the email); a resent worker invite has
   no creator. The old link keeps working until the new one is issued.
7. The password link is the customer app's own set-password email link (Supabase Auth's sign-in link
   to `/set-password`), for manager logins only; worker app logins use their PIN and HR's invite. Like
   any emailed sign-in link, sending it closes the person's solo paths for 14 days (review L1): FP.3's
   solo bank-account change, 9.5's solo bank-details check, 9.2's company closure (MLCLA) and MC.3's
   sole-owner self-link. The confirm says so.
8. Unlocking 9.0's sign-in lock clears that address's attempts too (otherwise its 10 failures would
   refuse the next try); the network address's count stays.
9. Superseded by review M2 and L7: unlocking a sign-in and signing out everywhere email the login's
   own address (a worker app login has none); a PIN unlock sends none, as on the worker page.
10. A person who shares any company with the admin is refused (MLPAC), not only one in the chosen
    company; a platform admin's login is never changed from the desk.
11. A banned company: look-ups, unlocks and sign-out work; invites and password links are refused.
12. The problems panel's thresholds above, counts only, no amounts for any admin role; bounces aren't
    recorded anywhere (Resend's bounce events aren't stored), so "didn't go" is the app's own outcome.
13. The panel and the desk are for owner and support admins only; the menu shows the desk to every
    admin and the page sends the others to the overview.

**Tests.** `tests/rls/admin-support.test.ts` (capabilities; Lira, aal1 and customers refused; MLPAC;
nothing callable signed out; the issue for the secret key only; exact keys for the person, the manager,
the invite, the worker and the problems; no phone or other personal field; exact match in the chosen
company only; both logs on every look-up and fix; MLPX4, MLPX5; the PIN unlock clears only the two
fields; 9.0's unlock leaves other addresses and the network address's count; sign out deletes only that
login's sessions; platform admin and shared-company refusals; 3 password links a day; manager and worker
invites sent again, issued once, the old link kept until then; 30 fixes an hour),
`tests/unit/admin/support.test.ts` (capabilities, the query, refusal lines, log labels, registry
entries, strict schemas pinned to the key lists, no personal column in the look-up's SQL),
`tests/e2e/admin-support.spec.ts` (a support admin opens the desk from the customer page, finds a worker
by staff ID and unlocks the PIN, finds a manager by email and sends a password link, the company's log
shows Metalira support; the desk at 390px; passed locally against a webpack build). Updated: AP.1's
refusal test (MLPX4 to MLPXA), the registry and the area-free admin actions.

## Review fixes (AP.5)

Security review of PR #222: no High, two Medium, eight Lows. Each fix is in the same migration
(`20261214090000_admin_support_desk.sql`, not yet in production) and tested (`tests/rls/admin-support.test.ts`
"review …" cases, `tests/unit/admin/support.test.ts` "review fixes (AP.5)").

- **M1, support could revive any expired manager invite.** `private.platform_support_invite_resendable`
  decides for the look-up's `can_resend`, the resend, the link issue and its commit: pending and not
  expired (re-delivery only; an expired one shows "The link expired. Ask the company to send a new
  one."), never an owner or super admin invite, never one for the Admin, HR or Finance packs, built in
  or through a custom role (`private.custom_role_owner_packs()`), never a provisioned one; the custom role
  not archived; the address not a member; the company not banned (`MLPX7`). *Claude default under the
  owner's delegation, 14 Dec 2026:* the built-in Admin, HR and Finance invites stay with the company
  too, not only custom roles holding those packs, so the rule is one rule.
- **M2, unlocking a sign-in had no per-login cap and told nobody.** At most 2 unlocks a login in 24
  hours (`private.platform_support_login_rate`, counted from the platform log's target, `MLPXA`); the
  server emails the login's own address after the change commits ("Metalira support unlocked your
  sign-in… If this wasn't you, change your password", `src/server/email/support-notice.ts`).
- **L1.** The docs now say an emailed sign-in link closes the solo paths when it is sent, for 14 days
  (FP.3, 9.5, 9.2's MLCLA, MC.3), and the password link's confirm says so
  (`SUPPORT_PASSWORD_LINK_CONFIRM`).
- **L2.** The password link runs every check first with nothing written
  (`platform_admin_support_reset_link(…, p_dry_run => true)`), then the customer app's email link limit,
  then the logged call. A link Supabase Auth didn't take is marked by the server (secret key,
  `platform_support_password_link_failed`, once a link): a `support.password_link_failed` row in the
  platform log, `metalira_support.password_link_not_sent` in the company's log, and it no longer counts
  against the person's 3 a day.
- **L3.** Invites go in two steps: the server issues a link (`platform_support_invite_issue`: the hash
  and its 7 days are kept on the support row, the invite unchanged), emails it, and only after the email
  went does the invite take it (`platform_support_invite_commit`, secret key, within 15 minutes, once).
  An email that fails leaves the old link working. The admin sees which step failed (link not made,
  email didn't go, email went but the invite couldn't take the link). A worker's daily resend claim is
  spent when support asks (the shared email claims are insert-only), and the line says plainly that the
  next resend for that worker waits until tomorrow, or HR sends one.
- **L4.** A look-up refuses a person whose login is a Metalira admin's (`MLPX6`) or who shares any company
  with the admin (`MLPAC`), as every fix does (a linked worker record's login too, and the login of an
  invited address).
- **L5.** Staff ID matches `lower(w.staff_id) = lower(query)`, the form of `workers_staff_id_key`.
- **L6.** The platform log keeps no typed text for support actions: `target` is empty; the person is the
  target login and ids in `after` (worker, invite, link). A look-up that found nobody keeps only "by" and
  "not found". *For the owner and the lawyer:* the platform log (with these ids) is kept with no end date,
  after a company's deletion too, as AP.1 to AP.4's rows; set a retention period with the lawyer
  (docs/RULES_NIGERIA.md "Data retention after a company leaves").
- **L7.** Sign out everywhere: at most 3 a login in 24 hours (`MLPXA`); the server emails a manager
  login's own address (a worker app login has no address).
- **L8.** A re-delivered custom-role invite takes the role's packs as they are at the commit
  (`custom_role_packs`, as the customer app's resend refreshes them), with every check of the issue run
  again under the role's share lock.

Re-review of fbf1d3f (no High or Medium), two Lows fixed in the same migration and tested:

- **N-L1.** The password link's dry run returns only `{ok: true}`, never the address. The server reads
  the address with the secret key in `src/server/admin` (`supportLoginEmail`), checks the customer app's
  email link limit with it, then makes the logged call, which returns the address it sends to.
- **N-L2.** A look-up refused because the person's login is a Metalira admin's (`MLPX6`) or shares a
  company with the admin (`MLPAC`) is a result, not an error: `{found: true, refused: <code>}` and every
  person field null. It is written to the platform log (no typed text, `refused` in `after`) and the
  company's log (no person), and counts against the 60 an hour; the desk shows the refusal's sentence.
  The look-up's keys gain `refused` (null otherwise).

## What 11.15 added (first days)

Slice 11.15 of Phase 11 (`docs/PHASE_11.md` "What 11.15 built"; migration `20261223110000_admin_activation.sql`). Read only, no table, nothing written.

- `public.platform_admin_activation(p_company_id, p_months)`: with a company, its five "first" dates (first site that is not the Head office, first roster published, first clock-in, first invoice posted, first payroll released) for the customer page; with none, a funnel by sign-up month (companies signed up, how many reached each step at any time and within 7, 14 and 30 days of companies old enough) for the overview. Any active admin at aal2 reads it (the `read` capability, as the overview); Lira MLPA0; others MLPA1; the admin's own company MLPAC and an unknown one MLPAI in the single-company mode. Test-labelled companies are out of the funnel. Dates and counts only: no name, email, pay, bank or person.
- Screens: "First days" on `/admin` and on `/admin/customers/<id>`.
- **Working rule (owner's plan R20):** change the portal's and the app's menus rarely, and announce any menu change a week before, in Announcements (AP.4).

## What 2.6a changed here (two-step sign-in for managers)

- A login has one set of phone apps, used at both doors. The code page takes any finished one, a spare added in the manager app included.
- `platform_admin_me()` reads the sign-in alone (`private.session_signed_in()`), so an admin who also has two-step on as a manager still reaches the
  portal's code page. `platform_admin_role()` still needs a password and a code on every request.
- Inviting or removing an admin used to remove every phone app of the login. It no longer does when the login has two-step sign-in on as a manager
  (`private.platform_admin_clear_devices` answers null): the portal never goes round a company's own reset. When it removes any, it signs the login out, writes
  the platform log and the companies' change history, and the person is emailed.
- An admin who lost their phone and also has manager two-step on: remove them here, have it reset in their company (Settings > Team, or
  support's reset), then add them again.
- Turning two-step sign-in off in the manager app never removes an admin's phone app.
- The support desk has "Lost phone: reset two-step sign-in" (decision 8).
