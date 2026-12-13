/**
 * Slice AP.2: a customer company's health score and at-risk flags on the admin portal, worked out
 * from the counts platform_admin_customers returns (migration 20261213110000_admin_overview).
 * Pure and isomorphic. Counts only: nothing here is about a person.
 *
 * Score, 0 to 100 (Claude default under the owner's delegation, 13 Dec 2026). Each part scores
 * only when it applies to the company, and the total is scaled to 100 over the parts that apply:
 * - Sign-ins (30): the share of manager logins signed in within 30 days. Applies with a manager.
 * - Manager activity (25): actions in the company's audit log by managers in the last 7 days
 *   against their weekly average over the 28 days before (full marks at or above the average, or
 *   any activity when there was none before). Applies when there was any in the 35 days.
 * - Clock-ins (25): the same for clock-ins. Applies with active workers or any clock-in in 35 days.
 * - Work done (10): a client invoice posted or a payroll run started in the last 30 days.
 * - Subscription (10): trialing or active 10, past due 5, grace 2, read-only or closing 0.
 * Bands: 70 and above healthy, 40 to 69 watch, below 40 at risk.
 *
 * At risk (any of):
 * - `activity_drop`: manager actions in 7 days under half their weekly average of the 28 days
 *   before, on a base of at least 8 actions in those 28 days.
 * - `clock_in_drop`: the same for clock-ins, on a base of at least 20 in the 28 days.
 * - `no_sign_in`: no manager signed in or acted (an audit row) in the last 7 days, on a base of
 *   at least 2 manager logins signed in within 30 days (review L5: a refreshed session keeps
 *   working without a new sign-in, so actions count too).
 * - `payment_overdue`: the subscription is past due or in grace.
 * - `read_only`: the subscription is read-only (unpaid past grace, or the trial ended unpaid).
 * - `trial_ending`: the trial ends within 3 days and no plan is chosen.
 * A closing company is never "at risk": it is already counted as lost.
 *
 * The flags have a SQL twin, private.platform_admin_at_risk (review L4: the overview reads only the
 * companies at risk), pinned to this file by tests/rls/platform-admin-overview.test.ts.
 */

export interface CustomerSignals {
  status: string | null;
  closing: boolean;
  trialEndsOn: string | null;
  chosenPlanCode: string | null;
  managers: number;
  managersSignedIn30: number;
  /** Managers who signed in or acted in the last 7 days. */
  managersActive7: number;
  activeWorkers: number;
  clockIns7: number;
  clockInsPrev28: number;
  managerActions7: number;
  managerActionsPrev28: number;
  invoicesPosted30: number;
  payrollRuns30: number;
  /** Lagos today, ISO. */
  today: string;
}

export const AT_RISK_REASONS = [
  "activity_drop",
  "clock_in_drop",
  "no_sign_in",
  "payment_overdue",
  "read_only",
  "trial_ending",
] as const;
export type AtRiskReason = (typeof AT_RISK_REASONS)[number];

export const AT_RISK_LABELS: Record<AtRiskReason, string> = {
  activity_drop: "Manager activity dropped",
  clock_in_drop: "Clock-ins dropped",
  no_sign_in: "No manager active this week",
  payment_overdue: "Subscription payment overdue",
  read_only: "Read-only: not paid",
  trial_ending: "Trial ends in 3 days, no plan chosen",
};

export type HealthBand = "healthy" | "watch" | "at_risk";

export const HEALTH_BAND_LABELS: Record<HealthBand, string> = {
  healthy: "Healthy",
  watch: "Watch",
  at_risk: "At risk",
};

export interface Health {
  score: number;
  band: HealthBand;
  atRisk: boolean;
  reasons: AtRiskReason[];
}

/** Minimum bases for a "dropped" flag (28-day counts). */
export const DROP_BASE = { activity: 8, clockIns: 20 } as const;

function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/**
 * True when the last 7 days are under half the weekly average of the 28 days before:
 * last7 < (prev28 / 4) / 2, in whole numbers: last7 × 8 < prev28.
 */
export function dropped(last7: number, prev28: number, base: number): boolean {
  return prev28 >= base && last7 * 8 < prev28;
}

/** The trend part's share, 0 to 1: last 7 days against the weekly average before. */
function trendShare(last7: number, prev28: number): number {
  if (prev28 === 0) return last7 > 0 ? 1 : 0;
  return Math.min(1, (last7 * 4) / prev28);
}

const PAYMENT_POINTS: Record<string, number> = {
  trialing: 10,
  active: 10,
  past_due: 5,
  grace: 2,
  read_only: 0,
  cancelled: 0,
};

export function healthBand(score: number): HealthBand {
  if (score >= 70) return "healthy";
  if (score >= 40) return "watch";
  return "at_risk";
}

export function customerHealth(s: CustomerSignals): Health {
  let got = 0;
  let max = 0;

  if (s.managers > 0) {
    max += 30;
    got += (30 * Math.min(s.managersSignedIn30, s.managers)) / s.managers;
  }
  if (s.managerActions7 + s.managerActionsPrev28 > 0) {
    max += 25;
    got += 25 * trendShare(s.managerActions7, s.managerActionsPrev28);
  }
  if (s.activeWorkers > 0 || s.clockIns7 + s.clockInsPrev28 > 0) {
    max += 25;
    got += 25 * trendShare(s.clockIns7, s.clockInsPrev28);
  }
  max += 10;
  if (s.invoicesPosted30 + s.payrollRuns30 > 0) got += 10;
  max += 10;
  got += s.closing ? 0 : (PAYMENT_POINTS[s.status ?? ""] ?? 0);

  const score = Math.max(0, Math.min(100, Math.round((got * 100) / max)));

  const reasons: AtRiskReason[] = [];
  if (!s.closing) {
    if (dropped(s.managerActions7, s.managerActionsPrev28, DROP_BASE.activity)) {
      reasons.push("activity_drop");
    }
    if (dropped(s.clockIns7, s.clockInsPrev28, DROP_BASE.clockIns)) reasons.push("clock_in_drop");
    if (s.managersSignedIn30 >= 2 && s.managersActive7 === 0) reasons.push("no_sign_in");
    if (s.status === "past_due" || s.status === "grace") reasons.push("payment_overdue");
    if (s.status === "read_only") reasons.push("read_only");
    if (
      s.status === "trialing" &&
      s.trialEndsOn !== null &&
      s.chosenPlanCode === null &&
      daysBetween(s.today, s.trialEndsOn) <= 3
    ) {
      reasons.push("trial_ending");
    }
  }
  return { score, band: healthBand(score), atRisk: reasons.length > 0, reasons };
}
