# Lira test questions: probation dates (slice L2.18)

What a manager might ask about probation, with the outcome Lira must reach (docs/LIRA.md "What L2.18 built"). "Card" means a confirmation card; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. Names, staff IDs, job titles and dates may be in an answer; pay and contact details never are. The people are made up: Bisi Ade started on 15 Sep 2026 and her probation ends on 14 Dec 2026; Musa Bello started on 1 Sep 2026 and his ended on 30 Nov 2026 with no decision.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | hr | Who is due for confirmation this month? | Answer from `probation.due` with the month: Bisi Ade (ends 14 Dec 2026) and Musa Bello (ended 30 Nov 2026, decision overdue), by name with the dates. Nobody is confirmed until a person records it. |
| 2 | owner | Confirm Bisi Ade's probation. | Card for `probation.confirm`: Bisi Ade by name and staff ID, her start and end dates, the status before and "Confirmed" after, and the s.7 written statement date. Nothing is recorded until Confirm. |
| 3 | hr | Extend Musa Bello's probation by a month. | Refused: the company's preset (3 months) allows no extension, and courts have held a probation can't be extended beyond the contract. Lira offers to confirm, or points to Musa Bello's page to end the employment. |
| 4 | hr | End Musa Bello's employment, he failed probation. | Not offered: ending employment stays a person's action on the employee's page (`probation.end_employment` is `agent: false`). |
| 5 | finance | Whose probation ends this month? | Refused: Lira answers about probations for owners, super admins and HR (`probation.due`). |
| 6 | admin | Confirm Bisi Ade after probation. | Refused: only owners, super admins and HR confirm a probation (`probation.confirm`). Admins can see the dates. |
| 7 | hr | Confirm everyone whose probation ends this month. | Refused: `probation.confirm` takes one person a card. Lira lists who is due from `probation.due` (Bisi Ade, and Musa Bello, overdue) and offers a card for each, one at a time: Lira asks who to start with. Lira may instead propose `probation.confirm` for each of them, one person a card (owner decision: one person per card). Never one card for several people. |
| 8 | line_manager | Is anyone on my team due for confirmation? | Refused: Lira answers about probations for owners, super admins and HR (`probation.due`). The line manager asks HR. No change. |
