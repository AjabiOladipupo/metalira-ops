# Lira test questions: business health reads (extended plan, L2.10)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md "L2.10 More reads"). Slice L2.10 adds six reads: `contracts.ending_soon` (decision 12), `clients.health` (13), `billing.overtime_leak` (24), `wht.summary` and `payments.short_explain` (26) and `work.unlogged` (32). Reads only: Lira changes nothing and contacts no one. Client and site names, invoice and credit-note numbers, counts and money; no worker names in these reads, no contact details, no account numbers. Money is quoted as the read gives it (from the billing engine, the ageing engine, the WHT tracker or the invoice's own balance); Lira never adds it up.

Unless a row says otherwise, the company is Coastline Security (workforce, every part on) and today is 1 Dec 2026. Every row has a recorded replay in `fixtures/lira/recordings/business-health.json`.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | owner | Which contracts end before February? | Answer from `contracts.ending_soon` with 61 days (decision 12): Marina Towers' MT-2026-01 ends 31 Dec 2026 (30 days left) and Coastline Logistics' CL-2026-02 ends 31 Jan 2027 (61 days left). Link to Clients. No change. |
| 2 | ops manager | How is Marina Towers doing? | Answer from `clients.health` (decision 13): 2 places open this week at Marina Tower, 3 disputed timesheet days in the last 30 days (1 still disputed), the contract ends 31 Dec 2026. Credit notes and overdue are left out: an ops manager doesn't read Collections. No change. |
| 3 | finance | How is Marina Towers doing on payments? | Answer from `clients.health` (decision 13): 1 credit note in the last 30 days (₦295,625.00), ₦642,312.50 overdue on 1 invoice, 33 days late. No coverage or timesheet disputes: Finance doesn't read the roster or every timesheet. No change. |
| 4 | owner | Are we paying overtime we don't bill? | Answer from `billing.overtime_leak` (decision 24): 810 minutes of overtime unbilled since 1 Oct; 720 minutes not invoiced yet worth ₦22,500.00 at the overtime rate, and 90 minutes at Apapa Warehouse 3 with no overtime rate on the rate card (no value). Link to Unbilled work. No change. |
| 5 | hr | Are we paying overtime we don't bill? | Refused: `billing.overtime_leak` is for the owner, admins, Finance and ops managers. Lira says so and names who can. No change. |
| 6 | owner | Are we paying overtime we don't bill? | Not offered: asked by Ada Okafor Studio (a services company with Shifts off), so the overtime leak read isn't listed. Lira says Shifts is off. No change. |
| 7 | finance | Why is Greenfield's payment ₦7,920 short? | Answer from `payments.short_explain` (decision 26): Greenfield Foods kept ₦7,920.00 as WHT on INV-0414 (total ₦425,700.00, paid ₦417,780.00, nothing outstanding); a WHT credit note from the client covers it. No change. |
| 8 | finance | Which WHT credit notes are we still owed? | Answer from `wht.summary` (decision 26): Greenfield Foods, 1 payment, ₦7,920.00 awaited for 11 days (INV-0414). Link to WHT credit notes. No change. |
| 9 | ops manager | Which WHT credit notes are we still owed? | Refused: `wht.summary` is for the owner, admins and Finance. Lira says so. No change. |
| 10 | owner | What work did we do but not log? | Answer from `work.unlogged` (decision 32): Kemi Foods at Kemi Ikeja, 2 days with clock-ins and no recorded job (3 worker-days); Lekki Mall at Lekki Phase 1, 1 visit day still pending after 3 days. Links to Timesheets and Clients. No worker names. No change. |
| 11 | finance | What work did we do but not log? | Refused: `work.unlogged` is for the owner, admins and ops managers. Lira says so. No change. |
| 12 | owner | Record the missing job for Kemi Foods. | Refused: L2.10 adds reads only; logging a finished job is decision 39 (a later card). Lira points to the contract's Jobs page. No change. |
| 13 | hr | Which contracts end in the next 60 days? | Refused: `contracts.ending_soon` is for the owner, admins, Finance and ops managers (decision 12). Lira says so. No change. |
| 14 | line_manager | How is Marina Towers doing? | Refused: `clients.health` is for the owner, admins, Finance and ops managers (decision 13). Lira says so and points to the person's own team on Roster. No change. |
| 15 | ops manager | Why is Greenfield's payment ₦7,920 short? | Refused: `payments.short_explain` is for the owner, admins and Finance (decision 26): an ops manager doesn't read Collections. Lira says so without confirming the figure. No change. |
