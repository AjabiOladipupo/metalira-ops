/**
 * Who clocks in (slice 12.9, docs/PHASE_12.md 12.9): pure helpers for the settings screen and the
 * person page. The answer for a person on a day is the database's alone
 * (`private.attendance_answers`): their own setting, then staff category, then department (its own,
 * else the nearest above it), then office. These only read one target's versions and word them.
 */

import { plainSay, type Say } from "@/lib/words";

export type AttendanceScope = "worker" | "category" | "department" | "site";
export type AttendanceValue = "on" | "off" | "follow";

export interface AttendanceVersion {
  id: string;
  version: number;
  scope: AttendanceScope;
  /** The person's, department's or office's id, or the category. */
  target: string;
  /** A department's name when it was set (it may be renamed or deleted since). */
  departmentName: string | null;
  attendance: AttendanceValue;
  effectiveFrom: string;
  /** Written beside a group's setting to keep the person who made it as they were. */
  keepsOwn: boolean;
  createdAt: string;
  byName: string | null;
}

/** The version that holds on `day`: the newest one from that day or before. Null: nothing said. */
export function attendanceOn(
  versions: readonly AttendanceVersion[],
  day: string,
): AttendanceVersion | null {
  let best: AttendanceVersion | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= day && (best === null || v.version > best.version)) best = v;
  }
  return best;
}

/** Later changes that still count, soonest first: not overridden by a newer version from sooner. */
export function attendanceAhead(
  versions: readonly AttendanceVersion[],
  today: string,
): AttendanceVersion[] {
  return versions
    .filter(
      (v) =>
        v.effectiveFrom > today &&
        !versions.some((n) => n.version > v.version && n.effectiveFrom <= v.effectiveFrom),
    )
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
}

/**
 * The last day a version held, or null while it still does (or its end is never reached): the day
 * before the first newer version starts. "Never" when a newer one started the same day or sooner.
 */
export function attendanceEnd(
  versions: readonly AttendanceVersion[],
  version: AttendanceVersion,
  addDays: (day: string, n: number) => string,
): { to: string | null; never: boolean } {
  let next: string | null = null;
  for (const v of versions) {
    if (v.version <= version.version) continue;
    if (v.effectiveFrom <= version.effectiveFrom) return { to: null, never: true };
    if (next === null || v.effectiveFrom < next) next = v.effectiveFrom;
  }
  return { to: next === null ? null : addDays(next, -1), never: false };
}

export const ATTENDANCE_LABELS: Record<AttendanceValue, string> = {
  on: "Clocks in",
  off: "Doesn't clock in",
  follow: "No setting of its own",
};

/** What the setting is about, in a sentence ("their department, Operations"). */
export function attendanceSourceText(
  source: string | null,
  name: string | null,
  say: Say = plainSay,
): string {
  switch (source) {
    case "worker":
      return "their own setting";
    case "category":
      return name ? say`their {staff|adj} category, ${name}` : say("their {staff|adj} category");
    case "department":
      return name ? `their department, ${name}` : "their department";
    case "site":
      return name ? say`their {office}, ${name}` : say("their {office}");
    default:
      return "everyone clocks in unless a setting says otherwise";
  }
}
