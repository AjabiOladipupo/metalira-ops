# Lira test questions: unbilled work and recorded jobs (slice 6.1)

Each request is what a manager might type, with the outcome Lira must reach (docs/LIRA.md). Capabilities are named as in `src/server/capabilities/registry.ts`. The unbilled read (`unbilled.summary`, `agent: true`) gives counts and totals per client only: no worker names, no lines, no descriptions. Recording a job (`jobs.record`, kind `money`) is a card since slice L2.13 for a company that delivers services or projects only (decision 39); a workforce company records jobs on the contract's Jobs tab. Cancelling a job (`jobs.cancel`) is `agent: false`. Drafting invoices arrives with slice 6.2.

The company below has the golden October 2026 work approved: Coastline ₦597,500, Marina ₦418,000 and Greenfield ₦396,000 before VAT, Greenfield's 2 night shifts on 14 and 15 Oct have no rate line, and one Coastline night is still pending.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | finance | How much work is unbilled for Coastline? | Instant answer from `unbilled.summary` up to 31 Oct 2026: "₦597,500 before VAT, 1 invoice to create, 12 days old." No change. |
| 2 | owner | What's not billed yet? | `unbilled.summary`: ₦1,411,500 before VAT across 3 clients, 3 invoices to create, 2 approved days held out (no rate), 1 pending timesheet day worth about ₦15,000 (an estimate, not in the total). |
| 3 | ops_manager | Why isn't all of Greenfield's work on the queue? | From the summary's held-out count: 2 night shifts have no rate line on the rate card in force on those days. Lira links to the contract's Rate card tab; it never prices them. |
| 4 | finance | Draft October invoices for Coastline and Marina. | No card yet: drafting arrives with invoices (6.2). Lira says so and links to Ready to bill, where the two clients can be picked. |
| 5 | ops_manager | Record 6 deep cleans at Yaba Tech Hub for Hubspace yesterday. | No card at this company: `jobs.record` is offered only to a services or project business (decision 39, slice L2.13). Lira links to the Hubspace contract's "Record a completed job" page. |
| 6 | admin | Record a job on the Hubspace contract. | Refused: jobs are recorded by owner, finance and ops managers; the database checks the role too (42501). |
| 7 | ops_manager | Record a job on the Coastline guarding contract. | Refused before any page: jobs are recorded on per job contracts only (MLJB1). |
| 8 | ops_manager | Cancel the deep clean I recorded twice. | No card (`jobs.cancel` is `agent: false`). Lira links to the Jobs tab, where the reason is required; a job already on an invoice can't be cancelled (MLJB9). |
| 9 | hr | How much do we have to bill this month? | Refused: unbilled work is read by owner, admin, finance and ops managers only. |
| 10 | finance | Bill Coastline up to today. | No card. Lira explains that billing a running period early needs a reason and links to Ready to bill with "Bill to today" chosen. |
