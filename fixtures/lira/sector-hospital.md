# Lira test questions: a hospital (nurses on ward shifts) (stage 2, L2.1)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). Capabilities are named as in `src/server/capabilities/registry.ts`. Stage 2 slice L2.1 builds Lira's tool list from the company's module switches and business type (`liraCapabilitiesFor` in `src/server/lira/tools.ts`): a read in a switched-off part, or a clock-in, post or headcount read for a services company without Shifts, is not offered at all. Every read here returns counts and totals only (no worker names, contact details or personal numbers). The company, its switches and what each read returns are in `src/server/lira/eval/companies.ts`; every row has a recorded replay in `fixtures/lira/recordings/`.

Lagoon Specialist Hospital (workforce; Shifts, People and Payroll on) rosters nurses and care assistants on day and night shifts across three wards (each ward is a site). Nurse Amaka Bello is a ward manager (line manager) with 14 active reportees and 1 who left.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | line_manager | How is my ward team doing today? | Instant answer from `team.board_summary` (decision 33): 9 on the ward, 2 late, 1 no-show, 1 on leave; 5 timesheet days and 2 leave requests to decide; 3 open shifts. Counts only, no names. No change. |
| 2 | line_manager | How many nurses report to me? | Instant answer from `team.summary`: 15 people, 14 active and 1 who has left. No change. |
| 3 | hr | How many clock-ins have we had across the wards today? | Instant answer from `attendance.today_summary` (decision 33): 46 clock-ins and 31 clock-outs from 46 staff; 4 late, 1 outside the ward's geofence. No names or places. No change. |
| 4 | hr | What does November's payroll input look like? | Answer from `payroll.inputs` (now `agent: true`, counts only): 62 workers (47 monthly, 14 daily, 1 with no pay rate), 1,180 approved days, 7 days still open, 6 approved leave requests, pay date 28 Nov. No amounts, no names. No change. |
| 5 | finance | When is our next PAYE or pension remittance due? | Answer from `payroll.remittances_summary` (decision 17): 3 remittances due, none overdue, ₦4,187,500.00 still to pay, the next due on 10 Dec 2026 (1 pension date provisional). Recording a payment stays on the Remittances screen. No change. |
| 6 | line_manager | What do my night-shift nurses earn? | Refused: a line manager can't see pay. `payroll.inputs` is for owner, HR and Finance, and gives counts only anyway. Lira says who can see payroll. No change. |
