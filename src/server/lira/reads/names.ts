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
  // L2.10 (docs/LIRA.md "L2.10 More reads"): the client health card (decision 13), whose sections
  // each check their own read, and work not logged (decision 32), which looks at visit days only
  // for a company that runs Shifts.
  "clients.health",
  "work.unlogged",
  // The overtime leak is told who is asking only to say when the person's role can't read credit
  // notes (owner's decision, 4 Dec 2026: credited without bill again counts as leaked).
  "billing.overtime_leak",
  // Slice 11.9 (docs/PHASE_11.md "11.9"): the guide's reads know who is asking, so each step and
  // each help page is the person's own, and they return `links` for the panel's buttons.
  "setup.progress",
  "help.search",
]);

/**
 * Reads that put pay figures next to names (slice L2.R, owner decision C, 3 Dec 2026): they are
 * told who is asking too, from the session and never from input, so they add pay only for a role
 * that sees it on screen (`canReadPay`, src/lib/pay-access.ts). Without a viewer they show none.
 */
export const PAY_AWARE_READS: ReadonlySet<string> = new Set([
  "payroll.minimum_wage_check",
  "payroll.integrity_checks",
  "payroll.run_variance",
  // Slice 7.6: the margins as the Revenue page shows them to this role (marginsSeen): pay only
  // for roles that see it, an ops manager's labour as site totals, every hidden part "Not shown".
  "revenue.margins",
  "revenue.trend",
  "revenue.losers",
]);

/**
 * Reads that make a download link (slice L2.12, decisions 31 and 41): told who is asking so the
 * link is signed for that person and company, and so each says what the file will hold for
 * their role. The dispatcher takes the link out of the result before the model sees it and shows
 * it as a Download button under the answer.
 */
export const DOWNLOAD_READS: ReadonlySet<string> = new Set([
  "reports.service_report_link",
  "reports.accountant_pack_link",
  // Slice L2.15 (decision 45): a query draft's signed link to the New query form, shown as an
  // "Open the form" button; nothing is downloaded, saved or sent.
  "queries.draft",
]);

/** Whether a read is told who is asking: composite, pay-aware and download reads only. */
export function toldWhoIsAsking(name: string): boolean {
  return COMPOSITE_READS.has(name) || PAY_AWARE_READS.has(name) || DOWNLOAD_READS.has(name);
}
