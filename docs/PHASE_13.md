# Phase 13: answer first, then the detail

Approved by the owner, 21 Dec 2026 ("Yes to all, build and merge"), with the recommended answer to each decision below. It comes from a
review of every main screen as a first-time user meets it, compared with SeamlessHR and other Nigerian apps, Zoho, Rippling, BambooHR,
HiBob, Deel, Xero, QuickBooks and FreshBooks. Vendor findings came from search extracts (vendor pages were blocked) and our screens were
reviewed from the code, so each "this blocks someone" finding is tried on a test company as its fix is built.

**The idea:** payroll, money and people screens work the way Home's "Needs you today" does: what needs doing, whose turn it is, one button,
then the detail.

## Rules for every slice

- No capability is removed. Detail moves behind a tab, "More" or "Show full breakdown", and stays reachable by direct link.
- The two-person rule and every approval, release and bank-detail check stay exactly as they are. Screens explain them earlier.
- A figure a role can't see reads "Not shown", never ₦0.
- What works stays: sign-up questions, "Needs you today", the seven-item menu, the clients-to-money chain, payslip explanations, margin
  drill-down and the worker app's one Clock in button.

## Slices

### 13.1 Checklists that finish the job (small)

- **Payroll checklist** covers the whole path to release. Today an owner plus one HR person is ticked as ready, but HR can't make the bank
  file, and neither whoever prepared the run nor whoever made the file can release it, so nobody can finish. The tick must come from the same
  rules as the database: some person can prepare, someone else can approve, and a file maker and a different releaser exist who satisfy
  `payroll_run_touchers` and the bank-file rules (unconfirmed HR or Finance, roles hiding Payroll and custom roles included). When it isn't met, say what
  to add: "Add a Finance person or a second owner". Owner plus Finance works when one prepares and makes the file and the other approves
  and releases.
- **Setup checklist** names the missing steps between the first site and the rota ("Say who you need and what you charge", linked to the
  exact unfinished part of the contract) and before the first clock-in ("Get workers onto the app", with the number not invited).
- **Payroll problems** link to the person and the section that fixes them, and show the last safe day to approve bank details (second
  person, then 72 hours, before the file is made).

**Done when:** a database test shows the checklist's answer equals what the release functions allow for each team in the table: one owner; owner and
HR; two owners; owner and Finance; owner, HR and Finance; owner and unconfirmed Finance. **Reviews:** security and money.

**What 13.1 built** (branch `slice/13-1-checklists`, on top of 12.0; one read-only migration from the reviews, and no approval, release, bank-file or
bank-detail rule changed: every screen explains earlier, the database still decides).

- **One check for "can this team release a run?"**: `payrollTeam` in `src/lib/setup/readiness.ts`. It seats real members in the four parts of
  a run (prepare, approve, make the bank file, release) by the database's rules, so nobody who prepared a run approves or releases it and nobody
  who made its file releases it (who has touched workers' tax records is known only for a saved run: "Review fixes", M1); unconfirmed Finance may make the file but not approve or release; a role that hides Payroll takes no part.
  The payroll checklist, Home, Lira's `setup.progress`, the Pay staff page and the run's Submit step all use it. When it can't be done they
  say what to do: "Add a Finance person or a second owner", "Confirm your Finance person" or "Show Payroll to your Finance person" (HR, who
  can't open Team, sees "Ask an owner to…"). When it can, they say who does what.
- **Proof**: `tests/rls/payroll-team.test.ts` tries every member of each team in every seat through the real functions (create, save,
  acknowledge, submit, approve, make and download the file, release) and compares that with the check as each member reads it (all twelve pass, 22 Dec 2026).

  | Team | A run can be released | How |
  | --- | --- | --- |
  | One owner | No | Add a Finance person or a second owner |
  | Owner and HR | No | Add a Finance person or a second owner |
  | Two owners | Yes | One prepares and makes the file; the other approves and releases |
  | Owner and Finance | Yes | The owner prepares and makes the file; Finance approves and releases |
  | Owner, HR and Finance | Yes | HR prepares; the owner and Finance share the rest |
  | Owner and unconfirmed Finance | No | An owner confirms the Finance person |
  | Owner, HR and unconfirmed Finance (extra) | Yes | HR prepares, Finance makes the file, the owner approves and releases |
  | Owner and a Finance role hiding Payroll (extra) | No | Show Payroll to that role |
  | Owner and super admin (review) | Yes | As two owners |
  | Owner and a custom role holding HR and Finance (review) | Yes | As two owners |
  | Owner and Finance whose own pay is in the run (review) | Yes | Finance ticks "This run includes my own pay" to approve and to release |
  | Two owners, a relief declared by one and verified by the other (review) | No, once the run is saved | Add a Finance person |

- **Setup checklist**: "Say who you need and what you charge" (between people and the roster) opens the first unfinished part of the draft contract,
  from the activate page's own checks; "Get workers onto the app" (before the first clock-in) gives the number not invited. With Clients and
  billing off the first reads "Say who you need", opens the office's posts and never mentions a contract, client or charge.
- **Payroll problems**: each person missing a pay rate, bank details or an RSA PIN is a link to that section of their page (the first three, then
  "and N more"), and each problem on a run has its link too, for those who can open People. Lira still gets names and plain screens only.
- **Last safe day for bank details** (`src/lib/payroll/bank-cutoff.ts`): on the checklist, the run's problems and People > Approvals, from the
  72-hour hold every worker's change has. Once it has passed, it says so, and whether today's approval can still make pay day.

Claude defaults under the owner's delegation (21 Dec 2026):

1. The last safe day is 4 calendar days before the bank file is made (pay day, or the last working day before it: "Review fixes", M2), so details
   approved at any hour of it are in force before that day begins. The 7-day hold is
   only for the company's own account, so it is never used for a worker.
2. "Get workers onto the app" counts active people with no PIN and no unused invite in date (an expired invite counts as not invited). It is done
   when nobody is left, or at the first clock-in.
3. "Say who you need" is done once the company has an open post or has ever published a roster, so closing posts later never brings it back.
4. A contract's unfinished parts are named in this order: headcount, rates, then site, billing contact and dates.
5. The team message names nobody, and never says which member is unconfirmed or whose role hides Payroll.
6. The team notice on Pay staff and Submit shows only while a run can't be finished; if the check can't be read it shows nothing and blocks nothing.
7. Submitting works as before. While the team can't finish, most runs can still be submitted and wait until a person is added; the database already
   refuses the submit (MLAR2) when nobody else could approve because a role hides Payroll, such as an owner and a Finance role hiding it.

How to check on the preview: a company with one owner and one HR person shows the approver step open on Home and the notice on Pay staff; adding a
Finance person ticks it. Own security and money check (21 Dec 2026): no new write, table, function or secret-key read; reads run under the viewer's own row-level
security; names, person links and record ids only where People already opens, and never to Lira; no amount or account number added.

**Review fixes** (22 Dec 2026; money review: no High, 4 Medium, 4 Low; security review: 4 Low; all fixed):

- **M1.** The database also counts anyone who, for a worker in the run and its tax year, recorded an opening balance, declared, checked or verified a
  relief, set the declared rent or the NHF number on file (`private.payroll_run_touchers`), so two owners can both be ruled out. Migration
  `20261228100000_payroll_run_finishable.sql` adds the read `payroll_run_finishable(company, run)`: `yes`, `no_approver` or `no_releaser`, null when
  nothing is left to decide; payroll readers of the company with Payroll shown only, and never who touched what. The test inside
  `private.runs_without_approver` moved to `private.payroll_run_finisher_left`, which both call; the MLCU5 guards answer as before. A run's
  Submit step says "Everyone who could approve this run has changed it or its workers' tax records. Add a Finance person." Advisory: nothing
  newly blocked. Before a run is saved, Home and Pay staff add a note when everyone who could release is an owner, super admin or HR holder: the
  person who approves must keep off rent, reliefs, opening balances and NHF numbers this year. Links to fix tax records show only to people who prepare payroll (and only on a draft: L1 below).
- **M2.** The last safe day holds only if the bank file is made on pay day, and the sentences now say so. A pay day on a Saturday, a Sunday or a
  company holiday counts from the last working day before it. Display only: the pay date never moves.
- **M3.** Home and Approvals use the coming period's own regular run and its pay date (`src/server/payroll/next-pay-day.ts`), move on once it is
  released, and keep the company's default for someone who can't read runs.
- **M4 (security L1).** `loadPayrollMembers` asks only for payroll's packs, in order, a page at a time (tested with 1,100 workers).
- **Lows.** Finance both unconfirmed and hiding Payroll is told both steps; default 7 corrected; approving exactly 3 days before says pay may arrive
  late; more teams in `payroll-team.test.ts`; the pay-day line on Approvals needs Payroll shown; Lira's answer tested to hold no person id; the
  cancel-plan test's punch no longer depends on the time of day.
- **Re-review** (no High or Medium; three Lows fixed, 22 Dec 2026). L1: tax-record links show only on a draft, to people who prepare payroll, with
  the note about keeping off tax records beside them when there is no separate Finance person; none once the run is in review or approved.
  L2: a period whose run isn't released stays the current one after its pay date, and the sentence gives the pay day that has gone and when
  details approved today can be used. L3: tests pin that `payroll_run_finishable` is null for a discarded draft and a reversal.

Known limits: the Submit answer is about the run as it stands, so if the only person left submits it themselves they count as having changed it;
and a failed read of the answer, the runs or the holidays falls back to showing nothing, the default pay day or weekends only.

### 13.2 Pay run (medium)

Opens at the step that needs this person; the seven steps sit under Check, Approve, Pay, Payslips; a tick means finished, not visited; the top
says whose turn it is and by when. The approver sees this run against the last: total, difference, who joined, left or changed. "Must fix"
and "Please check" replace "Anomalies", each linking to the person. The bank file's security code sits under "File details". **Reviews:** money
and security.

**What 13.2 built** (branch `slice/13-2-pay-run`; one read-only function from the reviews, and no approval, release, bank-file, own-pay or bank-detail rule changed: the
screen explains, the database still decides).

- **Whose turn** (`src/lib/payroll/run-turn.ts`, pure; facts read under the viewer's own row-level security by `src/server/payroll/run-turn.ts`).
  The top of a run and of its payslips says whose turn it is, what they do next (one button) and by when. A run opened without `?step=` opens at
  that step and the address then says so; every step and every old link still works. Other people are named by role ("Waiting for Finance to
  release", "someone else in Finance"), never by name, and never why someone can't act. For approving and releasing, a role is named whether or
  not that person is confirmed. Who should make the bank file goes by who can really release after them, so a careful reader may infer that a
  colleague can't release yet; it is never said.

  | The run | Whose turn | Opens at |
  | --- | --- | --- |
  | Draft, out of date | Whoever prepares: recalculate | Pay period |
  | Draft with problems | Whoever prepares: fix, then check | Problems |
  | Draft, nothing left | Whoever prepares: submit | Approve |
  | Returned | Whoever prepares, with the reason | Pay period |
  | In review | Someone who may approve and didn't change it | Approve |
  | In review, and its last check found a change | The approver checks it again, and returns it if the change stands | Approve |
  | Approved | Make the file, then download and upload it, then someone else releases | Pay |
  | Approved, a reversal waiting | On hold until the reversal is decided | Pay |
  | Released, a supplementary file waiting | Download and upload it, then someone else confirms it | Pay |
  | Released | Pay anyone left out, then make payslip PDFs, then finished | Pay |
  | Nobody can finish it | Says who to add, from 13.1's `payrollTeam` and `payroll_run_finishable` | The step it is stuck at |

- **Four parts**: Check, Approve, Pay, Payslips. A tick is worked out from the run (submitted, approved, everyone paid, every PDF made), never
  from having been there. Under Check, Earnings and Gross to net tick only with the whole check, since nothing records that they were read.
- **This run against the last** (`src/lib/payroll/run-compare.ts`, on Approve): total then and now, the difference, who joined, who is gone, whose
  pay changed, to the kobo, and who is left out (12.4). Same readers as the payslips. An off-cycle run says it isn't compared; a first run says no
  earlier run has been released; if a read fails or payslips don't add up to the run's total, no figure is shown.
- **"Must fix" and "Please check"** replace "Anomalies" on the run, in its previews and refusals, on Lira's cards and in the submitted-run email.
  Each problem links to the person and section; tax-record links still show only on a draft (13.1). Stored codes and names are unchanged.
- **File details**: the bank file's security code (SHA-256), format and maker sit one click away on the run and on a later file. The count, total,
  left-out figure, warnings and the download's own check stay in view; release still names the file by its code.
- **Changed inputs** (12.9 and before): when an approval check finds the run's inputs changed (a timesheet day, a pay rate, leave, who clocks in),
  the approver is told what that check found, when, and to check again, returning the run if it still has; Check loses its tick. The check row is the database's own
  (`payroll_approval_checks`), so nothing is guessed. "Something changed while you were approving. Try again." leaves it the approver's turn.

Claude defaults under the owner's delegation (22 Dec 2026):

1. Someone who could prepare but hasn't touched a draft is told it is the preparer's turn, and that changing it costs them the approval.
2. Making the file is offered only to someone who leaves another person able to release; if nobody does, to anyone who may make it.
3. The day given is the last working day before pay day when pay day is a weekend or holiday; it is advice and blocks nothing.
4. The comparison is with the last released monthly run of an earlier period, never one only approved; off-cycle runs between them aren't counted.
5. A discarded or reversed run opens at Pay period, a reversal at Approve, a finished run at Pay.
6. Only owners and super admins are told that a confirmation or a hidden Payroll is what is missing; others read "Your team can't take a run to
   release yet."
7. If whose turn it is can't be read, the page shows no card and no ticks and opens at Pay period; nothing is blocked.
8. The preview sentences for a bank file and a release no longer print its security code. It is under File details, and its first 12 characters
   are a row of the release and supplementary confirmations (security review L3).

How to check on the preview: prepare a month as HR, open the run from Pay staff, clear the problems and submit; as Finance open the same link, read the
comparison, return it with a reason, then approve the second time; as the owner make and download the file; as Finance release it.
Tests: `tests/unit/payroll/run-turn.test.ts` (every status, kind and 13.1's teams), `run-compare.test.ts` (the golden month to the kobo),
`problem-words.test.ts`, `tests/rls/run-turn.test.ts` (each role against the database's answers), `tests/e2e/pay-run-turns.spec.ts` (1440px and 390px).
Own security and money check (22 Dec 2026, before the reviews): no new write, table or secret-key read; the comparison and turn are read only by those who
already see every payslip on the run; no figure is worked out in floats.

**13.2 Review fixes** (money and security reviews of PR #278, 22 Dec 2026: no High, 4 Medium and 7 Low, all fixed)

- **One list of who changed a run** (money M1, M2; security L2). The app no longer keeps its own. Migration
  `20270101105000_payroll_run_deciders.sql` adds `payroll_run_deciders(company, run)`, read-only and advisory: for the run's next step (approve,
  make the file, release or confirm) each member whose role can take it, and whether they are barred, from `private.payroll_run_touchers` and
  the bank-file rules themselves. Never the reason or the source. Same access as `payroll_run_finishable`: payroll readers with Payroll shown.
  "Whose turn", and the previews of approving a run or a reversal, releasing, and confirming a supplementary file, all read it. So an owner who
  checked a rent proof, left someone out of pay, settled them outside, attested a set-off or set the annual working days is never waited for.
  Others read neutral wording; the person concerned is told it is something they entered or checked. "Making" is barred only as routing: the
  database still lets that person make the file.
- **A preview that finds changed inputs records it** (M3), as the approval itself does, so the run asks to be checked again and Check loses its tick.
  Only a check that found a change is recorded; approving still makes its own.
- **A supplementary file waiting** (M4) follows the main file's order: download and upload, then someone else confirms. Its maker is told not to
  make another if it is already at the bank.
- **As last worked out** (money L1): a draft's ticks and "Nothing is left to fix" give the date and time.
- **The comparison** says when the run needs recalculating, and then calls the figure "Difference, not final" (money L2); it names a
  later run that is approved but not released and so wasn't used (money L3).
- **Owners and super admins are named as such** (money L4), though a super admin's packs hold HR and Finance.
- **Re-check** (22 Dec 2026, no High or Medium, 2 Low, fixed): a supplementary file nobody is left to confirm is never asked for. Before one is
  made the card says to add a second person or pay them yourself and mark them paid outside the file; once one waits, only the first, since the
  database refuses marking people on a waiting file (MLPM7). A failed check is worded as what it found and when, since the change may have
  been undone; a preview still never records a matching check.
- **What a team lacks** (security L1a): a missing confirmation or a hidden Payroll is named only to owners and super admins, on the run and on Pay
  staff alike.
- Tests: `tests/rls/run-deciders.test.ts` (each case against the real refusal, access, and `previewApprove` for a timesheet correction and an
  attendance change through the real engine), more in `run-turn.test.ts` (a role hiding Payroll, one hiding People, unconfirmed Finance, a linked
  manager) and `payout-supplements.test.ts`.

### 13.3 One set of words (small)

"Rota" everywhere, never "Roster". Page titles match the menu. "Work Units", "Mapping incomplete", "Phase 6 works it out", "coming soon",
"punch" and similar go. A test refuses the old words on screen. Emails, help pages and Lira's words included; database names unchanged.
Build with or after 12.5, which touches the same words.

**What 13.3 built** (22 Dec 2026, branch `slice/13-3-one-set-of-words`). No migration, no rule or permission changed.

| Old word | Word now |
|---|---|
| Roster; to roster someone; rostered hours, days, shift | Rota; put on the rota; rota hours, rota days, shift on the rota |
| Punch | Clock-in or clock-out (short: clock-ins) |
| Work Unit | Approved work, approved day, or "ready to bill" |
| Unbilled work, the unbilled queue | Ready to bill |
| Collections | Money in (the page); payments (marketing copy) |
| Mapping incomplete | Not mapped yet |
| "Phase 6 works it out", "coming soon" | Gone: the sentence says what the app does, or the line is left out |

- **Where:** screens, refusals (the database's own sentences are reworded where the app shows them,
  `src/lib/refusal-text`), emails, PDFs, help pages, marketing pages, the worker app, Lira's answers, cards and links. Lira
  still understands the old words when a person types them, and so does the help search.
- **Page names:** every page in the menu has the menu's name as its browser title and its heading. Live attendance,
  Timesheets, Ready to bill, My team and Rota had today's figure or week as their heading; it is now the line under the
  name.
- **What keeps its old name:** database names, codes, web addresses (`/app/roster`, `/app/help/publish-a-roster`), Lira's
  tool names, stored keys, CSV import headers, export and accountant-pack columns, legal texts and versioned notices, and
  documents already issued. The rotation clause a company confirms keeps the lawyer's wording.
- **Tests:** `tests/unit/words/old-words.test.ts` reads every string a person can see and refuses the old words, naming the
  word to use instead; its exceptions are exact texts, each with a reason. `tests/unit/words/page-names.test.ts` checks titles
  and headings against the menu, and Lira's links. Carried from 12.5: a shared label must be said where it is printed, not
  just somewhere in the file; "These employees are already imported." follows the company's word; the Uncovered tray's
  suggestions are tested in the company's words.
- **Default under the owner's delegation (22 Dec 2026):** an invoice line's source on Ready to bill and on the invoice page no
  longer adds "12 Work Units" after "152 h on 12 approved shifts", which says the same.

Known follow-up: workers land on Home after signing in, whichever page they opened.

### 13.4 Money overview (medium)

Opens with one sum: billed, less wages, less other direct costs, less share of overheads, left over; then sites losing money; then today's
tables under "Show full breakdown". Says "Estimate" when pay isn't released, and stops the sum where a role can't see further. **Simple mode
shows the sum** (changes a Phase 11 choice). Costs and Stores put the daily form first and set-up in its own tab. **Reviews:** money.

#### What 13.4 built

Branch `slice/13-4-money-overview`. No migration, no new read, no change to who sees what: slice 7.5's `loadMargins` gives the figures and
`src/lib/revenue/overview.ts` arranges them.

- **The page** (`/app/revenue`, now titled "Money overview" like the menu): one sentence with the answer and the sites losing money by name;
  filters month, site, client and group (by site, client or contract), with Previous, This and Next month; cards Left over, Billed, Wages and
  Other costs; Left over by month (6 months) and by site; "Every site" as a table, a list on a phone; how each figure is counted. "Show full
  breakdown" holds the four margin tiles and both 7.5 tables as they were (`?full=1` opens it). Every P&L link stays.
- **The sum.** Left over is the true margin, Wages the loaded labour, Other costs the direct costs, materials and overhead share. Every
  figure is a `marginRow` of the same parts, so cards, charts, table and breakdown agree to the kobo (checked on the October fixture).
- **Filters only narrow.** The site and client ids must be ones the person can read; a site of another client is dropped. What a filter
  leaves out because it has no site (or client) is said under the cards with its amounts and a link: "Not included, because it isn't tied to
  a site: wages ₦180,000.37."
- **Hidden parts.** A null part stops Wages, Left over, the trend's month and the row; the sentence says why. If only overheads are hidden the
  sentence and card give the amount before overheads (7.5's contribution margin, already shown). For the operations manager 7.5's small-group
  and `dominant` rules hold under every filter, because a filter adds up parts that already carry them (`tests/rls/margins.test.ts`, against
  the database). Scales, the order of rows and the count of sites losing money use shown amounts only.
- **When a month is final** (money review M1; `src/lib/revenue/pay-state.ts`). A month is an Estimate until it is over, no day in it is waiting
  for approval, nobody's pay failed to price and some pay is recorded (when someone was there to pay). The sentence, the cards ("Wages so far",
  "None yet"), the trend's ring, the table, the full breakdown and the P&L page say so, each figure from its own flag (M2). Waiting days are one
  yes or no a month, read under the person's own row-level security, so on a 20th to 19th cycle a month whose run is released still says
  Estimate while its last days wait.
  **Limits:** Finance and roles hiding Timesheets can't read waiting days, so an ended month says "counting approved days only" for them and
  their mark is "Approved days only", never Actual. The check is for the whole company, also under a filter (overheads are shared by everyone's
  hours). A day nobody has opened a timesheet for yet isn't counted.
  **Who counts** (re-check N1): only people employed in that month and paid through payroll here for at least one of its days. People "not paid
  through payroll" (12.4) don't hold a month open, with no pay or with days that can't be priced; the note about pay that couldn't be
  estimated still counts them. Limits: an operations manager can't read who is left out of payroll, so such a person still counts for them
  when a month has no pay at all; a day of theirs still waiting for approval, or days settled outside after a return, keep the month an Estimate.
  **Lira** (N2): its three revenue reads mark the same months "(estimate)" and give the page's reason in their notes.
- **Shared parts** for 13.9 to 13.13: `src/components/dashboard/`, `src/lib/charts.ts`, `formatNairaShort`; docs/DESIGN_SYSTEM.md "Dashboards".
- **Simple mode** shows Money overview as one page (docs/PHASE_11.md 11.8); Costs, Stores and Overhead stay out of its menu. The switch's hint,
  help page, Lira's prompt line and link follow.
- **Costs and Stores**: "Log a cost" and "Record a movement" come first; categories, stores and items are in a "Set up" tab, for those who may
  change them.
- **Clients and billing off** (12.0): `/app/revenue` stays refused as before; Costs and Stores work. Words (12.5) go through `say`.

Claude defaults under the owner's delegation, 22 Dec 2026:
1. The mock-up's "Compare with last month" is a line on the Billed card, not a switch; its place in the bar is the grouping.
2. Cards show exact figures with kobo, not ₦10.1m, so the sum can be checked by eye. The sentence and charts use the short form.
3. "Losing money" is judged on what is left over after overheads.
4. "Not tied to a site" is a row and a bar of its own, never counted as a site losing money.
5. At most 8 bars, always keeping the biggest losses.
6. A red `loss` colour, from the mock-up, for a dashboard's losses only, always with "▼" and words.
7. Two sites with the same name show their client's name after it.
8. In Simple, Reports stays under Clients and billing.
9. An undecided no-show counts as a day waiting, so its month stays an Estimate until someone decides it.
10. An ended month with invoices or costs but no pay at all is an Estimate when someone was employed and paid here in it; else it is final.

**Review fixes (money review, no High; M1, M2, L1 to L6, 22 Dec 2026):** L1 the notes also show on an empty page; L2 an amount under ₦1 is exact
in the sentence; L3 shares say "under 1%", "over 99%" or "just over 100%"; L4 a role seeing part of the other costs is told that part when a
filter leaves it out; L5 a line under the trend names the months that leave something out; L6 wages left out say "(estimate)".

How to check on the preview: open Money overview (this month says Estimate; a past month with every day approved and paid doesn't) at 390px and 1440px, pick a site, then "Clear filters"; group by client; open "Show full
breakdown". As an operations manager with a site of 2 people, its wages say "Not shown" with and without the filter. In Settings > Company
choose Keep it simple: Money overview stays, Costs and Stores leave the menu. Open Costs and Stores: the form is first, "Set up" is a tab.

### 13.5 People (medium)

One "Add or invite" menu for Onboard, Details and Invite, with a line under each. A site on the Add person form. "Not set: site, manager"
instead of "Mapping incomplete". Tabs on the person page: Overview, Pay and bank, Time and leave, Documents, More. **Reviews:** security.

#### What 13.5 built

No migration, no permission or refusal changed, nothing removed. Every page and address from before still works.

| Where | Before | Now |
| --- | --- | --- |
| People, top right | Import, Onboard, Details, Invite and Add employee, side by side | One **Add or invite** menu, each way in with a line on when to use it. Certificates and ID cards keep their buttons |
| Add employee | No place asked, so everyone was saved twice | It asks for the site (in the company's own word) and says the day they start there |
| People and a person's page | "Incomplete", "Not mapped yet" | "Not set: branch, line manager", which opens the mapping panel at the first empty box |
| A person's page | About 18 sections in one long page | Overview, Pay and bank, Time and leave, Documents, More |

**Add or invite** (`src/lib/add-people.ts`), only what the role may open:

| Way in | Who has it |
| --- | --- |
| Add one person; Invite to the worker app | Owner, super admin, admin, HR |
| Import a list; Onboard someone new; Ask for missing details | Owner, super admin, HR |
| Invite a manager (Settings > Team) | Owner, super admin, admin |

**Adding someone at a site.** The person is added, then put there by the mapping panel's own save (`saveMapping`): same roles, refusals, audit row and
line manager email, and the same start day: the day after, or their start date if later. Trial note 2 (a first place starting today) touches pay and isn't changed.
- A site that isn't offered (archived, or a client's while billing is off) is refused on the form, before anyone is added.
- If the save is refused after that, the form can't be sent again without adding them twice, so their page opens with "Added, but not put at a branch"
  and a link. The likely case: someone paid by the day or hour, at a place where people don't clock in (12.9).

**The tabs** (`src/lib/person-tabs.ts`, `_components/person-panels.tsx`)

| Tab | Sections |
| --- | --- |
| Overview | Ask for their details, requests from them, probation, job and mapping, identity and contact, next of kin |
| Pay and bank | Pay, paid through Metalira, tax and reliefs, bank details, tax and pension |
| Time and leave | Leave (was inside the HR file), clocking in, manager clock-in, rotation |
| Documents | Certificates, ID card |
| More | HR file, phone sign-in, their data, end employment |

- A tab shows only when the viewer has something in it: a line manager has no Pay and bank, an operations manager has no More. Each section still
  checks its own roles and areas. `tests/unit/people/person-tabs.test.ts` compares the tab rules with the sections' own lists.
- The server reads only the open tab. Bank changes, the HR file and sign-in are no longer read to show Overview.
- A tab already opened stays on the page, hidden, so a half-filled form is still there on return. No warning is needed. A bank number, NIN or
  RSA PIN someone chose to Show isn't kept: it is masked again once its tab or the page is left, and showing it again is logged again.
- **Old links:** the browser doesn't send the part after `#`, so the page opens the right tab once loaded (`#bank`, `#hr-file`, Lira's
  `#query-draft=…`, which still never reaches the server). Links the app makes name the tab, so they open at once: use `personHref(id, "bank")`.
- **A new section needs a row in `PERSON_SECTIONS`**, and in `personTabsFor` if its roles are new. The unit test fails without the first.

**Claude defaults under the owner's delegation (23 Dec 2026):**
1. "Invite a manager" is in the menu.
2. Probation is on Overview, because it can be waiting for a decision; ending employment is under More.
3. The Add form shows the day the place starts and doesn't offer a choice: the mapping has none today.
4. Projects aren't on the Add form. The hint says to choose them on People.

**How to check:** People > Add or invite. Add someone with a branch, then follow "Not set" on their page. Open a person, half fill a query under More, look at
another tab and come back. Open an old link, such as `/app/people/<id>#bank`.

### 13.6 Home, invoices, contracts, settings (medium)

One checklist open at a time, others one line each; a "payments to match" row on Home. One "New invoice" button over the routes that exist
today. A draft contract leads with its next unfinished part; expert fields under "More". Company settings split into Company details, App and
features, Attendance, Lira; "Invoice settings" and "Your Metalira plan". Home offers to turn on Lira (off until the owner says yes).

**What 13.6 built** (23 Dec 2026, branch `slice/13-6-home-settings`, on top of 12.8). No migration, no permission, check or default changed.

- **Home, one checklist at a time.** "Set up your company", "Get ready to bill" and "Get ready for payroll" are one group: the first one Home has is
  open, the others are a line each with "2 of 5 done". Opening one closes the others (native `<details>`, so it works without script).
- **Home, "Payments to match"** in "Needs you today", the bell and the morning brief: "₦417,780 · 3 payments into your bank account to match to
  invoices." It counts and adds up the credits Money in lists under Suggested and Not matched, and its button opens the tab that holds them. Only for the
  owner, super admins and Finance with Money in shown, the people Money in lists those lines to. The morning email leaves it out and says Home has it.
- **Invoices, one "New invoice" button** (`src/lib/billing/new-invoice.ts`). Each way says when to use it:

  | Way | Shown when |
  | --- | --- |
  | From approved work | They draft invoices and open Ready to bill |
  | Deposit invoice | A services company |
  | Final invoice, less a deposit | A services company that has posted a deposit; it opens Ready to bill, and the deposit comes off on the draft |
  | A finished job | There is a live per-job contract. One: straight to the job form. Several: Clients |
  | A finished project stage | They run projects and there is a client's project |
  | A cost to pass on | They log costs, and the menu has Costs (not in Simple) |

  An admin reads invoices and drafts none, so has no such button; the way to Ready to bill stays for them.
- **Contracts.** A draft leads with what is left, one button to the form that does it, "5 of 8 ready to activate" and "See the whole list" (the activate
  page). The order is Home's own from 13.1, now one function (`nextActivationCheck`). It stays off a tab that has its own part to finish. "Activate contract"
  is that button once nothing is left.
- **"More"** (`src/components/more-fields.tsx`), closed: on the contract form the reference, payment terms and service level; on a rate line the overtime
  multiplier, service type and WHT, with their values on the closed line ("More: Services, WHT 2%"); on a draft contract's page VAT treatment, withholding tax,
  rebilled costs and service level. It opens when one of them is filled in or refused, every time it is refused. The fields stay in the form: sent and
  checked as before.
- **Settings.** The Company page is four, joined by tabs, for the same people as before (owner, super admin, admin, with Settings shown):

  | Page | Address | Holds |
  | --- | --- | --- |
  | Company details | `/app/settings/company` | Company code, business details, head office, invoices and payments, data protection, plan, data and export |
  | App and features | `/app/settings/app` | Modules, words, how much of the app to show, project tools, team chat, morning brief |
  | Attendance | `/app/settings/attendance-rules` | The late and no-show minutes, only while Shifts is on, and a link to Who clocks in |
  | Lira | `/app/settings/lira` | Lira for managers, Lira for workers |

  "Billing" is "Invoice settings" and "Subscription" is "Your Metalira plan", at their old addresses. An old link with an anchor
  (`/app/settings/company#modules`) goes on to the same part on its new page (`src/lib/company-settings.ts`). Links, refusals, help, emails and Lira's answers
  and links use the new names; a test refuses the old ones.
- **Home offers Lira** to an owner whose company has it off: what it is, the same three points as beside the switch (what it reads, what it never sees, the
  lawyer's own line on where questions go) and "Open the Lira setting". It switches nothing on. Not shown while no model is connected, or while Metalira
  support locked or paused Lira.

Choices made under the owner's delegation (23 Dec 2026):

1. "Not now" on the Lira card is remembered in that browser only, as an announcement is; keeping it across devices needs a small migration.
2. The late minutes have their own address because `/app/settings/attendance` is "Who clocks in" (12.9), which HR and operations managers open too.
3. Lira's read of the late minutes is offered to the same companies as before; its link shows only while Shifts is on.
4. Payment terms count as a rarer field (a contract follows the client's); the VAT tick stays in view, because it changes every invoice.
5. The headcount form is unchanged: every field on it decides the rota or the price.
6. "Plan" on Company details now says it is for setting up, and that paying is on Your Metalira plan.
7. The database's own sentences still say "Settings > Subscription" in a few places; the app shows its own wording for each of those refusals.

**Review fixes** (security and money look, 23 Dec 2026; no High or Medium, four Lows on wording, all fixed): a blank WHT box says the usual rate that will be saved
("WHT 2% (usual)"); the closed "More" on a contract names the payment terms that will apply; a deposit says "Any VAT is charged on it now"; the Lira points
add that crew supervisors can ask about their own crew, where that is on. From the pictures: an old link shows the part it names, not only its page, and the
New invoice menu keeps a margin on a phone.

How to check on the preview (390px and 1440px): a new company that sends invoices and runs payroll, with a client and a person added, shows the three
checklists; open each. Import a bank statement and look at Home as Finance, then as an operations manager. Open New invoice as Finance. Open a draft contract, then
Add contract: type 400 as the coverage target, close More and save. Open `/app/settings/company#lira`. As an owner with Lira off, look at the end of Home.

### 13.7 Rota before rates are agreed (large)

An owner enters a site, shift times and how many people, and publishes; workers clock in and are paid. For billing those days wait as "No
rate agreed yet": never invoiced, and never at ₦0. When rates are agreed the days are priced by the rate in force on each day, and the past
is never re-priced silently. **Detailed plan before building. Reviews:** money and security.

#### 13.7 decisions

The owner, 23 Dec 2026: "Start 13.7 and 13.8", then "No need to ask me, go with your recommendations". So:

1. **One contract is priced all together.** If the guards' price is agreed and the cleaners' isn't, nothing on that contract is invoiced until both are, or the cleaners' post is closed and its days are
   marked "Won't be billed".
2. **How the client pays** is asked at the start: a month, a shift, an hour or a visit, or "I don't know yet", which is treated as a fixed monthly amount until someone changes it. It can change, with the
   days already worked following it, until a price is agreed.
3. **"Won't be billed"** is for an owner, a super admin or Finance, with a reason, and can be undone.
4. **A wrong price** can be taken back until any invoice, a draft included, has used it.
5. **No billing contact is needed to start.** Posting an invoice already insists on a billing or operations contact.

#### What 13.7 built

Branch `slice/13-7-rota-before-rates`, migration `20270111100000_rota_before_rates.sql`.

**The idea.** A contract may go live with no rate card. Everything else is as for any client site: posts, rota, clock-in, timesheets, and pay from people's own rates. The billing engine already held out a day
with no price, so nothing about drafting, posting or crediting an invoice changed: `write_invoice_draft_lines`, `post_invoice` and `post_credit_note` are untouched.

**Screens**
- **Start a client's rota** (`/app/roster/start`, from the rota): client, site, who, times, days, how many people, first day and how the client pays. One save makes the contract, its posts and its shifts and
  opens the week. The site needs its map circle. A draft contract with nothing on its rate card also has **Start without rates** on its Activate page.
- **No rate agreed yet:** a section on Ready to bill and on the contract's Rate card tab, in days, never an amount; a row on Home once a calendar month of the work has ended. Ready to bill marks a wait of more than 30 days.
- **Agree rates** (`/contracts/[id]/agree`): one or more dated prices for every post. "See what it comes to" prices the days with the billing engine and shows each line, VAT and the total; any change
  needs a new look. Confirming makes no invoice.
- **Change how the client pays**, **Take these rates back** and **Days that won't be billed** on the Rate card tab. End contract says how many days still wait.
- **Money overview, its breakdown, costs' fit and Lira's revenue reads:** a site, client or contract with waiting days reads "No rate agreed yet" for what it billed and what is left over, never ₦0.00 and never
  losing money. A month with other billed work keeps its sum, marked not final. Days that won't be billed show ₦0.00 billed, with a note.

**Migration**
- `contracts.started_without_rates`: set once, by `start_contract_without_rates`. `billing_write_offs`: insert-only, undone by a second row.
- **Three narrow openings in guards**, each needing a transaction-local setting only its own function sets **and** the contract's state read again under lock: `rates_agreeing` (the first rates may start in the past, only while the
  contract started without any, has none from before and none was ever on an invoice line), `rates_taking_back`, and `pay_way_changing` (the contract's type, its posts' unit, and only the unit, type and billable mark of its waiting
  approved Work Units). Tests try every other route.
- `agree_contract_rates` refuses a missing post by name (MLNR5), unsettled days before the first price (MLNR6) and days that changed since they were shown (MLNR7).
- A day approved while the way of paying changes waits for the change, then takes the new kind.
- Older functions were compared with the live database and changed by named lines marked "13.7" (`activate_contract`, `add_post`, `billing_waiting_items`, `contracts_before_write`, `invoice_draft_inputs`, `log_audit`, `posts_guard`,
  `rate_card_lines_guard`, `rate_cards_guard`, `unbilled_inputs`, `work_units_guard`); a test counts the marks. **A later migration that redefines one must keep them.**
- Refusals MLNR1 to MLNRE. Never through Lira (MLNRD); every registry entry is `agent: false`.

**Review fixes (money and security, 23 Dec 2026: no High, four Medium, eight Low).** Money M1: days put back need their own post's price on each version, and the money screens test the matching line, not the version. M2: a per-visit
contract takes shift, hour and visit prices. M3: the way a client pays can change while nothing is agreed. L1: the words for a post with no price. L2: a discarded draft keeps its lines, which nothing may delete, so its rates stay; the
refusal says what to do. L3: the log's total is gone (security M1). L4: null-safe check. Security M1: the audit log holds counts and dates, never an amount. L1: writing days off needs Ready to bill shown. L2: someone who sees neither Ready to
bill nor Invoices gets days and "Not shown". L3 as money M1. L4: tests with custom roles and a banned company.

**Money re-check of the screens (23 Dec 2026: one Medium, three Low), fixed:** N1 Lira's cash and daily brief reads say the days with no rate agreed beside "work not yet billed", and they count as needing attention (the
morning brief already takes Home's row); N2 a monthly contract's days are counted whichever of its sites a filter leaves; N3 no "up" or "%" against a sum that isn't final; N4 the days are read in pages past 1,000 rows.

**Claude defaults under the owner's delegation, 23 Dec 2026:** (1) starting is today or later, as activating is; (2) a contract charged per job needs its price first; (3) a rebilled cost or project stage invoiced first blocks neither the price nor
the way of paying; (4) how the client pays can't become monthly while days of one post are written off; (5) the welcome email is not ticked by default when starting without rates; (6) agreeing rates emails nobody.

**Left out:** a new unpriced service on a contract that already has rates (start a second contract); per-job contracts; a first day in the past. `unbilled_inputs` still checks the role but not the Ready to bill area, because Settings, Invoices and
the contract page read it for roles that hide Ready to bill.

**Tests:** `tests/rls/rota-before-rates.test.ts` (the same days priced first or later match to the kobo, monthly, weekly and fortnightly; every other route into the guards; cost invoiced first; credit and bill again; payroll's inputs unchanged; two people at
once), `tests/unit/billing/waiting-rates.test.ts`, `tests/unit/revenue/no-rate.test.ts`, `tests/e2e/rota-before-rates.spec.ts`.

**How to check it:** Rota, Start a client's rota, choose "I don't know yet". Put people on the shifts and publish. After approving a day, open Ready to bill, then Agree rates.

### 13.8 Mark an invoice paid by hand (large)

Owner, super admin or Finance records date, amount and method. The invoice reads "Paid, entered by hand, not yet seen on a statement" and reminders
stop. Money in shows hand-entered payments as a separate total. When the statement arrives the bank line is linked to the entry and never
counted twice. Entries are append-only; a mistake is reversed with a reason. Never through Lira. Metalira still never holds or moves
money. **Detailed plan before building. Reviews:** money and security.

**13.8 decisions** (owner, 23 Dec 2026: "Start 13.7 and 13.8", then "No need to ask me, go with your recommendations"; the plan's
recommended answer to each):

1. No second person before an entry counts. It counts at once and stays on the owner's list until the bank or a second person proves it.
2. Cash has its receipt at once. A transfer or cheque has one only when the bank shows it, because fake transfer alerts are common.
3. When the bank shows another amount, the bank's figure wins: ₦512,500 entered and ₦500,000 received leaves ₦12,500 owing.
4. An entry is dated at most 60 days back.
5. An unseen transfer or cheque reaches the list after 7 days, or as soon as the statement for its day is in without it.

An owner alone may do everything here, their own cash check included.

#### What 13.8 built

Branch `slice/13-8-paid-by-hand`; migration `20270111110000_paid_by_hand.sql`. A record of what a client paid: no money is held or moved.

- **Mark as paid** on a posted invoice that owes something: method (transfer, cheque, cash), date, amount, WHT and VAT withheld, up to four
  more invoices of the client, a note. Before confirming it says what each invoice will owe and read, and that reminders stop or go on.
- **One more kind of payment, not a second sum.** `payments.source` is `statement` or `hand`; the allocations are the same, so balances,
  ageing, reminders and a deposit's paid part follow. `hand_payment_events` (insert-only) says what became of an entry: linked, unlinked,
  told apart, cash checked, reversed. `payment_facts` is the view every reader uses; a test refuses code that reads `payments` directly.
- **Never counted twice.** Example: ₦200,000 by hand on a ₦400,000 invoice leaves ₦200,000, and the bank line for that same ₦200,000 would
  have matched the rest exactly. While a credit may be an entry's money (same client or same amount, near in date) the exact rule
  confirms nothing, and a trigger refuses the credit as a payment or a deposit invoice for every writer (MLHE1) until a person says:

  | The person says | What happens |
  | --- | --- |
  | It's the same payment | Linked: no second payment, the bank's date counts, a transfer or cheque gets its receipt |
  | Use the bank's figures instead | The entry is reversed and the credit confirmed, in one step |
  | It's a different payment | Told apart, on record; the credit is matched as usual |

  The other way round, entering money that the bank or an earlier entry already has (the same amount within 27 days: matched, kept as
  credit or by hand) asks for the same answer, names the payment found, and keeps it (MLHE2).
- **Money in:** a card and a tab, "Entered by hand", there once something was entered. **Received** stays bank money. The invoice, the
  list, the client's page, the service report (a total of its own) and the accountant pack (columns of their own) say so too.
- **The list to look at** (`hand_payments_to_look_at`): one rule in the database for Money in, Home and the morning email.
- **Client credit** from a credit note is at most what bank money, linked entries and checked cash really cover (MLHE9).
- **Who:** owner, super admin and Finance with Money in shown. Never Lira (MLHE0; registry entries `agent: false`). Hidden, and refused,
  while Clients and billing is off; switching it off counts unseen entries among what still waits.

Choices made under the owner's delegation (23 Dec 2026):

1. Overpayment by hand is refused: client credit can't be undone, so money nobody has seen never becomes credit.
2. An unseen entry is reversed whole. Once linked it behaves like any payment, and is unlinked before it can be reversed.
3. Linking is always a person's; nothing links by itself.
4. Card and POS payments are left out (paid net of fees; already "later").
5. Cash a client paid is asked about with no end when the amount is the same, and for 45 days otherwise; after that the confirm step
   names it. A transfer or cheque has no end.
6. 27 days for "already on record", so a client who pays the same every month isn't asked about last month's payment.

**Review fixes** (security and money reviews of `9efe3a4`, 23 Dec 2026: no High, 4 Medium, 8 Low, all fixed in the same migration):

- **Unchecked cash and unseen money give no credit** (security M1, money M2): credit is at most what is really settled, less the tax the
  notes kept, beyond what the invoice still comes to. ₦400,000 with ₦240,000 by bank and ₦160,000 unseen, credited ₦200,000: at most
  ₦40,000. Unlinking asks the same.
- **Money already confirmed asks too** (money M1), as above; the list says "someone said it is another payment", never that the statement
  shows none.
- **Entered again after being reversed** (security M2): on the list at once. A reversal by "Use the bank's figures" doesn't count.
- **Lows:** `log_audit` refuses `billing.payment_confirmed` and `billing.hand_payment_*`; another person counts for the cash check only if
  their role shows Money in; `invoice_hand_paid` follows the areas; the service report adds unseen money apart; no end date for cash of
  the same amount; cash moving month when linked is the accountant's question (docs/RULES_NIGERIA.md "Payments entered by hand").

**Re-check fixes** (reviews of `ebfe29a`, 23 Dec 2026: two Medium, two Low, all fixed):

- **Checked cash that credit rests on isn't taken back** (money; MLHEC): reversing it, or replacing it with a smaller bank figure, is refused when
  the credit notes would then give more than the money really there.
- **"Use the bank's figures" stays with the entry's own client** (security; MLMA5), and excuses entering again only when the payment made from
  that bank credit pays the same invoice.
- **A credit that looks like another client's** (its suggestion or its narration names one) is linked only after a tick, "I checked: this client paid it"
  (MLHED). The log and the Matched tab keep the answer.
- **Lows:** keeping money as credit names what was entered by hand for that client; money of the same amount already on the same invoice asks
  whatever its date (a cheque that clears a month later).

**How to check on the preview (390px and 1440px):** as Finance, open a posted invoice, choose Mark as paid, read what changes and confirm.
Open Money in, Entered by hand. Import a statement with that amount: it asks first; link it, and Received goes up once. Enter cash as Finance
and check it as the owner from Home. Tests: `tests/rls/paid-by-hand.test.ts` (random orders against a model that knows the true money, and two
connections), `tests/unit/billing/hand-payments.test.ts`, `tests/e2e/paid-by-hand.spec.ts`.

**A later migration that restates `payment_exact_invoice`, `bank_statement_lines_guard`, `issue_receipt`, `billing_waiting_items`,
`daily_digest_facts` or `log_audit` must keep the "13.8" lines.**

Known gap: one entry can't be linked to two bank credits. Use the bank's figures for the first and match the second as usual.

## Dashboards: the top filter bar (owner, 22 Dec 2026)

Owner: "I want the dashboards in the web app to have the attached format. Desktop and mobile screens too", then "Yes to all six screens,
build and merge". The attached format is a top filter bar, a row of number cards, two charts side by side and a detail table. Mock-ups with
made-up figures: `docs/design/dashboards/money-overview-desktop.png` and `money-overview-phone.png`.

**The format**
- One sentence under the title gives the answer first. Then the filters in one row (in the URL, narrowing only), up to four number cards with
  the first one filled, two charts, and the full table.
- Phone (390px): the same order, stacked. The two main filters stay visible and the rest sit behind "Filters". The table becomes a list:
  no sideways scrolling.
- One shared set of parts (filter bar, number cards, line and bar charts), drawn in the design system's ink. `signal` stays for links and the
  selected nav item. A loss is never shown by colour alone. Every chart has a text or table equivalent.
- A figure a role can't see reads "Not shown", in cards and charts too, never ₦0, and no total or bar gives it away. Totals, charts and table come from the
  same rows, so they add up to the kobo. An estimate says "Estimate".
- No capability is removed: what a page has today stays below the table, behind a tab or under "Show full breakdown".

| Slice | Screen | Filters | Number cards | Charts | Reviews |
| --- | --- | --- | --- | --- | --- |
| 13.4 | Money overview (with the shared parts) | Month, site, client | Left over, billed, wages, other costs | By month, by site | Money |
| 13.9 | Pay staff | Month, department | Total pay, people paid, PAYE and pension, change from last month | By month, by department | Money and security |
| 13.10 | Attendance and timesheets | Dates, site, department | Present, late, missed, waiting for approval | By day, by site | Security |
| 13.11 | Invoices and money in | Month, client, status | Owed to you, overdue, received, not yet billed | Received by month, owed by age | Money |
| 13.12 | Costs | Month, category, site | Total, direct, overheads, to rebill | By month, by category | Money |
| 13.13 | Projects | Status, manager, client | Active, overdue tasks, budget used, off track | Budget against spend, tasks by status | Money |

**Left alone:** Home ("Needs you today" is a to-do list), a single pay run (13.2's Check, Approve, Pay, Payslips) and the worker app.

13.4 keeps its approved sum: the four cards are that sum (billed, less wages, less other costs, is what is left over), and Simple mode shows it.
Small groups: a department or site filter on pay must never let a role that sees only totals work out one person's pay (7.5's rule).

#### What 13.9 built

No migration, no new permission. `/app/payroll` keeps its roles: owner, super admin, HR and Finance with Payroll shown. The sums are in
`src/lib/payroll/dashboard.ts`, the reads (under the reader's own access, past 1,000 rows) in `src/server/payroll/dashboard-data.ts`.

**Total pay** is gross pay: what people earned before tax and deductions. Take-home is the note under it. Gross less PAYE, employee pension, NHF and
other deductions is take-home, on every payslip and so on every row.

- **Runs that count:** released runs. A run that is approved, waiting for approval or a worked-out draft counts too, but then every figure it feeds says
  "Estimate" and the page says which run and why. A draft not worked out yet, or discarded, counts for nothing.
- **Reversals:** the reversed run and its reversal are both left out (they cancel out, and only a run whose money never went is reversed). While a reversal
  waits for approval the run still counts, as an estimate, and the page says so.
- **Off-cycle runs:** final pay, missed worker, correction and one-off runs all count, by the same rule.
- **Month:** the month the pay period ends in, which is the run's name everywhere ("December 2026"). A correction for October made in December
  counts in October, as its payslip says. PAYE and pension are due by pay date, so Statutory remittances can show a different month.
- **Month shown first:** the newest month with a counted run.
- **People paid:** different people with take-home above zero, each once however many runs paid them. Someone the bank file left out counts
  once the run is released; the run itself says who is still waiting. It reads "People to pay" while the month is an estimate.
- **Outside the bank file** counts, because it is on a payslip. People paid outside Metalira (12.4) have no payslip and don't.
- **PAYE and pension** is PAYE, employee pension and the company's pension share together: what the company sends on. The card says the company's share isn't
  part of total pay, so nobody takes the whole card off total pay to find take-home.
- **Change from last month** is total pay against the calendar month before, under the same department filter, and an estimate when either month is. While either
  month has no main (monthly) run counted it reads "Not compared" and says what is missing: a month holding only a final pay would look like a fall.
- **Department** is the person's department today, with every department under it (12.6). Payslips don't keep the department, so moving someone
  moves their past pay too; the page says so. People with none are "No department", a bar and a row of its own, so the departments add up to the card.
- **One person left by the filter:** their pay shows. Everyone who can open this page can already open every payslip on every run, so nothing new is told, and
  no role that sees only totals reaches it. If such a role is ever let in, 7.5's small-group rule must come first.
- **Adding up:** cards, charts and table come from the same payslips. Each run's payslips must equal the run's own totals to the kobo, amount by amount; if one doesn't,
  the page names it and leaves that run's month blank. If the figures can't be read at all, one line says so. The open runs, the forms and the list always work.
- **Beside Money overview:** that page counts what people cost the company (total pay plus the company's pension, NSITF and ITF) by the months the days were worked, so the two
  differ. A test holds the link: total pay plus the company's contributions is the employer cost on the same payslips.
- **Order on the page:** the answer in a sentence; up to three open runs, each with whose turn it is and its next step (13.2's answer); filters; cards; charts;
  every department; then "Prepare a run", "New off-cycle run", every run with its export, and carried deductions. "Prepare a run" is also a button at the top.
  With no run yet the page is as it was.
- **The list of runs:** every run is read once, for the open runs, the figures and the list. The list shows the newest 60 with "Showing the newest 60 of N runs" and
  "Show all runs" (security review L1; before, runs past 60 couldn't be reached from the page). The export takes any of them.

**Review fixes (money and security reviews, 22 Dec 2026; no High):**

- A month with two main runs (the pay calendar moved: 20 Nov to 19 Dec, then 1 to 31 Dec) isn't compared with a month that has one: "Not compared: December 2026
  has two main runs", with a note under the cards.
- "Estimate" shows only when a counted run isn't released, or the main run exists as a draft not worked out yet. A released month with only off-cycle pay is final for what it
  holds, and a note says it has no main run.
- A department's row and bar count only the people placed directly in it; the chart says so, and the filtered view is named "Operations and 2 departments under it".
- A note says when someone left out of a released run's bank file is still waiting, with a link to that run (the same read as the run's own "whose turn").
- Each unfinished run in the notes is a link with its pay date.
- Open runs, figures and list come from one read of every run (the list paragraph above).

**Claude defaults under the owner's delegation, 22 Dec 2026:** (1) total pay is gross, with take-home beside it; (2) unreleased runs count as estimates rather than
waiting for release; (3) a month is the pay period's, not the pay date's; (4) today's department; (5) the two forms sit below the figures, with a button at the top;
(6) a month before the first run isn't drawn, and a month between runs with none is drawn at ₦0 and reads "No pay run" in its table.

#### What 13.10 built

No migration, no new permission, no pay figure. `/app/timesheets` has the dashboard format on top of everything it had.
- **Figures:** `src/lib/timesheets/dashboard.ts` works out present, late, missed and waiting for approval once, from the days the list shows
  after every filter; the sentence, cards, charts and the "By site" table all read that one answer. The days come from
  `timesheet_review_days`, so each reader counts exactly the people whose days they already see (a line manager only their own people,
  and the page says so). The count of days waiting is the headline's own.
- **Present** is a clock-in, a clock-out or hours set by a correction. **Late** days are among the days present. **Missed** is a shift with the
  No-show flag, whatever was decided about it: a flag to check, never a decision. A night shift counts on the day it starts.
- **Not missed:** a shift with no clock-in for someone on approved leave, on a public holiday, or who doesn't clock in that day (12.9). They are
  counted apart under the cards, by reason. `src/server/workforce/attendance-reasons.ts` reads them under the reader's own access. What the
  reader can't read, or a read that failed, is said in words; nothing is guessed.
- **Filters:** Dates (Today, Yesterday, Last 7 days, and the pay periods), Site (where the day was worked, `at` in the address) and Department.
  Every filter from before is under "More filters"; its site filter is still where people are mapped and says so. Old links work unchanged.
- **Table:** "Every day" is the list with its bulk tools and the day's detail, unchanged; "By site" adds up to the cards.
- **Not shown:** a role that shows Timesheets can read the people on them, so the filters work for it. If a person's record still can't be read and a filter needs it, the cards and charts say "Not shown", and
  days that can't be checked are counted in a note.
- **Every day is read:** one answer from the database stops at 1,000 rows, so a large company's list was cut short without a word. The period is
  now read a week at a time.

**Review fixes (security review of `e05f395`, 22 Dec 2026: no High; two Medium, two Low):** M1 approved leave is looked up for every day the
refresh keeps (decided, disputed, reopened or corrected), not only decided and corrected ones; M2 approve, adjust, reopen and export work from the
same whole list as the screen, and "Approve N clean" goes in requests of 500 and says how many went if one is refused; L1 when the figures are
hidden the heading is "Timesheets" with no Approve button; L2 Lira's fill-and-approve card reads the whole range too.

**Claude defaults under the owner's delegation, 22 Dec 2026:** (1) the figures are on Timesheets; Live attendance (today, refreshed every 30
seconds) stays as it is, one tab away; (2) a shift that has started with nobody clocked in is missed as soon as the timesheet flags it; (3) missed stays
missed after a decision, so rejecting a no-show doesn't improve the figure; (4) an ops manager can't read leave, so where a day was decided
or corrected before the leave was approved the page says it may still count as missed; (5) "Missed by site" is the site chart, because it is what needs action, and
every site's days, present and late are under "By site".

**Known gap:** `private.timesheet_can_decide` runs twice for every day in `timesheet_review_days` and is most of the page's wait in a company
with many people. Working it out once a person needs a migration.

#### What 13.11 built

No migration, no new permission, no new definition of money. `/app/invoices` and `/app/collections` start with the same dashboard; every tab,
action, filter and link they had is still there.
- **One answer:** `src/lib/billing/money-in-dashboard.ts` works the figures out once; the sentence, cards and charts read it. `loadMoneyIn`
  (`src/server/business/money-in-dashboard.ts`) reads the rows under the reader's own access. `MoneyInOverview` draws them on both pages.
- **Owed to you, Overdue, Owed by age:** `invoice_balances` through `settle()`, as the invoice page, Ageing and Lira read them: net of payments,
  applied credit, WHT recorded, VAT withheld and credit notes; an overpaid or credited invoice owes nothing. The ages are Ageing's own.
- **Received:** confirmed payments in full by the bank's value date, as Lira's "what came in" and the accountant pack. A credit not matched yet
  isn't counted. WHT and credit used on an invoice aren't money in. A deposit counts when it is paid, never again on the final invoice. A
  reversed match keeps the payment, because the money still came in. A refund paid back
  isn't taken off.
- **Not yet billed:** Ready to bill's own figure up to the last month end, before VAT. What it leaves out is said under the cards, each on its own
  line, never added: approved items that can't be billed yet, monthly contracts with no monthly rate, overtime with no overtime rate, drafts not
  posted (in neither figure) and, with a client chosen, costs and stages waiting for a contract, which aren't split by client.
- **Filters:** month, client and, on Invoices, status (the old `?filter=` values and four more; the buttons above the list stay). The month is the
  issue date for owed, overdue, ages and the list, the bank's value date for received, and doesn't change not yet billed; each card says so.
  Status changes the list only. On Money in, month and client narrow Matched; credits waiting for a decision are always all shown.
- **Not shown:** Received for a role that doesn't see payments (an operations manager, or a role with Money in hidden), Not yet billed for a role
  without Ready to bill. A figure whose rows can't all be read says it couldn't be read, never a smaller number.
- **Past 1,000 invoices:** the list, its counts and the invoice export used to stop at 1,000 rows without a word. They read every row now; the
  page draws the first 500 and says so.

**Claude defaults under the owner's delegation, 22 Dec 2026:** (1) the same dashboard on both pages; (2) with no month chosen, owed and overdue
are every posted invoice and received is this month; (3) a month narrows what is owed by issue date, not due date; (4) drafts have no issue date,
so a chosen month leaves them out of the list; (5) owed includes VAT and not yet billed doesn't, as on their own screens, and the cards say which;
(6) Money in's row of age tiles is folded under "Every age", because the chart above shows the same figures.

**Known gap:** a payment confirmed to the wrong client stays under that client in Received after its match is reversed, because a payment never
changes client. The company's total is right.

**Money review fixes (22 Dec 2026, no High, one Medium, five Low):** M1 each thing Not yet billed leaves out is said, and an invoice page with only
unpriced work no longer looks empty; L1 drafts; L2 refunds; L3 the export and Lira's summary read the balances once; L4 the known gap above; L5
more database tests, and an empty Matched tab names the filter.

**How to check:** open Invoices and Money in as Finance: the four figures match. Choose a month, then a client. Sign in as an operations manager:
Received says "Not shown". Tests: `tests/unit/billing/money-in-dashboard.test.ts`, `tests/rls/money-in-dashboard.test.ts` (also 1,005 invoices),
`tests/e2e/money-in-dashboard.spec.ts` (390px and 1440px).

#### 13.12 design: Costs

No migration, no new permission. `/app/costs` gets the dashboard format; logging, reversing, receipts, categories and every filter stay.

**What each figure is.** Two definitions of "costs" are live already, so each card says which one it is. None is new.

| Figure | Definition used | Differs from |
| --- | --- | --- |
| Total | **Costs logged** (7.1): `costLines` for the month, so spreads give the month's share, monthly costs count each month and reversals net out | Money overview's "Other costs", which adds materials from stores and office staff pay |
| Direct, Overheads | Costs logged, split as Money overview splits them (7.7 review M1): a cost at an office is an overhead. Direct + Overheads = Total | The old Costs tiles, which called an office's own cost "Direct". The number moves only for companies that log costs to an office |
| To rebill | **7.4's waiting list** (`rebillable_cost_inputs`): whole costs not yet on an invoice, dated in the month, before markup and VAT, with stock where the contract bills it | The old "Rebillable" tile: the month's share of every cost marked rebillable, billed or not. It stays, under "Show full breakdown" |

**Agreeing with Money overview.** Under the charts, "How this fits Money overview" adds up to that page's "Other costs" for the same month and site. The
whole company: costs logged + materials from stores + office staff pay. One client's site: costs logged there + materials + its share of overheads (which holds
office staff pay). Materials and pay appear only here, never in the cards. The figures come from `loadMargins` and `buildOverview`; if the parts didn't add up to that
page's figure, nothing would be shown. It needs no filter or a client's site only, and a role that opens Money overview. A part a role can't see is "Not shown",
and so is the sum.

**The page**
- One sentence, then Month, Category, Site, For and Rebillable as pills in the address (`site` is new; old links work). On a phone all but the first two are in "Filters".
- Charts: costs logged by month (6 months to the month) and by category. Then every cost, with View file and Reverse. "Show full breakdown" keeps the
  totals by category and by what they are for.
- "Log a cost" is a tab beside "Costs" and "Set up", so the figures come first.
- A site filter means costs logged to that site. Costs for a contract, client, person or the whole company aren't tied to one, and a line says how much that leaves out.

**Not shown, never ₦0:** To rebill needs Unbilled or Invoices (gone with Clients and billing off); Direct and Overheads need the reader to be able to tell an
office from a client's site when a cost is at one. A read that fails or is too long hides its figures and says so. Every list is read past 1,000 rows.

**Shared bar:** `FilterBar` takes the rest of a page's filters (`more`), so a phone has one "Filters" button. Timesheets uses it.

#### What 13.12 built

As designed, with no migration. The coordinator agreed the definitions before the build (22 Dec 2026).
- **Figures:** `src/lib/revenue/cost-dashboard.ts` (cards, what a site filter leaves out, to rebill, the fit), from one set of `costLines`.
  `src/server/revenue/cost-dashboard.ts` reads names, 7.4's waiting list and the fit as the signed-in person. The fit loads after the page, because it prices pay.
- **Direct + Overheads = Costs logged, to the kobo, under every filter:** each line is in exactly one of them.
- **Office costs:** the Overheads card says "Includes costs at your own offices". Filtered to an office, its costs are all overheads.
- **A site filter:** overheads tagged to no site aren't counted, and the page says how much is left out. At a client's site the Overheads card says "Not by site", not ₦0.
- **To rebill:** a cost by its own month, stock by the day it was issued. Materials are included and named in a line under the cards, because Costs logged has none. A category
  or For filter leaves them out (stock has neither) and the page says how much.
- **Office staff pay** is one figure, shown only when Money overview shows this reader its overheads. Otherwise it and the total are both "Not shown".
- **Past 1,000 rows:** names on this page, and the sites, clients, contracts, workers, items and stores Money overview reads. Past 1,000 sites an office could have
  counted there as a client's site.
- **Shared bar:** `FilterBar`'s `more`. Timesheets has one "Filters" button on a phone, and "More filters" in the bar on a wider screen.
- **Tests:** `tests/unit/revenue/cost-dashboard.test.ts`, `tests/unit/filter-bar.test.tsx`, `tests/rls/cost-dashboard.test.ts`, the October fixture in `tests/rls/margins.test.ts` (the
  fit to the kobo for the owner; nothing given away to an admin or ops manager), `tests/e2e/costs.spec.ts` and `timesheets.spec.ts`.

**Review fixes (money review of `d4c45c8`, 22 Dec 2026: the figures are right; no High or Medium, five Low):** L1 a site filter also says how much it leaves out of To rebill
(costs for a client or contract); L2 a role that hides Stores is told materials may be missing from To rebill; L3 the fit carries Money overview's marks ("Estimate", "Approved
days only"), and its sum is marked when any part is; L4 office pay with nothing in it says "None worked out yet" ("None this month" once the month's pay is settled), and a share
nobody could work out says "Not shared yet: no approved hours", never ₦0.00; L5 a cost logged between the two reads shows "couldn't be read" on To rebill, not an error page.

**Claude defaults under the owner's delegation, 22 Dec 2026:** (1) the Total is "Costs logged", with "How this fits Money overview" under it; materials and office pay are never in
the cards; (2) an office's cost is an overhead, as on Money overview, so Direct is lower than before for a company that logs costs to an office; (3) To rebill is 7.4's
waiting list: whole costs, before markup and VAT, materials included, so it isn't a part of the Total; (4) office pay the reader can't see hides the total with it; (5) what a
site filter leaves out is said, never shown as ₦0; (6) "Log a cost" is a tab, so the figures come first; (7) a month that hasn't started says "None yet" for To rebill.

#### 13.13 design: Projects

`/app/projects` gets the dashboard format. The project list, New project, My tasks and the empty screen stay.

**Filters** (in the address, narrowing only; every card, chart and row follows them)
- Status: All, Open (planning, active or on hold), then each status. Manager: Anyone, No manager, each manager. Client: All, Internal, each client
  (left out while Clients and billing is off). "More": Everything, Mine, Overdue, the list's quick filters of today. Old `?show=` links keep working.
- **Open** below means planning, active or on hold. Cards and charts count open projects; when Status is Done or Cancelled, the money
  covers that status instead. Internal projects count like any other. A cancelled project counts nowhere unless Status is Cancelled.

**Definitions** ("today" is the company's own day, `organisationToday`; the page uses Lagos's day now)
- **Open projects:** counted as the list's "Active" filter did, with the split under it ("3 active, 1 on hold").
- **Overdue tasks:** tasks of open projects with a due date before today that are to do, in progress or blocked (8.1's `isTaskOverdue`). Due today
  isn't overdue. A task waiting for another task still counts. Done and cancelled tasks don't.
- **Off track:** an open project past its end date, or (Advanced) with a target in use whose latest reading not since corrected is "Off track".
  Printed on the card: "Past the end date, or a target off track"; in Simple: "Past the end date". Overdue tasks have their own card, and the
  budget isn't part of the rule: some roles don't see spend, and two people would then read different counts. Amber isn't off track.
- **Budget:** the sum of each line's latest approved version, removals out (8.8). Waiting versions count nowhere; the card says how many wait.
- **Spend:** 8.4's actual cost to the end of this month: costs, materials and labour on released payslips. Approved hours not yet paid aren't in it,
  and the page says how many hours.
- **Budget used:** spend ÷ budget over the projects that have an approved budget, with both amounts under it. Projects with no approved budget are left
  out of both sides and counted in words. Over 100% reads "Over budget by ₦x", never colour alone, and the card always says how many projects are over. No budgets at all: "No budgets yet".
- **Hidden parts:** each part only for the roles 8.4 shows it to (admins see no labour; the Projects pack alone sees labour but not costs). A total
  that needs a hidden part is "Not shown" with the reason, never ₦0 and never a part-sum called spend. The table shows the parts the role does see.

**Charts:** budget against spend by project (two bars a project, a legend, amounts at the bars, 8 at most: the furthest over budget first, then the largest
budgets, with "n more in the table below"; table view), and the same projects' tasks by status (to do, in progress, blocked, done; cancelled left out), with the overdue count in words.

**Simple project tools** (the default: no budgets, no targets)
- Cards: Open projects, Overdue tasks, Off track (end date only), and "Cost so far" in place of "Budget used".
- "Cost so far" is the project page's own line (`costSoFar`): the parts the role sees, naming those left out ("Without labour"). First chart: cost so
  far by project. Nothing says budget or target, even when rows from an earlier Advanced period exist.
- No cost on any project: the chart gives way to one line with a link to Costs. No projects: today's empty screen alone, no cards.

**One read for every project (needs a migration).** `project_budget` answers one project a call, and each call works out every released payslip's paid
days for the whole company. The function behind the labour figure can't be called by a signed-in person. Proposed: one read-only function,
`project_totals(company)`, one row a project: budget, approved lines, lines waiting, costs, materials, labour, minutes not yet paid, targets off
track, and which parts are seen. Same role, area and own-pay-estimate checks and the same maths as `project_budget`; paid days worked out once and
each payslip split once over all its projects. No table, no write, `project_budget` untouched. An RLS test compares every figure with
`project_budget` for every project and every role. **Reviews:** money, and security for the new function.

**Fixed on the way:** the list's task read asks for 20,000 rows but the API returns at most 1,000, so a company with more tasks sees wrong
progress and overdue marks today. Tasks and projects are read in pages; an incomplete read hides the figures and says so.

**Tests:** unit (definitions, filters, hidden parts, over budget, Simple); RLS (equal to `project_budget`, roles, other company, Projects hidden or
switched off); e2e at 390px and 1440px. Never through Lira: no new tool.

#### What 13.13 built

As designed. The coordinator agreed the definitions, the function and its number before the build (22 Dec 2026).
- **Migration `20270106100000_project_totals.sql`:** two read-only functions, `project_totals(company)` (money) and `project_task_totals(company)` (task counts and targets off track); no table, no write, `project_budget` untouched. Refused to anon and the secret key;
  the same role, area and own-pay-estimate checks as `project_budget`, and a hidden part is null for every project. Task counts come from the database, so they aren't cut at 1,000 rows.
- **Figures:** `src/lib/project-dashboard.ts` (pure); `src/server/projects/totals.ts` reads. The money streams in after the tasks. If one read fails, only its own figures say so and the list stays.
- **Money covers** open projects, or Done or Cancelled ones when that status is chosen; always from a project's first day to the end of this month, as on its own page. A cost spread over
  later months counts only up to this one.
- **Budget used** says how many projects are over budget, so one project's saving never hides another's overrun. Notes under the cards: projects with no approved budget and what they
  have spent, budget changes waiting, approved hours not yet on a released payslip.
- **"Show full breakdown":** costs, materials, labour, spend and budget for each project, with only the parts the role sees.
- **Shared parts:** `PairChart` (two bars a row, with a key) and `ChartCard` tables with more than one figure column.
- **Past 1,000 rows:** the project list, its client names, "my projects", and the client, contract and site choices on the new and project pages.
- **Tests:** `tests/unit/projects/dashboard.test.ts`; `tests/rls/project-totals.test.ts`; every figure against `project_budget` for each role in `tests/rls/project-budget.test.ts`, and at each step
  (reversal, late days, arrears) in `tests/rls/project-labour-engine.test.ts`; `tests/e2e/projects-dashboard.spec.ts`.
- **Timing** before the review fixes (local database, 200 projects, 500 workers, 12 released pay runs, 130,000 approved days): 2.7 seconds for the whole company; `project_budget` takes 1.5 seconds for one project on the
  same data. Most of it is working out which days each payslip paid.

**Review fixes (security review of `b4c2ba6`, 22 Dec 2026: no High or Medium, four Low):** L1 if the figures can't be read while Show is Mine or Overdue, the list isn't narrowed and
the page says so; L2 the read's time is logged, with nothing about the company; L3 database tests with Projects, Costs and Stores switched off for the company, and a session that has
ended; L4 the migration and project-state warn that `project_budget` and `project_totals` must change together. Lira's two project cards read the project list in pages too.

**Review fixes (money review, 22 Dec 2026: every figure right, no High, one Medium, five Low):** M1 task counts, due dates and targets off track moved to `project_task_totals`, so a slow or
failed money read hides only the money, and the security review's L1 note applies only when the tasks can't be read; L1 the card says "Over 100%" or "99%", never "100%" of a budget
that is over or not yet all spent; L2 a hidden part is named in the cost chart's line and its table; L3 the breakdown has the period line and "Total, open projects"; L4 a note says pay for
days not on a project isn't here; L5 `tests/rls/project-totals-random.test.ts` compares every figure with `project_budget` on three made-up companies from fixed seeds (about 10 seconds).

**Follow-up:** `project_totals` and `project_budget` work out every released payslip's paid days on each call, and signed-in reads stop at 8 seconds. The two share
`private.payslip_paid_days`, which the migration now plans for the company asked about (the same query, only sooner): with 391,500 approved days, 36 released runs and 500 workers
the money read took 5.4 seconds (8.8 to 9.4 before) and `project_budget` 4.0 (7.7 before); `project_task_totals` took 7 ms. Planned for an average company, the same read could
take minutes in a database of many small companies. Once the logged read ("projects dashboard: totals read") passes 4 seconds for a company, store each released payslip's split
by project. `project_budget` has the same limit.

**Claude defaults under the owner's delegation, 22 Dec 2026:** (1) **off track** is an open project past its end date or (Advanced) with a target off track; overdue tasks and the budget
aren't part of it (**flagged for the owner**; the rule is printed on the card); (2) cards and charts count open projects unless the status is Done or Cancelled; (3) projects with no
approved budget are left out of Budget used on both sides, and named in words; (4) spend is what is paid or logged, so approved hours not yet paid are said, not added; (5) a total that
needs a hidden part is "Not shown", and the breakdown shows the parts the role does see; (6) with Simple tools the money card is "Cost so far", with the hidden parts named.

## Order

13.1 first, on top of 12.0. The rest after Phase 12 wave 1, because they change the same screens: 13.2, 13.3, 13.4, 13.5, 13.6, then 13.7
and 13.8. The dashboards (13.9 to 13.13) follow 13.4, which builds their shared parts. One merge at a time, CI green, reviews addressed.

### 13.14 and 13.15 One company per tab, and the server's own refusal (small)

Someone who manages two companies could switch in one tab while another tab still showed the first: a page could then draw company B's figures under a top bar
saying A, and a save could land in B. One pull request, one review.

#### What 13.14 and 13.15 built

No migration; no page, form or action was edited. Nothing changes for someone in one company.

**On screen (13.14), `CompanyWatch` in the /app layout:**

- **Mixed tab:** the top bar and the page each say which company they were drawn for. When they differ, both are drawn again, once, with a note "You switched to <company>". If
  that doesn't bring them together, the note offers a reload.
- **Tab left behind:** once the browser is in another company, the tab says "This page is for <A>. You're now in <B>, so nothing can be saved here." Looked at when another tab switches
  (where the browser tells pages), when the tab is used again and at every save.
- **A form is stopped before it starts**, so what was typed stays. The person switches back to A and presses save again, or goes to B. Nothing is kept back and nothing is ever sent by itself.
- **A button's action goes out and the server refuses it**, so nothing can block the actions after it; signing out always works.
  Team chat's background reads are refused the same way but open no "Nothing was saved": chat names its person and company itself.
- **A company this tab doesn't know** (joined in another tab, or one the person was removed from): saves stop, the tab is drawn again once, then a note.
- **How the page knows:** `mo_org_open`, a readable copy of the httpOnly choice of company: the id only, same Secure and SameSite settings, set and removed with it
  (`src/server/identity/company-choice.ts`) and put right by `src/proxy.ts` on any page read where it says something else. The server never acts on it.
- **`POST /app/switch-company`:** the company menu's own check of the person's memberships, same origin only, without leaving the page.

**On the server (13.15), the check that decides:**

- Every request that could save something from /app carries `x-mo-company`, the company the page was drawn for, added in one place.
- **`getSession()`** gives a request made for another company than the active one no company at all. Every manager action and route reads its company there and already refuses someone with
  none; `mutate()` says why: "This page is for another company than the one you're now in. Nothing was saved." `tests/unit/server-entry-areas.test.ts` lists every entry point that
  goes another way (signing in, signed-out pages, the worker app, the admin portal).
- **It only refuses.** Nothing ever runs in the company the header names, so changing the header gains nothing.
- **Old tabs:** no header is allowed for now, and logged as `company.header_missing` with no ids. Refusing them is a later decision.
- **Reads:** the bell's list isn't read on a tab left behind (it already names its company, #281). Links and downloads carry no header; a record of A isn't found while in B, and signed report links are bound to the person and company.
- **Worker app:** untouched. It has no gate and its actions read the worker session, so a queued punch is never refused by this.
- **While switching or signing out** the page sends `none`, which is never the active company, so a save pressed meanwhile is refused; the switch and the sign-out need no active company. If
  either fails, the page counts again after 3 seconds.

**Known limits:** the few actions that don't go through `mutate()` (showing a bank account number in full, confirming alone, a bank name check, Lira's Confirm) refuse with their own "your role
can't" or "sign in again" words; the page's own note gives the real reason.

## Owner decisions (21 Dec 2026)

1. Build and merge Phase 13, 13.1 first: yes.
2. A rota may start before rates are agreed: yes.
3. An owner or Finance may mark an invoice paid by hand: yes, with the limits above.
4. Simple mode shows the short profit sum: yes.
5. The one word is "Rota".

Later, not now: a one-off invoice with no contract; the worker app in Pidgin, Hausa, Yoruba and Igbo (paid translation).
