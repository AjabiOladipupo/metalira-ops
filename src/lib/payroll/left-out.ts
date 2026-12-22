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

/** A returned pay cycle nothing has paid yet. */
export const missedCycleSchema = cycle
  .extend({ run_id: z.uuid(), days: count, can_run: z.boolean() })
  .transform((m) => ({
    runId: m.run_id,
    start: m.start,
    end: m.end,
    days: m.days,
    /** A missed-worker run can still pay it; if not, only a one-off payment can. */
    canRun: m.can_run,
  }));

export type MissedCycle = Omit<z.output<typeof missedCycleSchema>, "runId">;

/**
 * `public.payroll_brought_back`: people paid outside Metalira before, with something whoever
 * prepares or approves this run must see.
 */
export const broughtBackSchema = z.array(
  z
    .object({
      worker_id: z.uuid(),
      name: z.string(),
      staff_id: z.string(),
      excluded: z.boolean(),
      since: z.iso.date(),
      reason: z.string(),
      set_at: z.string(),
      set_by: z.string().nullable(),
      since_last: z.boolean(),
      missed: z.array(missedCycleSchema),
      gap: z.array(cycle),
      owed_days: count,
      old_days: count,
      settled: z.array(
        z.object({
          undone: z.boolean(),
          days: count.nullable(),
          start: z.iso.date().nullable(),
          end: z.iso.date().nullable(),
          reason: z.string(),
          set_by: z.string().nullable(),
        }),
      ),
      outside: cycle
        .extend({ reason: z.string(), set_at: z.string(), set_by: z.string().nullable() })
        .nullable(),
    })
    .transform((p) => ({
      workerId: p.worker_id,
      name: p.name,
      staffId: p.staff_id,
      /** This run leaves them out: only what is still open is said. */
      excluded: p.excluded,
      since: p.since,
      reason: p.reason,
      setAt: p.set_at,
      setBy: p.set_by,
      /** The last approved run left them out. */
      sinceLast: p.since_last,
      /** Cycles an approved run left them out of that nothing has paid or settled yet. */
      missed: p.missed,
      /** Cycles paid elsewhere in the middle of this tax year. */
      gap: p.gap,
      owedDays: p.owed_days,
      /** Owed days more than 400 days old, which no run reaches. */
      oldDays: p.old_days,
      /** Recorded as settled outside, or undone, since the last approved run. */
      settled: p.settled.map((s) => ({
        undone: s.undone,
        days: s.days,
        cycle: s.start && s.end ? { start: s.start, end: s.end } : null,
        reason: s.reason,
        setBy: s.set_by,
      })),
      /** A missed-worker or final-pay run: the approved run left them out of this very cycle. */
      outside: p.outside
        ? {
            start: p.outside.start,
            end: p.outside.end,
            reason: p.outside.reason,
            setAt: p.outside.set_at,
            setBy: p.outside.set_by,
          }
        : null,
    })),
);

export type BroughtBackPerson = z.output<typeof broughtBackSchema>[number];

/** Something about them to say on a regular run. */
export function isBack(
  p: Pick<BroughtBackPerson, "sinceLast" | "missed" | "oldDays" | "settled">,
): boolean {
  return p.sinceLast || p.missed.length > 0 || p.oldDays > 0 || p.settled.length > 0;
}

/** "Paid here again", or for someone still left out what is open. */
export function backTitle(p: Pick<BroughtBackPerson, "excluded" | "outside">): string {
  if (p.outside) return "Was paid outside in this cycle";
  return p.excluded ? "Still to settle" : "Paid here again";
}

/** "2 people paid outside before". */
export function broughtBackHeading(n: number): string {
  return `${n} ${n === 1 ? "person" : "people"} paid outside Metalira before`;
}

/** "20 Sep to 19 Oct 2026 and 20 Oct to 19 Nov 2026", the first few by name. */
export function cyclesText(cycles: readonly { start: string; end: string }[], cap = 3): string {
  const shown = cycles.slice(0, cap).map((c) => formatLeaveRange(c.start, c.end));
  return cycles.length > cap
    ? `${shown.join(", ")} and ${cycles.length - cap} more`
    : shown.join(", ");
}

/** What a returned cycle still needs, or nothing. */
export function missedText(missed: readonly MissedCycle[]): string {
  if (missed.length === 0) return "";
  const worked = missed.reduce((n, m) => n + m.days, 0);
  const run = missed.filter((m) => m.canRun);
  const late = missed.filter((m) => !m.canRun);
  const one = missed.length === 1;
  const which = (list: readonly MissedCycle[]) =>
    list.length === missed.length ? (one ? "it" : "them") : cyclesText(list);
  return [
    `An approved run left them out of ${cyclesText(missed)}${worked > 0 ? `, with ${days(worked, "approved")}` : ""}. A regular run never pays ${one ? "that cycle" : "those cycles"}.`,
    run.length > 0 ? `If it's owed here, pay ${which(run)} on a missed-worker run.` : null,
    late.length > 0
      ? `A missed-worker run can't pay ${which(late)} any more: pay ${late.length === 1 ? "it" : "them"} as a one-off payment in a cycle they're paid here in, then mark ${late.length === 1 ? "it" : "them"} settled on their page.`
      : null,
    `If ${one ? "it was" : "they were"} paid outside, mark ${one ? "it" : "them"} settled there.`,
  ]
    .filter((x) => x !== null)
    .join(" ");
}

/** Owed days no run reaches: said until someone settles them. */
export function oldDaysText(n: number): string {
  return n > 0
    ? `${days(n, "owed here")} ${n === 1 ? "is" : "are"} more than 400 days old, which no run pays: pay ${n === 1 ? "it" : "them"} outside, or as a one-off payment in a cycle they're paid here in, then mark ${n === 1 ? "it" : "them"} settled on their page.`
    : "";
}

/** "Marked settled outside: 3 owed days (Paid by cash). Hauwa Bello." */
export function settledText(settled: BroughtBackPerson["settled"]): string {
  return settled
    .map((s) => {
      const what = s.cycle
        ? `the pay cycle ${formatLeaveRange(s.cycle.start, s.cycle.end)}`
        : days(s.days ?? 0, "owed here");
      return `${s.undone ? "No longer marked settled" : "Marked settled outside"}: ${what}, by ${s.setBy ?? "a manager"} (${s.reason}).`;
    })
    .join(" ");
}

/** What someone paid outside before brings: earlier days this run pays, and what is still open. */
export function broughtBackDetail(p: BroughtBackPerson): string {
  return [
    !p.excluded && p.owedDays > 0
      ? `This run pays ${days(p.owedDays, "still owed from earlier pay cycles they were paid here in")}.`
      : "",
    missedText(p.missed),
    oldDaysText(p.oldDays),
    settledText(p.settled),
  ]
    .filter((x) => x !== "")
    .join(" ");
}

/** A missed-worker or final-pay run for a cycle the approved run left them out of. */
export function outsideText(o: {
  start: string;
  end: string;
  reason: string;
  setAt: string;
  setBy: string | null;
}): string {
  return `The approved run for ${formatLeaveRange(o.start, o.end)} left them out as paid outside Metalira: ${o.reason}. Set by ${o.setBy ?? "a manager"} on ${formatDate(o.setAt.slice(0, 10))}. Check they weren't already paid.`;
}

/** Those with something to say, and what: the panel and the previews show the same. */
export function backLines(
  people: readonly BroughtBackPerson[],
): { person: BroughtBackPerson; title: string; why: string; detail: string }[] {
  return people
    .filter((p) => p.outside !== null || isBack(p))
    .map((p) => ({
      person: p,
      title: backTitle(p),
      why: `${p.reason}. ${p.excluded ? "Not paid here from" : "From"} ${formatDate(p.since)}, set by ${p.setBy ?? "a manager"}`,
      detail: p.outside
        ? [outsideText(p.outside), settledText(p.settled)].filter((x) => x !== "").join(" ")
        : broughtBackDetail(p),
    }));
}

/** One preview row a person: from when, why, who said it, and what is left. */
export function broughtBackRows(
  people: readonly BroughtBackPerson[],
  cap = 50,
): { label: string; after: string }[] {
  const back = backLines(people);
  const rows = back.slice(0, cap).map((l) => ({
    label: `${l.title}: ${l.person.name} (${l.person.staffId})`,
    after: `${l.why}${l.detail ? `. ${l.detail}` : ""}`,
  }));
  return back.length > cap
    ? [...rows, { label: "More paid outside before", after: String(back.length - cap) }]
    : rows;
}

/** The sentence a run's preview adds, or nothing when there is nothing to say. */
export function broughtBackSentence(people: readonly BroughtBackPerson[]): string {
  const back = backLines(people);
  if (back.length === 0) return "";
  const missed = back.filter((l) => !l.person.outside && l.person.missed.length > 0).length;
  return ` ${broughtBackHeading(back.length)}: check each one${missed > 0 ? `; ${missed} still ${missed === 1 ? "has" : "have"} a missed cycle to pay or settle` : ""}.`;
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
  const again = backLines(back).map((l) => l.person);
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
