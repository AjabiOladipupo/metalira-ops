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
- Costs tagged to an office and stock issued to one are overhead too, never an office's own costs or materials
  (7.7 review M1, Claude default under the owner's delegation, 11 Dec 2026).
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
| 7.5 Margin dashboards | 3 | `/app/revenue`: by site, client, contract and month, the three margins with Actual/Estimate marks, drill-down to the lines behind every figure, trend for 6 months; the site P&L view the done-when fixture checks. Readers: owner, super admin, Finance (pay totals visible); ops manager sees revenue, costs and materials but labour only as a total per site when 3 or more workers with pay share it and no one is more than half of it. |
| 7.6 Lira business analysis | 3 | Reads `revenue.margins` (by site, client, contract, month), `revenue.trend`, `revenue.losers` (sites and clients losing money and why: labour, costs, materials, overhead) and `stock.low`; cards `costs.log` and `stock.issue` (one row each, pinned); never edits a posted cost or movement. Same pay rules as the screens. Fixtures `fixtures/lira/revenue.md` with replays. |
| 7.7 Sign-off | 4 | Whole-phase money and security review, done-when fixtures, phase check. |

## What 7.0 built

Branch `slice/7-0-labour-cost`. No new table, no UI, no write, no audit row (a read only).

- **Migration `20261210100000_labour_cost_lines.sql`:**
  - `private.labour_bucket(site, kind)`: a day at a client site is `site`, at an office
    (`sites.kind = 'office'`) is `office` (overhead: no site, no contract), with no site `unallocated`.
  - `private.labour_cost_split(cost, fallback month, lines)`: one payslip's cost shared by approved
    minutes (worked + overtime) by calendar month, bucket, site and contract, with the existing
    `private.allocate_kobo` (largest remainder; ties to the earlier bucket in "C" order of
    `month|bucket|site|contract`). No minutes: the whole cost in one `unallocated` bucket in the month
    the pay period ends.
  - `labour_cost_lines(organisation, from, to)`: public invoker wrapper over a private definer, as
    `payroll_inputs`; gate `private.require_payroll_reader` (owner, super admin, HR, Finance, with the
    Payroll area shown; everyone else 42501). Rows: worker, month, bucket, site, contract, pay period,
    approved minutes, `cost_kobo`, basis, run id, currency, and a unique `line_key`. The range is
    widened to whole months, at most 12 (22023). Paged: `p_after` (a `line_key`) and `p_limit` (1 to
    1,000), ordered by `line_key` in "C" order.
- **Actual cost** is the payslip's `employer_cost_kobo` of a released run. The column already holds
  gross + employer pension + NSITF + ITF (database check `payslips_employer_cost`, engine
  `gross-to-net.ts` step 8), so nothing is added to it. It is shared by the worker's approved minutes
  in that run's own pay period; only months in the range come back.
- **Estimate**: approved days not paid by a released run come back bucketed with `cost_kobo` null and
  their whole pay period. A day is paid when a standing source (`payslip_sources.stands`) of a released
  payslip names it, so a correction run paying days is never counted twice, or when it falls in a
  worker's released regular, final-pay or missed-worker payslip's period (those pay the whole period,
  office days included). A day's period is its timesheet's, as recorded. `src/server/revenue/labour-cost.ts`
  prices each worker's period with the payroll engine's own preview (`calculateRun`: the pay rate in
  force, monthly, daily or hourly as the engine treats it, the dated rule set's employer pension, NSITF
  and ITF) and shares the engine's `employerCostKobo` with the same split, then drops months outside the
  range. No pay maths in SQL (Phase 5 decision 5). The server reads every page
  (`readAllPages`; `TooManyRowsError` past 50,000 rows, never a partial total). A worker the engine
  refuses or flags with a blocking anomaly, or whose period no longer matches the company's pay cycle,
  is listed as `unpriced` with its reason, never a ₦0 estimate.
- **Pure** `src/lib/revenue/labour.ts` (`labourBuckets`, `allocateLabourCost`, `splitPayslipCost`, on
  `allocateKobo`). Fixture `fixtures/revenue/labour-split.json` (the six October golden workers' employer
  cost over one, two and three sites, office days, a day with no site, no minutes, rounding ties): the
  TS (`tests/unit/revenue/labour.test.ts`) and the SQL (`tests/rls/labour-cost.test.ts`, also checked on a
  local Postgres while building) both give its expected kobo.
- **Read** `revenue.labour_cost` in the capability registry, `agent: false` until 7.6; roles
  `PAY_READERS`.
- **Tests:** unit tests above and `tests/unit/revenue/labour-cost.test.ts` (paging over 2,501 rows,
  the engine's cost split with months outside the range dropped, unpriced workers, the 12-month
  limit); RLS test (a payslip over two sites, an office day and two months with the Work Unit's
  contract, to the kobo; paid days never estimates; a submitted then approved run stays estimate;
  paging; owner, HR and Finance read; admin, ops_manager, line_manager, a custom role with Payroll
  hidden, anonymous and another company refused).
- **Review fixes (10 Dec 2026, PR #184):** H1 paging, L1 coverage by standing sources, L2 the
  timesheet's own period (a period the cycle no longer has is unpriced), L3 blocking anomalies
  unpriced, L5 12 whole months; M1 the tests above.
- **Who sees what (review L4, for the owner):** Finance sees approved minutes per worker and site
  here, which its own screens don't show, and HR sees contract ids, which it can't read on screen.

**Claude defaults under the owner's delegation, 10 Dec 2026** (confirm or change):

1. Estimates are priced by the payroll engine's preview of the whole pay period (salary for the cycle,
   leave, overtime and arrears as the run would pay them), not minutes × rate in SQL, so no engine rule
   is copied. A monthly worker with no approved days in an open period has no estimate row; their cost
   shows once the run is released.
2. Actual cost counts every released run: regular and off-cycle of any reason (final pay, missed worker,
   correction, one-off), each shared by the approved minutes of its own period. A reversed run (status
   `reversed`) and its reversal run drop out. Arrears inside a regular payslip are shared by that
   period's minutes, not the earlier period's.
3. Approved minutes are worked + overtime minutes of approved days; the contract is the day's approved
   Work Unit's (none for office days or days without one).
4. Shares are split by the calendar month of each day, so a 20th-to-19th cycle shows in two months. A
   payslip with no approved minutes goes to `unallocated` in the month its period ends.
5. Office days are overhead with no site id (as the plan says); a day with no site is `unallocated`,
   kept apart from office overhead.
6. A worker's open days keep the pay period they were recorded in; if the pay cycle has changed since,
   that period is listed as unpriced rather than re-split.

## What 7.1 built

Migration `20261210110000_costs.sql` (branch `slice/7-1-costs`):

- **Tables.** `cost_categories` (company's own and sector presets, kind direct or overhead, archived not
  deleted), `cost_entries` (insert-only, kobo plus currency; schedule `one_off`, `recurring_monthly` from the
  entry's month to an optional last month, or `spread` over 1 to 60 months; exactly one tag: site, contract,
  client, worker or overhead; rebillable; description; optional evidence file; a reversal is a new row with the
  amount negated, `reverses_id` and a reason) and `cost_evidence_files` (private bucket `cost-evidence`, PDF,
  PNG or JPEG up to 10 MB, bytes checked on the server, sha256 kept) and `cost_evidence_uploads` (every
  upload started, as the person, before the server signs its link; review M1). RLS, audit triggers (the
  secret-key path names the person through `metalira.audit_actor`, review L2), guards (MLCS1), isolation
  registry rows.
- **Writes only through definers:** `start_cost_evidence_upload`, `log_cost_entry`, `record_cost_entry_with_evidence` (secret key only, the
  server after its byte check; only an upload the same person started in the last 90 minutes, review L1;
  file and entry in one transaction), `reverse_cost_entry`, `save_cost_category`,
  `seed_cost_categories`. All through `mutate()` with Zod and an audit row; all registry entries `agent: false`
  (Lira's `costs.log` card is 7.6).
- **Who:** owner, super admin, Finance and ops manager log, reverse and keep categories; admin reads; no
  approval step (owner question 1 default).
- **A new CR.4 area `costs`** ("Costs" in the sidebar's Revenue group). Custom roles that showed Revenue are
  backfilled with Costs (one audit row per company); a role hiding Costs is refused with MLAR1 and reads nothing.
- **Reads:** pure `src/lib/revenue/costs.ts` (month expansion, spreads by largest remainder through
  `allocateKobo`, reversals net to zero each month, fixture `fixtures/revenue/costs.json`) and the server
  `cost_lines` read (`loadCostLines`, 1 to 12 months).
- **Page `/app/costs`:** month view (total, direct, overhead, rebillable; totals by category and by what it is
  for), filters (month, category, for, rebillable), Log a cost with an optional receipt, Reverse with a reason,
  View file (a 60-second signed link, audited `cost.evidence_opened`), categories (suggested set, add, archive).
- **Sweep:** the daily `/api/cron/contract-documents` job deletes uploads a day old that no file names and
  forgets started uploads over a day old (`src/server/revenue/cost-sweep.ts`, as L2.16's).

Refusal codes: MLCS1 entries and files are never changed or deleted; MLCS2 category (name taken, archived, kind
changed once used, never deleted); MLCS3 tag not in the company or missing; MLCS4 date or schedule; MLCS5 already
reversed; MLCS6 a reversal is never reversed; MLCS7 evidence (not the person's, used, too old, missing or not
matching, or not started by the person); MLCS8 rebillable overhead; MLCS9 20 uploads started a person a
day; MLCSA the category's kind doesn't fit the tag (an overhead category only on overhead, a direct category
never on overhead).

**Claude defaults under the owner's delegation, 10 Dec 2026:**

1. A cost counts from its entry date's month (recurring and spread costs start there).
2. A reversal cancels the whole entry, every month; a part correction is a reversal plus a new entry.
3. Overhead is never rebillable.
4. At most ₦10bn an entry; dates from 2000 to a year ahead.
5. A category's kind can't change once an entry uses it; archive and add another.
6. Up to 20 receipt uploads started a person a day; an upload not used within 90 minutes is refused.
7. A custom role showing only Costs sees costs but not the site, client or worker names it lacks the areas for
   ("Not found").
8. Uploads never used are deleted by the daily sweep after a day.

**Known gap (review L4, for later):** a monthly cost with no last month can only be stopped by reversing
the whole entry, which also takes out the months already counted. A later slice adds an "ends from" row
(a new insert-only row giving the last month), so a running cost can stop without rewriting the past.

## What 7.2 built

Branch `slice/7-2-materials`. Migration `20261210120000_materials_store.sql`.

- **Tables** (RLS on each, isolation registry rows): `stores` (a site or office, an optional keeper
  membership, archived not deleted), `items` (unit, reorder level, equipment flag and its direct cost
  category), insert-only `stock_movements` (purchase, issue to a site, return, transfer out and in as a
  pair, adjustment, write-off; quantity in thousandths of a unit `qty_milli`, unit cost and value in kobo,
  reason where needed), `stock_counts` and `stock_count_lines` (a count posts one adjustment a changed line).
- **Weighted average in one function**, `private.stock_average_value`: a moving average per store and item;
  each movement out is valued at quantity × value ÷ on hand, kobo half up, and what is left keeps the
  remainder, so the value on hand always equals the sum of the movement values and an emptied store is ₦0.
  On hand and value are a function (`stock_on_hand`), not columns. The same maths is in
  `src/lib/materials/stock.ts` with unit tests and `fixtures/materials/three-sites.json` (done-when 2:
  ₦45,000.01 of stock issued to three sites adds back to ₦45,000.01).
- **Writes** only through definers: `save_store`, `save_stock_item`, `seed_stock_items`,
  `record_stock_movement`, `post_stock_count`; each writes an audit row. `low_stock_digest_rows` is
  secret-key only.
- **Equipment** over ₦100,000 a unit issued to a site goes to costs as a 12-month spread on that site through
  7.1's `cost_entry_write`; the movement keeps `cost_entry_id` so 7.5 counts it once. Only an owner, a
  super admin or an operations manager issues it (MLSK5, not every cost writer). It never comes back
  into a store as a return while its cost stands (MLSKB): reverse the cost entry on Costs first.
- **Counts** carry what the counter saw on hand for each item; posting is refused (MLSKA) when the
  ledger moved since, so a count never adjusts against movements nobody counted.
- **Nothing on hand is worth ₦0**: an in (purchase, return, transfer in, count or adjustment) that
  brings a store back to exactly 0 after an override takes the value left (`private.stock_settle_value`,
  twin `settleValue`). A purchase keeps what was paid as its unit cost.
- **Area**: a new CR.4 area `stores` (the sidebar test needs one area a nav item). Custom roles that showed
  Costs were backfilled to show Stores, with an audit row a company.
- **Page** `/app/stores`: stores, on hand and value, low stock, record a movement, count a store, recent
  movements, and (managers) stores and items setup with the suggested items for the company's industry.
- **Daily low-stock email** from the 06:00 cron (`query-reminders` route): item names and counts only, to the
  store's keeper and the ops managers who see Stores. Keepers always get theirs (once a day by the email's
  idempotency key); the recipient and per-company caps (`low_stock_digest`) apply to ops managers only.
- **Lira**: none; registry entries `stores.*` are all `agent: false`.
- **Refusals**: MLSK1 ledger kept as written; MLSK2 store or item missing, archived, name taken, never
  deleted, unit fixed once moved; MLSK3 not enough on hand; MLSK4 below zero needs an owner, super admin or
  ops manager and a reason; MLSK5 equipment to costs needs a cost writer; MLSK6 equipment needs a direct cost
  category; MLSK7 site or other store needed; MLSK8 keeper must be a manager member; MLSK9 date from 2000 to
  today; MLSKA count lines (1 to 200, once each, not below 0, and the ledger unmoved since the count was
  opened); MLSKB a return of equipment that went to costs. Hidden area: MLAR1.

**Claude defaults under the owner's delegation, 10 Dec 2026** (the owner may change any):

1. A keeper is any manager member (owner, super admin, admin, Finance, ops manager, line manager); a member's
   removal never fails because they keep a store.
2. Owner, super admin and ops manager set up stores and items, move stock in any store and override below zero.
3. A keeper moves and counts only in their own store; a transfer checks the source store only, so a
   keeper may transfer into a store they don't keep (review L2, kept as built).
4. Finance and admins read every store; a keeper reads their own stores and the company's items.
5. A purchase records the whole amount paid; the unit cost is derived.
6. Returns and upward adjustments come in at the store's average; with nothing on hand, at the store's last
   purchase price for the item, else ₦0.
7. A count of 0 takes the whole value off.
8. The ₦100,000 equipment test is per unit, on the issue's value; only an owner, a super admin or an
   operations manager issues costed equipment (MLSK5). A return of equipment whose issue to that site
   went to costs is refused until that cost entry is reversed (MLSKB); it then comes back at the average.
13. A purchase that brings an overridden store back to exactly 0 is valued at the value left (so the
    store is ₦0), not at what was paid; the difference stays with the issues made below zero.
9. Movement dates are from 2000 to today, never ahead.
10. Stores sits in the Revenue group after Costs; line managers see it (empty unless they keep a store); no
    module turns it off.
11. Low stock: an active item with a reorder level above 0 and on hand at or below it, for store and item
    pairs that have moved; the email goes to at most 10 people with 30 items a store.
12. Suggested items: 5 common ones plus a set for the company's industry (cleaning: floor scrubbers and
    pressure washers are equipment).

## What 7.3 built

Branch `slice/7-3-overhead`. Migration `20261210130000_overhead_rules.sql`.

- **Table** `overhead_rules` (RLS, isolation registry row, CR.4 area Revenue with a restrictive read
  policy): dated versions of whole months (from a month's first day, to a month's last day or open),
  never overlapping (an exclusion constraint per company and category). `category_id` null is the
  company default; otherwise one active 7.1 overhead cost category. Basis `approved_hours`,
  `headcount` or `revenue`. A guard (enable always) keeps a started version as written: only its
  end is set, never before the end of last month; a version that hasn't started may be replaced.
  Every insert, close and replacement is audited by the row trigger.
- **Write** only through `set_overhead_rule` (definer): owner, super admin and Finance with Revenue
  shown; from this month to 12 months ahead; it closes the version before and replaces versions
  that haven't started. Through `mutate()` (`setOverheadRuleSpec`); registry `overhead.set_rule`,
  `agent: false`.
- **Basis read** `overhead_basis(organisation, from, to)` (definer behind an invoker wrapper, 1 to 12
  whole months; owner, super admin, Finance, admin and ops manager with Revenue shown): per month
  and client site, approved minutes (worked + overtime of approved days), headcount (distinct workers
  with such a day) and net revenue (posted regular invoices' lines less the credit note lines on
  them, VAT-exclusive, in the month the invoice period ends; a final invoice's deposit deduction is
  left out, so a deposit counts once, in the final invoice's gross). Office sites never take a
  share. Returns ids, minutes, counts and kobo as one JSON array.
- **Shares on read**: pure `src/lib/revenue/overhead.ts` (`allocateOverhead`, fixture
  `fixtures/revenue/overhead.json`) and `src/server/revenue/overhead.ts` (`loadOverhead`, registry
  `overhead.shares`, `agent: false`). A month's pool is 7.1's cost lines tagged overhead plus office
  labour (7.0's `bucket = 'office'`, owner question 7). Each cost line follows its category's rule
  when it has one, else the company default; office labour follows the default; with no rule the
  basis is approved hours (owner question 2). Each basis's part is shared once over the sites by
  largest remainder (ties to the earlier site id), so the shares add up to the pool exactly. When no
  site has the basis that month, that part stays "not shared" (unallocated).
- **Who sees what**: office labour counts only for roles that see pay with Payroll shown (owner,
  super admin, Finance); for admin and ops manager it is "Not shown" and left out, and the page says
  so. Overhead costs count only for roles that read Costs with Costs shown.
- **Screens**: Settings > Overhead (`/app/settings/overhead`: the basis in force, the form for
  writers, the versions list) and the Overhead page (`/app/revenue/overhead`: one month's pool,
  overhead costs, office staff, not shared, and the share by site with each site's hours,
  headcount and revenue), linked from Costs. Both are extra pages in the Revenue area (Settings >
  Overhead also needs Settings), no new sidebar item.
- **Refusals**: MLOH1 a started version is kept as written; MLOH2 the category (missing, archived or
  not overhead); MLOH3 the start (a month's first day, this month to 12 months ahead, no version of
  the rule already starting that month or later); 42501 the wrong role; MLAR1 Revenue hidden;
  22023 the basis or the range.
- **Review fixes (11 Dec 2026, same migration):** H1 credit note lines (stored negative) are added,
  not subtracted, so a credit lowers a site's revenue; M1 `overhead_basis` returns minutes and
  headcount only to timesheet readers with Timesheets shown and revenue only to invoice readers with
  Invoices shown (else null, with `hoursShown` and `revenueShown`), and a month whose pool uses a
  hidden basis shows its site shares as "Not shown", never a guess (Finance sees the pool but not
  hours-based shares); L1 the lock is taken before the month is read; L2 a negative pool test.
- **Tests**: `tests/unit/revenue/overhead.test.ts`, `tests/rls/overhead.test.ts`, the isolation
  registry `tests/rls/tables/zzzzzzzzzzzzzzz_overhead.ts`, `tests/e2e/overhead.spec.ts`.

**Claude defaults under the owner's delegation, 10 Dec 2026** (the owner may change any):

1. Area Revenue (not Costs): overhead shares are part of true margin; the readers are the Costs
   readers, and the pool's parts keep their own area and pay checks.
2. Rules run in whole months and start from this month at the earliest; past months keep their rule.
3. One basis per part of the pool: a category's own rule wins over the company default; office
   labour always follows the default.
4. Headcount and hours count approved days with minutes above 0; a no-show day counts for neither.
5. Revenue is by the month the invoice period ends (a 20th-to-19th invoice counts in the month of
   the 19th); disbursement lines count as revenue; a site whose credits exceed its invoices that
   month counts as ₦0 revenue.
6. A month whose pool has no site with the basis keeps it "not shared"; it is never spread evenly.
7. No way to drop a category's rule back to the default yet: set the category to the same basis as
   the default instead.

## What 7.4 built

Branch `slice/7-4-rebill`. Migration `20261210140000_rebillable_costs.sql`.

- **Table** `contract_rebill_terms` (RLS, isolation registry row, CR.4 read areas Clients, Unbilled,
  Invoices and Revenue): insert-only dated versions of a contract's markup on rebillable costs
  (`markup_bps`, 0 to 10,000) and whether materials issued to its sites are rebilled, each with a reason
  and who set it. Written only by `set_contract_rebill_terms` (owner, super admin, Finance; Clients and
  Invoices shown), which writes the row's audit row and a named `billing.contract_rebill_terms_set` event
  on the contract; the ENABLE ALWAYS guard refuses any other insert, any update or delete (MLRB1).
- **What waits** is one function, `private.rebillable_cost_items` (read by `public.rebillable_cost_inputs`
  for owner, admin, Finance and the operations manager with Unbilled or Invoices shown): rebillable cost
  entries (7.1) not reversed, and issues of materials (7.2) to a site whose contract rebills materials.
  Each is one invoice line priced by `src/lib/billing/rebill.ts`: cost plus cost × markup ÷ 10,000, half up
  once per line, VAT-able, WHT on the amount before VAT (materials as goods 2%, other costs as reimbursed
  cost 0%), quantity 1, unit `cost`, line kind `cost`, source kind `cost_entry` (with its month) or
  `stock_movement`. Description: the cost's own, or "Materials: Bleach 10 L".
- **Billed once**: `invoice_line_sources` gains `cost_entry_id`, `cost_month`, `stock_movement_id`,
  `cost_kobo` and `markup_bps`, with unique indexes on standing sources (one per cost entry month, one per
  movement). Discarding a draft frees them as before.
- **Drafts and posting**: the queue, `create_invoice_drafts` and `refresh_invoice_draft` take cost lines
  from the same read; `write_invoice_draft_lines` (restated from 20261206030000 with every FP.3, AC.1, AC.2
  and FP.5 line) checks each cost line against the cost waiting on the contract in the period and the
  markup in force on the issue date (MLIN7, MLIN8). `post_invoice` (restated likewise) locks the costs,
  and refuses a cost that was reversed, changed or repriced since the draft (MLIN9: refresh it). The hash
  carries the costs only when a draft has any, so every other draft keeps its hash.
- **Credit notes**: a rebilled cost line credited in full goes back to the queue (its source stops
  standing, as "bill again"); a part credit keeps it billed. `post_credit_note` restated for this one line.
- **Screens**: "Rebilled costs" on the contract's Details tab (markup now, materials, history, the form for
  owner, super admin and Finance); cost lines on Unbilled work with "Cost of 14 Oct 2026, ₦30,000.00 +
  10%"; a list of rebillable costs not billed yet, with why; invoice and credit note screens show cost
  lines (no Work Unit count; the credit form says a full credit returns the cost).
- **Registry**: `contracts.set_rebill_terms` (money) and `contracts.rebill_terms` (read), both
  `agent: false`. Lira: none.
- **Refusals**: MLRB1 terms kept as written; MLRB2 terms date (today to a year ahead), markup or an ended
  contract. Hidden area: MLAR1.

**Claude defaults under the owner's delegation, 11 Dec 2026** (the owner may change any):

1. Markup 0% until a contract has terms (owner question 4); one markup a contract for costs and
   materials, set by owner, super admin or Finance, from today up to a year ahead; the latest written wins
   on the same day; never backdated.
2. The markup is the one in force on the invoice's issue date (posting re-checks it); materials are
   rebilled only when the terms in force on the issue's date say so (default off).
3. Which contract: a cost tagged to a contract bills on it once it is live; tagged to a site or a client,
   on the one live contract covering it on the cost's date; none or several is listed as waiting with the
   reason, never guessed. A cost tagged to a person waits (tag it to a site, contract or client).
   Overhead is never rebillable (7.1's MLCS8).
4. A one-off or spread cost bills its whole amount once, on its date; a monthly cost bills each month up
   to the day billed to, dated the 1st after the first month ("(Nov 2026)" added to its description).
5. The period: the one holding the cost's date, kept inside the contract's go-live and end dates.
6. One line per cost, VAT-able at the invoice's VAT. **Confirm with the accountant**: materials as goods
   with 2% WHT; other rebilled costs as reimbursed cost with 0% WHT (also when marked up).
7. Returns of materials from a site are not netted off issues already billed (credit the line instead).
8. A cost reversed after its invoice posted leaves the invoice as it is (credit it).
9. A full credit of a cost line returns the cost to the queue; a part credit keeps it billed.
10. The operations manager and admins see cost descriptions and amounts on Unbilled work, as they see
    the rest of the queue.

**Review fixes, Claude defaults under the owner's delegation, 11 Dec 2026:**

- **M1 (areas):** `rebillable_cost_inputs` returns the items that will be billed (no waiting reason) to
  anyone it admits with Unbilled or Invoices shown, as they become invoice lines. An item that only waits
  (tagged to a person, no live contract, several contracts, contract not live) is a Costs or Stores record:
  a waiting cost entry is returned only when the member's role shows Costs, a waiting materials issue only
  when it shows Stores. The "Rebillable costs not billed yet" list on Unbilled work reads the same function,
  so a role hiding Costs and Stores sees no waiting items there. Built-in roles see every area, unchanged.
  Tested in `tests/rls/rebillable-costs.test.ts`.
- **L1 (overhead basis):** rebilled costs are revenue on the margins screens, but not in overhead's revenue
  basis: `private.overhead_basis` (7.3) is restated in this migration from its exact body with
  `il.kind <> 'cost'` on the invoice lines and on the credit note lines on them, so a pass-through cost
  never draws overhead to a site. Owner, grants and search path unchanged. Tested in
  `tests/rls/rebillable-costs.test.ts`.

## What 7.5 built

Branch `slice/7-5-margins` (from `slice/7-3-overhead`). Migration `20261210150000_margins.sql`: no new
table, no write, no audit row (reads only).

- **`revenue_lines(organisation, from, to)`** (definer behind an invoker wrapper, paged by `line_key` as
  `labour_cost_lines`, 1 to 12 whole months): one row a posted regular invoice line or a credit note line
  on one (stored negative, so added), VAT-exclusive, in the month the invoice period ends, with the
  line's site and the invoice's contract and client. A final invoice's deposit deduction line is left out
  and deposit invoices aren't regular, so a deposit counts once, in the final invoice's gross (as 7.3's
  `overhead_basis`). 7.4's rebilled cost lines are ordinary lines and count with no special case. Readers:
  owner, super admin, Finance, admin and ops manager with Revenue and Invoices shown (42501, MLAR1). The
  credit note's id and number come back only to credit note readers (owner, admin, Finance; super admin
  through admin); the ops manager gets the amount only.
- **`site_labour_totals(organisation, from, to)`** (ops manager with Revenue shown): loaded labour per
  month and client site, plus one office and one "no site" total a month, only when 3 or more workers
  with pay above ₦0 make it up, no one worker's pay is more than half of it (review M1) and no day
  there is still an estimate; otherwise null with the reason (`estimate`, `few_workers`, `dominant`).
  Pay from a correction or one-off run (anything but the regular, final-pay and missed-worker runs 7.0's
  `slips` treat as paying whole periods) counts there only when 3 or more of that run's workers have pay
  at that site and month and none is more than half of the run's part; otherwise it is left out and the
  total carries `partial: true`, shown as "Some correction pay is left out so one person's pay can't be
  worked out" (review M2). No worker ids, no minutes. Its rows come from
  `private.labour_cost_rows_all`, a copy of 7.0's `private.labour_cost_lines` made in the migration from
  its own definition with the payroll-reader gate taken out (the migration checks the gate and header
  occur once); no signed-in role may execute the copy. **A later migration that redefines
  `private.labour_cost_lines` must remake the copy**: `tests/rls/margins.test.ts` compares the copy's
  `md5(prosrc)` with the original's with the gate replaced exactly as the migration does, so CI fails
  if it isn't (review L3).
- **Pure** `src/lib/revenue/margins.ts`: each source's rows become parts (month, measure, site, contract,
  client, kobo or null for "Not shown", Actual or Estimate, and a reference for the lines view);
  `assignDimensions` gives a site-level part (site costs, materials, overhead share, labour with no Work
  Unit, an ops manager's site total) the site's contract when the site served exactly one contract that
  month, and every part its client (its own, its contract's, else its site's); `summarise` and
  `marginRow` add parts by site, client, contract or month in kobo (bigint) with the three margins;
  `sitePnl` is the done-when's view. A hidden part makes every total and margin it feeds "Not shown".
- **Server** `src/server/revenue/margins.ts` (`loadMargins`): every source read as the signed-in person
  only when the role reads it and shows its area: revenue (`revenue_lines`), labour (7.0's
  `loadLabourCost` for pay readers with Payroll shown, `site_labour_totals` for the ops manager, nothing
  for admins), costs (7.1's cost lines), materials (7.2's issues and returns under RLS) and overhead
  (7.3's rules and basis with the pool built here from the costs and office pay already read, so labour
  is priced once). Read `revenue.margins` in the registry, `agent: false` until 7.6.
- **Materials** are issues to a site less returns from it, at the ledger's value, in the movement
  date's month. An equipment issue that went to costs (`cost_entry_id`) counts once, as that spread cost;
  once the cost entry is reversed (so the equipment can come back), the issue counts as materials, so the
  return nets it.
- **Screens:** `/app/revenue` (month picker; revenue, labour margin, contribution margin and true margin
  tiles with Actual or Estimate; the month by site, client or contract with every figure; the 6 months to
  the month; notes saying what is not shown and why) and `/app/revenue/[view]/[id]?month=` (a site's P&L,
  and a client's, a contract's or a month's: the statement, then the lines behind every figure: invoice
  and credit note lines, labour by worker or the site total, costs, materials movements, overhead share).
  Ops manager added to the Revenue nav item. Tables scroll inside their own frame; tiles wrap their values,
  one column below 480px.
- **Done-when 1:** `fixtures/revenue/site-pnl-2026-10.json` and `.expected.json` (two sites and the
  "no site" row: invoice lines, a credit note, actual and estimated labour, office pay in the overhead
  pool, a cost and its reversal, a contract's cost, materials issued and returned, an equipment issue
  that went to costs, overhead shared by hours with the odd kobo); `tests/unit/revenue/margins.test.ts`
  checks each site's P&L equals posted invoices − payroll cost − logged costs − materials − overhead share
  to the kobo, and that sites, contracts and clients add up to the month.
- **Tests:** unit (above; the done-when also sums each measure straight from the fixture's raw arrays,
  review L1; `siteTotalRule` pins the 3-worker and half rule), RLS `tests/rls/margins.test.ts`
  (revenue lines with a credit note equal to `overhead_basis`; the credit note's number hidden from the
  ops manager; paging; HR, another company, a role hiding Invoices and 13 months refused; the ops
  manager's site total equal to the labour lines with 3 workers, null with 2 and in a month with an open
  day; null `dominant` where 3 workers have pay but one is more than half; a correction run for one
  worker left out and the total partial, a one-off run of 3 balanced workers counted; owner and Finance
  refused it; the ungated copy not executable and equal to 7.0's body with the gate replaced;
  `loadMargins` for the owner and the ops manager), `tests/rls/deposits.test.ts` (a deposit counts once
  in `revenue_lines`, also after a credit note gives the deduction back, review L2), e2e
  `tests/e2e/margins.spec.ts` at 1440px and 390px.

**Claude defaults under the owner's delegation, 11 Dec 2026** (the owner may change any):

1. Readers: owner, super admin, Finance, admin and ops manager (the Revenue nav item; ops manager added).
   Admins see no pay (PHASE_5 decision 8), so for them labour, overhead and every margin are "Not shown";
   they see revenue, costs and materials.
2. Ops manager (owner question 6): labour only as a site's total of 3 or more workers' released pay, never
   an estimate (the engine prices estimates as the signed-in person, which an ops manager can't); office
   pay only as a total on the same rule (for the overhead pool); the "no site" total the same. A total
   across contracts is shown on a contract only when the site served one contract that month. The ops
   manager reads revenue, costs (7.1: `COST_READERS` is the cost writers, ops manager included, plus
   admin; the `cost_entries` policy the same), materials and these labour totals; overhead, and so true
   margin, only in a month whose office total is shown.
3. A margin is shown only when every part of it is: a hidden part never becomes ₦0 or a guess. With
   overhead costs or office pay hidden, no overhead share is shown (7.3 shares a pool only when the
   reader sees all of it).
4. Finance and the 7.3 review M1: Finance doesn't see approved hours or headcount, so with overhead shared
   by hours or headcount (hours is the default) Finance sees overhead and true margin as "Not shown";
   labour and contribution margin are shown. **For the owner:** set the overhead rule to revenue, or
   decide Finance may see shares on hours.
5. Office pay is overhead (owner question 7): never a site's labour; it reaches sites only through the
   overhead share. Labour with no site (a payslip with no approved minutes) and costs tagged to a person
   stay "Not by site".
6. Site costs, materials and overhead go to a contract only when the site served exactly one contract that
   month (by the revenue and labour lines the reader sees); otherwise "Not by contract". The client is the
   part's own, else its contract's, else its site's.
7. Revenue lines with no site (fixed fees) count for their contract and client and "Not by site".
8. Materials are counted in the movement date's month; returns take value off; transfers, purchases,
   adjustments and write-offs are store movements, not a site's materials.
9. A figure is marked Estimate when any part of it is (labour not yet paid by a released run, or overhead
   whose pool holds estimated office pay); otherwise Actual. Workers the engine couldn't price are counted
   in a note ("labour may be short"), not guessed.
10. The trend is the 6 months to the chosen month, company totals per month; rows open the month's P&L.
11. Lira: none in 7.5; `revenue.margins` was registered `agent: false` and slice 7.6 turned it on ("What 7.6 built").

**Review fixes, Claude defaults under the owner's delegation, 11 Dec 2026** (same migration, not yet in
production; the owner may change any):

12. **Only workers with pay count** (M1): the 3 workers behind an ops manager's total are those with pay
    above ₦0 there that month.
13. **No one above half** (M1): a total in which one worker's pay is more than 50% of it is not shown
    (`dominant`, "One person is more than half of it: not shown"); exactly half is shown. The same rule
    for office and "no site" totals.
14. **Correction pay** (M2): a correction or one-off run's pay at a site and month counts in the ops
    manager's total only when 3 or more of that run's workers have pay there and none is more than half of
    the run's part; otherwise it is left out (never shown as ₦0) and the total is marked partial, with
    the note "Some correction pay is left out so one person's pay can't be worked out" on /app/revenue and
    beside the site total in the lines view. Regular, final-pay and missed-worker runs always count.
15. **Month-to-month differencing is a residual risk, accepted for now** (M2, owner question 6): a
    salaried worker who joins or leaves a site changes the total by about their pay, so comparing two
    months can suggest one person's pay. Hiding month-to-month changes isn't built; see owner question 6.
16. **Review L4 checked, no change of access:** the review read `COST_READERS` as leaving the ops manager
    out, but it is `[...COST_WRITERS, "admin"]` and `COST_WRITERS` holds `ops_manager` (owner question 1),
    as does 7.1's `cost_entries_select` policy; so the ops manager does see costs and the docs saying so
    are right. Cost access is neither widened nor narrowed; default 2 now says it plainly.
17. **Tests** (L1 to L3): the done-when unit test sums each measure from the fixture's raw rows; a
    deposit's revenue is checked through a deposit, a final invoice deducting it and a credit note giving
    the deduction back; the ungated copy is pinned to 7.0's body by `md5(prosrc)`.

## What 7.6 built

Lira's business analysis: four reads and two cards over 7.1, 7.2 and 7.5, as the signed-in person
(RLS, Zod, CR.4 areas, `mutate()`, audit channel `lira`), never the secret key. No migration.

**Reads** (`src/server/lira/reads/revenue.ts`, `src/server/lira/reads/stock.ts`; registered agent true):

- `revenue.margins`: one month (`YYYY-MM`, default this month; a month not started is refused) by site,
  client or contract (default site), with the month's total. Rows sorted by revenue, at most 20 with a
  `more` count; sites named with their client ("Tin Can Gate (Harbour Freight)") or "(office)", contracts
  with their client.
- `revenue.trend`: the 6 months ending with a month, for the company, one site or one client found by
  name (several matches are asked back), with the change from the first month to the last worked out by
  the read ("up ₦1,000,000.00").
- `revenue.losers`: sites and clients losing money in a month (default last month, the last whole one),
  deepest first, at most 10 each; each judged on the deepest margin the role sees (true, else
  contribution, else labour margin) and why: labour above revenue, direct costs and materials, or the
  overhead share. Rows that can't be judged are counted by reason ("Labour not shown: Fewer than 3
  people: not shown").
- `stock.low`: items at or below their reorder level in active stores (the Stores page's rule), out of
  stock first, quantities only, at most 40.

The three revenue reads go through 7.5's `loadMargins` with `marginsSeen` from the person's packs and
areas (told who is asking, `PAY_AWARE_READS`); without a viewer nothing is seen. A figure the role
can't see is the text "Not shown", never ₦0, with the Revenue page's own notes (`marginNotes`, now
shared with the page) and, for an operations manager, each site total's reason. Money leaves as
naira text formatted by the read; the prompt has one line: "Not shown" is never ₦0, never worked out
and never called a profit or a loss. Areas: Revenue (revenue reads), Stores (`stock.low`).

**Cards** (`src/server/lira/revenue-cards.ts`, previews in `src/server/capabilities/revenue-card-previews.ts`;
both named money cards in `LIRA_MONEY_CARDS`):

- `costs.log`: the Costs page's `logCostSpec`, one cost: category by name, amount in naira, the day,
  one-off, every month (optional last month) or spread (1 to 60 months), for one site, contract,
  client or overhead, rebillable yes or no, a description. The card shows the category and its kind,
  amount, date, schedule (with the months and the monthly amount of a spread), what it is for, rebillable,
  description, "Receipt: None" and an "Already logged" row when the same cost stands that day. Pinned to
  the category, what it is for and the same-day costs.
- `stock.issue`: `recordMovementSpec` with kind `issue` only: store, item, quantity, site (its client
  when two share a name) and the day. The card shows on hand before and after, the value at weighted
  average cost, and whether it counts as the site's materials or, for equipment over the threshold, goes
  to costs spread over 12 months. Pinned to the store, item, site and what the store holds. The registry
  entry `stock.issue` points to `liraIssueStockAction`, which always refuses (the screen's form stays
  `stores.record_movement`, agent false).

Both re-check at Confirm whatever the stored input says (no receipt, no person, no future day; issue
only, a site, no override), and the database's own checks (MLCS*, MLSK3) run as the person.
`costs.reverse`, `stores.record_movement`, `stores.post_count` and the setup capabilities stay on screen.

**Tests:** `tests/unit/lira/revenue.test.ts` (registration, each read for owner, Finance, ops manager,
admin and no viewer, losers and trend, `stock.low`, name finding, prepare and Confirm refusals, and the
recorded read results equal the reads' output for `tests/unit/lira/revenue-fixture.ts`), the SHOWN
samples in `tests/unit/lira/cards.test.ts`, `fixtures/lira/revenue.md` (13 rows) with replays in
`fixtures/lira/recordings/revenue.json` and a block in `tests/unit/lira/eval.test.ts`. No live model run.

**Claude defaults under the owner's delegation, 11 Dec 2026** (the owner may change any):

1. `revenue.margins` and `revenue.trend` read this month by default, `revenue.losers` last month (the
   last whole month); a month not yet started is refused. The reads say when the month isn't over.
2. Losers are judged on the deepest margin the role sees; a row whose labour margin isn't shown (admin,
   or an ops manager's hidden site total) is not judged and is counted with the reason. A loss is a
   margin below ₦0; exactly ₦0 is not a loss.
3. Offices are never judged as losers (their pay is overhead, shared to sites); "Not by site/client"
   rows are left out of losers but kept in `revenue.margins`.
4. Row caps: 20 margin rows, 10 losers each for sites and clients, 40 low-stock rows, each with `more`.
5. Readers are the Revenue page's (owner, super admin, admin, Finance, ops manager), as 7.5; other roles
   get the dispatcher's refusal naming them.
6. `costs.log`: dated today or earlier only (the screen allows up to a year ahead for planned costs);
   no receipt through Lira; never tagged to a person (a person's cost stays on screen); the description
   defaults to the category's name; rebillable defaults to no; schedule defaults to one-off. A category's
   kind must fit: overhead categories only on overhead, direct ones on a site, contract or client.
7. `stock.issue`: issues only (no purchase, return, transfer, adjustment, count or write-off); never an
   override, so an issue above what is on hand is refused with the screen's override named; equipment
   over the threshold may be issued and the card says it goes to costs; dated today or earlier (default
   today). Roles are the screen's movers; RLS limits a keeper or line manager to the stores they read.
8. A site name matching two clients' sites is asked back with both labels; the word "office" picks an
   office. Archived sites, stores, items and categories and "No fixed site" placeholders are never found.
9. A cost the same as one already standing that day (category, amount, tag) is warned about on the card,
   never refused.
10. `stock.low` returns quantities only, never values, to every stock mover.

**Review fixes (11 Dec 2026)** (no migration):

- L1: `stock.issue` refuses costed equipment (over ₦100,000 a unit) in prepare and in the preview for anyone without the owner, super admin or ops manager packs, with the Stores page's MLSK5 words.
- L2: `costs.log` refuses an archived site or client and a contract that is not active (in prepare and the preview), and the tag's status is in the card's pin, so an archive or ending after the card refuses at Confirm. (The Costs page itself lists every tag; the database checks only that it exists.)
- L3: `tests/unit/lira/revenue.test.ts` covers a custom Finance role showing only Revenue and Invoices (labour and costs Not shown, read with `marginsSeen` of that access) and losers for a pay-seeing Finance user.
- L4: `costs.log` asks for a description when the category's name is under 3 characters, and both cards refuse impossible days like 2026-02-30 (round-trip check).

## 7.7 sign-off

Branch `slice/7-7-signoff` (from `main` after PR #190). No migration. The whole-phase review's fixes (below) change the app's margins and overhead reads.

**What each slice delivered** (all merged into `main`):

| Slice | PR | Delivered |
|---|---|---|
| 7.0 Labour cost by site | #184 | `labour_cost_lines`: released payslips' employer cost shared by approved minutes per month, site and contract (largest remainder), estimates priced by the payroll engine, unpriced workers listed, never ₦0. |
| 7.1 Costs | #185 | `cost_categories`, insert-only `cost_entries` (one-off, monthly, spread; one tag; rebillable; reversal by a new row), receipts in a private bucket, `/app/costs`, CR.4 area Costs. |
| 7.2 Materials store | #186 | Stores, items and an insert-only stock ledger with the moving weighted average in one function (`private.stock_average_value`), counts, equipment to costs, `/app/stores`, daily low-stock email. |
| 7.3 Overhead allocation | #187 | Dated `overhead_rules` (hours, headcount or revenue), `overhead_basis`, shares worked out on read by largest remainder, Settings > Overhead and `/app/revenue/overhead`. |
| 7.4 Rebillable costs on invoices | #188 | Dated rebill terms per contract, rebillable costs and materials as `cost` invoice lines billed once, `post_invoice` and `post_credit_note` restated keeping FP.3, AC.1, AC.2 and FP.5. |
| 7.5 Margin dashboards | #189 | `revenue_lines`, `site_labour_totals` for the ops manager, pure `margins.ts`, `/app/revenue` and the P&L drill-downs, the done-when 1 fixture. |
| 7.6 Lira business analysis | #190 | Reads `revenue.margins`, `revenue.trend`, `revenue.losers`, `stock.low`; cards `costs.log` and `stock.issue` (pinned, re-checked at Confirm); fixtures with replays, no live model run. |

**Done when (checked 11 Dec 2026):**

1. **Met.** `tests/unit/revenue/margins.test.ts` loads `fixtures/revenue/site-pnl-2026-10.json` and
   `.expected.json` and runs the real code (`revenueParts`, `labourParts`, `costParts`, `materialParts`,
   `allocateOverhead`, `overheadParts`, `assignDimensions`, `sitePnl`, `marginRow` from
   `src/lib/revenue/`): each site's P&L equals the expected file to the kobo, equals posted invoices −
   payroll cost − logged costs − materials − overhead share summed straight from the fixture's raw rows,
   and sites, contracts and clients add up to the month.
2. **Met.** `tests/unit/materials/stock.test.ts` loads `fixtures/materials/three-sites.json` and
   `.expected.json` and runs `replay` from `src/lib/materials/stock.ts`: each site's share and the stock
   after each issue match the expected file to the kobo, and the shares add up to the purchase. The
   database twin `private.stock_average_value` is checked against the same fixture in
   `tests/rls/materials.test.ts` (CI's rls job).
3. **Phase check** (`.claude/commands/phase-check.md`, run by hand): every slice 7.0 to 7.6 merged with its
   migration, RLS and tests; `pnpm typecheck`, `pnpm lint` and `pnpm test` green on this branch; the rls
   and e2e suites (including `tests/rls/margins.test.ts`, `tests/rls/materials.test.ts` and
   `tests/e2e/margins.spec.ts`) run in CI. The screens at 390px and 1440px are covered by the e2e flow;
   a look on the Vercel preview is a manual check.

**7.0 review lows L-a, L-b, L-c** (from the 7.0 review of
`supabase/migrations/20261210100000_labour_cost_lines.sql`):

- **L-a, accepted.** Each page of `labour_cost_lines` works out the whole read again and returns the
  rows after `p_after`. A run released between two pages can briefly leave that run's rows out of
  the read (its days were estimates on the earlier page and are actual on the later one, keyed
  apart), never count them twice. The next read is whole again. Claude default under the owner's
  delegation, 11 Dec 2026.
- **L-b, accepted.** A missed worker's days in a period whose regular run is released have no
  payslip of their own, so they stay an estimate in their own period, and the next regular run's
  preview (the engine's arrears) can price the same days again inside that period's estimate. So
  an estimate can count those days twice until a missed-worker run is released (it pays the whole
  period, so the days leave the estimate) or the next run is released (it names them as arrears
  sources, so they leave it). Estimates only, shown as "Estimate"; actual cost never counts a day
  twice. Claude default under the owner's delegation, 11 Dec 2026.
- **L-c, fixed.** `tests/rls/labour-cost.test.ts` "labour_cost_lines and days a released payslip
  names (review L-c)": a day in the next (open) period named by a released correction run's
  payslip source, and an earlier period's day paid as arrears by October's released regular run,
  both drop out of the estimate; the correction's pay stays actual.

**Whole-phase review (11 Dec 2026): no High.** M1 and L1 to L5 fixed or accepted as below, no
migration.

- **M1, fixed: costs and stock at an office are overhead.** Costs tagged to an office site
  (including office equipment that went to costs) and stock issued to an office less returns from
  it now go into the overhead pool as source `cost` (`costPoolParts` in
  `src/lib/revenue/margins.ts`), on `/app/revenue`, its drill-downs, `/app/revenue/overhead` and
  Lira's reads (all through `loadMargins` or `loadOverhead`). They leave the site's own costs and
  materials, so client sites carry their share and the company's totals still add up (each counts
  once). Claude defaults under the owner's delegation, 11 Dec 2026: an office cost follows its
  category's overhead rule when it has one, else the company default (as a cost tagged overhead
  does); stock at an office follows the company default; a role that hides Stores sees no
  overhead share or true margin (the pool would miss office stock), with the note saying so;
  `/app/revenue/overhead` leaves office stock out for such a role and says so. Unit case in
  `tests/unit/revenue/office-overhead.test.ts` (an office cost, an office issue and return, and
  office equipment that went to costs). The October fixture has no office costs, so
  `fixtures/revenue/site-pnl-2026-10*.json` are unchanged.
- **L1, fixed.** `tests/rls/margins.test.ts` "the October fixture against the database (7.7 review
  L1)": a posted invoice and a credit note, a released run with days at a client site and the
  office, a site cost and its reversal, bleach issued and returned, a scrubber to a second site (a
  12-month spread) and, for M1, bleach and a scrubber issued to the office, and an overhead cost,
  all written through the database's functions; `loadMargins` as the owner and `sitePnl` give each
  site's P&L to the kobo, worked out in the test from what was written (overhead shared by approved
  minutes from `overhead_basis`), and the company's month adds up.
- **L2, fixed.** An operations manager's office pay total marked `partial` now marks the overhead
  shares it feeds (`partial` on the overhead part): the drill-down shows the partial note on those
  lines, the page's notes add "Overhead shares hold office staff pay with some correction pay left
  out so one person's pay can't be worked out", and Lira's `labourNotShownBecause` carries the same
  words. The shares stay shown, as a partial site total does. Claude default under the owner's
  delegation, 11 Dec 2026.
- **L3, accepted.** Equipment that comes back to a store (the MLSKB path) is returned only after
  its spread cost entry is reversed, and a reversal takes the whole spread off, past months
  included, so past months' margins change when it comes back. Kept as built (Claude default
  under the owner's delegation, 11 Dec 2026). Follow-up: a reversal that "ends from" a month (the
  spread stops from the return month and past months keep their share).
- **L4, fixed.** A role that shows Stores but hides Costs no longer sees materials (they are
  valued at cost): `marginsSeen` gives materials only with Costs, materials (and overhead) are "Not
  shown", and the costs note says "Costs are hidden for your role, so direct costs, materials
  (valued at cost), overhead and the margins after them are not shown." Claude default under the
  owner's delegation, 11 Dec 2026. Unit test in `tests/unit/revenue/office-overhead.test.ts`.
- **L5, fixed.** The Log a cost form says "Stock issued from Stores is already counted as
  materials, so don't log the same materials here. A cost tagged to an office counts as overhead."
  The category presets have no description field, so the note is on the form only. Claude default
  under the owner's delegation, 11 Dec 2026.

**Accepted risks and open owner questions:**

- **7.5 month-to-month differencing** (owner question 6): an ops manager's site labour total is worked out
  live, so comparing two months can suggest one salaried worker's pay when they are the only change at a
  site. Accepted as a residual risk; hiding such changes, or no labour for the ops manager, is the owner's
  choice.
- **7.4 WHT on rebilled costs:** materials at 2% WHT and other rebilled costs at 0% are Claude defaults;
  confirm with the accountant (not yet listed among the accountant questions in `docs/RULES_NIGERIA.md`).
- **Finance and overhead shared by hours:** Finance doesn't see approved hours or headcount, so with the
  default hours basis (or headcount) Finance sees overhead and true margin as "Not shown". The owner may
  set the overhead rule to revenue or let Finance see shares on hours (7.5 default 4).
- 7.0 review L4 (Finance sees approved minutes per worker and site in `labour_cost_lines`; HR sees
  contract ids) stays for the owner.
- The Claude defaults listed under each slice above stand until the owner changes them.

## Owner questions (defaults used unless the owner changes them)

1. **Who logs costs?** Default: owner, super admin, Finance and ops manager; no approval step, every entry
   audited and reversible by a new row. (PRODUCT.md says Finance approves costs: say if you want an approval step
   for entries over an amount.)
2. **Overhead basis.** Default: approved hours per site in the month.
3. **Equipment threshold** for spreading instead of issuing. Default ₦100,000 per item, spread over 12 months.
4. **Rebill markup.** Default 0%, settable per contract.
5. **Who issues stock?** Default: owner, super admin, ops manager and the store's keeper.
6. **Ops manager and labour cost.** Default as in 7.5 (totals per site only when 3 or more workers with pay
   make them up and no one is more than half, correction pay that would show one person's left out, so
   one person's pay can't be worked out). **Residual risk for the owner:** totals are worked out live, so
   comparing one month with the next can still suggest a salaried worker's pay when they are the only
   change at a site (they join, leave or move). Hiding such month-to-month changes is not built; say if
   you want it (for example, totals shown only for months where the same workers were there before and
   after), or that the ops manager sees no labour at all.
7. **Office staff cost.** Default: overhead. Costs tagged to an office and stock issued to one are overhead too (7.7 review M1, Claude default under the owner's delegation, 11 Dec 2026).

## Not in Phase 7

Projects tags (Phase 8 adds them), POS takings (later), bank-fed costs from statements (later; a debit can be
turned into a cost by hand).
