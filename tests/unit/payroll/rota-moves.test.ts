/**
 * Slice 12.7 (money re-review M2): someone who moves between a client's site and a place on the
 * rota is paid as if they had moved between two clients: the days off at the move stay days off.
 * Where nobody can tell (a week or more with no shift, or no later shift), the run warns. A move to
 * or from a place on the usual days is as slice HO.2 has it.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { isoWeekday } from "@/lib/headcount";
import { leaveDaysWithoutShift } from "@/lib/leave/no-shift";
import { sumKobo } from "@/lib/money";
import { computeEarnings, type EarningsWorker } from "@/lib/payroll/earnings";
import { officeFields, rosteredCalendar, type RotaRange } from "@/lib/payroll/inputs";

import {
  CYCLE,
  dates,
  MON_FRI,
  naira,
  NEXT,
  POLICY,
  rate,
  TUE_SAT,
  WED_SUN,
} from "./rota-pay-cases";

const SHOP = "00000000-0000-4000-8000-0000000000a1";
const STORE = "00000000-0000-4000-8000-0000000000a2";
type Place = "client" | "shop" | "store" | "office";
interface Part {
  place: Place;
  from: string;
}
interface Person {
  parts: readonly Part[];
  shifts: readonly string[];
  startDate?: string;
  endDate?: string | null;
  worked?: readonly string[];
  leave?: { from: string; to: string; payPercent: number };
}

const WINDOW_END = NEXT.end;
const placeOn = (p: Person, d: string) => p.parts.filter((x) => x.from <= d).at(-1)!.place;

/** What the payroll read sends for them (private.office_rota_json, rostered_next, last_rostered). */
function employee(p: Person): EarningsWorker {
  const spans = p.parts.map((x, i) => ({
    ...x,
    to: p.parts[i + 1] ? addDays(p.parts[i + 1]!.from, -1) : WINDOW_END,
  }));
  const inCycle = (s: { from: string; to: string }) => ({
    from: s.from > CYCLE.start ? s.from : CYCLE.start,
    to: s.to < CYCLE.end ? s.to : CYCLE.end,
  });
  const own = spans.filter(
    (s) => s.place !== "client" && s.from <= CYCLE.end && s.to >= CYCLE.start,
  );
  const noShift = p.leave
    ? leaveDaysWithoutShift({
        from: CYCLE.start,
        to: CYCLE.end,
        asked: [p.leave],
        leave: [p.leave],
        shifts: p.shifts.filter((d) => placeOn(p, d) !== "office"),
        holidays: [],
        skip: spans.filter((s) => s.place === "office").map(({ from, to }) => ({ from, to })),
        rotationOn: [],
        rotationOff: [],
        answeredOn: [],
        answeredOff: [],
        usual: MON_FRI,
        perWeek: POLICY.workDaysPerWeek,
        startDate: p.startDate ?? "2025-01-06",
        endDate: p.endDate ?? null,
      }).map((d) => ({ ...d, applies: true }))
    : [];
  const places = own.filter((s) => s.place !== "office");
  const anyThere = places.some((s) =>
    p.shifts.some((d) => d >= inCycle(s).from && d <= inCycle(s).to),
  );
  const ranges: RotaRange[] = places.map((s) => {
    const r = inCycle(s);
    const there = p.shifts.filter((d) => placeOn(p, d) === s.place);
    const carried = noShift
      .filter((d) => d.how !== "unclear" && d.date >= r.from && d.date <= r.to)
      .map((d) => d.date);
    const last = there.length === 0 ? null : [...there, ...carried].sort().at(-1)!;
    const planned =
      anyThere || noShift.some((d) => d.working && d.date >= r.from && d.date <= r.to);
    return {
      siteId: s.place === "shop" ? SHOP : STORE,
      ...r,
      lastRostered: last,
      ...(last !== null && !planned ? { nothingPlanned: true } : {}),
    };
  });
  // The week after the cycle, for someone moving around its end.
  const week = Array.from({ length: 8 }, (_, i) => addDays(CYCLE.end, i));
  const stop = week.findIndex((d) => placeOn(p, d) === "office");
  const open = stop === -1 ? week : week.slice(0, stop);
  const kinds = new Set(open.map((d) => placeOn(p, d)));
  const moving = kinds.size > 1 && [...kinds].some((k) => k !== "client") && open.length > 1;
  const worked = p.worked ?? p.shifts.filter((d) => d >= CYCLE.start && d <= CYCLE.end);
  const onLeave = (d: string) => p.leave !== undefined && d >= p.leave.from && d <= p.leave.to;
  return {
    workerId: randomUUID(),
    employmentType: "permanent",
    startDate: p.startDate ?? "2025-01-06",
    endDate: p.endDate ?? null,
    usualWorkDays: null,
    payRates: [rate("monthly", 200_000)],
    shifts: p.shifts
      .filter((d) => d >= CYCLE.start && d <= CYCLE.end)
      .map((date) => ({ date, onLeave: onLeave(date) })),
    lastRostered: p.shifts.filter((d) => placeOn(p, d) === "client").at(-1) ?? null,
    lines: worked
      .filter((d) => !onLeave(d))
      .map((workDate) => ({
        id: randomUUID(),
        workDate,
        workedMinutes: 480,
        otMinutes: 0,
        hasShift: p.shifts.includes(workDate),
        projectId: null,
      })),
    arrears: [],
    leave: p.leave
      ? [
          {
            requestId: randomUUID(),
            typeCode: "time_off",
            counting: "working_days",
            startDate: p.leave.from,
            endDate: p.leave.to,
            payPercent: p.leave.payPercent,
            payBelowService: null,
          },
        ]
      : [],
    noShowDates: [],
    openLineCount: 0,
    ...(noShift.length > 0 ? { leaveNoShift: noShift } : {}),
    ...officeFields(own.map(inCycle), [], ranges),
    ...(moving
      ? {
          rosteredNext: [
            {
              after: CYCLE.end,
              date: p.shifts.find((d) => d > CYCLE.end && d <= open.at(-1)!) ?? null,
            },
          ],
        }
      : {}),
  };
}

function pay(p: Person) {
  const worker = employee(p);
  const r = computeEarnings(
    { period: CYCLE, holidays: [], defaultWorkDays: MON_FRI, worker },
    POLICY,
  );
  const calendar = rosteredCalendar(CYCLE, worker, MON_FRI);
  return {
    ...r,
    gross:
      sumKobo(r.lines.map((l) => l.amountKobo)) -
      sumKobo((r.deductions ?? []).map((l) => l.amountKobo)),
    working: (d: string) => calendar.find((x) => x.date === d)!.working,
  };
}
/** The same person when every place on the rota is a client's site instead. */
const atClients = (p: Person): Person => ({
  ...p,
  parts: p.parts.map((x) => (x.place === "office" ? x : { ...x, place: "client" as const })),
});

const between = (days: readonly string[], a: string, b: string) =>
  days.filter((d) => d >= a && d <= b);
const wedSun = dates(WED_SUN, CYCLE.start, WINDOW_END);
const tueSat = dates(TUE_SAT, CYCLE.start, WINDOW_END);
const EARLY = "2025-01-06";
/** Wednesday to Sunday at one, last shift Sunday 11 October; the other from Wednesday 14 October. */
const mixed = [
  ...between(wedSun, CYCLE.start, "2026-10-11"),
  ...between(tueSat, "2026-10-14", WINDOW_END),
];
const move = (a: Place, b: Place, from = "2026-10-14"): Part[] => [
  { place: a, from: EARLY },
  { place: b, from },
];

describe("days off at the move", () => {
  it.each([
    ["a client to the shop", move("client", "shop")],
    ["the shop to a client", move("shop", "client")],
    ["one place on the rota to another", move("shop", "store")],
    ["the mapping moved on Monday", move("client", "shop", "2026-10-12")],
    ["the mapping moved on Tuesday", move("shop", "client", "2026-10-13")],
  ])("%s: stay days off", (_, parts) => {
    const p: Person = { parts, shifts: mixed, startDate: "2026-10-01" };
    const r = pay(p);
    expect([r.working("2026-10-12"), r.working("2026-10-13")]).toEqual([false, false]);
    expect(r.gross).toBe(pay(atClients(p)).gross);
    expect(r.flags).not.toContain("rota_ends_early");
  });

  it("3 unpaid days are 3 of 21, not 3 of 23", () => {
    for (const parts of [move("client", "shop"), move("shop", "client")]) {
      const p: Person = {
        parts,
        shifts: mixed,
        leave: { from: "2026-10-14", to: "2026-10-16", payPercent: 0 },
      };
      const r = pay(p);
      expect([r.days.leaveDeducted, r.days.rostered]).toEqual([3, pay(atClients(p)).days.rostered]);
      expect(r.gross).toBe(pay(atClients(p)).gross);
    }
  });

  it("an extra day worked in between is paid as an off day, as at a client's", () => {
    for (const parts of [move("client", "shop"), move("shop", "client")]) {
      const p: Person = {
        parts,
        shifts: mixed,
        worked: [...between(mixed, CYCLE.start, CYCLE.end), "2026-10-12"],
      };
      expect(pay(p).gross).toBe(naira(210_000));
      expect(pay(atClients(p)).gross).toBe(naira(210_000));
    }
    // At the shop that day, it says so.
    const there: Person = {
      parts: move("shop", "client"),
      shifts: mixed,
      worked: [...between(mixed, CYCLE.start, CYCLE.end), "2026-10-12"],
    };
    expect(pay(there).flags).toContain("rota_days_unrostered");
  });

  it("someone who leaves", () => {
    for (const parts of [move("client", "shop"), move("shop", "client")]) {
      const p: Person = {
        parts,
        shifts: between(mixed, CYCLE.start, "2026-10-16"),
        endDate: "2026-10-16",
      };
      expect(pay(p).gross).toBe(pay(atClients(p)).gross);
    }
  });

  it("a move at the end of the cycle reads the first shift after it", () => {
    for (const parts of [
      move("client", "shop", "2026-10-20"),
      move("shop", "client", "2026-10-20"),
    ]) {
      const shifts = [
        ...between(wedSun, CYCLE.start, "2026-10-16"),
        ...between(tueSat, NEXT.start, WINDOW_END),
      ];
      const p: Person = { parts, shifts, startDate: "2026-10-01" };
      expect(pay(p).working("2026-10-19")).toBe(false);
      expect(pay(p).gross).toBe(pay(atClients(p)).gross);
      // Nothing planned after it: nobody can tell, so the usual days count and the run says so.
      const unplanned = pay({ ...p, shifts: between(shifts, CYCLE.start, CYCLE.end) });
      expect(unplanned.working("2026-10-19")).toBe(true);
      expect(unplanned.flags).toContain("rota_ends_early");
    }
  });
});

describe("where nobody can tell, the run warns on both sides", () => {
  it.each([
    ["a client to the shop", move("client", "shop", "2026-10-09")],
    ["the shop to a client", move("shop", "client", "2026-10-09")],
  ])("%s, a week or more with no shift", (_, parts) => {
    const shifts = [
      ...between(wedSun, CYCLE.start, "2026-10-04"),
      ...between(tueSat, "2026-10-14", WINDOW_END),
    ];
    const r = pay({ parts, shifts, startDate: "2026-10-01" });
    expect(r.flags).toContain("rota_ends_early");
    expect(r.days.rotaEndedDates).toEqual(["05", "06", "07", "08"].map((d) => `2026-10-${d}`));
  });

  it("nothing planned after the move", () => {
    const r = pay({
      parts: move("client", "shop"),
      shifts: between(wedSun, CYCLE.start, "2026-10-11"),
      startDate: "2026-10-01",
    });
    expect(r.days.rotaEndedDates).toEqual(
      ["12", "13", "14", "15", "16", "19"].map((d) => `2026-10-${d}`),
    );
  });
});

describe("a place on the usual days is as slice HO.2 has it", () => {
  it.each([
    ["to it", move("client", "office")],
    ["from it", move("office", "client")],
    ["the shop to it", move("shop", "office")],
    ["it to the shop", move("office", "shop")],
  ])("%s: the days off at the move follow the usual days on that side", (_, parts) => {
    const p: Person = { parts, shifts: mixed, startDate: "2026-10-01" };
    const r = pay(p);
    const usual = MON_FRI.includes(isoWeekday("2026-10-12"));
    expect([r.working("2026-10-12"), r.working("2026-10-13")]).toEqual([usual, usual]);
  });
});

/** A small steady generator, so a failure can be run again. */
function numbers(seed: number) {
  let x = seed;
  return (n: number) => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((x / 2_147_483_648) * n);
  };
}
const PEOPLE = 2000;
const WEEKS = [WED_SUN, TUE_SAT, MON_FRI, [1, 2, 3, 6, 7], [4, 5, 6, 7], [1, 2, 3, 4, 5, 6]];
const WARNINGS = [
  "rota_ends_early",
  "rota_nothing_planned",
  "rota_short_with_leave",
  "leave_no_shift",
  "roster_pattern_unknown",
];

it("made-up people who move either way are paid as between two clients, or the run warns", () => {
  const next = numbers(127);
  const silent: unknown[] = [];
  const seen = { people: 0, differ: 0, warned: 0 };
  for (let i = 0; i < PEOPLE; i += 1) {
    const from = addDays(CYCLE.start, 2 + next(34));
    const stop = addDays(from, -next(9)); // the last day anything is planned at the first place
    const start = addDays(from, next(5));
    const pair = (
      [
        ["client", "shop"],
        ["shop", "client"],
        ["shop", "store"],
      ] as const
    )[next(3)]!;
    const back = next(4) === 0 ? addDays(from, 3 + next(12)) : null;
    const planned = next(5) === 0 ? CYCLE.end : WINDOW_END;
    const shifts = [
      ...dates(WEEKS[next(WEEKS.length)]!, "2026-08-20", addDays(stop, -1)),
      ...dates(WEEKS[next(WEEKS.length)]!, start, planned),
    ];
    const joins = next(3) === 0 ? addDays(CYCLE.start, next(24)) : undefined;
    const ends = next(4) === 0 ? addDays(joins ?? CYCLE.start, 6 + next(24)) : null;
    const leaveFrom = addDays(CYCLE.start, next(30));
    const leave =
      next(2) === 0
        ? { from: leaveFrom, to: addDays(leaveFrom, next(8)), payPercent: [0, 50, 100][next(3)]! }
        : undefined;
    const leaveFirst = next(2) === 0;
    const kept = shifts.filter(
      (d) =>
        (joins === undefined || d >= joins) &&
        (ends === null || d <= ends) &&
        !(leaveFirst && leave && d >= leave.from && d <= leave.to),
    );
    const extra = next(4) === 0 ? [addDays(CYCLE.start, next(30))] : [];
    const p: Person = {
      parts: [
        { place: pair[0], from: EARLY },
        { place: pair[1], from },
        ...(back ? [{ place: pair[0], from: back }] : []),
      ],
      shifts: kept,
      endDate: ends,
      ...(joins ? { startDate: joins } : {}),
      ...(leave ? { leave } : {}),
      worked: [
        ...new Set([
          ...between(kept, CYCLE.start, CYCLE.end),
          ...extra.filter((d) => (!joins || d >= joins) && (!ends || d <= ends)),
        ]),
      ].sort(),
    };
    const [real, clients] = [pay(p), pay(atClients(p))];
    seen.people += 1;
    if (real.gross === clients.gross) continue;
    seen.differ += 1;
    if (real.flags.some((f) => WARNINGS.includes(f))) seen.warned += 1;
    else
      silent.push({
        i,
        p: { ...p, shifts: between(kept, "2026-09-12", "2026-10-28").join(" ") },
        pay: [real.gross, clients.gross],
        days: [real.days.rostered, clients.days.rostered],
        flags: real.flags,
      });
  }
  // Most are paid the same, and some of the rest really can't be told.
  expect(seen.differ).toBeGreaterThan(0);
  expect(seen.differ).toBeLessThan(PEOPLE / 5);
  expect(silent).toEqual([]);
  // 4,000 whole pay calculations: 2 to 3 seconds of pure working out, no waiting, so a busy machine
  // needs more than the usual 5.
}, 60_000);
