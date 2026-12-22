import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";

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
const cyclesOf = (n: number) => `${n} ${n === 1 ? "pay cycle" : "pay cycles"}`;

/** "2 people not paid here". */
export function leftOutHeading(n: number): string {
  return `${n} ${n === 1 ? "person" : "people"} not paid here`;
}

/**
 * What a person has in the cycle, which the company settles outside Metalira: "3 days approved,
 * 1 day of approved leave". Empty when there is nothing.
 */
export function leftOutDaysText(c: Omit<LeftOutCounts, "earlierDays">): string {
  return [
    c.approvedDays > 0 ? days(c.approvedDays, "approved") : null,
    c.openDays > 0 ? days(c.openDays, "still open") : null,
    c.leaveDays > 0 ? days(c.leaveDays, "of approved leave") : null,
  ]
    .filter((x) => x !== null)
    .join(", ");
}

/**
 * Days from cycles they were paid here in: owed here, never outside, and paid on the first run
 * they're on again. Empty when there are none.
 */
export function owedHereText(earlierDays: number): string {
  return earlierDays > 0
    ? `${days(earlierDays, "from earlier pay cycles")} ${earlierDays === 1 ? "is" : "are"} still owed here: paid on the first run after they're paid here again. Don't pay ${earlierDays === 1 ? "it" : "them"} outside.`
    : "";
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
    const has = leftOutDaysText(p);
    const owed = owedHereText(p.earlierDays);
    return {
      label: `Not paid here: ${p.name} (${p.staffId})`,
      after: `${p.reason}. From ${formatDate(p.since)}${has ? `. ${has}` : ""}${owed ? `. ${owed}` : ""}`,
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

const cycle = z.object({ start: z.iso.date(), end: z.iso.date() });

/** `public.payroll_brought_back`: people paid outside Metalira before, whom this run pays. */
export const broughtBackSchema = z.array(
  z
    .object({
      worker_id: z.uuid(),
      name: z.string(),
      staff_id: z.string(),
      since: z.iso.date(),
      reason: z.string(),
      set_at: z.string(),
      set_by: z.string().nullable(),
      since_last: z.boolean(),
      missed: z.array(cycle.extend({ days: count })),
      gap: z.array(cycle),
      owed_days: count,
    })
    .transform((p) => ({
      workerId: p.worker_id,
      name: p.name,
      staffId: p.staff_id,
      since: p.since,
      reason: p.reason,
      setAt: p.set_at,
      setBy: p.set_by,
      /** The last approved run left them out. */
      sinceLast: p.since_last,
      /** Cycles an approved run left them out of that only a missed-worker run pays now. */
      missed: p.missed,
      /** Cycles paid elsewhere in the middle of this tax year. */
      gap: p.gap,
      owedDays: p.owed_days,
    })),
);

export type BroughtBackPerson = z.output<typeof broughtBackSchema>[number];

/** Back since the last approved run, or with a returned cycle nothing has paid yet. */
export function isBack(p: Pick<BroughtBackPerson, "sinceLast" | "missed">): boolean {
  return p.sinceLast || p.missed.length > 0;
}

/** "2 people paid here again". */
export function broughtBackHeading(n: number): string {
  return `${n} ${n === 1 ? "person" : "people"} paid here again`;
}

/** "20 Sep to 19 Oct 2026 and 20 Oct to 19 Nov 2026", the first few by name. */
export function cyclesText(cycles: readonly { start: string; end: string }[], cap = 3): string {
  const shown = cycles.slice(0, cap).map((c) => formatLeaveRange(c.start, c.end));
  return cycles.length > cap
    ? `${shown.join(", ")} and ${cycles.length - cap} more`
    : shown.join(", ");
}

/** The missed-worker run a returned cycle still needs, or nothing. */
export function missedText(missed: BroughtBackPerson["missed"]): string {
  if (missed.length === 0) return "";
  const worked = missed.reduce((n, m) => n + m.days, 0);
  return `An approved run left them out of ${cyclesText(missed)}${worked > 0 ? `, with ${days(worked, "approved")}` : ""}. This run doesn't pay ${missed.length === 1 ? "that cycle" : "those cycles"}: only a missed-worker run does. Pay it there only if it wasn't paid outside.`;
}

/** What someone back on the run brings: earlier days it pays, and cycles it doesn't. */
export function broughtBackDetail(p: BroughtBackPerson): string {
  return [
    p.owedDays > 0
      ? `This run pays ${days(p.owedDays, "still owed from earlier pay cycles they were paid here in")}.`
      : null,
    missedText(p.missed) || null,
  ]
    .filter((x) => x !== null)
    .join(" ");
}

/** One preview row a person paid here again: from when, why, who said it, and what is left. */
export function broughtBackRows(
  people: readonly BroughtBackPerson[],
  cap = 50,
): { label: string; after: string }[] {
  const back = people.filter(isBack);
  const rows = back.slice(0, cap).map((p) => {
    const detail = broughtBackDetail(p);
    return {
      label: `Paid here again: ${p.name} (${p.staffId})`,
      after: `${p.reason}. From ${formatDate(p.since)}, set by ${p.setBy ?? "a manager"}${detail ? `. ${detail}` : ""}`,
    };
  });
  return back.length > cap
    ? [...rows, { label: "More paid here again", after: String(back.length - cap) }]
    : rows;
}

/** The sentence a run's preview adds, or nothing when nobody is back. */
export function broughtBackSentence(people: readonly BroughtBackPerson[]): string {
  const back = people.filter(isBack);
  if (back.length === 0) return "";
  const missed = back.filter((p) => p.missed.length > 0).length;
  return ` ${broughtBackHeading(back.length)} after being paid outside Metalira${missed > 0 ? `; ${missed} still ${missed === 1 ? "has" : "have"} a missed cycle to pay` : ""}.`;
}

/** A Lira card shows a value of at most 200 characters. */
const CARD_VALUE = 180;

function cardList(items: readonly string[]): string {
  let text = "";
  for (const [i, item] of items.entries()) {
    const next = text === "" ? item : `${text}, ${item}`;
    const rest = items.length - i - 1;
    if (next.length > CARD_VALUE - (rest > 0 ? 12 : 0)) {
      const left = items.length - i;
      return text === "" ? `${left} people` : `${text} and ${left} more`;
    }
    text = next;
  }
  return text;
}

/**
 * The same two lists on a Lira card, one row each: names and day counts, as many as fit and how
 * many more, never the reasons. The run page lists everyone.
 */
export function runPeopleCardRows(
  leftOut: readonly LeftOutPerson[],
  back: readonly BroughtBackPerson[],
): { label: string; after: string }[] {
  const again = back.filter(isBack);
  return [
    ...(leftOut.length > 0
      ? [
          {
            label: `${leftOutHeading(leftOut.length)} (reasons on the run page)`,
            after: cardList(
              leftOut.map((p) => {
                const n = p.approvedDays + p.leaveDays + p.earlierDays;
                return n > 0 ? `${p.name} (${n} ${n === 1 ? "day" : "days"})` : p.name;
              }),
            ),
          },
        ]
      : []),
    ...(again.length > 0
      ? [
          {
            label: `${broughtBackHeading(again.length)} (reasons on the run page)`,
            after: cardList(
              again.map((p) =>
                p.missed.length > 0 ? `${p.name} (${cyclesOf(p.missed.length)} missed)` : p.name,
              ),
            ),
          },
        ]
      : []),
  ];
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
