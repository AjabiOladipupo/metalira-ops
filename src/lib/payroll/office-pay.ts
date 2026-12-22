/**
 * How working days count for pay at one of the company's own premises (slice 12.7). Pure and
 * isomorphic: the words, and which dated version holds a day.
 */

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
  byName: string | null;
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
