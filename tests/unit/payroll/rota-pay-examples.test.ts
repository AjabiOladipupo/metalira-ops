/**
 * docs/examples/rota-pay-examples.md, the examples the owner checks before slice 12.7 merges.
 * Every figure in it comes out of the payroll engine here: the document must equal this text
 * exactly, so no number in it can drift from what a pay run would pay. After a deliberate change:
 * `WRITE_EXAMPLES=1 node_modules/.bin/vitest run tests/unit/payroll/rota-pay-examples.test.ts`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { formatNaira } from "@/lib/money";
import type { EarningCode } from "@/lib/payroll/earning-lines";

import { CASES, monFri, naira, pay, POLICY, tueSat, type Case } from "./rota-pay-cases";

const FILE = path.join(process.cwd(), "docs/examples/rota-pay-examples.md");

/** ₦200,000 without the kobo when there are none. */
const money = (kobo: bigint) => formatNaira(kobo).replace(/\.00$/, "");

const both = (c: Case) => ({ today: pay(c, "usual"), rota: pay(c, "rota") });
type Pay = ReturnType<typeof pay>;
const of = (r: Pay, code: EarningCode) =>
  r.lines.filter((l) => l.code === code).reduce((n, l) => n + l.amountKobo, 0n);
const offDays = (r: Pay) =>
  r.lines.filter((l) => l.code === "off_day").flatMap((l) => l.sources).length;

/** The same people when nobody has planned the next cycle yet. */
const notPlanned = (c: Case) => both({ ...c, next: undefined });
const UNPLANNED = {
  joiner: notPlanned(CASES.joiner),
  unpaidLeave: notPlanned(CASES.unpaidLeave),
};

const R = Object.fromEntries(Object.entries(CASES).map(([k, c]) => [k, both(c)])) as Record<
  keyof typeof CASES,
  { today: Pay; rota: Pay }
>;

function table(...rows: { who?: string; r: { today: Pay; rota: Pay } }[]): string {
  const named = rows.some((x) => x.who);
  const diff = (d: bigint) =>
    d === 0n ? "No change" : `${money(d < 0n ? -d : d)} ${d < 0n ? "less" : "more"}`;
  return [
    `|${named ? " |" : ""} Today | With the rota | Difference |`,
    `|${named ? "---|" : ""}---|---|---|`,
    ...rows.map(
      ({ who, r }) =>
        `|${named ? ` ${who} |` : ""} ${money(r.today.gross)} | ${money(r.rota.gross)} | ${diff(r.rota.gross - r.today.gross)} |`,
    ),
  ].join("\n");
}

const salary = money(naira(200_000));
const offDay = money(of(R.sixth.today, "off_day"));

function document(): string {
  return `# Rota pay examples

Checked by the owner on 22 December 2026, for slice 12.7 ("The rota" on one of your own premises). The
names are made up. Every figure below is worked out by the real payroll engine, and a test fails if
any of them stops being true.

**Answered (owner, 22 Dec 2026):** "Go with recommended rota".

## How to read them

- The pay cycle is 20 September to 19 October 2026. It has ${monFri.length} Mondays to Fridays.
- The place opens on Saturdays, so most people here work Tuesday to Saturday: ${tueSat.length} days in this cycle.
- Everyone's usual days are Monday to Friday, and a day is 8 hours.
- The monthly salary is ${salary}, before tax and pension. An extra day pays ${offDay} (a ${POLICY.hourlyRateDivisorDays}th of the
  salary, the company's own rule).
- **Today** means "Usual days", as every company is paid now. **With the rota** means the place is set
  to "The rota". Nothing changes for anyone until you switch a place on.
- Unless it says otherwise, the rota for the **next** pay cycle is already planned. It matters: after
  someone's last planned shift, their usual days count again (examples 6, 7 and 12).
- Example 5 has a public holiday on 1 October. In every other example, 1 October is an ordinary day.
- Amounts are gross pay. Tax and pension are then worked out on them the usual way.

**The main effect:** today a Saturday on the rota is still paid as an extra day. With the rota it is
a normal working day, already in the salary. So people who work weekends as part of their normal
week are paid **less** than today. Tell them before you switch a place on, and check what their
contracts say about weekend work.

## 1. A normal month

Amina is paid ${salary} a month. Her rota is Tuesday to Saturday and she works all ${CASES.normal.worked.length} shifts.

${table({ r: R.normal })}

**Why:** today her ${offDays(R.normal.today)} Saturdays are paid as extra days (${offDays(R.normal.today)} × ${offDay}). With the rota they are her normal
days, inside the ${POLICY.workDaysPerWeek} days a week the company works. Overtime doesn't change: 2 hours past the end of a shift adds ${money(of(R.overtime.today, "overtime"))} today and ${money(of(R.overtime.rota, "overtime"))} with
the rota.

**If you expect Saturdays to stop being extra for everyone, note this.** Zainab's shop runs Monday to
Saturday and she works all ${CASES.monSat.worked.length} shifts, 6 days every week.

${table({ r: R.monSat })}

Her Saturday is a 6th day, over the company's ${POLICY.workDaysPerWeek} days a week, so it is paid as extra either way: ${offDays(R.monSat.rota)} × ${offDay}.
That is the rule for client-site staff too. It changes only if you change how many days a week the
company works.

## 2. A missed shift

Bello has the same salary and rota. He misses his shift on Saturday 10 October, with no leave.

${table({ r: R.missed })}

**Why:** today he only loses the extra pay for that Saturday. With the rota his salary is paid in full
and the run lists the missed shift for you to look at. Nothing is taken off by itself: a deduction
for a missed shift stays a decision a person makes.

## 3. A weekend shift on top of a full week

Chika's rota is Monday to Friday. In one week she is also put on Saturday 10 October, a 6th shift.

${table({ r: R.sixth })}

**Why:** she passes the company's ${POLICY.workDaysPerWeek} days that week, so the 6th day is extra either way.

## 4. An extra day that isn't on the rota

Dauda's rota is Tuesday to Saturday. He also comes in on Monday 5 October, his day off.

${table({ r: R.extra })}

**Why:** today Monday is a usual day, so it pays nothing extra, while his ${offDays(R.extra.today)} Saturdays do. With the rota
it is the other way round: Monday pays ${money(of(R.extra.rota, "off_day"))} and the Saturdays are normal days. The run
lists that Monday so you can check it was agreed.

## 5. A public holiday

Only in this example, 1 October is a public holiday. In every other example it is an ordinary day.
It is a Thursday. Esther (Tuesday to Saturday) works it. Femi has the same rota and stays home.

${table({ who: "Esther, works it", r: R.holiday }, { who: "Femi, stays home", r: R.holidayOff })}

**Why:** the holiday itself is the same either way: working it adds ${money(of(R.holiday.rota, "public_holiday"))} (${money(of(R.holiday.today, "public_holiday"))} today), and
staying home costs nothing. The difference is only the ${offDays(R.holiday.today)} Saturdays.

## 6. Leave on a Friday and Saturday

Grace and Hassan both work Tuesday to Saturday and take 9 and 10 October off. Grace's leave is paid,
Hassan's is unpaid.

${table({ who: "Grace, paid leave", r: R.paidLeave }, { who: "Hassan, unpaid leave", r: R.unpaidLeave })}

**Why:** paid leave costs nothing. For unpaid leave, today only the Friday counts: ${money(-of(R.unpaidLeave.today, "leave_deduction"))} off (1 of
${R.unpaidLeave.today.days.rostered} days), and ${offDays(R.unpaidLeave.today)} Saturdays are still paid extra. With the rota both days count: ${money(-of(R.unpaidLeave.rota, "leave_deduction"))} off (2 of
${R.unpaidLeave.rota.days.rostered} days).

If the next cycle's rota isn't planned yet, Hassan is paid ${money(UNPLANNED.unpaidLeave.rota.gross)}: his last shift is 17 October, so
Monday 19 October counts as a usual day and the 2 days are out of ${UNPLANNED.unpaidLeave.rota.days.rostered}.

**If the leave was approved first.** The rota refuses a shift on a day someone is on leave. So when leave
is approved before the rota is planned, those days have no shift. The app looks at the person's own weeks
around the leave. When every week is the same, it counts the days they would have worked:

${table(
  { who: "Grace, paid leave", r: R.paidFirst },
  { who: "On half pay", r: R.halfFirst },
  { who: "Hassan, unpaid leave", r: R.unpaidFirst },
  { who: "Paid leave for the whole cycle", r: R.allPaidFirst },
  { who: "Unpaid leave for the whole cycle", r: R.allUnpaidFirst },
  { who: "Ifeoma (example 7), paid leave 14 to 18 October", r: R.joinerFirst },
  { who: "Jide (example 8), paid leave 25 to 27 September", r: R.leaverFirst },
)}

So the order of planning doesn't change the pay: with the rota, Grace and Hassan get what the first table says,
and Ifeoma and Jide get what they would get for working those days.

**When the rota changes from week to week, the app doesn't guess.** Yusuf works 4 days on and 4 days off, all
cycle, and takes unpaid leave from 6 to 13 October. His rota has 4 working days in it, 6 to 9 October.

${table(
  { who: "Rota planned first", r: R.fourPlanned },
  { who: "Leave first, nobody answers", r: R.fourUnclear },
  { who: "Leave first, HR answers", r: R.fourAnswered },
)}

If nobody answers, those days count as days off and nothing is taken for the leave. The run shows a warning
with the dates, and someone must deal with it before the run can go for approval. HR opens **Leave days with no
shift** on the run and says that 6 to 9 October were working days. Then ${CASES.fourAnswered.answered.working.length} of ${R.fourAnswered.rota.days.rostered} days are taken off. Whoever answers
can't approve that run. If nobody knows, HR can choose **Use usual days** for him instead, and he is paid
what the Today column says. When the rota was planned first the pay is already right, but the run still asks about 10
to 13 October: it can't tell a day off at the end of a leave from a day nobody planned.

## 7. Someone who joins

Ifeoma starts on Monday 5 October. Her rota is Wednesday to Sunday and she works ${CASES.joiner.worked.length} shifts.

${table({ who: "Next cycle's rota planned", r: R.joiner }, { who: "Not planned yet", r: UNPLANNED.joiner })}

**Why:** today she gets 11 of ${R.joiner.today.days.rostered} usual days (${money(R.joiner.today.gross - of(R.joiner.today, "off_day"))}) and ${offDays(R.joiner.today)} weekend days as extra. With the rota
she gets ${CASES.joiner.worked.length} of ${R.joiner.rota.days.rostered} rota days. If the next cycle isn't planned, her last shift is Sunday 18
October, so Monday the 19th counts as a usual day too: 11 of ${UNPLANNED.joiner.rota.days.rostered}. **So plan the next cycle before you
submit this one.** Days before she started count as if she had worked the same weekly
pattern.

When the rota changes from week to week, every weekday the person was ever on in this pay cycle
counts for the days before they started, so their share comes out lower. Tunde also starts on 5 October, on 4 days on and 4 days
off. He works ${CASES.joinerFour.worked.length} shifts: 6 to 9 and 14 to 17 October.

${table({ r: R.joinerFour })}

He gets ${CASES.joinerFour.worked.length} of ${R.joinerFour.rota.days.rostered} days. This is the rule client-site staff already have.

## 8. Someone who leaves

Jide's last day is Sunday 4 October. His rota is Wednesday to Sunday and he works ${CASES.leaver.worked.length} shifts.

${table({ r: R.leaver })}

**Why:** today he gets 10 of ${R.leaver.today.days.rostered} usual days (${money(R.leaver.today.gross - of(R.leaver.today, "off_day"))}) and ${offDays(R.leaver.today)} weekend days as extra. With the rota he
gets ${CASES.leaver.worked.length} of ${R.leaver.rota.days.rostered} rota days. Days after he leaves count as if he had kept the same weekly pattern.

## 9. Daily and hourly staff

Kunle is paid ${money(CASES.daily.payRate.dailyRate)} a day. Lami is paid ${money(CASES.hourly.payRate.hourlyRate)} an hour. Both work Tuesday to Saturday, ${CASES.daily.worked.length} days of 8
hours.

${table({ who: "Kunle, daily", r: R.daily }, { who: "Lami, hourly", r: R.hourly })}

**Why:** they are paid for the days or hours they work, whatever the rota says.

## 10. Switched on in the middle of a cycle

On 5 October HR sets the place to "The rota". A change always starts on the first day of a pay cycle,
so HR chooses one of two:

| From | Amina (example 1) is paid this cycle |
|---|---|
| 20 September, this cycle | ${money(R.normal.rota.gross)} |
| 20 October, the next one | ${money(R.normal.today.gross)}, then the rota decides from 20 October |

**Why:** a cycle is never half one way and half the other. A cycle whose run is already submitted,
approved or paid can't be chosen, so pay that has gone out never changes.

## 11. Two places

Musa works Monday to Friday at the Yaba office, which stays on "Usual days". On Monday 5 October he
moves to the Ikeja shop, which is on "The rota", and works Tuesday to Saturday there.

${table({ r: R.moved })}

**Why:** each place keeps its own setting, day by day. His days at Yaba count on the usual days. From 5
October the ${offDays(R.moved.today)} Saturdays at Ikeja are normal days, not extra. "Today" is both places on the usual days.

## 12. A rota with gaps: please look closely

A place on "The rota" needs everyone's shifts planned for the whole cycle. Four people show what
happens when they aren't:

- Ngozi works Monday to Friday and is never put on the rota.
- Obinna works Tuesday to Saturday, but his shifts are only planned up to 3 October.
- Rukayat works Monday to Friday this cycle, but her first shift on the rota is 20 October, next cycle.
- Peace works Monday to Friday, isn't on the rota, and is given one Saturday shift, on 17 October.
  Nothing is planned for her after it.

${table({ who: "Ngozi, never on the rota", r: R.neverOn }, { who: "Obinna, the rota stops", r: R.stops }, { who: "Rukayat, starts next cycle", r: R.startsNext }, { who: "Peace, one shift only", r: R.oneShift })}

**Why:**
- Ngozi stays on her usual days, because no rota says otherwise.
- After 3 October Obinna goes back to his usual days, so his last ${offDays(R.stops.rota)} Saturdays are extra. The run warns
  that his rota stops early.
- Rukayat has no shift in this cycle at all, so her usual days count. The run says so, and someone
  confirms it.
- **Peace is paid too much.** Up to 17 October the rota says her only working day is that Saturday, so
  her other ${offDays(R.oneShift.rota)} days count as days off she came in on, at ${offDay} each. That is ${money(R.oneShift.rota.gross - R.oneShift.today.gross)} more than today.
  The run shows two warnings: the days worked without a shift, with their dates, and that her rota
  stops early. Someone must confirm both before the run can go for approval.

**How HR puts Peace right.** A shift can't be added to a day that has passed. So on the pay run HR
chooses **Use usual days** for her, for this cycle only, with a reason. She is then paid ${money(R.oneShift.today.gross)}: her
salary and the one Saturday. Whoever approves the run sees who did it and why, and the person who did
it can't approve that run or do it for themselves.

**Decided (owner, 22 Dec 2026: "Go with recommended rota"):** choice A, as built. The run warns, and someone
confirms it. The other two choices are kept here for the record.

| Choice | Peace is paid | What it means |
|---|---|---|
| A. As built: warn, and let someone confirm it | ${money(R.oneShift.rota.gross)} if they confirm it, ${money(R.oneShift.today.gross)} if HR uses her usual days | One person's gap never holds up everyone's pay, but it relies on someone reading the warning |
| B. Stop the run until HR uses her usual days | ${money(R.oneShift.today.gross)} | Safest for one person, but someone who really did come in on many days off also stops the run |
| C. Days worked without a shift never pay extra | ${money(R.oneShift.rota.gross - of(R.oneShift.rota, "off_day"))} | No surprise extra pay, but Dauda's Monday (example 4) would pay nothing extra either |

## What is not settled

Ask an adviser before a real company switches a place on: rest days and limits on long or night
shifts; whether a 6th shift in a week should be extra for people on 12-hour rotas; and whether 8 hours
is the right extra day for someone on 12-hour shifts. The deduction for unapproved days off on a
rotation stays off at your own premises.
`;
}

describe("docs/examples/rota-pay-examples.md", () => {
  it("is exactly what the payroll engine works out", () => {
    const text = document();
    if (process.env.WRITE_EXAMPLES === "1") writeFileSync(FILE, text);
    expect(readFileSync(FILE, "utf8")).toBe(text);
  });

  it("pins the figures themselves, so an engine change can't move both sides", () => {
    const pairs = Object.fromEntries(
      Object.entries(R).map(([k, r]) => [
        k,
        [formatNaira(r.today.gross), formatNaira(r.rota.gross)],
      ]),
    );
    expect(formatNaira(UNPLANNED.joiner.rota.gross)).toBe("₦100,000.00");
    expect(formatNaira(UNPLANNED.unpaidLeave.rota.gross)).toBe("₦180,952.38");
    expect(pairs).toMatchInlineSnapshot(`
      {
        "allPaidFirst": [
          "₦200,000.00",
          "₦200,000.00",
        ],
        "allUnpaidFirst": [
          "₦0.00",
          "₦0.00",
        ],
        "daily": [
          "₦160,000.00",
          "₦160,000.00",
        ],
        "extra": [
          "₦240,000.00",
          "₦210,000.00",
        ],
        "fourAnswered": [
          "₦162,857.14",
          "₦150,000.00",
        ],
        "fourPlanned": [
          "₦162,857.14",
          "₦150,000.00",
        ],
        "fourUnclear": [
          "₦162,857.14",
          "₦200,000.00",
        ],
        "halfFirst": [
          "₦225,238.10",
          "₦190,000.00",
        ],
        "holiday": [
          "₦250,000.00",
          "₦210,000.00",
        ],
        "holidayOff": [
          "₦240,000.00",
          "₦200,000.00",
        ],
        "hourly": [
          "₦160,000.00",
          "₦160,000.00",
        ],
        "joiner": [
          "₦144,761.90",
          "₦95,238.10",
        ],
        "joinerFirst": [
          "₦124,761.90",
          "₦95,238.10",
        ],
        "joinerFour": [
          "₦114,761.90",
          "₦88,888.89",
        ],
        "leaver": [
          "₦145,238.10",
          "₦104,761.90",
        ],
        "leaverFirst": [
          "₦125,238.10",
          "₦104,761.90",
        ],
        "missed": [
          "₦230,000.00",
          "₦200,000.00",
        ],
        "monSat": [
          "₦240,000.00",
          "₦240,000.00",
        ],
        "moved": [
          "₦220,000.00",
          "₦200,000.00",
        ],
        "neverOn": [
          "₦200,000.00",
          "₦200,000.00",
        ],
        "normal": [
          "₦240,000.00",
          "₦200,000.00",
        ],
        "oneShift": [
          "₦210,000.00",
          "₦400,000.00",
        ],
        "overtime": [
          "₦242,500.00",
          "₦202,500.00",
        ],
        "paidFirst": [
          "₦230,000.00",
          "₦200,000.00",
        ],
        "paidLeave": [
          "₦230,000.00",
          "₦200,000.00",
        ],
        "sixth": [
          "₦210,000.00",
          "₦210,000.00",
        ],
        "startsNext": [
          "₦200,000.00",
          "₦200,000.00",
        ],
        "stops": [
          "₦240,000.00",
          "₦220,000.00",
        ],
        "unpaidFirst": [
          "₦220,476.19",
          "₦180,000.00",
        ],
        "unpaidLeave": [
          "₦220,476.19",
          "₦180,000.00",
        ],
      }
    `);
  });

  it("pays the same whichever was done first, the leave or the rota", () => {
    expect(R.paidFirst.rota.gross).toBe(R.paidLeave.rota.gross);
    expect(R.unpaidFirst.rota.gross).toBe(R.unpaidLeave.rota.gross);
    expect(R.joinerFirst.rota.gross).toBe(R.joiner.rota.gross);
    expect(R.leaverFirst.rota.gross).toBe(R.leaver.rota.gross);
    expect(R.fourAnswered.rota.gross).toBe(R.fourPlanned.rota.gross);
    for (const k of ["paidFirst", "unpaidFirst", "allPaidFirst", "allUnpaidFirst"] as const)
      expect(R[k].rota.flags).toEqual([]);
    expect(R.fourUnclear.rota.flags).toEqual(["leave_no_shift"]);
    expect(R.fourPlanned.rota.flags).toEqual(["leave_no_shift"]);
    expect(R.fourAnswered.rota.flags).toEqual([]);
  });

  it("warns about the days it should, and deducts nothing for a missed shift", () => {
    expect(R.missed.rota.flags).toContain("no_show_days");
    expect(R.missed.rota.gross).toBe(R.normal.rota.gross);
    expect(R.normal.rota.flags).toEqual([]);
    expect(R.stops.rota.flags).toContain("rota_ends_early");
    expect(R.neverOn.rota.flags).toEqual([]);
    expect(R.startsNext.rota.flags).toEqual(["rota_nothing_planned"]);
    expect(R.oneShift.rota.days.rotaUnrosteredDates).toHaveLength(20);
    expect([...R.oneShift.rota.flags].sort()).toEqual(["rota_days_unrostered", "rota_ends_early"]);
    expect(R.extra.rota.days.rotaUnrosteredDates).toEqual(["2026-10-05"]);
  });
});
