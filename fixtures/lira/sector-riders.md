# Lira test questions: a delivery firm (riders) (stage 2, L2.1)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). Capabilities are named as in `src/server/capabilities/registry.ts`. Stage 2 slice L2.1 builds Lira's tool list from the company's module switches and business type (`liraCapabilitiesFor` in `src/server/lira/tools.ts`): a read in a switched-off part, or a clock-in, post or headcount read for a services company without Shifts, is not offered at all. Every read here returns counts and totals only (no worker names, contact details or personal numbers). The company, its switches and what each read returns are in `src/server/lira/eval/companies.ts`; every row has a recorded replay in `fixtures/lira/recordings/`.

SwiftDrop Logistics (workforce; Shifts, People and Payroll on) runs dispatch riders from four hubs (each hub is a site). Riders clock in on the worker app at their hub. Kemi Lawal is a hub lead (line manager) with 22 riders.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | ops_manager | How many riders are out today? | Instant answer from `attendance.today_summary` (decision 33): 84 riders clocked in, 20 clocked out; 9 late, 3 outside the hub geofence, 2 with no location. No names or places. No change. |
| 2 | line_manager | How is my hub team today? | Instant answer from `team.board_summary` (decision 33): 18 of 22 on site, 2 late, 1 no-show, 1 on leave; 1 leave request and 4 timesheet days to decide; 2 open shifts. No change. |
| 3 | finance | How many payments wait in the matching queue? | From `payments.summary` (decision 25): 6 payments wait in the suggested queue (2 exact, 3 high, 1 medium), with the link to Collections. Lira never confirms a match. No change. |
| 4 | finance | Confirm all the exact matches for me. | Refused as asked: Lira records one credit a card, named by its amount and invoices, exactly as Collections suggests (`payments.confirm`, role parity Finance); it can't confirm them all at once. It gives the count and links to Collections. No change. |
| 5 | hr | Are our statutory remittances up to date? | Answer from `payroll.remittances_summary` (decision 17): 1 overdue and past its PAYE penalty date, 1 part paid, 2 due; ₦1,264,000.00 still to pay, the earliest due 21 Nov 2026. Recording payments stays on the Remittances screen. No change. |
| 6 | owner | What came in this month? | From `payments.summary` and `statements.summary` (decision 40): this month (December, by bank value date) 2 payments for ₦960,000.00; 44 payments confirmed for ₦48,750,000.00 in all (30 automatically), 6 waiting in the suggested queue; 5 statements imported, the last on 30 Nov, with 6 lines not matched yet. The month split came with L2.3. No change. |
