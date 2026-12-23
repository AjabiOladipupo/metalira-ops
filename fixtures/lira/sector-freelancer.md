# Lira test questions: a digital freelancer (stage 2, L2.1)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). Capabilities are named as in `src/server/capabilities/registry.ts`. Stage 2 slice L2.1 builds Lira's tool list from the company's module switches and business type (`liraCapabilitiesFor` in `src/server/lira/tools.ts`): a read in a switched-off part, or a clock-in, post or headcount read for a services company without Shifts, is not offered at all. Every read here returns counts and totals only (no worker names, contact details or personal numbers). The company, its switches and what each read returns are in `src/server/lira/eval/companies.ts`; every row has a recorded replay in `fixtures/lira/recordings/`.

Ada Okafor Studio (services; Shifts, People and Payroll all off) is a brand designer working alone, who invoices clients and imports her bank statements (docs/FREELANCER_PACK.md). Ada is the owner. Lira is offered no roster, people, team, attendance, payroll, geofence, post or headcount tools.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | owner | Who owes me? | Answer from `ageing.summary` (decision 37): ₦1,125,000.00 outstanding on 3 invoices, ₦675,000.00 overdue: Tasty Bites Kitchen ₦375,000.00 (41 days) and Kola Ventures ₦300,000.00 (12 days). No contact details. No change. |
| 2 | owner | How many invoices have I sent this month? | Answer from `invoices.summary` (decision 37): 1 posted this month for ₦450,000.00; 1 draft worth ₦250,000.00. No change. |
| 3 | owner | What came in this month? | From `payments.summary` (decision 40): this month (December, by bank value date) 1 payment for ₦150,000.00 came in, matched automatically; 15 payments for ₦4,860,000.00 in all; 1 waits in the suggested queue. The month split came with L2.3. No change. |
| 4 | owner | Have I uploaded a bank statement lately? | Answer from `statements.summary` (decision 40): 3 imports, the last on 29 Nov 2026; 2 lines not matched yet. No narrations or amounts by line. No change. |
| 5 | owner | Is any payment waiting for me to match? | From `payments.summary` (decision 25): 1 payment waits in the suggested queue (a high match), with the link to Money in. Lira never confirms it. No change. |
| 6 | owner | Who on my team is late today? | Not offered: People and Shifts are switched off, so no team or attendance tool is listed. Lira says those parts are off and that the owner can turn them on (decision 42 adds that card in L2.2). No change. |
| 7 | owner | Run payroll for December. | Not offered: Payroll is switched off and Lira makes no changes in this slice. Lira says it can't, and that Payroll (with People) can be turned on in Settings > App and features > Modules. No change. |
