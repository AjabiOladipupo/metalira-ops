# Nigerian payroll and billing rules

Every rule here is stored as a dated `tax_rule_sets` row or a dated company setting, not hard-coded. If code needs a rule that is not here, stop and ask.

**Status (25 Nov 2026).** The company's tax adviser answered the 27 payroll questions below. Where the adviser confirmed a rule it is marked **Confirmed by the tax adviser** with its source; the old "confirm with a tax adviser" marks are gone from those rules. Answers 24 to 26 are employment-law points: the adviser asked that they be confirmed with an **employment lawyer**, and they stay marked so. The owner's product decisions are marked **Owner decision**. Each rule set version still shows "Confirm with a tax adviser before the first live payroll" in the app until the owner records the adviser's confirmation on that version (`confirm_tax_rule_set`).

Abbreviations: NTA (Nigeria Tax Act 2025), NTAA (Nigeria Tax Administration Act 2025), PRA (Pension Reform Act 2014), ECA (Employees' Compensation Act 2010), JRB (Joint Revenue Board).

## PAYE (Nigeria Tax Act 2025, from 1 Jan 2026), annual bands on taxable income
| Band | Rate |
| --- | --- |
| First ₦800,000 | 0% |
| Next ₦2,200,000 | 15% |
| Next ₦9,000,000 | 18% |
| Next ₦13,000,000 | 21% |
| Next ₦25,000,000 | 23% |
| Above ₦50,000,000 | 25% |

**Confirmed by the tax adviser** (answer 1): the bands, NTA s.58 and the Fourth Schedule.

How PAYE is worked out (every run, since slice 5.9a; NTA 2025 v1 and v2 alike):
- Chargeable pay = taxable earnings − employee pension − NHF (if taken).
- Rent relief = 20% of annual rent declared, capped at ₦500,000.
- **Cumulative year to date** (adviser answer 4, NTAA s.51(6)): the year's chargeable pay so far (standing payslips and the opening balance) plus this payslip's, annualised over the months elapsed, less annual reliefs (rent relief: 20% of the rent, capped at ₦500,000; v2's NHIS and life assurance); band tax on that × months elapsed ÷ 12 is the tax due to date; PAYE = tax due to date − PAYE already withheld this year, rounded once to the kobo, never below ₦0. Remit to the worker's tax state.
- With nothing earlier in the year this is exactly the month annualised (annual tax ÷ 12), which is what slice 5.0 first built and what the golden fixture checks. The "annual tax ÷ 12" method is no longer used on its own.

The adviser's answers, which slice 5.9a builds into the engine:
- **Chargeable income** (answer 2, NTA s.30): gross income less employee pension, NHF, rent relief, NHIS/NHIA contributions, and life assurance or deferred annuity premiums. The old consolidated relief allowance (CRA) is abolished. Interest on a loan for an owner-occupied house is claimed by the worker through self-assessment, not through payroll.
- **Rent relief** (answer 3, NTA s.30(2)(a)(vi); JRB Personal Income Tax Guidelines, April 2026): 20% of the actual annual rent paid, capped at ₦500,000. Proof is required: the tenancy agreement, receipts, and a payment record with the landlord's details. No relief for employer-provided housing or a home the worker owns.
- **Calculation method** (answer 4, NTAA s.51(6)): cumulative year to date, not the month annualised.
- **Minimum-wage exemption** (answer 10; NTA exempt-income provisions; National Minimum Wage (Amendment) Act 2024): a worker earning ₦70,000 a month (₦840,000 a year) or less is exempt from PAYE.
- **Hourly workers** (answer 11): treated as monthly workers.
- **Tax state** (answer 12, NTAA s.3(2) and First Schedule): the worker's principal place of residence on 1 January, or at the employment start date for a joiner.
- **Overtime and allowances** (answer 13): taxable.
- **One-off items** (answer 14): one-off earnings are taxable; one-off deductions come off after tax.
- **Several payments in a month** (answer 15): the month-aggregate method (owner decision, 24 Nov 2026) was agreed; the cumulative year-to-date method supersedes it.
- **Underpayments** (answer 16): taxed in the month paid. Arrears for a prior year are taxed on a cash basis; the worker may apply to spread them.
- **Overpayment clawback** (answer 17): recovered before tax within the same tax year; for a prior year, recovered net. The window is 3 months (Labour Act s.5(5)).
- **Leave approved after its month was paid** (answer 18): deducted before tax, reducing taxable pay and the pension base in the month it is processed.
- **Tax year** (answer 27, NTA s.202): the calendar year.

## Pension (PRA 2014)
- Employee 8%, employer 10% of basic + housing + transport. Remit to the worker's PFA within 7 working days of paying salary.

**Confirmed by the tax adviser** (answer 5, PRA s.4(1) and s.120): 8% employee and 10% employer on basic + housing + transport. The scheme applies to employers with 3 or more employees (s.2(2)). Where the employer bears the whole contribution, it is 20%.
- **Remittance deadline** (answer 20, PRA s.11(3)(b)): within 7 working days of the actual payment of salary, the next working day being day 1. Example: salary paid on Sunday 25 Oct 2026 gives day 1 on Monday 26 Oct and the deadline on Tuesday 3 Nov 2026. Slice 5.9b builds this.
- **Overtime and allowances** (answer 13): not pensionable unless the contract says so.
- **Final pay** (answer 19): pay in lieu of leave or notice, gratuity and redundancy pay are not pensionable.

## NHF
- 2.5% of basic, only where `nhf_opt_in` is true.

**Confirmed by the tax adviser** (answer 6, Business Facilitation Act 2022 s.45, amending NHF Act s.4): NHF is optional for the private sector. It needs the worker's opt-in, an NHF number, and pay at or above the minimum wage. NHF is on basic only (answer 13).
- **Due date** (answer 22, NHF Act s.9(2)): within 1 month.

## Employer levies
- NSITF: 1% of total monthly payroll.
- ITF: 1% of annual payroll, for employers with 5+ staff or ₦50m+ turnover. Accrue monthly.

**Confirmed by the tax adviser**, with these refinements (slice 5.9a builds the NSITF base):
- **NSITF** (answer 7, ECA 2010 s.33; NECA–NSITF guidelines): 1% of the regular monthly payroll, leaving out pension, bonuses, overtime and irregular payments. Borne by the employer. Due by the 15th of the following month (answer 22, ECA s.33(1)).
- **ITF** (answer 8, ITF (Amendment) Act 2011 s.6): 1% of annual payroll, for employers with 5 or more employees OR a turnover of ₦50m or more. Due by 1 April (answer 22, s.6(2)).
- **Open point: redundancy pay in the ITF base.** The adviser text doesn't say whether redundancy or loss-of-office pay (or other final-pay items) is part of the annual payroll ITF is worked on. The app leaves it to slice 5.9a's engine and flags it for the adviser.

## Remittance due dates and working days

**Confirmed by the tax adviser** (slice 5.9b builds these):
- **PAYE** (answer 22, NTAA s.107): by the 10th of the following month; a penalty applies after the 21st. The annual return, Form H1, is due by 31 January.
- **Pension**: 7 working days from the actual payment (answer 20, above).
- **NHF**: within 1 month (NHF Act s.9(2)).
- **NSITF**: by the 15th of the following month (ECA s.33(1)).
- **ITF**: by 1 April (ITF Act s.6(2)).
- **Working days** (answer 21, Public Holidays Act Cap P40): Monday to Friday, less federal and state gazetted public holidays.
- **Over-remittance** (answer 23): offsetting it, or carrying the credit forward against the next remittance to the same authority, is the primary route.

## Leavers' final pay (slice 5.9c)

**Confirmed by the tax adviser** (answer 19). The app takes these as typed final-pay items on a final-pay off-cycle run, each with its own flags. None is pensionable.

| Item | Owed? | Calculation | Tax |
| --- | --- | --- | --- |
| Pay in lieu of untaken annual leave | By law after 6 months' continuous service (Labour Act s.18(4)) | Basic money wages only: untaken days × basic daily rate. Days pre-filled by the owner's formula below; editable with a reason | Taxable |
| Pay in lieu of notice | Where notice isn't given (Labour Act s.11(6) to (9)) | Basic money wages only: notice days × basic daily rate; editable with a reason | Taxable, unless part of a redundancy or loss-of-office settlement |
| Gratuity | Only if the contract says so | Amount entered by HR | Taxable |
| Redundancy, or compensation for loss of employment | Labour Act s.20; the amount is negotiated | Amount entered by HR | Exempt up to ₦50,000,000; only the excess is taxable |

How the app applies it, and the gaps the adviser text leaves (product readings, flagged for the adviser):
- **Basic daily rate.** The adviser says "basic daily rate" without defining it. The app uses the basic monthly pay of the pay version in force on the last day ÷ the company's `hourly_rate_divisor_days` (20), the divisor the pay policy already uses. Daily and hourly pay rates get no pre-fill: HR enters the amount with a reason.
- **Untaken leave days** (**Owner decision**, 25 Nov 2026, pending an employment lawyer): the yearly entitlement of the annual leave type (code `annual`) in force on the last day × the complete months worked in that leave year (from 1 January, or the start date when later) ÷ 12, less the days already taken that year, rounded down to whole days. It applies from 6 months' continuous service (Labour Act s.18(4)); below 6 months the pre-fill is 0 with the note "not owed by law below 6 months". Between 6 and 12 months' service under preset A the entitlement is still prorated from the start date (preset A's 12-month wait for taking leave isn't applied to pay on leaving). HR can change the days with a reason, and the form shows how the pre-fill was worked out. A month counts once the day after the last day reaches the start date plus that many months, the start day clamped to the month's end.
- **Labour Act s.18 and s.18(4).** Preset A's annual leave row cites s.18 as a whole (6 working days after 12 months' continuous service, from secondary sources); the adviser's answer 19 cites s.18(4) for pay in lieu of untaken leave on leaving, owed after 6 months' continuous service. They are read as two rules, not a conflict: preset A says when leave can be taken; s.18(4) says what is paid for untaken leave when employment ends. **Confirm with an employment lawyer.**
- **Notice period.** The app holds no notice period, and the Labour Act s.11 notice lengths aren't in the adviser text, so HR enters the notice days (1 week is 5, 1 month is 20); the amount is pre-filled from them.
- **The ₦50,000,000 cap** is stored on each dated rule set version (`tax_rule_sets.loss_of_office_exempt_kobo`). It is **per person, cumulative** (**Owner decision**, 25 Nov 2026; the adviser text didn't settle per payment or per person): across every redundancy item (and notice pay marked as part of the settlement) on runs not discarded or reversed, drafts included. No other earning can be exempt from PAYE (the database refuses one). Payments made before the company used Metalira aren't known to the app.
- **Notice pay in a settlement** shares the same cap as the redundancy payment (the app's reading of "unless part of a redundancy or loss-of-office settlement").
- Below 6 months' service the app still lets HR pay leave in lieu (a contract may give it) and says it isn't owed by law.

## Pay policy (set by the owner, 15 Nov 2026)

These are product defaults stored per organisation (`organisations` pay settings and dated `tax_rule_sets` rows), not hard-coded. **Owner decision** throughout.

- **Pay cycle**: 20th of the previous month to 19th of the current month. Salary is paid on the 25th of the current month. Example: the October 2026 run covers 20 Sep–19 Oct 2026 and pays on 25 Oct 2026.
- **Working week**: 5 working days and 2 off days, following **each worker's own roster** (not a fixed Mon–Fri calendar). Guards who work weekends have their off days on other days.
- **Working days in the cycle**: the days the worker's roster pattern schedules them to work between the 20th and the 19th.
- **Proration (joiners and leavers)**: a worker who joins or leaves mid-cycle is paid monthly gross × (rostered working days they were employed in the cycle ÷ rostered working days in the full cycle). Joiners count from `start_date`; leavers count to `end_date`.
- **Normal hourly rate (monthly-paid)**: monthly gross pay ÷ (20 days × standard shift hours). With the default 8-hour shift: monthly gross ÷ 160. Gross means basic + housing + transport + other allowances. The 20-day divisor is fixed and does not change with the length of the cycle (organisation setting `hourly_rate_divisor_days`, default 20).
- **Normal hourly rate (daily workers)**: daily rate ÷ standard shift hours (default 8).
- **Overtime**: only time worked past the end of the worker's **assigned shift** counts. A rostered 12-hour shift worked in full is not overtime.
- **Overtime rate**: paid at the worker's normal hourly rate (multiplier 1.0×).
- **Special project or task overtime**: a pay multiplier can be set on a project or task; overtime worked on it is paid at normal hourly rate × that multiplier.
- **Off-day work**: a worker approved to work on an off day is paid one overtime shift of 8 hours at the overtime rate.
- **Public holidays**: work done on a public holiday is paid as holiday work (below). Each organisation keeps its own public holiday list, because federal holidays are declared year by year.
- **Extra pay for holiday work** (adviser answer 24; **Owner decision**, slice 5.9c): set per company as `payroll_holiday_pay_rates.multiplier_bps`, dated versions (default 10000, 1.0×). Every minute worked on a public holiday earns normal pay plus extra pay of the hourly (overtime) rate × the multiplier: at ₦750 an hour and 1.5×, ₦750 normal + ₦1,125 extra = ₦1,875 an hour. The owner and HR change it in Settings > Payroll rules (Finance reads it; owner decision, 25 Nov 2026, slice 5.10), from tomorrow or later, audited; the earnings stage uses the multiplier in force on the day worked. The adviser: holiday pay is contract-driven and there is no statutory multiplier (Public Holidays Act s.4; Labour Act s.13 and s.17). **Confirm with an employment lawyer.** The app allows 1.0× to 5.0× (a product limit: below 1.0× the holiday line would also underpay the day's overtime minutes).
- **Daily workers** (`employment_type = daily`): paid daily rate × days worked. Overtime is allowed and paid at their normal hourly rate. Starting rule set NTA 2025 v1 (slice 5.0): No PAYE, no pension, no NSITF, no ITF, and they are left out of the employer levy base. **Superseded** by adviser answer 9, now also the **Owner decision**: PAYE (with the minimum-wage exemption), pension, NSITF and ITF all apply to daily workers; NHF is optional. Slice 5.9a builds it.

Phase 5 defaults (docs/PHASE_5.md, built in slices 5.1 to 5.8), with the adviser's answers:

- **Hourly-rate pay** (`pay_type` hourly): approved worked minutes × hourly rate ÷ 60, overtime minutes at the hourly rate × the overtime multiplier; statutory deductions as for monthly workers. **Confirmed by the tax adviser** (answer 11).
- **A day that is both an off day and a public holiday** pays the larger of the two rules (one 8-hour overtime shift, or the minutes worked at the holiday rate), never both. Product rule.
- **Daily and hourly workers get no leave pay** (and no leave deduction): they are paid for days or minutes worked. Leave still counts against their balance. Product rule.
- **Public holidays are left out of an unpaid or part-paid working-day leave deduction**, as the leave counter leaves them out of a working-day request; they stay in the rostered-day base, so a monthly worker keeps the holiday's pay. Calendar-day leave (maternity) keeps them in the deduction. Product rule.
- **Holiday minutes are paid once at the holiday rate**: every minute worked on a public holiday (worked plus overtime) is paid at the overtime rate × the company's holiday multiplier, on top of normal pay; its overtime minutes are not paid again as overtime. A monthly worker rostered on a holiday who doesn't work keeps full pay.
- **Maternity** (Labour Act s.54, preset A below): **Confirmed by the tax adviser** (answer 25). **Confirm with an employment lawyer**, as the adviser advised.
- **Tax year = the calendar year of the pay date** (slice 5.5): a payslip's "This year so far" sums the worker's released payslips whose pay date falls in the same calendar year. **Confirmed by the tax adviser** (answer 27, NTA s.202).

### Deductions from wages

- **Cap** (answer 26, Labour Act s.5(7), with s.5(1), s.4 and s.5(5)): deductions from a worker's wages may not exceed one-third of the monthly wages. **Owner decision**: statutory deductions (PAYE, pension, NHF) sit outside the cap pending a lawyer's view. Slice 5.9a builds the cap. **Confirm with an employment lawyer.**
- **What the cap covers** (**Owner decision**, 25 Nov 2026, slice 5.10, pending an employment lawyer): the one-third is of the payslip's gross before recoveries. Inside it: a same-year pre-tax clawback of an earlier overpayment, together with loans, advances, the carried deduction and other non-statutory deductions (the clawback first, then the carried deduction, then the others in the order added). Whatever doesn't fit carries forward after tax. Outside it: late-approved unpaid leave arrears, whatever the year (same-year arrears before tax, earlier-year arrears after tax), which the adviser treats as a reduction of earned wages rather than a deduction; only what the payslip can pay limits them.
- **Net pay below ₦0** is never paid; the rest of a deduction is carried to the next run (Phase 5 open question 6, product rule).
- **A leaver** has no later payslip, so a carry on their final payslip can't be recovered through payroll; the run warns "₦X can't be recovered through payroll: the worker is leaving" (slice 5.10). Product decision (coordinator, 25 Nov 2026), pending lawyer (s.5(7) on final settlements, below).

### Rotation workers' unapproved days off (owner decision 13, 3 Dec 2026; slice L2.19)

- **Owner decision, confirm with an adviser.** For a monthly worker on a rotation (for example 5 on,
  2 off), monthly pay covers worked days, approved off days and approved leave. A rotation day not
  worked and not approved is deducted at **monthly gross × unapproved days ÷ rostered working days
  in the cycle**, the same base as unpaid leave, rounded half up once. The pay cycle stays the 20th
  to the 19th. This changes Phase 5 decision 8 (no automatic deduction for absence) for rotation
  workers only.
- Product readings (Claude defaults, 4 Dec 2026): public holidays, approved leave and office days
  are never deducted; a day still pending is not deducted; the deduction never exceeds the cycle's
  salary and sits outside the one-third cap (treated as a reduction of earned wages, like unpaid
  leave). Only a no-show or a day approved at 0 minutes counts; a rejected day stays open for a
  correction (Claude default, 4 Dec 2026). A deducted day is deducted once; leave is not approved
  over it after posting, and HR settles it with an adjustment. **Confirm with an employment lawyer** that a deduction for unauthorised absence on a
  rotation is lawful under the Labour Act s.5 and how it interacts with the cap.
- **Confirmed by the employment lawyer (4 Dec 2026), with a contract clause.** The deduction is
  lawful only when the employment contract or handbook states it explicitly. Built as a company
  setting on Settings > Payroll rules, "Rotation deduction clause confirmed": the owner or HR
  confirms "Our contracts or handbook state that unapproved days off on a rotation are deducted at
  monthly gross × days ÷ rostered working days" from a date (dated, insert-only, audited;
  withdrawing it is a new row). A pay cycle (20th to 19th) reads the statement in force on its
  first day. Without it no rotation deduction is made: the run shows each would-be deduction as a
  warning only ("Not deducted: confirm the contract clause in Settings > Payroll rules"). The
  lawyer's answer does not yet cover the one-third cap; the deduction stays outside it, as above.

### The old open points, closed (25 Nov 2026)

1. **Public holiday work.** Paid as the minutes actually worked (worked plus overtime) at the overtime rate × the company's holiday multiplier (default 1.0×), on top of normal pay; a monthly worker rostered on a holiday who doesn't work keeps full pay. The multiplier is the owner's decision on adviser answer 24 (contract-driven, no statutory multiplier). Built in slice 5.9c. Still for the employment lawyer.
2. **"Gross" for the hourly rate.** Stays the full monthly gross (basic + housing + transport + other allowances): the owner's pay policy. Not a tax rule.
3. **Pension remittance date.** Adviser answer 20: 7 working days from the actual payment of salary, the next working day being day 1 (PRA s.11(3)(b)). Replaces the Phase 5 default (pay date rolled back, counted as day 1). Built in slice 5.9b.
4. **Working days and due dates.** Adviser answers 21 and 22: federal and state gazetted public holidays (Public Holidays Act Cap P40); PAYE by the 10th (penalty after the 21st; Form H1 by 31 January), NHF within 1 month, NSITF by the 15th, ITF by 1 April. Built in slice 5.9b.
5. **Corrections and clawbacks.** Adviser answers 16 and 17: an underpayment is taxed in the month paid (prior-year arrears on a cash basis; the worker may apply to spread them); an overpayment is clawed back before tax within the same tax year and recovered net for a prior year, within 3 months (Labour Act s.5(5)). Built in slice 5.9a.
6. **Off-cycle and one-off pay.** Adviser answers 4 and 15: the month-aggregate method was agreed and is superseded by the cumulative year-to-date method (NTAA s.51(6)). Built in slice 5.9a.
7. **Leave encashment and terminal benefits.** Adviser answer 19: the four final-pay items above, built in slice 5.9c.
8. **A remittance paid for a reversed run.** Adviser answer 23: offset, or a credit carried forward, is the primary route. The app's refund or offset record (slice 5.7c) stays; offset is the one to choose first.
9. **A cap on deductions from wages.** Adviser answer 26: one-third of monthly wages (Labour Act s.5(7)); statutory deductions outside the cap by the owner's decision. Built in slice 5.9a. Still for the employment lawyer.
10. **Leave approved after its month was paid.** Adviser answer 18: deducted before tax, reducing taxable pay and the pension base in the month processed (replacing the after-tax default of slice 5.7c). Built in slice 5.9a.

### Still for the employment lawyer

- Public holiday pay (answer 24): no statutory multiplier; the company's multiplier follows its contracts (Public Holidays Act s.4; Labour Act s.13 and s.17).
- Maternity (answer 25): preset A's Labour Act s.54 figures, and pay below 6 months' service (Phase 5 open question 3).
- The deduction cap (answer 26): one-third of monthly wages, and whether statutory deductions sit outside it.
- **Clawbacks inside the cap** (owner decision, 25 Nov 2026): a same-year pre-tax clawback of an earlier overpayment counts inside the one-third (Labour Act s.5(7)) with loans, advances and other non-statutory deductions; the rest carries forward after tax.
- **Leave arrears outside the cap** (owner decision, 25 Nov 2026): late-approved unpaid leave arrears are a reduction of earned wages (the adviser's reading), not a deduction under s.5(7).
- **s.5(7) on final settlements**: whether the one-third cap applies to a leaver's final payslip, where nothing can carry to a later run (the app warns and leaves recovery outside payroll).
- **The 3-month window** (Labour Act s.5(5)): measured from the corrected payslip's pay date to the day the correction is added, and again to the approval day (see the product readings below).
- **The cap's base before same-year leave arrears**: the one-third is of gross before every recovery, so same-year leave arrears (a reduction of earned wages) don't lower the base the cap is worked on. Should the base be the wages after them?
- **Future loan instalments on a leaver's last payslip**: instalments of a loan or advance scheduled after the last day aren't taken on the final payslip (only what is due in the run, inside the cap); whether the balance may be recovered from final pay, and inside the cap or not.
- Notice periods (Labour Act s.11): not in the adviser text; the app takes the notice days from HR.
- The leave-in-lieu pre-fill formula and the s.18 / s.18(4) reading (owner decision, above).
- **The National Minimum Wage Act's floor in practice** (Lira's check, product reading 16 below): whether "wages" include housing, transport and other allowances or only basic, and how the monthly floor applies to daily, hourly and part-time workers. The floor itself is entered by the owner in each dated rule set version (`minimum_wage_monthly_kobo`, ₦70,000 a month in NTA 2025 v2 per adviser answer 10 and the National Minimum Wage (Amendment) Act 2024), with a source note on the version; Lira never holds the figure. Confirm with an employment lawyer.

### Product readings the code applies (slice 5.10, from the round-2 money review)

The adviser's 27 answers leave these points open. The code applies each reading below until the adviser or a lawyer answers; none is presented to a customer as law.

1. **A deadline that falls on a weekend or holiday rolls to the earlier working day**, not the later one (the 10th, 15th, a month on, 1 April). Product decision (coordinator, 25 Nov 2026, slice 5.9b money review M3), pending adviser.
2. **State public holidays count for PAYE deadlines only**; pension, NHF, NSITF and ITF count federal holidays only. Product decision (coordinator, 25 Nov 2026, slice 5.9b), pending adviser.
3. **Pension on a daily worker's consolidated pay**: a daily rate has no basic, housing and transport split, so the whole daily pay is the pension base. Product decision (owner, 24 Nov 2026, slice 5.9a, with answer 9), pending adviser.
4. **The headcount** for pension (3 or more) and ITF (5 or more) is the workers employed on the run's pay date (start date on or before it, no end date before it), daily workers included. Product decision (coordinator, 25 Nov 2026, slice 5.9a), pending adviser.
5. **The minimum-wage test basis** (answer 10): a worker is PAYE-exempt when their total income annualised on the year-to-date basis (gross pay to date × 12 ÷ months elapsed) is ₦840,000 or less; above it the bands apply to all chargeable income. Gross includes exempt income (a redundancy payment's exempt part) and refunds of leave deductions. Product decision (coordinator, 25 Nov 2026, slice 5.9a), pending adviser.
6. **NHF's minimum-wage test uses regular monthly pay**, not the month's gross (overtime, bonuses and arrears don't lift a worker over it). Product decision (coordinator, 25 Nov 2026, slice 5.9a money review L7), pending adviser.
7. **PAYE is capped at what the payslip can bear** after pension and NHF; the rest is caught up by the year-to-date maths next month (or flagged for settling at year end), and PAYE over-withheld earlier in the year is not refunded on a payslip (it is carried on the trace for HR). Product decision (coordinator, 25 Nov 2026, slice 5.9a money review M2: payroll never blocks), pending adviser.
8. **Months elapsed** in the year-to-date method run from the later of 1 January, the worker's start date and the worker's first payslip in Metalira (not the company's go-live month), unless an opening balance covers the months before; a payslip of a later month already in the year extends them. A worker with no opening balance whose year starts later than 1 January and their start date raises "No opening balance: year to date starts at this worker's first payslip in Metalira". Product decision (coordinator, 25 Nov 2026, slice 5.10 money review M2), pending adviser.
9. **Rent relief before NTA 2025 v2**: for the months of the year before the rule set that requires proof, the declared rent keeps its relief; from it, only verified rent counts, and relief never verified is not caught up for the earlier months. Product decision (coordinator, 25 Nov 2026, slice 5.9a money review M3), pending adviser.
10. **Clawbacks are cut to fit and carried**: a same-year clawback comes off before tax up to what the corrected payslip's taxable earnings paid (less earlier clawbacks of the same payslip), what the month's pay can bear and the one-third cap; the rest is recovered after tax in later runs. Owner decision on the cap (25 Nov 2026), pending lawyer; the cut-and-carry mechanics are a product decision (coordinator, 25 Nov 2026), pending adviser.
11. **The 3-month window** (answer 17, Labour Act s.5(5)) is measured from the corrected payslip's pay date to today, in calendar months with the day clamped to the month's end (25 Nov reaches back to 25 Aug), when the correction is added and again at approval. Product decision (coordinator, 25 Nov 2026, slice 5.10 money review L5), pending lawyer.
12. **Leave arrears of an earlier tax year are recovered after tax** (answer 18 speaks of the month processed, not of a prior year): unpaid leave approved after its period was paid, where that period's pay date was in an earlier tax year, comes off net pay as a deduction, outside the one-third cap. Product decision (coordinator, 25 Nov 2026, slice 5.9a), pending adviser.
13. **Same-year leave arrears are cut to fit and carried**: they come off before tax up to what the month's pay can bear, keeping room for the employee pension and NHF; the rest carries forward and comes off after tax in later runs. Product decision (coordinator, 25 Nov 2026, slice 5.9a money review M2), pending adviser.
14. **The one-third cap rounds down to the kobo, and pension and NHF room is kept before a pre-tax recovery**: the cap is gross before recoveries × 1 ÷ 3, rounded down; a pre-tax recovery (clawback or leave arrears) never takes the pay the employee pension and NHF still need. Product decision (coordinator, 25 Nov 2026, slices 5.9a and 5.10), pending lawyer (the cap) and adviser (the pension and NHF room).
15. **NSITF's regular payroll** (answer 7): basic, housing, transport, other allowances, daily and hourly pay, leave deductions, refunds of regular leave deductions, and run adjustments HR marks as a recurring allowance (an earning over 2 or more instalments). Irregular, left out: overtime, off-day and public-holiday pay, one-off earnings, bonuses and arrears even when paid in instalments, clawbacks and every final-pay item. Product decision (coordinator, 25 Nov 2026, slice 5.10 money review L4: an explicit flag on the adjustment), pending adviser.
16. **Lira's minimum-wage check** (slice L2.4, docs/LIRA.md decision 15): a monthly worker is counted as below the floor when the full contracted monthly amount of their pay version in force at the end of the period (basic plus allowances, before deductions) is less than the floor. Unlike reading 6, which tests NHF against the regular lines of the month's payslip, this reads the pay version itself, so a joiner or leaver paid for part of the month isn't flagged. The floor is `minimum_wage_monthly_kobo` in the rule set the period's run was worked out with, or, with no run yet, the version in force on the period's default pay date; that version is either the app's starting template (NTA 2025 v2) or a version the owner or HR saved, and the check says which. Daily and hourly workers are **not compared**: the app has no rule for turning a daily or hourly rate into a monthly figure, and none is invented here. The check only counts and links to the screens; it changes no pay. Whether the National Minimum Wage Act's "wages" include allowances, and how it applies to daily, hourly and part-time workers, is **for the employment lawyer**. Product decision (coordinator, 3 Dec 2026), pending lawyer.

### Still for the tax adviser (slice 5.10)

- **Exempt and refund income in the minimum-wage test** (money review round 2, L2): the test counts gross pay, which includes the exempt part of a redundancy payment and refunds of leave deductions. Should either be left out? No code change until answered.
- Each "pending adviser" reading above.

### The tax adviser's 27 answers, in brief

| # | Question | Answer | Source |
| --- | --- | --- | --- |
| 1 | PAYE bands | Confirmed | NTA 2025 s.58, Fourth Schedule |
| 2 | Chargeable income | Less pension, NHF, rent relief, NHIS/NHIA, life assurance or deferred annuity premiums; CRA abolished; owner-occupied house loan interest by self-assessment | NTA s.30 |
| 3 | Rent relief | 20% of actual rent paid, capped at ₦500,000, with proof; none for employer-provided or own homes | NTA s.30(2)(a)(vi); JRB guidelines, April 2026 |
| 4 | Method | Cumulative year to date | NTAA s.51(6) |
| 5 | Pension | 8% / 10% of basic + housing + transport; 3 or more employees; 20% if the employer bears all | PRA s.4(1), s.120, s.2(2) |
| 6 | NHF | Optional for the private sector; opt-in, NHF number, pay at or above minimum wage | Business Facilitation Act 2022 s.45; NHF Act s.4 |
| 7 | NSITF | 1% of regular monthly payroll, without pension, bonuses, overtime, irregular pay; employer-borne | ECA 2010 s.33; NECA–NSITF guidelines |
| 8 | ITF | 1% of annual payroll; 5 or more employees OR ₦50m turnover | ITF (Amendment) Act 2011 s.6 |
| 9 | Daily workers | PAYE (with the minimum-wage exemption), pension, NSITF, ITF apply; NHF optional (also the owner's decision) | Adviser |
| 10 | Minimum-wage exemption | ₦70,000 a month (₦840,000 a year) or less exempt from PAYE | NTA exempt income; National Minimum Wage (Amendment) Act 2024 |
| 11 | Hourly workers | As monthly workers | Adviser |
| 12 | Tax state | Principal place of residence on 1 January, or at the start date | NTAA s.3(2), First Schedule |
| 13 | Overtime and allowances | Taxable; not pensionable unless the contract says so; NHF on basic only | Adviser |
| 14 | One-off items | Earnings taxable and not pensionable; deductions post-tax | Adviser |
| 15 | Several payments in a month | Agreed; superseded by year to date | Adviser |
| 16 | Underpayments | Taxed in the month paid; prior-year arrears on a cash basis, spreading on application | Adviser |
| 17 | Overpayment clawback | Pre-tax in the same tax year; net for a prior year; 3-month window | Labour Act s.5(5) |
| 18 | Late unpaid leave | Pre-tax, reducing taxable pay and pension in the month processed | Adviser |
| 19 | Final pay | The four items above | Labour Act s.18(4), s.11(6)–(9), s.20 |
| 20 | Pension deadline | 7 working days from actual payment, next working day as day 1 (e.g. Tue 3 Nov 2026) | PRA s.11(3)(b) |
| 21 | Working days | Federal and state gazetted public holidays | Public Holidays Act Cap P40 |
| 22 | Due dates | PAYE 10th (penalty after 21st; H1 31 Jan); NHF 1 month; NSITF 15th; ITF 1 April | NTAA s.107; NHF Act s.9(2); ECA s.33(1); ITF Act s.6(2) |
| 23 | Over-remittance | Offset or credit carried forward first | Adviser |
| 24 | Public holiday pay | Contract-driven, no statutory multiplier; default 1.0×, company may change (confirm with an employment lawyer) | Public Holidays Act s.4; Labour Act s.13, s.17 |
| 25 | Maternity | Confirmed (confirm with an employment lawyer) | Labour Act s.54 |
| 26 | Deduction cap | One-third of monthly wages; statutory deductions outside pending a lawyer (owner decision) | Labour Act s.5(7), s.5(1), s.4, s.5(5) |
| 27 | Tax year | Calendar year | NTA s.202 |

## Invoicing
- VAT 7.5% on taxable services, shown as its own line.
- Withholding tax: clients may deduct WHT on payment. The rate is set **per rate line** by service type and versioned with the rate card (`rate_card_lines.service_type`, `wht_rate_bps`, slice 2.4, owner's accountant 19 Nov 2026). Whether a client deducts it at all is a client setting (`clients.deducts_wht`). The rules are below.

## WHT and VAT withholding (owner, 19 Nov 2026; confirm with accountant where marked)

- **Base.** WHT is calculated on the service amount **before VAT**. A ₦1,000,000 fee plus ₦75,000 VAT gives WHT on ₦1,000,000.
- **Rules.** The Deduction of Tax at Source (Withholding) Regulations 2024. Rates for payments to resident companies:
  - commission, consultancy, technical, management and professional fees: 5%;
  - services not specifically listed: 2%;
  - supply of goods by a non-manufacturer: 2%;
  - rent, hire and lease: 10%.
- **The rate depends on the service and the payee**, not on the kind of client. Government bodies must deduct.
- **Accountant's views (19 Nov 2026):**
  - Security guarding and cleaning: "services not specifically listed", 2%.
  - Staffing: 2% (wages passed through, "services not specifically listed").
  - Facility management: 5% if invoiced as one lump sum; otherwise 2% on the service lines and 5% only on a separate management-fee line. **Always split.** ₦1,000,000 of which a ₦100,000 management fee gives WHT of ₦23,000 (2% of ₦900,000 plus 5% of ₦100,000) instead of ₦50,000.
  - So the app sets WHT per rate line by service type: services 2%, management fee 5%, rent or hire 10%, goods 2%, other 2%, editable per line.
- **No TIN.** A payee without a TIN is charged twice the rate, up to 20% (hence the 0–20% range on `wht_rate_bps`). The company's TIN must be printed on every invoice (Phase 6), and the app should warn when the organisation has no TIN.
- **Small-client exemption.** A small client need not deduct WHT where the supplier has a valid TIN and the transaction value is ₦2m or less in the calendar month. "Small" is ₦50m turnover (the Nigeria Tax Act definition, replacing CITA's ₦25m; the Tax Administration Act's ₦100m "small business" is not used for WHT; an NRS circular may follow). It is the client's decision, so **the app applies no threshold** and learns per client (`clients.deducts_wht`).
- **Penalty.** A payer that under-deducts faces a penalty of 40% of the WHT not deducted, which is why payers lean towards the higher rate.
- **VAT withholding.** Government MDAs and companies appointed as VAT withholding agents pay the VAT straight to the tax authority (remitted by the 14th of the following month), so their payment can arrive as the service amount less WHT, without the VAT. A client records this as `clients.withholds_vat` (slice 2.4).
- **Remittance.** WHT deducted from payments to companies goes to the Nigeria Revenue Service (NRS, formerly FIRS) by the 21st of the following month; WHT on payments to individuals and unincorporated entities goes to the State IRS. The customer company's WHT credit notes are NRS credits.
- **Phase 6 implications:**
  - Expected WHT is worked out per invoice line on the pre-VAT amount (the line's `wht_rate_bps`), rounded once per line, and summed.
  - Record the WHT actually deducted on each payment and flag differences from the expected amount.
  - `clients.deducts_wht` is learned from payments (a client that pays in full is flagged, not assumed small).
  - Bank matching accepts three patterns: the full amount; the amount less WHT; the amount less WHT and VAT (clients that withhold VAT).
  - Invoice lines are split by rate-card version, so each line has one WHT rate.
  - WHT on credit-note (negative) lines rounds half away from zero, symmetric with `roundHalfUp`, so a credit mirrors the line it reverses.
  - A WHT credit-note tracker per client.
  - A warning when the organisation has no TIN.

## Accountant's answers on VAT, WHT and records (owner, 1 Dec 2026)

Answers the owner received from the company's accountant on 1 Dec 2026 to the Phase 6 questions. Sources quoted: Nigeria Tax Act 2025 (NTA), Nigeria Tax Administration Act 2025 (NTAA), both effective 1 Jan 2026, and the Deduction of Tax at Source (Withholding) Regulations 2024. Recorded as given; the points under "To check" are not yet built as rules.

### VAT
- **Rate and tax point.** The tax point is the earliest of: invoice or receipt issued, service delivered or made available, payment due, payment received (NTA s.146). The app applies the rate in force on the issue date.
- **VAT return.** The accountant says the monthly return (due by the 21st of the following month) is on a **cash basis**: output VAT collected and input VAT paid in the month (NTAA s.22(3)). The app must also keep an invoiced (accrual) VAT report, because NRS e-invoicing cross-checks issued invoices.
- **Rate.** 7.5% from 1 Jan 2026, unchanged into 2027. The VAT (Modification) Order 2026, effective 1 Jan 2027, gives relief only to electric vehicles, charging equipment and CNG/LPG kits; facility services are not affected.
- **Services.** Security guarding, cleaning, facility management and staffing are all standard-rated at 7.5%. None is exempt or zero-rated.
- **Staffing.** VAT applies to the gross consideration (wages, employer statutory costs and margin) when the company supplies the personnel as employer or principal.
- **Disbursements (no VAT).** A cost is outside VAT only when all four hold: the company acted strictly as the client's agent on its instructions; the third party's invoice is in the client's name; the client was legally liable to pay it; it is passed on at cost with no markup. Otherwise 7.5% applies to the whole line.
- **Client types.**
  - Government MDAs pay 7.5% VAT but, like appointed oil, gas and telecom agents, withhold it at source and remit it by the 14th of the following month (`clients.withholds_vat`). The invoice shows the gross VAT line, and the payment breakdown shows "Less: VAT withheld at source".
  - Diplomatic missions: exempt under NTA 2025. Print "Exempt supply (diplomatic mission)" and record the mission's ID reference.
  - NGOs: 7.5%, except supplies for a qualifying donor-funded humanitarian project, which are zero-rated on valid NRS or donor documents. Print "0.00% (zero-rated, humanitarian project)" and record the exemption reference.
- **Invoice contents (NTA s.153).** Supplier TIN, RC number, sequential invoice number, supply date, client name, gross amount, and the VAT rate and amount shown separately.
- **Small businesses (no VAT).** A supplier with turnover of ₦100m or less and fixed assets of ₦250m or less is exempt from VAT unless it opts in. Its invoices show **no VAT line at all** (not "VAT ₦0.00" or "0%") and carry the footer "Supplier is a small business exempt from VAT registration under the Nigeria Tax Act 2025."

### WHT
- **Rates (resident payees, corporate and individual).** Security guarding 2%; cleaning 2%; staffing and labour supply 2% (5% only on a pure recruitment or placement fee); facility management 2% on routine operational services and 5% on a management, technical or consultancy fee (as in "Accountant's views" above: split the lines); reimbursed out-of-pocket costs 0%.
- **Base.** Always the amount before VAT. Never on the VAT.
- **No TIN.** The rate doubles (2% to 4%, 5% to 10%).
- **Small payers.** A small-company client need not deduct when the supplier has a valid TIN and total transactions with it are ₦2m or less in the calendar month. The app still applies no threshold (see above).
- **Wrong deductions.** Accept the payment, record the cash and the WHT actually deducted, and flag the invoice with the exact shortfall or excess ("WHT variance") for follow-up. Never block the bank match.
- **Settled.** An invoice is paid when cash received + WHT deducted (+ VAT withheld, for an MDA or agent) equals the invoice total. The WHT credit note is tracked separately: "WHT credit note pending", then "WHT credit note received". The credit is established on deduction; the credit note is needed for company income tax filing.
- **Credit notes.** Before the client pays: reduce the subtotal and work out the expected WHT again on the new pre-VAT amount. After the client has deducted and remitted WHT: the WHT is not reversed; the company keeps the WHT credit and refunds or credits the client only the net cash (plus the VAT adjustment).

### Owner's decisions (decided)
- **Consultancy WHT default: 5%** (owner's decision, 2 Dec 2026, consistent with the WHT Regulations 2024 as recorded above and the accountant's 1 Dec 2026 answer; no longer pending). Rate lines of service type "consultancy or professional services" (consultancy, technical, management and professional fees) start at 5%, editable per line (`private.default_wht_rate_bps`, `DEFAULT_WHT_BPS`; docs/FREELANCER_PACK.md slice FP.1). Services companies (`organisations.business_type = 'services'`) are offered the type and their new rate lines start on it; workforce companies see no change. It is a starting value only: the client decides what it deducts, and a difference shows as a WHT variance.

### Owner's decisions pending the accountant
- **Deposits and billing in advance for services companies** (owner's decision, 2 Dec 2026, an exception to docs/PHASE_6.md decision 3). The VAT and WHT treatment of deposit and final invoices waits for the accountant; the questions are in docs/FREELANCER_PACK.md section d.

### Records
- Keep invoices, credit notes, receipts and bank statements for at least **6 years after the end of the year of assessment** they relate to, and until any audit, objection or dispute is resolved (NTAA s.31(5)).
- Electronic records (PDF, CSV, database exports, scans) are valid if in English, legible, tamper-evident and exportable on demand. Keep the original bank statement files beside the reconciled records.

### Metalira's own subscription (Phase 9)
- Meta Lira Technology LTD charges no VAT while unregistered and under ₦100m turnover and ₦250m fixed assets. Voluntary registration is recommended (business clients can then claim input VAT, and Metalira recovers its own input VAT). Once registered, invoices follow NTA s.153, with 7.5% VAT shown separately.
- Business clients will usually deduct 2% WHT on the subscription (5% if it is bundled with technical or consultancy support).

### VAT report (L2.12, accountant pack)
- `vat-by-month.csv` in the accountant pack shows, per calendar month and for the year:
  - VAT on invoices issued (by issue date, accrual);
  - VAT on credit notes;
  - net VAT invoiced;
  - VAT withheld by clients (by the bank's value date);
  - the cash paid to invoices.
- **Gap, confirm with an adviser:** VAT *collected* (cash basis) is not worked out. When a client pays part of an invoice, it is not settled how much of that cash is VAT: pro rata to the invoice's VAT share, or VAT first. The app posts nothing that depends on it, and the pack's README tells the accountant so.

### To check before these become rules
- **Cash-basis VAT return.** Confirm the NTAA s.22(3) reference with the accountant. Until confirmed, the app keeps both reports (collected and invoiced) and posts nothing that depends on the choice.
- **Facility management.** The answer gives "5% or 2%"; the app keeps the split per rate line agreed on 19 Nov (2% service lines, 5% only on a separate management-fee line).
- **Company name.** The answer says "Metalira Technologies LTD"; the company is Meta Lira Technology LTD.
- **Section references.** NTA s.146, s.153 and s.156, NTAA s.22(3), s.31(5) and s.146(c) are as given by the accountant and not checked here.

## Rounding
- Compute in kobo integers. Round once, at the final value of each line, half-up. Use `allocateKobo` when splitting so parts sum to the whole.

## Leave presets (Phase 4)

Owner rule (20 Nov 2026): where a rule depends on Nigerian law or practice, build the best-fit options side by side; the owner tests them and drops the rest. Owner decision (21 Nov 2026), after review: keep two presets, A and B. **Preset C ("Public-service aligned") was dropped by the owner after review** and is not offered.

Leave setup (slice 4.1) offers the two presets. Each is a starting point the company edits, stored as its own `leave_types` and dated `leave_entitlements` rows, never hard-coded. Every preset card says: **These are starting values, not legal advice. Confirm them with an adviser.** None of this is legal advice, and the app never says it is.

The "App values" table under each preset is what the app stores. `src/lib/leave/presets.ts` and the database's `private.leave_preset_rows` must match it exactly (a unit test and the RLS suite check). Columns: code, name, counting, days a year, paid, pay percent, minimum service in months before the type can be asked for, months of service the pay needs (`-` for none), and whether a certificate is needed.

### Preset A, "Labour Act minimum"
Source: Labour Act, Cap L1 LFN 2004. Sections 18 and 16 as summarised by Chambers Employment 2025 (Nigeria), the DLA Piper leave FAQ (2024) and WageIndicator Nigeria. Section 54 text read by the owner on 21 Nov 2026 on the jurist.ng mirror (https://jurist.ng/labour_act/sec-54), a third-party copy, not the official gazette. **Confirm with an adviser.**

| Leave | Figure | Source | Check |
| --- | --- | --- | --- |
| Annual | 6 working days with pay, after 12 months' continuous service (`min_service_months` 12) | Labour Act s. 18, per DLA Piper, WageIndicator and Chambers | Confirmed by the secondary sources (21 Nov 2026 search); statute text not read |
| Sick | Up to 12 paid working days a calendar year, certified by a registered medical practitioner (`needs_certificate`) | Labour Act s. 16, per WageIndicator and DLA Piper | Confirmed by the secondary sources; statute text not read |
| Maternity | 12 weeks (84 calendar days): 6 weeks before confinement (on a medical certificate that she will probably be confined within 6 weeks) and 6 weeks after it | Labour Act s. 54(1)(a) and (b), jurist.ng mirror | Verified against the jurist.ng mirror (21 Nov 2026); not checked against the official gazette |
| Maternity pay | No less than 50% of the wages she would have earned, only if she has been continuously employed by the employer for 6 months or more immediately before the absence (`pay_percent` 50, `pay_min_service_months` 6; the leave itself needs no minimum service) | Labour Act s. 54(1)(c), jurist.ng mirror | **Verified** against the jurist.ng mirror (21 Nov 2026); not checked against the official gazette |
| Paternity | None | The Labour Act has no private-sector paternity entitlement | Per Chambers and DLA Piper |
| Compassionate | None | Not in the Labour Act | Per DLA Piper |

App values, preset A:

| Code | Name | Counting | Days | Paid | Pay % | Min service | Pay service | Certificate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| annual | Annual | working_days | 6 | yes | 100 | 12 | - | no |
| sick | Sick | working_days | 12 | yes | 100 | 0 | - | yes |
| maternity | Maternity | calendar_days | 84 | yes | 50 | 0 | 6 | yes |

Notes:
- s. 54(4): while a woman is absent under s. 54, no employer may give her notice of dismissal during the absence, or notice that would expire during it. The app does not enforce this (dismissal is outside the product); it is recorded here so HR sees it.
- The Act's sick-leave and annual-leave rules cover "workers" as the Act defines them; sick leave for managerial and professional staff is set by their contracts. Companies set such staff's figures by contract.
- A Lagos State maternity rule is outside what the app enforces.
- Below 6 months' service the maternity leave can still be taken; what it pays then is a Phase 5 question (open).

### Preset B, "Common private-sector practice"
Source: market practice described in Chambers Employment 2025 (Nigeria), the Payoneer Nigeria leave policy guide and the CXC Nigeria employment guide. Not a statute. **Confirm with an adviser.**

| Leave | Figure | Source |
| --- | --- | --- |
| Annual | 15 working days | Common practice (Payoneer, CXC) |
| Sick | 12 working days | Labour Act figure, commonly kept (WageIndicator) |
| Maternity | 12 weeks (84 calendar days), full pay | Common practice (Payoneer, CXC) |
| Paternity | 5 working days | Common practice (Payoneer, CXC) |
| Compassionate | 3 working days | Common practice (CXC) |

App values, preset B:

| Code | Name | Counting | Days | Paid | Pay % | Min service | Pay service | Certificate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| annual | Annual | working_days | 15 | yes | 100 | 0 | - | no |
| sick | Sick | working_days | 12 | yes | 100 | 0 | - | yes |
| maternity | Maternity | calendar_days | 84 | yes | 100 | 0 | - | yes |
| paternity | Paternity | working_days | 5 | yes | 100 | 0 | - | no |
| compassionate | Compassionate | working_days | 3 | yes | 100 | 0 | - | no |

Certificates for sick and maternity leave in preset B are a product choice that follows preset A's rule, not a statement of practice.

### How the app uses them
- Applying a preset adds the types the company doesn't have (first version from 1 January this year) and, for types it has (found by code), sets the preset's rules and adds a new version from the next 1 January or tomorrow. The company's other types are never deleted or changed.
- Leave year: calendar year; joiners prorated (days left in the year ÷ days in the year, half up to a whole day); no carry-over unless the company sets a cap per type (owner decisions 2, Phase 4). The proration method is a product default, not a legal rule.
- Working-day types skip the worker's off-days and the company's public holidays; maternity counts calendar days (PHASE_4.md "Choices made in this plan").
- `pay_percent` and `pay_min_service_months` are stored for Phase 5; Phase 4 does no pay maths.

Sources (web search 20 and 21 Nov 2026):
- Labour Act s. 54, jurist.ng mirror (third-party copy, not the official gazette), read by the owner 21 Nov 2026: https://jurist.ng/labour_act/sec-54
- Chambers and Partners, Employment 2025, Nigeria: practiceguides.chambers.com/practice-guides/employment-2025/nigeria
- DLA Piper, Employee leave in Nigeria: frequently asked questions (2024): dlapiperafrica.com/en/nigeria/insights/2024/frequently-asked-questions-employee-leave-in-nigeria.html
- WageIndicator Nigeria, sick leave, maternity and family responsibilities: wageindicator.org/en-ng/work-in-nigeria/labour-law
- Payoneer, Leave policy in Nigeria: payoneer.com/en-in/resources/workforce-management/leave-policy/nigeria/
- CXC Global, Nigeria employment guide (cited in the 20 Nov search; not re-checked on 21 Nov)
- Labour Act, Cap L1 LFN 2004 (PLAC): lawsofnigeria.placng.org/laws/L1.pdf (not read in full)

## Leavers and offboarding presets (Lira 19, slice L2.14; proposed 3 Dec 2026)

**Owner decision (3 Dec 2026): keep preset A ("Labour Act minimum notice"); presets B and C are dropped.** Notice days stay editable by HR with a reason, which covers staff outside the Act and end-of-season leavers. Confirm preset A with an employment lawyer before it ships. B and C are kept below as the research record.

**Confirm with an adviser.** Owner rule (3 Dec 2026): build the three best-fit options as editable presets; the owner tests them and drops two. These are starting values, not legal advice, and every preset card in the app says so. Nothing here changes the final-pay items above ("Leavers' final pay"), which the tax adviser confirmed (answer 19). The presets only pre-fill the **notice days** that HR can still change with a reason, and they set what the offboarding card checks.

**How these sources were read (3 Dec 2026).** The session's network blocked every legal site (jurist.ng, PLAC's lawsofnigeria.placng.org, mondaq.com, wageindicator.org), so **no statute text and no article was opened**. Every figure below comes from web-search result summaries of the sources named, and is marked that way. Read the Labour Act text (Cap L1 LFN 2004) before any of this ships.

### Preset A, "Labour Act minimum notice"

For "workers" as the Labour Act defines them (manual and clerical staff). Administrative, executive, technical and professional staff are outside the Act (s.91, per search summaries) and follow their contracts: use preset B for them.

| Rule | Figure | Source | Check |
| --- | --- | --- | --- |
| Notice by length of continuous service | 1 day under 3 months; 1 week from 3 months to under 2 years; 2 weeks from 2 years to under 5 years; 1 month from 5 years | Labour Act s.11(2), as summarised by WageIndicator ("Notice and severance"), Teamed's Nigeria termination guide and a Mondaq article on termination | Search summaries only; the sources word the edges slightly differently ("up to" or "under"). Statute text not read |
| Notice days the app pre-fills | 1, 5, 10, 20 working days (1 week = 5 and 1 month = 20, the convention "Leavers' final pay" already uses) | Product reading | Owner to confirm |
| Pay in lieu of notice | Allowed; basic money wages only, no overtime or allowances | Labour Act s.11(6) and s.11(9), per search summary of the jurist.ng copy; already in "Leavers' final pay" (adviser answer 19) | Adviser-confirmed item; s.11(9) text not read by Claude |
| Untaken leave | Paid after 6 months' continuous service | Labour Act s.18(4) (adviser answer 19) | As "Leavers' final pay" |
| Redundancy | Inform the union or workers' representatives of the reasons and scale; apply "last in, first out" within the category, weighing skill, ability and reliability; use best endeavours to negotiate redundancy pay | Labour Act s.20(1)(a) to (c), per search summaries of Mondaq ("Redundancy: a synopsis"), BusinessDay ("Redundancy procedure under Nigerian labour law") and the Aelex note | Search summaries only. The app shows these as a checklist the person ticks; it never judges them |

### Preset B, "Contract terms"

For staff whose contracts set notice (commonly managers and professionals), and for any company that wants its own figures. **Metalira supplies no figure here:** the company types its notice days for confirmed staff and for staff on probation (blank until set, and the card refuses to pre-fill until they are). Searches found no reliable common figure to offer:
- one LinkedIn post repeats the s.11 bands;
- one commercial guide (RemotePass) gives a 14-day probation notice citing a "Decree-Law No. 33 of 2021" that could not be traced to Nigerian law, so it is not used.

Sources:
- Chambers Employment 2025, Nigeria: contracts may set longer notice than the Act. Search summary only.
- BusinessDay, "The law governing probation period of employees in Nigeria": a shorter notice is usually used during probation. Search summary only.

### Preset C, "Fixed term or end of season"

For contracts that end on an agreed date (seasonal cleaners, project crews, temporary guards).

| Rule | Figure | Source | Check |
| --- | --- | --- | --- |
| Ending on the agreed date | No notice pre-filled (0 days), no pay in lieu | NICN 2025 decisions, per search summary: a fixed-term contract ends on its date without further action unless renewed (Alimonos v Honeywell Flour Mills, 2025; a 2025 judgment citing Dixon v BBC (1979)) | Search summaries only; judgments not read |
| Ending before the agreed date | Not pre-filled: HR enters notice and any compensation with a reason | One uncited guide says early termination needs compensation for the rest of the term; **not used** as a rule | Lawyer |
| Untaken leave | As preset A (s.18(4)) | Adviser answer 19 | |

### Rules all three share

- **A reason for every leaver.** The card asks for a category (resigned, dismissed, redundancy, contract ended, end of season, other) and a short reason. Recent NICN decisions treat ending employment without a valid reason as an unfair labour practice, citing ILO Convention 158 (Chambers Employment 2025 trends; search summary only). The app records the reason; it doesn't judge it.
- **When final pay is paid.** No statutory deadline was found. Commercial guides disagree ("on the last working day" or "within 7 days", both uncited). App default: the next regular run, or a final-pay off-cycle run when HR chooses one. Lawyer.
- **Company property not returned.** Not deducted from final pay. Deductions from wages are limited by the Labour Act (s.5, "Deductions from wages" above); this is a lawyer question.
- **Rule 6 and rule 9 apply.** Final pay goes in the bank file the company uploads.

## Probation presets (slice L2.18; proposed 3 Dec 2026)

**Owner decision (3 Dec 2026): keep preset A (3 months, no extension); presets B and C are dropped.** Confirm with an employment lawyer before it ships. B and C are kept below as the research record.

**Confirm with an adviser.** Same owner rule: three options, the owner drops two. The same source caveat applies (search summaries only, no page opened, 3 Dec 2026).

What the searches agree on:
- No Nigerian statute sets a probation length. Probation exists only by contract and must be written into it (BusinessDay legal digest on probation; the ALP note "The practice of probationary employment in Nigeria"; Deloitte's international employment law guide, Nigeria).
- Three months is the most common length, and three to six months the usual range (the same sources and RemotePeople; search summaries).
- **Extensions are risky.**
  - In *Ann Chiamaka Nwanguma v Artee Industries Ltd & Ors* (NICN, Enugu division, judgment 15 Oct 2024, per DLA Piper and Mondaq summaries; suit number not found), a 6-month probation was kept going for about 17 months. The court held there is no room to extend probation beyond what the contract stipulates, and awarded ₦500,000 damages.
  - Commentators contrast it with *Adefisoye Stephen Abiodun v Safari Support West Ltd*, where a one-sided extension without written notice was held unjust.
  - The commentators differ on whether a contract clause allowing extension is still valid after Nwanguma.
- The Labour Act s.7(1) requires a written statement of the main terms (including wages and notice) within 3 months of the start. Some commentators liken this to probation; it is not a probation rule (jurist.ng copy of s.7 and practitioner summaries; search summaries only).

| Preset | Length | Extension | Source |
| --- | --- | --- | --- |
| A, "3 months" | 3 months from the start date | None | Most common practice (BusinessDay, ALP, RemotePeople; search summaries) |
| B, "6 months" | 6 months from the start date | None | Upper end of common practice; the length in Nwanguma (DLA Piper summary) |
| C, "As the contract says" | Company-set, 1 to 12 months | One extension, only if the company says its signed contracts allow it, recorded in writing before the end date with a reason; the app refuses it after the end date | Abiodun v Safari Support West (written notice); **high risk after Nwanguma**: lawyer before use |

Rules all three share (product rules, not law):
- **People decide.** The app never confirms or ends a probation on its own. A probation past its end date with no decision shows "Decision overdue".
- **Reminders.** A reminder goes to HR 14 days before the end date. A separate reminder for the s.7 written statement goes 3 months from the start.
- **Notice during probation** comes from the company's offboarding preset. Under preset A, the s.11(2) band for under 3 months is 1 day; staff on probation longer than 3 months move into the next band by length of service.
- **Leave.** Probation doesn't change leave entitlements; the leave presets' minimum service rules apply as they are.

### Sources (web search, 3 Dec 2026; no page opened)
- Labour Act, Cap L1 LFN 2004, ss.7, 11, 18, 20, 91: PLAC copy lawsofnigeria.placng.org/laws/L1.pdf and jurist.ng mirror (jurist.ng/labour_act/sec-7, sec-11, sec-20). Not read: blocked by the session's network.
- WageIndicator Nigeria, "Notice and severance": wageindicator.org/en-ng/work-in-nigeria/labour-law/contracts-and-dismissals/notice-and-severance/
- Teamed, Nigeria termination and severance: teamed.global/country-hiring-guides/nigeria/termination-and-severance
- Mondaq, "The position of the Nigerian courts on termination of employment (part I)": mondaq.com/nigeria/employment-litigation-tribunals/1223988
- Mondaq, "Redundancy: a synopsis of the law and practice in Nigeria": mondaq.com/nigeria/redundancylayoff/1154400
- BusinessDay, "Redundancy procedure under Nigerian labour law": businessday.ng/news/legal-business/article/redundancy-procedure-under-nigerian-labour-law/
- Aelex, "Redundancy procedure under Nigerian labour law" (PDF): aelex.com/wp-content/uploads/2023/06/REDUNDANCY-PROCEDURE-UNDER-NIGERIAN-LABOUR-LAW-2.pdf
- Chambers and Partners, Employment 2025, Nigeria (law and practice; trends and developments): practiceguides.chambers.com/practice-guides/employment-2025/nigeria
- BusinessDay, "The trusted advisors legal digest: the law governing probation period of employees in Nigeria": businessday.ng/news/legal-business/article/the-trusted-advisors-legal-digest-the-law-governing-probation-period-of-employees-in-nigeria/
- ALP, "The practice of probationary employment in Nigeria" (PDF): alp.company/sites/default/files/The%20Practice%20of%20Probationary%20Employment%20in%20Nigeria_0.pdf
- DLA Piper, "An employer's right to extend probationary periods: analysis of Ann Chiamaka Nwanguma v Artee Industries Limited & Ors" (2025): dlapiperafrica.com/en/nigeria/insights/2025/
- Mondaq, "Extension of probation period: analysis of Ann Chiamaka Nwanguma v Artee Industries Ltd's case": mondaq.com/nigeria/employment-litigation-tribunals/1617430
- Deloitte, International employment law guide: Nigeria: deloitte.com/global/en/services/legal/analysis/international-employment-law-guide/international-employment-law-guide-nigeria.html
- RemotePeople, Probation period in Nigeria: remotepeople.com/countries/nigeria/employer-of-record/probation-period/
- RemotePass, Terminating employees in Nigeria (used only to show what was **not** relied on): remotepass.com/country/nigeria/termination

## Certificates and licences presets (slice L2.16; proposed 4 Dec 2026)

**Confirm with an adviser.** These are starter lists the company edits, not legal requirements. Same owner rule as the other presets: three options for security companies, and the owner drops two after testing. The other sectors have one starter list each. The app only warns: a missing or expired certificate never blocks a shift (owner answer 11, 3 Dec 2026).

What the searches found (web search, 4 Dec 2026; summaries only, no page relied on in full):
- **Security companies.** The Private Guard Companies Act, Cap P30 LFN 2004, requires the company to be licensed by the Minister of Interior through the NSCDC, and lets the Minister approve a training syllabus for guards. It sets no individual guard licence and no renewal period for a guard's own certificate.
- **NSCDC practice.** NSCDC press statements say guards must be trained and certified at its colleges or accredited centres before they are deployed. No published renewal period for a guard's training certificate was found.
- **Reform.** The Federal Ministry of Interior announced a reform of the private security industry in 2024. Rules may change: check before relying on any of A, B or C.
- **Other sectors** (starting points only): the FRSC driver's licence (National Road Traffic Regulations 2012); the Nursing and Midwifery Council of Nigeria practising licence, renewed on the Council's cycle; offshore safety training (OPITO BOSIET, then FOET), which is an industry standard that clients ask for, not Nigerian law.

| Preset | Types | Renewal | Why |
| --- | --- | --- | --- |
| A, "NSCDC-accredited guard training" | Guard training certificate (number and copy); supervisor training certificate | Expiry date per certificate, warned 30 days before. The company sets a yearly refresher by its own policy | NSCDC says guards are trained and certified before deployment; a yearly refresher is a company policy, not a rule found |
| B, "Training once, no renewal" | Guard training certificate (number and copy), usually with no expiry date | None for the guard; only the company's own NSCDC licence is renewed (not tracked here) | The Act licenses the company, not each guard |
| C, "Training and a yearly background check" | Guard training certificate; police character certificate | Character certificate yearly, warned 45 days before | Many clients ask for a police check; a yearly cycle is common practice, not law |

How the app uses them:
- A preset adds its types to the company's list (skipping names it already has) and the post roles each one is needed for. The company then edits warning days, whether the number or a copy is needed, and the roles.
- The roster warns on the shift's date: "No Guard training certificate on file" or "… expires 12 Jan". It never blocks.
- Reminders are one fixed message by inbox and email, at most once in 7 days per certificate. No SMS.

### Sources (web search, 4 Dec 2026; summaries)
- Private Guard Companies Act, Cap P30 LFN 2004 (PLAC copy): placng.org/lawsofnigeria/laws/P30.pdf
- NSCDC, private guard companies licensing portal: nscdc.gov.ng/?p=2566
- Mondaq, guide to setting up a private guard company in Nigeria: mondaq.com/nigeria/shareholders/1031026
- Leadership, "NSCDC licenses 44 new private guard companies" (training and certification before deployment): leadership.ng/nscdc-licenses-44-new-private-guard-companies
- Federal Ministry of Interior, "FG to reform, strengthen Nigeria's private security industry" (2024): fmino.gov.ng/fg-to-reform-strengthen-nigerias-private-security-industry/
- FRSC, National Road Traffic Regulations 2012 (driver's licence classes and renewal)
- Nursing and Midwifery Council of Nigeria, practising licence renewal
- OPITO, BOSIET and FOET standards (industry, not law)
