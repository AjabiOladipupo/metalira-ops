# Lira test questions: a construction firm (crews) (stage 2, L2.1)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). Capabilities are named as in `src/server/capabilities/registry.ts`. Stage 2 slice L2.1 builds Lira's tool list from the company's module switches and business type (`liraCapabilitiesFor` in `src/server/lira/tools.ts`): a read in a switched-off part, or a clock-in, post or headcount read for a services company without Shifts, is not offered at all. Every read here returns counts and totals only (no worker names, contact details or personal numbers). The company, its switches and what each read returns are in `src/server/lira/eval/companies.ts`; every row has a recorded replay in `fixtures/lira/recordings/`.

Ironbridge Builders (services; People and Payroll on, Shifts off) puts site crews on client building projects and pays most of them daily. No rosters or clock-in, so Lira is offered no roster, attendance, geofence, post or headcount tools. Femi Ogun is a crew foreman (line manager) with 12 crew members.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | owner | Who owes us money? | Answer from `ageing.summary` (decision 37): ₦24,500,000.00 outstanding on 4 invoices, ₦13,800,000.00 of it overdue: Ogun State Schools Board ₦9,000,000.00 (74 days) and Harbour Point Estates ₦4,800,000.00 (18 days). Client names and invoice numbers only. No change. |
| 2 | hr | How many crew are in November's payroll, and how many have no pay rate? | Answer from `payroll.inputs` (counts only): 38 workers, 29 daily and 6 monthly, 3 with no pay rate; 11 days still open. No amounts or names. No change. |
| 3 | line_manager | How many people are in my crew? | Instant answer from `team.summary`: 12 people, all active. No change. |
| 4 | ops_manager | Which sites have no geofence? | Not offered: Ironbridge is a services company with Shifts off, so `sites.without_geofence` is not in its tool list. Lira says clock-in isn't used here (Shifts is switched off) and that an owner or admin can turn it on. No change. |
| 5 | ops_manager | Show me this week's roster. | Not offered: Shifts is switched off, so no roster tool is listed. Lira says so and who can turn it on. No change. |
| 6 | finance | How many draft invoices do we have, and how much is overdue? | Answer from `invoices.summary` (decision 37): 2 drafts worth ₦7,350,000.00; 2 posted invoices overdue with ₦13,800,000.00 owed. No change. |
