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
13. **Retention after a company leaves:** 3 months, then deletion. Claude flags for the lawyer and accountant that a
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

## Not in Phase 9

POS integration, native apps (shelved), and the special-project overtime multiplier (docs/PHASE_8.md "Not in Phase 8").
