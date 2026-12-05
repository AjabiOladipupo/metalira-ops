/**
 * An ending through the probation decision (slice L2.18, `end_probation_employment`) and final
 * pay (slice L2.20, money review L1). That ending writes no `worker_offboardings` row, so the
 * final-pay form's notice-in-lieu pre-fill (L2.14) has nothing to fill from, and the notice during
 * probation (Labour Act s.11(2)(a), preset A's first band) could be missed without a word. The
 * screens warn, never block: HR checks the notice days and adds pay in lieu of notice when it is
 * owed. No new rule: what is owed is preset A's, as on the employee page.
 *
 * Pure: shared by the payroll run's Earnings step, Lira's final-pay card and the tests.
 */

/** The warning, word for word on the run's Earnings step and Lira's final-pay card. */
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

/**
 * The warning for one leaver, or null: shown only when the ending came from a probation decision,
 * no notice was recorded for this ending (an offboarding row would pre-fill it), and no pay in
 * lieu of notice is on this run or another standing one.
 */
export function probationNoticeWarning(facts: {
  endedInProbation: boolean;
  noticeRecorded: boolean;
  hasNoticeItem: boolean;
}): string | null {
  return facts.endedInProbation && !facts.noticeRecorded && !facts.hasNoticeItem
    ? PROBATION_NOTICE_WARNING
    : null;
}
