/**
 * Lira's composite reads (docs/LIRA.md stage 2, slice L2.3, decisions 7, 8, 9, 10, 20, 22 and
 * 27). Each answers across areas from reads that already exist, and each of its sections checks
 * the role of the read it reuses and whether that part of the app is on. Only these reads are
 * told who is asking (`ReadViewer`), and only their results may carry links to more screens.
 */
export const COMPOSITE_READS: ReadonlySet<string> = new Set([
  "lira.brief",
  "lira.approvals_waiting",
  "billing.cash_pipeline",
  "billing.readiness",
  "invoices.readiness",
  "collections.call_list",
  "coverage.vs_contract",
]);
