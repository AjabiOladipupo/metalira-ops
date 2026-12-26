# Nigerian payroll and billing rules

Every rule here is stored as a dated `tax_rule_sets` row or a dated company setting, not hard-coded. If code needs a rule that is not here, stop and ask.

**Status (25 Nov 2026).** The company's tax adviser answered the 27 payroll questions below. Where the adviser confirmed a rule it is marked **Confirmed by the tax adviser** with its source; the old "confirm with a tax adviser" marks are gone from those rules. Answers 24 to 26 are employment-law points: the adviser asked that they be confirmed with an **employment lawyer**, who answered on 4 Dec 2026 (below). The owner's product decisions are marked **Owner decision**. Each rule set version still shows "Confirm with a tax adviser before the first live payroll" in the app until the owner records the adviser's confirmation on that version (`confirm_tax_rule_set`).

**Update (4 Dec 2026).** The company's employment lawyer and its accountant answered the open questions: see "Employment lawyer's answers (4 Dec 2026)" and "Accountant's answers (4 Dec 2026)" below. The answers are recorded as the owner reported them; Claude has not checked the section numbers the advisers cite. Where an answer differs from what the app does today, the rule says so and "change planned (see gap list)": each of the two sections ends with its list of planned changes and the slice for each. Until a planned change merges, the app keeps working as described in the rest of this file.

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
| Pay in lieu of untaken annual leave | By law on leaving, pro rata to the months worked, whatever the length of service (Labour Act s.18(1) and s.18(4); employment lawyer's follow-up answer 7, 4 Dec 2026) | Basic money wages only: untaken days × basic × 12 ÷ annual working days (260 by default; employment lawyer, answer 7; built in slice LW.1). Days pre-filled by the owner's formula below; editable with a reason | Taxable |
| Pay in lieu of notice | Where notice isn't given (Labour Act s.11(6) to (9)) | Basic money wages only: notice days × basic daily rate; editable with a reason | Taxable, unless part of a redundancy or loss-of-office settlement |
| Gratuity | Only if the contract says so | Amount entered by HR | Taxable |
| Redundancy, or compensation for loss of employment | Labour Act s.20; the amount is negotiated | Amount entered by HR | Exempt up to ₦50,000,000; only the excess is taxable |

How the app applies it, and the gaps the adviser text leaves (product readings, flagged for the adviser):
- **Basic daily rate.** The adviser says "basic daily rate" without defining it. The app uses the basic monthly pay of the pay version in force on the last day ÷ the company's `hourly_rate_divisor_days` (20), the divisor the pay policy already uses. Daily and hourly pay rates get no pre-fill: HR enters the amount with a reason. **The employment lawyer (4 Dec 2026, answer 7)** gives leave pay as accrued unused days ÷ annual working days (typically 260 or 261) × annual basic wage, or the contractual daily rate × the unused days, without overtime and allowances unless the contract says otherwise (s.18(3)). Leave in lieu now uses annual basic ÷ annual working days (260 by default, a dated company setting; built in slice LW.1); before LW.1 it was ÷ 20, about 8% more. Notice pay keeps ÷ 20 (owner, 4 Dec 2026).
- **Untaken leave days** (**Owner decision**, 25 Nov 2026; the pro-rata method is **confirmed by the employment lawyer (4 Dec 2026)**, answer 7: accrued leave in proportion to the months worked): the yearly entitlement of the annual leave type (code `annual`) in force on the last day × the complete months worked in that leave year (from 1 January, or the start date when later) ÷ 12, less the days already taken that year, rounded down to whole days, whatever the length of service (**the employment lawyer's follow-up answer 7, 4 Dec 2026**: no 6-month bar; built in slice LW.1; it was 0 below 6 months). Below 12 months' service under preset A the entitlement is still prorated from the start date (preset A's 12-month wait for taking leave isn't applied to pay on leaving). HR can change the days with a reason, and the form shows how the pre-fill was worked out. A month counts once the day after the last day reaches the start date plus that many months, the start day clamped to the month's end.
- **Labour Act s.18 and s.18(4).** Preset A's annual leave row cites s.18 as a whole (6 working days after 12 months' continuous service, from secondary sources); the adviser's answer 19 cites s.18(4) for pay in lieu of untaken leave on leaving, owed after 6 months' continuous service. They are read as two rules, not a conflict: preset A says when leave can be taken; s.18(4) says what is paid for untaken leave when employment ends. **The employment lawyer (4 Dec 2026, answer 7)** agrees with the two-rule reading: s.18 sets at least 6 working days' paid leave after 12 months' continuous service (12 days for persons under 16), and s.18(4) requires pay in lieu of accrued leave, in proportion to the months worked, where employment ends before a full 12-month cycle. The lawyer's follow-up answer 7 settles the 6-month threshold the tax adviser gave (answer 19): there is no statutory bar, and pay on leaving is pro rata for everyone (built in slice LW.1).
- **Notice period.** The app holds no notice period, and the Labour Act s.11 notice lengths aren't in the adviser text, so HR enters the notice days (1 week is 5, 1 month is 20); the amount is pre-filled from them. **Confirmed by the employment lawyer (4 Dec 2026)**, answer 6: under 3 months' service 1 day; 3 months to under 2 years 1 week; 2 years to under 5 years 2 weeks; 5 years or more 1 month (s.11). Offboarding preset A pre-fills these bands (**built in slice L2.14, 5 Dec 2026**: the employee page's End employment and Lira's card; HR changes the days with a reason).
- **The ₦50,000,000 cap** is stored on each dated rule set version (`tax_rule_sets.loss_of_office_exempt_kobo`). It is **per person, cumulative** (**Owner decision**, 25 Nov 2026; the adviser text didn't settle per payment or per person): across every redundancy item (and notice pay marked as part of the settlement) on runs not discarded or reversed, drafts included. No other earning can be exempt from PAYE (the database refuses one). Payments made before the company used Metalira aren't known to the app.
- **Notice pay in a settlement** shares the same cap as the redundancy payment (the app's reading of "unless part of a redundancy or loss-of-office settlement").
- **Gross misconduct** (employment lawyer's follow-up answer 7): it can forfeit only contractual leave above the statutory minimum, and only where the contract expressly says so. The statutory part is still paid; the form says so, and HR changes the days with a reason.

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
- **Extra pay for holiday work** (adviser answer 24; **Owner decision**, slice 5.9c): set per company as `payroll_holiday_pay_rates.multiplier_bps`, dated versions (default 10000, 1.0×). Every minute worked on a public holiday earns normal pay plus extra pay of the hourly (overtime) rate × the multiplier: at ₦750 an hour and 1.5×, ₦750 normal + ₦1,125 extra = ₦1,875 an hour. The owner and HR change it in Settings > Payroll rules (Finance reads it; owner decision, 25 Nov 2026, slice 5.10), from tomorrow or later, audited; the earnings stage uses the multiplier in force on the day worked. The adviser: holiday pay is contract-driven and there is no statutory multiplier (Public Holidays Act s.4; Labour Act s.13 and s.17). **Confirmed by the employment lawyer (4 Dec 2026)**, answer 1: the Labour Act prescribes no overtime or public-holiday multiplier; extra pay or time off in lieu is set by the contract or collective agreement. The app allows 1.0× to 5.0× (a product limit: below 1.0× the holiday line would also underpay the day's overtime minutes).
- **Daily workers** (`employment_type = daily`): paid daily rate × days worked. Overtime is allowed and paid at their normal hourly rate. Starting rule set NTA 2025 v1 (slice 5.0): No PAYE, no pension, no NSITF, no ITF, and they are left out of the employer levy base. **Superseded** by adviser answer 9, now also the **Owner decision**: PAYE (with the minimum-wage exemption), pension, NSITF and ITF all apply to daily workers; NHF is optional. Slice 5.9a builds it.

Phase 5 defaults (docs/PHASE_5.md, built in slices 5.1 to 5.8), with the adviser's answers:

- **Hourly-rate pay** (`pay_type` hourly): approved worked minutes × hourly rate ÷ 60, overtime minutes at the hourly rate × the overtime multiplier; statutory deductions as for monthly workers. **Confirmed by the tax adviser** (answer 11).
- **A day that is both an off day and a public holiday** pays the larger of the two rules (one 8-hour overtime shift, or the minutes worked at the holiday rate), never both. Product rule.
- **Daily and hourly workers get no leave pay** (and no leave deduction): they are paid for days or minutes worked. Leave still counts against their balance. Product rule.
- **Public holidays are left out of an unpaid or part-paid working-day leave deduction**, as the leave counter leaves them out of a working-day request; they stay in the rostered-day base, so a monthly worker keeps the holiday's pay. Calendar-day leave (maternity) keeps them in the deduction. Product rule.
- **Holiday minutes are paid once at the holiday rate**: every minute worked on a public holiday (worked plus overtime) is paid at the overtime rate × the company's holiday multiplier, on top of normal pay; its overtime minutes are not paid again as overtime. A monthly worker rostered on a holiday who doesn't work keeps full pay.
- **Maternity** (Labour Act s.54, preset A below): **Confirmed by the tax adviser** (answer 25) and **confirmed by the employment lawyer (4 Dec 2026)**, answer 2: 12 weeks (6 before and 6 after confinement); at least 50% of the wages she would have earned with 6 months' service or more; below 6 months no statutory pay (unpaid), though the right to be absent and job protection still apply. That is what preset A and the pay engine do. The lawyer adds 30 minutes twice a day for nursing during working hours after her return: **not built, change planned (see gap list)**.
- **Tax year = the calendar year of the pay date** (slice 5.5): a payslip's "This year so far" sums the worker's released payslips whose pay date falls in the same calendar year. **Confirmed by the tax adviser** (answer 27, NTA s.202).

### Deductions from wages

- **Cap** (answer 26, Labour Act s.5(7), with s.5(1), s.4 and s.5(5)): deductions from a worker's wages may not exceed one-third of the monthly wages. **Owner decision**: statutory deductions (PAYE, pension, NHF) sit outside the cap. Slice 5.9a builds the cap. **Confirmed by the employment lawyer (4 Dec 2026)**, answer 3: PAYE, pension and NHF sit outside the cap and take priority over it.
- **What the cap covers** (**Owner decision**, 25 Nov 2026, slice 5.10; answered by the employment lawyer, 4 Dec 2026, answer 3): the one-third is of the payslip's gross before recoveries. The lawyer confirms clawbacks of overpayments inside the cap and late-approved unpaid leave arrears outside it (a reduction of unearned wages, not a deduction). The lawyer puts the cap's **base after same-year unpaid leave arrears** (the period's earned gross, net of unearned absence adjustments); **built in slice LW.1**: the base is earnings before recoveries less the same-year unpaid leave arrears the payslip takes. A rotation's wage adjustment for unworked days (L2.19) is a negative earning, so it lowers the base the same way and is never inside the cap (follow-up answer 6). On a leaver's final payslip only set-offs under a recorded signed agreement and overpayment corrections inside the 3-month window are outside the cap; every other deduction stays under it (Claude default under the owner's delegation, 4 Dec 2026, money review H1: Labour Act s.5(1) with answers 3 and 5; confirm with an adviser). Earlier-year unpaid leave arrears also come off the base (**Owner decision**, 4 Dec 2026, below). Inside it: a same-year pre-tax clawback of an earlier overpayment, together with loans, advances, the carried deduction and other non-statutory deductions (the clawback first, then the carried deduction, then the others in the order added). Whatever doesn't fit carries forward after tax. Outside it: late-approved unpaid leave arrears, whatever the year (same-year arrears before tax, earlier-year arrears after tax), which the adviser treats as a reduction of earned wages rather than a deduction; only what the payslip can pay limits them.
- **Net pay below ₦0** is never paid; the rest of a deduction is carried to the next run (Phase 5 open question 6, product rule).
- **A leaver** has no later payslip, so a carry on their final payslip can't be recovered through payroll; the run warns "₦X can't be recovered through payroll: the worker is leaving" (slice 5.10). Product decision (coordinator, 25 Nov 2026). **The employment lawyer (4 Dec 2026, answer 3)** says the one-third cap does not apply to a leaver's final payslip: it protects ongoing periodic wages, and on termination all lawful debts owed to the employer may be set off against final terminal benefits. Loans and advances may be set off against final pay where there is a written loan or advance agreement, or express written consent to set-off on exit (answer 5). The app still caps the final payslip and doesn't take future instalments: **differs, change planned (see gap list)**.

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

1. **Public holiday work.** Paid as the minutes actually worked (worked plus overtime) at the overtime rate × the company's holiday multiplier (default 1.0×), on top of normal pay; a monthly worker rostered on a holiday who doesn't work keeps full pay. The multiplier is the owner's decision on adviser answer 24 (contract-driven, no statutory multiplier). Built in slice 5.9c. Confirmed by the employment lawyer (4 Dec 2026).
2. **"Gross" for the hourly rate.** Stays the full monthly gross (basic + housing + transport + other allowances): the owner's pay policy. Not a tax rule.
3. **Pension remittance date.** Adviser answer 20: 7 working days from the actual payment of salary, the next working day being day 1 (PRA s.11(3)(b)). Replaces the Phase 5 default (pay date rolled back, counted as day 1). Built in slice 5.9b.
4. **Working days and due dates.** Adviser answers 21 and 22: federal and state gazetted public holidays (Public Holidays Act Cap P40); PAYE by the 10th (penalty after the 21st; Form H1 by 31 January), NHF within 1 month, NSITF by the 15th, ITF by 1 April. Built in slice 5.9b.
5. **Corrections and clawbacks.** Adviser answers 16 and 17: an underpayment is taxed in the month paid (prior-year arrears on a cash basis; the worker may apply to spread them); an overpayment is clawed back before tax within the same tax year and recovered net for a prior year, within 3 months (Labour Act s.5(5)). Built in slice 5.9a.
6. **Off-cycle and one-off pay.** Adviser answers 4 and 15: the month-aggregate method was agreed and is superseded by the cumulative year-to-date method (NTAA s.51(6)). Built in slice 5.9a.
7. **Leave encashment and terminal benefits.** Adviser answer 19: the four final-pay items above, built in slice 5.9c.
8. **A remittance paid for a reversed run.** Adviser answer 23: offset, or a credit carried forward, is the primary route. The app's refund or offset record (slice 5.7c) stays; offset is the one to choose first.
9. **A cap on deductions from wages.** Adviser answer 26: one-third of monthly wages (Labour Act s.5(7)); statutory deductions outside the cap by the owner's decision. Built in slice 5.9a. Answered by the employment lawyer (4 Dec 2026): statutory deductions outside, confirmed; the cap's base and leavers' final payslips differ (change planned).
10. **Leave approved after its month was paid.** Adviser answer 18: deducted before tax, reducing taxable pay and the pension base in the month processed (replacing the after-tax default of slice 5.7c). Built in slice 5.9a.

### Answered by the employment lawyer (4 Dec 2026)

The list that stood here ("Still for the employment lawyer") was answered on 4 Dec 2026. Each answer is in "Employment lawyer's answers (4 Dec 2026)" below:
- public holiday pay (answer 1); maternity and pay below 6 months' service (answer 2);
- the deduction cap: statutory deductions outside it, clawbacks inside, leave arrears outside, its base, and leavers' final payslips (answer 3);
- the 3-month window (answer 4) and future loan instalments on a leaver's last payslip (answer 5);
- notice periods (answer 6); the leave-in-lieu formula and the s.18 / s.18(4) reading (answer 7);
- the National Minimum Wage Act's floor in practice (answer 8).

What is still open after these answers is under "Still open after the 4 Dec answers" in that section.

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
10. **Clawbacks are cut to fit and carried**: a same-year clawback comes off before tax up to what the corrected payslip's taxable earnings paid (less earlier clawbacks of the same payslip), what the month's pay can bear and the one-third cap; the rest is recovered after tax in later runs. Owner decision on the cap (25 Nov 2026), confirmed by the employment lawyer (4 Dec 2026, answer 3: clawbacks inside the cap); the cut-and-carry mechanics are a product decision (coordinator, 25 Nov 2026), pending adviser.
11. **The 3-month window** (answer 17, Labour Act s.5(5)) is measured from the corrected payslip's pay date to today, in calendar months with the day clamped to the month's end (25 Nov reaches back to 25 Aug), when the correction is added and again at approval. Product decision (coordinator, 25 Nov 2026, slice 5.10 money review L5). **The employment lawyer (4 Dec 2026, answer 4)** measures it backward from the date the deduction is actually made on a payslip to the date the overpayment was paid: only overpayments made in the 3 months before that deduction may be deducted without the worker's agreement. The app measures to today rather than to the pay date of the payslip that takes the deduction, and doesn't check the window again for a remainder carried to a later run: **differs, change planned (see gap list)**.
12. **Leave arrears of an earlier tax year are recovered after tax** (answer 18 speaks of the month processed, not of a prior year): unpaid leave approved after its period was paid, where that period's pay date was in an earlier tax year, comes off net pay as a deduction, outside the one-third cap. Product decision (coordinator, 25 Nov 2026, slice 5.9a), pending adviser.
13. **Same-year leave arrears are cut to fit and carried**: they come off before tax up to what the month's pay can bear, keeping room for the employee pension and NHF; the rest carries forward and comes off after tax in later runs. Product decision (coordinator, 25 Nov 2026, slice 5.9a money review M2), pending adviser.
14. **The one-third cap rounds down to the kobo, and pension and NHF room is kept before a pre-tax recovery**: the cap is gross before recoveries × 1 ÷ 3, rounded down; a pre-tax recovery (clawback or leave arrears) never takes the pay the employee pension and NHF still need. Product decision (coordinator, 25 Nov 2026, slices 5.9a and 5.10), pending adviser (the pension and NHF room). The employment lawyer (4 Dec 2026, answer 3) puts the base after same-year leave arrears, not before every recovery: change planned (see gap list).
15. **NSITF's regular payroll** (answer 7): basic, housing, transport, other allowances, daily and hourly pay, leave deductions, refunds of regular leave deductions, and run adjustments HR marks as a recurring allowance (an earning over 2 or more instalments). Irregular, left out: overtime, off-day and public-holiday pay, one-off earnings, bonuses and arrears even when paid in instalments, clawbacks and every final-pay item. Product decision (coordinator, 25 Nov 2026, slice 5.10 money review L4: an explicit flag on the adjustment), pending adviser.
16. **Lira's minimum-wage check** (slice L2.4, docs/LIRA.md decision 15): a monthly worker is counted as below the floor when the full contracted monthly amount of their pay version in force at the end of the period (basic plus allowances, before deductions) is less than the floor. Unlike reading 6, which tests NHF against the regular lines of the month's payslip, this reads the pay version itself, so a joiner or leaver paid for part of the month isn't flagged. The floor is `minimum_wage_monthly_kobo` in the rule set the period's run was worked out with, or, with no run yet, the version in force on the period's default pay date; that version is either the app's starting template (NTA 2025 v2) or a version the owner or HR saved, and the check says which. Daily and hourly workers are **not compared**: the app has no rule for turning a daily or hourly rate into a monthly figure, and none is invented here. The check only counts and links to the screens; it changes no pay. Product decision (coordinator, 3 Dec 2026). **The employment lawyer (4 Dec 2026, answer 8)**: "wages" means total emoluments (basic plus fixed cash allowances such as housing and transport, without reimbursable expenses and overtime), so comparing basic plus allowances **matches**. For daily, hourly and part-time workers the monthly floor is prorated by the hours or days worked against a standard full-time schedule (typically 40 hours a week, or 22 to 26 days a month). The check doesn't compare them yet: **not built, change planned (see gap list)**; the standard schedule is an owner choice.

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
| 24 | Public holiday pay | Contract-driven, no statutory multiplier; default 1.0×, company may change (confirmed by the employment lawyer, 4 Dec 2026) | Public Holidays Act s.4; Labour Act s.13, s.17 |
| 25 | Maternity | Confirmed (confirmed by the employment lawyer, 4 Dec 2026, who adds nursing breaks) | Labour Act s.54 |
| 26 | Deduction cap | One-third of monthly wages; statutory deductions outside (confirmed by the employment lawyer, 4 Dec 2026; the base and leavers differ, see that section) | Labour Act s.5(7), s.5(1), s.4, s.5(5) |
| 27 | Tax year | Calendar year | NTA s.202 |

## Employment lawyer's answers (4 Dec 2026)

Answers the owner received from the company's employment lawyer (Nigerian labour and data protection law) on 4 Dec 2026, recorded as the owner reported them. Each is **Confirmed by the employment lawyer (4 Dec 2026)**. Section numbers are the lawyer's and are not checked here. "Matches" or "differs" says how the app compares today; the planned changes are listed at the end.

### Payroll (Phase 5)

1. **Public holiday work.** The Labour Act prescribes no statutory overtime or public-holiday multiplier; extra pay or time off in lieu is governed by the employment contract or collective agreement. **Matches** (the company multiplier, default 1.0×). Time off in lieu isn't built; the company records it outside the app.
2. **Maternity (Labour Act s.54).** 12 weeks in all (6 weeks before and 6 weeks after confinement), plus 30 minutes twice a day during working hours for nursing after her return. Pay with 6 months' service or more: at least 50% of the wages she would have earned had she not been absent. Under 6 months: no statutory pay (unpaid leave), though job protection and the right to be absent still apply. **Matches** for leave and pay (preset A: 84 calendar days, 50%, pay after 6 months). The nursing breaks: **built as a note** (slice LW.1): a maternity request's page shows "Back on {date}: nursing breaks" with the 30 minutes twice a day; the app doesn't record the breaks.
3. **The one-third cap on deductions (s.5(7)).**
   - PAYE, pension and NHF sit outside the cap; statutory deductions take priority over it. **Matches.**
   - Clawbacks of overpayments count inside the cap (unless recovered under the s.5(5) overpayment procedure, which in practice still generally respects net-pay protection; statutory or ordered deductions have their own exemptions under s.5(7)). **Matches** (inside).
   - Late-approved unpaid leave arrears sit outside the cap: unpaid leave is a reduction of unearned wages for absence, not a deduction from earned wages. **Matches.**
   - A leaver's final payslip: the cap does not apply. It protects ongoing periodic wage payments; on termination all lawful debts owed to the employer may be set off against final terminal benefits. **Built (slice LW.1)**: a leaver's final payslip has no cap; net pay is still never below ₦0, and what doesn't fit is shown as left over.
   - The base for the cap: after same-year unpaid leave arrears, that is the actual earned gross wages for the pay period, net of unearned absence adjustments. **Built (slice LW.1)**: the base is earnings before recoveries less the same-year unpaid leave arrears the payslip takes; clawbacks stay out of the base and inside the cap. Example: ₦300,000 salary, ₦60,000 same-year arrears, ₦200,000 overpayment: the base is ₦240,000, the cap ₦80,000, and ₦120,000 carries.
4. **The 3-month window for correcting overpayments (s.5(5)).** Measured backward from the date the deduction is actually made on a payslip to the date the overpayment was originally paid: only overpayments made in the immediately preceding 3 months can be deducted unilaterally. **Built (slice LW.1)**: the window runs back from the pay date of the run that takes the deduction (when the correction is added, at approval and in the engine), and a remainder carried to a later run is measured again against that run's pay date. A carried part now outside the window is written off on that payslip (never taken), shown as a warning ("recover it outside payroll") and in the carried-deductions list. Which part of a carried balance a settlement paid is read in the worker's favour: loans, advances and leave arrears first, then the newest overpayment, so the oldest falls out first (Claude default under the owner's delegation, 4 Dec 2026).
5. **Loans and advances on a leaver's last payslip.** Allowed, provided there is a written loan or advance agreement, or express written consent authorising set-off against terminal pay on exit. **Built (slice LW.1)**: the owner or HR records the worker's signed agreement (loan, advance or company property; date signed, what it covers, an optional scan in a private bucket), insert-only and audited, voided with a reason. On a final-pay run, the remainder of a loan or advance (instalments not yet on a run × the last instalment) or a property value can be set off against final pay only under a live agreement of the right kind; approval refuses it if the agreement was voided since. Without an agreement nothing extra comes off.
6. **Notice periods (s.11).** Under 3 months' service: 1 day; 3 months to under 2 years: 1 week; 2 years to under 5 years: 2 weeks; 5 years or more: 1 month. **Matches** offboarding preset A (**built in slice L2.14, 5 Dec 2026**); the final-pay run's notice-in-lieu days are pre-filled from the ending.
7. **Untaken leave paid on leaving (s.18).** s.18 sets the baseline of at least 6 working days' paid annual leave after 12 months' continuous service (12 days for persons under 16). s.18(4) governs pro-rata entitlement where employment ends before a full 12-month cycle, requiring payment in lieu of accrued leave in proportion to the months worked. Formula: accrued unused leave days ÷ annual working days (typically 260 or 261) × annual basic wage, or the contractual daily rate × unused accrued days. Under s.18(3), statutory leave pay excludes overtime and allowances unless the contract says otherwise. **Matches** for the pro-rata days and basic only. **Built (slice LW.1)**: leave in lieu = unused days × basic monthly × 12 ÷ annual working days, rounded half up once. Annual working days are a dated company setting (Settings > Payroll, owner or HR, from today or later), 260 when not set (owner, 4 Dec 2026). Example: 6 days on ₦60,000 basic = ₦16,615.38 (was ₦18,000 at ÷ 20). Notice pay stays basic ÷ 20 a day. Final-pay items added before LW.1 keep the ÷ 20 they were worked out on.
8. **Minimum wage (National Minimum Wage Act).** Housing and transport allowances count towards the minimum wage: "wages" means the total emoluments paid to a worker (basic plus fixed cash allowances such as housing and transport, without reimbursable expenses and overtime). For daily, hourly and part-time workers the monthly floor is prorated by the hours or days actually worked against a standard full-time schedule (typically 40 hours a week, or 22 to 26 days a month). **Matches** for monthly workers (Lira's check compares basic plus allowances). **Built (slice LW.1)**: daily workers are compared on 22 days a month and hourly workers on 40 hours a week (× 52 ÷ 12), owner's defaults of 4 Dec 2026; part-time monthly workers are still compared to the full floor (not prorated).

### Lira work (stage 2 extended and stage W)

1. **Offboarding preset A.** Final pay is due on or before the end of the notice period, or at once on termination when pay in lieu of notice is made (s.11(9)). **Built (slice LW.1)**: a final-pay run shows each leaver's due date (their last day, which is the end of notice, or the termination date with pay in lieu) and warns when the run's pay date is later; the property rule is the set-off agreement under answer 5. Unreturned company property can't be deducted from statutory wages without a prior written agreement signed by the worker authorising a specific valuation deduction, or the consent of a labour officer (s.5(1)). See "Leavers and offboarding presets" below.
2. **Probation preset A (3 months, no extension).** Under s.11(2)(a), where employment has lasted less than 3 months either party may end it with 1 day's notice (or 1 day's pay in lieu), unless the contract sets a longer probation notice (for example 1 or 2 weeks), in which case the contract applies. See "Probation presets" below. **Recorded (slice LW.1)**: the app has no notice during probation yet (L2.18 waits for L2.14); L2.14 builds 1 day in the first 3 months unless the contract sets more (**built 5 Dec 2026**: Settings > Leavers stores the company's notice during probation, 1 to 30 days).
3. **Rotation deduction** (docs/LIRA.md, owner's answer 13). Lawful and enforceable as a wage-adjustment formula for unworked days, provided it is explicitly stated in the employment contract or handbook and calculated strictly against the scheduled working days in that specific month: monthly gross × unapproved days ÷ rostered working days. Slice L2.19 requires the company to confirm the clause before it deducts (built, PR #161: Settings > Payroll rules, "Rotation deduction clause").
4. **Incident photo notice** (slice L2.17). The worker must get concise transparency before the photo is taken, under the NDPA 2023: "This photo will be captured, stored, and processed by [Company Name] solely for workplace incident documentation, safety compliance, and operational review. Do not include bystanders or sensitive personal data unrelated to the incident." **Differs**: the app shows its own version 1.0 wording (docs/LIRA.md "What L2.17 built").
5. **Worker-facing Lira (NDPA 2023).**
   - Consent as the lawful basis: invalid, high risk. Under the NDPA 2023 and NDPC guidance, employee consent is generally not "freely given" because of the power imbalance between employer and employee. Rely instead on performance of a contract (HR, payroll and shift operations) or legitimate interests or legal obligation (safety and statutory compliance).
   - A data protection impact assessment (DPIA) is mandatory before shipping: workplace monitoring, location and photo tracking, and automated or AI processing of employee data are high-risk processing of vulnerable data subjects.
   - Transfer to an AI service outside Nigeria is permitted under s.41 of the NDPA 2023 only if the destination has an adequate level of protection as determined by the NDPC, or the company uses standard contractual clauses (SCCs) or binding corporate rules, makes sure the AI vendor keeps no data and trains on none, and discloses the cross-border transfer in the worker privacy notice.
   - **Differs** from the stage W plan, which used consent as the lawful basis (docs/LIRA.md "Stage W"; to be revised, owner decision pending). The same reasoning reaches beyond stage W: manager Lira already sends workers' names to an AI service outside Nigeria (decision D), and the clock-in location and selfie (CLAUDE.md rule 9) and incident photos rely on recorded consent today. Those are owner decisions, listed below.

### Still open after the 4 Dec answers

Nothing of the four items listed here on 4 Dec 2026 is still open. They were closed the same day:

- **Earlier-year leave arrears in the cap's base. Owner decision (4 Dec 2026):** they also reduce the cap's base, as same-year arrears do. They are still recovered after tax and still sit outside the cap. Built in slice LW.1 (`src/lib/payroll/gross-to-net.ts`; the cap is worked out only in the payroll engine, so there is no SQL to change): before tax the clawbacks are held to the cap on the base less every earlier-year arrear asked for; after tax the arrears are taken first and the cap is fixed on what they actually took. Example: ₦300,000 earned, ₦90,000 earlier-year arrears and a ₦150,000 loan: base ₦210,000, cap ₦70,000 for the loan, ₦80,000 carried. With ₦60,000 same-year and ₦30,000 earlier-year arrears and a ₦200,000 clawback: base ₦210,000, clawback ₦70,000, ₦130,000 carried. **Claude default under the owner's delegation (4 Dec 2026, LW.1 re-review L4; confirm with an adviser):** because they are taken first, earlier-year arrears now come off before a deduction carried from an earlier payslip. When net pay is short, the arrears take what they need and the carried deduction gets only what is left (it carries on). Before LW.1 the carried deduction came first.
- **What counts as the "s.5(5) procedure". Claude default under the owner's delegation, 4 Dec 2026, confirm with an adviser:** no new legal rule. The only deductions from wages are statutory deductions; overpayment corrections inside the 3-month window; unpaid leave and unworked days (wage adjustments, which reduce gross earned); and loans, advances or company property under a recorded signed agreement. The app had one free-text path for other deductions: a payroll adjustment (`add_payroll_adjustment`, the run's "Add an item" form and Lira's `payroll.add_adjustment` card). A deduction added there now states its basis: "a loan or salary advance the worker agreed to" or "something the worker asked for in writing". "A loss, damage or a fine" is refused (MLSX9): recover it outside payroll or, for a leaver, as a company property set-off under a signed agreement. Clawbacks stay inside the cap on ordinary payslips.
- **"That specific month"** for the rotation deduction. **Closed by follow-up answer 5:** the month is the 20th-to-19th pay cycle when the employment contract states it, so the base is the rostered working days of that cycle (as built).
- **Hosting under the NDPA. Owner decision (4 Dec 2026):** hosting raises no issue (Supabase in Ireland, Vercel in Dublin); closed.

LW.1 review defaults (Claude defaults under the owner's delegation, 4 Dec 2026, confirm with an adviser): a property agreement records the agreed value and set-offs against it never pass it; a loan or advance agreement names the recurring deduction it covers and, when signed after the first instalment was deducted, records why.

### Changes planned (gap list, 4 Dec 2026)

Each needs the owner's approval of its plan before it is built. Slices: **LW.1** payroll law fixes, **L2.14** offboarding (built 5 Dec 2026, PR open), **L2.19** rotations (the clause is built in PR #161), **W** stage W redesign, and copy changes.
- LW.1 (**built**, migration `20261206000000_lw1_payroll_law.sql`): the one-third cap's base after same-year and earlier-year leave arrears; on a leaver's final payslip only set-offs and in-window corrections outside the cap; a deduction added by hand states its basis (loss, damage or a fine refused); future loan and advance instalments, and unreturned property, set off on the final payslip where a written agreement is recorded; the 3-month window measured to the deducting payslip's pay date, and checked again on carried remainders; the leave-in-lieu daily rate from annual working days (260 by default); the minimum-wage check for daily and hourly workers; the nursing-break note on maternity; the final-pay due date with a warning when the run pays later. The items once listed in "Still open after the 4 Dec answers" are closed.
- LW.1 follow-ups (**built**, the follow-up answers below): the rotation line shown as "Wage adjustment: unworked days", reducing gross earned and outside the cap; leave in lieu pro rata with no 6-month bar, the statutory part kept on gross misconduct; probation preset A confirmed.
- L2.14: final pay due by the end of the notice period (at once with pay in lieu); unreturned property never deducted without a recorded written agreement; notice bands as answer 6; 1 day during probation unless the contract sets more, and 1 week at exactly 3 months (follow-up answer 8). **Built 5 Dec 2026** (docs/LIRA.md "What L2.14 built"): the due date is LW.1's; no new deduction path (LW.1's set-off agreements only); the bands, the exactly-3-months edge and the probation notice are tested. **Confirm with an adviser:** the end of notice (each 20 working days a calendar month, each further 5 a calendar week, the rest weekdays); only the notice days not worked by the last working day paid in lieu, counted in notice days on a Monday-to-Friday week whatever the roster, holidays not removed, between 0 and the notice days (review fixes H1 and N-H1, 5 Dec 2026: 20 days' notice given on 5 Dec 2026 with a last day of 31 Dec 2026 works 19 notice days, 7 to 31 Dec, and pays 1 in lieu, not 20; notice given on the last day pays exactly the notice days); the s.20 redundancy points recorded as the person's confirmation.
- **Adviser gap (L2.14 review, 5 Dec 2026), confirm with an adviser:** whether an employer owes notice in lieu when the employee resigns, or when a fixed-term or seasonal contract ends. Claude default under the owner's delegation, 5 Dec 2026: for a resignation, a contract ending or a season ending, the unworked notice is not paid in lieu by default; HR changes it with a reason. For the other leaving reasons (dismissed, redundancy, other) it is paid in lieu by default.
- Contracts (owner, no app change): the company's employment contracts state the 20th-to-19th pay cycle (follow-up answer 5) and the rotation deduction clause (Lira work answer 3).
- L2.19: the company confirms its contracts or handbook carry the deduction clause before any rotation deduction. Built in PR #161 (`payroll_rotation_clause`, read per pay cycle on its first day).
- Copy: the incident photo notice in the lawyer's words (a new major version, so workers see it again).
- W: lawful basis, DPIA, transfer safeguards and the worker privacy notice (docs/LIRA.md "Stage W").

## Employment lawyer's follow-up answers (4 Dec 2026)

Further answers the owner relayed from the employment lawyer on 4 Dec 2026, recorded as the owner reported them. Numbered as the lawyer numbered them (5 to 8). Each is **Confirmed by the employment lawyer (4 Dec 2026)**; section numbers are the lawyer's and are not checked here.

5. **The 20th-to-19th pay cycle.** A valid monthly pay period (Labour Act s.9(4) and s.15), provided the employment contract states it and wages are paid promptly at the close of the cycle. **Matches** what the app does. Note: the company's employment contracts must state the cycle; the app doesn't check them.
6. **The rotation deduction for unapproved off days** (slice L2.19). It sits outside the one-third cap, because it is non-payment for work not done. The lawyer adds: "display it on the payslip as a 'Wage Adjustment / Unworked Days' reducing gross earned pay rather than as a post-gross deduction". **Built (slice LW.1)**: L2.19 already made it a negative earning line, so it reduces gross earned before PAYE, pension and NHF, shows under "What you earned" above gross pay on the payslip and its PDF, and reaches the bank file only through net pay. It also lowers the cap's base exactly as same-year unpaid leave does, and never counts inside the cap. LW.1 renames the line "Wage adjustment: unworked days, {dates} ({n} days), {component}" (lines posted before LW.1 keep "Unapproved days off on the rotation"; the run screen knows both). Example: ₦300,000 salary, one unworked day of ₦30,000: gross ₦270,000, pension ₦21,600, and a loan's cap ₦90,000.
7. **Leave in lieu has no 6-month statutory bar.** Under s.18(1) and s.18(4), anyone leaving before 12 months is paid strictly pro rata (months worked ÷ 12 × the annual entitlement), whatever the length of service. Gross misconduct can forfeit only contractual leave above the statutory minimum, and only where the contract expressly says so; the statutory part is still paid. **Built (slice LW.1)**: the "0 below 6 months" pre-fill and the "not owed by law" note are removed; the pre-fill is pro rata for everyone (`private.payroll_leave_in_lieu`), still editable with a reason; the form says the statutory part stays on gross misconduct. The daily rate stays annual basic ÷ annual working days (260 by default). Example: a joiner on 1 Jun 2026 leaving 5 Oct 2026 with 15 days a year: 15 × 4 ÷ 12 = 5 days (was 0), ₦13,846.15 on ₦60,000 basic. This replaces the tax adviser's 6-month threshold (answer 19).
8. **Probation preset A** is confirmed: 3 months, no extension. Notice during probation is 1 day; at exactly 3 months the s.11(2)(b) band of 1 week applies; after that the statutory bands apply. The lawyer's preset wording: "Probation is 3 months. Notice during probation is 1 day, and after 3 months follows statutory Labour Act minimums (1 week for 3 months to <2 years; 2 weeks for 2 to <5 years; 1 month for 5+ years)." The lawyer's further words "or 1 week if extended/confirmed at 3 months" are left out: preset A has no extension. Preset A is **confirmed by the employment lawyer (4 Dec 2026)**, so the owner's condition "a lawyer confirms A before it ships" is met. L2.14 builds the notice pre-fill; the probation screens now say the preset is confirmed.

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
- **Small businesses (no VAT).** A supplier with turnover of ₦100m or less and fixed assets of ₦250m or less is exempt from VAT unless it opts in. Its invoices show **no VAT line at all** (not "VAT ₦0.00" or "0%") and carry the footer "Supplier is a small business exempt from VAT registration under the Nigeria Tax Act 2025." **Replaced on 4 Dec 2026** by the accountant's follow-up answer 1 (below): the test adds "no professional services", the footer is now "VAT Exempt – Small Business (NTA 2025)", and it prints only while the company's declaration meets all three conditions (slice AC.2). Invoices posted before AC.2 keep the footer above.

### WHT
- **Rates (resident payees, corporate and individual).** Security guarding 2%; cleaning 2%; staffing and labour supply 2% (5% only on a pure recruitment or placement fee); facility management 2% on routine operational services and 5% on a management, technical or consultancy fee (as in "Accountant's views" above: split the lines); reimbursed out-of-pocket costs 0%.
- **Base.** Always the amount before VAT. Never on the VAT.
- **No TIN.** The rate doubles (2% to 4%, 5% to 10%).
- **Small payers.** A small-company client need not deduct when the supplier has a valid TIN and total transactions with it are ₦2m or less in the calendar month. The app still applies no threshold (see above).
- **Wrong deductions.** Accept the payment, record the cash and the WHT actually deducted, and flag the invoice with the exact shortfall or excess ("WHT variance") for follow-up. Never block the bank match.
- **Settled.** An invoice is paid when cash received + WHT deducted (+ VAT withheld, for an MDA or agent) equals the invoice total. The WHT credit note is tracked separately: "WHT credit note pending", then "WHT credit note received". The credit is established on deduction; the credit note is needed for company income tax filing.
- **Credit notes.** Before the client pays: reduce the subtotal and work out the expected WHT again on the new pre-VAT amount. After the client has deducted and remitted WHT: the WHT is not reversed; the company keeps the WHT credit and refunds or credits the client only the net cash (plus the VAT adjustment). For a client that withheld VAT, the VAT withheld is kept too (4 Dec 2026, answer 1).

### Owner's decisions (decided)
- **Consultancy WHT default: 5%** (owner's decision, 2 Dec 2026, consistent with the WHT Regulations 2024 as recorded above and the accountant's 1 Dec 2026 answer; no longer pending). Rate lines of service type "consultancy or professional services" (consultancy, technical, management and professional fees) start at 5%, editable per line (`private.default_wht_rate_bps`, `DEFAULT_WHT_BPS`; docs/FREELANCER_PACK.md slice FP.1). Services companies (`organisations.business_type = 'services'`) are offered the type and their new rate lines start on it; workforce companies see no change. It is a starting value only: the client decides what it deducts, and a difference shows as a WHT variance.

### Owner's decisions answered by the accountant
- **Deposits and billing in advance for services companies** (owner's decision, 2 Dec 2026, an exception to docs/PHASE_6.md decision 3). The accountant answered the five questions on 4 Dec 2026 ("Accountant's answers (4 Dec 2026)", answers 4 to 8); FP.5 is unblocked.

### Records
- Keep invoices, credit notes, receipts and bank statements for at least **6 years after the end of the year of assessment** they relate to, and until any audit, objection or dispute is resolved (NTAA s.31(5)).
- Electronic records (PDF, CSV, database exports, scans) are valid if in English, legible, tamper-evident and exportable on demand. Keep the original bank statement files beside the reconciled records.

### Metalira's own subscription (Phase 9)
- Meta Lira Technology LTD charges no VAT while unregistered and under ₦100m turnover and ₦250m fixed assets. Voluntary registration is recommended (business clients can then claim input VAT, and Metalira recovers its own input VAT). Once registered, invoices follow NTA s.153, with 7.5% VAT shown separately.
- Business clients will usually deduct 2% WHT on the subscription (5% if it is bundled with technical or consultancy support).
- **Slice 9.4 (built 12 Dec 2026, gaps for the accountant; confirm with an adviser).** Owner decision 10 says VAT
  applies to the subscription. The app charges VAT on Metalira's invoices only while the server-only setting
  `METALIRA_VAT_REGISTERED` is exactly `true` (then 7.5%, the rate in force on the issue date, shown as its own line);
  otherwise none, following the line above for an unregistered company. Metalira's TIN prints from `METALIRA_TIN`
  ("To be added" until set). Open questions (docs/SUBSCRIPTION_MODEL.md section 4):
  1. **VAT status and display:** confirm Metalira is registered (or registering) before the first live invoice, and
     whether prices are shown before VAT ("₦25,000 + VAT", as built) or including VAT.
  2. **WHT on the subscription:** confirm 2% (or 5% if bundled with support), and what to do about card payments
     through the provider, where the customer can't deduct WHT. As built: the full invoice is paid online; there is no
     transfer-net-of-WHT path and no WHT credit note upload for Metalira's invoices.
  3. **Lira top-up packs and the trial:** any VAT point on prepaid question packs (built: VAT like any invoice, while
     registered) and on a free trial (built: nothing invoiced for the trial).
  4. **Metalira's own records:** how long Metalira keeps its own copy of the invoices and payments
     (`private.metalira_sales_ledger`, kept when a company's data is deleted under slice 9.2).
  5. **Cancelling the plan (slice 11.16, owner decision 6, 21 Dec 2026; confirm with the accountant).** As built: "Cancel my plan"
     stops renewal at the end of the paid period (the trial's end during a trial, the year's end on annual billing), with
     **no refund, credit note or proration for a part period**, and no invoice is raised for the next period. Questions:
     (a) is "no refund for a part period" acceptable for a monthly or annual subscription, including an annual plan paid in
     advance; (b) the active-worker charge of the last month on a monthly plan is billed in arrears on the next invoice,
     which is never raised after a cancel. As built (money review H1, Claude default under the owner's delegation): a final
     invoice for that month's active workers is raised when the plan ends, due at once; confirm it is right to charge it
     (and that no refund of the part period is given).

### VAT report (L2.12, accountant pack)
- `vat-by-month.csv` in the accountant pack shows, per calendar month and for the year:
  - VAT on invoices issued (by issue date, accrual);
  - VAT on credit notes;
  - net VAT invoiced;
  - VAT withheld by clients (by the bank's value date);
  - the cash paid to invoices.
- **VAT collected (cash basis), slice AC.1 (accountant, 4 Dec 2026, answer 3; method confirmed by the accountant, 4 Dec 2026, follow-up answers 2 and 4):** a "VAT collected (cash basis)" column, by the bank's value date, decided per allocation (money review M3): the VAT in what the payment settled is (cash + WHT + VAT withheld) × the invoice's VAT ÷ its gross total, rounded half away from zero per allocation, and VAT collected is that less the allocation's VAT withheld, never below 0 (a reversal takes back exactly what its payment counted). A withholding client who pays gross shows its VAT as collected; one who withholds shows 0 (its withheld VAT has its own column). Credit applied from a client's credit balance counts 0 (no cash moved). WHT deducted at source counts as payment received (**confirmed by the accountant, 4 Dec 2026**, follow-up answer 2), and the README says so.

### To check before these become rules
- **Cash-basis VAT return.** Confirm the NTAA s.22(3) reference with the accountant. Until confirmed, the app keeps both reports (collected and invoiced) and posts nothing that depends on the choice.
- **Facility management.** The answer gives "5% or 2%"; the app keeps the split per rate line agreed on 19 Nov (2% service lines, 5% only on a separate management-fee line).
- **Company name.** The answer says "Metalira Technologies LTD"; the company is Meta Lira Technology LTD.
- **Section references.** NTA s.146, s.153 and s.156, NTAA s.22(3), s.31(5) and s.146(c) are as given by the accountant and not checked here.

## Accountant's answers (4 Dec 2026)

Answers the owner received from the company's accountant (Nigerian tax and accounting) on 4 Dec 2026 to the three credit-note items from slice 6.7, the five deposit questions (docs/FREELANCER_PACK.md section d) and two smaller gaps (docs/PHASE_6.md 6.3 "Gaps for the accountant"). Recorded as the owner reported them. Each is **Confirmed by the accountant (4 Dec 2026)**. "Matches" or "differs" says how the app compares today; the planned changes are listed at the end.

### Credit notes
1. **VAT withheld by the client.** Refund or credit only the net cash actually received (excluding both the WHT and the VAT withheld at source). The client keeps the obligation to remit the withheld VAT to the tax authority on the company's behalf, or to adjust it in its next VAT schedule against the credit note. **Matches**: a credit note after payment keeps the VAT withheld (`vat_kept_kobo`) as it keeps the WHT, and credits only the rest. AC.1 (PR open) adds the line to the credit-note PDF of a VAT-withholding client: "You withhold VAT at source on our invoices: please adjust the VAT you withheld in your next VAT withholding schedule against this credit note." 
2. **WHT credit notes split across part payments.** Allocate proportionally across the part payments by each payment's share of the gross invoice value (payment amount ÷ total invoice amount × total WHT credit note), unless the client's remittance schedule maps the credit note to a specific tranche. **Built in AC.1 (PR open)**: a note recorded for a whole invoice gives each payment its share (what it settled, cash + WHT + VAT withheld, ÷ the invoice total less credit notes × the note), split with `allocateKobo` so the shares sum to the note; the unpaid part's share waits until later payments and is then spread. Mapping a note to named payments stays possible, except for a payment still waiting on its invoice's whole-invoice note. The basis "invoice total − credit notes + what they released" was a Claude default under the owner's delegation, 4 Dec 2026; dividing by the total after credit notes is **confirmed by the accountant (4 Dec 2026)**, follow-up answer 3.
3. **VAT collected on a part payment.** Proportional: cash received × (invoice VAT ÷ gross invoice total). Nigerian tax practice does not recognise "VAT first" on part settlements. **Built in AC.1 (PR open)**: `vat-by-month.csv` has a "VAT collected (cash basis)" column, decided per allocation from what the payment settled (see "VAT report" above; **confirmed by the accountant (4 Dec 2026)**, follow-up answers 2 and 4).

### Deposits (services companies, FP.5)
4. **VAT on the final invoice.** VAT strictly on the remaining balance (total contract value − deposit), while the invoice shows the gross contract sum, the deposit already invoiced or paid (with its VAT), and the net balance subject to new VAT. Matches the plan in docs/FREELANCER_PACK.md section d; **built in FP.5 (PR open)**: the final invoice prints the gross contract sum, each deposit with its VAT and the net balance, and its VAT is on the balance (docs/FREELANCER_PACK.md "What FP.5 built").
5. **WHT on the deposit and the final invoice.** WHT is deducted at source when the deposit is paid, at the applicable rate on the deposit's pre-VAT value. Expected WHT on the final invoice applies strictly to the remaining pre-VAT balance. Matches the plan; **built in FP.5 (PR open)**.
6. **Deposit refunded after WHT was deducted.** Refund only the net cash received. The company keeps the WHT credit note as an asset against its Companies Income Tax, as the client has remitted (or must remit) that tax. Matches 6.7's credit-note handling after payment; **built in FP.5 (PR open)**: a deposit is credited up to what no final invoice deducts, then refunded through 6.7.
7. **Deposit paid by transfer before any invoice.** Under the time-of-supply rules, receipt of a payment, an advance deposit included, is an immediate tax point requiring a tax invoice or deposit receipt showing VAT. **Built in FP.5 (PR open)**: Collections offers "Make a deposit invoice" on an unmatched credit, dated the bank's value date.
8. **Deposit invoice wording.** It must carry every statutory tax-invoice particular: the supplier's name, address and TIN; the customer's name and address; a sequential invoice number; the date of supply or payment; a description that says "Advance Deposit for [Service]"; the gross amount, the VAT rate (7.5%) and the VAT amount. The invoice already prints the supplier's and client's names, addresses and TINs, the sequential number and the VAT line; the deposit description "Advance Deposit for <service>" and its date of payment are **built in FP.5 (PR open)**.

### Smaller gaps
9. **A standard contract with VAT switched off** (`not_charged`). If the business is below the ₦25 million (or current statutory) small-business VAT exemption threshold, print "VAT Exempt – Small Business Threshold". If the supply itself is exempt under the VAT Act, print "VAT Exempt Supply". **Built in AC.1 (PR open), in part**: the contract records why VAT isn't charged (on the contract page, "Why VAT isn't charged": exempt supply, or another reason in the person's words); the posted invoice keeps it and prints "VAT Exempt Supply" or "VAT not charged: <reason>". Only a standard contract with VAT switched off records it, and turning VAT back on clears it; the reason never holds bank details or an account number. The small-business wording is settled by the follow-up answer 1 below: the ₦25m threshold and the VAT Act no longer apply (NTA 2025 repealed the VAT Act from 1 Jan 2026), and a qualifying small business prints "VAT Exempt – Small Business (NTA 2025)" (slice AC.2), not "VAT Exempt – Small Business Threshold".
10. **Proof of VAT withheld at source.** A VAT withholding schedule or remittance receipt (or the VAT credit note or schedule generated on the FIRS TaxPro-Max portal) showing the company's TIN, the invoice reference and the exact VAT remitted on its behalf. **Built in AC.1 (PR open)**: the invoice of a VAT-withholding client asks for this proof (with the invoice number and VAT amount), and Collections > WHT credit notes has a "Proof of VAT withheld" tracker (schedule, remittance receipt or TaxPro-Max VAT credit note, with an optional scan).

### To check against the 1 Dec 2026 answers
- **Deposit invoices of a small business.** Answer 8 lists the VAT rate and amount; the 1 Dec answer says a small business prints no VAT line. The plan keeps the 1 Dec rule for unregistered companies (no VAT line on either invoice) until the accountant says otherwise; FP.5 built it so. The follow-up answer 1 (a qualifying small business is exempt from charging VAT) agrees with it.
- **Deposits taken from a statement credit (FP.5 review, 5 Dec 2026).** The app treats the bank's value date as the tax point: the deposit invoice takes the VAT rate and treatment in force that day, and the accountant pack reports its VAT in that month, though the invoice is issued later. Confirm the tax-point month and rate with the accountant.
- **Deducting a deposit only once it is paid (FP.5 review M2, 5 Dec 2026).** A final invoice deducts only the part of a deposit the client has paid (cash, WHT and VAT withheld settled on it); an unpaid deposit stays owed on its own invoice. Confirm with the accountant that a final invoice shouldn't deduct a deposit invoiced but not yet paid (answer 4 says "the deposit already invoiced or paid").
- **"VAT Exempt Supply"** is general; the 1 Dec wording for a diplomatic mission ("Exempt supply (diplomatic mission)") stays for that case.

### Changes planned (gap list, 4 Dec 2026)
Each needs the owner's approval of its plan before it is built. Slices: **AC.1** billing fixes, **FP.5** deposits (now unblocked), and copy changes.
- AC.1: spread one WHT credit note across an invoice's part payments in proportion (answer 2); VAT collected by month in proportion in the accountant pack (answer 3); the `not_charged` wording (answer 9; the small-business wording followed in AC.2, after the follow-up answers); a VAT-withheld proof tracker beside the WHT tracker, and the invoice asking for it (answer 10).
- FP.5: answers 4 to 8.
- Copy: the credit-note PDF for a VAT-withholding client says the client adjusts the withheld VAT in its next VAT schedule (answer 1).

## Accountant's follow-up answers (4 Dec 2026)

Answers the owner received from the company's accountant on 4 Dec 2026 to the points AC.1 left open (docs/PHASE_6.md "AC.1", "For the accountant"). Recorded as the owner reported them. Each is **Confirmed by the accountant (4 Dec 2026)**.

1. **Small-business VAT test.** The Nigeria Tax Act 2025 repealed the VAT Act from 1 Jan 2026, and the ₦25m threshold no longer exists. A business is exempt from VAT registration, charging and filing only if all three conditions hold:
   - annual gross turnover is ₦100m or less;
   - total fixed assets are ₦250m or less;
   - it does **not** provide professional services (professional service providers are never exempt).

   Invoice wording for a qualifying small business: "VAT Exempt – Small Business (NTA 2025)". **Built in AC.2**: a company that isn't VAT registered records a dated declaration of the three conditions in Settings > Billing (one tick box each, insert-only, owner, super admin or Finance). Its invoices print the wording only while the latest declaration says yes to all three; otherwise no exemption wording at all, and the draft says the company appears to need VAT registration. Settings and the draft also warn when what the company invoiced in the last 12 months (before VAT, net of credit notes) is above ₦100m. Fixed assets aren't known to the app, so they stay a declaration. Answer 9's "VAT Exempt – Small Business Threshold" and the 1 Dec footer are replaced; invoices posted before AC.2 keep the footer they printed.
2. **WHT and cash-basis VAT.** WHT deducted at source counts as payment received. Cash-basis VAT = (net cash + WHT deducted) × VAT fraction. **Matches** AC.1: the VAT in what a payment settled is (cash + WHT + VAT withheld) × invoice VAT ÷ invoice total, less the VAT withheld on that allocation (`vatCollected`, the accountant pack's "VAT collected (cash basis)").
3. **Whole-invoice WHT credit note basis.** Dividing by the invoice total after credit notes is right. **Matches** AC.1 (Claude default 1 in docs/PHASE_6.md "AC.1", now confirmed).
4. **A withholding client who pays in full.** The full VAT is output VAT collected by the company. **Matches** AC.1's per-allocation rule: a withholding client who pays gross shows its VAT as collected.

## Accountant's answer (11 Dec 2026)

Answer the owner received from the company's accountant on 11 Dec 2026 to the Phase 8 point left open (docs/PHASE_8.md "What 8.5 built", "For the accountant"). Recorded as the owner reported it. **Confirmed by the accountant (11 Dec 2026).**

1. **VAT on stage payments (project milestones).** VAT is due per stage billed: each stage (milestone) invoice charges VAT on that stage's amount, and the tax point is as for any other supply (see "Rate and tax point" above). **Matches** slice 8.5 (checked in slice 8.8, no change): an approved milestone is one VAT-able line on the invoice that bills it (the `invoice_lines` check makes every `milestone` line `vatable`), at the invoice's VAT treatment (the company's registration and the contract's VAT setting, as every other line), with the rate in force on the invoice's issue date. Sign-off alone charges nothing: a stage's VAT is on the invoice that bills it.

## Payments entered by hand (slice 13.8, open questions for the accountant, 23 Dec 2026)

An owner, a super admin or Finance can record that a client paid before the bank statement shows it (docs/PHASE_13.md "What 13.8
built"). None of these blocks the feature: the accountant pack shows these amounts, and their VAT, in columns of their own.
**Not answered; the defaults below are the app's, not tax advice.**

1. **VAT before the bank shows the money.** May the VAT on a transfer, a cheque or cash entered by hand count as collected (cash
   basis) before a bank statement shows it? Default: counted in the month of the date typed, in its own column, never in "VAT collected
   (cash basis)".
2. **The month, once the bank shows it.** If the bank's value date falls in another month than the date typed, does the VAT move to
   the bank's month? Default: yes, the bank's date decides, as for every other payment. **Cash too:** cash received on 28 November and
   banked on 3 December moves from November to December once it is linked to the lodgement. Should cash stay in the month it was
   received?
3. **Cash receipts.** What must a receipt for cash carry, and is there a limit on the cash a company may take from one client that the
   app should warn about? Default: the receipt says "Received in cash" with the date and names no bank; no limit is checked.

## Data retention after a company leaves (slice 9.2, gap note 11 Dec 2026; answered 18 Dec 2026, slice DR.1)

**Answer (owner, 18 Dec 2026, as the answer of the company's lawyer and accountant to "Data retention: how long to
keep data after a company leaves"):** "12 months". When a customer company closes its account (or Metalira
support bans it, AP.3), Metalira keeps its data for **12 months** from the closing day, then deletes it. Built in
slice DR.1 (migration `20261218100000_retention_12_months.sql`): the deletion date is 12 calendar months after the
closing day (same date maths as before: the same date a year on, or that month's last day), in the database, the
screens and the emails; closures still open moved to 12 months from their own closing day (Claude default under
the owner's delegation, 18 Dec 2026). The 14-day and 1-day reminders are unchanged. The owner may set the
server-only `COMPANY_DELETION_ENABLED=true` once DR.1 is merged. The legal texts in `docs/legal/` (the DPA's
clause 12 and the privacy notice's retention row) still say 3 months and are updated with the lawyer's final
versions.

History: owner decision 13 (docs/PHASE_9.md, 11 Dec 2026) first set **3 months**; slice 9.2 built the closure,
the warnings and the full export with the deletion itself switched off (server-only `COMPANY_DELETION_ENABLED`,
not set) until the questions below were answered. The points below were the questions put to the advisers; the
answer above settles the period Metalira keeps a company's data. The company's own record-keeping duties stay the
company's.

- **The company's own duty may be longer than 12 months.** The accountant's answer of 1 Dec 2026 ("Records" above)
  is that invoices, credit notes, receipts and bank statements are kept at least 6 years after the end of the
  year of assessment (NTAA s.31(5)). That duty is the company's; the app's answer is the full export before the
  deletion date. Confirm with the accountant that an export (CSV and PDF files in a ZIP) meets "exportable on
  demand" and "tamper-evident" for the company's own records once Metalira deletes its copy.
- **Payroll and tax records** (PAYE under the NTA 2025 and NTAA, pension under the PRA 2014, NHF, NSITF and ITF
  returns): the periods the employer must keep them are **not recorded here**. Ask the accountant.
- **Employment records** (Labour Act records of wages and hours, leave, punches, timesheets, incident reports):
  the periods are **not recorded here**. Ask the employment lawyer, and whether a dispute or claim opened before
  the deletion date (a legal hold) must stop the deletion.
- **Metalira as a processor under the NDPA 2023:** whether deleting 3 months (now 12 months, DR.1) after the contract ends (or returning
  the data through the export) meets the processor's duties, and whether anything must be kept longer by Metalira
  itself (for example its own subscription invoices, which are Metalira's records, not the customer's). Ask the
  lawyer; the customer DPA in slice 9.3 should state the period. **Drafted (slice 9.3):** the draft DPA
  (docs/legal/customer-dpa.md, clause 12) states 3 months with a placeholder for the lawyer and accountant.
- **A worker's data request (NDPA):** the period within which a company must answer is **not recorded here**. The
  app records when the request was made and when the copy was built. Ask the lawyer.
- **Incident reports that name the person asking:** the app never shows a report to the person it names (FU.1), so
  their copy leaves them out and says how many. Whether, and in what form, to give them is for HR with an adviser.

## Former employees' documents (Phase 12 wave 2, answered 22 Dec 2026)

**Answer (owner, 22 Dec 2026, as the answer of the company's lawyer to "May an employer keep a former employee's
documents, such as ID copies, contracts and certificates, with no end date, or must we set a limit?"):** "Keep them
with no end date, my lawyer confirmed". Recorded as the owner reported it; no section of any law was quoted.

- A former employee's documents are kept with no end date while the company uses the app. Nothing deletes them
  automatically.
- When the company leaves, they are deleted with everything else 12 months after the closing day (DR.1, above), and
  the company can download a copy first (owner, 22 Dec 2026: "Yes").
- Planned in docs/PHASE_12_WAVE_2.md (2.1), approved, not built yet. The final Worker Privacy Notice needs
  a line on this from the lawyer; the drafts in `docs/legal/` are unchanged.

**E-signatures on employment contracts (owner, 22 Dec 2026):** asked "Are e-signatures valid for employment contracts
in Nigeria?", the owner answered "Yes". This is the owner's answer; the owner has not said it came from the lawyer. It
covers employment contracts only, not agreements to deduct from final pay (docs/PHASE_12_WAVE_2.md, "For your lawyer").

## People not paid through payroll (slice 12.4, gap note 22 Dec 2026; confirm with an adviser)

A company can say a person isn't paid through Metalira from a pay cycle (docs/PHASE_12.md "What 12.4 built"). Nothing here is a
rule of law we found; each line says what the app does and what an adviser should confirm.

1. **Headcount for ITF (5 or more) and pension (3 or more).** People left out are still counted, because the thresholds are about
   employees, not about who runs their pay. If a volunteer or an outside worker shouldn't count, an adviser should say so. **Open.**
2. **PAYE for the year.** PAYE is worked out on the pay recorded here only, and months paid elsewhere count as months with no pay.
   - *Outside months before their first payslip here that year:* HR records that pay and PAYE as an opening balance. Whether that is right
     when another company was the employer in those months. **Open.**
   - *Outside months after they were already paid here that year* (for example here January to August, outside September to November, back
     in December): the app can't record that pay yet (an opening balance is refused for months after a payslip here), so PAYE on return
     may be too low, even ₦0 for a month. The run warns by name and invents no rule. **Question for the adviser:** when an employee is
     paid by the company outside the app, or by another employer, in the middle of a tax year and then returns, how should PAYE for the
     remaining months be worked out: on this payroll's own pay as if those months had none, on the year's total from both, or month by
     month from the return? And whose figures must the company hold for it? **Open.**
3. **NSITF and ITF amounts** are worked out from payslips only, so pay made outside Metalira is in neither. The company remits on
   that pay itself. **Open.**
4. **Minimum wage** isn't checked for people left out: the app doesn't know what they are paid. **Open.**
5. **A whole missed pay cycle paid late as a one-off payment** (more than 45 days after the cycle, or after the pay calendar moved). PAYE
   follows the pay date, as for any one-off; pension follows what HR ticks on the item; NSITF isn't worked out on one-offs. Whether late
   regular pay should carry NSITF and pension as it would have on time. **Open.**

## Leave on days with no shift (slice 12.10, gap note 22 Dec 2026; confirm with an adviser)

The app reads unpaid and part-paid leave from working days (docs/PHASE_12.md "What 12.10 built"). No rule of law was found for these; each
line says what the app does.

1. **Which days are working days for someone on a rota,** when leave was approved before their shifts were planned: their rotation, else
   their own steady week, else their usual days. Whether an employment contract should say how such days are counted. **Lawyer. Open.**
2. **A rota that changes from week to week:** whoever prepares payroll says which days were working days, with a reason, before the run is
   approved by someone else. Whether that record is enough if the worker disputes it. **Lawyer. Open.**
3. **Unpaid leave for a whole cycle:** ₦0 gross, so no PAYE, pension or NSITF is worked out for that cycle. Whether anything is still due for
   a month with no pay. **Accountant. Open.**

## Rotas at your own premises (slice 12.7, open questions, 22 Dec 2026; confirm with an adviser)

Slice 12.7 lets a company count working days by the rota at a place of its own. It adds no legal rule: it uses the rules client-site staff
already have. Ask before a real company switches a place on:

| Question | What the app does until then |
|---|---|
| Weekly rest and the longest day or week for long or night shifts | Nothing is checked. The rota is the company's |
| Is a 6th shift in a week extra for someone on 12-hour shifts whose rota averages out? | Yes, past the company's working days a week, as at client sites |
| Is 8 hours the right extra day for someone on 12-hour shifts? | Pays 8 hours, as at client sites |
| May someone whose weekend days were paid as extra lose that when the rota makes them normal days? | The screen shows the cost first and help says to tell people. The contract decides |
| May unapproved days off on a rotation be deducted at the company's own premises? | No deduction there, even with the rotation clause confirmed |

## Bank account verification documents (slice 9.5, gap note 12 Dec 2026; confirm with an adviser)

Owner decision 3 (docs/PHASE_9.md, 11 Dec 2026): a registered business shows its CAC documents; an unregistered
business shows another identity document, and the name on it must be the same as the account's. The company's own
staff check them; Metalira doesn't. Nothing below is a rule of law; no document list is invented.

- **Which CAC documents count.** The app offers three kinds, worded generally on purpose: "CAC certificate of
  registration" (required for a registered business), "CAC status report or other CAC document", and "Other
  supporting document". Which CAC documents a company should show (for example for a limited company or for a
  registered business name), and whether a status report must be recent, is **not recorded here**. Ask the
  lawyer or accountant.
- **Which identity documents count** for an unregistered business, and whose (the owner's, as the account
  holder): **not recorded here**. Ask the lawyer.
- **Document numbers** (RC or BN number, NIN or other ID numbers) are not asked for or stored (rule 9): the files
  and the name typed from them only. The files are personal data of the person named; they are kept in a private
  bucket, opened only by the company's owners, super admins, admins, ops managers and Finance, each opening
  audited, and left out of the company's data export (slice 9.2). How long to keep them after an account is
  replaced or the company leaves is part of the retention questions above.
- **Personal accounts for an unregistered business:** allowed only when the identity document's name is exactly
  the account's (the app refuses anything else). Whether a client may treat payment into such an account as
  payment to the business is a contract matter for the company.

## PAYE withheld from somebody who left (slice PS.2, open question, 24 Dec 2026; confirm with an adviser)

PAYE is worked out over the year to date. Somebody who leaves part way may have had more withheld than the year's tax comes to, since they earn nothing with this employer afterwards. Payroll never
refunds it (point 7 of the calculation rules above). Until PS.2 a warning, "More PAYE withheld than due", showed on their later payslips of ₦0; those payslips are gone, so nothing shows now.
**Ask the tax adviser:** must the employer tell the person or the state tax office, and at what point (their last payslip, or the annual return)? The app does nothing about it until there is an answer.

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
- Below 6 months' service the maternity leave can still be taken, unpaid (no statutory pay; job protection and the right to be absent still apply): confirmed by the employment lawyer (4 Dec 2026), and what the pay engine does.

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

**Owner decision (3 Dec 2026): keep preset A ("Labour Act minimum notice"); presets B and C are dropped.** Notice days stay editable by HR with a reason, which covers staff outside the Act and end-of-season leavers. **Confirmed by the employment lawyer (4 Dec 2026)**: the notice bands (answer 6) and preset A's final-pay timing and property rules (Lira work answer 1, in "Employment lawyer's answers (4 Dec 2026)"). Two of the shared rules below change with it: **built in L2.14 (5 Dec 2026)** (see gap list). B and C are kept below as the research record.

**Confirm with an adviser.** Owner rule (3 Dec 2026): build the three best-fit options as editable presets; the owner tests them and drops two. These are starting values, not legal advice, and every preset card in the app says so. Nothing here changes the final-pay items above ("Leavers' final pay"), which the tax adviser confirmed (answer 19). The presets only pre-fill the **notice days** that HR can still change with a reason, and they set what the offboarding card checks.

**How these sources were read (3 Dec 2026).** The session's network blocked every legal site (jurist.ng, PLAC's lawsofnigeria.placng.org, mondaq.com, wageindicator.org), so **no statute text and no article was opened**. Every figure below comes from web-search result summaries of the sources named, and is marked that way. Read the Labour Act text (Cap L1 LFN 2004) before any of this ships.

### Preset A, "Labour Act minimum notice"

For "workers" as the Labour Act defines them (manual and clerical staff). Administrative, executive, technical and professional staff are outside the Act (s.91, per search summaries) and follow their contracts: use preset B for them.

| Rule | Figure | Source | Check |
| --- | --- | --- | --- |
| Notice by length of continuous service | 1 day under 3 months; 1 week from 3 months to under 2 years; 2 weeks from 2 years to under 5 years; 1 month from 5 years | Labour Act s.11(2), as summarised by WageIndicator ("Notice and severance"), Teamed's Nigeria termination guide and a Mondaq article on termination | **Confirmed by the employment lawyer (4 Dec 2026)**, with the edges as "under" (answer 6). Statute text not read by Claude |
| Notice days the app pre-fills | 1, 5, 10, 20 working days (1 week = 5 and 1 month = 20, the convention "Leavers' final pay" already uses) | Product reading | Owner to confirm |
| Pay in lieu of notice | Allowed; basic money wages only, no overtime or allowances | Labour Act s.11(6) and s.11(9), per search summary of the jurist.ng copy; already in "Leavers' final pay" (adviser answer 19) | Adviser-confirmed item; s.11(9) text not read by Claude |
| Untaken leave | Paid pro rata on leaving, whatever the length of service (no 6-month bar); on gross misconduct only contractual leave above the statutory minimum can be forfeited, and only where the contract says so | Labour Act s.18(1) and s.18(4) (employment lawyer's follow-up answer 7, 4 Dec 2026; replaces adviser answer 19's 6 months) | **Confirmed by the employment lawyer (4 Dec 2026)**; built in the final-pay pre-fill (slice LW.1), L2.14 builds the preset |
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
| Untaken leave | As preset A (s.18(1) and s.18(4)) | Employment lawyer's follow-up answer 7 | |

### Rules all three share

- **A reason for every leaver.** The card asks for a category (resigned, dismissed, redundancy, contract ended, end of season, other) and a short reason. Recent NICN decisions treat ending employment without a valid reason as an unfair labour practice, citing ILO Convention 158 (Chambers Employment 2025 trends; search summary only). The app records the reason; it doesn't judge it.
- **When final pay is paid.** **Confirmed by the employment lawyer (4 Dec 2026)**: on or before the end of the notice period, or at once on termination when pay in lieu of notice is made (Labour Act s.11(9)). The earlier search found no deadline, and the plan's default was the next regular run or a final-pay off-cycle run when HR chooses one: **differs, change planned (see gap list)**. L2.14 shows the due date on the card and warns when the next regular run's pay date falls after it.
- **Company property not returned.** Not deducted from final pay. **Confirmed by the employment lawyer (4 Dec 2026)**: it can't be deducted from statutory wages unless the worker signed a prior written agreement authorising a specific valuation deduction, or a labour officer consents (Labour Act s.5(1)). The app keeps not deducting it; a deduction backed by a recorded written agreement is an owner choice for L2.14.
- **Rule 6 and rule 9 apply.** Final pay goes in the bank file the company uploads.

## Probation presets (slice L2.18; proposed 3 Dec 2026)

**Owner decision (3 Dec 2026): keep preset A (3 months, no extension); presets B and C are dropped.** **Confirmed by the employment lawyer (4 Dec 2026)**, Lira work answer 2: where employment has lasted less than 3 months, either party may end it with 1 day's notice or 1 day's pay in lieu (s.11(2)(a)), unless the contract sets a longer probation notice (for example 1 or 2 weeks), which then applies. Under preset A a probation always ends before 3 months, so notice during it is 1 day unless the contract says more (L2.14 pre-fills it; HR changes it with a reason). B and C are kept below as the research record.

**Preset A is confirmed by the employment lawyer (4 Dec 2026)** (follow-up answer 8), which meets the owner's condition that a lawyer confirms A before it ships. The lawyer's wording: "Probation is 3 months. Notice during probation is 1 day, and after 3 months follows statutory Labour Act minimums (1 week for 3 months to <2 years; 2 weeks for 2 to <5 years; 1 month for 5+ years)." At exactly 3 months the s.11(2)(b) band of 1 week applies. The lawyer's words "or 1 week if extended/confirmed at 3 months" are left out because preset A has no extension.

**Research record.** Same owner rule as the other presets: three options, the owner dropped two. The same source caveat applies (search summaries only, no page opened, 3 Dec 2026).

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
- **Notice during probation** comes from the company's offboarding preset. Under preset A, the s.11(2) band for under 3 months is 1 day (confirmed by the employment lawyer, 4 Dec 2026, unless the contract sets more); at exactly 3 months the s.11(2)(b) band of 1 week applies, and after that the statutory bands by length of service (follow-up answer 8).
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

## Staff categories (slice 12.3, open questions, 22 Dec 2026; confirm with an adviser)

An employee can carry an optional category: full time, part time, intern, corps member, volunteer, consultant or board member. **It is a
label only.** The app applies the same pay, tax, pension, levy, leave and probation rules to everyone on payroll, from the employment
type and pay details, whatever the category. No rule below is built, and none should be read as law. Each question is open:
**confirm with an adviser**.

**For the tax adviser**
1. **PAYE.** Is an intern's stipend, a corps member's allowance from the organisation, a volunteer's allowance or expenses, and a board
   member's fee or sitting allowance taxed under PAYE like a salary? If not, how?
2. **Consultants.** When is a person paid as a consultant outside PAYE, with WHT taken instead, and at what rate? What proof should the
   organisation keep that they aren't an employee?
3. **Pension.** Which of these categories are covered by the Pension Reform Act 2014? Do they count towards the 3-employee test?
4. **NSITF.** Is pay to interns, corps members, volunteers, consultants and board members part of the payroll the 1% is worked out on?
5. **ITF.** An employer owes it with 5 or more employees or a turnover of ₦50m or more. Do these people count towards the 5? And in
   an organisation that owes it on either test, is their pay part of the payroll the 1% is worked out on?
6. **NHF.** Which of them may be deducted, and does part-time pay under the minimum wage take someone out?

**For the employment lawyer**
7. **Minimum wage, part time.** Already answered (4 Dec 2026, answer 8): "For daily, hourly and part-time workers the monthly floor is
   prorated by the hours or days actually worked against a standard full-time schedule (typically 40 hours a week, or 22 to 26 days a
   month)." Not built for people on a monthly salary: their full contracted pay is still compared with the full floor, so a part-time
   person on a fair part-time salary is flagged as below it. Still open: for a part-time monthly salary in a month with leave, a public
   holiday or absence, do the days or hours the contract sets count, or only those actually worked?
8. **Minimum wage, others.** Does the minimum wage apply to interns, corps members and volunteers who get an allowance?
9. **Leave.** Do part-time staff earn full statutory leave or a share of it, and worked out how? Do interns, corps members and
   volunteers earn statutory annual, sick or maternity leave from the organisation?
10. **Probation and notice.** Do the Labour Act bands apply to interns, corps members and volunteers? What governs a corps member's
    posting ending early?
11. **Board members.** Can a board member who isn't an employee be on payroll at all, or are fees always paid outside it?
12. **Injury at work.** Is the organisation's duty under the Employees' Compensation Act 2010 the same for interns, corps members and
    volunteers?

Until these are answered, someone who shouldn't be paid through payroll should be left out of it rather than labelled.

## Profile pictures (22 Dec 2026): questions for the lawyer

Nothing here is a rule. The app shows a short notice before a person's first picture and records that they read it
(docs/PROFILE_PICTURES.md). Each point is open: **confirm with the lawyer**.
1. Which lawful basis fits an optional picture a person adds of themselves, so that their workplace can recognise them?
2. Is the notice's wording enough, and does an ordinary picture that is never used to match faces count as sensitive personal data?
3. Is deleting it 30 days after the person leaves right? (30 days is a Claude default, not a legal period.)

## Job offers to people who never join (slice 2.2b, 24 Dec 2026): questions for the lawyer

Nothing here is a rule. A company emails a job offer to somebody who doesn't work there. They read it and accept or decline from the
link, with no sign-in (docs/PHASE_12_WAVE_2.md "What 2.2b built"). The app keeps their name, email address, the offer (with the job
and the pay), their answer and when the link was opened. Each point is open: **confirm with the lawyer**.
1. **How long may a company keep the offer of somebody who declined, never answered, or accepted and never joined?** Today it is kept with no end
   date, as staff documents are. The answer of 22 Dec 2026 was about former employees, not about people who never worked there.
2. **If that person asks for it to be deleted, must the company do it, who may decide, and is there a time limit?** Today the app has no
   button to delete one offer. Everything goes 12 months after the company closes its account (DR.1).
3. **What may they ask to see, and within how many days?** Today HR can give them a copy of every offer sent to their address, their answers, the
   links and the PDFs, after saying they checked who is asking.
4. **What must they be told before they type anything, and which lawful basis fits?** Today the page says only that the company keeps the letter
   and the answer, and to ask the company what it holds.
5. **Is accepting from an emailed link enough to bind either side, and is anything more needed once they join?** Today the app calls it weaker than
   signing in the app, and asks them to sign that letter in the app once they join.
6. **May an accepted offer be taken back, and what follows if it is?** Today the app doesn't let a company withdraw one after it was accepted. It can
   only record that the person isn't joining, and why.

## Shared clock-in tablet (slice 3.4, open questions for the lawyer, 25 Dec 2026)

Confirm with an adviser before a company switches it on:

1. Is a short notice on the tablet, with the full location and photo notices one tap away, shown before each clock-in, enough?
2. Must the worker privacy notice name the shared tablet?
3. May a company require the tablet and photo from someone without a smartphone, given the supervisor can clock them in instead?

## Expenses repaid to employees (slice 3.2)

**Accountant's answer (24 Dec 2026), as the owner reported it.**

- A reimbursement of a business expense, with a receipt, at exact cost: not employment income, so no PAYE (Nigeria Tax
  Act 2025). Not pensionable (the Pension Reform Act counts basic, housing and transport only). Not in the NSITF 1%.
- It is taxable only if the expense is personal or domestic (including travel between home and the regular office), or if
  the employee keeps more than the receipted amount.
- Keep the records at least six years (Nigeria Tax Administration Act 2025).
- A fixed monthly allowance with no receipt (for example, a phone allowance): PAYE applies; not pensionable unless the
  contract bundles it into basic, housing or transport, or the employer opts to; NSITF applies. This concerns named
  allowances (slice 3.6, not approved): nothing is built for it.

- A receipted business-expense reimbursement is also left out of ITF, out of NHF, and out of "monthly wages" for the
  one-third deduction limit (Labour Act s.5(7)). (Follow-up answered the same day, as the owner reported it.)

Claude default, not asked: it is also left out of the minimum-wage check.

**What the app does:** every claim needs a receipt; the approver ticks that it was a business expense and not more than
the receipt (stored); an approved claim is paid on the next regular or final-pay run as its own "Expenses repaid" line,
added to net pay and outside gross pay. **Records:** claims and receipts are kept while the company's account is open and
deleted on the closure schedule (12 months after closing). The six-year rule is the employer's: **open**, whether the
closure schedule must change (lawyer and accountant).

## Half days and leave that builds up (slice 3.3, 25 Dec 2026)

**Employment lawyer's answer (25 Dec 2026), as the owner reported it:**

1. **Monthly accrual.** Annual leave may accrue month by month; the law only needs at least 6 working days after 12
   months. Taking leave before it is earned is allowed if company policy says so (the law is silent). Normal practice is
   a capped negative balance, for example 3 to 5 days, recoverable from final pay.
2. **Rest.** A rest break is required: at least 1 hour in total when working 6 hours or more a day. Weekly rest is
   required: 24 consecutive hours in every 7 days (or time off in lieu within 14 days, or overtime pay). There is no
   statutory cap on shift length or weekly hours, night and security work included; companies set their own (typically
   8 hours for a day shift, 12 for security or night).
3. **Overtime rate** is only what the contract says. Normal practice is 1.25 to 1.5 times on weekdays, 1.5 to 2.0 times
   at weekends, on rest days and public holidays.
4. **Automatic unpaid break deduction:** the law is silent. Don't make it the default; prefer clocking out and in for
   breaks, or a question at clock-out ("Did you take your 1-hour break?") with a manager exception flag.

Points 2 to 4 are for slice 3.5.

**What 3.3 does with point 1** (every part off unless the company switches it on):

- Leave all at once each year stays the default. "A share each month" credits on the 1st (a joiner's first share on the
  start date), whole days rounded down, reaching the year's full figure in December.
- Days may be booked up to what will be earned by the day the leave starts, plus the company's own cap on days taken
  before they are earned (none by default), never past the year's days.
- At final pay HR sees the days taken before they were earned and their value at basic pay. **Nothing is deducted by
  itself.** Recovery needs a recorded written agreement (the lawyer's 4 Dec 2026 answer on set-off).
- Half days: a company setting. Half a day of unpaid or part-paid leave takes half a day's pay. A rotation worker's day
  with approved half-day leave is never deducted as a day off, even if the other half was not worked.

**Not covered by the answer; open for the lawyer:** whether a month's share is earned at its start or its end; whether the existing set-off
agreement (which names a loan or property) can cover leave taken early; the rotation day with half-day leave.

## Breaks, rest, shift length and overtime (slice 3.5, 25 Dec 2026)

The employment lawyer's answers are points 2 to 4 under "Half days and leave that builds up" above (25 Dec 2026, as the
owner reported it). What the app does with them, every part off unless the company sets it in Settings > Breaks and
overtime (dated, from tomorrow at the earliest):

- **Rest break.** Clock out and in, or a clock-out question, or automatic deduction (only if chosen; the screen says to
  confirm with an adviser). Default break 1 hour on days of 6 hours or more. A day long enough with no record is flagged.
- **Weekly rest.** A warning when someone works more than 6 days with no 24 hours off. Time off in lieu within 14 days
  and overtime pay for a missed rest day are named in the warning; the app does not track or pay them by itself.
- **Shift length.** The company's own day and night caps, warnings only unless it chooses to refuse longer rota shifts.
- **Overtime.** Threshold and rates are the company's (contracts); today's rule is the default.

Open, confirm with the adviser:

1. Is "night shift" (starts at 6pm or later, before 5am, or ends the next day) a fair reading for the two caps?
2. When a company deducts breaks automatically, is a manager's correction enough protection for a worker who could not
   take one, or must the worker be able to say so?
3. Does time off in lieu or overtime pay for a missed rest day need recording in the app?
4. A company's own holiday rate replaces "overtime rate x holiday pay" from that date: is that what contracts mean?

## Named allowances (slice 3.6, 25 Dec 2026; confirm with an adviser)

From the accountant's answer of 24 Dec 2026 (as the owner reported it, "Expenses repaid to employees") and the answers
of 24 Nov and 4 Dec 2026: a fixed allowance is taxable under PAYE and counts for NSITF; it is not pensionable unless the
contract bundles it into pensionable pay (the company ticks this per allowance); NHF is on basic only.

Built the same as "Other allowances", not separately answered (**gaps**):

1. **ITF.** Counted, as the whole gross is.
2. **One-third limit and minimum wage.** Counted: fixed cash allowances are wages (lawyer, 4 Dec 2026, answer 8).
3. **Hourly rate, part months and unpaid leave.** Counted in monthly gross and reduced with it (owner's pay policy).
4. **Leave and notice in lieu.** Left out: basic only.
5. **Night, hazard, meal or call-out pay that varies with days worked.** Not built; record it as a one-off or recurring
   adjustment and ask which bases it counts for.

## Weekly pay (slice 3.9, the tax adviser's answer of 25 Dec 2026, as the owner confirmed it)

The answer:

- **PAYE.** Annualise the week's gross × 52, less pension 8%, NHF 2.5% of basic and rent relief, apply the app's versioned
  2026 bands, then divide by 52. Cumulative year to date if pay varies. Remit monthly, by the 10th of the following month,
  to the State IRS.
- **Pension.** 18% (10% employer, 8% employee) of the week's basic, housing and transport, within 7 working days of each
  payday.
- **NHF.** 2.5% of basic, to FMBN within 1 month (the month's total).
- **NSITF.** 1%, monthly.
- A month may hold 4 or 5 paydays: work out each run, total by calendar month for PAYE, NHF and NSITF, and track the
  pension clock per payday.

**NSITF (follow-up answer, 25 Dec 2026), settled.** It leaves out pension, performance bonuses, overtime and
one-off payments (the 2017 NSITF-NECA agreement), though inspectors sometimes assess on total gross. The app
already does this.

**Follow-up answers (25 Dec 2026).** No law limits weekly pay to daily or hourly workers or forces a move to wait
until 1 January: the app's two limits are product choices, kept for now. A 53rd payday must be taxed; the
cumulative method the app uses does so.

**Not answered, so the app reuses the existing rule or refuses (confirm with the adviser and the employment lawyer):**

1. **Who.** Only people paid by the day or the hour. A monthly salary or a named (monthly) allowance is refused; no rule
   was given for splitting a month into weeks.
2. **The week.** Monday to Sunday, paid in the week or up to 14 days after it.
3. **PAYE year.** The year so far counts the distinct weeks paid in the calendar year, this one included (a week run
   again counts once, 52 at most). A year partly paid by the month, or with an opening balance, is refused: someone can
   move to weekly pay only from 1 January after that. Going back to monthly pay waits for a pay cycle paid the next year,
   one no weekly payslip or open weekly run reaches.
4. **Minimum wage exemption.** The yearly comparison uses the week × 52.
5. **One-third limit.** Applied to each week's payslip. A leaver's last week is not treated as a final payslip.
6. **Daily pay bases.** Pension and NHF follow the monthly rule for daily pay (no basic, so no NHF on it).
7. **ITF, NSITF.** The existing rule on each run.
8. **Not on a weekly run.** Arrears, leave corrections, the rotation deduction, expense claims, and loan or recurring
   instalments (they pause while the person is weekly). Only one-off items can be added.
9. **Final pay.** A weekly-paid person has no final-pay run and no final pay items (leave in lieu, notice); their last
   days go through the weekly run. The person page and the weekly run warn when they have a last day.
10. **Remittances.** One line per run with its own due date, not one combined line a month.
11. **Expense claims.** Nobody moves to weekly pay with an approved claim unpaid. A claim approved later isn't paid by a
    weekly run; the monthly run warns, and it can be marked paid outside payroll.

## Withholding tax on contractor payments (slice 3.10, 25 Dec 2026)

The accountant's answer (25 Dec 2026, confirmed by the owner):

| Payee | Consultancy, professional, technical, management, commission, agency, brokerage | Construction, supply of goods (not by the manufacturer), other services |
|---|---|---|
| Resident | 5% | 2% |
| Non-resident | 10% | 5% |

- The rate is doubled when the payee has no valid TIN.
- The base is the amount before VAT, after discounts.
- Tax withheld from a person, a business name or a partnership goes to the State Internal Revenue Service of the
  State they live or are based in; from a limited company, to the Nigeria Revenue Service. The payee gets a withholding tax credit certificate.
- It is due by the 21st of the following month.
- Rates are kept as dated versions.

**Goods have their own rate (accountant, 26 Dec 2026; owner: "Yes, give goods its own rate choice and put it live").**
This replaces the goods part of the second column above, which now covers construction and other services only.

| Payee | Supply of goods or materials, other than by the manufacturer |
|---|---|
| Resident | 2% |
| Non-resident | None (0%) |

- Companies and individuals alike, from 1 July 2024 like the other rates. Without a TIN it doubles, so none stays none.
- If the foreign supplier has a taxable presence in Nigeria, or the contract includes installation or support, the
  service part is entered separately at its own rate.
- Payments already entered keep the rate they were given.
- Claude default, confirm with the accountant: a payment with no tax gets no withholding tax certificate and is left
  off the list of tax to send.

Claude defaults and gaps. The answer doesn't give these; confirm with the accountant:

1. Answered (follow-up, 25 Dec 2026): the rates apply from 1 July 2024 (gaming sector rules, not offered here, from
   1 October 2024). Earlier payments are refused.
2. Confirmed (follow-up, 25 Dec 2026): companies and individuals share the rates for these services. Rates for
   rent, interest, dividends and royalties are not offered.
3. Confirmed (follow-up, 25 Dec 2026): doubling is capped at 20% (passive income, not offered, is excluded).
4. Any TIN entered counts as valid. Nothing checks it with a tax authority.
5. Confirmed (second follow-up, 25 Dec 2026): under the Nigeria Tax Administration Act 2025, tax on a
   non-resident individual who is not resident in any State goes only to the Nigeria Revenue Service. This corrects
   an earlier follow-up answer that named a State.
6. Not built yet; until it is, the app always withholds. Follow-up answers (25 Dec 2026): a payer that is a small
   company (NTA 2025: annual gross turnover of ₦100 million or less and total fixed assets of ₦250 million or less)
   does not withhold on a supplier with a valid TIN while that supplier's total for the calendar month is ₦2,000,000
   or less. Once it is passed, tax applies to the whole month's amount. Open: how to collect tax on an earlier
   payment already paid in full, whether the ₦2,000,000 is before VAT, and whether a business giving professional
   services can count as small.
7. VAT is typed in and paid to the contractor in full. VAT withholding is not handled.
8. The rate is the one in force on the payment's date; the month it is counted in is the month the bank file is
   marked paid.
9. The certificate is Metalira's own layout, not an official form, and is not the authority's receipt. Nothing
   records that the tax was sent.
10. A payment the bank didn't pay is recorded as such and leaves the tax list and certificate. If its tax was
    already sent to the authority, getting it back is between the company and the authority.

## Employment lawyer's answers: staff development, surveys and job applications (26 Dec 2026)

The owner's employment lawyer answered the wave 5 privacy questions (the owner confirmed the source on 26 Dec 2026). The frame is the NDPA 2023 and GAID 2025.

**Roles and lawful basis**
- The employer is the controller and the app is the processor, under a written data processing agreement.
- The lawful basis for staff records is the contract and legitimate interest, not consent.

**Worker notice** must cover:
- the controller and a privacy contact;
- the data and the purposes, and the basis;
- how anonymous surveys work, and the 5-answer threshold;
- who sees each record;
- transfers outside Nigeria;
- retention;
- the person's rights, and the grievance route (GAID's Standard Notice to Address Grievance, to the NDPC).

**Data protection impact assessment (DPIA)** must cover:
- data flows, necessity and a legitimate interest assessment;
- risks: survey re-identification, unfair scoring or automatic pay or discipline effects, cross-team access, and transfers;
- safeguards;
- breach notice within 72 hours;
- a review every 6 to 12 months.

A DPIA that finds a high residual risk needs the NDPC consulted before processing, with the data protection officer's written sign-off.

**Public job application page**
- A just-in-time notice above the Submit button, linking to the employer's full notice.
- Only the fields needed to shortlist. No health, religion, NIN or bank details.
- A talent pool needs a separate, unticked box. No talent pool is being built.
- Unsuccessful applications are kept 6 months from the decision (6 to 12 months is usual), longer only for a live dispute, and are deleted automatically.
- **The applicant notice wording itself is not yet approved, so the public application page stays locked.**

**Retention of staff records:** general employment records are typically kept while the person is employed plus up to 6 years after.

## Supplier bills: the accountant's answers (26 Dec 2026)

As the owner passed them on. Used by wave 6 (docs/PHASE_12_WAVE_6.md section 4).

1. Goods and services differ. Services (consultancy, technical, management, professional): 5% resident, 10%
   non-resident, doubled without a valid tax number up to 20%. Supply of goods is often exempt when sold by the
   manufacturer or supplier in the ordinary course of business; supply with installation or construction is generally
   5%, or 2% for construction of roads, bridges and buildings in certain cases.
2. Rent (land and buildings) 10%; dividends, interest, royalties, directors' fees 10%; commission and brokerage 5%
   resident, 10% non-resident. No withholding on goods bought over the counter, utilities and telecom, insurance
   premiums, and a small company's payments of 2,000,000 naira or less per supplier per month where the supplier has a
   valid tax number.
3. Deducted when payment is made (related parties: at payment or recognition, whichever is earlier), in proportion on
   each part payment.
4. VAT is withheld only by government bodies, oil and gas companies, appointed collection agents, and on
   unappointed non-resident suppliers (self-account); remitted by the 21st of the next month. Other companies pay
   VAT to the supplier.
5. Record supplier VAT. The accountant said only VAT on goods for resale or stock-in-trade can be set off.
6. The 2,000,000 naira threshold is before VAT; once passed, tax applies to the whole month's payments to that
   supplier, earlier ones included. Professional services firms generally do not automatically qualify as small.

### A payment the bank didn't make, said after the month ended (slice 6.3b): confirm with the accountant

A month's list of tax to send and VAT paid may already have been used when the company records that the bank didn't
pay one of its parts. The app keeps the part off that month's figures and adds a separate line: "Listed before, not
paid by the bank. If you already sent it, take it off the next payment." Taking it off the next payment is the app's
suggestion, not an accountant's answer: confirm with the accountant.

### The accountant's follow-up answers (26 Dec 2026)

As the owner passed them on. These settle the two points above that looked out of date, and replace answers 1 and
5 where they differ. Built in slice 6.3a (supplier bills). Contractor payments keep their own rates (25 Dec 2026).

**Withholding tax on supplier bills** (the accountant cites the First Schedule of the Deduction of Tax at Source
(Withholding) Regulations 2024, still in force under the Nigeria Tax Administration Act 2025):

| Bill | Resident | Non-resident |
|---|---|---|
| Goods or materials from someone other than the manufacturer or producer | 2% | none (N/A in the schedule) |
| Goods from the manufacturer or producer | none | none |
| Construction (roads, bridges, buildings, power plants) | 2% | 5% |
| Other services not listed (installation and support included) | 2% | 5% |
| Commission, consultancy, technical, management, professional | 5% | 10% |
| Rent of land or buildings (answer 2 above) | 10% | 10% |
| Goods over the counter, utilities and telecom, insurance premiums (answer 2) | none | none |

- Doubled for a supplier without a valid tax number (the app caps it at 20%, as answer 1 said).
- A contract mixing design or consultancy with construction is split: the professional part at 5%, the
  construction part at 2%. The app takes one kind a bill, so it is entered as two bills.
- Goods from a non-resident supplier carry no tax because an import with no taxable presence in Nigeria is
  exempt. If the supply creates a taxable presence, or the contract includes installation, commissioning or
  support, tax applies to the service part (entered as its own bill).
- **Gap, not built:** 5% on professional fees of a labelled non-resident startup (NTAA s.51(8)); the app takes 10%.

- Royalties, interest and directors' fees are 10% and brokerage is with commission at 5% / 10% (answer 2), doubled
  without a tax number up to 20%. Dividends aren't a supplier bill, so there is no kind for them.

**VAT on a non-resident's bill** (answer 4: self-account). Built: the VAT is not added to what the supplier is
paid. It is kept apart as VAT to pay to the tax authority, due by the 21st of the month after payment. A
non-resident's bill with no VAT typed shows a hint that the company may need to self-account.
**Gap:** the app treats every non-resident as not appointed to collect VAT, and doesn't work the VAT out when the
invoice shows none. Confirm with the accountant.

**Input VAT** (the accountant says the earlier answer quoted the repealed VAT Act; cites Nigeria Tax Act 2025
s.156, from 1 January 2026): VAT on goods, services and fixed assets can be recovered to the extent used for
taxable (standard-rated or zero-rated) supplies, with a valid VAT invoice; not for exempt supplies or blocked
expenses; shared costs are apportioned; claim within 5 years.

- Built: each bill records whether its VAT can be claimed. Never for a company not VAT registered or an invoice
  dated before 2026. It starts as yes when the invoice is attached, and the person recording it can change it.
  A paid bill's cost (slice 6.3b) leaves out claimable VAT.
- **Gaps:** apportionment between taxable and exempt work is the company's own; the app doesn't track the 5-year
  limit or refunds, takes nothing off the VAT report, and treats the invoice date as the tax point. Section
  numbers are as reported: confirm before quoting them.
