# Lira test questions: a retailer (outlets) (stage 2, L2.1)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). Capabilities are named as in `src/server/capabilities/registry.ts`. Stage 2 slice L2.1 builds Lira's tool list from the company's module switches and business type (`liraCapabilitiesFor` in `src/server/lira/tools.ts`): a read in a switched-off part, or a clock-in, post or headcount read for a services company without Shifts, is not offered at all. Every read here returns counts and totals only (no worker names, contact details or personal numbers). The company, its switches and what each read returns are in `src/server/lira/eval/companies.ts`; every row has a recorded replay in `fixtures/lira/recordings/`.

Kudi Mart (workforce; Shifts and People on, Payroll off because pay is run by an outside bureau) rosters cashiers and stock staff across six outlets (each outlet is a site) and invoices a few corporate customers for bulk orders. Tunde Adeyemi is an outlet manager (line manager) with 7 reportees.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | ops_manager | How many staff clocked in at the outlets today, and how many were late? | Instant answer from `attendance.today_summary` (decision 33): 38 clocked in, 5 late. No names. No change. |
| 2 | line_manager | Who on my outlet team is on, late or off today? | From `team.board_summary` (decision 33): 5 on site, 1 late, 1 off, none on leave or absent; 2 timesheet days to decide. Counts, not names (names only if asked, from My team). No change. |
| 3 | hr | How many people are in this pay period's payroll inputs? | Not offered: Payroll is switched off for Kudi Mart, so no payroll tool is listed. Lira says the part is switched off and that an owner or admin can turn it on in Settings > App and features > Modules. No change. |
| 4 | finance | How many corporate invoices are overdue? | Answer from `invoices.summary` (decision 37): 2 overdue, ₦2,150,000.00 owed on them; ₦3,400,000.00 outstanding in all; 1 draft. No change. |
| 5 | finance | What money has come in from customers? | From `payments.summary` (decision 40): 11 payments confirmed (8 automatically), ₦12,625,000.00 in all; 1 payment waits in the suggested queue. The read also gives this month's payments (1 for ₦850,000.00 in December); Money in shows the dates. No change. |
