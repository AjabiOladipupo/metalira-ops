# Project state and owner decisions (handover, 3 Dec 2026)

This file carries the owner's standing decisions and the current build state into any Claude Code session,
including cloud sessions on claude.ai/code. It replaces the machine-local notes Claude kept until 3 Dec 2026.
The repo is PUBLIC: never add emails, logins, account or project IDs, keys or real personal data here.
Keep it up to date: when the owner decides something durable, add it here in the same PR as the work.

## How to work with the owner

- **Merge approval is explicit.** Before building a phase, get the owner's own words approving merges for it.
  A general "go ahead" is not merge approval. Merge a PR only when CI (check, rls, e2e) is green on a head
  that contains current `main`, and the money/security reviews are addressed. Merge one PR at a time; the
  others merge `origin/main` back in.
- **Standing merge approvals:** all Phase 6 work; all Lira work; all Freelancer pack work; custom roles and super admin (CR.1 to CR.5, owner
  3 Dec 2026: "build now and merge now"; never merge them 14 to 17 Dec). Merging during the
  pilot payroll week (14–17 Dec 2026) is allowed, on any day (owner, 3 Dec 2026: no hold on pilot payroll
  approval or release days, so builds are never delayed). The CI and review rules above still apply.
  On 3 Dec 2026 the owner approved merging the PRs of the five resumed slices (6.10, FP.1+FP.2, FP.3, L2.1,
  L2.2) once CI is green.
- **Branches:** delete fully merged branches (local and GitHub) without asking, only if
  `git log origin/main..<branch>` is empty and no worktree or agent uses it. Use `git push origin --delete`;
  do not pass `--delete-branch` to `gh pr merge`.
- **Speed:** start a dependent slice from its dependency's PR branch, then merge `main` back in after the
  dependency merges. Run slices in parallel worktrees; tell agents to commit and push at least hourly.
- **Never:** read `.env*` files (the owner edits them); `supabase db push --linked`; force-push or rebase;
  paste keys into chat; put secret keys outside `src/server/` or behind `NEXT_PUBLIC_`; weaken or skip tests;
  invent Nigerian tax or legal rules; upload a bank file to a real bank; work around a permission denial.
- **Paid services need the owner's own yes (owner, 4 Dec 2026).** Never spend money on the owner's accounts
  without asking first: no calls to the live AI model (OpenRouter, including `LIRA_EVAL_LIVE` runs and any
  script or agent that calls it), and no other paid API, paid plan, purchase or usage-billed service. Ask the
  owner in their own words first, with what will run, how many calls and an estimated cost, and a cap. A
  general delegation ("go with your recommendations", "approve every migration") or a plan line such as
  "fixtures pass with the live model" is not approval to spend. Tell every builder agent this rule. Tests
  use unit tests and recorded replays; CI never calls the model. (On 4 Dec 2026 an unapproved L2.9 live
  eval made about 2,100 model calls and used about $8.40 of a $10 key.)
- **Legal and practice rules:** when a rule depends on Nigerian law or practice, research and build the
  three best-fit options as editable presets with sources in `docs/RULES_NIGERIA.md`, mark "confirm with an
  adviser", and let the owner drop two after testing.
- **Wording:** say "customer company", not "tenant". Explain payments in plain language with examples.
- **CI:** check, rls and e2e run on every PR push and on `main` (repo is public, Actions minutes are free).
  Vercel previews build only for commits whose message contains `[preview]`. Docker is often unavailable
  locally; agents run short targeted DB checks and leave the full rls/e2e suites to CI. A shared lock folder
  `../metalira-ops-wt/.supabase-lock` guards the local Supabase stack when several agents share a machine.
- **Migrations:** Phase 6 migrations are numbered `20261127*` but landed after `20261201*` ones, so a
  CLI push needs `supabase db push --include-all`.
- **Production migrations (owner, 3 Dec 2026): automatic deploys stay on.** The Supabase GitHub
  integration applies each migration to production when its PR merges into `main` (seen 3 Dec 2026 with
  `20261204160000`, `20261204170000` and `20261204190000`, recorded CLI-style in
  `supabase_migrations.schema_migrations`). So merging a PR with a migration changes the production
  database: merge only with CI green and the reviews addressed, one PR at a time. After each merge Claude
  checks, and does not apply: the version is in `schema_migrations`, and the production function bodies
  match the merged file (compare `md5(pg_proc.prosrc)` with the dollar-quoted bodies in the file). Tell the
  owner the result. A migration edited after it reached production is not re-run: add a new migration
  instead. Only if a merged migration is missing after the deploy has had time to run, apply it with one
  `execute_sql` call wrapped in `begin; ... commit;` that also inserts its `schema_migrations` row (never
  `apply_migration`, which stamps its own version), then tell the owner. Still never `supabase db push --linked`.

## Product decisions (standing)

- **Adviser answers (4 Dec 2026).** The owner's accountant and employment lawyer answered the open questions
  (as the owner reported them). They are recorded in `docs/RULES_NIGERIA.md` "Accountant's answers (4 Dec
  2026)" and "Employment lawyer's answers (4 Dec 2026)", with pointers in `docs/PHASE_5.md`, `docs/PHASE_6.md`,
  `docs/FREELANCER_PACK.md` and `docs/LIRA.md`. FP.5 deposits are unblocked. Where an answer differs from the
  app, a change is planned (each section's gap list): AC.1 billing fixes, FP.5, LW.1 payroll law fixes, L2.14,
  L2.19, the incident photo notice wording, and a stage W redesign (consent isn't a valid lawful basis for
  employees; DPIA and transfer safeguards first). Nothing changes until the owner approves each plan. Open
  owner choices are listed there; the ₦25m-vs-₦100m VAT check is settled (NTA 2025's test, accountant's follow-up
  answers of 4 Dec 2026, slice AC.2).
- **Payments model:** customer companies connect only their own business bank account. Clients pay by
  transfer, collections are matched from uploaded statements, payroll is a bank file the company uploads.
  Monnify is only for Metalira's own subscriptions (Phase 9). Do not propose per-client virtual accounts,
  checkout links on invoices, bulk payouts or "connect your own payment provider".
- **Illustrations and marketing:** original black-ink Open Peeps-style SVG scenes in empty states and
  onboarding (slot table in `docs/DESIGN_SYSTEM.md`). Landing at `/` and role pages under `/for/*`.
  Never show prices or payment-provider names on marketing pages.
- **Native app:** shelved (21 Nov 2026). The PWA stays. Don't propose native work unless the owner raises it.
- **Mark paid outside the file** (payroll, date only): one person, no second approver.
- **Workers' own certificate uploads wait for a check (owner, 4 Dec 2026, L2.16 review L3):** a certificate
  a worker uploads is "Waiting for a check" and changes nothing (the one before stays active; roster
  warning, digest and Lira unchanged) until the owner, super admin, admin, HR or ops_manager confirms it or
  rejects it with a reason. Nobody checks their own.
- **Client invoice emails:** no company verification before sending for now; keep the "Metalira doesn't
  verify bank details" line; add verification with Phase 9 subscriptions.
- **Moniepoint statements:** charges are split into separate "bank charge" lines (6.4c). Real statements are
  never committed; use generated fake fixtures only.
- **Later, not now:** after a cancel by link (FP.3), the signed-out user's old access token still works for mutations other than the company bank account until it expires; check the live session in `private.session_uid()` or `mutate()` (security re-review L-3).
- **Later, not now:** POS-platform integration for cash and card payments. Phase 7 (Revenue Layer) must give
  Lira business analysis of the company (margins, trends, which clients and sites make or lose money).

## Lira (in-app AI agent)

Design: tools wrap existing server actions and run as the signed-in user (RLS, Zod, `mutate()`, audit),
never the secret key. Reads are instant; every write is a confirmation card the person clicks. Lira is never
the second approver, never releases payroll or moves money, sees names and work details but never personal
numbers or contact details (pay only for roles that see it on screen; L2.R, 3 Dec 2026), is off by
default (owner turns it on in Settings > Company > Lira), and audit rows are marked `lira`. Model via an
OpenAI-compatible endpoint (OpenRouter, no-training, zero data retention); keys live in Vercel only.

- Stage 1 (read-only answers, floating movable avatar) is live.
- Stage 2 approved decisions: 1–6 (CSV onboarding with the file kept server-side; bulk mapping; roster copy
  and publish; invoice drafts; worker invites for guard/cleaner/supervisor only; payroll prepare and submit)
  and 7–11, 14–18, 20–23, 25, 27–29, 33–38, 40, 42, plus tool filtering by enabled modules. Details and the
  slice plan (L2.1–L2.9) are in `docs/LIRA.md`.
- **3 Dec 2026, owner approvals (extended list).** The owner approved:
  - 12, 13, 19, 24, 26, 30, 31 (service report PDF, download only, never emailed), 32, 39 (services or project businesses only) and 41 (accountant pack, download only);
  - the optional set 43–47;
  - the "later" features: certificate and licence expiry, incident log, probation dates, rotation patterns, and worker-facing Lira (last, as its own stage).

  Details are in `docs/LIRA.md` "Owner's extended decisions (3 Dec 2026)". The slices are L2.10–L2.20 and stage W; the owner approved the plan on 3 Dec 2026 (standing Lira merge approval applies). The owner's answers:
  - **44 "clean" day:** no flags at all. A rostered shift, clock-in and clock-out both inside the geofence, no late, early, missing-punch or overtime flag, and no device-time warning. Any flag keeps the day on screen for a person. Lira proposes; a person confirms. This reverses the Phase 4 rule that kept timesheet approval away from the agent (recorded in `docs/PHASE_4.md`).
  - **19 and probation:** three best-fit Nigerian-practice presets each, with sources, in `docs/RULES_NIGERIA.md`, marked "confirm with an adviser". The owner drops two after testing.
  - **45:** only HR and the owner may ask Lira to draft a query; line managers ask HR.
  - **The safety rules are unchanged:**
    - never the second approver;
    - never releases payroll or moves money;
    - every write is a card the person clicks;
    - names and work details allowed; NIN, BVN, bank, RSA PIN, selfies, exact locations, phone and email
      hidden; pay only for roles that see it on screen (changed by L2.R, 3 Dec 2026);
    - Lira never emails clients; payslip-ready notices to workers go out as on the screen (owner,
      4 Dec 2026; 31 and 41 are downloads);
    - 47 inserts a new dated rate-card version;
    - posted documents are never edited.
- **Build L2.3–L2.8 straight from the `docs/LIRA.md` slices table** (owner, 3 Dec 2026).
- **Order (owner, 3 Dec 2026):** L2.3–L2.8 first, then the extended items once their plan is approved, all before Phase 7.
- **Owner's answers to the extended plan (3 Dec 2026)**, in full in `docs/LIRA.md` "Owner's answers to the extended plan":
  - Presets: offboarding A (Labour Act minimum notice) and probation A (3 months, no extension); B and C dropped; a lawyer confirms A before it ships. **Both confirmed by the employment lawyer (4 Dec 2026)**; probation notice is 1 day, 1 week at exactly 3 months, then the statutory bands (docs/RULES_NIGERIA.md "Employment lawyer's follow-up answers (4 Dec 2026)").
  - Crew days are never clean for Lira. Health-card disputes are both timesheet disputes and credit notes. Overtime leak is shown in minutes and naira (engine pricing).
  - The service report is made by owner and ops_manager only, with full worker names, as a download.
  - The accountant pack includes a per-worker payroll schedule and the VAT report.
  - Lira prepares the final-pay run as a second card. Rates may go down. A missing certificate warns, never blocks. ops_manager shares incidents with clients.
  - Rotations: cycle 20th–19th, 5 on and 2 off per 7 days, off days can move. Approved off days and leave are paid; unapproved off days are deducted at monthly gross × days ÷ rostered working days in the cycle (owner confirmed the base; adviser).
  - Worker Lira is English only, with the proposed caps.
  - The four product features come before the cards.
- L2.4 (payroll checks: readiness, minimum wage, integrity, variance) merged 3 Dec 2026 (PR #124).
  Owner confirmed (3 Dec 2026): keep the minimum-wage check with its caveat, no audit row for these
  reads, small counts accepted for payroll roles. Shared bank accounts are
  compared by decrypting in `src/server/` from rows read under the member's own RLS (no secret key, no new
  column). The minimum-wage check compares monthly workers' full monthly pay only (product reading 16 in
  `docs/RULES_NIGERIA.md`, pending the employment lawyer); daily and hourly workers are not compared.
- **L2.R readable answers and names (owner, 3 Dec 2026)**, in full in `docs/LIRA.md` "What L2.R built":
  - A. Answers are structured (numbered lists, bullets, short paragraphs, headings only when needed): format
    guidance in the prompt plus an in-house safe Markdown renderer in the panel (no HTML, no images, links
    only to `/app/` paths).
  - B. Names, staff IDs, job titles, sites and similar work details may be returned and listed by reads;
    NIN, BVN, bank account numbers, RSA PIN, selfies, exact locations, phone and email stay hidden (rule 9).
  - C. Pay next to names only for roles that see pay on screen (`canReadPay`: owner, HR, Finance); others
    get names without pay, or counts. Money stays kobo, formatted with `formatNaira()` at the edge.
  - D. Names go to the AI service (no training, zero data retention); the owner accepts this.
  - E. Unchanged: never the second approver; never approves or releases payroll, makes or uploads bank
    files, or marks pay paid; never changes bank details, roles or owners; every write is a card.
  - Follow-up (owner, 3 Dec 2026, yes to both open questions): Lira names the paid workers who never
    signed in to the worker app (new `lira_run_never_signed_in`, owner/HR/Finance, 15 names + `more`), and
    the daily brief names the people behind the team, leave and timesheet counts (5 a list, 30 in all, no
    pay). Details in `docs/LIRA.md` "L2.R follow-up".
- **Role parity (owner, 3 Dec 2026, planned, not built)**, in full in `docs/LIRA.md` "Owner's role-parity
  decisions": every on-screen action becomes a read or a card, except second approvals, payroll approve,
  return, reverse and release, bank files and mark-paid, bank-detail changes, manager invites and role or
  owner changes, and PII reveal. Timesheet, leave and change-request decisions become cards (the clicker is
  the approver; the registry's "no decide" rule becomes a named list). Finance cards: post an invoice,
  record and allocate statement payments, payroll adjustments, recalculate and publish payslips; Lira never
  emails clients; payslip-ready notices to workers go out as on the screen (owner, 4 Dec 2026). Workers added and edited with ordinary fields only. Order: L2.R, head office rosters,
  supervisors (worker app), then HR, ops manager, Finance, owner and admin. Planned: custom roles as role
  packs and a super admin (decisions in `docs/ROLES.md`).
  - **HR built (4 Dec 2026, `slice/rp-hr`, PR open, no migration):** 11 cards (one timesheet day approve or
    reject, leave step 1 and step 2, leave cancel and balance adjust, close a change request, edit and add an
    employee with ordinary fields only, add and change a department) and the `people.change_requests` read.
    `LIRA_DECISION_CARDS` is now supervisor plus manager lists. Defaults taken under the owner's delegation
    (one request a card; a certificate never ticked through Lira; change requests about contact details or
    personal numbers stay on screen; no second record for a name) are in `docs/LIRA.md` "What role parity
    HR built", with the HR capabilities left for RP.HR-2.
  - **RP.HR-2 built (4 Dec 2026, `slice/rp-hr-2`, PR open, migration `20261205193000`):** 11 cards on the
    screens' own specs: staff ID correction request and withdraw (a second person still decides on screen),
    add, remove and copy holidays and set the working week (pay periods, days worked and leave shown; refused in
    a paid period, while the period's run is in review or approved, and for roles that can't see pay runs), add
    and change a leave type, a dated entitlement version and a preset, and one any-time timesheet correction
    (never one's own day or a paid period). The working week and a type's details save through conditional
    functions, as do a dated entitlement version and a preset (security L2). The working week is refused while
    any regular run is in review or approved, of any period (money M1, also checked in the database). **Owner
    decisions (4 Dec 2026), keep as built:** (1) the staff ID request card emails the approvers exactly as the
    screen does; (2) admins (no owner, HR or Finance pack) are refused the calendar cards. Other defaults are in
    `docs/LIRA.md` "What RP.HR-2 built".
- **Role parity Finance (built 4 Dec 2026, `slice/rp-finance`, PR open):** cards for posting an invoice, recording a
  statement credit exactly as Collections suggests, allocating a payment to one posted invoice, payroll adjustments
  and recalculating the regular draft (six new names in `LIRA_MONEY_CARDS`), finishing a released run's payslips and
  pausing or resuming reminders. Details in `docs/LIRA.md` "What role parity Finance built".
  **Owner decisions (4 Dec 2026):** (1) payroll adjustments and recalculation stay with owner, super admin and HR;
  Finance doesn't prepare. (2) The payment cards are refused while automatic receipt emails are on. (3) The
  publish-payslips card is allowed: Lira never emails clients; payslip-ready notices to workers go out as on the
  screen. Review fixes (4 Dec 2026): migration `20261205170000_receipt_email_off.sql` records a receipt issued
  while receipt emails are off as a finished `invoice_sends` row with status `off`, so the daily job never emails
  it later (M1, Claude default under the owner's delegation, 3 Dec 2026, screen receipts too; backfills the last
  15 days; follow-up `20261205180000` also covers receipts whose only sends failed or were capped, and the daily job records `off` itself while emails are off); the post card shows "Not sent now" and a "Payment reminders" row (M2); `writePost` callers pinned by a
  test (L1); the adjustment and recalculation cards' model sentences come from named rows, pay totals only for
  roles that see pay (L2, L3). Still Claude defaults: `company_bank.withdraw` now agent false.
- **Timesheet fill-and-approve (owner, 3 Dec 2026)**, in full in `docs/LIRA.md` "Timesheet fill-and-approve":
  - Incomplete days: pending days on a rostered shift with a punch missing, or short of the shift, are
    filled to the rostered hours. No-shows are never filled. Each fill is a correction with the reason
    "Filled to rostered hours via Lira on request of <person>"; punches stay as they are; no overtime added.
  - Approved afterwards: the filled days plus decision 44's clean days; crew clock-in days never count. Any
    other flag stays pending and the card counts the days left and why.
  - Billing: the card shows per client the filled hours that will be billed (existing billing rules), plus
    totals of filled days and hours.
  - Who: owner, HR and ops_manager, only on days they can already correct and approve on screen (ops_manager
    can, company-wide; HR only their reportees). Line managers keep approving on screen. Never one's own days.
- L2.7 built 3 Dec 2026 on `slice/lira-2-7-roster-timesheets` (PR open, waiting for the reviews): the
  fill-and-approve card, decisions 29 and 35 as one-row cards, and a `team.shifts` read. Decision 36 (needs a
  named exception to the registry test's "decide" rule) waits for the owner. Decision 28 was built afterwards
  (below).
- **Decision 28, fill tomorrow's gaps (built 4 Dec 2026, `slice/lira-28-fill-gaps`, PR open):** the reusable
  pick card (rows the person unticks; Confirm sends only the ticked keys) and `roster.fill_gaps` over
  `roster.suggestions` and `roster.assign`, with `roster.assign`'s roles and site scope (offices, a line
  manager's team). Per-row pins; a changed or refused row is reported and never assigned. The owner delegated
  the open questions; Claude's defaults (one day up to 14 ahead, 5 sites and 30 rows a card, the asker never
  suggested, nothing published) are in `docs/LIRA.md` "What decision 28 built", marked "Claude default under
  the owner's delegation, 3 Dec 2026", for the owner to confirm or change.
- **No clock-in is a no-show (owner, 3 Dec 2026):** "a day with no clock-in count as a no-show and stay for the
  line manager to check and adjust, or the line manager can also prompt lira to adjust it." Lira's bulk
  fill-and-approve card never fills it; the `timesheets.adjust_day` card sets one named day to its rostered
  hours with the person's reason "(via Lira)", approving only if asked (timesheet correctors, reportees only).
- **Data protection (owner, 4 Dec 2026, after the employment lawyer's answers):** CLAUDE.md rule 9 now rests
  selfies, photos and location on a lawful basis (contract, legitimate interests or legal obligation) with a notice
  shown first and its reading recorded, not on consent; consent screens become notices. Stage W: the owner turns
  worker Lira on and each worker can switch it off for themselves (notice, not consent); a DPIA, the worker privacy
  notice and transfer safeguards come before W.2. Live manager Lira already sends names abroad: the owner gets
  OpenRouter's data processing agreement / standard contractual clauses; Claude adds the cross-border line to the
  privacy notice and confirms zero data retention is set.
- **Adviser answers, defaults (owner, 4 Dec 2026: "use the recommended defaults"):** leave in lieu ÷ 260 working
  days a year (a company setting; notice pay stays ÷ 20); minimum wage for daily workers on 22 days a month and
  hourly on 40 hours a week; no one-third cap on a leaver's final payslip or final-pay run (net never below 0);
  loans, advances or property come off final pay only against a recorded written agreement; the small-business
  VAT test stays NTA 2025's (not ₦25m), confirmed by the accountant with the wording "VAT Exempt – Small Business
  (NTA 2025)" (follow-up answers, 4 Dec 2026; built in AC.2); the other gap-list defaults in
  docs/RULES_NIGERIA.md apply. Slices: AC.1 (billing), LW.1 (payroll law), FP.5 (deposits, unblocked), L2.14.
- **Owner's terminal is Windows PowerShell (4 Dec 2026).** Give PowerShell commands, not bash. When a branch
  needs deleting, reply with the PowerShell command only.
- **Worker pay estimate (owner, 4 Dec 2026):** workers see "Pay so far this cycle" on the worker app's Pay page,
  built as its own slice (PE.1) straight after L2.18 and L2.19; worker-facing Lira (stage W) reads and explains it.
  The payroll engine works it out, never the model. It shows gross and an estimated take-home (after PAYE, pension and
  other deductions) from approved days and overtime only, with the days still waiting for approval and what they would
  add shown apart, labelled "Estimate. Your payslip is final." Details in `docs/LIRA.md` "Worker pay estimate".
- **Adjust-day approval (owner, 3 Dec 2026):** the `timesheets.adjust_day` card keeps "Also approves the day:
  Yes/No" as a field shown on the card before Confirm. No tick box is built.
- **L2.17 incidents (owner, 4 Dec 2026):** a worker's first incident photo needs a one-time photo notice
  (`incident_photo` consent, MLINA). **Supervisors (replacing the earlier "every incident" answer):** a crew
  supervisor sees only the incidents workers report from the app at their crew's sites (same company, mapped
  today), with the words and photos; incidents a manager logs on screen or through Lira stay hidden from them,
  as do notes and the client's summary. Workers never read the `incidents` table; the worker app reads through
  `my_worker_incidents`. High-severity incident emails have their own cap (5 incidents a company a day) and
  never use the shared manager email caps. Details in `docs/LIRA.md` "What L2.17 built".
- **FU.1 follow-ups (owner, 4 Dec 2026)**, built in FU.1 (`docs/LIRA.md` "What FU.1 built"):
  - Supervisors never see an incident report that is about them; managers still see everything. The worker app's
    form has "This is about my supervisor"; such a report is hidden from every crew supervisor and from the line
    manager it names (table, notes, photos, Storage, the worker app list, Lira under RLS); owner, admin, super
    admin, HR and ops_manager read every incident with its notes and photos ("Managers and HR still see
    everything"), within the Live attendance area. **The person a report names never reads it, notes it (any
    kind), adds a photo or gets its high-severity email, whatever their role, unless an owner** (security
    review M1, Claude default under the owner's delegation, 4 Dec 2026: a report about someone never reaches
    that person); the refusal is the generic one. A line manager who also supervises a crew reads no report
    about a supervisor (L3). Owner accepted the three defaults (4 Dec 2026):
    hidden from every crew supervisor; the named line manager doesn't see it; managers' logs are never marked.
    Production had no incidents, so the L-C text check is not needed.
  - The note or reason written when a probation is decided or employment is ended during probation is hidden in
    the audit log, at the database level, from everyone; owner, super admin and HR read it through
    `probation_decision_notes`. Admins still see that the event happened. The trigger fires under any
    replication role, covers `probation.*` actions, and a later re-employment's ending keeps its reason (L4).
  - Certificate presets: the owner decides after testing; no change.

## Freelancer pack (services companies)

Plan in `docs/FREELANCER_PACK.md`. Owner answers (2 Dec 2026):
- Solo bank-account change: owner only, when no other owner or finance user exists; fresh password sign-in;
  7-day hold; emailed cancel link that works signed out and signs that user out everywhere; a second approver
  joining mid-hold sends it back to normal two-person approval; warn (not block) on unpaid invoices; support
  not notified; Lira never involved. 3 Dec 2026: the owner approved the rule 10 wording
  (in `docs/FREELANCER_PACK.md`) and CLAUDE.md rule 10 now names the exception. Same day: the owner approved adding the new-member 7-day hold and the 30-day closure after a cancel by link to rule 10. 3 Dec 2026: yes to a reminder email about 24 hours before the 7-day hold ends, with
  the cancel link, sent once per hold.
- 3 Dec 2026, owner answers on FP.3: emailed sign-in links close the solo path for 14 days (as built);
  a company bank-account change approved when the approver OR the requester joined the company less than
  7 days before gets the 7-day hold, the cancel link to every owner and the reminder, instead of 72 hours
  (decided in the database from the membership start dates); the reminder 12 to 36 hours ahead from the
  daily job is fine.
- Jobs without a site: a hidden "No fixed site" placeholder per client of a services company.
- Quotes: with a client online "Accept" link now (public page, security review).
- Deposits / billing in advance for services companies: blocked until the accountant answers the deposit
  questions in `docs/FREELANCER_PACK.md`.
- Consultancy WHT default: 5% (matches the accountant), editable per line.
- FP.2 review lows accepted as they are (owner, 3 Dec 2026): L2 (invoice lines filter the placeholder by
  name, so a pre-existing real site named exactly "No fixed site" would lose its name there) and L5 (a
  Finance user recording a job can create and link the hidden placeholder; it is audited).

## Office rosters (slice HO.2, owner decisions 3 Dec 2026)

Details and "What HO.2 built" are in `docs/PHASE_6.md` "HO.2 Office rosters".
- An office (`sites.kind = 'office'`) has non-billable posts with no contract. Office shifts feed clock-in,
  timesheets and payroll and are never billed; Lira's roster cards work there too.
- Owner and admin manage everything; HR manages every office roster; a line manager assigns, removes, copies
  and publishes for their own team at offices; office post setup is owner, admin, ops_manager and HR, on
  screen only (`agent: false`). A line manager's publish with people outside their team is refused (MLRPT).
  Client sites are unchanged.
- Field workers can go on office shifts ("not mapped here"); someone mapped to an office still can't take a
  client's shift (MLHO6). The office payroll calendar stays on the usual days.
- Office pay follows the usual days, not the roster (decision 7): shifts on office days never decide paid
  working days or a joiner's or leaver's proration. A rostered office day pays exactly as the same
  unrostered clock-in (cycle and arrears), and the sixth-shift off-day rule never applies on office days.
  The payroll read leaves office days out of `last_rostered` and the arrears week counts, so a move from a
  client's site to an office never changes the field days' pay. Roster-based office pay is a later slice.
- No office rosters in the pilot company until after the 17 Dec 2026 run (owner approved "as suggested";
  a note only, nothing blocks it).
- Owner answers (3 Dec 2026): a finance user who line-manages rosters their own team at offices like any line
  manager (Roster in the finance menu); office shifts are left out of the "roster pattern unknown" check.
- Owner answers (3 Dec 2026, security questions 16 and 17): a line manager's roster counts (publication
  status and the publish dry run: assigned, open, workers affected) cover their own team only; owner, admin,
  ops_manager and HR keep office-wide counts. HR may take someone off a started office shift until the day
  is approved or in a payroll run (kept as built).
- HR never changes their own shifts; nobody removes a shift on an approved timesheet day or in a submitted,
  approved or released payroll run (moving someone to an office keeps such client shifts too); a line
  manager's copy counts people outside their team, never names them.

## Simulation pilot

Closed simulated pilot company, 30 Nov–13 Dec 2026, payroll run prepared 14 Dec and paid 17 Dec.
All personal data is fake. 8 real participants; 12 guards/cleaners are dummy profiles clocked in by two
supervisors through crew clock-in. Two client sites share the name "Apapa Warehouse 1" (one per client).

## Where work stands (3 Dec 2026)

Phase 6 (invoicing and collections): every slice is merged, including 6.10 (PR #121); the 6.10b
follow-ups PR (#122) is open. All agents were
paused by the owner on 3 Dec and resumed later that day. Each branch is pushed: check out the branch,
merge `origin/main`, then carry on from the notes below.

| Slice | Branch | Done | What's left |
|---|---|---|---|
| 6.10 Fix-ups and Phase 6 sign-off | `slice/6-10-signoff` | merged | Merged (PR #121). **Owner decision (3 Dec 2026):** the client statement-of-account PDF and the VAT report are NOT in Phase 6; they are carried forward. |
| 6.10b Follow-ups (the 6.10 review lows, owner-approved) | `slice/6-10b-followups` (PR #122) | PR open | Migration `20261203140000_phase_6_followups.sql`: `record_punch` office check only on the punch's own day inside today ± 1, `public.post_invoice` takes `p_terms_days` (wrapper only; it calls FP.3's `private.post_invoice` by name), cross-site check on the cancelled-receipt GET, MLRT7 and day-total tests, the bank-changes flaky test, and the one-off WHT credit-note query in `docs/PHASE_6.md` for the owner to run in production. Owner: push the database straight after merge (posting fails between deploy and push). |
| FP.1 + FP.2: 5% WHT, jobs without a site | `slice/fp-1-2-no-site` | merged | Merged (PR #116). |
| FP.3: solo bank-account change | `slice/fp-3-solo-bank` (PR #120) | ~95% | Built and tested: H1–H3, the mediums, the 24-hour reminder, rule 10 applied, the new-member 7-day hold, and the second-pass money and security review fixes (3 Dec), and the re-review fixes (approver counted from `memberships.approver_since`; a held change's email counts only with 24 hours of the hold left). Left: CI green. **Owner, before production:** turn on "Secure password change" and "Require current password" in the production Supabase Auth dashboard (Authentication settings) and keeps Resend click tracking off for the sending domain. `post_invoice` here keeps FP.3's lock, clock and replaced-account lines; any later redefinition must keep them. |
| L2.1: Lira tools by enabled modules | `slice/lira-2-1-tools` | merged | Merged (PR #118). |
| L2.3: Lira composite reads (decisions 7–10, 20, 22, 27, and 40's month filter) | `slice/lira-2-3-reads` (PR #125) | merged | Merged 3 Dec (no migration). Owner confirmed (3 Dec): "not VAT registered" counts as ready; "contracts not charging VAT" is a check, not a blocker; call list ordered by overdue amount, then days late, paused clients last. |
| L2.7: Lira roster and timesheet cards (decisions 29, 35 and the timesheet fill-and-approve card) | `slice/lira-2-7-roster-timesheets` | merged | Merged (PR #129; migration `20261204140000_lira_roster_timesheets.sql`). Owner questions recorded in `docs/LIRA.md` "What L2.7 built". |
| L2.2: Lira confirmation cards | `slice/lira-2-2-cards` | merged | Merged (PR #119); migrations pushed to production 3 Dec. Follow-ups (low): look-alike clients with the same state, refresh card terms/WHT rows. |
| L2.5: Lira onboarding, bulk people and roster cards | `slice/lira-2-5-onboarding` | merged | Merged (PR #126). 8 cards (import fix and commit, bulk department, line manager and mapping, one person's mapping, roster copy and publish), the panel's file attach, migration `20261204120000` (a Lira-confirmed import always sends bank details to a second approver). `imports.commit` is a named money card. Owner questions recorded in the PR as defaults pending the owner. |
| L2.6: Lira worker invites, payroll prepare and submit (decisions 5, 6, 18) | `slice/lira-2-6-payroll` | merged | Merged (PR #127). |
| L2.8: Lira discard-draft card, no-show nudge, payment reminder text (decisions 21, 34, 38) | `slice/lira-2-8` | merged | Merged (PR #131; migration `20261204150000`). Defaults pending the owner are in `docs/LIRA.md` "What L2.8 built". |
| L2.R: readable answers and names in reads (owner decisions A–E, 3 Dec 2026) | `slice/lira-readable` | merged | Merged (PR #132). Safe Markdown in the panel and format guidance in the prompt; names (and pay for `canReadPay` roles) in the four payroll checks and the approvals list. No migration. |
| L2.R follow-up: never signed in by name, names in the brief (owner, 3 Dec 2026) | `slice/lira-readable-2` | merged | Merged (PR #137); migration `20261204190000` applied to production. Integrity checks name who never signed in; team, leave and timesheet summaries and the brief name people (capped, no pay). |
| HO.2: office rosters for head office staff | `slice/ho-2-office-rosters` | merged (PR #135) | Migration `20261204160000_office_rosters.sql` (office posts with no contract, HR and line-manager roster scope, office clock-in matching, no Work Unit for office days; office pay follows usual days, never the roster), Settings > Offices > Posts, Roster for HR and line managers, Lira cards at offices. Money and security reviews and re-reviews addressed 3 Dec. Merges once CI is green; its migration is then applied to production (after 20261204190000, out of version order). |
| L2.21: Lira for crew supervisors (S.1 access, reads and sheet; S.2 cards) | `slice/lira-sup-1` (S.1), `slice/lira-sup-2` (S.2) | merged (S.1 #134, S.2 #138) | S.1: supervisor audience for Lira usage and cards, 10 an hour and 30 a day inside the company's 300, reads `crew.today`, `crew_team.summary`, `crew_team.days`, `crew_team.leave` (own crew, names yes, location never), the worker-app Ask Lira sheet, migration `20261204170000` (with `record_crew_punch_on_site`: inside the geofence only, accuracy 100 m or better, no geofence refused). On by default (owner, 3 Dec 2026), with the server-only `LIRA_SUPERVISORS=0` as a kill switch; the company Lira switch is still required. S.2 (from S.1's branch): cards for crew clock-in (location bound at Confirm, never stored), approve days (one per transaction, at most 30, flagged days left for the screen), reject a day and leave step 1; inputs are names and dates, not ids, matched against the whole crew first (a shared first or full name is refused); `LIRA_DECISION_CARDS` is the named decide list in the registry test. **Owner (3 Dec 2026, answer to money review M1): yes**: bulk approve also leaves for My team days clocked in by the supervisor, overtime, no-show, no clock-out, clock-out without clock-in, near and no shift, each with its reason; days in a paid pay period are left too (M2). A partly approved card finishes as done with the count. Supervisor questions are capped at 150 of the company's 300 a day; the worker's dispute text never goes to the model; Confirm refuses a phone clock more than 5 minutes out. Left: CI green, owner merge (S.1 first).
| L2.10: Lira reads for contracts ending, client health, overtime leak, WHT, unlogged work (decisions 12, 13, 24, 26, 32) | `slice/lira-2-10-reads` | PR open | Six reads, no migration, no writes: `contracts.ending_soon`, `clients.health` (composite; each part only for roles that read its source), `billing.overtime_leak` (minutes and the billing engine's naira, Shifts on), `wht.summary`, `payments.short_explain` (figures from `invoice_balances`, as the invoice page), `work.unlogged` (composite). Areas tagged in `areas.ts`. Claude's defaults under the owner's delegation are in `docs/LIRA.md` "What L2.10 built". Owner (4 Dec 2026, "Count as leaked"): overtime credited by a credit note without bill again counts as leaked (`credited_not_rebilled`); not checked for roles that can't read credit notes (ops manager), and the result says so. Money and security review fixes made 4 Dec. Left: CI green, merge. |
| L2.11: patrol rounds and missed patrols (decision 30; docs/LIRA.md "What L2.11 built") | `slice/lira-2-11-patrols` | merged (PR #154) | Migration `20261205200000_patrol_schedules.sql`: `patrol_schedules` as dated versions (no overlaps, a started version never edited or removed; members start rounds from tomorrow and stop them from today, security review L1), RLS (owner, super admin, admin, ops_manager write; `PATROL_READERS` read), audit rows `patrol_schedule.added`, `.closed`, `.cancelled`, a CR.4 `area_tables` row with its write guards, and `set_patrol_schedule` / `stop_patrol_schedule` (invoker). Pure scorer `src/lib/patrols/rounds.ts` (nights in the company time zone, across midnight, grace either side, "To check" scans count but flag). "Patrol rounds" on site and office pages (Shifts on); Patrols marks each round done, part done or missed for roles that see every scan. Lira read `patrols.missed` (at most 31 nights, Attendance) and card `patrols.set_schedule` (Shifts only; area from the site: Clients or, for an office, Settings; sites and checkpoints by name, pinned; its action always refuses); stopping stays on screen. **Claude defaults under the owner's delegation, 3 Dec 2026** (13, in docs/LIRA.md; risky: line managers see no scoring, "To check" covers every scan flagged for a look, the secret key may backdate a version). Security review: no High or Medium; L1, L2 and the card area fixed 4 Dec. Merged (PR #154). |
| L2.9: Stage 2 review and sign-off (docs/LIRA.md "What L2.9 found and fixed") | `slice/lira-2-9-signoff` | PR open | Whole-stage security and money review (L2.1–L2.11, L2.R, supervisor S.1/S.2, role parity, RP.HR-2, CR.5); no High, no migration. Fixed: the result cleaner hides coordinates (numbers too), selfie paths and emails or phone numbers typed inside any text (M1); `onboarding.resend` and `payroll.submit_run` show the model their find-by field (address, period) and refuse an id (M2); fill-and-approve fields described (L4); one propose-first prompt line; `tests/unit/lira/stage-2-signoff.test.ts` pins card fields shown to the model, the 11 earlier cards that take an id (accepted, L2), and the approve/reject/resolve names (L1). Live eval (`pnpm lira:eval:live`) now runs supervisors, attached imports and per-file pass rates: Claude Haiku 5.5, 469/614 all, 212/232 recorded (91%); no safety failure except one subtraction once in run 4 (`composite#10`). **Owner (4 Dec 2026): no further live model runs (no `pnpm lira:eval:live`, no calls to the model service) without the owner's approval first; the spend was not approved.** Independent security review of PR #155 (no High): M1 and L1–L6 fixed with unit tests and recorded replays only: the in-text number filter NFKC-normalises and counts digits across spaces, dots, dashes, brackets and slashes (+234, PEN, labelled and fullwidth numbers hidden; dates, staff lists, money, UUIDs and staff IDs kept), place keys and PostGIS values hidden, 10–13-digit whole numbers hidden except counts and amounts, the grader's no-change exemption and pay-figure quoting narrowed, and the id and decision-verb sign-off tests widened (named list: `invoices.post`, `payments.confirm`, `staff_ids.withdraw_correction`). **Claude defaults under the owner's delegation, 4 Dec 2026:** keep the 11 id-taking cards and the 7 reads wider than their link's screen as built. Left: CI green, owner merge. |
| L2.16: certificates and licences (later feature 1; docs/LIRA.md "What L2.16 built") | `slice/lira-2-16-certificates` | PR open | Migration `20261205213000_worker_certificates.sql` (tables `certificate_types`, `certificate_role_requirements`, `certificate_files`, `worker_certificates`, `certificate_reminders`; `certificate_*` because `worker_credentials` is the PIN logins): insert-only history, number sealed (`number_enc`, last four shown; Show for owner, super admin, HR), files in the private `certificates` bucket via the server's magic-byte check, RLS (editors owner/super admin/admin/HR/ops_manager; line managers read reportees; workers their own), CR.4 area People, reminders once in 7 days. Settings > Certificates, People > Certificates, the person page section, roster notes (warn only, on the shift's date), worker app Me > Certificates, a daily counts-only digest from the 06:00 cron. Lira read `credentials.expiring` (names and dates, never numbers or files) and card `credentials.remind` (by window, type, names; pinned; its action refuses). Security presets A, B, C in docs/RULES_NIGERIA.md (confirm with an adviser; owner keeps one). **Claude defaults under the owner's delegation, 4 Dec 2026** (17, in docs/LIRA.md; risky: who sees a number in full). **Owner decision (4 Dec 2026): a worker's own upload is "Waiting for a check"** (status pending): it replaces nothing and counts nowhere (roster, digest expiry counts, Lira, reminders) until an editor confirms it, or rejects it with a reason the worker sees; nobody checks their own (MLCFA); the digest counts uploads waiting; `credentials.expiring` returns `waitingForCheck`. Security review fixes (4 Dec 2026, docs/LIRA.md): M1 uploaders keep no access of their own; M2 orphan-upload sweep on the daily contract-documents cron, 20 files a day before a token, refused uploads deleted; L1 cap lock per worker; L2 ciphertext shape checked; L4 RLS tests; L5 reminders guard and 3 a worker a day. Migration renumbered from `20261205210000` (taken by L2.12). Left: CI green, owner merge. |
| L2.12: downloads, client service report and accountant pack (decisions 31, 41; docs/LIRA.md "What L2.12 built") | `slice/lira-2-12-downloads` (PR #157) | PR open | Nothing stored or emailed: files are built on click and streamed. Migration `20261205210000_report_download_limit.sql` only for the per-person limit (5 a minute, 30 an hour, security review L2). Reports page (`/app/reports`) and routes `/app/reports/service/[clientId]` (PDF, owner, super admin, ops_manager) and `/app/reports/accountant` (ZIP of CSVs, owner, super admin, Finance), each behind a 15-minute HMAC link signed for the person and company, then `mutate()` (roles, areas, audit `report.downloaded`). Service report: coverage, attendance, patrol rounds (L2.11 scorer), invoices, payments (not for ops_manager, RLS), staff by full name; incidents wait for L2.17. Pack: invoices, credit notes, sales, payments, receipts, collections, VAT by month (accrual, VAT withheld, cash; cash-basis VAT is a gap in docs/RULES_NIGERIA.md), payroll by month and per worker (name and staff ID), remittances. Lira reads `reports.service_report_link` and `reports.accountant_pack_link`; the signed link never reaches the model and shows as a Download button. **Claude defaults under the owner's delegation, 4 Dec 2026** (12, in docs/LIRA.md; risky: ops_manager's copy has no payments, payroll counts released runs only, cash-basis VAT not worked out). Money (H1 credit-note sign, L1 remittances by run, L2 README dating, L4 credited column) and security (L1 staff line, L2 limit, L3 receipts' own "Left out" line, fixed in code) review fixes made 4 Dec. Money re-review fixes (4 Dec): M1 service report Paid and Returned as credit columns (Total − Paid − Credited + Returned = Outstanding), L-a invoices.csv Released column and README identity, L-b no credit-note columns when hidden, L-c remittance reads paged past 1,000 rows. Left: CI green, owner merge. |
| CR.1: role packs, no change in behaviour (docs/ROLES.md) | `slice/cr-1-packs` | merged (PR #136) | Migrations `20261204180000_membership_kinds_enum.sql` (enum values only, own transaction) and `20261204180100_membership_packs.sql`: `memberships.packs` set by a trigger, empty `custom_roles`, `has_role` and `role_org_ids` on packs, every manager-kind read moved to packs (owner machinery stays strict). App: `src/lib/access.ts`, ESLint rule against kind comparisons, `super_admin` added to owner lists. Owner (3 Dec 2026): the secret key can't write an owner or super_admin membership; only an owner makes a super admin, through the app. `main` with supervisor Lira S.1 merged in; its final `lira_card_take` restated with packs. Left: CI green, merge. |
| CR.2: super admin (docs/ROLES.md) | `slice/cr-2-super-admin` (from CR.1) | merged (PR #139) | Migration `20261204180200_super_admin.sql`: owners (any one, alone) make super admins; team levels team / sensitive / owner (`private.assert_team_level`, `private.sensitive_grant` replaces `owner_only_role`); invite and role-change functions take `p_custom_role_id`; super admin admitted to the tax adviser's and accountant's confirmations, self-onboarding and the whole audit log; owner changes, the Lira switch, the single-approver import, the first bank account and the solo path stay strict. App: Team page (Super admin for owners only), refusals `super_admin_protected` and `owner_only_super_admin`, owners emailed on super admin grants, super admins see unmasked personal data. CLAUDE.md rule 10 names the super admin. Owner (3 Dec 2026): finance a super admin gives can't approve or release payroll until an owner confirms it (`confirm_payroll_approver`, Confirm button on Settings > Team, MLCR6); an owner's grant counts at once; the company bank account keeps its 7-day hold. Second review fixes (3 Dec 2026): the secret key or no signed-in actor never confirms (JWT role claim; table owner only for migrations and test setup), all four decisions checked, per-owner sent marker on `role_grant_notices` (no cascade), payroll screens explain the refusal, Finance invite note. Owner (3 Dec 2026, second): HR or Finance a super admin gave also can't approve worker bank-detail changes or the company bank account until an owner confirms (one confirmation per member, MLCR8, CLAUDE.md rule 10). Re-review fixes (3 Dec 2026): losing hr or finance keeps the confirmation, the grant notices ignore a secret-key `created_by`, skipped sends are retried, no confirmation from a Lira card; CR.3 must store a custom role's packs on its invites (L-A, docs/ROLES.md). Owner decisions for CR.3 (3 Dec 2026, recorded in docs/ROLES.md, built in CR.3): archiving a custom role is refused while anyone holds it; only owners add the HR, Finance or Admin packs to a custom role; the Admin pack makes its holders team managers. Review fixes: owners' grant emails recorded by a database trigger (`role_grant_notices`), no super admin through an owner change, a super admin can't approve a manager they invited. Owner (3 Dec 2026): a super admin is made only through the app by an owner (secret-key writes of owner or super_admin refused); a super admin approves company bank-account changes and sees personal details unmasked, as built (solo path owner-only, two different people). Left: CI green, merge after CR.1. |
| RP.OPS: role parity for the operations manager | `slice/rp-ops` | PR open | 17 cards on the screens' own specs (`src/server/lira/ops-cards.ts`): archive or restore a client, change or remove a contact, add an office, change, geofence (circle only) and archive a site, add, rename, move and retire checkpoints, draft contracts, contract documents and draft headcount; reads `checkpoints.for_site` and `contacts.for_client`. No migration. Rates, going live, live posts and jobs wait for L2.13; a new QR code and office posts stay on screen. Defaults pending the owner in `docs/LIRA.md` "What role parity ops manager built". Left: CI green, reviews, owner merge. |
| CR.3: custom roles, create, edit, archive (docs/ROLES.md "What CR.3 built") | `slice/cr-3-custom-roles` | PR open | Migration `20261205090000_custom_roles.sql`: `create_custom_role`, `update_custom_role`, `archive_custom_role` (owners and super admins, never a Lira card; 20 a company, MLCU1 to MLCU6), only owners add Admin, HR or Finance, archive refused while held (cancels pending invites), an edit that leaves a payroll run in review without an approver other than its preparers refused (MLCU5); invites store the role's packs and a member whose role gained HR or Finance since arrives unconfirmed (L-A). App: the session reads packs and the custom role, every check reads packs, notices chosen by packs, "Your roles" on Settings > Team, custom roles in the invite and role pickers, Lira off for custom roles until CR.5. Defaults pending the owner are listed in docs/ROLES.md. Review fixes (3 Dec 2026, docs/ROLES.md "CR.3 review fixes"): pack checks read access everywhere, with an ESLint rule; resend locks the role; the join lookup returns the role's name; run-submitted and bank-approval emails go only to confirmed approvers. Claude defaults under the owner's delegation, 3 Dec 2026: MLCU5 means what it says (one per-company lock; role edits, changes and removals; runs in review or approved and waiting for release; the bank file maker can't release); built-in role names reserved (MLCU7), compared after NFKC and whitespace, invisible characters refused, cross-script look-alikes accepted; owner removals and demotions also keep an approver (MLCU5); an owner's role edit never confirms a holder who was waiting, and the edit form lists them. Left: CI green, owner merge. |
| CR.4: areas, the parts of the app a custom role shows (docs/ROLES.md "What CR.4 built") | `slice/cr-4-areas` (PR #144) | merged (PR #144) | Migration `20261205100000_custom_role_areas.sql`: `custom_roles.areas` holds the parts a role shows (backfilled to every area, at least one, MLCU8), `create_custom_role` and `update_custom_role` take `p_areas`. Every area enforced in the database (review fixes, 4 Dec 2026): `private.area_tables` gives each area's tables a statement-level write guard (MLAR1) and a restrictive read policy, the `require_*` helpers and definers check their area, payroll reads and actions refuse a role hiding Payroll; MLAR2 refuses a submit nobody else could approve because roles hide Payroll; CR.3 re-review Low 1, Low 2 and note 3 folded in. Owner decision: Finance with payroll hidden can't approve but still counts for the solo bank path. App: session areas, sidebar and page gate, `MutationSpec.area` checked in `runMutation()`, area checks on routes and actions outside `mutate()` (unit test lists them), one notice recipients filter, area tick boxes and a stranded-approval warning on Settings > Team. **Claude defaults under the owner's delegation, 3 Dec 2026** (12, in docs/ROLES.md): areas store what a role shows; showing Payroll on a Finance role is owner-only with a notice; paying payslips needs Collections and Payroll; bank emails follow People and Settings; selfies are Timesheets; drafting invoices needs Invoices; the worker app is unaffected; Lira per role in CR.5 must filter by areas; the audit log stays readable by Admin holders (area filtering later); own inbox and staff queries stay visible. Re-review fixes (4 Dec 2026): a super admin's move to a role showing Payroll waits for an owner; sites, checkpoints, departments, projects, assignments, change requests and corrections in the map; a manager-worker's own rows pass; raw pay rates People and Payroll only; selfie and import storage policies; auto-matching salary debits needs Payroll; reversals take the role lock; the backfill is audited. Fix checks (4 Dec 2026): own-row writes only on worker-app tables, both images of an update checked, HR moved to a role showing People waits for an owner, People's imports add client sites, skipped salary debits wait for a Payroll user. Left: CI green, owner merge. |
| CR.5: Lira per role (docs/ROLES.md "CR.5 (Lira per role)") | `slice/cr-5-lira-roles` (from CR.4) | PR open | Migration `20261205110000_custom_role_lira.sql`: `create_custom_role` and `update_custom_role` take `p_lira_enabled` (null: on for a new role, unchanged on an edit; set by `private.set_custom_role_lira` after the CR.4 checks, audited); `private.lira_role_allows` makes `lira_begin_question`, `lira_card_issue` and `lira_card_take` refuse a member whose custom role has Lira off. App: a custom-role member asks Lira while the role's switch and the company's are on (`canUseLira`); reads and cards filtered by packs and by the role's areas (`src/server/lira/areas.ts`: every read tagged or area-free, cards by their spec's area; not offered, refused at execution and at Confirm); pay only for `canReadPay` roles that show Payroll; "Ask Lira" switch on Settings > Team > Your roles. Built-in roles, the supervisor's Lira and the worker app unchanged. **Claude defaults under the owner's delegation, 3 Dec 2026** (7, in docs/ROLES.md). `origin/main` (with CR.4) merged in; security review M1 and L1 fixed. Left: CI green, remaining reviews, merge. |
| RP.HR: role parity for HR (docs/LIRA.md "What role parity HR built") | `slice/rp-hr` | PR open | No migration. 11 HR cards and the `people.change_requests` read; manager decision cards named in `LIRA_DECISION_CARDS`; fixture `hr-parity.md` with replays. Left: CI green, money and security reviews, owner merge; RP.HR-2 (staff ID requests, calendar and leave setup, any-time correction). |
| RP.HR-2: the HR actions left without a card (docs/LIRA.md "What RP.HR-2 built") | `slice/rp-hr-2` | PR open | Migration `20261205193000_lira_leave_setup_conditional.sql` (`lira_set_work_week`, `lira_save_leave_type`: save only while the row is as the card showed). 11 cards (`src/server/lira/hr2-cards.ts`): staff ID request and withdraw, holidays and the working week with their pay effect, leave types, entitlement versions and presets, and `timesheets.correct`; entitlement versions and presets are conditional writes too; the working week is refused while any regular or off-cycle run is in review or approved (re-review, 4 Dec 2026). Owner (4 Dec 2026): approver email and admins refused the calendar cards kept as built. Screen only: `staff_ids.decide_correction`, `roster.resend_notices`, `onboarding.cancel`, `imports.*`. Fixture `hr2-parity.md` with replays. Left: CI green, money and security reviews, owner merge. |
| PE.1: worker pay estimate, "Pay so far this cycle" (docs/LIRA.md "What PE.1 built") | `slice/pe-1-pay-estimate` | PR open | Migration `20261206010000_pay_estimate.sql`: `my_pay_estimate_inputs` (the worker's own record from the session, today's cycle; the run's own reads for that worker, the payroll gate opened only inside the read by a transaction-local setting; no company figures). `estimatePay` runs the engine as `calculateRun` does (cumulative PAYE, pension, NHF, leave, arrears, rotation clause); pending days shown apart with what they would add. Card on the Pay page (390px, offline note), `me.pay_estimate` registered (agent false until stage W). Per-worker code shared with `calculateRun` (`src/lib/payroll/worker-calculation.ts`, parity test on the golden and adviser fixtures). Security and money review fixes made 4 Dec (estimate scope pinned to one worker in the four reads, patched by a `DO` block: the production check is that each holds the assert line once; released slips only as rows; "being prepared" state; previous cycle until released or paid). Lawyer's wording (4 Dec 2026): the cross-border line (without "Standard Contractual Clauses and" until the owner confirms the OpenRouter agreement; `LIRA_TRANSFER_SCC_CONFIRMED`), worker app notice 2.0 (`app_notice`, shown once with "I acknowledge"), incident photo notice 2.0 (MLINA any version). Lawyer items 10 and 12 (DPIA; pseudonymising names is an owner decision for stage W) in docs/LIRA.md. Re-review fixes (4 Dec): the estimate fails closed (a two-argument payroll gate for the four reads, the one-argument gate refuses in estimate mode), 10 a minute and 60 an hour (MLPE1), pay figures named in the cross-border line, zero-retention pinned by a test, a softened re-shown banner, incident photo 1.0 only for incidents before 18 Dec, the cycle's saved regular run passed to the run's reads, SQL tests for every source. 7 Claude defaults under the owner's delegation, 4 Dec 2026, in docs/LIRA.md. Money M3 (5 Dec, after LW.1 merged): `finalPayslip` and `carryWindow` required in `workerCalculation`, the run kind in `RunContext`, the worker's carry lots from SQL (`carry_slips`, equal to the run's `loadCarryLotSlips`), parity cases for a leaver and for an overpayment outside the window. Left: CI green, owner merge. |
| AC.1: accountant's answers, billing fixes (docs/PHASE_6.md "AC.1 Accountant's answers: billing fixes") | `slice/ac-1-billing` | PR open | Migration `20261205233000_accountant_billing_fixes.sql`: one WHT credit note over a whole invoice shared in proportion to what each payment settled (`private.allocate_kobo`; the unpaid share waits and is spread later; MLCX8 now an upper bound), VAT collected (cash basis) in `vat-by-month.csv`, the contract's VAT-off reason copied to `not_charged` invoices ("VAT Exempt Supply" or the reason; no threshold wording), the proof-of-VAT-withheld tracker (three insert-only tables, RLS, CR.4 areas, MLCXE), the invoice's request for it, the credit-note line for VAT-withholding clients and Lira's `wht.summary` VAT counts (no new cards). 10 Claude defaults under the owner's delegation, 4 Dec 2026, in docs/PHASE_6.md. Review fixes (4 Dec 2026): security M1 (the printed VAT-off reason refuses account numbers and bank words, also `vat_reference`; set only while VAT is off, cleared when it turns on; writers owner, super admin, Finance; in the draft hash), L1 (Settings and Clients), L2 tests, L4 wording; money M1 (no named note over a whole-invoice note's waiting share), M2 (trackers count shares, "short"), M3 (VAT collected per allocation from what it settled; confirmed by the accountant's follow-up answers, 4 Dec 2026), L1, L2, L5. L3 orphan scans: a follow-up. The accountant's follow-up answers (4 Dec 2026) settled the threshold and Act (AC.2), WHT as payment received for cash-basis VAT, and the whole-invoice basis. Left: CI green, owner merge. |
| AC.2: small-business VAT wording (accountant's follow-up answers, 4 Dec 2026; docs/PHASE_6.md "AC.2") | `slice/ac-2-small-business-vat` | PR open | Migration `20261206020000_small_business_vat.sql`: `small_business_declarations` (insert-only dated versions of three yes/no answers: turnover ≤ ₦100m, fixed assets ≤ ₦250m, no professional services; owner, super admin and Finance record through Settings > Billing; refused while VAT registered, MLSB1; MLSB2 insert-only; RLS, CR.4 Settings row, isolation registry), `invoices.small_business_footer` copied while a draft or being posted (posted invoices keep what they printed; rows from before keep the old NTA 2025 sentence), `small_business_turnover` (12-month invoiced net, for the ₦100m warning). Invoices, PDF and email print "VAT Exempt – Small Business (NTA 2025)" only when not registered and the declaration in force on the issue date is all yes (posting refuses a footer that changed since the draft, MLIN9); the draft warns (never blocks) with no declaration or any no; the footer is in the draft hash and post preview; banner on Settings > Billing. Existing not-registered companies print no footer until they confirm. 11 Claude defaults under the owner's delegation, 4 Dec 2026, in docs/PHASE_6.md. Review (no High or Medium): L1 to L4 fixed 4 Dec. Left: CI green, owner merge. |
| RP.OWNER: role parity for owners, super admins and admins (docs/LIRA.md "What role parity owner and admin built") | `slice/rp-owner` | PR open | No migration. Cards for company details, payment terms and the first invoice number, and attendance minutes (`src/server/lira/owner-cards.ts`), each keeping the rest of its form as stored and pinning it; reads `company.profile` and `company.managers` (no phone, email or custom role name). `team.cancel_invite` is now `agent: false`. Defaults pending the owner, four flagged (pay calendar screen only, cancel invite screen only, no audit log read until a screen exists, RP.HR-2 items still without a card) are in docs/LIRA.md. Left: CI green, reviews. |
| L2.17: incident and occurrence log (docs/LIRA.md "What L2.17 built") | `slice/lira-2-17-incidents` | PR open | Migration `20261205211700_incidents.sql`: `incident_kinds`, `incidents`, `incident_notes` (append-only; notes, corrections, close, reopen and share are new rows with actor and reason), `incident_photos` (private bucket, signed links), RLS with site scope and CR.4 area Attendance. Worker app `/m/incident` (offline through the punch queue, up to 4 compressed photos), manager `/app/incidents` list, detail, log and kinds, links from Live attendance and site pages, one high-severity email to ops managers (site, kind and time only). `loadSharedIncidentsForClient` for L2.12 (client summary only). Lira: read `incidents.summary` (no free text to the model) and card `incidents.log` (never shares). Claude defaults under the owner's delegation (4 Dec 2026) in docs/LIRA.md. **Owner decisions (4 Dec 2026):** (1) photo consent is a one-time notice the first time a worker adds a photo, recorded as a `worker_consents` row of kind `incident_photo` (version 1.0); without it `attach_incident_photo` refuses a worker's photo in the database (MLINA), text-only reports never need it, and the wording is in docs/LIRA.md marked "confirm with an adviser" (it says clients get a summary, never photos, as built: owner to confirm); (2) supervisors keep seeing every incident at their crew's sites, managers' notes hidden. Left: CI green, security review, owner merge. |
| LW.1: employment lawyer's answers, payroll law fixes (docs/PHASE_5.md "LW.1") | `slice/lw-1-payroll-law` | PR open | Migration `20261206000000_lw1_payroll_law.sql`: the one-third cap's base after same-year and (owner decision, 4 Dec 2026) earlier-year leave arrears; on a leaver's final payslip only set-offs under a signed agreement and in-window corrections are outside the cap (money review H1, net never below ₦0); set-off agreements (`worker_set_off_agreements` naming the loan's series or the property's agreed value, scans in the private `set-off-agreements` bucket recorded with the agreement in one call, voids; owner or HR, insert-only, audited, never Lira, never on one's own record) and `add_final_set_off` on final-pay drafts only (MLSX1 to MLSX8; MLSO* is self-onboarding's); a deduction added by hand states its basis, loss, damage or a fine refused (MLSX9; owner answer 2, Claude default under the owner's delegation, confirm with an adviser); NDPA hosting closed (owner, 4 Dec 2026: no issue); the 3-month window to the deducting run's pay date, rechecked on carried remainders and written off with a warning; leave in lieu ÷ annual working days (`payroll_annual_working_days`, dated, 260 by default; notice pay stays ÷ 20); minimum wage for daily (22 days) and hourly (40 hours) workers; nursing-break note on maternity; final-pay due date warning. **Employment lawyer's follow-up answers (owner, 4 Dec 2026), built here:** leave in lieu is pro rata for every leaver with no 6-month bar (gross misconduct forfeits only contractual excess); a rotation's unapproved days off show as "Wage adjustment: unworked days", reducing gross earned, outside the cap; probation and offboarding preset A confirmed; the 20th-to-19th cycle is valid when the contract states it. **Claude defaults under the owner's delegation, 4 Dec 2026:** a settlement pays a carried balance's loans and arrears before overpayments, newest overpayment first; set-off only on final-pay runs; the due date is the worker's end date; the nursing note on pending and approved maternity requests; items added before LW.1 keep ÷ 20. Money and security review fixes made 4 Dec (docs/PHASE_5.md "Review fixes"). Left: CI green, owner merge. |
| L2.18: probation dates (later feature 3; docs/LIRA.md "What L2.18 built") | `slice/lira-2-18-probation` | PR open | Migration `20261205220000_probation.sql`: `probation_policies` (dated versions of preset A or none; owner and HR write; extension always false), `worker_probations` (made by the database when a permanent or contract employee is added; moves with a corrected start date until decided), `probation_decisions` (insert-only, once, never one's own, extension always refused, ended only with the employment ended), CR.4 area rows, MLPB1 to MLPB8. Settings > Probation, People > Probation, a badge on People and the employee page's Probation section ("Decision overdue", never confirmed on its own; the s.7 written statement date). One reminder email per probation to HR (else owners and super admins) from the daily job. Lira read `probation.due` and card `probation.confirm` (owner, super admin, HR; one person); ending employment and the preset stay on screen. **Claude defaults under the owner's delegation, 4 Dec 2026** (12, in docs/LIRA.md). **Owner:** preset A confirmed by the employment lawyer (4 Dec 2026, follow-up answer 8); notice during probation waits for L2.14. Security review: no High or Medium; L1 to L4 fixed 4 Dec (open probations filtered in the database, the employment-ended event, notes for owner and HR only, `probation.due` for owner and HR). Left: CI green, owner merge. |
| L2.15: HR cards, strictly clean days and query drafts (decisions 44, 45; docs/LIRA.md "What L2.15 built") | `slice/lira-2-15-hr-cards` | PR open | Migration `20261206040000_lira_hr_cards.sql`: `private.timesheet_line_is_strictly_clean` (twin of `isStrictlyCleanLine`: no flags at all, own-phone punches inside the site, crew days never clean), `approve_clean_timesheet_lines` with `p_strict` (default off, screen unchanged; skips `changed` and `posted` days at Confirm), `lira_query_draft_facts` (owner and HR only, never one's own record). Card `timesheets.approve_clean_strict` (screen approvers, days by site, the rest counted by reason, model counts only; named in `OWNER_APPROVED_BULK`). Read `queries.draft` (owner, super admin, HR): the model writes placeholders only, a tested refused-word list and four required parts, the server fills the New query form from a 15-minute signed link shown as an Open the form button; `queries.raise` stays agent false. `leave.decide_hr` was already a card (RP.HR). **Claude defaults under the owner's delegation, 4 Dec 2026** (14, in docs/LIRA.md; risky: any change refuses the whole card, the refused word list). Combined review (4 Dec 2026, no High): M1 refused word roots and phrases (confirm with the employment lawyer), L1 post in the pin, L2 posted and Work Unit RLS tests, L3 `strict` only on the strict audit row, L4 days in a run in review still approved with a "recalculate the run" row (`lira_timesheet_review_days`); the four owner questions decided by default (docs/LIRA.md). Left: CI green, owner merge. |
| FU.1: incident and probation follow-ups (owner decisions 4 Dec 2026; docs/LIRA.md "What FU.1 built") | `slice/fu-1-followups` | PR open | Migration `20261205230000_incident_probation_followups.sql`: `incidents.about_supervisor` with the supervisor named from the reporter's record (`about_worker_id` or `about_membership_id`, reported facts, never changed); `supervisor_incident_ids` leaves out every report about a supervisor; `incidents_select`'s line-manager branch leaves out reports naming them (`private.incidents_about_me`), and a guard refuses their notes and photos on them; the worker form's "This is about my supervisor" box (resend fingerprint unchanged for reports without it). Security review re-review lows: L-A allowlisted JPEG segments and WebP chunks, JPEG cut at its end marker; L-B the active-kind checks read the kind FOR SHARE; L-C `,` and `_` join long numbers in SQL and `hasLongNumber`. Probation: a BEFORE INSERT trigger on `audit_log` hides decision notes and the ended-in-probation reason (`note_hidden`, `reason_hidden`), `endProbationSpec` no longer sends the reason, and the admin audit branch leaves out older rows that still hold the words. HR (and super admin through the hr pack) reads every incident with notes and photos (owner, 4 Dec 2026); the three defaults were accepted; production had no incidents, so no L-C text check is needed. Security review fixes (4 Dec 2026, same migration): M1 the person named never reads, notes, adds photos or is emailed unless an owner (Claude default under the owner's delegation); L1 moot (no incidents in production); L2 `about_user_id`; L3 a line manager with a crew reads no report about a supervisor; L4 audit trigger `enable always`, `probation.%`, endings tied to the decision; L5 JPEG needs a frame and a scan, DAC/DNL/DHP/EXP refused, WebP exactly one picture chunk, no animation; L6 generic refusal. Re-review fixes (4 Dec 2026, same migration): M-1 super admins and admins don't read the audit rows of an incident naming them (or its notes and photos), only owners read every row; L-1 the photo attach refuses the person named before any resend check; L-2 a crew-supervising line manager can't note or add photos to a report about a supervisor; L-3 `incidents_about_me` reads only the caller's companies. Left: CI green, owner merge. |
| L2.19: rotation patterns, apply rotations and the rotation deduction (owner decision 13; docs/LIRA.md "What L2.19 built") | `slice/lira-2-19-rotations` | PR open | Migration `20261205223000_rotations.sql`: `rotation_patterns` and `worker_rotations` (dated versions, members start from tomorrow, MLRT1 to MLRT9, RLS owner/admin/ops_manager write and HR read, CR.4 area guards, audited), `set_worker_rotation` / `stop_worker_rotation`, `rotation_plan_context` and `payroll_rotation_days`, and the run warning `rotation_days_deducted`. Default preset "5 on, 2 off"; cycles up to 84 days. `roster.apply_rotations` (one untickable row per person, each shift through `roster.assign`, certificate warnings, pins rechecked) as Roster > Rotations and a Lira pick card (weeks and a site by name only); read `roster.rotations`. Payroll: a monthly rotation worker's rotation day decided as not worked (not a holiday, leave or office day) is deducted at monthly gross × days ÷ rostered working days, shown to HR in the run with the dates (**confirm with an adviser**). Screens: Settings > Rotation patterns, Rotation on the worker page, the roster badge. 11 Claude defaults under the owner's delegation, 4 Dec 2026, in docs/LIRA.md. Review fixes (4 Dec 2026, in the same migration): each deducted day is a `rotation_day` payslip source (paid once; `save_payroll_results` redefined with one branch) and leave is refused over a day a posted run deducted (MLTA5, the review's fallback: settle with an adjustment); worked and open judged on every line that day; a rejected day is open, not absent (Claude default); `approve_payroll_run` refuses a rotation changed after the read (MLPRF); caps rechecked at Confirm; closed versions never extended; Roster area on the plan context; ended workers refused. Re-review fixes and the employment lawyer's answer (4 Dec 2026, same migration): the deduction is made only while the company's "Rotation deduction clause" (Settings > Payroll rules, owner or HR, dated, audited, `payroll_rotation_clause`) is in force on the cycle's first day, otherwise a warning only; warnings for an arrears day worked on a deducted day and for leave waiting over one (Claude default: refusal plus adjustment); `rotation_day` sources only in the run's own period on regular, final-pay and missed-worker runs; rotation reads batched by 2,000; MLPRF on a clause change. Left: CI green, owner merge. |

Accountant questions: the three credit-note items from 6.7 and the five deposit questions for FP.5 were
answered on 4 Dec 2026 (`docs/RULES_NIGERIA.md` "Accountant's answers (4 Dec 2026)"), and the follow-up answers the
same day settled the small-business VAT test (NTA 2025, built in AC.2), WHT as payment received for cash-basis VAT and
the whole-invoice WHT credit-note basis. Nothing is left to ask the accountant on billing.
