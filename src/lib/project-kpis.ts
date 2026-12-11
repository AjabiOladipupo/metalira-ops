import { hasLongNumber } from "@/lib/incidents";
import { hasPersonalNumber } from "@/lib/personal-number";
import { hasAmount, normaliseScopeText } from "@/lib/project-scope";

/**
 * Project KPIs and the risks and issues log (slice 8.3, docs/PHASE_8.md "What 8.3 built";
 * migration 20261211130000_project_kpis_risks.sql). Plain data and pure helpers shared by the
 * server and the pages.
 *
 * KPI numbers are whole thousandths (bigint "milli"), as stock quantities are: never floats. A
 * KPI is never an amount: money goes on the project's budget (8.4).
 */

/** The Status chip's tones (src/components/status.tsx). */
type StatusTone = "done" | "pending" | "partial" | "action";

// ---------------------------------------------------------------------------
// KPIs
// ---------------------------------------------------------------------------

export const KPI_DIRECTIONS = ["higher", "lower"] as const;
export type KpiDirection = (typeof KPI_DIRECTIONS)[number];

export const KPI_DIRECTION_LABELS: Record<KpiDirection, string> = {
  higher: "Higher is better",
  lower: "Lower is better",
};

export const KPI_STATUSES = ["green", "amber", "red"] as const;
export type KpiStatus = (typeof KPI_STATUSES)[number];

/** Status words: never colour alone (docs/DESIGN_SYSTEM.md). */
export const KPI_STATUS_LABELS: Record<KpiStatus, string> = {
  green: "On track",
  amber: "At risk",
  red: "Off track",
};

export const KPI_STATUS_TONES: Record<KpiStatus, StatusTone> = {
  green: "done",
  amber: "partial",
  red: "action",
};

/** The most KPIs in use on one project, and readings on one KPI (the database's MLKP9). */
export const MAX_PROJECT_KPIS = 30;
export const MAX_KPI_READINGS = 2000;
/** The most risks and issues on one project, and updates on one (MLKP9). */
export const MAX_PROJECT_RISKS = 200;
export const MAX_RISK_UPDATES = 500;

export function isKpiDirection(value: unknown): value is KpiDirection {
  return typeof value === "string" && (KPI_DIRECTIONS as readonly string[]).includes(value);
}

export function isKpiStatus(value: unknown): value is KpiStatus {
  return typeof value === "string" && (KPI_STATUSES as readonly string[]).includes(value);
}

export interface KpiRule {
  direction: KpiDirection;
  targetMilli: bigint;
  /** Optional: without it a reading is green or red. */
  amberMilli: bigint | null;
}

/**
 * A reading's red, amber or green status (the twin of the database's private.project_kpi_status,
 * which checks every stored reading). Higher is better: green at or above the target, amber at
 * or above the amber threshold, else red. Lower is better: green at or below the target, amber
 * at or below the threshold, else red. Pure.
 */
export function kpiStatus(rule: KpiRule, valueMilli: bigint): KpiStatus {
  if (rule.direction === "higher") {
    if (valueMilli >= rule.targetMilli) return "green";
    if (rule.amberMilli !== null && valueMilli >= rule.amberMilli) return "amber";
    return "red";
  }
  if (valueMilli <= rule.targetMilli) return "green";
  if (rule.amberMilli !== null && valueMilli <= rule.amberMilli) return "amber";
  return "red";
}

/**
 * Why an amber threshold doesn't fit the target, or null when it does (the database's
 * MLKP4): below the target when higher is better, above it when lower is better. Pure.
 */
export function amberProblem(rule: KpiRule): string | null {
  if (rule.amberMilli === null) return null;
  if (rule.direction === "higher" && rule.amberMilli >= rule.targetMilli) {
    return "When higher is better, the amber threshold is below the target.";
  }
  if (rule.direction === "lower" && rule.amberMilli <= rule.targetMilli) {
    return "When lower is better, the amber threshold is above the target.";
  }
  return null;
}

const KPI_NUMBER = /^-?([0-9]{1,3}(,[0-9]{3})+|[0-9]{1,12})(\.[0-9]{1,3})?$/;

/**
 * A number typed on a form as whole thousandths, as the database's private.project_kpi_milli
 * reads it: NFKC, up to 12 digits before the point and 3 after, an optional minus sign. Commas
 * only between groups of three (1,250.5); a decimal comma (97,5) is refused, never read as 975
 * (review L1). Null when it isn't one. Pure; no float maths.
 */
export function parseKpiNumber(raw: string): bigint | null {
  const typed = raw.normalize("NFKC").trim();
  if (!KPI_NUMBER.test(typed)) return null;
  const text = typed.replace(/,/g, "");
  if ((text.replace(/^-/, "").split(".")[0] ?? "").length > 12) return null;
  const negative = text.startsWith("-");
  const [whole = "0", frac = ""] = (negative ? text.slice(1) : text).split(".");
  const milli = BigInt(whole) * 1000n + BigInt(frac.padEnd(3, "0"));
  return negative ? -milli : milli;
}

/** Whole thousandths as a number with grouping and up to 3 decimals (no trailing zeros). Pure. */
export function formatKpiNumber(milli: bigint): string {
  const negative = milli < 0n;
  const abs = negative ? -milli : milli;
  const whole = (abs / 1000n).toLocaleString("en-NG");
  const frac = (abs % 1000n).toString().padStart(3, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** A value with its unit: "97%" for a percent, "3 days" otherwise. Pure. */
export function formatKpiValue(milli: bigint, unit: string): string {
  const n = formatKpiNumber(milli);
  return unit === "%" ? `${n}%` : `${n} ${unit}`;
}

/** "Target 95% or more", "Target 2 days or less". Pure. */
export function describeTarget(rule: KpiRule, unit: string): string {
  return `Target ${formatKpiValue(rule.targetMilli, unit)} or ${rule.direction === "higher" ? "more" : "less"}`;
}

/** "Amber from 90%" or null. Pure. */
export function describeAmber(rule: KpiRule, unit: string): string | null {
  return rule.amberMilli === null ? null : `Amber from ${formatKpiValue(rule.amberMilli, unit)}`;
}

export const KPI_AMOUNT_MESSAGE = "A KPI isn't an amount. Track money on the project's budget.";

// ---------------------------------------------------------------------------
// Risks and issues
// ---------------------------------------------------------------------------

export const RISK_KINDS = ["risk", "issue"] as const;
export type RiskKind = (typeof RISK_KINDS)[number];

export const RISK_KIND_LABELS: Record<RiskKind, string> = { risk: "Risk", issue: "Issue" };

export const RISK_LEVELS = ["low", "medium", "high"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const RISK_LEVEL_LABELS: Record<RiskLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

export const RISK_STATUSES = ["open", "in_progress", "closed"] as const;
export type RiskStatus = (typeof RISK_STATUSES)[number];

export const RISK_STATUS_LABELS: Record<RiskStatus, string> = {
  open: "Open",
  in_progress: "Being handled",
  closed: "Closed",
};

export const RISK_STATUS_TONES: Record<RiskStatus, StatusTone> = {
  open: "action",
  in_progress: "partial",
  closed: "done",
};

export function isRiskKind(value: unknown): value is RiskKind {
  return typeof value === "string" && (RISK_KINDS as readonly string[]).includes(value);
}
export function isRiskLevel(value: unknown): value is RiskLevel {
  return typeof value === "string" && (RISK_LEVELS as readonly string[]).includes(value);
}
export function isRiskStatus(value: unknown): value is RiskStatus {
  return typeof value === "string" && (RISK_STATUSES as readonly string[]).includes(value);
}

const LEVEL_SCORE: Record<RiskLevel, number> = { low: 1, medium: 2, high: 3 };

export interface RiskRating {
  kind: RiskKind;
  likelihood: RiskLevel | null;
  impact: RiskLevel | null;
  severity: RiskLevel | null;
}

/**
 * How serious a risk or issue is, 1 to 9: likelihood × impact for a risk, severity × 3 for an
 * issue (an issue has happened). For sorting the log, never stored. Pure.
 */
export function riskScore(r: RiskRating): number {
  if (r.kind === "issue") return LEVEL_SCORE[r.severity ?? "low"] * 3;
  return LEVEL_SCORE[r.likelihood ?? "low"] * LEVEL_SCORE[r.impact ?? "low"];
}

/** "Likelihood high, impact medium" or "Severity high". Pure. */
export function describeRating(r: RiskRating): string {
  if (r.kind === "issue") return `Severity ${RISK_LEVEL_LABELS[r.severity ?? "low"].toLowerCase()}`;
  return `Likelihood ${RISK_LEVEL_LABELS[r.likelihood ?? "low"].toLowerCase()}, impact ${RISK_LEVEL_LABELS[r.impact ?? "low"].toLowerCase()}`;
}

/**
 * Orders the log for the page: open first, then being handled, then closed; within each, the
 * most serious first, then the newest. Pure; does not change its input.
 */
export function sortRisks<T extends RiskRating & { status: RiskStatus; createdAt: string }>(
  risks: readonly T[],
): T[] {
  const rank: Record<RiskStatus, number> = { open: 0, in_progress: 1, closed: 2 };
  return [...risks].sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      riskScore(b) - riskScore(a) ||
      b.createdAt.localeCompare(a.createdAt),
  );
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** One line as the database's private.project_log_text keeps it: NFKC, white space made one space. */
export function normaliseLogLine(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim();
}

/** Several lines as the database keeps them (8.2's rule: line breaks kept). */
export const normaliseLogText = normaliseScopeText;

const CONTROL = /[\p{Cc}<>]/u;
const WEB = /(:\/\/|www\.)/i;

/** Why KPI or risk text is refused, or null when it is fine (after normalising). Pure. */
export function logTextProblem(raw: string): string | null {
  const text = raw.normalize("NFKC");
  if (CONTROL.test(text.replace(/\n/g, " "))) return "Remove the special characters";
  if (WEB.test(text)) return "Leave out web addresses";
  if (hasPersonalNumber(text) || hasLongNumber(text))
    return "Leave personal numbers out (10 or more digits, or an RSA PIN)";
  return null;
}

/** Why a KPI's name or unit is refused (it also may hold no amount, MLKPC), or null. Pure. */
export function kpiLabelProblem(raw: string): string | null {
  return logTextProblem(raw) ?? (hasAmount(raw) ? KPI_AMOUNT_MESSAGE : null);
}
