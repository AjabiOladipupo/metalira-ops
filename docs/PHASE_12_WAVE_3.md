# Wave 3: pay and time for more kinds of work

**Status: Batch A (3.1 and 3.2) approved by the owner, 24 Dec 2026 ("Approve batch A", "Yes to your recommendations"): the recommended answer to all eight decisions below. Batches B, C and D are not approved. Merging waits for the owner's own yes. 3.2 pays claims with salary only after the accountant answers questions 1 and 2.**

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

---

## Batch B

### 3.3 Half days and leave that builds up

**Example:** Amina takes Friday afternoon off: half a day comes off the balance. A new joiner earns leave each month instead of getting nothing until month 12.

- Leave is counted in whole days today. This adds half days.
- Each company chooses: all at once each year (as now), or a share each month.
- Existing balances don't change when a company switches this on.

### 3.4 Shared clock-in tablet

**Example:** a tablet at the factory gate. A worker types their staff ID and PIN, the tablet takes a photo, and they're clocked in.

- A manager registers the tablet to one site; it works only there, and can be switched off remotely.
- Works with no network, like the phones.
- Supervisors can already clock in their crew; this lets workers do it themselves.
- **Risk to accept:** a PIN can be shared. The photo lets a manager check.

### 3.5 Breaks and overtime rules

**Example:** a company deducts a one-hour unpaid break from a 12-hour shift, and pays overtime at 1.5 times after 8 hours.

- Breaks recorded by clock, or taken off automatically.
- Overtime rules per company: after how many hours, and at what rate. Dated, so past pay never changes.
- **Today's rule stays the default** (overtime is time past the end of the rostered shift, at the normal rate).

---

## Batch C

### 3.6 Named allowances

**Example:** guards on nights get "Night allowance" ₦5,000 a month. It shows by name on the payslip.

- Today pay has four parts: basic, housing, transport and other. This adds named items.
- For each item the company says whether it counts for pension and tax, from the accountant's answer.
- **This changes the pay engine.** Before release, past months are worked out both ways and must match to the kobo.

### 3.7 Pay grades

**Example:** Grade 4 Step 2 is ₦180,000. Raise the table once and everyone on that step gets a new dated pay rate, after a second person approves.

### 3.8 Health plan register and pension files

**Example:** HR sees who is on which HMO plan and downloads the month's pension file in the manager's own layout.

- Enrolment stays with the insurer; the app only keeps the list.
- Plan names only. No medical information.
- I need real sample files from two or three pension managers.

---

## Batch D: only when a customer asks

### 3.9 Weekly pay
A weekly run beside the monthly one. It touches tax, pension, leave and reports, so it is the riskiest slice in the wave.

### 3.10 Contractor payments
Record contractors apart from employees, take withholding tax, and pay by bank file with a second approver.

### 3.11 Splitting a person's cost
"This nurse's salary is 60% Grant A, 40% Grant B." It changes reports only, never the person's pay.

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
