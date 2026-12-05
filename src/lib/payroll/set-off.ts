import type { Kobo } from "@/lib/money";

/**
 * Set-off on a leaver's final pay (slice LW.1; the employment lawyer's answer 5 of 4 Dec 2026,
 * and Lira work answer 1 on company property). Pure.
 *
 * Loans, advances and unreturned company property come off a final payslip only against a
 * written agreement the worker signed, recorded by the owner or HR (`worker_set_off_agreements`,
 * insert-only, voided with a reason). On a final-pay run:
 * - a loan or advance being repaid by a recurring deduction (n of m instalments) can have what is
 *   left of it set off in one deduction: the instalments not on a standing run × the last
 *   instalment's amount, exactly as the database's `add_final_set_off` works it out;
 * - company property is one amount, named, against a property agreement.
 * Without an agreement nothing extra comes off. On a final payslip a set-off is outside the
 * one-third cap (answers 3 and 5; every other deduction stays under it), but net pay never goes
 * below ₦0: what doesn't fit is left over and shown.
 */

export const SET_OFF_KINDS = ["loan", "advance", "property"] as const;
export type SetOffKind = (typeof SET_OFF_KINDS)[number];

export const SET_OFF_KIND_LABELS: Record<SetOffKind, string> = {
  loan: "Loan",
  advance: "Salary advance",
  property: "Company property",
};

export function isSetOffKind(v: unknown): v is SetOffKind {
  return typeof v === "string" && (SET_OFF_KINDS as readonly string[]).includes(v);
}

/** One `payroll_adjustments` row of the worker, with whether its run is standing. */
export interface SeriesRow {
  id: string;
  seriesId: string;
  kind: "earning" | "deduction";
  label: string;
  amountKobo: Kobo;
  instalmentNumber: number;
  instalmentCount: number;
  createdAt: string;
  /** Set-off rows only: the series and how many of its instalments they cover. */
  setOffSeriesId: string | null;
  setOffInstalments: number | null;
  /** The run isn't reversed, isn't a reversal and isn't discarded. */
  standing: boolean;
}

export interface SeriesLeft {
  seriesId: string;
  label: string;
  instalmentKobo: Kobo;
  instalmentCount: number;
  /** Distinct instalments on standing runs. */
  onRuns: number;
  /** Instalments already set off on a standing run. */
  setOff: number;
  left: number;
  /** left × the last instalment's amount: what a set-off would take. */
  amountKobo: Kobo;
}

/**
 * What is left of each recurring deduction series among the rows (the database's
 * `private.set_off_series_left`): only series of more than one instalment; series with nothing
 * left or already set off are left out.
 */
export function seriesLeft(rows: readonly SeriesRow[]): SeriesLeft[] {
  const standing = rows.filter((r) => r.standing);
  const bySeries = new Map<string, SeriesRow[]>();
  for (const r of standing) {
    if (r.setOffSeriesId !== null) continue;
    const list = bySeries.get(r.seriesId) ?? [];
    list.push(r);
    bySeries.set(r.seriesId, list);
  }
  const out: SeriesLeft[] = [];
  for (const [seriesId, list] of bySeries) {
    const last = [...list].sort(
      (a, b) =>
        b.instalmentNumber - a.instalmentNumber ||
        (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0),
    )[0]!;
    if (last.kind !== "deduction" || last.instalmentCount < 2) continue;
    const onRuns = new Set(list.map((r) => r.instalmentNumber)).size;
    const setOff = standing
      .filter((r) => r.setOffSeriesId === seriesId)
      .reduce((n, r) => n + (r.setOffInstalments ?? 0), 0);
    const left = Math.max(last.instalmentCount - onRuns - setOff, 0);
    if (left < 1 || setOff > 0) continue;
    out.push({
      seriesId,
      label: last.label,
      instalmentKobo: last.amountKobo,
      instalmentCount: last.instalmentCount,
      onRuns,
      setOff,
      left,
      amountKobo: last.amountKobo * BigInt(left),
    });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

/** The label the database writes on a loan or advance set-off (at most 80 characters). */
export function seriesSetOffLabel(label: string, left: number): string {
  return `Set-off: ${label}, ${left} ${left === 1 ? "instalment left" : "instalments left"}`.slice(
    0,
    80,
  );
}

/** Which agreements may back a set-off of this kind of debt. */
export function agreementFits(kind: SetOffKind, series: boolean): boolean {
  return series ? kind === "loan" || kind === "advance" : kind === "property";
}
