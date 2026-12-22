import { z } from "zod";

import { formatDate } from "@/lib/dates";

/**
 * People not paid through payroll (slice 12.4, docs/PHASE_12.md): who a pay run leaves out because
 * the company pays them outside Metalira, as `public.payroll_left_out` returns them, and the words
 * the run page, the previews and the person page use. Pure. Names, reasons and day counts, never pay.
 */

const count = z.number().int().min(0);

export const leftOutSchema = z.array(
  z
    .object({
      worker_id: z.uuid(),
      name: z.string(),
      staff_id: z.string(),
      since: z.iso.date(),
      reason: z.string(),
      set_at: z.string(),
      approved_days: count,
      open_days: count,
      leave_days: count,
      earlier_days: count,
    })
    .transform((p) => ({
      workerId: p.worker_id,
      name: p.name,
      staffId: p.staff_id,
      since: p.since,
      reason: p.reason,
      setAt: p.set_at,
      approvedDays: p.approved_days,
      openDays: p.open_days,
      leaveDays: p.leave_days,
      earlierDays: p.earlier_days,
    })),
);

export type LeftOutPerson = z.output<typeof leftOutSchema>[number];

export type LeftOutCounts = Pick<
  LeftOutPerson,
  "approvedDays" | "openDays" | "leaveDays" | "earlierDays"
>;

const days = (n: number, what: string) => `${n} ${n === 1 ? "day" : "days"} ${what}`;

/** "2 people not paid here". */
export function leftOutHeading(n: number): string {
  return `${n} ${n === 1 ? "person" : "people"} not paid here`;
}

/**
 * What a person has that this run won't pay: "3 days approved, 1 day of approved leave". Empty when
 * there is nothing to settle outside.
 */
export function leftOutDaysText(c: LeftOutCounts): string {
  return [
    c.approvedDays > 0 ? days(c.approvedDays, "approved") : null,
    c.openDays > 0 ? days(c.openDays, "still open") : null,
    c.leaveDays > 0 ? days(c.leaveDays, "of approved leave") : null,
    c.earlierDays > 0 ? days(c.earlierDays, "still owed from earlier pay cycles") : null,
  ]
    .filter((x) => x !== null)
    .join(", ");
}

/** Approved days or leave, or earlier days still owed: shown as a warning, never hidden. */
export function leftOutNeedsWarning(c: LeftOutCounts): boolean {
  return c.approvedDays + c.leaveDays + c.earlierDays > 0;
}

/** One preview row a person, so whoever submits or approves sees each name and why. */
export function leftOutRows(
  people: readonly LeftOutPerson[],
  cap = 50,
): { label: string; after: string }[] {
  const rows = people.slice(0, cap).map((p) => {
    const owed = leftOutDaysText(p);
    return {
      label: `Not paid here: ${p.name} (${p.staffId})`,
      after: `${p.reason}. From ${formatDate(p.since)}${owed ? `. ${owed}` : ""}`,
    };
  });
  return people.length > cap
    ? [...rows, { label: "More not paid here", after: String(people.length - cap) }]
    : rows;
}

/** The sentence a run's preview adds, or nothing when nobody is left out. */
export function leftOutSentence(people: readonly LeftOutPerson[]): string {
  return people.length === 0
    ? ""
    : ` ${leftOutHeading(people.length)}: the company pays them outside Metalira.`;
}

/** One stored version of a person's "Not paid through Metalira". */
export interface ExclusionVersion {
  workerId: string;
  version: number;
  excluded: boolean;
  effectiveFrom: string;
}

/**
 * The version in force for the pay cycle starting `cycleStart`: the newest one from that day or
 * before (the database's `private.pay_excluded`). Null when nothing was ever said for that cycle.
 */
export function exclusionOn<T extends ExclusionVersion>(
  versions: readonly T[],
  cycleStart: string,
): T | null {
  return versions.reduce<T | null>(
    (best, v) =>
      v.effectiveFrom <= cycleStart && (best === null || v.version > best.version) ? v : best,
    null,
  );
}

/** Who is paid outside Metalira in the pay cycle starting `cycleStart`. */
export function excludedWorkerIds(
  versions: readonly ExclusionVersion[],
  cycleStart: string,
): Set<string> {
  const byWorker = new Map<string, ExclusionVersion[]>();
  for (const v of versions) byWorker.set(v.workerId, [...(byWorker.get(v.workerId) ?? []), v]);
  const out = new Set<string>();
  for (const [workerId, list] of byWorker) {
    if (exclusionOn(list, cycleStart)?.excluded) out.add(workerId);
  }
  return out;
}
