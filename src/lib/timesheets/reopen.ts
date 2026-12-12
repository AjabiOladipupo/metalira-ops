/**
 * Bulk reopen of approved and rejected timesheet days (slice TS.3, owner, 12 Dec 2026; rejected
 * days too, owner, 12 Dec 2026): the skip codes the
 * database gives (public.bulk_reopen_timesheet_lines) in plain words, and the preview's digest:
 * how many days each worker and each site has, most first. Pure and browser-safe.
 */

export type ReopenSkipCode =
  "not_found" | "own" | "not_yours" | "not_decided" | "posted" | "in_run" | "billed" | "changed";

export const REOPEN_SKIP_TEXT: Record<ReopenSkipCode, string> = {
  not_found: "Not in your list any more",
  own: "Your own day",
  not_yours: "Not yours to reopen",
  not_decided: "Not decided yet: only approved or rejected days are reopened",
  posted: "In a posted pay period",
  in_run: "In a payroll run that is in review, approved or released",
  billed: "On an invoice: credit the invoice line first",
  changed: "Changed since the preview: check again",
};

const SKIP_CODES = Object.keys(REOPEN_SKIP_TEXT) as ReopenSkipCode[];

/** The database's code, or "not_found" for anything unknown. */
export function reopenSkipCode(value: unknown): ReopenSkipCode {
  return SKIP_CODES.find((c) => c === value) ?? "not_found";
}

export interface DigestRow {
  label: string;
  days: number;
}

export interface ReopenDigest {
  /** Days approved before the reopen. */
  approved: number;
  /** Days rejected before the reopen. */
  rejected: number;
  byWorker: DigestRow[];
  bySite: DigestRow[];
  /** Days whose Work Unit is cancelled by the reopen. */
  workUnits: number;
  /** Days in a pay period whose payroll run is a draft: recalculate the run after. */
  inDraftRun: number;
}

function rows(names: readonly string[]): DigestRow[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .map(([label, days]) => ({ label, days }))
    .sort((a, b) => b.days - a.days || a.label.localeCompare(b.label));
}

/** The days a reopen goes ahead with, counted by worker and by site. */
export function reopenDigest(
  days: readonly {
    was: "approved" | "rejected";
    workerName: string | null;
    siteName: string | null;
    workUnit: boolean;
    runInDraft: boolean;
  }[],
): ReopenDigest {
  return {
    approved: days.filter((d) => d.was === "approved").length,
    rejected: days.filter((d) => d.was === "rejected").length,
    byWorker: rows(days.map((d) => d.workerName ?? "Unnamed")),
    bySite: rows(days.map((d) => d.siteName ?? "No site")),
    workUnits: days.filter((d) => d.workUnit).length,
    inDraftRun: days.filter((d) => d.runInDraft).length,
  };
}

/** "12 approved, 3 rejected"; only the kinds present ("4 approved"), "" when none. */
export function decidedText(digest: Pick<ReopenDigest, "approved" | "rejected">): string {
  const parts: string[] = [];
  if (digest.approved > 0) parts.push(`${digest.approved.toLocaleString("en-NG")} approved`);
  if (digest.rejected > 0) parts.push(`${digest.rejected.toLocaleString("en-NG")} rejected`);
  return parts.join(", ");
}

/** "3 days" / "1 day". */
export function daysText(n: number): string {
  return `${n.toLocaleString("en-NG")} ${n === 1 ? "day" : "days"}`;
}
