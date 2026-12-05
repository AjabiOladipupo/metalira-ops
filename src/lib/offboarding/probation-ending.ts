/**
 * An ending through the probation decision (slice L2.18, `end_probation_employment`) and final
 * pay (slice L2.20, money review L1). That ending writes no `worker_offboardings` row, so the
 * final-pay form's notice-in-lieu pre-fill (L2.14) has nothing to fill from, and the notice during
 * probation (Labour Act s.11(2)(a), preset A's first band) could be missed without a word. The
 * screens warn, never block, and fail toward a warning (any leaver with nothing pre-filled): HR checks the notice days and adds pay in lieu of notice when it is
 * owed. No new rule: what is owed is preset A's, as on the employee page.
 *
 * Pure: shared by the payroll run's Earnings step, Lira's final-pay card and the tests.
 */

/** The probation wording, on the run's Earnings step and Lira's final-pay card. */
export const PROBATION_NOTICE_WARNING =
  "Ended during probation: notice in lieu not pre-filled. Check the notice days.";

export interface ProbationDecisionFact {
  decision: string;
  /** The day the decision was recorded, `YYYY-MM-DD`. */
  decidedOn: string;
}

/**
 * Whether the current employment (started on `startDate`) ended through a probation decision:
 * an `ended` decision recorded on or after the start. A decision from an earlier employment of a
 * re-employed record doesn't count.
 */
export function endedInProbation(
  startDate: string | null,
  decisions: readonly ProbationDecisionFact[],
): boolean {
  return decisions.some(
    (d) => d.decision === "ended" && (startDate === null || d.decidedOn >= startDate),
  );
}

/** The neutral warning: any leaver whose notice nothing pre-fills (L2.20 re-review). */
export const NOTICE_NOT_PREFILLED_WARNING = "Notice in lieu not pre-filled. Check the notice days.";

/**
 * The warning for one leaver, or null. It fails toward a warning (L2.20 money re-review): any
 * leaver with no notice recorded for this ending (no matching offboarding row: a probation
 * ending, an ending before L2.14, the plain end-employment path, a start date edited after the
 * decision) and no pay in lieu of notice standing for the current employment gets the neutral
 * warning; the probation wording only when a readable decision shows a probation ending.
 */
export function noticeInLieuWarning(facts: {
  endedInProbation: boolean;
  noticeRecorded: boolean;
  hasNoticeItem: boolean;
}): string | null {
  if (facts.noticeRecorded || facts.hasNoticeItem) return null;
  return facts.endedInProbation ? PROBATION_NOTICE_WARNING : NOTICE_NOT_PREFILLED_WARNING;
}

/** A final-pay item's run, as the standing check reads it. */
export interface NoticeItemRun {
  status: string;
  kind: string;
  discardedAt: string | null;
  periodEnd: string;
}

/**
 * Whether a pay in lieu of notice item stands for the current employment: its run is not
 * reversed, not a reversal and not discarded (the filter of `other_run_item_types`), and its
 * period ends on or after the employment's start (an earlier employment's item doesn't count).
 */
export function noticeItemStands(run: NoticeItemRun | null, startDate: string | null): boolean {
  if (!run) return false;
  if (run.status === "reversed" || run.kind === "reversal" || run.discardedAt !== null) {
    return false;
  }
  return startDate === null || run.periodEnd >= startDate;
}
