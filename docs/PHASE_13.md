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

**What 13.1 built** (branch `slice/13-1-checklists`, on top of 12.0; no migration, and no approval, release, bank-file or
bank-detail rule changed: every screen explains earlier, the database still decides).

- **One check for "can this team release a run?"**: `payrollTeam` in `src/lib/setup/readiness.ts`. It seats real members in the four parts of
  a run (prepare, approve, make the bank file, release) by the database's rules, so nobody who prepared a run approves or releases it and nobody
  who made its file releases it; unconfirmed Finance may make the file but not approve or release; a role that hides Payroll takes no part.
  The payroll checklist, Home, Lira's `setup.progress`, the Pay staff page and the run's Submit step all use it. When it can't be done they
  say what to do: "Add a Finance person or a second owner", "Confirm your Finance person" or "Show Payroll to your Finance person" (HR, who
  can't open Team, sees "Ask an owner to…"). When it can, they say who does what.
- **Proof**: `tests/rls/payroll-team.test.ts` tries every member of each team in every seat through the real functions (create, save,
  acknowledge, submit, approve, make and download the file, release) and compares that with the check as each member reads it (all eight pass, 21 Dec 2026).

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

- **Setup checklist**: "Say who you need and what you charge" (between people and the roster) opens the first unfinished part of the draft contract,
  from the activate page's own checks; "Get workers onto the app" (before the first clock-in) gives the number not invited. With Clients and
  billing off the first reads "Say who you need", opens the office's posts and never mentions a contract, client or charge.
- **Payroll problems**: each person missing a pay rate, bank details or an RSA PIN is a link to that section of their page (the first three, then
  "and N more"), and each problem on a run has its link too, for those who can open People. Lira still gets names and plain screens only.
- **Last safe day for bank details** (`src/lib/payroll/bank-cutoff.ts`): on the checklist, the run's problems and People > Approvals, from the
  72-hour hold every worker's change has. Once it has passed, it says so, and whether today's approval can still make pay day.

Claude defaults under the owner's delegation (21 Dec 2026):

1. The last safe day is pay day less 4 calendar days, so details approved at any hour of it are in force before pay day begins. The 7-day hold is
   only for the company's own account, so it is never used for a worker.
2. "Get workers onto the app" counts active people with no PIN and no unused invite in date (an expired invite counts as not invited). It is done
   when nobody is left, or at the first clock-in.
3. "Say who you need" is done once the company has an open post or has ever published a roster, so closing posts later never brings it back.
4. A contract's unfinished parts are named in this order: headcount, rates, then site, billing contact and dates.
5. The team message names nobody, and never says which member is unconfirmed or whose role hides Payroll.
6. The team notice on Pay staff and Submit shows only while a run can't be finished; if the check can't be read it shows nothing and blocks nothing.
7. Submitting is still allowed while the team can't finish (as before): the run waits, and adding a person later finishes it.

How to check on the preview: a company with one owner and one HR person shows the approver step open on Home and the notice on Pay staff; adding a
Finance person ticks it. Own security and money check (21 Dec 2026): no new write, table, function or secret-key read; reads run under the viewer's own row-level
security; names, person links and record ids only where People already opens, and never to Lira; no amount or account number added. Independent
security and money reviews are still to run.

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

## Order

13.1 first, on top of 12.0. The rest after Phase 12 wave 1, because they change the same screens: 13.2, 13.3, 13.4, 13.5, 13.6, then 13.7
and 13.8. One merge at a time, CI green, reviews addressed.

## Owner decisions (21 Dec 2026)

1. Build and merge Phase 13, 13.1 first: yes.
2. A rota may start before rates are agreed: yes.
3. An owner or Finance may mark an invoice paid by hand: yes, with the limits above.
4. Simple mode shows the short profit sum: yes.
5. The one word is "Rota".

Later, not now: a one-off invoice with no contract; the worker app in Pidgin, Hausa, Yoruba and Igbo (paid translation).
