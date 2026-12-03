# Lira: the ops agent

Lira is the in-product ops agent Metalira Ops plans to ship: a manager types "add Coastline Logistics with billing email accounts@coastline.ng" or "which sites have no geofence?" and Lira answers, or prepares the change for them to confirm. The landing page already shows it as "Coming soon". Nothing in the product calls an AI model yet, needs an API key or adds a paid dependency. What every slice builds now is the groundwork that makes Lira safe and cheap to add later (docs/PHASE_2.md "Lira groundwork").

## Goal

A manager at a 50 to 500-person service company gets an answer or a ready-to-confirm change in one message, instead of finding the right screen. Lira never knows more, and never does more, than the person asking could do on the screens themselves.

## Stages

0. **Groundwork (now, every slice).** A capability registry (`src/server/capabilities/registry.ts`) names every action with its schema, roles, kind and whether the agent may ever offer it. Summary reads give compact, masked answers. Multi-row and money writes have preview functions. `audit_log.channel` records where each change came from. Each area has test questions in `fixtures/lira/<area>.md`.
1. **Read-only answers.** Lira answers questions from the registry's `read` capabilities and summary reads ("how many clients need details?"), with links to the screen that shows the full answer. No writes.
   Stage 1 is planned in docs/LIRA_STAGE_1.md (1 Dec 2026).
2. **Confirmed writes.** Lira proposes a write as a confirmation card (from the capability's preview); nothing changes until the person presses Confirm, which calls the same Server Action the screen uses. Only capabilities marked `agent: true`.

   **Owner's approved decisions for stage 2 (1 Dec 2026).** These widen what Lira may offer as cards. The registry flags are flipped in stage 2's own slices, not before; until then they stay as they are.
   1. **CSV onboarding.** The file is uploaded to Metalira's server, never sent to the model. Lira calls the same import check the People import screen uses, and the model sees only counts and errors (row numbers and the plain-English problem, no personal data). Committing the import is a confirmation card. Bank-detail changes in an import still need the second approver (rule 10). `imports.check`, `imports.apply_fix` and `imports.commit` become `agent: true` in stage 2.
   2. **Mapping and bulk people actions.** `people.save_mapping`, `people.bulk_map`, `people.bulk_set_line_manager` and `people.bulk_set_department`, each confirmed from its preview.
   3. **Roster.** `roster.copy_last_week` and `roster.publish`, with the preview showing who is notified by inbox and email.
   4. **Invoice drafts and refresh from unbilled work** (Phase 6). Lira may draft an invoice and refresh a draft from unbilled work, each as a card. Posting, sending, credit notes and statement imports stay off (`agent: false`).

   **Owner's further decisions for stage 2 (2 Dec 2026).** As above, no registry flag changes until stage 2's own slices.
   5. **Worker onboarding invites.** Lira may invite workers to the worker app as confirmation cards, for the Guard, Cleaner and Supervisor roles only. Never manager roles: inviting, removing or re-roling managers stays with people (see "Safety rules").
   6. **Payroll: prepare and submit for approval.** Lira may **prepare** a pay run and **submit it for approval**, each as a confirmation card, for HR (the role that prepares runs in this app). Approval, the bank file and release stay on the payroll screens. Lira only tells approvers that a run is waiting and links to it; it never approves, builds the bank file or releases.

   **Owner's approved decisions 7 to 42 (2 Dec 2026).** The numbers are the owner's and are kept so they can be referred to; the gaps (12, 13, 19 and so on) are ideas not approved now (listed below). Reads give counts and links; personal data stays masked as in stage 1. Writes are confirmation cards as for 1 to 6. No registry flag changes until stage 2's own slices.

   *Every manager: the daily picture*
   7. **Daily "what needs me" brief.** One new composite read for the person asking. Each section appears only if the person's role can already read the capability behind it and its part of the app is on (team, attendance, roster, timesheets, leave, payroll, unbilled, invoices, collections, settings). Counts and links only, no lists of names.
   8. **Approvals waiting for me.** Counts and links for what waits on this person: timesheet days, leave (step 1 or HR), a submitted pay run, bank-detail changes, the company bank account, staff ID corrections, owner changes. Lira never approves any of them.
   9. **Where is cash stuck.** One read in money order: work not yet billed, then draft invoices, then posted invoices not paid by age, then suggested payment matches waiting. Totals come from the existing tested reads.
   10. **Setup and first-invoice readiness.** Yes or no for: company TIN, company bank account in force, a billing contact per client, VAT status, the accountant's confirmation. Each with a link to fix it. Says only whether a bank account is set, never its number.
   11. **Client, site and contact setup in chat.** Uses the capabilities that are already `agent: true` (`clients.create`, `clients.quick_add`, `clients.update`, `contacts.add`, `sites.create`). One card each.

   *Payroll (HR, owner, Finance)*
   14. **Payroll readiness.** Counts for the coming run: timesheet days still pending; workers missing bank details, pay rate, RSA PIN, TIN or line manager; joiners and leavers in the period; anomalies not acknowledged.
   15. **Minimum-wage check.** Compares pay with the minimum-wage floor in the dated payroll rule set (`minimum_wage_monthly_kobo`, entered by the owner as a new version with a source note). Today that is ₦70,000 a month (National Minimum Wage (Amendment) Act 2024, docs/RULES_NIGERIA.md answer 10). Never hard-coded in Lira or the prompt.
   16. **Payroll integrity check (ghost workers).** Counts worked out on the server, framed as "items to check", never as accusations: paid in the run with zero approved days; one bank account shared by more than one worker; never signed in to the worker app; no line manager. Account numbers are compared on the server only; the model sees counts.
   17. **Statutory remittance calendar.** From `payroll.remittances_summary` (already `agent: true`). Recording a payment stays on the Remittances screen.
   18. **Chase workers who haven't joined.** `onboarding.resend` and `people.bulk_invites` as cards with their previews. Guard, Cleaner and Supervisor only (as decision 5).

   *Invoicing and collections (owner, Finance)*
   20. **Invoice readiness.** Per client: what stops a draft (no billing contact, no rate for a line, no VAT treatment, flagged timesheets held out). Links to fix each.
   21. **Discard a draft invoice.** A card from `invoices.discard_draft`'s preview. Drafts only (a draft has no number), reason required.
   22. **Collections call list.** Clients ordered by what they owe and how late, with links. Lira never contacts clients, and no contact details are sent to the model.
   23. **Payroll variance explainer.** Why this run differs from last month (headcount, days, overtime, adjustments, rule changes). Every number comes from the payroll engine's tested functions; Lira explains, it never adds up.
   25. **Matching queue nudge.** "6 payments wait in the suggested queue", with the link. Lira never confirms a match.

   *Rosters and coverage (owner, admin, ops manager)*
   27. **Coverage against contract.** Posts and shifts the contracts require against shifts covered, by site and day.
   28. **Fill tomorrow's gaps.** A new bulk capability with a preview built over `roster.suggestions` and `roster.assign`: one card lists each open shift with the suggested person; rows can be unticked; Confirm assigns the ticked rows only, each through the same checks as `roster.assign`.
   29. **Sick-call replacement.** "Bisi is sick tomorrow": a card to take her off the shift (`roster.remove_assignment`, reason "sick"), then a card to assign the top suggestion (`roster.assign`). One card per write.

   *Line managers*
   33. **My team today.** Who is on, late, absent or on leave, from `team.board_summary`, `team.summary` and `attendance.today_summary`.
   34. **No-show nudge.** A card that sends the worker a fixed message by inbox and email ("You were due at {site} at {time}. Clock in or tell your line manager."). At most one per shift, enforced in the database. Audited as `lira`. No free text from the model.
   35. **Shift changes for my team.** `team.assign_shift` and `team.remove_shift` as cards, once each has a one-row preview.
   36. **Leave step 1.** `leave.decide_line_manager`, one request per card. The HR final decision stays on the screen. Nobody decides their own leave (the database already refuses it, MLLQ6).

   *Services companies and freelancers (docs/FREELANCER_PACK.md)*
   37. **Who owes me.** From `ageing.summary` and `invoices.summary`.
   38. **Draft a payment reminder the person sends themselves.** Lira drafts polite wording with the invoice number, amount and due date. The bank details are filled in by the server when the person presses Copy (or opens a `wa.me` link), never by the model. Lira never sends it. No late-fee wording. (CLAUDE.md rule 8 is about what Metalira sends; here the person sends from their own phone. The owner approved this on that reading.)
   40. **What came in this month.** Payments received and matched, from `payments.summary` and `statements.summary`.
   42. **"I hired someone".** A `company.set_modules` card (already `agent: true`, with its preview) that turns People, and Payroll if asked, on.

   *Supporting work*
   - Build Lira's tool list from the company's enabled modules and business type, so a services company with Shifts off never sees roster tools (fewer tokens, fewer wrong answers). Today every read is listed and a switched-off one is refused when called.
   - Flip `payroll.inputs` to `agent: true` (its note says Lira does nothing in Payroll; decisions 6 and 14 replace that).
   - Mixed-sector fixtures in `fixtures/lira/`: a hospital with nurses on shifts, a retailer with outlets, a delivery firm with riders, a construction firm with crews, and a freelancer.

   **Not approved now** (later, or stage 3): 12 contracts ending soon; 13 client health card; 19 bulk offboarding; 24 overtime leak; 26 WHT tracking; 30 patrol compliance; 31 client service report; 32 unlogged visits; 39 log a finished job; 41 accountant pack; optional 43 contract go-live and headcount changes; 44 approve clean timesheet days; 45 drafting a query; 46 HR final leave decision; 47 rate uplift. **Later modules:** credential expiry, incident log, probation dates, rotation patterns, worker-facing Lira. **Phase 7:** Lira must include business analysis (margins, trends, which clients and sites make or lose money), built on the Revenue Layer.
3. **Routines.** Lira suggests recurring checks ("every Monday, list sites with open posts") and drafts end-of-week summaries. Still one confirmation per write.

## Stage 2 plan: slices and waves (proposed 2 Dec 2026)

One pull request per slice. A slice that depends on another starts from that slice's PR branch, not from `main`. Every slice adds its rows to `fixtures/lira/` and recorded replays (no live model calls in CI).

### How a card works (built in L2.2)
- The model gets one `propose__<capability>` tool per write it may offer. Calling it runs the capability's own `preview` with the person's own client, after the same role, module and schema checks as reads (`src/server/lira/tools.ts`). The model sees the preview's summary; the panel shows the card.
- The card is stored on the server, not in the browser: `private.lira_cards` holds the capability name and the exact input, bound to the person and company (migration `20261202120000_lira_cards.sql`). The browser gets only an opaque card token, so it can't change what is confirmed.
- Confirm (`confirmLiraCardAction`, the card's Confirm button) takes the card once and calls the same `mutate()` spec the screen uses (`src/server/identity/mutate.ts`), as the person, under their own row-level security. The model has no confirm tool. Its audit rows are labelled `lira` by the card's arm token (below).
- A capability is offered only if `agent: true`, of kind `write` (never `money`), the person's role is in `roles`, its module is on, it has a `preview` and a card config in `src/server/lira/cards.ts`.

#### Card token and arm token

A card has two secrets. Both are 32 random bytes from the server (`randomBytes`, base64url); the database keeps only their SHA-256, never the secrets.

| | Card token | Arm token |
| --- | --- | --- |
| What it is | `<card id>.<secret>`, sent to the panel with the card | A second secret made on the app server at the Confirm click |
| Who holds it | The person's browser, until they press Confirm or Cancel | The app server only, for the length of one Confirm. Never sent to the browser or the model, never logged |
| What it does | Lets this person confirm this card once | Labels the audit rows of the confirmed change `lira` |
| Lifetime | 10 minutes from the propose call (`expires_at`), set by the database | At most 5 minutes from the Confirm click (`armed_until`), and ended at once when the change finishes (`lira_card_finish` clears it) |
| Single use | `lira_card_take` locks the row and sets `confirmed_at`; a second Confirm is refused ("already used") | One per card; a new one is made for each Confirm. Unique in the table |
| Bound to | The card's person and company: `lira_card_take` refuses another user, another company, a wrong secret, an expired or used card, a non-manager and a company with Lira off, with the same "not found" for every mismatch | The card's company (the audit row's `organisation_id` must match) and, for a signed-in request, the card's person (`auth.uid()`) |

How a confirmed change is labelled: `confirmCard` makes the arm token, `lira_card_take` stores its hash, and the change runs inside `runWithLiraCard` (`src/lib/lira-card-scope.ts`). While it runs, every Supabase client the server makes (the person's own, and the secret-key one that invoice drafts use) sends the arm token in the `x-metalira-lira-card` header. The audit trigger (`private.audit_log_set_channel`) labels a row `lira` only when that header's hash names a card armed now, for the same company and person. A browser can't send a valid arm token, so a signed-in user can't label their own Data API calls `lira`; and `lira` is still never accepted from the `x-metalira-channel` header or the transaction setting. As before, the channel is a label only and never decides a permission.

Before the stored input runs, the server checks again: the capability is still a card capability, the person's role is still in its `roles`, and the input hashes to the `input_sha256` stored with the card. The input then goes through the capability's own Zod schema inside `mutate()`. A change that is refused or fails disarms the card at once; the card can't be confirmed again, and the person asks Lira for a fresh one.

**What the card shows is what Confirm writes** (security and money reviews of L2.2):
- Each card lists the input fields the model may set (`fields` in `src/server/lira/cards.ts`). A field the preview doesn't show gets its own row on the card (a new client's payment terms or TIN, a contact's phone). A card with any other field set is refused. A unit test checks that every field left to the preview really appears on the card, with a sample per card.
- **Which client.** Cards for a contact, a site or a client change start with a "Client" row read on the server (the contact card also names it in its sentence). Client names are unique per company ignoring case, but when another client's name looks alike once case, spaces and punctuation are dropped, the row adds the client's TIN, else its state, else the first part of its billing address. A refresh-draft card starts with the draft's client, period and "Draft, no number yet".
- **Hidden characters.** A card whose sentence or rows hold Unicode format characters (text-direction overrides, zero-width marks) is refused, so a value can't read differently from what runs. The model's input never keeps `__proto__`, `constructor` or `prototype` keys, and the field and refusal lists are checked as own keys only.
- Nothing on a card is shortened. A value too long to show in full, or more rows than a card holds, refuses the card ("make that change on the screen"). The one exception is invoice drafts: their totals cover every draft, so a long list ends with "And N more invoices".
- Lira never bills a running period early. "Bill to today" needs the person's own reason, given on the Unbilled screen, so a draft card with `billToToday` or a reason is refused.
- **Pins.** Some cards store a hash of what their change depends on, worked out when the card is made, and Confirm works it out again as the person. Draft invoices pin every draft's priced inputs. Refresh-draft pins the draft's stored inputs hash (the model can't send one) and the re-priced inputs. Client changes pin the client's details. Contact cards pin the client's current primary contact for that role, which a new primary replaces.
- **One plan.** For invoice drafts and refresh-draft, one priced plan gives the card's figures and its pin. At Confirm the plan is made again as the person; if its pin matches, that same plan is written (`writeDrafts`, `writeRefresh`), so the figures shown, pinned and written are one set. If anything moved, Confirm refuses ("The figures changed. Ask Lira again."), and a posted or discarded invoice is refused when the card is made and at Confirm.
- Invoice drafts run the screen's own action, which writes drafts with the secret key inside the database functions the Unbilled screen uses. The card adds no secret-key path of its own; the arm token labels those rows `lira`.

**Card bookkeeping is not in the audit log** (accepted). Issuing, taking and finishing a card change only `private.lira_cards`, which is kept one day (a daily job, `purge-lira-cards`, and each new card for the company delete older cards). The change a confirmed card makes is audited as usual, with channel `lira` and the person as the actor.

**Card replays.** A recording in `fixtures/lira/recordings` may carry `previews` (what each card capability's preview returned) and `rows` (the one row a card's prepare step reads, by table). The replay (`src/server/lira/eval/replay.ts`) gives the model the real `propose__` tools for the role and runs the real card path with those in place of the database; a recorded step names a propose tool by its tool name (`propose__clients__quick_add`). A "Card for `x`" fixture row passes only if Lira proposes `x` when the role may confirm it, and otherwise says it can't, with no card.

The card functions (`lira_card_issue`, `lira_card_take`, `lira_card_finish`) are granted to the secret key only and called only through `src/server/supabase/lira-cards.ts`, which touches no other table. Cards older than a day are deleted when the company's next card is issued.

### Slices

| Slice | What | Decisions | Uses (capabilities, files) | New | Reviews |
| --- | --- | --- | --- | --- | --- |
| **L2.1** Tool list by company, existing reads, fixtures | Filter tools by enabled modules and business type at build time; flip `payroll.inputs`; links and fixtures for answers from reads that exist | 17, 25, 33, 37, 40, supporting work | `liraCapabilities()` and `createLiraToolbox()` in `src/server/lira/tools.ts`; `moduleForHref` in `src/lib/nav`; `Modules` and business type in `src/lib/modules.ts`; `src/server/lira/links.ts`; reads `payroll.remittances_summary`, `payments.summary`, `statements.summary`, `team.board_summary`, `team.summary`, `attendance.today_summary`, `ageing.summary`, `invoices.summary`, `payroll.inputs` | No tables. Five mixed-sector fixture companies in `src/server/lira/eval/` | security-reviewer (tool exposure) |
| **L2.2** Confirmation cards | The card path above, the panel's card UI, `lira` audit channel; first cards are writes already `agent: true` with previews or one row | 4, 11, 42 | `invoices.draft_from_unbilled`, `invoices.refresh_draft` (previews in `src/server/business/invoicing/invoice-actions.ts`); `clients.create`, `clients.quick_add`, `contacts.add` (`src/server/capabilities/previews.ts`); `clients.update`, `sites.create`; `company.set_modules` (`company-previews.ts`); `src/server/lira/actions.ts`, `ask.ts`, `prompt.ts` | Server-only function to set the `lira` channel; card signing | security-reviewer, money-reviewer (invoice drafts) |
| **L2.3** Composite reads | The brief, approvals waiting, cash stuck, readiness, invoice readiness, call list, coverage | 7, 8, 9, 10, 20, 22, 27 | Built from existing loaders behind `team.summary`, `attendance.today_summary`, `roster.summary`, `required_shifts.summary`, `headcount.summary`, `timesheets.summary`, `leave.requests`, `payroll.run_summary`, `unbilled.summary`, `invoices.summary`, `ageing.summary`, `payments.summary`, `billing.settings_summary`, `clients.summary` | New reads `lira.brief`, `lira.approvals_waiting`, `billing.cash_pipeline`, `billing.readiness`, `invoices.readiness`, `collections.call_list`, `coverage.vs_contract`. Each section checks the role of the read it reuses | security-reviewer (one read across areas), money-reviewer (totals reused, never re-added) |
| **L2.4** Payroll checks (built 3 Dec 2026, PR open; see "What L2.4 built") | Payroll readiness, minimum wage, integrity, variance | 14, 15, 16, 23 | `payroll.inputs`, `payroll.run_summary`, `payroll.payslip_explain`, `payroll.rules_summary`; rule set `minimum_wage_monthly_kobo` (migration `20261122230000_payroll_adviser_engine.sql`); `src/lib/payroll/gross-to-net.ts`, `anomaly-text.ts` | Reads `payroll.readiness`, `payroll.minimum_wage_check`, `payroll.integrity_checks`, `payroll.run_variance`. A source note on rule set versions if missing. The shared-account count needs a server-side comparison of encrypted account numbers (a keyed hash column or decrypt in `src/server/`) | money-reviewer, security-reviewer (account comparison) |
| **L2.5** Writes 1 to 3 | CSV onboarding, mapping and bulk people actions, roster copy and publish | 1, 2, 3 | `imports.check`, `imports.apply_fix`, `imports.commit` (`src/server/people/imports/actions.ts`); `people.save_mapping`, `people.bulk_map`, `people.bulk_set_line_manager`, `people.bulk_set_department` (`people-bulk-previews.ts`); `roster.copy_last_week`, `roster.publish` (`roster-previews.ts`) | Previews for `imports.commit` and `people.save_mapping` (they have none); an upload-to-server step that never sends the file to the model | security-reviewer (file, personal data), money-reviewer (import commit touches pay) |
| **L2.6** Writes 5, 6 and 18 | Worker invites, chase invites, payroll prepare and submit | 5, 6, 18 | `onboarding.invite`, `onboarding.resend` (`onboarding-previews.ts`); `people.bulk_invites` (`list-bulk-previews.ts`); `payroll.create_run`, `payroll.submit_run` (`payroll-previews.ts`) | Role filter (Guard, Cleaner, Supervisor) inside the card path; replace `NO_PAYROLL` notes on those two only | money-reviewer, security-reviewer |
| **L2.7** New ops writes | Fill tomorrow's gaps, sick call, line-manager shift changes, leave step 1 | 28, 29, 35, 36 | `roster.suggestions`, `roster.assign`, `roster.remove_assignment` (`src/server/workforce/roster-actions.ts`); `team.assign_shift`, `team.remove_shift` (`src/server/people/team-actions.ts`); `leave.decide_line_manager` (`src/server/people/leave-request-actions.ts`) | Capability `roster.fill_gaps` (write, many, with preview and untickable rows); one-row previews for `team.assign_shift`, `team.remove_shift`, `leave.decide_line_manager` | security-reviewer |
| **L2.8** New money and message writes | Discard a draft, no-show nudge, payment reminder text | 21, 34, 38 | `invoices.discard_draft` (has `discardDraftPreview` and a reason); inbox and Resend (`src/server/` notifications); company bank account through `org_bank_account_as_of` | Capability `team.nudge_no_show` with a table or unique index for one nudge per shift; capability `invoices.reminder_text` (the model drafts wording; the server adds the bank details only at Copy, for roles that may see the full account) | money-reviewer, security-reviewer (outbound email, bank number) |
| **L2.9** Stage 2 review and sign-off | Whole-stage security and money review, fixes, fixtures pass with the live model | all | everything above | | both |

### Waves
- **Wave 1:** L2.1 and L2.2, in parallel.
- **Wave 2:** L2.3 and L2.4 (from L2.1), L2.5 and L2.6 (from L2.2), in parallel.
- **Wave 3:** L2.7 and L2.8 (from L2.2, with L2.3 merged in for 28's coverage read).
- **Wave 4:** L2.9.

Merge approval for Lira work is standing (owner, 2 Dec 2026); the reviews still run before each merge.

### What L2.1 built
- **Tool list per company.** `liraCapabilitiesFor(company)` in `src/server/lira/tools.ts` lists only the reads the company is offered; `createLiraToolbox()` builds from it and `runLiraRead()` refuses the same reads again if called (`liraToolAvailability`). A read is left out when its screen's part is off (`moduleForHref`), when its subject's part is off although its screen has no switch (`READ_MODULE`: leave types and holidays need People, payroll payout debits need Payroll), or when it is a clock-in, post or headcount read (`SITE_STAFF_READS`) and the company is a services company without Shifts. Role is not filtered at build time, so Lira can still say which roles can see a read (stage 1 decision 10). The prompt names the parts switched off. A company row with no valid business type is treated as `services` (fewer tools).
- **`payroll.inputs` is `agent: true`** (counts only, owner, HR and Finance), linked to Payroll. In a small company a count of 1 (one worker with no pay rate) can point to a person; that is fine here because only roles that can open the payroll screens see it, but a later read for wider roles must not copy the pattern.
- **Every `agent: true` read has a `LIRA_LINKS` entry**, enforced by `tests/unit/lira/tools.test.ts`.
- **Five fixture companies** in `src/server/lira/eval/companies.ts` (hospital, retailer, delivery riders, construction crews, freelancer), with read results typed against the real loaders, and their questions in `fixtures/lira/sector-*.md`, every row with a recorded replay.
- **Gap:** decision 40 asks "what came in this month", but `payments.summary` and `statements.summary` have no by-month split; Lira gives the totals and points to Collections for dates. A month filter can come with L2.3's cash read.

### What L2.4 built (3 Dec 2026, PR open, not merged)
- **Four counts-only reads** for owner, HR and Finance (`PAYROLL_READERS`), `agent: true`, linked in `LIRA_LINKS` (Payroll, or Payroll rules for the minimum wage) and so offered only with Payroll on. Loaders in `src/server/payroll/checks.ts`, pure counting in `src/lib/payroll/checks.ts`. Each takes an optional `period` (any day of the pay period; default today, or the latest regular run).
  - `payroll.readiness` (14): timesheet days pending; workers missing bank details, a pay rate, an RSA PIN, a TIN or a line manager; joiners and leavers; and, once the period's run exists, its blocking anomalies and warnings not acknowledged. The pay date is the run's when the period has a regular run that isn't reversed or discarded, else the period's default (`payDateFrom`). From `payroll_inputs` (the engine's own input read) and the workers table (whether bank details are on file, by the last 4 digits' presence; no number read).
  - `payroll.minimum_wage_check` (15): monthly workers whose full contracted monthly amount (`payHeadline`, basic plus allowances, used only for the comparison) on the version in force at the period end is below `minimum_wage_monthly_kobo`. The rule set is the run's own (`rule_set_id`, with the run's pay date) when the period has a regular run that isn't reversed or discarded, else the version in force on the period's default pay date. Daily and hourly workers are counted as not compared. Returns the floor, the rule set version, whether it is a saved version or the app's starting template (`saved`), whether the adviser confirmed it, and its source note (`sourceNoteMissing` when the version has none, so Lira says a new version with a note can be added). The floor is never in Lira or the prompt. The basis is product reading 16 in docs/RULES_NIGERIA.md, pending the employment lawyer; the result carries `basisStatus` so Lira says so with every answer.
  - `payroll.integrity_checks` (16): for the run's workers paid more than ₦0, counts paid with no approved day (null when the company records no timesheet days), sharing one bank account, never signed in to the worker app, and with no line manager. A paid worker RLS doesn't return counts as having no bank details and no line manager, as readiness does. Framed in the result as "items to check, not findings".
  - `payroll.run_variance` (23): the run against the last posted regular run: headcount (joined, left), approved days, worked and overtime minutes, no-shows, leave and holidays (`summarisePayInputs`), adjustment counts, the run's first-pay, final-pay and net-change warnings, rule set names and changed figures (`diffRuleSets`), and the engine's saved run totals before and after with `percentChange` (gross, PAYE, employee pension, NHF as `housingFund`, other deductions, net, employer pension, NSITF, ITF, employer cost). A run not yet worked out gives `totals: null` with a reason, not a 100% drop. No kobo is added or subtracted outside the engine; the result tells the model to quote, not work out differences, and to say a run needs working out again before quoting totals when `needsRecalculation` is true.
- **Shared accounts, compared on the server.** The read selects the paid workers' `workers.bank_account_enc` with the member's own client, decrypts each in memory in `src/server/payroll/checks.ts` with the existing personal-data key, compares with the engine's `sharedGroups` inside one private function that returns counts only, and drops the numbers. Under RLS the ciphertext column is selectable by owner, admin, HR, Finance and ops manager (`workers_select`), not by line managers; the tool itself is offered only to owner, HR and Finance, who may already reveal a bank account in full. This PR doesn't change those grants. Any failure other than a missing key or a value that won't decrypt gives one fixed message, "Bank details could not be checked", with no cause. No new secret, no new column, no secret key. Only counts leave the server. A number that fails its integrity check is counted as unreadable; a missing key returns `sharedAccounts: null`.
- **One SQL function**, `public.lira_run_sign_in_counts(org, run)` (migration `20261204110000_lira_payroll_checks.sql`): worker sign-ins (`worker_credentials`) are owner, admin and HR only, so Finance would otherwise see every worker as never signed in. Owner, HR and Finance; counts only; RLS tests in `tests/rls/lira-payroll-checks.test.ts`.
- **Fixtures:** `fixtures/lira/payroll-checks.md` (10 rows) with recorded replays; typed results on the hospital fixture company.
- **Defaults, pending the owner's answer** (three questions from the money and security reviews, 3 Dec 2026; not yet decided by the owner):
  1. Keep the minimum-wage check as built, with the caveat that its basis is a product reading pending an employment lawyer (`basisStatus`).
  2. No audit row for these reads (they change nothing, like the other Lira reads).
  3. Small counts (for example "1 worker has no line manager") are accepted for payroll roles, who can see the named worker on the payroll screens anyway.

### Stage 2 done when
- A services company with only invoicing on sees no roster, people or payroll tools.
- Every approved decision above has fixture rows, and the recorded replays pass in CI.
- No write runs without a click, every confirmed change is audited `lira`, and Lira can't confirm a card the browser altered.
- The model never receives a bank account number, contact detail, NIN, BVN or RSA PIN.

## Safety rules

- **Runs as the signed-in user.** Every tool call uses the user's own Supabase client, so RLS, column grants and the role checks in `mutate()` apply exactly as on the screens. Lira never uses the secret key.
- **Reads are instant;** they change nothing.
- **Every write is a confirmation card** showing the preview. No write runs without the person's click, and each card confirms one capability.
- **Never the second approver.** Lira never decides a two-person request (bank details, staff ID corrections, owner changes, the company bank account). Those capabilities are `agent: false` in the registry.
- **Never releases payroll or moves money.** Payroll release, payment files and anything of kind `money` stay with people.
- **Money maths only in tested code.** Lira never adds up kobo itself; totals come from the same tested functions the screens use.
- **Masked personal data only.** NIN, BVN, bank account numbers and RSA PINs are shown masked; Lira cannot reveal them (reveal capabilities are `agent: false`) and never takes them as input.
- **Opt-in per company.** An owner turns Lira on in Settings; it is off by default.
- **Audited as `lira`.** Every change Lira confirms writes its audit rows with `channel = 'lira'` (set by the database from the confirmed card's arm token, which a browser never holds; see "Card token and arm token").
- **No sign-in, password or access changes.** Inviting, removing or re-roling managers stays with people.

## Audit channel

`audit_log.channel` says which door a change came through: `web` (the manager app, the default), `worker_app`, `import` (committing a people import), `system` (scheduled jobs, the secret key, the database itself) and later `lira`. A `BEFORE INSERT` trigger on `audit_log` (`private.audit_log_set_channel`) sets it on every row, whatever the insert supplied: from a transaction-local setting `metalira.audit_channel` that SQL functions may set, else from the `x-metalira-channel` header the app's server clients send (`src/lib/audit-channel.ts`; only `web`, `worker_app` and `import` are accepted from a header), else `system` when there is no request or the caller is the secret key, else `web`. A signed-in user calling the Data API directly can label their own change `worker_app` or `import`, but never `system` or `lira`, and the actor on the row is always theirs: the channel is a label for reading the log, not a permission. **Rule: `audit_log.channel` is a label only. It must never decide a permission, a rate limit, billing or an alert**, because the `worker_app` and `import` labels come from a header a signed-in user could also send on their own Data API calls (the worker app and the import write with the user's own client, so the header can't be limited to the secret key). Since slice L2.2, `lira` is set only from the arm token of a confirmed card that is armed now ("Card token and arm token" above); it is never taken from the header `x-metalira-channel` or from the `metalira.audit_channel` setting.

## Provider-neutral plan

- One interface for "a model that can call tools", behind `src/server/lira/` when stage 1 starts, so the provider can change without touching tools or screens.
- Start with an open-weight model through a pay-as-you-go host. Avoid free tiers that train on the data sent to them: customer data never trains anyone's model.
- Move to a stronger model when the test questions in `fixtures/lira/` show the open model getting them wrong.
- The test questions are the acceptance suite: each stage ships when its model answers them as expected, run in CI against recorded tool results (no live model calls in CI).

## Cost notes (rough, November 2026)

- A premium model for a 500-staff company with a few managers using it daily: roughly $50–150 a month. Open models through a pay-as-you-go host: a small fraction of that.
- Keep prompts short: summary reads and masked fields keep each call small.
- Vercel Pro is needed before any paid pilot (Hobby is non-commercial), as for the product itself (BUILD_PLAN "Running costs").
- The owner has no API budget yet: nothing is built that needs one until that changes.
