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
