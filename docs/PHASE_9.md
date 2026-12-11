# Phase 9: Hardening, worker Lira and pilot

Status: **plan proposed (11 Dec 2026), waiting for the owner's approval.** Starts after Phase 8 is signed off (8.7).
Merge approval for Phase 9 is not yet given.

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
| 9.5 Company bank-details verification | Before a client invoice email shows a company's bank account, the company is verified (owner decision: "add verification with Phase 9 subscriptions"); the "Metalira doesn't verify bank details" line changes to say what was checked. | How to verify: Monnify's account-name lookup, a CAC document check by Metalira staff, or both; who at Metalira reviews |
| 9.6 Worker Lira: settings, notice, caps (was W.1) | Owner's "Lira for workers" switch (separate from manager Lira); a notice each worker reads before first use (a record that they read it, never consent as the lawful basis); each worker can switch it off for themselves (owner, 4 Dec 2026); caps (5 questions a worker a day, 30 a month, a company pool, 3 tool steps, 300 output tokens, a cheaper model); `lira_usage` with an audience column. | Confirm the caps; whether to pseudonymise worker names before the model (lawyer item 12c) |
| 9.7 Worker Lira: tools, cards, screens (was W.2) | Own-record reads only (`me.*`: shifts, hours, leave balance, payslip explanation from the stored trace, `me.pay_estimate`, inbox count), cards `me.request_leave` and `timesheets.dispute`; the Ask box on `/m/help` with entry points on Pay, Leave, Hours and Shifts; offline says "Lira needs a connection". Ships only after 9.3's DPIA and the OpenRouter agreement. Fixture `fixtures/lira/worker.md` with replays. | OpenRouter DPA with Standard Contractual Clauses signed and zero retention set in the account (then `LIRA_TRANSFER_SCC_CONFIRMED` on); a capped live check approved separately |
| 9.8 Pilot readiness | Production checklist: paid plans on (Supabase Pro, Vercel Pro, Resend Pro), Resend domain and click tracking off, Supabase Auth settings from FP.3, Sentry alerts, cron jobs checked, a support inbox, a pilot onboarding runbook, the three companies set up with real bank templates and statements. | The three pilot companies named and signed (DPA accepted); each one's bank bulk-payment template and a sample statement export; approval to pay for the plans |
| 9.9 Pilot month and sign-off | One real month (a full 20th-to-19th cycle and its payday) per pilot: clock-in, payroll, invoices, collections; weekly check-ins, fixes as their own small PRs; whole-phase review (security, money, worker Lira); phase check. | Your time with the pilots; merge approval for fixes during the month |

Order: 9.0 first and alone. Then 9.1, 9.2 and 9.4 side by side (9.4 waits for sandbox keys). 9.3 when the lawyer's
texts arrive. 9.5 after 9.4. 9.6 after 9.3's notice text; 9.7 after the DPIA and the OpenRouter agreement. 9.8 when
the pilots are named. 9.9 last.

## Not in Phase 9

POS integration, native apps (shelved), and the special-project overtime multiplier (docs/PHASE_8.md "Not in Phase 8").
