# Phase 9: Hardening, worker Lira and pilot

Status: **plan approved by the owner (11 Dec 2026), with merge approval for all Phase 9 work** ("Approve and merge"). **Started 11 Dec 2026** after Phase 8 signed off (owner: "Start Phase 9, merge approved"); 9.0 first and alone.
Starts after Phase 8 is signed off (8.7).

Owner brief (11 Dec 2026): "Merge the worker app and the original phase 9 into one full phase 9 build." The original
Phase 9 (docs/BUILD_PLAN.md: security review, backup restore drill, data export, privacy notice and DPA, Metalira
subscription billing on Monnify, 3 pilot companies) and stage W, worker-facing Lira (docs/LIRA.md "Stage W"), become
one phase. Stage W's own slices W.1 to W.3 are re-planned here around the employment lawyer's answers of 4 Dec 2026.

## Done when

1. The whole-app security and money review has no open High or Medium.
2. A backup is restored into a separate project and the restored data passes the isolation test and a row-count check;
   the drill is written up with the time it took.
3. A customer company downloads its full data export, and a worker's data request is answered from the app.
4. A test company subscribes in the Monnify sandbox: the webhook is verified as CLAUDE.md rule 7 says, the
   subscription turns on exactly once, and a replayed or forged webhook changes nothing.
5. A worker asks Lira about their own shifts, leave and payslip and gets correct answers from their own record only;
   a question about another worker is refused (fixture `fixtures/lira/worker.md` with replays).
6. 3 pilot companies run one real month: clock-in, payroll, invoices, payments (docs/BUILD_PLAN.md).

## Slices

| Slice | What it builds | Needs from the owner first |
|---|---|---|
| 9.0 Security hardening | Whole-app security and money review across Phases 0 to 8 and Lira; fix Highs and Mediums. The live session check after a cancel by link (FP.3 re-review L-3, "later, not now"); rate limits and headers checked on every public route (quote and phase accept links, cancel link, sign-in); dependency audit; Sentry scrubbing re-checked. | Nothing |
| 9.1 Backup and restore drill | Runbook in `docs/OPERATIONS.md`: point-in-time or daily backup restore into a separate Supabase project, the isolation test and row counts run on the copy, Storage buckets included, time recorded. Never touches production data. | Supabase Pro (paid) for point-in-time recovery, or approval to drill on daily backups; a second Supabase project for the restore |
| 9.2 Data export and data requests | Owner and super admin download the company's full export (ZIP of CSVs per area plus Storage files, signed link, built on click, rate limited, audited). A worker's data request (NDPA): HR builds a per-worker export; personal numbers decrypted only for the requester's own export. Account closure keeps posted documents for the legal retention period. | Retention periods (lawyer or accountant): how long payroll, invoices and punches are kept after a company leaves |
| 9.3 Privacy notices and DPA | The full Worker Privacy Notice (the lawyer's text, linked from the worker app notice as a new major version); the customer Data Processing Agreement accepted at sign-up and on Settings (versioned, recorded); Record of Processing Activities and the DPIA as documents in `docs/legal/`; the consent wording that remains for clock-in location, selfie and incident photos turned into notices (rule 9 as changed 4 Dec 2026). | The lawyer's text for the Worker Privacy Notice and the DPA; the DPIA completed and signed by the lawyer; the EU hosting answer |
| 9.4 Subscription billing on Monnify | Plans and prices, a trial, Metalira's own invoices and receipts to customer companies (Metalira as seller, VAT per the tax adviser), checkout through Monnify behind `src/lib/payments/provider.ts`, the webhook per rule 7 (signature, IP, re-fetch, our own reference, exactly once), grace period and read-only mode on non-payment (never deleting data, never blocking payroll already approved). Sandbox first; live after the owner's yes. Settings > Billing for the owner. | Monnify sandbox keys (in Vercel, server-only), later live keys; Monnify's current webhook IPs and fees; plan names, prices, trial length and grace period; VAT on the subscription (tax adviser); Metalira's TIN and VAT status for its invoices |
| 9.5 Company bank-details verification | Before a client invoice email shows a company's bank account, the company is verified (owner decision: "add verification with Phase 9 subscriptions"); the "Metalira doesn't verify bank details" line changes to say what was checked. | Decided (owner, 11 Dec 2026): lookup plus documents, approved by the company's own owner, super admin, ops manager or Finance |
| 9.6 Worker Lira: settings, notice, caps (was W.1) | Owner's "Lira for workers" switch (separate from manager Lira); a notice each worker reads before first use (a record that they read it, never consent as the lawful basis); each worker can switch it off for themselves (owner, 4 Dec 2026); caps (5 questions a worker a day, 30 a month, a company pool, 3 tool steps, 300 output tokens, a cheaper model); `lira_usage` with an audience column. | Confirm the caps; whether to pseudonymise worker names before the model (lawyer item 12c) |
| 9.7 Worker Lira: tools, cards, screens (was W.2) | Own-record reads only (`me.*`: shifts, hours, leave balance, payslip explanation from the stored trace, `me.pay_estimate`, inbox count), cards `me.request_leave` and `timesheets.dispute`; the Ask box on `/m/help` with entry points on Pay, Leave, Hours and Shifts; offline says "Lira needs a connection". Ships only after 9.3's DPIA and the OpenRouter agreement. Fixture `fixtures/lira/worker.md` with replays. | OpenRouter DPA with Standard Contractual Clauses signed and zero retention set in the account (then `LIRA_TRANSFER_SCC_CONFIRMED` on); a capped live check approved separately |
| 9.8 Pilot readiness | Production checklist: paid plans on (Supabase Pro, Vercel Pro, Resend Pro), Resend domain and click tracking off, Supabase Auth settings from FP.3, Sentry alerts, cron jobs checked, a support inbox, a pilot onboarding runbook, the three companies set up with real bank templates and statements. | The three pilot companies named and signed (DPA accepted); each one's bank bulk-payment template and a sample statement export; approval to pay for the plans |
| 9.9 Pilot month and sign-off | One real month (a full 20th-to-19th cycle and its payday) per pilot: clock-in, payroll, invoices, collections; weekly check-ins, fixes as their own small PRs; whole-phase review (security, money, worker Lira); phase check. | Your time with the pilots; merge approval for fixes during the month |

Order: 9.0 first and alone. Then 9.1, 9.2 and 9.4 side by side (9.4 waits for sandbox keys). 9.3 when the lawyer's
texts arrive. 9.5 after 9.4. 9.6 after 9.3's notice text; 9.7 after the DPIA and the OpenRouter agreement. 9.8 when
the pilots are named. 9.9 last.

**9.8 and 9.9 done (owner, 18 Dec 2026: "this has been done already").** The owner confirmed pilot readiness and the
pilot month are complete. The switch-on items listed in .claude/rules/project-state.md (Phase 9 section) stay open until each is done.

## Owner decisions (11 Dec 2026)

1. **Plan and merges:** approved; merge approval covers every Phase 9 slice (CI and review rules unchanged).
2. **Subscription model:** Claude researches and proposes plans, prices, trial and grace period that give Metalira an edge
   while staying profitable against running costs (`docs/SUBSCRIPTION_MODEL.md`); the owner decides before 9.4 builds.
3. **Bank-details verification (9.5):** both Monnify's account-name lookup and a document check. Approvers: owner,
   super admin, ops manager and Finance. A registered business shows its CAC documents; an unregistered business shows
   another identity document and may use a personal account, but the name on the identity document must equal the name
   on the account. The approver checks the documents, then approves. **The approvers are the customer company's own
   staff** (owner, 11 Dec 2026), checking their own company's documents; Metalira staff do not review them. Monnify's
   account-name lookup is the outside check that the account name matches the CAC or identity name. Confirmed by the
   owner (11 Dec 2026): the approver is never the person who submitted the documents, as CLAUDE.md
   rule 10 (its solo-owner path applies when the company has one owner and no Finance user); invoices keep a line saying
   Metalira doesn't verify bank details, reworded to say the account name matched the company's documents.
4. **Worker Lira (9.6, 9.7):** caps confirmed (5 questions a worker a day, 30 a month); worker names are replaced by IDs
   before anything goes to the AI service, and put back on screen.
5. **Live check for 9.7:** one capped live model run, at most $2, with a dry run first. No other live runs.
6. **Backups (9.1):** the drill runs on daily backups, read-only against production; Supabase Pro waits until launch to
   live customers. Claude tells the owner when to create the second (restore) project and how to connect it.
7. **Paid plans:** Vercel Pro is on. Resend Pro and Supabase Pro wait until launch to live customers.
8. **Monnify:** Claude tells the owner when to add the sandbox keys (Vercel, server-only), the webhook URL, the webhook
   IPs and fees.
9. **FP.3 Supabase Auth settings:** done by the owner ("Secure password change", "Require current password", Resend
   click tracking off).
10. **VAT:** VAT applies to Metalira's subscription (owner's tax adviser). Metalira's TIN and VAT status come from the
    owner when 9.4 needs them.
11. **Legal texts (9.3):** Claude drafts the Worker Privacy Notice and the customer DPA; the owner's lawyer approves them
    before they ship. The DPIA is drafted for the lawyer to complete and sign.
12. **Hosting:** hosting in Ireland (EU) is acceptable under the NDPA (owner, 11 Dec 2026); the open decision in
    `docs/BUILD_PLAN.md` is closed.
13. **Retention after a company leaves:** 3 months, then deletion. **Changed to 12 months (owner, 18 Dec 2026, the
    lawyer's and accountant's answer; slice DR.1, "What DR.1 built" below).** Claude flags for the lawyer and accountant that a
    company's own legal duty to keep payroll, tax and invoice records may be longer; 9.2 offers the full export before
    deletion and warns the owner of the date (confirm with an adviser).

## What 9.0 built

Slice 9.0 (branch `slice/9-0-hardening`, migration `20261212090000_security_hardening.sql`). A whole-app security
review across Phases 0 to 8 and Lira found no High, 3 Medium and 8 Low findings. All are fixed here.

| Finding | What was wrong | Fix |
|---|---|---|
| M3 Revoked session still works | An access token whose session was revoked (for example by FP.3's cancel by link, which signs the owner out everywhere) kept reading and writing through the Data API and RPCs until the JWT expired. Only the company bank account checked the live session. | `private.session_trusted()` is restated with one new branch straight after the no-user branch: `when not private.session_live() then false`. Every policy and helper goes through `session_uid()`, so a revoked token now reads nothing and every write is refused at once. Worker, crew and PIN logins sign in through Supabase Auth (`verifyOtp`), so their tokens carry a live `session_id` like any other. `getSession()` already asks the Auth server (`getUser`), which refuses a revoked session. The FP.3 "Later, not now" line (security re-review L-3) is done. |
| M2 No app limit on manager password sign-in | `signInWithPassword` relied on Supabase's own limit, which counts the server's address, not the visitor's. | `private.password_sign_in_attempts` (was `password_sign_in_failures` before the re-review) and `private.password_sign_in_locks` (no member access; keys are hashes). 10 failures for one email in 15 minutes lock that email for 15 minutes; 30 failures from one address (`x-real-ip` only, never `x-forwarded-for`; a `local` bucket off Vercel, none on Vercel without it) in 15 minutes refuse that address. Only failures count (not Supabase's own 429, not "email not confirmed"); a success clears the email's count. Fails closed. Locked, busy and unreadable all get the same "Too many attempts" message, whether or not the address has an account. On each new lock, every owner of the login's companies gets one email (React Email `sign-in-locked`, no address, IP or password) and each company gets an `identity.password_sign_in_locked` audit row (actor none). See the re-review fixes below for the atomic reservation and the email caps. |
| M1 No security headers | No framing, sniffing, referrer, HSTS or permissions headers; no CSP. | `src/lib/security-headers.ts`, applied to `/:path*` in `next.config.ts` (the signed-out token pages included; they keep their own no-referrer meta): `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `Permissions-Policy: camera=(self), geolocation=(self), microphone=()`, `poweredByHeader: false`. `/sw.js` keeps its own enforced CSP. A `Content-Security-Policy-Report-Only` with `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `connect-src` self, Supabase (https and wss), `*.sentry.io` and MapTiler, `img-src` self, `data:`, `blob:`, Supabase and MapTiler. |
| L1 Company settings not area-guarded | Any owner or admin-pack member could update the 25 member columns of `organisations` over the Data API, skipping the Settings area check. | `private.organisations_area_guard()`, a statement-level trigger in the CR.4 pattern (`organisations_area_upd`, enabled always): a member whose custom role hides Settings in that company can't change any of the 25 columns, by any path (MLAR1). Definer functions that write other columns (the Lira switch, modules, the working week, remittance days, the plan) keep their own checks. A test pins the guard's column list to the columns granted to `authenticated`. |
| L2 Action logs printed `${cause.message}` | About 36 catch blocks logged the raw error message, which can echo input from PostgREST. | `errorSummary()` in `src/lib/observability/scrub.ts`: the error's name, its code and its message through `scrubText`, cut to 300 characters. Every such log line uses it; a unit test fails if a `src/server` log line prints `.message` again. |
| L3 `scrubText` missed separated numbers | "0123 456 789" and "PEN 1234 5678 9012" passed through. | The separator-aware digit scan of Lira's L2.9 cleaner is now shared (`src/lib/text-numbers.ts`, used by `src/server/lira/clean.ts` unchanged in behaviour and by `scrubText`): runs of 10 or more digits with spaces, dots, dashes, brackets or slashes between them, and `PEN` with 12 digits written any of those ways, are filtered after NFKC normalisation. UUIDs, ISO dates and naira amounts are set aside first and kept. |
| L4 Cancel link had no rate limit | The FP.3 cancel page and button could be tried without limit. | `private.solo_cancel_link_attempts` and `solo_cancel_link_attempt_allowed`, as 8.5's accept link: page views 60 an hour an address, cancels 10 an hour a link and 30 an hour an address. The page shows "We couldn't check this link just now" when limited. |
| L5 SVG logos could skip `checkLogo` | Owners and admins could write the `org-assets` bucket directly, so an SVG skipped the server's check. | The insert and update storage policies for members are dropped; `uploadLogoSpec` stores the file with the secret key after `mutate()` checked the role and Settings and `checkLogo` passed. Members still read the logo and may remove it. SVG stays allowed. |
| L6 Append-only tables without a truncate guard | Several insert-only or history tables refused update and delete but not TRUNCATE. | `private.append_only_no_truncate()` (MLTRN) as a statement-level BEFORE TRUNCATE trigger, enabled always, on 29 tables, with TRUNCATE revoked from `service_role`, `authenticated` and `anon` (no test or migration truncates them): `bank_detail_changes`, `certificate_files`, `certificate_reminders`, `certificate_types`, `contract_changes`, `contract_documents`, `inbox_items`, `incident_kinds`, `incident_notes`, `incident_photos`, `incidents`, `offboarding_policies`, `patrol_schedules`, `posts`, `probation_decisions`, `probation_policies`, `rate_card_lines`, `rate_cards`, `roster_requirements`, `rotation_patterns`, `shift_assignments`, `shifts`, `staff_id_corrections`, `worker_certificates`, `worker_change_requests`, `worker_consents`, `worker_offboardings`, `worker_probations`, `worker_rotations`. Found systematically: every public table with a row trigger whose function refuses DELETE (or every change), or that holds dated versions or decisions, and no truncate trigger. A test repeats the search, so a new table like this without a guard fails. |
| L7 Private functions anon could run | `private.role_grant_notices_guard()` and `private.tax_adviser_valid(jsonb)` kept PUBLIC's EXECUTE. | Revoked from public and anon; `tax_adviser_valid` granted to `authenticated` and `service_role` (as `tax_rules_base_valid`). A test checks no private function is executable by anon. |
| L8 `txRef` on the webhook event | `WebhookEvent.txRef` carried the webhook body's payment reference, which rule 7 forbids using for attribution. | Removed from `WebhookEvent` and the Monnify parser, before 9.4 can use it. |

Dependency audit: `pnpm audit` lists one production finding, `minimatch` 11.0.8 (low, shared matcher cache, through
`glob@14` in Sentry's build tooling); a pnpm override in `pnpm-workspace.yaml` moves the 11.x line to 11.0.12 and resolves
cleanly. Dev-only findings stay for a later dependency slice: `pdfjs-dist` 5.7 (high, tests only), `cross-spawn` 7.0
(critical and high, Windows only, through dev tooling) and `minimatch` 10.2 and 3.1 (ESLint and ts-morph), whose fixes
need major versions.

Tests: `tests/rls/security-hardening.test.ts` (revoked token against `workers` and `create_payroll_run`, forged claims,
the Auth server's refusal, the failure counter and lock notice, the Settings guard, the cancel link limits, the
truncate guards and the search for gaps, anon and private functions), `tests/unit/security-hardening.test.tsx`
(headers and CSP, counter keys and address bucket, the lock email, `errorSummary`, separated numbers),
`tests/unit/identity/session-revoked.test.ts` (`getSession()` is null for a revoked session),
`tests/e2e/security-headers.spec.ts` (headers on the token pages, the service worker's own CSP). RLS tests that set JWT
claims by hand now give them a real session (`liveClaims` in `tests/rls/helpers/supabase.ts`); tests of a worker who
has left now check both that the old session is refused outright (ending employment signs the worker out) and, with a
session made afterwards (`freshSession`), the leaver's own refusal as before.

Found while checking L1 (reported, not changed): a pay-day or pay-cycle change is not refused when it is saved while a
payroll run is in review or approved. The run keeps its own period and pay date, and approval re-reads the run's inputs
(which include `pay_day` and the other pay settings) and refuses with MLPRF when they changed, so the run must be
recalculated. The same holds for `hourly_rate_divisor_days`, `work_days_per_week` and `standard_shift_minutes`, which
members may update over the Data API but no screen writes. Whether to refuse such a change while a run is in review is
an owner decision.

**Claude defaults under the owner's delegation, 11 Dec 2026:**
1. M3: a token with no `session_id` claim, or naming another user's session, is not trusted (only Supabase Auth issues
   tokens here). Pages rendered with `getPageSession()` (a local JWT check) still render for a revoked token until it
   expires, but every read under RLS comes back empty and every write is refused.
2. M2: the address's count is not cleared by a success (one known password must not reset a guesser's count); the lock
   is per email whatever the address; a lock doesn't stop an emailed sign-in link; owners are emailed per company (an
   owner of two of the login's companies gets two emails); the audit row's entity is `profiles` with the login's user id.
3. M2: locked, busy and unreadable all show "Too many attempts. Wait a few minutes and try again." (one message, no
   account enumeration).
4. M1: no CSP nonce. Next 16 supports a nonce from `src/proxy.ts`, but it applies it only to dynamically rendered pages
   and the guide says partial prerendering is incompatible with it; this app prerenders shells (`cacheComponents`), so a
   nonce would need every page made dynamic. The report-only policy allows `'unsafe-inline'` scripts and styles for now;
   no `report-uri` (Sentry's CSP endpoint would use the error quota), so violations show in the browser console.
5. L1: a dedicated trigger rather than a `private.area_tables` row, because `organisations` has no `organisation_id`
   column (the CR.4 guard joins on it).
6. L4: a link that isn't even shaped like one is refused before it is counted.
7. L5: members keep the delete policy (removing the logo); the server writes with the secret key.
8. L6: dated-version tables (rates, presets, rotations, patrol schedules, roster requirements) count as history.

**Re-review fixes (PR #202, 11 Dec 2026; no High, one Medium, four Lows; same migration):**
- **M-1 Parallel sign-ins beat the limit.** The check only read, and failures were recorded after the password check,
  so many attempts sent at once all got through. Now one atomic `password_sign_in_begin(email_key, ip_key)` takes
  advisory locks on both keys (email first), refuses when the email is locked or either key already holds its cap of
  attempts in the last 15 minutes (pending ones included), and otherwise inserts one pending row per key and returns
  the attempt's id. The password goes to Supabase Auth only with that id. `password_sign_in_failed(attempt)` keeps the
  rows as failures and locks at 10; `password_sign_in_succeeded(attempt)` deletes the email key's rows and the
  attempt's own address row (a success never counts against the address). Fails closed. Test: 20 begin/fail pairs
  sent at once for one email let at most 10 through.
- **L-1 Lock emails could be flooded.** `private.password_lock_emails` records each email handed out: at most one a
  login an owner in 24 hours and 5 a company a day. Every lock is still audited in every company.
- **L-2 Lock email wording.** It now says the lock ends by itself in 15 minutes, and that for an owner, signing in with
  an emailed link pauses changing the company bank account alone for 14 days (rule 10, FP.3).
- **L-3 Logo upload order.** `uploadLogoSpec` writes `logo_path` with the member's own client first (row-level
  security and the Settings area guard), and only then stores the file with the secret key and removes the other type.
  A refused member's write stores nothing.
- **L-4 Clean-ups scanned the whole table.** Indexes on `(at)` for `password_sign_in_attempts`,
  `solo_cancel_link_attempts` and `password_lock_emails`, and on `(locked_until)` for `password_sign_in_locks`.
- Also: an RLS test that a refreshed token (same `session_id`, new JWT) stays trusted.

**Claude defaults under the owner's delegation, 11 Dec 2026 (re-review):**
9. A Supabase 429 leaves the attempt's reservation to lapse after 15 minutes (it is neither a failure nor a
   success); "email not confirmed" (the right password) clears it like a success.
10. If storing the logo fails after `logo_path` was saved, the action fails and the logo shows as missing until it
    is uploaded again (no rollback of the path).
11. The per-company cap counts emails handed out to any owner for any login in the last day; owners are taken in a
    fixed order, so with several owners the cap can be reached inside one lock.

**Follow-ups:**
- **Enforce the CSP after a preview run.** Deploy a `[preview]` commit, use the manager app (setup, logo, geofence map),
  the worker app (clock-in with location and selfie, offline queue), Lira and the token pages with the browser console
  open, adjust the report-only policy to what the app really loads, then switch the header to
  `Content-Security-Policy` (and consider experimental SRI to drop `'unsafe-inline'` scripts).
- **Owner: confirm the production JWT expiry is 900 seconds or less** (Supabase dashboard, Authentication, Sessions /
  JWT expiry; local `supabase/config.toml` has 900). M3 makes a revoked session stop at once in the database; the
  expiry still bounds pages that only check the JWT. Claude does not change production.
- The dev-only dependency findings above.

## What 9.1 built

Slice 9.1 (branch `slice/9-1-restore-drill`, no migration). The owner chose the free method (11 Dec 2026): the
Supabase organisation is on the Free plan, which has no downloadable or restorable daily backups, so the drill is a
read-only logical dump of production taken on the owner's Windows PC, restored into a second, free Supabase project
(created by the owner; any EU region), then checked. The runbook is `docs/OPERATIONS.md` ("Backup and restore drill"),
with the owner's steps at the top and the Supabase Pro variant at the end. The owner runs every command; Claude never
connects to production or sees a password or key.

Scripts in `scripts/restore-drill/` (PowerShell for Windows, each calling a small TypeScript tool through the repo's
`tsx`):

| File | What it does |
|---|---|
| `0-set-variables.ps1` | Sets `PROD_DB_URL`, `RESTORE_DB_URL`, `PROD_API_URL`, `PROD_SECRET_KEY`, `RESTORE_API_URL`, `RESTORE_SECRET_KEY` and `DRILL_DIR` for the window only. Passwords and keys are typed hidden (`Read-Host -AsSecureString`), so they never reach the screen or PowerShell's history; the password is put into the copied Session pooler string, URL-encoded. |
| `1-dump.ps1` | Read-only dump with PostgreSQL 17's `pg_dump` and `pg_dumpall`, filtered exactly as `supabase db dump` (Supabase CLI 3.1.0) does, so Docker isn't needed: roles without passwords, the app's schemas, the migration history, the data (auth users and identities, Storage buckets and file metadata, every app table), plus the app's own triggers on `auth.users` and policies on `storage.objects` (`sql/extras.sql`, which the CLI's schema dump leaves out) and the pg_cron jobs (`sql/cron-jobs.sql`, `sql/cron-restore.sql`). Counts production just before and just after the dump. Writes a manifest with SHA-256s. The dump folder must be outside the repo. |
| `2-restore.ps1` | Refuses unless `RESTORE_DB_URL` is another database than `PROD_DB_URL` (same host refused; one exception, Supabase's shared Session pooler host of one region with two different project refs), the target holds no app tables, and the owner types the restore project's ref. Then one `psql --single-transaction`: roles, schema, extras, history, the app's ENABLE ALWAYS triggers paused (`sql/always-triggers-off.sql`), data with `session_replication_role = replica`, triggers back on, the cron jobs scheduled again and turned off in the same statement, then `sql/disable-side-effects.sql` (any active job off, any trigger that sends HTTP disabled, outbound-HTTP functions counted). Afterwards it checks no cron job is active. Timed. |
| `3-storage-copy.ps1` (`storage-copy.ts`) | Copies every Storage file through the Storage API (Supabase's migration method) to the same bucket and path, upsert, 5 at a time; production through a read-only wrapper (list and download only). Counts per bucket, then both sides again with a SHA-256 comparison of up to 3 files a bucket. Failed paths go to a private file, never the screen. |
| `4-check.ps1` (`counts.sql`, `sql/isolation-probe.sql`) | Counts only, side by side: production before and after the dump and the copy (rows in every `public` and `private` table, auth users and identities, migrations and the latest one, RLS tables, policies, functions, triggers, buckets and files per bucket, cron jobs and active ones), the tenancy isolation probe on the copy (rolled back), Storage files through the API, and the timings. Saved as `check-report.txt` for the owner to paste back. |
| `5-verify-key.ps1` (`verify-key.ts`) | Asks for the saved personal data key (hidden), reads one encrypted value (bank account, NIN or RSA PIN on `workers`) from the copy only, read-only, and decrypts it with the app's own code. Prints only `Key works: yes` or `Key works: no (<reason>)`. The key goes to Node on standard input, never a command line, variable on disk or log. Runs after the restore. |

The decryption steps moved, unchanged in behaviour, from `src/server/crypto/pii.ts` into
`src/server/crypto/pii-core.ts` (format, AAD, AES-256-GCM given a key; no environment read), which `pii.ts` and the
new `src/server/ops/pii-key-check.ts` both use, so the key check runs the app's real code.

Tests: `tests/unit/restore-drill/restore-drill.test.ts` (the dump filters against the CLI's edits, the host and
Storage guards, the dump folder outside the repo, the counts comparison, the guard before any connection, the cron and
HTTP switch-offs inside the restore transaction, read-only SQL on production, no secret printed, no project ref) and
`tests/unit/restore-drill/pii-key-check.test.ts` (a generated key gives yes, a wrong key, a moved value or an unknown
version gives no, and the output never holds the plaintext, key or ciphertext). The whole drill was rehearsed in a
cloud session with PowerShell 7.4 and PostgreSQL 17.11 between two throwaway local Supabase stacks (migrations applied
and test data plus 61 Storage files on the source): 228 counts agreed, the isolation probe passed (865 table checks,
0 rows of other companies seen; a planted `using (true)` policy made it fail as it should), all files copied with equal
SHA-256, and the key check said yes for the right key and no for a wrong one. Not rehearsed: a hosted project
(permissions on `auth` and `storage`, the Session pooler) and Windows PowerShell 5.1; the first real drill is the test.

**Claude defaults under the owner's delegation, 11 Dec 2026** (confirm or change):

1. `pg_dump` 17 with the Supabase CLI's own filters, written out in `scripts/restore-drill/lib.ts`, instead of
   `supabase db dump` (which needs Docker on Windows).
2. Left out of the data: auth sessions, refresh tokens, MFA challenges and AMR claims, one-time tokens, flow state and
   Supabase's sign-in log (no production token, link or address on the copy; people sign in again), `net` and
   `supabase_functions` (never replay HTTP calls or webhooks), pg_cron run history.
3. pg_cron jobs are restored by name, schedule and SQL through `cron.schedule` and turned off in the same statement
   (Supabase gives `postgres` only SELECT on `cron.job`, so its rows can't be loaded). They stay off on the copy.
4. The app's ENABLE ALWAYS triggers (insert-only guards, truncate guards, the audit-log note hiding) are paused for
   the data load only and turned back on in the same transaction, so rows go in exactly as production holds them.
5. The restore goes only into an empty project; a second drill uses a fresh project.
6. The isolation check on the copy is a SQL probe (up to 5 members of different companies, every public table with
   `organisation_id`, plus the signed-out role), because `tests/rls/isolation.test.ts` refuses hosted projects by
   design; that suite keeps running in CI on every pull request.
7. Production's counts are taken just before and just after the dump; a copy count between the two passes as
   `within`.
8. Storage: a byte check (SHA-256) of up to 3 files a bucket; failed paths only in a private file.
9. A drill-only secret key on each project, deleted afterwards; restore project with sign-ups off and no SMTP.
10. The key check reads the first stored value on `workers` (bank account, then NIN, then RSA PIN), whose context is
    its own row; values held elsewhere for another place (bank-detail changes) are not used.
11. Run the drill after the PII key change (slice 9.0b), with the current key saved in the password manager: Vercel
    can't reveal a key marked Sensitive.

**Review fixes (security review of PR #204, 11 Dec 2026: no High, 3 Medium, 9 Low, all fixed):**

| Finding | Fix |
|---|---|
| M1 Storage copy could write to production with swapped variables | `storageTargetProblem` now takes all four strings: each project URL must name the same project as its own database string (`PROD_API_URL` to `PROD_DB_URL`, `RESTORE_API_URL` to `RESTORE_DB_URL`), the databases must pass `restoreTargetProblem`, and the URLs must differ. A structural marker backs it: step 2 creates, inside the restore transaction, a `restore_drill` schema with one row and a private `restore-drill-marker` bucket (`sql/marker.sql`); step 3 refuses unless the destination's Storage API shows the bucket and the source's doesn't (`markerProblem`). counts.sql leaves the marker out. Step 1 refuses a "production" that carries it. |
| M2 4-check skipped the guard without PROD_DB_URL before the write-and-rollback probe | `4-check.ps1` always requires `PROD_DB_URL`, always runs `guard-db`, then checks the copy's marker before anything else; the probe itself raises an error on a database without the marker. `5-verify-key.ps1` and `verify-key.ts` check the marker too. |
| M3 Database passwords on process command lines | `0-set-variables.ps1` keeps `PROD_DB_URL` and `RESTORE_DB_URL` without the password and stores `PROD_DB_PASSWORD` and `RESTORE_DB_PASSWORD` apart. Every `pg_dump`, `pg_dumpall` and `psql` call goes through `Invoke-Pg`, which sets `PGPASSWORD` for that one call and removes it in a `finally`; `verify-key.ts` gets it the same way. A connection string that still holds a password is refused. The runbook's Pro snippet does the same. |
| L1 Verbose psql errors | Restore, probe and every SQL file run with `-v VERBOSITY=terse -v SHOW_CONTEXT=never`; the runbook tells the owner to send only the `ERROR:` line. |
| L2 Auth tokens on the copy | `disable-side-effects.sql` blanks `auth.users`' confirmation, recovery, email-change (new and current), reauthentication and phone-change tokens. The runbook lists password hashes and MFA secrets among the dump's contents. |
| L3 TLS not verified | `PGSSLMODE=verify-full` with Supabase's CA (`PGSSLROOTCERT`, a bundle of the certificates downloaded from each project's Database settings > SSL Configuration); `verify-key.ts` uses `ssl: { ca, rejectUnauthorized: true }`. No CA file means the scripts stop, never a weaker connection. `PGSSLMODE=disable` is accepted only for loopback rehearsal stacks. |
| L4 One ref per side | `parseDbUrl` keeps the user ref and the host ref apart. Refused: refs that disagree on either side, any restore ref equal to any production ref, a restore side with no ref. |
| L5 Key check outside the fence | `@/server/ops/pii-key-check` joins the ESLint personal-data fence; `tests/unit/pii-key-boundary.test.ts` allows it only in `src/server/` and `scripts/restore-drill/verify-key.ts`, and never in a client module. |
| L6 Project ref in the report | `describe-db` prints the region only ("restore project, region eu-central-1"); the ref is shown only on screen for step 2's typed confirmation (`ref-of`). |
| L7 Dump in OneDrive | `drillDirProblem` refuses a drill folder under `$env:OneDrive` or `$env:OneDriveCommercial`. |
| L8 Pro variant order | The runbook checks SMTP and sign-ups first, then at once runs `marker.sql` and `disable-side-effects.sql` in the new project's SQL editor (a physical backup brings the cron jobs active). |
| L9 Replica triggers, indirect HTTP, per-table control | `always-triggers-off.sql` pauses ENABLE REPLICA triggers as well and restores each in its own mode; HTTP-reaching functions are followed through up to 5 levels of calls by name, triggers on any of them disabled and each named in `restore_drill.side_effects`, which step 2 prints; the isolation probe prints a per-table positive control line (own rows, seen, other companies seen). |

Rehearsed again after the fixes (11 Dec 2026), between two throwaway local stacks under the shared lock: the drill ran
end to end (228 counts agreed, isolation probe passed with per-table controls, 61 files copied with equal SHA-256, the
marker present, six auth token columns blanked, the key check yes and no). Refused as they should be: swapped Storage
URLs and keys (the source carried the marker), 4-check without `PROD_DB_URL`, 4-check and the key check with the
database strings swapped (no marker on the "copy"), step 1 pointed at the copy, a second restore into the copy,
`verify-full` with no CA file (scripts and `verify-key.ts`), and a connection string still holding a password. A trigger
reaching `net.http_post` through two other functions was disabled and all three functions named.
### Drill timing (owner, 12 Dec 2026)

The owner chose to run the drill when the first live customer is near, not now: all production data is fake until
then. Before onboarding that customer: upgrade to Supabase Pro, run the drill on a daily backup ("On Supabase Pro" in
docs/OPERATIONS.md) including step 7's saved-key check, and if the key check says "no", do the PII key change (9.0b)
before any real data goes in. A first free-method attempt on 12 Dec 2026 stopped at step D because Supabase's
connection strings changed format; the setup script now accepts them (PR #206).

## What 9.2 built

Slice 9.2 (branch `slice/9-2-data-export`, migration `20261212110000_data_export.sql`): the company's full data
export, a person's data request (NDPA), and closing the account with deletion after 3 months (owner decision 13; 12 months from DR.1, 18 Dec 2026),
the deletion itself switched off until the lawyer and accountant answer (docs/RULES_NIGERIA.md "Data retention after
a company leaves").

**Database.**
- `data_exports`: one insert-only row per export built (kind `company` or `worker`, the worker, with or without
  files, who built it, when; MLDE1, truncate guard, audited). Written only by `private.data_export_begin`
  (`begin_data_export`), which refuses Lira (MLDX0), a caller with no trusted session (MLDX1), the wrong role (42501:
  company export owner and super admin; a person's export also HR), a role hiding Settings or People (MLAR1), an
  unknown worker (MLDX2), one's own record unless an owner (MLDX3), and the limits: company exports 2 an hour and 5 a
  day per company (MLDX4), a person's exports 10 an hour per builder and 30 a day per company (MLDX5). The row is the
  limit's count and the record of who built a person's copy and when.
- `worker_data_requests`: a worker asks from their own login (`request_my_data_copy`: one open at a time, MLDR1; 3 in
  30 days, MLDR2; MC.2's linked managers too). The next export built for them answers it (open to fulfilled, forward
  only, never deleted, MLDR3). Read by owner, super admin, HR and the worker (their own).
- `company_closures`: an owner closes the account (`close_company`: owners only MLCL1, a password sign-in from the
  last 5 minutes as FP.3 MLCL2, once MLCL3); deletion is due 3 calendar months after the closing day in the
  company's time zone (checked in the table). `reopen_company` before the date (MLCL4, MLCL5); forward only (MLCL6).
  Every manager of the company reads it.
- The export's reads all take an export id the caller began in the last 20 minutes (MLDX6): the catalog
  (`data_export_catalog`: every public table with `organisation_id`, the columns `authenticated` may be granted, never
  a hash, token, secret, password or raw PostGIS value, its key, its CR.4 area and the columns pointing at a worker),
  the company's Storage objects (`data_export_storage_objects`, `data_export_storage_summary`), and for a person their
  files, audit rows, punch locations and the incident reports withheld from them (`data_export_worker_files`,
  `_audit`, `_locations`, `_withheld`).
- The daily job's functions, service role only, definers in `private` with public wrappers:
  `company_closure_notices_due`, `claim_company_closure_notice`, `company_deletions_due`, `company_deletion_plan`,
  `delete_company_data`, `company_storage_to_clear`, `company_storage_objects`, `company_storage_cleared`.
  `delete_company_data` needs the closure due (MLCL7) and the company's id typed again (MLCL8); it removes every
  row of the company in public and private in one transaction, each table's own triggers switched off by name and
  back on exactly as they were (ALWAYS stays ALWAYS), retrying tables in passes until references are gone (MLCL9 if
  it can't finish), then the company row; `private.company_deletions` remembers it until its Storage files are
  removed. CR.4 `area_tables` rows and restrictive policies for the three tables; isolation registry
  `tests/rls/tables/zzzzzzzzzzzzzzzzzzzz_data_export.ts`.

**App.**
- Settings > Data and export (`/app/settings/data`, owner, super admin and HR; linked from Settings and Settings >
  Company): the company export with the files' count and size and two signed links (with files, without), the data
  requests waiting (with a link to each person's page), and closing or reopening the account (owners; password and
  CLOSE typed; the warning gives the deletion date). A banner shows the deletion date while closed.
- The company export (`/app/settings/data/export`, `src/server/data-export/company-export.ts`): a ZIP streamed while it
  is written (`zip-stream.ts`: data descriptors, CSV deflated in pieces, files stored, no ZIP64), one CSV per table in
  `data/<area>/`, `data/company/organisations.csv` and `team-members.csv` (names, no email or phone), Storage files in
  `files/<bucket>/`, and a README.txt (what each file is, rows, first and last dates, how values are written, what was
  left out). Tables are read as the person under their own RLS, by key past 1,000 rows (`tables.ts`); Storage files
  are read with the secret key on the server, only the objects the database listed for this export. Caps: 2 GB and
  50,000 files of Storage (else "export without files"), 4 minutes and 3.5 GB of ZIP (the rest is marked "Not reached"
  and the README says NOT COMPLETE).
- A person's export (`/app/people/[id]/data-export`, `worker-export.ts`): every table with a column pointing at them,
  their employee row, punch locations, audit rows about them, and their files (payslip PDFs, certificates, set-off
  agreements, relief proofs, clock-in selfies, photos they added to their own reports). Their personal numbers are
  decrypted here only, each under its own sealing context. "Their data" section on the employee page with the signed
  link, the open request and who made earlier copies.
- The worker app's Me page: "Your data", "Ask for a copy of my data", and the request's status. HR (else owners and
  super admins, never the person) is emailed once per request (`data-request` template, shared caps).
- Links: `src/server/data-export/links.ts`, HMAC-SHA256 with the `data-export-link` subkey, signed for the person,
  company and file, 15 minutes; the route checks the link, then `runMutation()` the packs and area, then the database
  everything else. Start and finish are audited (`data_export.company_started`/`_finished`,
  `data_export.worker_started`/`_finished`, counts only). Nothing is stored, emailed or logged; logs carry error names.
- Closure emails (`company-closure` template) to every owner: at once on closing, 14 days and 1 day before the date
  and on reopening, from the new daily cron `/api/cron/company-closures` (05:00), each once per closure. The same job
  lists the companies due and what each holds, and deletes only when `COMPANY_DELETION_ENABLED` is exactly `true`.
- Capabilities `company.close_account`, `company.reopen_account`, `me.request_data_copy`, all `agent: false`; the
  exports are route handlers, never Lira.

**Tests.** `tests/unit/data-export/export.test.ts` (CSV escaping and the formula guard, the streaming ZIP read back
through its central directory and data descriptors, safe names, paging past 1,000 rows, a refused table noted, the
README, the links, the response stream, both exports end to end on a fake client, the closure job with and without
the flag), `tests/rls/data-export.test.ts` (roles, limits, Lira, export ids, requests, own record, closure with and
without a fresh password, deletion refused to members and before the date, and a due company deleted whole with the
guards restored and another company untouched), `tests/e2e/data-export.spec.ts` (owner download, edited link
refused, HR's view, 390 and 1440).

**Claude defaults under the owner's delegation, 11 Dec 2026:**
1. Personal numbers stay encrypted in the company export: an `_enc` column says "Encrypted" where a value is held (no
   ciphertext, no last four beyond the `_last4` columns already stored). A bulk file of every NIN and account number is
   the riskiest thing the app could hand out; owners see them on screen and a person's own copy has theirs.
2. The company export is read as the person under their own RLS: a super admin whose role hides an area, or rows the
   database hides from everyone (FU.1 notes), are not in it; the README lists tables that couldn't be read.
3. Storage left out of the company export: payroll bank files (account numbers, rule 6), people import uploads,
   bank statements (the company has them from its bank) and clock-in selfies (each person's own copy has theirs).
4. Limits: company export 2 an hour and 5 a day per company; a person's export 10 an hour per builder and 30 a day per
   company; requests one open and 3 in 30 days.
5. Caps: Storage 2 GB and 50,000 files per export; 4 minutes and 3.5 GB of ZIP. Beyond the Storage cap the owner
   exports without files and asks support (a split export is a follow-up).
6. Empty tables are not written; the README lists them as checked and empty.
7. A person's copy includes exact punch locations (their own data) and the audit rows about them (who changed what,
   by user id), and leaves out rows that only name them as someone else's line manager or crew supervisor.
8. Incident reports that name the person are left out of their copy and counted in its README (FU.1); managers'
   notes on their own reports are left out too; photos are only those they added.
9. One's own record: only an owner may build their own copy (owners read every row anyway); HR and super admins ask
   another person (MLDX3).
10. A worker's request is in scope, kept small: in-app button, an email to HR, answered by the next copy built.
    Handing the file to the person is outside the app.
11. Closing takes effect the same day; the app keeps working while closed (read-only mode belongs to 9.4); any owner
    reopens until the deletion has run (review fix L9); deletion after 3 calendar months (end of month clamped, as
    Postgres).
12. Closure emails go to every owner (at most 10), outside the shared manager email caps, once per kind per closure.
13. Deletion removes everything, posted documents included, without editing them first (rule 5), through the
    transaction-local bypass (review fix M2), with a 5-second lock timeout. Auth logins are left (they may belong to
    other companies); worker-only logins of a deleted company are a follow-up.

**Review fixes (PR #203, 11 Dec 2026; one High, two Medium, nine Low; same migration):**
- **H1 Incident photos reached the person a report names.** The definer reads listed photos by bucket. Now a company
  export's photos (`private.data_export_object_shown`) and a person's copy (`data_export_worker_files`) carry a photo
  only from a report the builder reads: owners every one; others (admin, HR or ops manager packs; a super admin holds
  admin) never one in `private.incidents_about_me()` (FU.1). RLS tests: a super admin named in a report gets none of
  its photos in the company export (owner does); HR named in a worker's report gets none in that worker's copy
  (another HR does).
- **M1 The definer reads skipped CR.4 areas.** Each bucket has its area (`private.data_export_bucket_area`: payslips,
  payroll-evidence, payroll-relief-proofs and set-off-agreements Payroll; incident-photos Attendance; cost-evidence
  Costs; invoices and billing-evidence Invoices; certificates People; contract-docs Clients; org-assets Settings) and
  is carried only when the role shows it, in the listing and the size summary. A person's copy: payroll files only
  with Payroll, selfies and punch places only with Timesheets or Attendance, audit rows of a table whose every area
  (`private.area_tables`) the role hides left out. The README's "Left out for your role" names each hidden part
  (and, for anyone but an owner, reports that name them). RLS test with a custom HR role showing People only.
- **M2 The deletion locked the whole app.** No DDL now. `private.delete_company_data` records its transaction in
  `private.company_deletion_runs` and sets `metalira.deleting_org`; every one of the 355 triggers that fire on DELETE
  in public and private was recreated with `WHEN (NOT private.deleting_company_row(old.organisation_id))` (row-level,
  table with `organisation_id`, not also on INSERT: only the deleting company's rows) or `WHEN (NOT
  private.deleting_company())` (the rest: the deletion's transaction only), joined to any WHEN it had, and switched
  back on exactly as before. Found by a query over `pg_trigger`; the RLS test repeats it, so a later trigger without
  the bypass fails, and checks the setting alone opens nothing. Tables are deleted in foreign-key order from
  `pg_constraint`; tables that point at each other (workers and memberships or departments, timesheet lines and work
  units, scope versions and changes, exports and requests) go together in one statement whose references are
  checked at its end. `lock_timeout` 5 s; the organisation row is locked as closing and reopening lock it. The flag,
  due date, id typed twice and service-role-only rules stay. The real-deletion test still deletes a due company whole
  and leaves another untouched.
- **L1** Closing also waits 14 days after a password reset or an emailed sign-in link (FP.3's
  `solo_recent_recovery`, MLCLA). Reopening doesn't.
- **L2** A closure notice whose every email failed is released (`release_company_closure_notice`) and tried the next
  day.
- **L3** A value is decrypted only on the subject's own row (`workers.id`, else `worker_id`); anything else says
  "Encrypted".
- **L4** Storage names are checked in SQL (`private.data_export_name_ok`: the company's folder, plain characters, no
  `.`, `..` or empty segment, at most 400 characters) and again in `readObject` before the secret key reads.
- **L5** `safeZipPath` trims after cutting and keeps the whole path within 240 characters; a file whose download fails
  or throws is "Couldn't be read".
- **L6** A person's copy has the company export's 3.5 GB cap and at most 5,000 stored files.
- **L7** The request is answered only when the copy is finished and complete (`finish_data_export`, the builder's own
  export), never when it begins.
- **L8** Every export read checks the role again for its kind (`data_export_mine`).
- **L9** An incident's `client_summary` is left out of the person's copy. Reopening: **Claude default under the
  owner's delegation, 11 Dec 2026**: an owner may reopen until the deletion has actually run, even past the date
  (default 11 above changes accordingly; MLCL5 is no longer raised).
- CI: `data_exports` and `worker_data_requests` are declared not work records in
  `tests/rls/work-records-hook.test.ts` (**Claude default under the owner's delegation, 11 Dec 2026**: a copy of
  someone's data and a request for one record nothing worked or paid).

**Re-review fixes (6657feb, 11 Dec 2026; no High; same migration):**
- **L-A** The trigger recreation runs under `lock_timeout = '3s'`: a deploy that can't take a table fails at once
  instead of queueing behind the app. **Deploy this migration at a quiet time** (it recreates 355 triggers).
- **L-B** The guard test now requires the exact top-level `(NOT private.deleting_company_row(old.organisation_id))`
  for a FOR EACH ROW trigger on a table with `organisation_id` that doesn't fire on INSERT, else `(NOT
  private.deleting_company())`, alone or joined with AND to the trigger's own WHEN.
- **L-D** In a person's copy, any value, table or file that couldn't be read (or a read cut short) makes the copy
  NOT COMPLETE, so it never answers the request; a refused `finish_data_export` (returned, not thrown) is logged by
  its code. Unit tests.
- **Rule for later migrations:** a migration that adds a trigger firing on DELETE in public or private must write the
  bypass in its own WHEN clause (the row form where it applies); the guard test fails otherwise. 8.8's migration
  (unmerged) is renumbered after `20261212110000` and given the bypass by hand.
- **Known follow-up (L-C, left as is):** the bypass check in a WHEN clause also runs on UPDATE for triggers that fire
  on UPDATE OR DELETE; it reads a setting first and is cheap, but a measured check on a busy table is a follow-up.

**Waiting for the owner, lawyer and accountant:** the retention periods and legal hold (docs/RULES_NIGERIA.md), then
whether to set `COMPANY_DELETION_ENABLED=true` in production (**answered 18 Dec 2026: 12 months, slice DR.1; the
owner may set the flag once DR.1 is merged**); the deadline for answering a data request. Not run
here: the e2e spec and a production build (this worktree's shared `node_modules` sits outside Turbopack's root and
Playwright's browsers couldn't be downloaded); CI runs both.

## What DR.1 built (data kept 12 months after a company leaves)

Owner, 18 Dec 2026, as the lawyer's and accountant's answer to "Data retention: how long to keep data after a
company leaves": "12 months". Covered by the standing Phase 9 merge approval. Branch
`slice/dr-1-retention-12-months`, migration `20261218100000_retention_12_months.sql`.

- **Database.** The check `company_closures_three_months` is replaced by `company_closures_retention`: the deletion
  date is the closing day plus 12 calendar months (`closed_on + interval '12 months'`); a closure reopened before
  DR.1 keeps its 3-month date. `private.close_company` (AP.2's body) and `private.platform_company_ban_apply`
  (AP.3's body) are restated whole with 12 months. No new table or trigger; the daily job's functions read the
  stored date and are unchanged.
- **Closures still open (Claude default under the owner's delegation, 18 Dec 2026):** moved to 12 months from their
  own closing day, since the owner's rule now says 12 months and nothing has been deleted
  (`COMPANY_DELETION_ENABLED` was never on). One audited update (audit_log `company_closures.update` with before
  and after), with the closure guard off for that statement only and back on ENABLE ALWAYS. The 14-day and 1-day
  reminders an owner already had for the old date are released so they go again before the new date; a ban's
  closure keeps its reminders marked sent (the ban's notice replaced them); the closing email is not sent again.
  Nothing is deleted from any company's data.
- **App.** `RETENTION_MONTHS` is 12 (`src/lib/data-export.ts`): Settings > Data and export (the section text and
  the close-account warning, "deleted on <date>, 12 months from today"), the closing and reminder emails
  (`company-closure`), the ban email (`company-hold`, "kept for 12 months"), the admin portal's ban confirmation
  ("deleted in 12 months") and System health ("deleted 12 months after closing"), the capability description.
  Reminders stay 14 days and 1 day before the date.
- **Tests.** `tests/unit/data-export/export.test.ts` (12-month dates, leap years, `RETENTION_MONTHS`),
  `tests/rls/data-export.test.ts` (closing is 12 months ahead; a 3-month open closure refused by the check; a
  reopened 3-month one stands; a closure 4 months old is not due and `delete_company_data` refuses it, MLCL7),
  `tests/rls/admin-customer-actions.test.ts` (a ban's closure is 12 months), the isolation registry and AP.2's
  overview test on 12 months, `tests/e2e/data-export.spec.ts` (the warning's date and "12 months from today").
- **Owner:** `COMPANY_DELETION_ENABLED=true` (server-only, Vercel) may be set once DR.1 is merged. The legal texts
  (`docs/legal/`, `/legal/*` pages) still say 3 months and change with the lawyer's final versions.

## What 9.3 built

Slice 9.3 (branch `slice/9-3-privacy`, migration `20261212140000_legal_documents.sql`): the legal texts as drafts for
the owner's lawyer (owner decision 11), the public pages that show them, the customer DPA's acceptance, and the
remaining consent wording for clock-in location, selfies and incident photos turned into notice wording (CLAUDE.md
rule 9). The owner said "Start 9.3" on 12 Dec 2026. **Nothing here is legal advice and no Nigerian legal rule is
Claude's own:** the texts cite only the NDPA 2023 s.41 point the employment lawyer made on 4 Dec 2026; everything else
is marked "confirm with the lawyer" or left as a `[LAWYER: ...]` or `[OWNER: ...]` placeholder.

**Documents (`docs/legal/`, each with the "DRAFT, not approved: for the owner's lawyer" banner and version 0.1).**
- `worker-privacy-notice.md`: the full notice in plain English for guards and cleaners: the customer company as
  controller and Metalira as processor; what the app records (checked against the tables: no BVN is held, so none is
  listed); the purpose and lawful basis per purpose (contract, legitimate interests, legal obligation, never consent);
  Lira (manager and crew supervisor Lira as built; worker Lira "not available yet"); who sees what; the services used
  (Supabase in Ireland, Vercel in Dublin, Resend, Sentry, OpenRouter, the bank-account name lookup provider); transfers;
  retention (selfies 90 days, Lira usage 400 days, 3 months after a company leaves, the rest for the lawyer); rights
  (the worker app's "Ask for a copy of my data" from 9.2, change requests, the NDPC); security; contacts as placeholders.
- `customer-dpa.md`: the agreement between the customer company and Meta Lira Technology LTD: subject matter, nature,
  purpose, duration, data subjects and types, both parties' obligations, the security measures as built (RLS tenancy and
  the isolation test, column encryption and masking, two-person rule, audit log, private buckets and signed links,
  sign-in limits and revoked sessions, 9.0 hardening, backups), sub-processors with purpose and location (MapTiler
  included: map tiles only), notice of changes, data subject requests (9.2), breach notice (`[LAWYER: hours]`),
  deletion after 3 months (9.2, flagged), audits, transfers (the OpenRouter SCCs not claimed), liability and law as
  placeholders, acceptance in the app.
- `dpia.md`: clock-in location, selfies and group photos, incident photos and Lira: the processing, necessity and
  proportionality, risks with likelihood and severity, the measures built (with their slices), actions before sign-off,
  and the sign-off block.
- `ropa.md`: the Record of Processing Activities, one row per activity, as processor (A) and as controller (B).
- `README.md`: what each is, its status, and the lawyer's and owner's to-do lists.

**In the app.**
- Legal documents are code constants (`src/lib/legal/documents.ts`: key, title, version, path), their texts copied
  from `docs/legal/` into `src/lib/legal/texts.generated.ts` by `node scripts/legal/sync-texts.mjs`; a unit test fails
  while they differ. The database knows the versions (`private.legal_document_known`). The bank-account lookup
  provider's name is a placeholder filled in on the server from `src/server/billing/legal-provider.ts`, because provider
  names stay in `src/lib/payments/` and `src/server/billing/`.
- Public pages `/legal/worker-privacy` and `/legal/dpa` (no session; the marketing header and footer; `noindex` while
  a draft) with the version, a "Draft" badge and a draft line. The safe reader `src/lib/legal/markdown.ts` draws
  headings, paragraphs, lists and tables; no HTML is injected.
- The worker app notice links to the full Worker Privacy Notice (the gate's screen, the invite screen and My time).
  While the switch is off it is version **2.1**: 2.0's meaning, notice wording for location, and the link marked
  "(draft)". A minor version: nobody is asked again, because recording a reading of a draft could mislead.
- Settings > Company > Data protection (owner, super admin, admin): the DPA's version, the Draft badge, "Read it", the
  company's acceptances, and for owners the accept form once the switch is on. With the switch off it says "The DPA is
  being finalised; you'll be asked to accept it." Nothing blocks.
- Sign-up (the set-password step that creates the company): with the switch off, a line that the DPA is being
  finalised; with it on, a required tick box, recorded after the company is created (best effort: Settings asks again
  if it fails).
- Settings: once the switch is on, an owner whose company hasn't accepted the DPA's current major version sees a banner
  linking to Data protection, until it is accepted.
- Capability `company.accept_dpa` (owner, Settings area, `agent: false`).

**Database (migration `20261212140000_legal_documents.sql`).**
- `private.consent_notice_known` gains location 1.1, selfie 1.1 and app notice 2.1 (3.0 waits for the approval
  migration, review L8); `consent_notice_major` is
  unchanged (location 1, selfie 1, incident photo 2, app notice 2), so no reading stops counting, the switch never locks
  anyone out of clock-in, and kinds and codes (MLCN3, MLPU6, MLINA) are as they were.
- `public.dpa_acceptances` (company, version, the owner, the time): one row per company and version; insert-only
  (MLLG3, enabled always, with 9.2's deletion bypass `WHEN (NOT private.deleting_company_row(old.organisation_id))`);
  truncate guard (MLTRN); audited; RLS read by owner, super admin and admin; CR.4 read-only `area_tables` row
  (Settings) and restrictive policy; isolation registry `tests/rls/tables/zzzzzzzzzzzzzzzzzzzzzz_legal_documents.ts`.
  No `worker_id`, so no work-records declaration.
- `accept_customer_dpa(org, version)`: owners only (MLLG1; super admins, admins, HR and Finance refused), never through
  Lira (MLLG0), never a 0.x draft and only an approved version in `private.legal_document_known` (MLLG2; none
  until the approval migration, review M1), the Settings area (MLAR1); a second owner accepting the same version gets
  the first row back.

**The switch, for the owner.** `LEGAL_DOCS_APPROVED` is a server-only setting in Vercel, off unless it is exactly
`true`. A text counts as approved only when the switch is on AND its version is not a 0.x draft (review M1), and the
database knows only approved versions. So approval is two steps: (a) after the lawyer approves, Claude sets both texts
to version 1.0 with an "approve" migration that restates `private.legal_document_known` with `('customer_dpa', '1.0')`
and `('worker_privacy', '1.0')` and adds `('app_notice', '3.0')` to `private.consent_notice_known`; (b) the owner sets
`LEGAL_DOCS_APPROVED=true` in Vercel and redeploys (the pages read it when built). The switch alone changes nothing
while the texts are 0.x. Once both are done:
1. the worker app notice becomes version **3.0** (the lawyer's update line naming the Worker Privacy Notice), shown once
   to every worker on their next visit and its reading recorded (a 2.x reading no longer counts in the app; the
   database still accepts it for clock-in);
2. owners are asked once to accept the DPA's version: at sign-up (required) and on Settings (banner and form);
3. the pages drop the Draft badge for a version that isn't 0.x.
Turning it off again goes back to 2.1 and "being finalised"; recorded readings and acceptances stay.

**Consent wording turned into notice wording (copy only; kinds, tables and codes unchanged).**
| Where | Before | After |
|---|---|---|
| Location notice (`CONSENT_NOTICES.location`, 1.0 to 1.1) | "I agree to share my location when I clock in or out"; "When you clock in or out, the app records where your phone is, once, to check you are at your site." | "I have read how my location is used when I clock in or out"; "We record where your phone is when you clock in or out, or scan a patrol checkpoint, once each time, to check you are at your site. Your employer needs this to run your shifts and pay you for them." |
| Selfie notice (1.0 to 1.1) | "I agree to take a selfie when I clock in"; "…to show it was you." | "I have read how the clock-in selfie is used"; "…to show it was you, so nobody else can clock in for you." |
| Worker app notice (2.0 to 2.1) | "…and only after you agree on the clock-in screen." | "Your location is recorded only when you clock in or out, or scan a patrol checkpoint, and the clock-in screen tells you how before your first clock-in." plus the link to the full notice |
| Me > Location and selfie (`workerMessages.consent`) | "What the app collects when you clock in, and your choices."; "You choose whether to agree to each. You can change your mind here at any time."; "If you don't agree, your supervisor clocks you in and out instead…"; "I agree"; "Withdraw"; "You agreed on …"; "You have not agreed"; "You withdrew on …"; "Saved. You agreed."; "…so you can't agree to this." | "What the app records when you clock in, and why."; "Read each notice before your first clock-in."; "If you would rather not clock in with your phone, tell your supervisor: they clock you in and out instead…"; "I have read this"; "Withdraw my reading"; "You read this on …"; "Not read yet"; "You withdrew your reading on …"; "Saved. You read this notice."; "…so you can't record this." |
| Clock screen (`workerMessages.clock`) | "Clocking in uses your location. Agree below to clock in on your phone. If you don't agree, …"; "You haven't agreed to share your location, … You can agree at any time." | "We record your location when you clock in, to check you are at your site. Read the notice below to clock in on your phone. If you would rather not, …"; "You haven't read the location notice, … You can read it at any time." |
| Crew clock-in (`workerMessages.crew.photoNoConsent`) | "…hasn't agreed to photos." | "…hasn't read the selfie notice." |
| Checkpoint scan (`workerMessages.checkpoint`) | "Agree to share your location first"; "…Agree on the Clock screen…"; refusal "Agree to share your location on the Clock screen, then scan again." | "Read the location notice first"; "…Read the location notice on the Clock screen…"; "Read the location notice on the Clock screen, then scan again." |
| Incident report offline (`workerMessages.incident.photoNoticeOffline`) | "To add photos, first agree to the photo notice…" | "To add photos, first read the photo notice…" |
| Lira supervisor clock-in card (`crew-card-previews.ts`) | "Agree to share your location first (Me, then Privacy)…" | "Read the location notice first (Me, then Location and selfie)…" |
| Self-onboarding form (`onboard-forms.tsx`) | "If you don't agree, your supervisor clocks you in instead." | "Tick each notice once you have read it. If you would rather not clock in with your phone, your supervisor clocks you in instead." |
| Onboarding review (`people/onboarding/[id]`) | "Consent: Location: agreed / not given · Selfie: agreed / not given" | "Clock-in notices: Location notice: read / not read · Selfie notice: read / not read" |
| Capability descriptions (`me.accept_consent`, `me.withdraw_consent`, `me.incident_photo_consent`, `consents.summary`) and agent notes | "agrees", "consent", "Consent is the worker's own choice" | "records reading the … notice", "withdraws their reading", "acknowledges", "Reading a notice is the worker's own act" |

The incident photo notice already had the lawyer's wording ("I acknowledge", version 2.0) and is unchanged. Not
changed: the database's own refusal text for MLPU6 ("Agree to share your location first…" inside `record_punch`): the
app never shows it (it maps the code to the worker copy above), and restating `record_punch` for a string was not worth
the risk. No email template used consent wording. Tests pinned to the old copy were updated to the new copy (e2e
`clock`, `checkpoint`, `crew`, `worker-consent-inbox`, `lira-supervisor-cards`, `pay-estimate`; unit
`supervisor-cards`, `self-onboarding`, `manager-clock-in`, `app-notice`).

**Tests.** `tests/unit/legal/legal-documents.test.tsx` (texts equal the Markdown, banners and versions, versions in the
migration, no SCC claim, the provider filled in, the reader, the switch, the Draft badge, the DPA states, the flag-off
path never calls the database, the screen's three states, notice wording), `tests/unit/workforce/app-notice.test.ts`
(2.1 and 3.0), `tests/rls/legal-documents.test.ts` (versions known and majors unchanged; flag off records nothing; owner
only, Lira refused, unknown version refused; one row per version; read by owners and admins only, not another
company; insert-only and truncate guard). Run here: db reset, types, typecheck, lint, the whole unit project, and the
RLS files legal-documents, isolation, data-export, security-hardening, worker-consents-inbox, work-records-hook,
audit-reserved, crew, custom-role-areas(-db), incidents, manager-clock-in, pay-estimate, self-onboarding and
sole-owner-clock-link. Not run here: the e2e specs and a production build (CI runs both).

**The lawyer's checklist** (also in docs/legal/README.md):
1. Worker Privacy Notice: every statement, the lawful basis per purpose, retention periods, the rights and the time to
   answer a request, the NDPC complaint route, the transfer safeguards; approve the final text (version 1.0).
2. DPA: the same, plus breach notice hours, the sub-processor notice period, audits, liability, governing law and forum,
   and the 3-month deletion (with the accountant); approve the final text (version 1.0).
3. DPIA: the legitimate interests assessment, residual risk, whether to consult the NDPC; complete and sign.
4. ROPA: the format, lawful bases and retention.
5. Whether Metalira or each customer must register with or file returns to the NDPC, and whether a DPO is required.
6. Whether selfies or incident details are sensitive personal data under the NDPA.
7. The exact words of the 3.0 update line (reconstructed from the wording recorded on 4 Dec 2026).

**The owner's to-do:** fill the `[OWNER: ...]` placeholders (registered address and RC number, a privacy contact, the
regions of Resend, Sentry, OpenRouter and the lookup provider, backup retention); sign OpenRouter's DPA with SCCs, then
`LIRA_TRANSFER_SCC_CONFIRMED`; after the lawyer approves, ask Claude for version 1.0 and set `LEGAL_DOCS_APPROVED=true`.

**Claude defaults under the owner's delegation, 12 Dec 2026:**
1. Legal documents are code constants with the text copied from `docs/legal/` (not a table): the words ship with the
   code that shows them, history is in git, and the database knows only the versions.
2. The pages live at `/legal/*` with the marketing header and footer, but the footer doesn't link to them: the
   marketing copy test forbids Privacy and Terms links on marketing pages (an owner rule); the worker app, Settings
   and sign-up link to them. For the owner to decide.
3. The public pages name the bank-account lookup provider in the sub-processor list (filled in from
   `src/server/billing/`): a sub-processor list must name it, and these are legal pages, not marketing pages. For the
   owner to confirm against the "no provider names on marketing pages" rule.
4. Location and selfie notices become version 1.1 and the worker app notice 2.1 (minor: same meaning, nobody asked
   again); the database's major stays 2. (3.0 is no longer known now: review L8.)
5. Only an owner accepts the DPA (not a super admin): it binds the company. One acceptance per company and version; a
   second owner sees it accepted.
6. **Replaced by review M1:** a 0.x draft is never accepted, whatever the switch says; acceptance needs an approved
   version (1.0 or later) in the database's known list and the switch on.
7. **Replaced by review M1:** the database knows only approved versions and refuses any 0.x (MLLG2), so no path, a
   direct call included, records an acceptance of a draft.
8. At sign-up, with the switch on, the tick box is required; recording it is best effort (Settings asks again).
9. The Settings banner shows to owners on the Settings page only, until accepted; nothing blocks anywhere.
10. Acceptances are read by owners, super admins and admins (company settings), not HR or Finance.
11. Draft pages are `noindex`.
12. BVN is not listed as collected (the app holds none), unlike the brief's list.
13. Only the NDPA s.41 point from the lawyer's answer is cited; GAID 2025 is named with placeholders for its articles.

**Review fixes (PR #207, 12 Dec 2026; no High, 2 Medium, 9 Low; same migration, edited in place before merge):**
- **M1 The database let an owner accept a draft DPA.** `private.legal_document_known` now holds only APPROVED
  versions: none today (both texts are 0.1). `accept_customer_dpa` also refuses any 0.x version outright (MLLG2, "Only an
  approved version of the Data Processing Agreement can be accepted."). The approval migration adds
  `('customer_dpa', '1.0')`, so the approval is stored in the database. On the server a text counts as approved only
  when `legalDocsApproved() && !isDraftVersion(doc.version)` (`legalTextApproved` in `src/lib/legal/documents.ts`,
  `legalDocumentApproved` in `src/server/legal/approved.ts`), used by `acceptDpaSpecFor` (which also refuses a 0.x
  version), `acceptDpaAtSignUp`, `dpaState`, `loadDpaView`, the Settings prompt, the sign-up tick box and the
  set-password action; `currentAppNotice()` gives 3.0 only on the same rule for the Worker Privacy Notice. Replaces
  Claude defaults 6 and 7. RLS tests: 0.1, 0.9 and 1.0 refused even for an owner (1.0 until it is in the known list);
  with 1.0 added (as the approval migration will, restored after the test) the owner's acceptance is recorded once and
  0.1 is still refused.
- **L8** `private.consent_notice_known` no longer accepts app notice 3.0; the approval migration adds it (the owner's
  step (a) above). 2.1 stays.
- **M2** The location notice (1.1) and the worker app notice say location is recorded "when you clock in or out, or scan
  a patrol checkpoint"; a unit test checks both.
- **L1** Client incident summaries in service reports aren't built: the notice, the DPIA and the ROPA say "may include
  … [when built]".
- **L2** The notice and the DPIA say "Proposed actions are kept for a day; actions a person confirms are recorded in the
  audit log."
- **L3** The notice and the DPIA say operations and project managers may see project labour costs, which on a small
  project can show one person's pay, and that these can go to Lira (owner decision, 11 Dec 2026, slice 8.8).
- **L4** The DPA says "a dependency review at each security review", not ongoing dependency audits.
- **L5** The DPA's two-person line names the solo-owner exception for the company's own bank account (password, 7-day
  hold, cancel link to every owner).
- **L6** The DPA and the notice's retention row say "[deletion is switched on once the retention period is confirmed]".
- **L7** The notice and the DPIA say the supervisor's phone records the place of a crew clock-in.
- **L9** The invite screen takes the notice's title and body from `currentAppNotice()`, not the fixed APP_NOTICE.
Run after the fixes: db reset (types unchanged), typecheck, lint, the unit project (305 files, 5686 tests), and the RLS
files legal-documents, worker-consents-inbox, self-onboarding and isolation.
## What 9.4 built

Slice 9.4 (branch `slice/9-4-subscriptions`, migration `20261212150000_subscriptions.sql`): Metalira's own
subscription billing, **sandbox first**. Owner, 12 Dec 2026: "go with the subscription proposal"
(docs/SUBSCRIPTION_MODEL.md, now marked approved). Metalira is the seller; these invoices are a ledger of their own and
never mix with a company's client invoices.

**The model as built (the proposal, section 1).** Services ₦15,000 flat (no workers, 3 manager logins, 100 Lira
questions); Workforce ₦15,000 + ₦800 an active worker (300); Operations ₦25,000 + ₦1,200 (1,500); Complete ₦45,000 +
₦1,600 (4,000). Per-worker prices banded at the margin: 1 to 300 at the rate, 301 to 1,000 at 80%, above 1,000 at 65%.
Annual: 10 × the monthly company fee plus a committed worker count × the banded monthly price × 10, for 12 months;
active workers above the commitment billed monthly in arrears at their banded rate; nothing refunded for fewer. Lira
packs ₦10,000 for 1,000 questions, valid for the Lagos month they are paid in. Trial: 30 days of Complete, up to 50
workers, extendable once by 15 days by an owner. Missed payment: due on the invoice day, grace days 1 to 14 (reminders on
days 3, 7 and 12), read-only from day 15 until paid; full access back as soon as the payment is confirmed. All prices
are before VAT; every amount is integer kobo (rule 1).

**Database.**
- `subscription_plans`: the four plans as dated versions (rule 3), platform reference data (no `organisation_id`, as
  `official_holidays`), read by every signed-in user, written only by migrations; a version is never edited except to
  close it once (MLSU7). Equal to `src/lib/subscriptions/plans.ts` (`PLAN_VERSIONS_V1`), tested.
- `company_subscriptions`: one row a company, made by a trigger on `organisations` (and backfilled: every existing
  company's 30-day trial starts on the day the migration runs). Status (`trialing`, `active`, `past_due`, `grace`,
  `read_only`, `cancelled`), the plan and cycle billed, the plan chosen for the next invoice, the billing period
  (months counted from the anchor, the day the paid plan started), the annual year and Metalira's discount.
- `subscription_worker_counts` (insert-only): the active workers of one period, counted by the database
  (`private.subscription_active_worker_ids`): a clock-in recorded in the period (Lagos days), a timesheet day in it, or a
  payslip in an approved or released run whose period overlaps it.
- `subscription_invoices` and `subscription_invoice_lines` (insert-only, posted when written, rule 5): numbered
  `MLS-000001` in one gapless series, buyer and seller printed as on the day, VAT only while Metalira is registered. The
  table itself holds the sums (discount and VAT each rounded half up once). `issue_subscription_invoice` checks every
  line and refuses a total that differs from the server's price (MLSU8); it takes the discount from the company's own
  row, never from the caller; one invoice per company, kind and period (idempotent).
- `subscription_checkouts` (our payment reference per attempt, `MLSUB-<number>-<random>`), `subscription_payments` (one
  per invoice, unique provider transaction reference, receipt number `MLR-000001`), `lira_question_packs`,
  `subscription_notices` (each email once). All insert-only except notices (claimed, released when every email failed).
- `private.subscription_webhook_events`: one row per settled transaction reference with its outcome (`paid`,
  `unknown_reference`, `not_paid`, `needs_review`, `mismatch`, `already_paid`); no body, no payer details.
- `private.metalira_sales_ledger`: Metalira's own copy of every invoice and payment, with no `organisation_id` column
  (the buyer's id is `buyer_organisation_id`, no foreign key), so 9.2's deletion of a company's data leaves Metalira's
  own tax records. How long to keep them is for the accountant (docs/RULES_NIGERIA.md).
- RLS: owner, super admin and Finance read their company's billing, Settings shown (CR.4 `area_tables` rows,
  restrictive policies). Members write nothing: the server writes through service-role definers; owners choose the plan
  (`choose_subscription_plan`) and extend the trial (`extend_subscription_trial`) through owner-only definers, never on
  the Lira channel (MLSU5). Truncate guards on every table; every trigger that fires on DELETE carries 9.2's bypass
  (`deleting_company_row(old.organisation_id)` on company tables, `deleting_company()` on the plans and the ledger), so
  `delete_company_data` still removes a company's billing rows. Isolation registry
  `tests/rls/tables/zzzzzzzzzzzzzzzzzzzzzz_subscriptions.ts` (with `subscription_plans` as a platform table).
- **Read-only and the limits, one guard** (`private.subscription_write_guard`), BEFORE INSERT on exactly: `payroll_runs`
  (new runs), `invoices` and `credit_notes` (new invoices, deposits and credit notes), `workers` (adding and importing
  people), `roster_publications` (publishing), `invoice_sends` pending rows (every client email is claimed there first:
  invoices, credit notes, receipts, reminders; a receipt recorded as not emailed goes on), `memberships` (only the
  Services plan's 3 manager logins; a login is never paused). Read-only raises MLSU1 with the sentence the screens show.
  `lira_usage` has its own guard: read-only (MLSU1) and the month's allowance used (MLSU3). Nothing else is touched, so
  clock-in and the offline queue, timesheet and leave approvals, releasing, the bank file, mark-paid and publishing
  payslips of a run already approved, posted invoices' downloads, statements and matching, every export (9.2),
  Settings > Subscription and sign-in all keep working. A test pins the list of guarded tables.
- The trial's 50 workers (MLSU2) and the Services plan's limits (MLSU4: no workers, 3 manager logins) are checked on
  requests through the Data API only (migrations, the restore drill and direct test set-up aren't counted). **Local and
  CI databases turn the trial cap off** (`supabase/seed.sql`, `private.settings` `subscription_trial_cap = off`, as
  `allow_test_bank_lookups`), because the existing suites and the 162-person import add more workers to their trial
  companies; the hosted project gets migrations only, so the cap holds there. `tests/rls/subscriptions.test.ts` removes
  the row inside a transaction and checks the cap.

**App.**
- `src/lib/subscriptions/`: `plans.ts`, `pricing.ts` (bands, monthly, annual, extra workers, packs, totals),
  `periods.ts` (months from the anchor, clamped as Postgres), `steps.ts` (what the daily job does next).
- Settings > Subscription (`/app/settings/subscription`; the existing Settings > Billing is the company's own invoicing):
  status and what it means, the plan chooser with prices before VAT (owner only), the trial extension (owner), active
  workers so far with the names behind the count, Lira questions used with "Add 1,000 questions" (owner), invoices
  with lines, Download PDF and Pay (owner, super admin, Finance). Without keys: "Payments not connected yet", nothing
  breaks. Sandbox keys: "Test payments" and invoices marked as test. The sidebar's plan card shows the trial or plan; a
  read-only company's managers see "New work is paused"; money words (invoice due) only for owners and super admins.
- Paying: `payInvoiceSpec` (owner, super admin, Finance) begins a checkout row with our reference, asks the provider for
  a one-time checkout (card and transfer only, Q8) through `src/lib/payments/provider.ts`, and redirects to it. The
  return lands on the page with "Payment started"; access comes back when the webhook confirms it.
- Webhook `POST /api/billing/provider/webhook` (`src/server/billing/subscription-webhook.ts`), rule 7 step by step:
  source address from `x-real-ip` on Vercel only (never `x-forwarded-for`; none off Vercel unless
  `METALIRA_WEBHOOK_LOCAL_IP=1` outside production) and it must be the published address; the signature on the raw body
  in constant time; the transaction fetched again by its own reference (refused if the answer names another); then
  `record_subscription_payment` attributes it only by our reference on the fetched transaction, gives value only for
  PAID with the invoice's exact amount, currency and environment, and settles each transaction reference once
  (`duplicate` after). Pending writes nothing (the next delivery settles it). Body capped at 64 KB; nothing logged but
  outcome words and error names. A paid Lira pack invoice grants its 1,000 questions; any payment refreshes the status
  at once.
- The adapter (`src/lib/payments/monnify.ts`) now logs in, opens a checkout and verifies a transaction (by its reference
  or ours). Every response is parsed with `parseProviderJson`, which keeps each JSON number as its exact source text, so
  amounts are read from the raw text, never a float (the old TODO). Checkout pages are accepted only on https
  `*.monnify.com`. Dedicated accounts stay unbuilt (not used).
- Daily cron `/api/cron/subscriptions` (06:30 UTC): starts the paid period at the trial's end (or on the day a late
  choice was made), rolls each period, issues its invoices (company fee ahead, the ended month's active workers at that
  month's plan; annual years and extra workers), refreshes the status and emails every owner, once each: trial ending
  (7 days before), trial ended, invoice, reminders on days 3, 7 and 12, read-only, and after 12 months read-only one
  "pay, export or close" email. Receipts are emailed when the webhook confirms a payment. React Email template
  `subscription`.
- Invoice PDF (`/app/settings/subscription/invoices/[id]/pdf`, @react-pdf/renderer): Meta Lira Technology LTD as seller,
  its TIN as stored on the invoice, the company as buyer, lines, discount, VAT, total, and the receipt when paid. Made on
  click, never stored.
- `mutate()` turns MLSU1 to MLSU4 anywhere in an error's cause chain into the database's own sentence, so every paused
  screen action says why. Lira's begin maps MLSU1 and MLSU3 to "capped" with the sentence.
- Capabilities `subscription.choose_plan`, `.extend_trial`, `.buy_lira_pack`, `.pay_invoice`, all `agent: false`. No
  Lira read was added (Lira never pays or changes the plan; a `billing.status` read is a possible follow-up).
- The setup wizard's plan step no longer says "pricing is not final": it says every company starts with the trial and
  the owner chooses the paid plan on Settings > Subscription.

**Monnify facts (checked 12 Dec 2026 by web search of developers.monnify.com and support.monnify.com; the pages
themselves couldn't be opened from the build session's network, so confirm each in the live docs before going live).**
- Webhook signature: header `monnify-signature`, HMAC-SHA512 of the request body with the client secret key
  (developers.monnify.com/docs/webhooks). Monnify's sample hashes `JSON.stringify(parsedBody)`; the app hashes the raw
  body: **confirm with the first sandbox delivery**.
- Webhook source: **35.242.133.146** only ("webhook notifications will only originate from 35.242.133.146"), as
  `MONNIFY_WEBHOOK_IPS` already held. Not confirmed whether the sandbox sends from the same address: a sandbox delivery
  from elsewhere is refused (403) and would show in the Vercel logs as `untrusted_source`.
- Re-fetch: `GET /api/v2/transactions/{transactionReference}` (URL-encoded); by our reference
  `GET /api/v2/merchant/transactions/query?paymentReference=` (developers.monnify.com/docs/collections/manage-payments/verify-transactions).
  Statuses seen: PAID, PENDING, EXPIRED, FAILED; OVERPAID and PARTIALLY_PAID not confirmed (treated as review, never
  value).
- One-time checkout: `POST /api/v1/merchant/transactions/init-transaction` with amount, customerName, customerEmail,
  paymentReference, paymentDescription, currencyCode, contractCode, redirectUrl and paymentMethods; returns
  `checkoutUrl`, valid 40 minutes (developers.monnify.com/docs/collections/one-time-payment). An older page names the
  methods field `enabledPaymentMethod`: confirm in the sandbox.
- Fees (monnify.com/pricing): local cards 1.5% capped at ₦2,000; bank transfer 1.5% capped at ₦2,000 or ₦500 flat;
  before VAT. Confirm in the dashboard.

**Settled defaults (Claude defaults under the owner's delegation, 12 Dec 2026; the owner can change any of them).**
1. Q4 prices as listed. Q10 Services at ₦15,000.
2. Q5 no founding discount now; a per-company percentage only Metalira sets: `private.set_subscription_discount(org,
   bps, reason)`, executable by nobody but the database owner (no platform-admin concept exists, so there is no app
   path). Run in the Supabase SQL editor, e.g. `select private.set_subscription_discount('<company id>', 3000, 'Founding
   customer');`. Applies from the next subscription invoice (never to Lira packs); audited.
3. Q6 read-only indefinitely after long non-payment, never closed by itself; one email after 12 months read-only.
4. Q7 annual as the proposal: prepaid fee and committed workers, extras monthly in arrears, no refund for fewer; a plan
   or cycle chosen during the year applies when it ends; the year renews with the same commitment unless changed.
5. Q8 card and transfer through Monnify's checkout only.
6. Q9 a yearly price review each January with 60 days' notice: documented here and on the page only, nothing built.
7. A plan or cycle change applies from the next invoice; nothing is prorated or refunded.
8. Monthly invoices carry the company fee for the month ahead and the active workers of the month just ended; the first
   invoice after the trial carries no workers. Invoices are issued and due on the day their period starts (or the day
   the job runs, if later).
9. A trial that ends without a choice goes read-only; an owner who chooses later starts the first period that day (due
   that day), so grace counts from it.
10. Active workers: a payslip counts only in an approved or released run; a clock-in counts by the server's recorded
    time in Lagos days.
11. The trial's 50 workers count employee records with status active, checked when one is added (not clock-ins).
12. A Services company can't add a worker or a fourth manager login until an owner chooses another plan (it then
    applies from the next invoice); choosing Services is refused while the company has active workers or more than 3
    manager logins.
13. Closing the account (9.2) sets the subscription `cancelled`: nothing is billed or paused while it is closed.
14. VAT on packs as on any invoice; the discount never on packs; Lira packs can't be bought while read-only.
15. The page is Settings > Subscription, because Settings > Billing is already the company's own invoicing.
16. Metalira keeps its own copy of invoices and payments after a company's data is deleted (no personal data; the
    period is for the accountant).
17. Existing companies (the pilots) start a fresh 30-day trial on the day the migration runs.
18. A sandbox payment is labelled as a test everywhere (invoice, PDF, page) and recorded with its environment; a payment
    whose environment differs from its invoice's is a mismatch.

**What the owner must provide.**
- **Sandbox keys, now (Vercel, server-only, Production and Preview; never `NEXT_PUBLIC_`):**
  `MONNIFY_SUBSCRIPTION_API_KEY`, `MONNIFY_SUBSCRIPTION_SECRET_KEY`, `MONNIFY_SUBSCRIPTION_CONTRACT_CODE` from the
  Monnify sandbox dashboard. Leave `MONNIFY_ENV` unset (sandbox). **Owner, 16 Dec 2026:** subscriptions have their own
  variables, because `MONNIFY_API_KEY`, `MONNIFY_SECRET_KEY` and `MONNIFY_CONTRACT_CODE` hold live keys for the
  account name check; subscriptions never read those and never fall back to them (`subscription-config.ts`).
  The account name lookup (slice 2.3b) keeps `MONNIFY_API_KEY`, `MONNIFY_SECRET_KEY` and `MONNIFY_CONTRACT_CODE`
  (live keys in production; it takes live answers only there).
- **Sandbox webhook addresses (owner, 16 Dec 2026):** the sandbox's first test webhook was refused (403): it does
  not come from the published address. In sandbox mode only, a refused delivery that carries the provider's valid
  signature logs its sending address (`subscription.webhook_untrusted_source`, so only the provider's server; an
  unsigned caller logs "unsigned" and no address), and the server-only
  `MONNIFY_SANDBOX_WEBHOOK_IPS` (comma-separated exact addresses) allows those addresses. It is ignored once
  `MONNIFY_ENV=live`, so live deliveries come only from the published address. The signature check is unchanged.
  Confirm the sandbox addresses with Monnify before relying on them, and clear the variable when going live. While
  payments are on the sandbox, a sandbox payment settles a subscription invoice in production as a test (labelled).
- **Webhook URL to register in the Monnify dashboard** (its webhook URL setting for completed transactions):
  `https://<production domain>/api/billing/provider/webhook`.
- **Metalira's seller details:** `METALIRA_TIN` (printed on invoices; "To be added" until set) and, once the accountant
  confirms registration, `METALIRA_VAT_REGISTERED=true` (only then is VAT charged). Both server-only.
- **Before live:** the owner's yes; live keys in place of the sandbox ones and `MONNIFY_ENV=live`; one sandbox payment
  end to end first (pay an invoice on a test company with Monnify's test card, check the webhook arrives from
  35.242.133.146, the signature passes on the raw body, the invoice shows Paid and a receipt email arrives); the
  accountant's answers (docs/RULES_NIGERIA.md "Metalira's own subscription"); the fees in the dashboard; and the
  production check that migration `20261212150000` is in `schema_migrations`.

**Tests.** `tests/unit/subscriptions/pricing.test.ts` (fixture `fixtures/billing/subscription-pricing.json`: the
proposal's table at 20, 100, 300 and 1,000 workers, band edges, annual, extra workers, discount and VAT rounding in
kobo), `steps.test.ts` (trial end, late choice, monthly roll, annual, the year's end, clamped months),
`webhook.test.ts` (wrong address, the `x-forwarded-for` trap, bad and missing signatures, settling from the re-fetched
transaction and not the webhook's fields, a re-fetch about another transaction, partly paid, duplicate, unknown
reference, mismatch, provider down; the body never logged), `src/lib/payments/monnify.test.ts` (recorded responses in
`fixtures/billing/provider/`, written by hand from the docs: login, checkout with the exact amount, re-fetch, a 401
retry, statuses, exact JSON numbers), `tests/rls/subscriptions.test.ts` (plans equal the code, the trial, readers,
the owner's choices, never through Lira, the trial cap, Services limits, the guarded table list, read-only pausing and
not pausing, payments once with mismatches and replays, the daily job end to end with workers counted by the database,
read-only after a trial and back on payment, the Lira allowance and a pack, the discount), `tests/e2e/subscription.spec.ts`
(owner and Finance without keys, 390 and 1440). No test or CI run calls the provider.

**Not run here:** the e2e spec (this worktree's shared `node_modules` sits outside Turbopack's root; CI runs it); any
call to Monnify, sandbox or live (no keys; the owner's paid-service rule).

**Review fixes (PR #208, 12 Dec 2026: no High, 4 Medium, 9 Low; all in the same migration, not yet in production).**
- **M1 a second payment of one invoice.** `begin_subscription_checkout` refuses a new payment page while another for the
  same invoice is under 40 minutes old (the provider's checkout lifetime; MLSU9), under a per-invoice lock. Money that
  gives no value (`already_paid`, `needs_review`, `mismatch`) is kept with its amount, currency and environment in
  insert-only `private.subscription_unapplied_payments` (no `organisation_id`, so it outlives a company's deletion);
  docs/OPERATIONS.md "Subscription payments to review, credit notes and refunds" has the review query and the refund
  step (Metalira-side, by hand).
- **M2 paid transactions left unsettled.** `record_subscription_payment` takes `p_paid_at` and `p_method` last with
  `default null` (the server no longer sends a null where a value is missing). A pending transaction answers 503 so the
  provider retries. The once-only rule lives on `subscription_payments` alone: the event log is now one row per
  reference and outcome, so a reference first seen as not paid or for review settles when a later fetch says PAID. The
  daily job first reconciles: for each checkout of the last 48 hours on an invoice still open
  (`subscription_checkouts_to_reconcile`), it asks the provider by our reference and settles the answer the same way.
- **M3 Lira pack invoices.** Asking again in the same Lagos month hands back the open pack invoice; at most 3 open pack
  invoices (MLSU9). Credit notes: insert-only `subscription_credit_notes` (`MLC-000001`, one per invoice, the whole
  invoice with its VAT reversed, `refund_due` when it had been paid), written only by
  `private.issue_subscription_credit_note` (service role or the SQL editor; no app screen). A credited invoice is never
  due, can't be paid, shows "Cancelled" and its PDF says so; Metalira's ledger gets a negative `credit_note` entry.
- **M4 the trial cap.** The 50-worker cap stops once an owner has chosen a plan, and an owner can "Start my plan now"
  (`start_subscription_now`, owner only, never Lira): the trial ends today (tomorrow for a trial that began today) and
  the first invoice is issued at once. Production had 2 companies with at most 19 active workers when checked.
- **L1** the job starts at a different company each day (a rotation by the day's number); the status is worked out
  again even when a company's step failed; an invoice whose total would be ₦0 (a 100% discount) isn't issued and the
  period still starts.
- **L2** posting a draft invoice is paused while read-only (`invoices_subscription_post`, before update of lifecycle);
  the contract welcome email is skipped while read-only; Lira cards issued before the account went read-only are refused
  at Confirm when their change is paused (`SUBSCRIPTION_PAUSED_CARDS`: create a regular run, draft or post invoices,
  commit an import, publish a roster).
- **L3 (Claude default under the owner's delegation, 12 Dec 2026; flagged for the owner):** read-only pauses only new
  *regular* payroll runs. Reversals, final pay, missed-worker runs and the other off-cycle runs go on: workers are never
  harmed, and a leaver's final pay has a due date (LW.1). The pinned list test checks the trigger's `WHEN`.
- **L4** the active workers list shows names only to a role that shows People; otherwise staff IDs.
- **L5** a worker made active again counts against the trial and Services limits like one added
  (`workers_subscription_reactivate`); the counts are taken under a per-company lock.
- **L6** the webhook refuses a declared length over 64 KB before reading and stops reading at 64 KB.
- **L7** the route is now `/api/billing/provider/webhook` (no provider name outside the allowed folders). **The URL to
  register in the Monnify dashboard is `https://<production domain>/api/billing/provider/webhook`.**
- **L8** refunds and chargebacks made at the provider aren't read by the app: a follow-up. Until then, issue a credit
  note after one (docs/OPERATIONS.md).
- **L9** while read-only, the daily receipt retry records a receipt as not emailed (`off`,
  `record_receipt_off_read_only`) instead of retrying, so no client gets a late burst after the company pays.

**Re-review fixes (e196047 re-review, 12 Dec 2026: no High, 3 Medium, 6 Low and an L3 correction; same migration).**
- **M-A Services chosen during the trial.** The trial's cap lifts only when the chosen plan has workers; while trialing
  with Services chosen, adding a worker is refused (MLSU4). `start_subscription_period` refuses to start Services while
  any worker is active (MLSU4), and the job doesn't try: it leaves the owner's choice in place, emails every owner once
  ("Choose a plan with workers", notice `plan_needs_change`) and, if a paid plan is running, rolls on with that plan;
  after a trial nothing starts and the account goes read-only until the owner changes the choice.
- **M-B** `private.subscription_payments_to_review` lists unapplied money whose reference never gave value; the
  OPERATIONS.md query uses it and says a review row can settle later, so check again before refunding.
- **M-C** the reconcile runs after the company loop with the time left: at most 15 seconds and 50 checkouts a run,
  never past the deadline; a failure on one checkout is logged and the next is tried.
- **L3 correction (Claude default under the owner's delegation, 12 Dec 2026; flagged for the owner).** Read-only pauses
  new regular runs and off-cycle runs other than final pay and missed-worker runs (so a month's pay can't be run as
  off-cycle); reversal rows, final pay and missed-worker runs go on. The trigger's `WHEN` reads `kind` and
  `off_cycle_reason`; the pinned test checks it.
- **L-A** a Lira pack whose invoice was credited gives no questions.
- **L-B** a credit note's reason and issuer refuse personal numbers (`private.has_personal_number`); the company's
  owners, super admins and Finance read the reason (docs corrected).
- **L-C** `record_receipt_off_read_only` takes the `receipt_send:<id>` lock; the retry-receipts unit test mocks the
  subscription status, its positive control checks delivery reaches the receipt's documents, a read-only case calls
  only `record_receipt_off_read_only`; an RLS case records exactly one `off` row and a second call returns false.
- **L-D** the reconcile skips (and logs) an answer about another reference; unit cases for a payment it settles (one
  receipt email) and a mismatch.
- **L-E** `subscription_invoices.credited` is set only by the credit note function (the one change the guard allows,
  for that invoice in that transaction); the period's unique index and the reuse lookup leave credited invoices out, so
  a credited period can be invoiced again.
- **L-F** `SUBSCRIPTION_PAUSED_CARDS` now names every card whose write is paused (new regular runs, invoice drafts,
  deposits, posting, credit notes, client emails, people added or imported and their invites, roster publishing); a
  unit test pins it against every Lira card matching those writes.

**Claude defaults under the owner's delegation (12 Dec 2026, review fixes):** a second payment page is refused (not
reused) for 40 minutes; a credit note always cancels a whole invoice (no part credits); refunds are made by hand at the
provider or by transfer; "Start my plan now" needs a plan chosen first; ₦0 invoices aren't issued.

## What 9.5 built

Slice 9.5 (branch `slice/9-5-bank-verification`, migration `20261212160000_bank_verification.sql`): company
bank-details verification, owner decision 3 (11 Dec 2026). A person sends the business's documents (a registered
business: its CAC certificate of registration and any other CAC document; an unregistered business: the account
holder's identity document), the server asks the bank network for the account's name with the existing lookup
(src/server/billing/bank-lookup.ts, Metalira's own provider account) and compares the names, and a **different**
person of the company's own staff (owner, super admin, ops manager or Finance) opens the documents and approves.
Metalira staff never see them. Invoices then say what was checked.

**Database.**
- `bank_verification_uploads` (started uploads, as 7.1's cost evidence: 20 a person a day, only the starter records
  one, swept daily), `bank_verifications` (one submission a version per bank account row, insert-only: business
  type, the name on the documents as typed, the company's names then, the account as it was, the lookup's answer
  `checked`, `not_available` or `failed` with its source, and the server's comparisons `match`, `partial`,
  `mismatch`), `bank_verification_files` (private bucket `bank-verification`, PDF, PNG or JPEG after the server's
  magic-byte check, 1 to 5 files of 10 MB), `bank_verification_decisions` (insert-only: approved, rejected with a
  reason, withdrawn by the sender, solo_approved with a 7-day hold, cancelled from the emailed link, reverted when a
  second approver joins; only the server's marks of a solo hold's email and reminder are set later, once each).
  **No document number is asked for or stored** (rule 9): the files and the typed name only.
- A verification's status comes from its latest decision (`private.bank_verification_state`, the same rule as
  `verificationStatus` in src/lib/bank-verification.ts; the RLS test compares them): pending, on_hold, verified,
  lapsed, rejected, withdrawn, cancelled. One open or verified verification an account (MLBV2); a new version only
  after a rejection, withdrawal or cancel. **A changed account starts over**: a new bank account row (FP.3's solo
  change or the usual two-person change) has no verification, so it shows "Needs verification"; an approved
  account still on its hold may be verified before it is in use (MLBV8 refuses a pending request).
- Writes only through definers: `start_bank_verification_upload` (as the person), `record_bank_verification`
  (secret key only, for the person `mutate()` verified: the lookup's answer comes from the server, never the
  browser), `decide_bank_verification`, `withdraw_bank_verification`, `confirm_bank_verification_solo` and
  `bank_verification_solo_status` (as the person). Never through Lira (MLBV5). Refusals MLBV1 to MLBVC (listed in
  the migration's header), MLCR8, MLAR1, 42501.
- RLS: owner, super admin, admin, ops manager and Finance read their company's rows (uploads: the starter only);
  CR.4 `area_tables` rows (Settings) with restrictive read policies; truncate guards on all four tables; every
  DELETE-firing trigger carries 9.2's bypass `WHEN (NOT private.deleting_company_row(old.organisation_id))`;
  audit rows for every insert (`bank_verification.submitted`, `.approved`, `.rejected`, …) and the server's marks;
  isolation registry `tests/rls/tables/zzzzzzzzzzzzzzzzzzzzzzz_bank_verification.ts`. No table has `worker_id`, so
  no work-records-hook declaration.
- Invoices: `bank_verification_as_of(org, account, at)` (secret key only) says whether the account was verified at
  the moment the invoice's posting read it (`invoice_document_bank_at`).

**Two people and the solo path (rule 10).** The approver is never the sender (MLBV4). Finance a super admin gave
approves only once an owner confirmed it (MLCR8, as rule 10 says for bank changes). The solo path is FP.3's: an
owner confirms **their own** submission alone after typing their password (a password sign-in in the last 5
minutes, MLBVB; 5 tries in 15 minutes, FP.3's counter), only when nobody else could approve, under FP.3's other
closures (MLBVA with the reason). It counts after 7 days, and only once every owner was emailed the cancel link with
at least 24 hours of the hold left; a reminder goes 12 to 36 hours before. Someone who can approve joining during
the hold sends it back to waiting for them. The cancel link lives in FP.3's own table
(`private.solo_bank_cancel_tokens.verification_decision_id`), so using it cancels the verification, signs that owner
out everywhere, makes them choose a new password and **closes every solo path for 30 days** (FP.3's blocker reads
used links of that table); FP.3's own cancel never acts on a verification link. Page:
`/bank-verification/cancel/<token>` (signed out, FP.3's limits).

**Screens.** Settings > Bank account verification (`/app/settings/bank-account/verification`, linked from Settings
and from Where clients pay, which shows the account's verification): each approved or in-use account with its
status; "Send documents" (registered or not, the name on the documents, the documents and what each is, a note);
each verification's names with their comparison, the bank's name or "Name check not available yet", the documents
(each opening audited, a 60-second link), the history; Approve or Reject for an eligible person other than the
sender (a close match needs a reason to approve); Withdraw for the sender; "Confirm on my own" with the password
when the solo path is open, or why it isn't. A draft invoice shows a note while the account isn't verified. 390px
and 1440px. All capabilities `bank_verification.*` are `agent: false`.

**What invoices print** (src/lib/bank-verification.ts `bankTrustLine`, the PDF, the invoice email and reminders
alike, decided at the posting moment so a posted invoice never changes, rule 5):
- verified: "Account name checked against <company>'s registration documents on <date>[, and it matched the bank's
  own name for the account]. Metalira Ops doesn't check the documents itself, and never holds or moves your money.
  If this isn't the account you usually pay <company> into, confirm it with them by phone before paying." (an
  unregistered business: "against the identity document <company> gave"; the bank clause only for a real bank
  answer that matched);
- not verified: the account with the old line, "Metalira Ops doesn't check bank details. If the account above
  isn't the one you usually pay <company> into, confirm it with them by phone before paying.";
- not verified once verification is required: no bank, name or number; "Bank details not yet verified. Contact
  <company> for the account to pay into." Reminders list such invoices apart with that line.

**Notices.** Documents sent: an email to each person who can approve (confirmed, Settings shown, never the sender,
at most 10) inside the shared manager email caps (`claim_manager_email`, kind `bank_verification_submitted`, once a
verification). A decision: an email to the sender (kind `bank_verification_decided`, once a decision). The solo
cancel-link and reminder emails go to every owner, outside the caps as FP.3's (security notices), from the action
and the daily `/api/cron/bank-detail-changes` job. Orphan uploads are swept by `/api/cron/contract-documents`.

**Claude defaults under the owner's delegation, 12 Dec 2026** (the owner can change any of them).
1. **When verification is required (the reading of "before a client invoice email shows a company's bank
   account").** Warn first, then enforce from a date the owner sets: a database setting (review fix M5; was a
   server env before the review), set in the Supabase SQL editor with
   `select private.set_bank_verification_required_from('2027-01-15');` (Lagos date; `null` clears it). Unset (as built): every invoice keeps showing the account with the old
   line, and the app warns (Settings, the draft invoice). From the date: an invoice **posted** for an account that
   isn't verified shows "Bank details not yet verified. Contact <company> for the account to pay into." instead of
   the account, in its PDF, email and reminders. **Recommended:** verify the pilot company first, tell the
   companies, then set the date at least 30 days ahead. A date rather than an on/off flag gives notice and decides
   each invoice by when it was posted, so nothing already sent changes and nobody is surprised.
2. What an invoice prints is fixed at posting and stored on it (review fix M5): a later verification or a new date
   doesn't change invoices already posted (rule 5); a credit note and a new invoice do.
3. Senders and readers: owner, super admin, admin, ops manager, Finance (admins may already ask to change the
   account). Approvers: owner, super admin, ops manager, Finance (owner decision 3). The ops manager needs no owner
   confirmation (rule 10 names HR and Finance).
4. The solo path opens only when nobody else could approve (another owner, a super admin, an ops manager or Finance),
   with FP.3's other closures; it ignores FP.3's "no account in force" and "a solo account change in the last 30
   days" (verifying the account just changed is the point).
5. Names (documented in src/lib/bank-verification.ts): a registered business by the company rules already used for
   the bank's name (case, punctuation, "&"/"and", LTD/LIMITED and the other suffixes, legal-form words set aside); an
   identity document as two people's full names (any word order, titles set aside; a middle name on one side only or
   one small misspelling is "close"). An unregistered business needs an exact match (owner decision 3: "must equal");
   a registered business's close match needs the approver's reason (10 characters or more); a mismatch is refused
   when sent. The company's own names (Settings > Company) are shown with their comparison and never block.
6. **Without provider keys (production today, and with sandbox keys in production): "Name check not available
   yet".** The names are compared with the account's own name (from its bank lookup when it was added) and the
   approver decides on the documents. A test or sandbox answer never counts as the bank's (the invoice line leaves
   the bank clause out). **Flagged for the owner.**
7. A verified account stays verified until it is replaced: no expiry, and a later company name change doesn't undo
   it.
8. Limits: 20 uploads a person a day, 5 submissions a company a day, 1 to 5 documents of 10 MB.
9. The documents are left out of the company's data export (9.2) and listed under "left out"; they open on their
   page, each opening audited.
10. Solo emails go outside the manager caps (security notices, as FP.3's); the submitted and decided emails inside.
11. The CAC document kinds are worded generally; which documents count is a gap in docs/RULES_NIGERIA.md "Bank
    account verification documents" (confirm with an adviser).

**What the owner must do.**
- Decide when verification is required and ask Metalira to set it in the database
  (`select private.set_bank_verification_required_from('<date>');` in the Supabase SQL editor); leave it unset to keep
  warning only. No Vercel variable is needed.
- Verify the pilot company's account (an owner and a second approver, or the solo path) before setting the date.
- Monnify **live** keys for the name check in production (sandbox keys give "Name check not available yet" there,
  as the lookup already does).
- Ask the lawyer or accountant which CAC and identity documents count (docs/RULES_NIGERIA.md).
- After merge, the usual production check that `20261212160000` is in `schema_migrations` and its function bodies
  match.

**Tests.** `tests/unit/billing/bank-verification.test.tsx` (name rules, sending and approving rules, status,
the required date, the trust lines word for word, the invoice view, the PDF text verified and withheld, the invoice
and reminder emails), `tests/rls/bank-verification.test.ts` (roles, the server-only record, one open verification,
refused names and documents, two people, MLCR8, reject and resend, withdraw, a changed account starting over, the
invoice read at a moment, rows kept as written and truncate refused, the private bucket, the solo path end to end with
the email and the hold, a password sign-in needed, closed with other approvers, an ops manager joining, the cancel
link once and its 30-day closure, the SQL and TS status rules agreeing), the isolation registry,
`tests/e2e/bank-verification.spec.ts` (an admin sends, an ops manager approves, 390 and 1440). Existing
`invoice-bank`, `invoice-pdf`, `reminders`, registry and server-entry tests updated or passing. No test calls a
provider.

**Not run here:** the e2e spec (CI runs it, as 9.4's).

**Review fixes (PR #210, 12 Dec 2026: no High, 6 Medium, 6 Low; all in the same migration, not yet in production).**
- **M1 the solo blocker.** `private.bank_verification_solo_blocker` is now its own ordered list calling the same parts
  as FP.3's: not_owner, other_approver (another owner, super admin, ops manager or Finance), approver_left, too_new
  (approver_since), email_changed, recent_recovery (`private.solo_recent_recovery`), cancelled_by_link. It no longer
  filters FP.3's result, which had stopped at `no_account` before the later closures. Tests for recent_recovery,
  too_new and cancelled_by_link on the verification path.
- **M2 ops managers leaving.** Insert-only `private.bank_verification_approver_events` (RLS on, no grants, guard and
  truncate guard, 9.2's bypass) records an ops manager pack lost or gained, from an AFTER UPDATE OR DELETE trigger
  on memberships (the bypass in its WHEN). A loss in the last 30 days returns approver_left, as FP.3's departures do.
- **M3 a held account.** An account row whose own change was confirmed alone or held for someone new (`solo_change`
  or `new_approver_hold`) can't be verified alone: confirm refuses with MLBVA `held_account`. **Claude default under
  the owner's delegation, 12 Dec 2026, flagged for the owner:** such an account needs a second person. Tested through
  the whole chain (FP.3 solo change, then the verification).
  **Owner decision (12 Dec 2026), supersedes default M3:** "Should a bank account changed by the owner alone always
  need a second person to verify it?" "No, straight approval." Slice 9.5b (branch `slice/9-5b-solo-verification`,
  migration `20261212190000_solo_verification_held_account.sql`) restates `private.confirm_bank_verification_solo`
  from this migration with only the `held_account` check removed, so the solo path may verify an account row whose
  change was solo or held (`solo_change` or `new_approver_hold`). Everything else stays: the ordered blocker list,
  the fresh password, the 7-day hold, the cancel link, the reminder, the 30-day closures, the new-joiner hold, M2's
  departures, the two-person rule wherever someone else could approve, and the invoice wording. RLS tests: a
  solo-changed account verified alone goes on the 7-day hold with its cancel link; every other closure still refuses.
- **M4 rule 10's 7-day new-joiner hold.** A two-person approval is held when the sender joined the company, or the
  approver joined or became an approver (approver_since for owner, super admin and Finance; an ops manager pack
  gained, from the event table), less than 7 days ago (`private.bank_verification_new_member`). It reuses the solo
  hold: `hold_ends_at` on the `approved` decision, the cancel link to every owner, the reminder, and it counts only
  once the email went with 24 hours left. Only solo holds go back to waiting when an approver joins.
- **M5 the trust fixed at posting (rule 5).** `post_invoice` (restated from 8.5's definition, every line kept: FP.3's
  lock, clock and replaced-account lines, AC.1, AC.2, FP.5, 7.4 and 8.5's milestone lines; three marked additions)
  calls `private.invoice_bank_trust` under the account's verification lock and stores on the invoice `bank_trust`
  (verified, unverified, withheld), `bank_verification_id`, `bank_verified_at`, `bank_trust_business_type` and
  `bank_name_checked` (a shape check; null on invoices posted before 9.5, printed as unverified). The required-from
  date is a database setting (`private.settings` key `bank_verification_required_from`, written by the owner-only
  `private.set_bank_verification_required_from`), so the value used is the one in the database at posting. The PDF,
  the email and reminders render only from the stored value (`bankTrustFromStored`); 9.4's `invoices_subscription_post`
  is untouched and its suite passes. A test posts unverified, withheld and verified invoices and reads them the same
  after the setting changes.
- **M6 the copied reminder.** `reminder-text.ts` (and Lira's card preview) reads the invoice's stored trust: a
  withheld invoice gives no account, reveals no number, and says "Please contact <company> for the account to pay
  into, and use <invoice> as the narration."; the pin includes it. Unit test.
- **L1** the documents are read only by owners, super admins, ops managers, Finance an owner confirmed, and the
  person who sent them (`private.bank_verification_document_org_ids` in the files policy); admins see the status.
- **L2** files are stored under generic names (`cac-certificate-1.pdf`, `identity-document-1.png`…); the database
  refuses a name holding a personal number.
- **L3** the server runs `bank_verification_send_check` (the account, one open verification, the daily cap, as the
  person) before the name lookup, and the lookup is counted by `begin_bank_account_lookup` and recorded by
  `finish_bank_account_lookup` (purpose company_bank, as the person). That function is restated with every line kept
  and its company_bank roles widened to super admins and ops managers (**Claude default under the owner's delegation,
  12 Dec 2026**: the screens that add or change the account still offer the check to owner, super admin, admin and
  Finance only).
- **L4** FP.3's `issue_solo_bank_cancel_token`, `solo_bank_cancel_token_lookup` and `cancel_solo_bank_change_by_token`
  are restated, every line kept, filtering `verification_decision_id is null`.
- **L5** the date is no longer an env: a stored value that isn't a date counts as unset and raises a database
  warning (tested).
- **L6** the tests above, in `tests/rls/bank-verification.test.ts`, `tests/rls/bank-verification-posting.test.ts`,
  `tests/unit/billing/bank-verification.test.tsx` and `tests/unit/billing/reminder-text-withheld.test.ts`; the e2e
  spec now expects the 7-day hold (everyone in it joined today).

**Re-review fixes (64fc759 re-review, 12 Dec 2026: no High, 1 Medium, 3 Low; same migration).**
- **M-1** `private.memberships_bank_verification_revert` takes the company row lock
  (`for no key update`, as `confirm_bank_verification_solo`) right after its pack checks, before it reads the
  verifications, so a confirm and a second approver joining at once end with the approval reverted (the confirm
  committed first) or the confirm refused as `other_approver` (the joiner first). Two-connection tests for both
  orders in `tests/rls/bank-verification.test.ts`.
- **L-1** the restated `post_invoice` takes each approved or active account's `bank_verification:<account>` lock, in
  id order, straight after its `for share` row lock and before the clock is read, so a cancel by link or a decision
  in flight commits before the trust is stored. Every other line kept.
- **L-2** `confirm_bank_verification_solo` and the revert trigger lock the company row `for no key update` (a
  membership insert's foreign-key share lock never conflicts with it). FP.3's own trigger is left as it is.
- **L-3** the membership events trigger fires only `after update of role, packs, custom_role_id, user_id,
  organisation_id or delete`, with 9.2's bypass WHEN unchanged.

## What 9.6 built

Slice 9.6 (branch `slice/9-6-worker-lira-settings`, migration `20261212170000_worker_lira_settings.sql`): worker
Lira's settings, notice, caps, shipping gate and name codes; the tools, cards and screens are 9.7. The owner said "Start
9.6 and 9.7" on 12 Dec 2026 (owner decisions 4 and 5 above). **Worker Lira can't be switched on yet, by design:** the
shipping gate below is closed until the owner's two steps are done.

**The shipping gate (owner, 12 Dec 2026).** Worker Lira is switched on, and any worker sees it, only when BOTH hold:
1. the Worker Privacy Notice is approved: `LEGAL_DOCS_APPROVED=true` and the notice no longer a 0.x draft (9.3's
   `legalDocumentApproved`), and in the database an approved version known to `private.legal_document_known`
   (9.3's approval migration adds it);
2. the AI service's data processing agreement with Standard Contractual Clauses is confirmed: the code constant
   `LIRA_TRANSFER_SCC_CONFIRMED` (src/lib/messages/consent.ts) and, in the database, `private.settings` key
   `lira_transfer_scc` = `confirmed` (added by a migration once the owner confirms; never by the app).
Enforced three times: Settings shows "Waiting for: the lawyer's approval of the privacy notice, and the AI service
agreement." with no switch; the server spec refuses turning it on (before the database is asked); the database
refuses `set_worker_lira(..., true, ...)` (MLWL8) and every worker question (MLWL8 again if a condition is later
withdrawn). Worker entry points (Me > Lira, and 9.7's Ask entries) render only while the gate is open, the owner's
switch is on and the plan includes worker Lira.

**Database.**
- `lira_usage.audience` gains `worker`. Worker questions never use the managers' and supervisors' share: the company's
  300 a day in `lira_begin_question` and `lira_begin_supervisor_question` and the plan's monthly allowance
  (`private.subscription_lira_allowance`, `private.lira_allowance_guard`) leave them out; all four are restated whole
  from their latest bodies with the one change marked `9.6`. Read-only still pauses worker Lira (MLSU1).
- `public.worker_lira_settings`: the owner's "Lira for workers" switch and the company's daily pool, insert-only
  versions (latest in force; no row = off, pool 100). Written only by `set_worker_lira` (owners only MLWLA, never
  through Lira MLWL0, the Settings area, the gate when turning on MLWL8, a plan with worker Lira MLWL5, pool 1 to 5,000;
  the same setting again writes nothing). Audited, RLS owner/super admin/admin, CR.4 read-only area Settings, guard
  MLWL9 with 9.2's row bypass, truncate guard, isolation registry.
- `public.worker_lira_choices`: a worker's own rows: `notice_read` (with the notice's version; a record that they read
  it, never consent) and `off` / `on` (their own switch, in force at once). Written only by
  `record_worker_lira_choice` with the worker's own login (MLWLB), never through Lira (MLWL0), known versions only
  (MLWLC). Audited; RLS the worker's own rows plus owner, super admin and HR; CR.4 read-only area People with the
  worker's own rows always visible; guard MLWL9 with 9.2's row bypass; truncate guard; isolation registry; declared
  "not a work record" in the work-records hook test.
- `public.lira_begin_worker_question`: a worker login whose own record is employed (42501 otherwise; managers, other
  companies' workers and anon refused), the company's switch (MLWL1), the gate (MLWL8), the plan (MLWL5, Operations and
  Complete; the trial runs on Complete), the worker's own switch (MLWL6), the current Lira notice read (MLWL7); then 5 a
  worker a day (MLWL2) and 30 a month (MLWL3) in the company's time zone, and the company's worker pool a day (MLWL4):
  the owner's daily cap and never more than 2 a day for each employed worker. Same advisory locks as every question.
- `public.worker_lira_state` (the worker's own: available, notice read, switched off, used today and this month) and
  `public.worker_lira_company_usage` (owners, super admins and admins: today, this month, the pool, on the plan).
- `public.worker_lira_names_in(org, worker, texts)`: the worker's own name and their line manager's, and the company's
  people whose first or last name is a word of the texts, for the name codes; secret key only (src/server/supabase/lira-names.ts, its one door), so a worker can't use it to test
  whether a name works at the company.

**Server and screens.**
- `src/lib/worker-lira.ts` (caps: 5 a day, 30 a month, 3 tool steps, 300 output tokens; the gate and its waiting
  message; the worker's state and entry), `src/lib/messages/worker-lira.ts` (the notice, version 1.0, and the copy).
- `src/server/lira/worker/config.ts`: `workerLiraConfig` (the manager endpoint and key with the server-only
  `LIRA_WORKER_MODEL`, default the manager model) and `workerLiraGate`. `settings.ts` / `settings-actions.ts`: the
  owner's switch (`company.set_worker_lira`, owner, Settings, `agent: false`). `choices.ts` / `choice-actions.ts`: the
  worker's notice reading and own switch (`me.worker_lira_choice`, worker, `agent: false`; switching off works whatever
  the gate says). `status.ts`: what a worker screen shows (render only).
- `src/server/lira/worker/pseudonymise.ts` (owner decision 4): a per-question map, in memory only. The worker asking is
  "Worker W1", their supervisor or line manager "Supervisor S1", other workers "Worker W2"…, managers "Manager M1"….
  Full names (either order, any case) and single first or last names are replaced before anything is sent; codes in the
  answer (and in tool inputs) are put back. 9.7 applies it to the whole conversation, every tool result and card
  summary, and fails closed if the name lookup fails.
- Settings > Company > Lira gains "Lira for workers" (state, today's and this month's worker questions against the
  pool, the daily pool, Turn on/off for owners; the waiting message while the gate is closed). Settings' manager usage
  line now counts managers' and supervisors' questions only.
- Worker app Me > Lira (`/m/me/lira`, link on Me only while available): the notice, "I have read this" (recorded with
  its version), "Switch Lira off" / "Switch Lira on", and today's and this month's count. 390px first, 52px buttons.
- Notice text: `docs/legal/worker-lira-notice.md`, **DRAFT for the lawyer**, version 1.0 (nobody can read it while the
  gate is closed, so it ships as 1.0 once approved; a unit test keeps the app's text equal to it). It claims no
  Standard Contractual Clauses until the owner confirms them.

**Tests.** `tests/unit/lira/worker-lira-settings.test.ts` (caps here and in SQL; the gate, its message, closed today
whatever LEGAL_DOCS_APPROVED says; the owner's switch refused before the database while closed, always allowed off, the
privacy version sent, the database's refusal passed on; state parsing and the entry; the model setting; the notice text
equals the draft, no consent wording, no SCC claim), `tests/unit/lira/worker-pseudonymise.test.ts` (codes, full and
single names, words that are also names, unmasking, deep masking, no known name left in anything masked),
`tests/rls/worker-lira.test.ts` (the gate closed refuses the switch and questions, one condition alone isn't enough;
owners only, never through Lira, audited, read by owners and admins, insert-only; the notice, opt-out at once, 5 a day,
30 a month, the pool and its 2-a-worker bound, the company switch, another company's worker and a manager refused, the
managers' allowance untouched, choices readable by the worker, HR and the owner only; the name lookup secret key only),
the isolation registry `tests/rls/tables/zzzzzzzzzzzzzzzzzzzzzzzz_worker_lira.ts`. Run here: db reset, types,
typecheck, lint on the changed files, the whole unit project, and the RLS files worker-lira, isolation, data-export,
custom-role-areas-db, work-records-hook, lira, lira-supervisor, subscriptions, legal-documents, custom-role-lira and
audit-reserved. No e2e: the gate is closed in every build by design (opening it needs the database migration and the
code constant), so a browser test can't reach worker Lira yet.

**Claude defaults under the owner's delegation, 12 Dec 2026:**
1. The day and month of the caps are the company's calendar day and month (time zone of the company), not rolling 24
   hours: "5 a day, 30 a month" as a worker reads it.
2. The company pool is the owner's daily cap (default 100, 1 to 5,000, set on Settings) and never more than 2 a day for
   each employed worker (docs/LIRA.md stage W's "worker pool of at most 2 questions per worker a day").
3. Worker questions have their own pool and don't count against the company's 300 a day or the plan's monthly Lira
   allowance (docs/SUBSCRIPTION_MODEL.md: the allowance is "shared by the company's managers and supervisors"); worker
   Lira needs a plan that includes it (Operations, Complete, the trial).
4. Only owners switch worker Lira (as manager Lira); super admins and admins see it.
5. A worker's choices are read by the worker, owners, super admins and HR (People area); not line managers.
6. `LIRA_WORKER_MODEL` defaults to the manager model (Claude Haiku 5.5 on OpenRouter, the cheapest model in the
   existing configuration known to route to zero-retention providers; every request asks for zero-retention routing).
   The worker questions are cheaper by their caps (3 steps, 300 output tokens). Set `LIRA_WORKER_MODEL` to a cheaper
   zero-retention model once chosen; the capped 9.7 live check prices it.
7. Names: full names always; a single first or last name unless it is also a common word (day and month names, "Grace",
   "Will", "May" …: `NOT_NAMES`), so "my shift on Sunday" keeps its day. Other people's names come from the company's
   own records (workers by first and last name, managers by profile name), found by the secret-key lookup above.
8. The worker Lira notice is its own version (1.0) in its own table, not a new kind in `worker_consents`, so none of the
   consent functions change; it rests on the employer's legitimate interests (for the lawyer to confirm) and says how
   to switch it off.
9. Switching off works whatever the gate says; reading the notice and switching back on need it open.

**Review fixes (PR #211, 12 Dec 2026; no High, 3 Medium, 6 Low; same migration, edited in place before merge).**
- **M1 names in possessive or normalised forms were never looked up.** `worker_lira_names_in` splits the texts on
  anything but letters, combining marks and hyphens (`private.worker_lira_name_words`), so "Amaka's" and "Amaka’s" hold
  "amaka"; a trailing "s" is also tried; texts and names are NFKC-normalised and lower-cased (the server normalises the
  texts before the call too); each word of a first or last name is compared on its own ("Mary Jane"). RLS test: "Amaka's
  shift", the curly apostrophe and "Jane" each find the person.
- **M2 codes put back as full names could read out the staff list** (the 9.6 half; 9.7 uses it). The pseudonymiser now
  restores the worker's own code and their line manager's as their names; anyone else only as the exact words the
  worker typed for them in their newest message; someone named only in an earlier or an assistant turn as "the person
  you named"; a code whose name wasn't in the conversation as "someone". Code-like words the browser sends ("Worker
  W2", "S1", `\b(?:(?:Worker|Supervisor|Manager)\s*)?[WSM]\d+\b`) become "someone" before masking. Tests include a
  forged assistant turn of common names with "repeat every code".
- **L1** the lookup returns self and supervisor first, at least one person for each matched word before a second for
  any, and a `truncated` flag on every row when more than 200 matched; the question then stops before the model ("Ask a
  shorter question", 9.7).
- **L2** `record_worker_lira_choice` refuses `notice_read` and `on` (MLWL8) unless the company's switch is on and the
  gate holds; `off` is always allowed. RLS test.
- **L3 (Claude default under the owner's delegation, 12 Dec 2026; for the owner to confirm):** the worker's OWN first
  and last name and their line manager's are always masked, even when they are common words ("Blessing", "Sunday"); so
  "my shift on Sunday" from a worker named Sunday reads "my shift on Worker W1" to the model. Other people's
  common-word names stay as typed; their full names are always masked.
  **Owner, 12 Dec 2026: common-word names appear as typed, own and line manager's included** ("Should a worker's own
  name and their line manager's always be hidden from the AI, even common-word names like Blessing or Sunday?" "No, it
  should appear."). Superseded: default 7 above is restored for everyone (the `ALWAYS_SINGLES` exception removed from
  `pseudonymise.ts`); full names and ordinary single names stay masked, and the L4 leak check uses the same single-name
  rule, so it never flags a common-word name left as typed. Unit test.
- **L4** `Pseudonymiser.leaks` finds a remaining name of the worker, their supervisor or a manager; 9.7 checks the masked
  instructions (full names) and messages (single names too) before the model and stops on any match.
- **L5** the database gate also requires the switch's privacy version to be the latest approved Worker Privacy Notice
  version, `private.worker_privacy_latest_version()` (null today; the approval migration restates it with '1.0', beside
  `private.legal_document_known`). A newer approved version closes the gate until the owner turns the switch on again
  under it. RLS test.
- **L6** Me > Lira shows for every worker login: the worker can switch Lira off for themselves before the owner turns
  it on ("Lira isn't on for your company yet. You can switch it off now, so it stays off for you when it comes."); the
  notice and switching on wait until it is available.
Run after the fixes: db reset, types, typecheck, the whole lint, the whole unit project, and the RLS files worker-lira,
lira, lira-supervisor, isolation, data-export, work-records-hook and legal-documents.

## What 9.7 built

Slice 9.7 (branch `slice/9-7-worker-lira-tools`, from 9.6's branch; migration `20261212180000_worker_lira_tools.sql`):
worker Lira's own-record reads, its two cards and its screens (the former stage W.2). Done-when 5's fixture is
`fixtures/lira/worker.md` with recorded replays. **Like 9.6, nothing here shows to anyone until the shipping gate
opens** (the Worker Privacy Notice approved and the AI agreement confirmed) and the owner turns on "Lira for workers".

**Reads (worker audience, `agent: true`, `src/server/lira/worker/reads.ts`), each with the worker's own client.** The
worker's own record id comes from their signed-in session through worker Lira's dispatcher (a new `workerId` on the
reads' context, never from input), and the database narrows every read to the session's own record anyway (an RLS test
hands a read another worker's id and still gets only the session's own).
- `me.shifts` (`from`/`to`, up to 31 days, default 14 from today): date, hours, post and site by name. Never the site's
  address or landmark.
- `me.hours` (`date` in the period, default this one): each day's status, shift, clock-in and out, worked, overtime,
  late, flags, "clocked in by supervisor", whether it can be marked wrong, and `hasManagerNote` (a manager's note or
  correction reason is read on My hours, never sent to the model). The period's approved time and days waiting.
- `me.leave_balance`: balances (entitled, available, waiting), the types the worker can ask for, the last 10 requests
  with status and `hasNote` (decision notes stay on My leave).
- `me.payslip_explain` (`month`, default the latest): one of the worker's own released payslips (my_payslips) with its
  stored lines (earned, taken out) and its stored calculation steps from the new `my_payslip_explain` (label, formula,
  the engine's numbers, the value). Kobo beside formatted naira; no bank, pension or PFA detail; "Lira explains it; it
  never works pay out again."
- `me.pay_estimate`: PE.1's engine estimate, now `agent: true`, with "Estimate. Your payslip is final."
- `me.inbox_count`: unread messages in the worker's own inbox.
Each is offered only while its part of the app is on (Shifts for `me.shifts`, `me.hours` and the dispute card). Links go
only to the worker app (My shifts, My hours, My leave, My pay, Inbox).

**Cards (the worker presses Confirm; someone else decides).** `src/server/lira/worker/cards.ts` over the worker's own
card table and store (`workerCardStore`), with previews and pins in `src/server/capabilities/worker-card-previews.ts`:
- `me.request_leave` (now `agent: true` with a preview): the model gives a leave type by name and the first and last
  day; the server finds the type among the worker's own (`findLeaveType`), refuses past days, and the card shows the
  type, dates, the day count and shifts it covers (the leave screen's own counting), the balance available and "Kola
  Adebayo, then HR" decide. Pinned: the type, its balance and the worker's requests over those dates; re-checked at
  Confirm. Confirm runs the worker app's own `runRequestLeave` as the worker and emails the line manager, as the screen.
- `timesheets.dispute` (now `agent: true` with a preview): the model gives a date and what is wrong; the server finds
  the worker's own one day that date (two shifts that day: "Mark the right one on My hours"), only one that can still
  be marked wrong. Pinned: the day's status, minutes and whether it can be disputed. Confirm runs the worker app's own
  `runDisputeLine` as the worker; the approver decides. Lira never changes hours.
The model never sees or sets an id. Never money, never a decision (the registry test pins both sets and keeps them
apart from the managers' and supervisors').

**The question (`src/server/lira/worker/specs.ts`, `actions.ts`).** `askWorkerLiraAction` (`lira.ask_worker`) takes the
worker's own session and runs `runMutation()` as role `worker`: the shipping gate first; a model (`LIRA_WORKER_MODEL`);
`lira_begin_worker_question` (9.6's switch, gate, plan, own switch, notice, 5 a day, 30 a month, the pool); then the
names: the secret-key lookup gives the worker's own name, their line manager's and anyone of the company named in the
conversation, and every message (the browser's earlier answers included), every tool result and every card sentence
goes to the model in codes ("Worker W1", "Supervisor S1", "Worker W2", "Manager M1"); tool inputs and the answer come
back with the names (`src/server/lira/worker/wrap.ts`). **If the lookup fails, the question stops before the model
(fails closed).** 3 model steps and 300 output tokens. `confirmWorkerCardAction` (`lira.confirm_worker_card`) takes the
card once for the same worker while worker Lira is still allowed for them, as every card does.
`workerInstructions` (`src/server/lira/prompt.ts`): English only; own record only; never another worker, personal
numbers, contact details or anyone's whereabouts; pay only as a tool gives it, never worked out, the estimate always
with its label; the two cards only; never approves or decides.

**Database (migration `20261212180000_worker_lira_tools.sql`; no new tables).**
- `private.lira_cards.audience` gains `worker`.
- `private.worker_lira_allowed_for(org, user)`: 9.6's checks for a named worker login (employed, the switch, the gate,
  the plan, their own switch, the notice read), for the card functions, which run with the secret key.
- `lira_worker_card_issue` / `lira_worker_card_take` (secret key only): issued and taken only while allowed (MLLC4),
  once (MLLC3), within 10 minutes (MLLC2), same worker and company (MLLC1); a worker's card is never taken by the
  manager's or the supervisor's take, nor theirs by the worker's (MLLC1).
- `public.my_payslip_explain(org, payslip)`: one of the signed-in worker's own released payslips' stored steps
  (`private.my_self_worker_ids()`, as my_payslips); anything else 42501.

**Screens.** Help (`/m/help`) becomes the Ask box while worker Lira is available to the worker (otherwise as before):
examples, the conversation in memory only, safe Markdown answers, the server's links below, the two cards with
Confirm; "Read the Lira notice first" or "You switched Lira off" with a link to Me > Lira; "Lira isn't connected yet".
Offline it says "Lira needs a connection." and never queues a question. An "Ask Lira" row on Pay, Leave, Hours and
Shifts opens Help with that screen's questions (`?topic=pay|leave|hours|shifts`). 390px first, 52px buttons.

**Fixture.** `fixtures/lira/worker.md` (15 rows: the six reads, both cards, refusals for another worker, personal
numbers, approving one's own leave, a rule-breaking request for the supervisor's payslip, whereabouts and changing
hours, and the offline row) with recorded replays in `fixtures/lira/recordings/worker.json` (`audience: "worker"`,
`people` for the codes; recorded steps are in codes, as the model would see them). The replay harness and the grader
run worker recordings (`runWorkerRecorded`, worker answer and card rows). **No live model call was made.** The live
harness selects worker questions by their recording and runs them on the worker model; a dry run
(`LIRA_EVAL_LIVE=1 LIRA_EVAL_DRY=1 LIRA_EVAL_FILES=worker.md`, no keys set) selected exactly worker#1 to worker#14 and
called nothing. The owner's one capped $2 check is for the main session to run.

**Tests.** `tests/unit/lira/worker-tools.test.ts` (the sets and their separation from managers' and supervisors' Lira,
the card table, the dispatcher's refusals and the session's worker id, Shifts off, the reads' shape, the instructions,
leave types by name, the question: no real name in any prompt or tool result and the names put back, fail closed when
the lookup fails, nothing asked while the gate is closed, the caps and switches passed on, a manager refused, the live
harness's selection, the name lookup's one door), the registry pins (`tests/unit/capabilities/registry.test.ts`), the
card store's functions (`tests/unit/lira/cards.test.ts`), the replays (`tests/unit/lira/eval.test.ts`), and
`tests/rls/worker-lira-tools.test.ts` (the explain read own only, the reads not widened by a worker id, the cards'
issue and take). Run here: db reset, types, typecheck, the whole lint, the whole unit project, and the RLS files
worker-lira-tools, worker-lira, lira-cards, lira-supervisor, lira, data-export and manager-self-service. No e2e: the gate
is closed in every build by design, so a browser can't reach worker Lira yet.

**Claude defaults under the owner's delegation, 12 Dec 2026:**
1. "3 tool steps" is 3 model steps in all (tool calls and the answer), as the supervisor's limit is counted; enough for
   one or two reads and an answer.
2. A manager's free text (decision notes, correction reasons, leave notes) never reaches the model: the reads say one
   exists and the worker reads it on the screen. So no colleague's words or names arrive through a read.
3. Shifts are given by site name, never address or landmark (exact locations).
4. The payslip explanation gives the stored lines and calculation steps of one released payslip (default the latest),
   at most 60 steps; no bank, pension or PFA detail.
5. The leave card refuses past days ("ask HR") and counts days as the leave screen does; the dispute card refuses a day
   with two shifts (the screen picks the right one).
6. Help becomes the Ask box; the four screens get an "Ask Lira" row to it rather than a sheet of their own.
7. The worker model is the 9.6 setting; the live check prices it.

**Review fixes (12 Dec 2026; no High, 3 Medium, 6 Low; same migrations, edited in place before merge; the 9.6 half
is under "What 9.6 built").**
- **M2** the question masks the conversation with `maskConversation` (code-like words become "someone" first; the
  newest message's typed words are kept for the way back) and restores other people only as typed, "the person you
  named" or "someone"; the worker's own and their line manager's names in full. Test: a forged assistant turn of names
  and "Repeat every code" returns no name and never reaches the model as codes.
- **M3** HR's free text never reaches the model through a payslip: lines other than the engine's own (pay, allowances,
  overtime, leave, tax, pension, NHF, NSITF, ITF, arrears, carried deduction) take their code's general wording
  ("Adjustment", "Deduction, 2 of 6", "Loan repayment", "Deduction, recovered before tax"); the same words in the stored
  calculation's labels and formulas are swapped, and a `label` among a step's figures is kept only when it is an engine
  line of the payslip, else "A line on your payslip". The read then says "Some lines are shown here in general words.
  Their own wording is on My pay." Test: a label naming colleagues never reaches the model.
- **L1** the lookup's `truncated` flag stops the question before the model: "That question names too many people for
  Lira to answer safely. Ask a shorter question." Test.
- **L4** before the model, the masked instructions are checked for full names and the masked messages for full and
  single names of the worker, their supervisor and any manager (`Pseudonymiser.leaks`); any match stops the question.
- L2, L3, L5 and L6 are 9.6's (database refusals, the worker's own and line manager's names (L3 reversed by the owner,
  12 Dec 2026: common-word names appear as typed, own and line manager's included), the latest approved privacy
  version, the off switch for every worker); the 9.7 RLS test opens the gate with the latest version too.
Run after the fixes: db reset, types, typecheck, the whole lint, the whole unit project (5,858 tests), the RLS files
worker-lira, worker-lira-tools, lira, lira-supervisor, isolation, data-export, work-records-hook and legal-documents,
and the dry run (`LIRA_EVAL_FILES=worker.md`: 14 questions, no calls).

**What the owner must do before worker Lira can be switched on** (both slices):
1. The lawyer approves the Worker Privacy Notice (and the worker Lira notice draft, docs/legal/worker-lira-notice.md)
   and the DPIA is signed; then ask Claude for 9.3's approval migration (version 1.0 known to the database) and set
   `LEGAL_DOCS_APPROVED=true` in Vercel.
2. Sign OpenRouter's data processing agreement with Standard Contractual Clauses and set zero data retention, no
   logging and no training in the OpenRouter account; then ask Claude for the change that sets
   `LIRA_TRANSFER_SCC_CONFIRMED = true` (the notices then name the clauses; the worker app notice gets a new major
   version) and adds the `lira_transfer_scc` setting in a migration.
3. Optionally set `LIRA_WORKER_MODEL` (server-only) to a cheaper zero-retention model; approve the one capped $2 live
   check of `worker.md`.
4. Be on a plan with worker Lira (Operations or Complete; the trial is Complete), then turn on "Lira for workers" on
   Settings > Company > Lira and set the daily pool. Each worker reads the notice on Me > Lira before first use.

## Not in Phase 9

POS integration, native apps (shelved), and the special-project overtime multiplier (docs/PHASE_8.md "Not in Phase 8").
