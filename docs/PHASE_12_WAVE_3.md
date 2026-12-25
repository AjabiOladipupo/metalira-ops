# Wave 3: pay and time for more kinds of work

**Status: Batch A (3.1 and 3.2) approved by the owner, 24 Dec 2026 ("Approve batch A", "Yes to your recommendations"): the recommended answer to all eight decisions below. Batch B (3.3, 3.4, 3.5) approved with merging, 25 Dec 2026 ("Start wave 3b, merge approved"); Batches C and D (3.6 to 3.11) approved with merging, 25 Dec 2026 ("Start wave 3c and 3d", "Approve and merge"). Retention stays 12 months (owner, 25 Dec 2026: "12 months is fine from our end"). Merging waits for the owner's own yes. 3.2 pays claims with salary only after the accountant answers questions 1 and 2 (answered 24 Dec 2026, as the owner reported it: docs/RULES_NIGERIA.md; built).**

Wave 3 makes the app fit organisations whose pay and time are less standard than "monthly salary, fixed shifts".

## The slices

| Slice | What your customers get | Size | Waits for |
|---|---|---|---|
| **Batch A: build first** | | | |
| 3.1 Shift swaps and open shifts | Workers offer and claim shifts; a manager approves | Medium | Nothing outside |
| 3.2 Expense claims | Staff send a receipt and get paid back with salary | Medium | Accountant |
| **Batch B: everyday time** | | | |
| 3.3 Half days and leave that builds up | Half-day leave; leave earned month by month | Medium | Lawyer |
| 3.4 Shared clock-in tablet | One tablet at the gate for people without a smartphone | Medium | Privacy update |
| 3.5 Breaks and overtime rules | Break records; each company sets its own overtime rules | Large | Lawyer |
| **Batch C: more kinds of pay** | | | |
| 3.6 Named allowances | "Night allowance", "Hazard allowance" and so on, not just four parts | Large | Accountant |
| 3.7 Pay grades | Grade and step tables: put a person on Grade 4 Step 2 | Medium | 3.6 |
| 3.8 Health plan register and pension files | Who is on which HMO plan; files in each pension manager's layout | Medium | Sample files, adviser |
| **Batch D: only when a customer asks** | | | |
| 3.9 Weekly pay | A second pay cycle | Large | Tax adviser |
| 3.10 Contractor payments | Pay contractors by bank file | Large | Accountant |
| 3.11 Splitting a person's cost | Share one salary across grants or projects | Medium | Nothing outside |

The earlier outline had seven items. I split the large ones, so each slice can be approved, tested and released on its own.

## Rules for every slice

- **Off until a company switches it on.** Nothing changes for a company that doesn't use it.
- **Money in kobo, rates dated, payslips never edited**, as now.
- **A second person** wherever money moves or a bank detail changes. Nobody approves their own request.
- **Lira never approves or pays.**
- **A money review** for anything that touches pay, and a security review for anything that touches access.
- **No new Nigerian tax or legal rule is assumed.** Where an answer is missing, the slice waits or offers editable choices marked "confirm with an adviser".

---

## Batch A

### 3.1 Shift swaps and open shifts

**Example:** Ibrahim can't do Friday night. He offers the shift in the worker app. Musa, who is free and already works that site, asks for it. The supervisor taps Approve. The rota and both phones update.

- **Two ways in:** swap or give away your own shift; or claim an open shift the manager has posted.
- **Who can claim:** only people already mapped to that site, who are free and not on leave. The same checks as the rota today.
- **Who decides:** the person's line manager, or anyone who can change that rota now. Never the person asking.
- **Pay and billing** follow whoever actually clocks in. Before approving, the manager sees if it creates an extra shift that costs more.
- **Cut-off:** no requests once the shift has started. Each company sets how many hours' notice it needs.
- **Notices:** in the app and by email.
- **Not included:** automatic approval, and swaps between sites the worker isn't mapped to.

#### What 3.1 built (24 Dec 2026)

Migration `20270113100000_shift_swaps.sql`. Off until a company switches it on (Rota > Swaps and open shifts), with the notice in hours (12).

- **Worker app** (`/m/swaps`, from My shifts): give away or swap one's own published shift; ask for a colleague's or an open one; for a swap, pick the shift given in return, and the first worker accepts.
- **Manager app** (`/app/roster/swaps`): switch and notice; requests with Approve and Decline; post and take down open shifts. Home shows "Shift requests"; approvers are emailed.
- **Same checks as the rota:** approval takes people off and puts them on with `private.remove_assignment` and `private.assign_worker_to_shift`, as the manager. Offers and previews make the same writes and roll them back. Added on top: mapped to the site, notice, not started, nobody clocked in.
- **Published rota:** approval publishes a new version that changes only those shifts; unpublished edits stay unpublished.
- **Cost:** "Costs more" is flagged when a monthly-paid person gets more shift days that week than the company's working week, or a monthly-paid person gives a shift to someone paid by the day or hour. Owners, HR and Finance with Payroll shown also see about how much (at least, where there is a public holiday), from the pay in force on that day. Who it is, and whether it is a sixth shift or a paid day, is told only to those who may name a pay type (slice 12.9: owner, HR, Finance); admins, line managers and operations managers see "Costs more: this change adds pay that week."
- **Review fixes (24 Dec 2026):** a worker refused because of a colleague is told only "Your colleague can't take that shift"; asking again for the same shift within a day emails nobody, and swap emails stop at 15 a company a day (in the app after that); approval refuses a shift whose hours changed since it was offered.

Claude's defaults (for the owner to confirm or change):

1. Switch and notice are changed by the owner, super admin, admin or operations manager.
2. Approving needs the right to make that change on the rota today for every person in it. So a line manager approves only when everyone involved is their own; otherwise operations or an admin does.
3. The notice applies to offering and asking for a swap or give away. An open shift can be asked for until it starts. Approval is allowed until the shift starts.
4. Give aways can also have several askers, and the manager picks.
5. A swap is started by offering one's shift; the colleague answers with one of theirs. Nobody sees a colleague's rota.
6. Open shifts can be posted only for a published week.
7. A colleague's offer is told in the app only, not by email, and once a day for the same shift, so one person's taps can't use up the company's daily email allowance.
8. The extra-shift flag counts client sites and own places where the rota decides pay; office days on usual days never count. It does not compare two daily or hourly rates.
9. A worker can have at most 10 offers and 20 requests open.

Not built: screens for a manager's own linked shifts (My time), and no Lira reads or cards.

How to check: switch it on, publish a week with one person on a shift, sign in as that worker and a colleague at the same site, offer, ask, approve.

### 3.2 Expense claims

**Example:** a field agent pays ₦4,500 for transport. They photograph the receipt. The manager approves it. It appears on the next payslip as a separate "Expenses repaid" line.

- **Claim:** amount, date, category, what it was for, photo of the receipt. From the worker app or the manager app.
- **Approve:** the line manager, then Finance for amounts above a limit the company sets. Never your own claim.
- **Pay:** with the next pay run, shown apart from salary. No separate payment file in the first version.
- **Records:** an approved claim appears in Costs by itself, tagged to the site, client or project. It can be billed to a client where your contract allows, using what's already built.
- **Protection:** the same receipt photo can't be claimed twice; a claim can't change after approval (a correction is a new line).
- **Not included:** cash advances, company cards, mileage rates.

### What 3.2 built (24 Dec 2026)

Migration `20270113110000_expense_claims.sql`. Off until an owner or super admin switches it on (Settings > Expense
claims); no existing payslip, run or screen changes until then.

**Claim.** One's own only, from the worker app (Me > Expenses) or a linked manager's My expenses: amount, date (today or
in the last 12 months), kind (fixed list), what for, optionally one's site, and a photo. The photo's type is read from
its bytes, camera data is removed, and it goes to the private `expense-receipts` bucket. The same photo (by fingerprint)
can't be on two live claims; a new photo of the same paper receipt is not detected, so approvers are told when another
claim has the same amount and date.

**Approve.** The line manager (an owner or super admin can stand in); above the limit (₦50,000 by default, fixed when
the claim is sent) a second, different person: owner, super admin or a Finance access an owner has confirmed. Never
one's own (employee record, linked login or the record's email). The approver ticks that it was a business expense and
not more than the receipt; the tick is stored. Claims and answers are never edited.

**Costs.** Final approval writes a one-off cost (category "Expense claims"), tagged to the claimant's site, no site, or,
for people who log costs, a client or project, with "Bill this to the client" (7.4's rules from there). Cost writers can
move it later (a reversal and a new cost). Cancelling an approved claim reverses its cost.

**Pay.** On the next regular run, or a final-pay run: one "Expenses repaid" line a claim (`payslips.expenses_kobo`,
line kind `reimbursement`, source `expense_claim`, one standing payslip a claim). Net pay grows; gross, PAYE, pension,
NHF, NSITF, ITF, employer cost, the one-third limit and the minimum-wage check don't. A draft takes every approved claim
no other run holds; a submitted run keeps only its own, so a later approval waits. Discard and reversal free the claim;
a person left off payroll keeps it waiting. The bank file uses net pay. The payslip (screen and PDF), the run page, the
accountant pack (an extra column only when there are expenses) and the pay estimate (shown apart) say so.

**Lira** never sends, approves, cancels or pays a claim.

**Review fixes (money and security, 24 Dec 2026).** Someone who left is taken into the next monthly run while an
approved claim of theirs waits; final-pay and missed-worker runs take their people's claims back from a regular draft
(marked to be worked out again). An owner or Finance records an approved claim as **Paid outside payroll** (never their
own, with a reason; the cost stays; no undo), and the card warns those who read payroll when the person has left or is
left off payroll. The cost says only "Expense claim, <kind>": never a name or the claimant's words, since a rebilled
cost prints on the client's invoice. A claim's cost can't be reversed on the Costs page. The Submit step says how many
approved claims aren't on the run. Runs keep `expenses_kobo`, so their net rule stays strict. A receipt photo is deleted
only when the database refuses it; the switch and the person's record are checked before uploading; a daily sweep
removes photos with no claim.

**Claude defaults (owner delegation):** the switch and limit are owner and super admin only; a claim up to ₦10,000,000,
30 a day a person; HR reads all claims but doesn't approve; admins don't read them; the cost is tagged "no site
(overhead)" when the claimant named none; switching claims off stops new ones only (approved ones are still paid).

**Not covered:** cash advances, cards, mileage; email or push notices to approvers (they see it on Home).

---

## Batch B

### 3.3 Half days and leave that builds up

**Example:** Amina takes Friday afternoon off: half a day comes off the balance. A new joiner earns leave each month instead of getting nothing until month 12.

- Leave is counted in whole days today. This adds half days.
- Each company chooses: all at once each year (as now), or a share each month.
- Existing balances don't change when a company switches this on.

#### What 3.3 built (25 Dec 2026)

Migration `20270114100000_half_days_accrual.sql`. Everything is off until the company switches it on in
[Settings > Leave] (owner, admin or HR; never through Lira). With all three left alone, nothing changes.

**Settings.** `organisations.leave_half_days`, `leave_accrual` (`yearly` or `monthly`) and `leave_borrow_days`
(days that can be taken before they are earned; empty: none), changed only through `set_leave_rules`, audited as
`leave.rules_changed`.

**Half days.** One date, morning or afternoon, on a leave type counted in working days (refusals MLHF1 to MLHF3).
Day columns are `numeric(5,1)` with a halves check, and the database does the arithmetic. The worker app, Lira's
request card, lists, notices and the rota show which half. A half day keeps the shift on the rota, doesn't block
a new shift, doesn't mark the person on leave at the gate, on the team board or on the timesheet, and opens no
shifts at approval. One live request a date, so a morning and an afternoon are one whole day.

**Pay.** A half-day item carries `half` into the payroll inputs (nothing is added for whole days). Unpaid or
part-paid half days take half a day's pay, on the run, in arrears, and in refunds (line by line, as before).
Pay in lieu of untaken leave takes half days.

**Leave that builds up.** A person's year runs the way it started: the grant row says whether it accrues, so
switching changes no balance. Switching first grants this year, the old way, to everyone not yet granted. A
monthly year credits a share on the 1st (a joiner's first on the start date), whole days, reaching the same
total by December. A request may use what will be earned by its first day, plus the company's cap, without
leaving a later booked or waiting request short. At final pay HR sees days taken before they were earned and
their value at basic pay; nothing is deducted by itself.

Claude's defaults (for the owner to confirm or change):

1. A month's share is earned at its start, rounded down to whole days.
2. The cap counts days beyond what is earned by the leave's first day, never beyond the year's days.
3. A half day has no time of day: morning or afternoon is a label for people.
4. A rotation worker's day with approved half-day leave is never deducted as a day off.
5. Switching back to yearly leaves a monthly year building up until 31 December.
6. A version of a type's days that starts mid-year still adjusts a monthly balance in one step, as before.
7. Lira's fill-and-approve card leaves every day with half-day leave for a person ("half-day leave: check by
   hand") and the adjust-day card refuses it; the database refuses filling or adjusting such a day too.
8. HR may adjust by half days once half days are on, or to put right a half already in the ledger.

Checked, no change: `private.labour_off_days` (labour cost reporting only) leaves a day with any approved leave
out of unworked days as before, and no pay reads it; `private.payroll_leave_days` asks about dates with no
shift, and the half weight is applied by the engine to whichever dates count.

Not built: half days at the start or end of a longer request; a timesheet note for a half day (a late or early
flag can show on the worked half); e2e tests of the new screens.

How to check: in Settings > Leave switch on half days, ask for half a day in the worker app, approve it, and look
at the balance, the rota and a draft payroll run.

### 3.4 Shared clock-in tablet

**Example:** a tablet at the factory gate. A worker types their staff ID and PIN, the tablet takes a photo, and they're clocked in.

- A manager registers the tablet to one site; it works only there, and can be switched off remotely.
- Works with no network, like the phones.
- Supervisors can already clock in their crew; this lets workers do it themselves.
- **Risk to accept:** a PIN can be shared. The photo lets a manager check.

#### What 3.4 built (25 Dec 2026)

Migration `20270114110000_shared_tablet.sql`. Off until an owner or admin switches it on (Settings > Clock-in tablets); Shifts must be on. A company that leaves it off sees only the Settings card.

- **Set up:** an owner, admin or operations manager adds a tablet to a site and gets a code (once, 30 minutes, 10 tries in 15 minutes from one address). The tablet (`/m/tablet`) gets a 256-bit secret in an HttpOnly cookie; the database keeps its hash. Switching off is immediate and final.
- **Clocking:** staff ID and PIN, the location and photo notices, a photo (clock-in only), done. The PIN is checked by the worker app's own counting, 15-minute lock and company cap (a lock set at a tablet never counts towards a hold); each tablet also has its own limit (15 wrong PINs, 100 tries in 15 minutes).
- **One set of rules:** the punch is made by `private.record_punch` itself. `record_tablet_punch` (secret key only) names the worker for that one transaction, so no session is ever opened for them. Three lines read that name (`record_punch`, `my_clock_worker_in`, `accept_worker_consent`); keep the "3.4" lines if any of them is redefined.
- **Only its site:** a punch that would belong to another site (a shift elsewhere, or a clock-out for a clock-in elsewhere) is refused.
- **No network:** the punch waits in the same queue as on phones. The PIN is sealed to a per-tablet server key (not stored anywhere; derived from the server's key). It is checked when sent, so a wrong PIN typed offline is listed under "Not recorded".
- **Seen by managers:** Settings lists tablet clock-ins with photos, and refusals; a timesheet day says "on a tablet".
- **Not changed:** pay, timesheet rules and flags treat these as the worker's own punches.

Claude's defaults (for the owner to confirm or change):

1. Owner, super admin and admin switch it on; they and the operations manager add and switch off tablets; HR reads.
2. A company can have 30 tablets.
3. Switching a tablet off loses clock-ins still waiting on it.
4. The photo is asked at clock-in only (a clock-out keeps no photo, as on phones). If the camera fails the person can clock in without one; the day is flagged "No selfie".
5. The tablet shows no name after clocking, only the time.
6. A wrong PIN on the tablet counts towards the same 15-minute lock as the worker app, so guessing at a gate can lock a person's sign-in for 15 minutes. A lock is left out of the day-long hold only when the try that set it was made at a tablet; one set by a try on a phone counts as before. A clock-in sent from the queue while the person is locked is refused and listed, not tried again.
7. A tablet clock-in counts as that person's latest "app sign-in".

How to check: switch it on, add a tablet to a site, open `/m/tablet` on another browser and type the code, clock in a worker who has a PIN and is on the rota or mapped there.

### 3.5 Breaks and overtime rules

**Example:** a company deducts a one-hour unpaid break from a 12-hour shift, and pays overtime at 1.5 times after 8 hours.

- Breaks recorded by clock, or taken off automatically.
- Overtime rules per company: after how many hours, and at what rate. Dated, so past pay never changes.
- **Today's rule stays the default** (overtime is time past the end of the rostered shift, at the normal rate).

#### What 3.5 built (25 Dec 2026)

Migration `20270114120000_breaks_overtime.sql`. Everything is off until an owner, super admin or HR saves rules in
Settings > Breaks and overtime (never through Lira). A company with no rules gets the same minutes, pay, bills and
screens as before. Rules are dated versions from tomorrow at the earliest, so days already worked and past payslips
never change.

**Breaks.** Not recorded (default), clock out and in (Start break, End break on the clock screen), ask at clock-out
("Did you take your 1-hour break?"), or take off automatically. Phone records go through the offline queue. The
timesheet refresh takes the unpaid break off worked minutes, then overtime (`break_minutes`, `break_state` on the day).
A paid break, and minutes a manager typed by hand, are left alone. Clocked: only finished start-end pairs count. Asked:
nothing comes off without a yes. A manager can record "taken" or "not taken" with a reason, which decides over the
worker's record (never on their own day, pending or disputed days only). My hours shows the break taken off.

**Billing.** By default a client billed by the hour is billed the time on site, breaks included, as before. The company
can choose paid time, and then unpaid breaks come off billed hours. Shift and visit rates are unaffected.

**Warnings.** Rota and Timesheets: more than 6 days with no 24 hours off, and shifts over the company's day or night
cap; Timesheets also: no break on a long day, or said or recorded as not taken. They only warn; with "refuse longer
shifts" on, a new rota assignment over the cap is refused (MLWR5).

**Overtime.** Optional "after N hours in a day" instead of after the rota shift, and optional rates for working days,
rest days (not one of the person's working days, or an extra sixth shift) and public holidays. Worked out in the pay
engine by the day worked, for runs, arrears and the worker's pay estimate. Empty fields: overtime rate from Payroll
rules and holiday pay as before. Timesheet overtime minutes and client bills are not changed by these.

Claude's defaults (for the owner to confirm or change):

1. Night shift: starts at 6pm or later, before 5am, or ends the next day.
2. The weekly rest warning looks for any run of shifts over 6 days with no 24-hour gap.
3. With an hours threshold, a monthly-paid person is paid overtime for hours past it even inside the rota shift
   (a 12-hour rota shift after 8 hours pays 4 hours).
4. A company holiday rate replaces "overtime rate x holiday pay" for that date.
5. Automatic deduction needs no confirmation beyond choosing it; the screen says to ask an adviser.
6. Client bills keep the time on site unless the company says otherwise.
7. A break record added after a day is approved changes nothing until the day is reopened.
8. Lira's fill-and-approve counts a day's break as time on site, so it never fills a break back. A day it does fill
   gets the rota hours less the break in "auto" mode, the full rota hours otherwise (the card says so). The one-day
   adjust card still sets the full rota hours.
9. "Well over" the company's break is more than 15 minutes over.

Not built: the break question on the shared tablet and for supervisor crew clock-ins (those days show "No break
recorded" and a manager records them); time-off-in-lieu tracking; Lira reads.

**Review fixes (money and security, 25 Dec 2026), same migration.** Only someone who corrects timesheets records a
day's break (the database applies the correction's own gate: never a crew supervisor, another manager's person or one's
own day). Public holiday work is never split by the hours threshold. One break answer a clock-in, no worker records on
an approved or rejected day, at most 10 records a clock-in. A clocked break ends at the clock-out at the latest; one
more than 15 minutes over the company's break is flagged and only the company's break comes off. The break must be
shorter than the shift that needs it, and an asked break comes off only on a day that long. A break taken off overtime
goes back to overtime on an on-site bill, and a day the break ate entirely is still billed. Lira fills an "auto" day to
the rota hours less the break, and its card says when clocked or asked breaks aren't taken off a filled day. The swap
cost preview uses the company's overtime rates and threshold. Settings warns when the holiday rate is below today's.
Who saved a version is shown only to owner, super admin, HR and Finance.

How to check: set breaks to "Take off automatically" from tomorrow, clock a 12-hour shift tomorrow, and open
Timesheets and a draft pay run.

---

## Batch C

### 3.6 Named allowances

**Example:** guards on nights get "Night allowance" ₦5,000 a month. It shows by name on the payslip.

- Today pay has four parts: basic, housing, transport and other. This adds named items.
- For each item the company says whether it counts for pension and tax, from the accountant's answer.
- **This changes the pay engine.** Before release, past months are worked out both ways and must match to the kobo.

#### What 3.6 built (25 Dec 2026)

Migration `20270115100000_named_allowances.sql`. Nothing changes until a company adds a name in Settings > Named
allowances (owner, super admin, HR; never through Lira; at most 12 in use). With none, the pay-run inputs have no new
key and payslips, packs and screens are as before.

**Amounts** are set with a monthly pay rate (Change pay, Add employee, onboarding approval), so they are dated and never
edited (`pay_rate_items`, written only by `add_pay_rate`). A new rate carries what is filled in; the current amounts
are prefilled. A name and its pensionable setting never change: retire it and add another. Retiring stops new use only.

**Pay.** Each is an earning line by name (`named_allowance`): taxable, counted for NSITF and ITF, never in the NHF base,
pensionable only if ticked. Part of monthly gross: proration, unpaid leave, rotation deduction, hourly rate (overtime,
off day, holiday), arrears, refunds, minimum wage and the one-third limit. Not in pay in lieu of leave or notice
(basic only). The accountant pack gains `allowances-per-worker.csv` only when some were paid; salary letters include them.

Claude's defaults (for the owner to confirm or change): at most 12 names in use; pensionability is per name, fixed;
monthly pay only; finance and HR read amounts, admins don't; the import file has no allowance columns (add them on the
Pay tab); Lira's worker answers call the line "Allowance".

Not built: allowances for daily or hourly pay, per-day or per-night amounts, bulk setting for many people.

How to check: add "Night allowance", change a person's pay with ₦5,000, open a draft run and the payslip.

### 3.7 Pay grades

**Example:** Grade 4 Step 2 is ₦180,000. Raise the table once and everyone on that step gets a new dated pay rate, after a second person approves.

#### What 3.7 built (25 Dec 2026)

Migration `20270115125000_pay_grades.sql`. Off until an owner or super admin switches it on (Settings > Pay grades).
Pay runs read only pay rates, so a company that leaves it off is paid exactly as before.

**Table.** `pay_grades`, and `pay_grade_steps`: insert-only dated amounts (basic, housing, transport, other, named
allowances) for a grade's step. **On a step:** from the person's Pay tab (owner, super admin, HR), which writes a new
monthly pay rate through `add_pay_rate` and records it in `pay_grade_assignments`. A person is on a step while their
latest pay version is one the grade wrote and still pays what the step said.

**Raise.** A later amount is a proposal (`pay_grade_changes`; owner, super admin, HR; today or later). A second person
(owner, super admin, HR or Finance; an unconfirmed HR or Finance grant waits for an owner) sees each person's pay now and
after, and approves: the new amounts and one pay rate a person are written together, or nothing is. The list they saw is
checked (MLPG6). Pay changed by hand, or already dated on or after the start, is left and listed. Never through Lira.

**Own pay.** Assigning yourself, or a raise that includes the proposer's or approver's own record, is refused (MLPOW,
MLPG9). The MC.1 tick on payroll approval is unchanged.

Claude's defaults (for the owner to confirm or change): the approver list above; a new step needs one person, only a
later amount needs two; the person's other named allowances stay unless retired, ones only the old step gave go; grades can't be renamed
or removed; at most 40 grades and 50 steps. About 12 ms a person on approval (1,500 people: 18 s; the limit on that call
is 60 s).

Not built: bulk putting people on steps (import), step progression by date, a solo approval path for a company with one
pay editor and no Finance user.

How to check: switch it on, add Grade 4 step 2 at ₦180,000, put two people on it, propose ₦200,000, approve as a second
user, and look at their Pay tabs.

### 3.8 Health plan register and pension files

**Example:** HR sees who is on which HMO plan and downloads the month's pension file in the manager's own layout.

- Enrolment stays with the insurer; the app only keeps the list.
- Plan names only. No medical information.
- I need real sample files from two or three pension managers.

#### What 3.8 built (25 Dec 2026)

Migration `20270115120000_health_register_pension_layouts.sql`. Nothing changes for a company that doesn't use it, and
the pay engine is not touched.

**Health plan register.** Off until an owner, super admin or HR switches it on (Settings > Health plans). Plans are a
provider name and a plan name (retired, never deleted). People > Health plan register (`/app/people/health-plans`):
person, plan, member number, start and end date; an entry made by mistake can be removed. Only owner, super admin and HR
read or write (RLS and the database functions). No medical information. The member number is encrypted for its own row,
shown masked, in full only in the register's CSV download (recorded in the change history) and in the person's own data
copy. Changes are in the change history without the number; admins don't see them unless they also hold HR. Never Lira.

**Pension file columns.** Payroll > Statutory remittances > Pension file columns: per pension fund administrator, choose
and order columns from staff ID, name, first name, last name, RSA PIN, PFA, month, gross, basic, housing, transport,
employee, employer, total, with or without a totals row (owner, HR, Finance; never Lira). With nothing saved the file is
byte for byte as before. Workers and amounts never change with the columns. Headings are the app's; they can't be renamed.

No administrator's own template is built in. **Needed from the owner: real sample schedule files (or blank upload
templates) from two or three pension fund administrators**, to see their headings, order, date and amount formats and
whether they want a totals row. Renamed headings or fixed-value columns (an employer code) would be a small follow-up.

Claude's defaults (for the owner to confirm or change): the three roles switch the register on; one person can be on two
different plans at once, not twice on the same plan for the same dates; basic, housing and transport are the run's own
lines, arrears not added.

Open (confirm with an adviser): the Worker Privacy Notice and the DPIA should name the health plan register before a
company uses it.

---

## Batch D: only when a customer asks

### 3.9 Weekly pay
A weekly run beside the monthly one. It touches tax, pension, leave and reports, so it is the riskiest slice in the wave.

### 3.10 Contractor payments
Record contractors apart from employees, take withholding tax, and pay by bank file with a second approver.

### 3.11 Splitting a person's cost
"This nurse's salary is 60% Grant A, 40% Grant B." It changes reports only, never the person's pay.

#### What 3.11 built (25 Dec 2026)

Branch `slice/w3-11-cost-split`, migration `20270115150000_cost_splits.sql`.

- **A split** is set on the person's Pay tab: up to 10 lines, each a company-named grant, a project, a client site,
  an office or overhead, with percentages to two places (basis points) adding up to 100%, from a month, with a reason.
  Versions are insert-only; the newest version from a month or earlier is in force; an empty one ends the split.
- **Grants** are new company-named tags, because a company with Projects switched off has no other way to name one.
- **Who:** owner, super admin, HR and Finance with Payroll shown; never Lira. No second approver (nothing is paid).
- **Reports only.** Payroll never reads a split. Each month's cost of a split person is added up per pay run and
  shared by largest remainder, so company totals are the same to the kobo. It reaches margins and overhead, the
  labour cost lines, the operations manager's site totals (same small-group rule), project budgets and the Projects
  dashboard, and the accountant pack (`labour-cost-by-split.csv`, only when something is split).
- **Where a part counts:** a client site as that site's cost; an office or overhead in the overhead pool; a project
  at its own site if it has one, else not tied to a site; a grant not tied to a site.
- **A split payslip's months with no split** (only where one pay period straddles the start or end of a split) are
  shared to projects by the period's own approved days, as the labour cost lines are. Pay for late days of an
  earlier period on that payslip follows those days too, not their own projects as 8.8 does elsewhere.
- **The operations manager's totals** count a person towards the 3 workers at a place only when at least 10% of
  their month goes there.
- **With no split**, every report is as before (`tests/rls/cost-splits.test.ts`, `tests/unit/revenue/cost-split.test.ts`).
- **Claude defaults, for the owner to confirm:** a split may start in a past month and then changes those months'
  reports; the split follows the calendar month worked; someone may split their own cost; margins screens show
  grant shares as not tied to a site (grant totals are in the accountant pack only).

---

## Order

1. **3.1** first: no outside answer needed.
2. **3.2** next, once the accountant answers. Its screens can be built while we wait.
3. **Batch B**, then **Batch C**, one at a time where they touch pay.
4. **Batch D** stays unbuilt until a customer asks by name.

Slices that don't touch pay can be built side by side. Pay slices go one after another.

**Advice given:** Batch A only; let the first customers choose what comes next.

## Decisions for you

| # | Question | My recommendation |
|---|---|---|
| 1 | Which batches do you approve? | A only, for now |
| 2 | Who approves a swap? | The line manager. One approval |
| 3 | Must the other worker accept a swap before the manager sees it? | Yes |
| 4 | Open shifts: first come first served, or the manager picks? | The manager picks |
| 5 | Notice needed for a swap | 12 hours, and each company can change it |
| 6 | Do large expense claims need a second approver? | Yes, above a limit the company sets (start at ₦50,000) |
| 7 | How are claims paid? | With salary only, at first |
| 8 | Include shared tablet now? | Later, when a customer has workers without smartphones |

"Yes to all" accepts every recommendation. Or give me the numbers you'd change.

## Questions to send now

**To your accountant or tax adviser**
1. An employee is paid back for a business expense, with a receipt. Is it ever taxable? Does it count for pension or NSITF?
2. Does the answer change for a fixed monthly amount with no receipt, such as a phone allowance?
3. For named allowances (night, hazard, meal, call-out): which count for PAYE, pension, NHF and NSITF?
4. For weekly pay: how are PAYE, pension and the other deductions worked out each week?
5. When we pay a contractor who is a person, not a company: what withholding tax rate applies, and where is it sent?

**To your employment lawyer**
1. May leave be earned month by month, and may an employee take it before they have earned it?
2. Is there a required rest break, weekly rest day or longest shift, especially for night and security work?
3. Is there any required overtime rate, or is it only what the contract says?
4. May an unpaid break be taken off automatically if the worker didn't record it?

**Privacy:** the privacy assessment needs a short update for shift swaps and the shared tablet, before either goes live.

### Undo for "Paid outside payroll" (owner, 25 Dec 2026)

An owner or confirmed Finance can undo the mark, with a reason, never on their own claim. The claim goes back to
approved and the next pay run takes it. Migration `20270113120000_expense_undo_outside.sql`; the undo is a new line.

## What 3.9 built

Off until the owner or a super admin switches it on (Payroll > Weekly pay). Migration `20270115170000_weekly_pay.sql`.

- A weekly-paid person is a slice 12.4 exclusion marked `weekly`: the monthly run leaves them out and names them. The
  owner, a super admin or HR sets it from a pay cycle's first day. Daily and hourly pay only.
- A weekly run is an off-cycle run with reason `weekly` over Monday to Sunday, so the second approver, bank file, payslips,
  remittances and year to date are the existing ones. It pays approved days no payslip has paid, so running a week again
  pays only days approved late. It is paused while the company is read-only, as other off-cycle runs are.
- PAYE is cumulative in weeks (× 52). Monthly figures and wording are unchanged.
- Lira: nothing (`agent: false`).

Claude defaults and the gaps behind them are in `docs/RULES_NIGERIA.md` "Weekly pay". Known limits:

- A person is on a week if paid weekly on any day of it. A day approved late is paid by running its week again; the
  panel and the weekly run list past days not yet paid. After a move back to monthly pay, unpaid weekly days are owed
  as arrears on a monthly run once their cycle has an approved monthly run (a cycle that never gets one isn't picked
  up). Weekly pay can't be switched off while any weekly day is unpaid.
- Someone the engine refuses (say paid by the month earlier that tax year) is left off the week's run with a named
  warning holding the reason; the others are paid. A week of unpaid leave only makes no payslip.
- The week in which a move starts or ends may refuse to save if a leave falls on both sides (paid-once guard).
- A second run of the same week does not recount weekly overtime against the days the first run paid.
- A weekly person's "Pay so far this cycle" says they are paid by the week; there is no weekly estimate.
- At most 500 people on one week's run.

### What 3.10 built

Contractor payments, off until an owner or Finance switches them on (Settings > Contractor payments). Migration
`20270115160000_contractor_payments.sql`, codes MLPY0 to MLPYE. No pay run reads any of it, so a company that
leaves it off changes by nothing.

- `/app/payroll/contractors`: contractors (person or business, resident or not, State, TIN), kept apart from
  employees. Bank account numbers are encrypted and shown as their last four digits.
- A second person (owner or confirmed Finance) approves each bank account, which is paid 72 hours later, and each
  payment. Nobody approves their own.
- Withholding tax is worked out by the database from the rates in RULES_NIGERIA.md "Withholding tax on contractor
  payments". The net is the amount plus VAT less the tax.
- An owner or Finance makes a bank file (generic CSV) from approved payments, downloads it by a short-lived link,
  then marks it paid or voids it. Metalira never moves money.
- `/app/payroll/contractors/tax`: tax withheld each month by authority, its due date (the 21st), a CSV download and
  a certificate PDF for each paid payment.
- Read by owner, super admin, HR and Finance (Payroll area). Admins see none of it. Lira reads and does nothing.
- A read-only company can't add payments.

After review (25 Dec 2026): download, void and mark paid need a confirmed payroll approver; a file is marked paid
only after download, and a paid file downloads again only with a reason; a paid payment the bank didn't pay is
recorded once, with a reason; changing a contractor's name or kind cancels the approved account; owners and Finance
are emailed when an account is entered and approved; the bank code must match the name; unused bank files are swept
daily; approvers are warned of a possible repeat or their own name.

Claude defaults (owner to confirm): HR may enter contractors, accounts and payments but not approve them or make
files; files hold at most 500 payments.

Gaps: no account-name lookup; nothing on Home; contractor costs don't reach Costs or Revenue; the repeat and
own-name warnings are advice only; the privacy texts don't name contractors (docs/legal/README.md item 14).
