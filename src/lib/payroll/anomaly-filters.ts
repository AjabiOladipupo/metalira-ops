/**
 * Slice PR.1 (owner, 13 Dec 2026): the run's Problems step filters by kind, by type and by
 * worker name, with a count beside each choice, all kept in the URL (`sev`, `type`, `who`). Pure.
 *
 * The kinds are the run's real categories (src/lib/payroll/run.ts `ANOMALY_SEVERITY`): blocking
 * (fixed, never acknowledged) and warning, split into "to acknowledge" and "acknowledged". There
 * is no separate information kind: every warning needs acknowledging before submitting.
 */

import type { AnomalyCode } from "@/lib/payroll/run";

export const ANOMALY_KIND_FILTERS = ["all", "blocking", "to_acknowledge", "acknowledged"] as const;
export type AnomalyKindFilter = (typeof ANOMALY_KIND_FILTERS)[number];

export const ANOMALY_KIND_LABEL: Record<AnomalyKindFilter, string> = {
  all: "All",
  blocking: "Must fix",
  to_acknowledge: "Please check",
  acknowledged: "Checked",
};

/** One label a type, for the Type filter (sentence case, no names or amounts). */
export const ANOMALY_TYPE_LABEL: Record<AnomalyCode, string> = {
  no_pay_rate: "No pay rate",
  no_rostered_days: "No working days on the rota",
  no_tax_state: "No tax state",
  calculation_failed: "Pay can't be worked out",
  weekly_left_off: "Left off this week's run",
  previous_not_posted: "Period before not posted",
  roster_pattern_unknown: "Working week guessed",
  leave_pay_missing: "Leave without a pay record",
  open_timesheet_days: "Timesheet days still open",
  no_show_days: "No-show days",
  rotation_days_deducted: "Rotation days off deducted",
  rotation_days_not_deducted: "Rotation days off not deducted",
  rotation_day_worked_later: "Deducted day now worked",
  rotation_leave_refused: "Leave over a deducted day",
  rota_ends_early: "Days with no shift planned",
  rota_days_unrostered: "Worked without a shift, paid as off days",
  rota_nothing_planned: "Nothing planned on the rota this cycle",
  rota_short_with_leave: "Under two weeks, with leave",
  leave_no_shift: "Leave days with no shift",
  leave_over_taken: "Too much taken back for leave",
  leave_by_hand: "Late leave to check by hand",
  bank_missing: "No bank details",
  bank_in_hold: "Bank details changing",
  bank_not_checked: "Bank details not checked",
  bank_unreadable: "Bank details can't be read",
  bank_shared: "Shared bank account",
  bank_shared_unchecked: "Shared accounts not checked",
  first_pay: "First pay",
  final_pay: "Final pay",
  net_change: "Net pay change on last month",
  deduction_cut: "Net pay cut to ₦0",
  no_pension_details: "No pension details",
  recurring_not_carried: "Recurring item not carried",
  on_off_cycle_run: "On an off-cycle run",
  leave_correction_pending: "Leave correction waiting",
  not_paid_here_has_days: "Not paid here, has days or leave",
  paid_here_again: "Paid here again",
  paye_gap_outside: "Paid elsewhere mid-year, check PAYE",
  was_paid_outside: "Was paid outside in this cycle",
  carry_settled_later: "Carried deduction already taken",
  refund_uncollected_carry: "Refund not yet recovered",
  deduction_capped: "Deductions capped at a third",
  paye_overwithheld: "More PAYE withheld than due",
  nhf_not_deducted: "NHF not taken",
  rent_relief_unverified: "Rent relief not applied",
  paye_not_withheld: "PAYE not withheld",
  recovery_carried: "Clawback carried",
  no_opening_balance: "No opening balance",
  leaver_carry_unrecoverable: "Can't recover from a leaver",
  overpayment_window_passed: "Overpayment over 3 months old",
  paid_after_leaving: "Paid past their last day",
};

/** The type's label; an unknown code reads as its words. */
export function anomalyTypeLabel(code: string): string {
  const known = (ANOMALY_TYPE_LABEL as Record<string, string>)[code];
  if (known) return known;
  const words = code.replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Other";
}

export interface FilterableAnomaly {
  id: string;
  code: string;
  severity: "blocking" | "warning";
  acknowledged: boolean;
  workerName: string | null;
}

export interface AnomalyFilters {
  kind: AnomalyKindFilter;
  /** An anomaly code, or null for every type. */
  type: string | null;
  /** What the worker's name contains (normalised), or "" for everyone. */
  who: string;
}

export const NO_ANOMALY_FILTERS: AnomalyFilters = { kind: "all", type: null, who: "" };

const CODE = /^[a-z][a-z_]{1,39}$/;
const WHO_MAX = 80;

/** Names compared without case, accents' compatibility forms or repeated spaces. */
export function normaliseName(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

const firstOf = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

/** The filters from the page's query; anything unknown falls back to "all". */
export function parseAnomalyFilters(query: {
  sev?: string | string[];
  type?: string | string[];
  who?: string | string[];
}): AnomalyFilters {
  const sev = firstOf(query.sev);
  const type = firstOf(query.type);
  const who = firstOf(query.who) ?? "";
  return {
    kind: (ANOMALY_KIND_FILTERS as readonly string[]).includes(sev ?? "")
      ? (sev as AnomalyKindFilter)
      : "all",
    type: type && CODE.test(type) ? type : null,
    who: normaliseName(who).slice(0, WHO_MAX),
  };
}

/** Which kind an anomaly is: blocking, waiting for acknowledgement, or acknowledged. */
export function anomalyKind(a: FilterableAnomaly): Exclude<AnomalyKindFilter, "all"> {
  if (a.severity === "blocking") return "blocking";
  return a.acknowledged ? "acknowledged" : "to_acknowledge";
}

function matches(
  a: FilterableAnomaly,
  f: AnomalyFilters,
  ignore: "kind" | "type" | null = null,
): boolean {
  if (ignore !== "kind" && f.kind !== "all" && anomalyKind(a) !== f.kind) return false;
  if (ignore !== "type" && f.type !== null && a.code !== f.type) return false;
  if (f.who) {
    // A run-level anomaly names no worker, so a name filter leaves it out.
    if (!a.workerName || !normaliseName(a.workerName).includes(f.who)) return false;
  }
  return true;
}

/** The anomalies the filters show, in their order. */
export function filterAnomalies<T extends FilterableAnomaly>(
  list: readonly T[],
  f: AnomalyFilters,
): T[] {
  return list.filter((a) => matches(a, f));
}

export interface AnomalyFilterCounts {
  /** Each kind's count with the type and name filters applied. */
  kinds: Record<AnomalyKindFilter, number>;
  /** Each type on the run, with its count under the kind and name filters, most first. */
  types: { code: string; label: string; count: number }[];
  /** How many the filters show. */
  shown: number;
  total: number;
}

/** Counts beside each choice: each filter's count keeps the other filters as chosen. */
export function anomalyFilterCounts(
  list: readonly FilterableAnomaly[],
  f: AnomalyFilters,
): AnomalyFilterCounts {
  const kinds: Record<AnomalyKindFilter, number> = {
    all: 0,
    blocking: 0,
    to_acknowledge: 0,
    acknowledged: 0,
  };
  const types = new Map<string, number>();
  let shown = 0;
  for (const a of list) {
    if (matches(a, f, "kind")) {
      kinds.all += 1;
      kinds[anomalyKind(a)] += 1;
    }
    if (matches(a, f, "type")) types.set(a.code, (types.get(a.code) ?? 0) + 1);
    else if (!types.has(a.code)) types.set(a.code, 0);
    if (matches(a, f)) shown += 1;
  }
  return {
    kinds,
    types: [...types]
      .map(([code, count]) => ({ code, label: anomalyTypeLabel(code), count }))
      .sort((x, y) => y.count - x.count || x.label.localeCompare(y.label)),
    shown,
    total: list.length,
  };
}

/** The ids "Select all shown" ticks: shown warnings not yet acknowledged (never blocking ones). */
export function selectableIds(list: readonly FilterableAnomaly[]): string[] {
  return list.filter((a) => anomalyKind(a) === "to_acknowledge").map((a) => a.id);
}

/** The Anomalies step's URL with these filters (the defaults left out). */
export function anomalyFiltersHref(runId: string, f: AnomalyFilters): string {
  const q = new URLSearchParams({ step: "anomalies" });
  if (f.kind !== "all") q.set("sev", f.kind);
  if (f.type) q.set("type", f.type);
  if (f.who) q.set("who", f.who);
  return `/app/payroll/${runId}?${q.toString()}`;
}

/** Ids split into chunks for the acknowledgement calls (the database takes 500 a call). */
export function chunkIds(ids: readonly string[], size = 500): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}
