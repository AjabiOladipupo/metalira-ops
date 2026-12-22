/**
 * Slice 12.7: rotas at the company's own premises can decide working days. Off by default, and
 * with it off every figure is the one before the slice. On, the rules are the client-site ones:
 * a day with a shift works, a day without is off, past the last shift the usual days count. The
 * rotation deduction stays off there (two day lists), and not clocking in (12.9) wins over a rota.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { sumKobo } from "@/lib/money";
import { computeEarnings, type EarningsWorker } from "@/lib/payroll/earnings";
import {
  officeCalendar,
  officeFields,
  rosteredCalendar,
  type PayrollInputs,
} from "@/lib/payroll/inputs";
import {
  nextOfficeRule,
  officeRuleOn,
  rotaEditorText,
  rotaSpans,
  type OfficePayVersion,
  rotaChangedText,
} from "@/lib/payroll/office-pay";
import { applyOfficeRota } from "@/lib/payroll/what-if";

import {
  CYCLE,
  dates,
  employee,
  MON_FRI,
  naira,
  NEXT,
  pay,
  POLICY,
  TUE_SAT,
  type Case,
} from "./rota-pay-cases";

const SITE = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const tueSat = dates(TUE_SAT);
const run = (worker: EarningsWorker, period = CYCLE) =>
  computeEarnings({ period, holidays: [], defaultWorkDays: MON_FRI, worker }, POLICY);
const gross = (r: ReturnType<typeof run>) => sumKobo(r.lines.map((l) => l.amountKobo));

describe("which list a day is on", () => {
  const office = [{ from: CYCLE.start, to: CYCLE.end }];
  it("gives the office days back untouched with no rota", () => {
    expect(officeCalendar(office, [], [])).toEqual({
      officeDays: office,
      rotaDays: [],
      rotaEndedDays: [],
      rotaUnplannedDays: [],
      rotaNeverDays: [],
    });
  });

  it("takes rota days off the usual-days list, up to the last shift", () => {
    expect(
      officeCalendar(office, [], [{ siteId: SITE, ...office[0]!, lastRostered: "2026-10-03" }]),
    ).toEqual({
      officeDays: [{ from: "2026-10-04", to: CYCLE.end }],
      rotaDays: [{ from: CYCLE.start, to: "2026-10-03" }],
      rotaEndedDays: [{ from: "2026-10-04", to: CYCLE.end }],
      rotaUnplannedDays: [],
      rotaNeverDays: [],
    });
  });

  it("keeps someone never rostered there on their usual days, with no warning", () => {
    const c = officeCalendar(office, [], [{ siteId: SITE, ...office[0]!, lastRostered: null }]);
    expect(c).toEqual({
      officeDays: office,
      rotaDays: [],
      rotaEndedDays: [],
      rotaUnplannedDays: [],
      rotaNeverDays: office,
    });
  });

  it("goes back to the usual days for a cycle nothing was planned in", () => {
    const c = officeCalendar(
      office,
      [],
      [{ siteId: SITE, ...office[0]!, lastRostered: CYCLE.end, nothingPlanned: true }],
    );
    expect(c).toMatchObject({ officeDays: office, rotaDays: [], rotaUnplannedDays: office });
  });

  it("lets not clocking in (12.9) win over the rota", () => {
    const c = officeCalendar(
      office,
      [{ from: "2026-10-01", to: CYCLE.end }],
      [{ siteId: SITE, ...office[0]!, lastRostered: CYCLE.end }],
    );
    expect(c.rotaDays).toEqual([{ from: CYCLE.start, to: "2026-09-30" }]);
    expect(c.officeDays).toEqual([{ from: "2026-10-01", to: CYCLE.end }]);
  });
});

describe("a leave day after the last shift on the rota (slice 12.10)", () => {
  // Tuesday to Saturday planned to 3 October; the usual days (Monday to Friday) from the 4th.
  const calendar = (over: object, nothingPlanned = false) => {
    const w = {
      startDate: "2026-01-01",
      endDate: null,
      usualWorkDays: null,
      shifts: tueSat.filter((d) => d <= "2026-10-03").map((date) => ({ date, onLeave: false })),
      lastRostered: null,
      ...officeFields(
        [{ from: CYCLE.start, to: CYCLE.end }],
        [],
        [
          {
            siteId: SITE,
            from: CYCLE.start,
            to: CYCLE.end,
            lastRostered: "2026-10-03",
            nothingPlanned,
          },
        ],
      ),
      ...over,
    };
    const days = rosteredCalendar(CYCLE, w, MON_FRI);
    return (date: string) => days.find((d) => d.date === date)!.working;
  };

  it("keeps an unclear day on the usual days until payroll answers", () => {
    const on = calendar({
      leaveNoShift: [
        { date: "2026-10-09", how: "unclear", working: false, applies: true },
        { date: "2026-10-10", how: "unclear", working: true, applies: true },
      ],
    });
    expect([on("2026-10-09"), on("2026-10-10")]).toEqual([true, false]);
  });

  it("decides only the answered day, never the days before it", () => {
    const on = calendar({
      leaveNoShift: [{ date: "2026-10-10", how: "answer", working: true, applies: true }],
    });
    // Saturday 10 October as answered; Monday 5th and Sunday 11th still on the usual days.
    expect([on("2026-10-10"), on("2026-10-05"), on("2026-10-11")]).toEqual([true, true, false]);
  });

  it("leaves a cycle nothing was planned in on the usual days, whatever the rule says", () => {
    const on = calendar(
      { leaveNoShift: [{ date: "2026-10-10", how: "weekly", working: true, applies: true }] },
      true,
    );
    expect(on("2026-10-10")).toBe(false);
  });
});

describe("with the setting off", () => {
  it("works out exactly what the engine did before, trace included", () => {
    const c: Case = {
      rota: tueSat,
      worked: [...tueSat, "2026-10-05"].sort(),
      overtimeMinutes: 90,
      leave: { from: "2026-10-13", to: "2026-10-13", payPercent: 0 },
      startDate: "2026-09-22",
    };
    const now = employee(c, "usual");
    // The worker as slice 12.9 sent it: the office days alone, none of the new lists.
    const before = { ...now, officeDays: [{ from: CYCLE.start, to: CYCLE.end }] };
    delete before.rotaDays;
    delete before.rotaEndedDays;
    delete before.rotaUnplannedDays;
    delete before.ownPremisesDays;
    expect(run(now)).toEqual(run(before));
  });
});

describe("the rotation deduction", () => {
  const rotation = {
    ranges: [{ rotationId: randomUUID(), from: CYCLE.start, to: CYCLE.end }],
    absentDates: ["2026-10-06", "2026-10-07"],
    openDates: [],
    clauseConfirmed: true,
  };
  it("never starts at the company's own premises because the rota decides pay there", () => {
    const w = employee({ rota: tueSat, worked: tueSat, next: [NEXT.start] }, "rota");
    const r = run({ ...w, rotation });
    expect(gross(r)).toBe(naira(200_000));
    expect(r.flags).not.toContain("rotation_days_deducted");
  });

  it("would deduct the same days at a client's site, so the two lists are what stops it", () => {
    const w = employee({ rota: tueSat, worked: tueSat, next: [NEXT.start] }, "rota");
    const r = run({
      ...w,
      rotation,
      lastRostered: CYCLE.end,
      ...officeFields([], [], []),
    });
    expect(r.flags).toContain("rotation_days_deducted");
    expect(gross(r)).toBe(naira(180_000)); // 2 of 20 days
  });
});

describe("moving between a client's site and a place on the rota", () => {
  it("counts both parts on the rota, as if one site", () => {
    const moved = employee({ rota: tueSat, worked: tueSat, next: [NEXT.start] }, "rota");
    const half = [{ from: "2026-10-05", to: CYCLE.end }];
    const r = run({
      ...moved,
      lastRostered: "2026-10-03",
      ...officeFields(half, [], [{ siteId: SITE, ...half[0]!, lastRostered: CYCLE.end }]),
    });
    expect(gross(r)).toBe(naira(200_000));
    expect(r.days.rostered).toBe(tueSat.length);
  });
});

describe("arrears across the switch", () => {
  const NOV = { start: "2026-10-20", end: "2026-11-19" };
  const LATE = "2026-10-10"; // a Saturday on October's rota, approved after October was posted
  const both = { from: CYCLE.start, to: NOV.end };
  const late = (hasShift: boolean, rotaFrom: string | null) =>
    run(
      {
        ...employee({ rota: [], worked: [] }, "usual"),
        shifts: dates(TUE_SAT, NOV.start, NOV.end).map((date) => ({ date, onLeave: false })),
        noShowDates: [],
        arrears: [
          {
            id: randomUUID(),
            workDate: LATE,
            workedMinutes: 480,
            otMinutes: 0,
            hasShift,
            projectId: null,
            periodStart: CYCLE.start,
            weekShiftRank: hasShift ? 5 : 0,
            weekShiftDays: hasShift ? 5 : 0,
            weekOffDaysPaid: 0,
          },
        ],
        arrearsShifts: tueSat.map((date) => ({ date, onLeave: false })),
        ...officeFields(
          [both],
          [],
          rotaFrom ? [{ siteId: SITE, from: rotaFrom, to: NOV.end, lastRostered: NOV.end }] : [],
        ),
      },
      NOV,
    )
      .lines.filter((l) => l.code === "arrears")
      .reduce((n, l) => n + l.amountKobo, 0n);

  it("pays a late Saturday from before the switch by the usual days it was worked under", () => {
    expect(late(true, null)).toBe(naira(10_000));
    expect(late(true, NOV.start)).toBe(naira(10_000));
  });

  it("pays nothing extra for it when the rota already decided that cycle", () => {
    expect(late(true, CYCLE.start)).toBe(0n);
  });
});

describe("a cycle already paid", () => {
  const NOV = { start: "2026-10-20", end: "2026-11-19" };
  const monFri = dates(MON_FRI);
  // October was posted with shifts up to the 3rd, so Monday 12 October was a usual day, in the salary.
  const late = (octoberLast: string) =>
    run(
      {
        ...employee({ rota: [], worked: [] }, "usual"),
        shifts: dates(MON_FRI, NOV.start, NOV.end).map((date) => ({ date, onLeave: false })),
        noShowDates: [],
        arrears: [
          {
            id: randomUUID(),
            workDate: "2026-10-12",
            workedMinutes: 480,
            otMinutes: 0,
            hasShift: false,
            projectId: null,
            periodStart: CYCLE.start,
            weekShiftRank: 0,
            weekShiftDays: 0,
            weekOffDaysPaid: 0,
          },
        ],
        arrearsShifts: monFri
          .filter((d) => d <= "2026-10-03")
          .map((date) => ({ date, onLeave: false })),
        ...officeFields(
          [{ from: CYCLE.start, to: NOV.end }],
          [],
          [
            { siteId: SITE, from: CYCLE.start, to: CYCLE.end, lastRostered: octoberLast },
            { siteId: SITE, from: NOV.start, to: NOV.end, lastRostered: NOV.end },
          ],
        ),
      },
      NOV,
    )
      .lines.filter((l) => l.code === "arrears")
      .reduce((n, l) => n + l.amountKobo, 0n);

  it("isn't paid a day again because later shifts were planned since", () => {
    expect(late("2026-10-03")).toBe(0n);
    // Judged by the shifts planned since, it would be: what the money review found.
    expect(late(CYCLE.end)).toBe(naira(10_000));
  });
});

describe("the preview on the last released run", () => {
  const w = (rangeSite: string | null) => ({
    workerId: "w1",
    ...officeFields(
      [{ from: CYCLE.start, to: CYCLE.end }],
      [],
      rangeSite ? [{ siteId: rangeSite, ...CYCLE_RANGE, lastRostered: CYCLE.end }] : [],
    ),
  });
  const CYCLE_RANGE = { from: CYCLE.start, to: CYCLE.end };
  const inputs = (rangeSite: string | null) =>
    ({ workers: [w(rangeSite)] }) as unknown as PayrollInputs;
  const on = new Map([["w1", [{ siteId: SITE, ...CYCLE_RANGE, lastRostered: CYCLE.end }]]]);

  it("puts one place on the rota, takes it off, and leaves other places alone", () => {
    expect(
      applyOfficeRota(inputs(null), { siteId: SITE, ranges: on }).workers[0]!.rotaDays,
    ).toEqual([CYCLE_RANGE]);
    expect(
      applyOfficeRota(inputs(SITE), { siteId: SITE, ranges: new Map() }).workers[0],
    ).toMatchObject({ rotaDays: [], officeDays: [CYCLE_RANGE] });
    expect(
      applyOfficeRota(inputs(OTHER), { siteId: SITE, ranges: new Map() }).workers[0]!.rotaDays,
    ).toEqual([CYCLE_RANGE]);
    const same = inputs(SITE);
    expect(applyOfficeRota(same, undefined)).toBe(same);
  });
});

describe("the version in force", () => {
  const v = (version: number, follows: "usual" | "rota", effectiveFrom: string) =>
    ({ id: `v${version}`, siteId: SITE, version, follows, effectiveFrom }) as OfficePayVersion;
  it("is the newest that has started, and a later version cancels a planned one", () => {
    const list = [v(1, "rota", "2026-11-20"), v(2, "usual", "2026-10-20")];
    expect(officeRuleOn(list, "2026-10-19")).toBeNull();
    expect(officeRuleOn(list, "2026-12-01")?.id).toBe("v2");
    expect(nextOfficeRule(list, "2026-10-19")).toBeNull();
    expect(nextOfficeRule([list[0]!], "2026-10-19")).toMatchObject({
      follows: "rota",
      effectiveFrom: "2026-11-20",
    });
  });
});

it("says on the payslip's working how many days the rota decided", () => {
  const c = { rota: tueSat, worked: tueSat };
  const input = (r: ReturnType<typeof pay>) =>
    r.trace.find((t) => t.step === "rostered_days")!.inputs;
  expect(input(pay(c, "rota"))).toMatchObject({ rota_days_at_own_premises: tueSat.length });
  expect(input(pay(c, "usual"))).not.toHaveProperty("rota_days_at_own_premises");
});

describe("the places a pay run lists", () => {
  const v = (
    version: number,
    follows: "usual" | "rota",
    effectiveFrom: string,
    siteId = SITE,
  ): OfficePayVersion => ({
    id: `${siteId}-${version}`,
    siteId,
    version,
    follows,
    effectiveFrom,
    createdAt: "2026-09-01T08:00:00Z",
    byName: null,
  });
  const period = { start: "2026-09-20", end: "2026-10-19" };

  it("lists a place on the rota for any of the cycle's days, not only the first", () => {
    expect(rotaSpans([v(1, "rota", "2026-10-01")], period)).toEqual([
      { siteId: SITE, since: "2026-10-01", until: null, byName: null },
    ]);
    expect(
      rotaSpans([v(1, "rota", "2026-08-20"), v(2, "usual", "2026-10-01")], period),
    ).toMatchObject([{ since: "2026-08-20", until: "2026-09-30" }]);
  });

  it("leaves out a place whose rota ended before, starts after, or was put back", () => {
    expect(
      rotaSpans(
        [
          v(1, "rota", "2026-08-20"),
          v(2, "usual", "2026-09-20"),
          v(1, "rota", "2026-10-20", OTHER),
        ],
        period,
      ),
    ).toEqual([]);
  });

  it("names who changed shifts there", () => {
    const e = { place: "Ikeja shop", name: "Tunde Ade", you: false };
    expect(rotaEditorText(e)).toMatch(/^Tunde Ade changed shifts at Ikeja shop in this cycle/);
    expect(rotaEditorText({ ...e, you: true })).toMatch(/^You changed shifts at Ikeja shop/);
  });
});

describe("a refused approval says whose rota changed", () => {
  const c = (name: string) => ({ name, place: "Ikeja shop" });
  it("names up to three people, then counts", () => {
    expect(rotaChangedText([])).toBeNull();
    expect(rotaChangedText([c("Ify")])).toContain(": Ify (Ikeja shop). Return it to HR");
    expect(rotaChangedText([c("Ify"), c("Jide")])).toContain(
      ": Ify (Ikeja shop) and Jide (Ikeja shop).",
    );
    expect(rotaChangedText(["A", "B", "C", "D", "E"].map(c))).toContain(
      "A (Ikeja shop), B (Ikeja shop), C (Ikeja shop) and 2 more.",
    );
  });
});
