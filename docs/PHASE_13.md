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

### 13.3 One set of words (small)

"Rota" everywhere, never "Roster". Page titles match the menu. "Work Units", "Mapping incomplete", "Phase 6 works it out", "coming soon",
"punch" and similar go. A test refuses the old words on screen. Emails, help pages and Lira's words included; database names unchanged.
Build with or after 12.5, which touches the same words.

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
