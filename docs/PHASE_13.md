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

**What 13.2 built** (branch `slice/13-2-pay-run`; no migration, and no approval, release, bank-file, own-pay or bank-detail rule changed: the
screen explains, the database still decides).

- **Whose turn** (`src/lib/payroll/run-turn.ts`, pure; facts read under the viewer's own row-level security by `src/server/payroll/run-turn.ts`).
  The top of a run and of its payslips says whose turn it is, what they do next (one button) and by when. A run opened without `?step=` opens at
  that step and the address then says so; every step and every old link still works. Other people are named by role ("Waiting for Finance to
  release", "someone else in Finance"), never by name and never which of them is unconfirmed.

  | The run | Whose turn | Opens at |
  | --- | --- | --- |
  | Draft, out of date | Whoever prepares: recalculate | Pay period |
  | Draft with problems | Whoever prepares: fix, then check | Problems |
  | Draft, nothing left | Whoever prepares: submit | Approve |
  | Returned | Whoever prepares, with the reason | Pay period |
  | In review | Someone who may approve and didn't change it | Approve |
  | In review, but its inputs changed since | The approver returns it; it can't be approved as it is | Approve |
  | Approved | Make the file, then download and upload it, then someone else releases | Pay |
  | Approved, a reversal waiting | On hold until the reversal is decided | Pay |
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
  the approver is told to return it, HR to recalculate it, and Check loses its tick. The check row is the database's own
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
8. The preview sentences for a bank file and a release no longer print its security code; it is under File details.

How to check on the preview: prepare a month as HR, open the run from Pay staff, clear the problems and submit; as Finance open the same link, read the
comparison, return it with a reason, then approve the second time; as the owner make and download the file; as Finance release it.
Tests: `tests/unit/payroll/run-turn.test.ts` (every status, kind and 13.1's teams), `run-compare.test.ts` (the golden month to the kobo),
`problem-words.test.ts`, `tests/rls/run-turn.test.ts` (each role against the database's answers), `tests/e2e/pay-run-turns.spec.ts` (1440px and 390px).
Own security and money check (22 Dec 2026): no new write, table, function or secret-key read; the comparison and turn are read only by those who
already see every payslip on the run; no figure is worked out in floats.

### 13.3 One set of words (small)

"Rota" everywhere, never "Roster". Page titles match the menu. "Work Units", "Mapping incomplete", "Phase 6 works it out", "coming soon",
"punch" and similar go. A test refuses the old words on screen. Emails, help pages and Lira's words included; database names unchanged.
Build with or after 12.5, which touches the same words.

### 13.4 Money overview (medium)

Opens with one sum: billed, less wages, less other direct costs, less share of overheads, left over; then sites losing money; then today's
tables under "Show full breakdown". Says "Estimate" when pay isn't released, and stops the sum where a role can't see further. **Simple mode
shows the sum** (changes a Phase 11 choice). Costs and Stores put the daily form first and set-up in its own tab. **Reviews:** money.

### 13.5 People (medium)

One "Add or invite" menu for Onboard, Details and Invite, with a line under each. A site on the Add person form. "Not set: site, manager"
instead of "Mapping incomplete". Tabs on the person page: Overview, Pay and bank, Time and leave, Documents, More. **Reviews:** security.

### 13.6 Home, invoices, contracts, settings (medium)

One checklist open at a time, others one line each; a "payments to match" row on Home. One "New invoice" button over the routes that exist
today. A draft contract leads with its next unfinished part; expert fields under "More". Company settings split into Company details, App and
features, Attendance, Lira; "Invoice settings" and "Your Metalira plan". Home offers to turn on Lira (off until the owner says yes).

### 13.7 Rota before rates are agreed (large)

An owner enters a site, shift times and how many people, and publishes; workers clock in and are paid. For billing those days wait as "No
rate agreed yet": never invoiced, and never at ₦0. When rates are agreed the days are priced by the rate in force on each day, and the past
is never re-priced silently. **Detailed plan before building. Reviews:** money and security.

### 13.8 Mark an invoice paid by hand (large)

Owner, super admin or Finance records date, amount and method. The invoice reads "Paid, entered by hand, not yet seen on a statement" and reminders
stop. Money in shows hand-entered payments as a separate total. When the statement arrives the bank line is linked to the entry and never
counted twice. Entries are append-only; a mistake is reversed with a reason. Never through Lira. Metalira still never holds or moves
money. **Detailed plan before building. Reviews:** money and security.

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

## Order

13.1 first, on top of 12.0. The rest after Phase 12 wave 1, because they change the same screens: 13.2, 13.3, 13.4, 13.5, 13.6, then 13.7
and 13.8. The dashboards (13.9 to 13.13) follow 13.4, which builds their shared parts. One merge at a time, CI green, reviews addressed.

## Owner decisions (21 Dec 2026)

1. Build and merge Phase 13, 13.1 first: yes.
2. A rota may start before rates are agreed: yes.
3. An owner or Finance may mark an invoice paid by hand: yes, with the limits above.
4. Simple mode shows the short profit sum: yes.
5. The one word is "Rota".

Later, not now: a one-off invoice with no contract; the worker app in Pidgin, Hausa, Yoruba and Igbo (paid translation).
