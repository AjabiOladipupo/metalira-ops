# Phase 7: Other costs, materials store and Revenue Layer

Owner approval: "Yes to Phase 7, start now" (owner, 10 Dec 2026), merges included.
Status: **plan approved by the owner (10 Dec 2026: "approve the plan, start with 7.0 alone")**, with the defaults below. Order: 7.0 alone first, the rest later (owner, to save usage).

Scope from `docs/BUILD_PLAN.md` and `docs/PRODUCT.md` items 13 to 15, the data model in `docs/DATA_MODEL.md`
"Costs and revenue" and "Materials store", and the owner's 3 Dec 2026 decision that Phase 7 gives Lira business
analysis (margins, trends, which clients and sites make or lose money).

## Done when

1. A site's P&L for a month equals posted invoices − payroll cost − logged costs − materials issued − overhead
   share, to the kobo (fixture `fixtures/revenue/site-pnl-<month>.json` with its expected file).
2. A bulk purchase issued across three sites shows each site's share at weighted-average cost (fixture
   `fixtures/materials/three-sites.json`).

## Definitions (from PRODUCT.md)

- **Revenue**: posted invoice lines less posted credit notes, VAT-exclusive, by the line's site and contract, in
  the month of the invoice's period (not the issue date). Deposits (FP.5) count when a final invoice deducts them.
- **Loaded labour cost**: gross pay + employer pension + NSITF + ITF accrual. **Actual** from a released regular,
  arrears or final-pay run's payslips (`employer_cost_kobo`, already stored); **estimated** from approved timesheet
  minutes × the worker's pay rate in force, plus the same employer rates, until that period's run is released.
  Each line is marked Actual or Estimate on screen.
- A worker's cost is shared across sites in proportion to their approved minutes there in the period (office days
  go to overhead). Shares use largest-remainder rounding, so the parts always add up to the payslip.
- **Labour margin** = revenue − loaded labour. **Contribution margin** = labour margin − logged direct costs −
  materials issued. **True margin** = contribution margin − overhead share.

## Slices

Waves run in parallel worktrees; each slice is one PR with its migration, RLS, isolation registry rows, CR.4 area
rows, audit, unit tests and an e2e flow, and money and security reviews before merge.

| Slice | Wave | What it builds |
|---|---|---|
| 7.0 Labour cost by site | 1 | `labour_cost_lines` read (function, invoker): per worker, site, contract, month, actual or estimate; pure `src/lib/revenue/labour.ts` (allocation, largest remainder, estimate); fixtures from the October golden run. Readers: owner, super admin, Finance, HR (people who see pay). No new table. |
| 7.1 Costs | 1 | `cost_categories` (seeded per sector, company may add; kind direct or overhead), `cost_entries` (insert-only; one-off, recurring monthly from a start to an optional end, spread over N months; tag: site, contract, client, worker or overhead; rebillable flag; evidence file in a private bucket; a reversal is a new row with a reason). Monthly amounts worked out on read (largest remainder for spreads). Costs page `/app/costs` with filters and a month view. |
| 7.2 Materials store | 1 | `stores`, `items` (seeded per sector), `stock_movements` (insert-only ledger: purchase, issue, return, transfer in and out, adjustment, write-off), `stock_counts` / `stock_count_lines`; weighted-average cost in one database function (moving average per store and item, kobo, half up per movement, the remainder kept so value never drifts); on hand and value are views, never columns; an issue below zero refused unless an owner, super admin or ops manager overrides with a reason; equipment above a threshold goes to costs as a spread entry. Stores page `/app/stores`. Low-stock email once a day to the keeper and ops managers (counts, item names). |
| 7.3 Overhead allocation | 2 | `overhead_rules` (dated versions: basis headcount, revenue or approved hours; a company default plus per-category rules); overhead shares worked out on read per site and month, largest remainder, so shares add up to the overhead. |
| 7.4 Rebillable costs on invoices | 2 | Rebillable costs and materials issued wait in the unbilled queue as their own lines ("Materials: bleach 10 L"), priced at cost plus an optional markup per contract; a new invoice line source kind `cost`; `post_invoice` and the draft functions redefined keeping FP.3, AC.1, AC.2 and FP.5's lines; credit notes return them to the queue. |
| 7.5 Margin dashboards | 3 | `/app/revenue`: by site, client, contract and month, the three margins with Actual/Estimate marks, drill-down to the lines behind every figure, trend for 6 months; the site P&L view the done-when fixture checks. Readers: owner, super admin, Finance (pay totals visible); ops manager sees revenue, costs and materials but labour only as a total per site when 3 or more workers share it. |
| 7.6 Lira business analysis | 3 | Reads `revenue.margins` (by site, client, contract, month), `revenue.trend`, `revenue.losers` (sites and clients losing money and why: labour, costs, materials, overhead) and `stock.low`; cards `costs.log` and `stock.issue` (one row each, pinned); never edits a posted cost or movement. Same pay rules as the screens. Fixtures `fixtures/lira/revenue.md` with replays. |
| 7.7 Sign-off | 4 | Whole-phase money and security review, done-when fixtures, phase check. |

## Owner questions (defaults used unless the owner changes them)

1. **Who logs costs?** Default: owner, super admin, Finance and ops manager; no approval step, every entry
   audited and reversible by a new row. (PRODUCT.md says Finance approves costs: say if you want an approval step
   for entries over an amount.)
2. **Overhead basis.** Default: approved hours per site in the month.
3. **Equipment threshold** for spreading instead of issuing. Default ₦100,000 per item, spread over 12 months.
4. **Rebill markup.** Default 0%, settable per contract.
5. **Who issues stock?** Default: owner, super admin, ops manager and the store's keeper.
6. **Ops manager and labour cost.** Default as in 7.5 (totals per site only when 3 or more workers, so one
   person's pay can't be worked out).
7. **Office staff cost.** Default: overhead.

## Not in Phase 7

Projects tags (Phase 8 adds them), POS takings (later), bank-fed costs from statements (later; a debit can be
turned into a cost by hand).
