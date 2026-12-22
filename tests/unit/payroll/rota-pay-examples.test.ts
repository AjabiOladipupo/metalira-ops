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

import {
  CYCLE,
  dates,
  HOLIDAY,
  MON_FRI,
  naira,
  pay,
  POLICY,
  rate,
  TUE_SAT,
  WED_SUN,
  type Case,
} from "./rota-pay-cases";

const FILE = path.join(process.cwd(), "docs/examples/rota-pay-examples.md");

/** ₦200,000 without the kobo when there are none. */
const money = (kobo: bigint) => formatNaira(kobo).replace(/\.00$/, "");

const both = (c: Case) => ({ today: pay(c, "usual"), rota: pay(c, "rota") });
type Pay = ReturnType<typeof pay>;
const of = (r: Pay, code: EarningCode) =>
  r.lines.filter((l) => l.code === code).reduce((n, l) => n + l.amountKobo, 0n);
const offDays = (r: Pay) =>
  r.lines.filter((l) => l.code === "off_day").flatMap((l) => l.sources).length;

const without = (days: readonly string[], ...out: string[]) => days.filter((d) => !out.includes(d));
const add = (days: readonly string[], ...more: string[]) => [...days, ...more].sort();
const from = (days: readonly string[], d: string) => days.filter((x) => x >= d);
const upTo = (days: readonly string[], d: string) => days.filter((x) => x <= d);

const tueSat = dates(TUE_SAT);
const wedSun = dates(WED_SUN);
const monFri = dates(MON_FRI);
const leaveDays = ["2026-10-09", "2026-10-10"]; // Friday and Saturday

const CASES = {
  normal: { rota: tueSat, worked: tueSat },
  overtime: { rota: tueSat, worked: tueSat, overtimeMinutes: 120 },
  missed: { rota: tueSat, worked: without(tueSat, "2026-10-10") },
  sixth: { rota: add(monFri, "2026-10-10"), worked: add(monFri, "2026-10-10") },
  extra: { rota: tueSat, worked: add(tueSat, "2026-10-05") },
  holiday: { rota: tueSat, worked: tueSat, holidays: [HOLIDAY] },
  holidayOff: { rota: tueSat, worked: without(tueSat, HOLIDAY), holidays: [HOLIDAY] },
  paidLeave: {
    rota: tueSat,
    worked: without(tueSat, ...leaveDays),
    leave: { from: leaveDays[0]!, to: leaveDays[1]!, payPercent: 100 },
  },
  unpaidLeave: {
    rota: tueSat,
    worked: without(tueSat, ...leaveDays),
    leave: { from: leaveDays[0]!, to: leaveDays[1]!, payPercent: 0 },
  },
  joiner: {
    rota: from(wedSun, "2026-10-05"),
    worked: from(wedSun, "2026-10-05"),
    startDate: "2026-10-05",
  },
  leaver: {
    rota: upTo(wedSun, "2026-10-04"),
    worked: upTo(wedSun, "2026-10-04"),
    endDate: "2026-10-04",
  },
  daily: { payRate: rate("daily", 8_000), rota: tueSat, worked: tueSat },
  hourly: { payRate: rate("hourly", 1_000), rota: tueSat, worked: tueSat },
  moved: {
    rota: [...upTo(monFri, "2026-10-04"), ...from(tueSat, "2026-10-05")],
    worked: [...upTo(monFri, "2026-10-04"), ...from(tueSat, "2026-10-05")],
    based: { from: "2026-10-05", to: CYCLE.end },
  },
  stops: { rota: upTo(tueSat, "2026-10-03"), worked: tueSat, rotaStops: true },
  neverOn: { rota: [], worked: monFri },
  oneShift: {
    rota: ["2026-10-17"],
    worked: add(monFri, "2026-10-17"),
  },
} satisfies Record<string, Case>;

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

For the owner to check before slice 12.7 ("The rota" on one of your own premises) goes live. The
names are made up. Every figure below is worked out by the real payroll engine, and a test fails if
any of them stops being true.

**The question to answer:** is "With the rota" what you would want these people to be paid?

## How to read them

- The pay cycle is 20 September to 19 October 2026. It has ${monFri.length} Mondays to Fridays.
- The place opens on Saturdays, so most people here work Tuesday to Saturday: ${tueSat.length} days in this cycle.
- Everyone's usual days are Monday to Friday, and a day is 8 hours.
- The monthly salary is ${salary}, before tax and pension. An extra day pays ${offDay} (a ${POLICY.hourlyRateDivisorDays}th of the
  salary, the company's own rule).
- **Today** means "Usual days", as every company is paid now. **With the rota** means the place is set
  to "The rota". Nothing changes for anyone until you switch a place on.
- Amounts are gross pay. Tax and pension are then worked out on them the usual way.

**The main effect:** today a Saturday on the rota is still paid as an extra day. With the rota it is
a normal working day, already in the salary. So people who work weekends as part of their normal
week are paid **less** than today. Tell them before you switch a place on, and check what their
contracts say about weekend work.

## 1. A normal month

Amina is paid ${salary} a month. Her rota is Tuesday to Saturday and she works all ${CASES.normal.worked.length} shifts.

${table({ r: R.normal })}

**Why:** today her ${offDays(R.normal.today)} Saturdays are paid as extra days (${offDays(R.normal.today)} × ${offDay}). With the rota they are her normal
days. Overtime doesn't change: 2 hours past the end of a shift adds ${money(of(R.overtime.today, "overtime"))} today and ${money(of(R.overtime.rota, "overtime"))} with
the rota.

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

1 October is a Thursday. Esther (Tuesday to Saturday) works it. Femi has the same rota and stays home.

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

## 7. Someone who joins

Ifeoma starts on Monday 5 October. Her rota is Wednesday to Sunday and she works ${CASES.joiner.worked.length} shifts.

${table({ r: R.joiner })}

**Why:** today she gets 11 of ${R.joiner.today.days.rostered} usual days (${money(R.joiner.today.gross - of(R.joiner.today, "off_day"))}) and ${offDays(R.joiner.today)} weekend days as extra. With the rota
she gets ${CASES.joiner.worked.length} of ${R.joiner.rota.days.rostered} rota days. Days before she started count as if she had worked the same weekly
pattern. If her rota changes from week to week, every weekday she was ever on counts for those days, so
her share comes out a little lower. This is the rule client-site staff already have.

## 8. Someone who leaves

Jide's last day is Sunday 4 October. His rota is Wednesday to Sunday and he works ${CASES.leaver.worked.length} shifts.

${table({ r: R.leaver })}

**Why:** today he gets 10 of ${R.leaver.today.days.rostered} usual days (${money(R.leaver.today.gross - of(R.leaver.today, "off_day"))}) and ${offDays(R.leaver.today)} weekend days as extra. With the rota he
gets ${CASES.leaver.worked.length} of ${R.leaver.rota.days.rostered} rota days.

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

A place on "The rota" needs everyone's shifts planned for the whole cycle. Three people show what
happens when they aren't:

- Ngozi works Monday to Friday and is never put on the rota.
- Obinna works Tuesday to Saturday, but his shifts are only planned up to 3 October.
- Peace works Monday to Friday, isn't on the rota, and is given one Saturday shift, on 17 October.

${table({ who: "Ngozi, never on the rota", r: R.neverOn }, { who: "Obinna, the rota stops", r: R.stops }, { who: "Peace, one shift only", r: R.oneShift })}

**Why:**
- Ngozi stays on her usual days, because no rota says otherwise.
- After 3 October Obinna goes back to his usual days, so his last ${offDays(R.stops.rota)} Saturdays are extra. The run warns
  that his rota stops early.
- **Peace is paid too much.** The rota says her only working day is that Saturday, so her other ${offDays(R.oneShift.rota)} days
  count as days off she came in on, at ${offDay} each. The run warns and lists the days, and someone must
  confirm they have seen it, but it doesn't stop the run.

**For you to decide:** what should happen to someone like Peace?

| Choice | Peace is paid | What it means |
|---|---|---|
| A. As built: pay it, with a warning | ${money(R.oneShift.rota.gross)} | The same as at a client's site today. HR must plan her weekdays or fix the rota |
| B. Stop the run until someone fixes the rota | Nothing until fixed, then ${money(R.sixth.rota.gross)} with her weekdays planned | Safest. HR can't pay anyone until each case is cleared |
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
    expect(pairs).toMatchInlineSnapshot(`
      {
        "daily": [
          "₦160,000.00",
          "₦160,000.00",
        ],
        "extra": [
          "₦240,000.00",
          "₦210,000.00",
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
        "leaver": [
          "₦145,238.10",
          "₦104,761.90",
        ],
        "missed": [
          "₦230,000.00",
          "₦200,000.00",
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
          "₦410,000.00",
        ],
        "overtime": [
          "₦242,500.00",
          "₦202,500.00",
        ],
        "paidLeave": [
          "₦230,000.00",
          "₦200,000.00",
        ],
        "sixth": [
          "₦210,000.00",
          "₦210,000.00",
        ],
        "stops": [
          "₦240,000.00",
          "₦220,000.00",
        ],
        "unpaidLeave": [
          "₦220,476.19",
          "₦180,000.00",
        ],
      }
    `);
  });

  it("warns about the days it should, and deducts nothing for a missed shift", () => {
    expect(R.missed.rota.flags).toContain("no_show_days");
    expect(R.missed.rota.gross).toBe(R.normal.rota.gross);
    expect(R.normal.rota.flags).toEqual([]);
    expect(R.stops.rota.flags).toContain("rota_ends_early");
    expect(R.neverOn.rota.flags).toEqual([]);
    expect(R.oneShift.rota.days.rotaUnrosteredDates).toHaveLength(monFri.length);
    expect(R.extra.rota.days.rotaUnrosteredDates).toEqual(["2026-10-05"]);
  });
});
