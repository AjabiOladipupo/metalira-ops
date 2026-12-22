/**
 * How working days count for pay at one of the company's own premises (slice 12.7). Pure and
 * isomorphic: the words, and which dated version holds a day.
 */

import { addDays } from "@/lib/dates";

export type OfficeFollows = "usual" | "rota";

export const OFFICE_FOLLOWS_LABEL: Record<OfficeFollows, string> = {
  usual: "Usual days",
  rota: "The rota",
};

export interface OfficePayVersion {
  id: string;
  siteId: string;
  version: number;
  follows: OfficeFollows;
  effectiveFrom: string;
  createdAt: string;
  byName: string | null;
}

/** A place whose rota decides working days, as a pay run lists it. */
export interface RotaOffice {
  siteId: string;
  name: string;
  since: string;
  /** The last day it holds, when it changes inside the run's cycle. */
  until: string | null;
  byName: string | null;
}

/** Someone on their usual days for one pay cycle, although their place follows the rota. */
export interface RotaPayException {
  workerId: string;
  name: string;
  reason: string;
  byName: string | null;
  at: string;
  /** Put back on the rota: the row says so, and nothing more is needed. */
  putBack: boolean;
}

/** The warnings "Use usual days" for the cycle can put right. */
const ROTA_ANOMALY_CODES: readonly string[] = ["rota_ends_early", "rota_days_unrostered"];

/** Why a submitted run went back: the rota, or where someone is based, changed under it. */
export function rotaChangedText(
  changes: readonly { name: string; place: string }[],
): string | null {
  if (changes.length === 0) return null;
  const shown = changes.slice(0, 3).map((c) => `${c.name} (${c.place})`);
  const more = changes.length - shown.length;
  const last = more > 0 ? `${more} more` : shown.pop()!;
  const who = shown.length > 0 ? `${shown.join(", ")} and ${last}` : last;
  return `The rota, or where someone is based, has changed since this run was worked out: ${who}. Return it to HR to recalculate.`;
}

export function usualDaysCanFix(code: string, detail: Record<string, unknown>): boolean {
  return (
    ROTA_ANOMALY_CODES.includes(code) || (code === "leave_no_shift" && detail.on_a_rota === true)
  );
}

/** Someone who can approve payroll and changed shifts at a place on the rota this cycle. */
export interface RotaEditor {
  place: string;
  name: string | null;
  you: boolean;
}

/** "You changed shifts at Ikeja shop in this cycle, and the rota decides pay there." */
export function rotaEditorText(e: RotaEditor): string {
  const who = e.you ? "You" : (e.name ?? "Another approver");
  return `${who} changed shifts at ${e.place} in this cycle, and the rota decides pay there.`;
}

/** One place's version in force on a day: the newest that starts on or before it. */
export function officeRuleOn(
  versions: readonly OfficePayVersion[],
  date: string,
): OfficePayVersion | null {
  let held: OfficePayVersion | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= date && (held === null || v.version > held.version)) held = v;
  }
  return held;
}

/** The next change after a day, or null: the version that takes over first. */
export function nextOfficeRule(
  versions: readonly OfficePayVersion[],
  date: string,
): OfficePayVersion | null {
  const now = officeRuleOn(versions, date)?.follows ?? "usual";
  const starts = [...new Set(versions.map((v) => v.effectiveFrom))].filter((d) => d > date).sort();
  for (const start of starts) {
    const held = officeRuleOn(versions, start);
    if (held && held.follows !== now) return { ...held, effectiveFrom: start };
  }
  return null;
}

/** Every place on the rota on any day of a period, once for each stretch of days. */
export function rotaSpans(
  versions: readonly OfficePayVersion[],
  period: { start: string; end: string },
): Omit<RotaOffice, "name">[] {
  const out: Omit<RotaOffice, "name">[] = [];
  for (const siteId of [...new Set(versions.map((v) => v.siteId))]) {
    const own = versions.filter((v) => v.siteId === siteId);
    const days = [
      period.start,
      ...own
        .map((v) => v.effectiveFrom)
        .filter((d) => d > period.start && d <= period.end)
        .sort(),
    ];
    let open: Omit<RotaOffice, "name"> | null = null;
    for (const day of days) {
      const held = officeRuleOn(own, day);
      if (held?.follows === "rota") {
        if (!open) {
          open = { siteId, since: held.effectiveFrom, until: null, byName: held.byName };
          out.push(open);
        }
      } else if (open) {
        open.until = addDays(day, -1);
        open = null;
      }
    }
  }
  return out;
}
