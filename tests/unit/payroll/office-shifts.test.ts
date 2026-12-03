/**
 * Slice HO.2 (office rosters): an office worker rostered on office shifts is paid as before.
 * Office shifts reach payroll through timesheet_lines like any shift (hasShift true), and the
 * worker's calendar on office days stays their usual days (owner decision 7: roster-based office
 * pay is a later slice). So Mon to Fri office shifts pay the same payslip as Mon to Fri no-shift
 * clock-ins, overtime on them is paid, and a day that isn't a usual day (a Saturday) is off-day
 * work, rostered or not. A rostered day always pays as the same unrostered clock-in.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { isoWeekday } from "@/lib/headcount";
import { sumKobo } from "@/lib/money";
import type { EarningLine } from "@/lib/payroll/earning-lines";
import {
  computeEarnings,
  POLICY_DEFAULTS,
  type EarningsWorker,
  type PayPolicy,
} from "@/lib/payroll/earnings";
import type { PayRateInput } from "@/lib/payroll/inputs";

const OCT = { start: "2026-09-20", end: "2026-10-19" };
const MON_FRI = [1, 2, 3, 4, 5];
const POLICY: PayPolicy = {
  standardShiftMinutes: 480,
  hourlyRateDivisorDays: 20,
  workDaysPerWeek: 5,
  ...POLICY_DEFAULTS,
};

const rate: PayRateInput = {
  id: randomUUID(),
  payType: "monthly",
  basic: 6_000_000n,
  housing: 3_600_000n,
  transport: 2_400_000n,
  otherAllowances: 0n,
  dailyRate: 0n,
  hourlyRate: 0n,
  effectiveFrom: "2025-01-01",
  effectiveTo: null,
};

/** Mapped to Head office for the whole cycle (its site of record is an office). */
const AT_OFFICE = [{ from: OCT.start, to: OCT.end }];

function worker(over: Partial<EarningsWorker> = {}): EarningsWorker {
  return {
    workerId: randomUUID(),
    employmentType: "permanent",
    startDate: "2025-01-06",
    endDate: null,
    usualWorkDays: null,
    payRates: [rate],
    shifts: [],
    lastRostered: null,
    lines: [],
    arrears: [],
    leave: [],
    noShowDates: [],
    openLineCount: 0,
    officeDays: AT_OFFICE,
    ...over,
  };
}

const run = (w: EarningsWorker) =>
  computeEarnings({ period: OCT, holidays: [], defaultWorkDays: MON_FRI, worker: w }, POLICY);
const total = (lines: EarningLine[]) => sumKobo(lines.map((l) => l.amountKobo));

// Mon 5 Oct to Fri 9 Oct: a week of Front desk shifts at Head office.
const WEEK = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"];

const line = (workDate: string, hasShift: boolean, otMinutes = 0) => ({
  id: randomUUID(),
  workDate,
  workedMinutes: 480,
  otMinutes,
  hasShift,
  projectId: null,
});

function rostered(dates: readonly string[], otMinutes = 0) {
  return {
    lines: dates.map((d) => line(d, true, otMinutes)),
    shifts: dates.map((date) => ({ date, onLeave: false })),
    lastRostered: dates[dates.length - 1] ?? null,
  };
}

describe("an office worker on Mon to Fri office shifts", () => {
  it("gets the same payslip as with the no-shift clock-in", () => {
    const onShifts = run(worker(rostered(WEEK)));
    const noShift = run(worker({ lines: WEEK.map((d) => line(d, false)) }));
    expect(total(onShifts.lines)).toBe(12_000_000n);
    expect(total(onShifts.lines)).toBe(total(noShift.lines));
    expect(onShifts.lines.some((l) => l.code === "off_day" || l.code === "arrears")).toBe(false);
  });

  it("keeps the usual days as the calendar: the weekdays without a shift are still working days", () => {
    // Only Monday and Tuesday rostered; the rest of the cycle's weekdays stay working days, so
    // the salary isn't prorated and nothing is deducted.
    const r = run(worker(rostered(WEEK.slice(0, 2))));
    expect(total(r.lines)).toBe(12_000_000n);
    expect(r.lines.some((l) => l.code === "leave_deduction")).toBe(false);
  });

  it("pays overtime worked on an office shift", () => {
    const r = run(worker(rostered(WEEK, 60)));
    const overtime = r.lines.filter((l) => l.code === "overtime");
    expect(overtime).toHaveLength(1);
    expect(overtime[0]!.amountKobo).toBeGreaterThan(0n);
    expect(total(r.lines)).toBeGreaterThan(12_000_000n);
  });

  it("pays a sixth shift in the week (Saturday) as off-day work", () => {
    const r = run(worker(rostered([...WEEK, "2026-10-10"])));
    expect(r.lines.filter((l) => l.code === "off_day")).toHaveLength(1);
    expect(total(r.lines)).toBeGreaterThan(12_000_000n);
  });
});

/** Every day from `from` to `to` that is Monday to Saturday. */
function monToSat(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isoWeekday(d) !== 7) out.push(d);
  return out;
}
const weekdaysOf = (dates: readonly string[]) => dates.filter((d) => isoWeekday(d) <= 5);

/**
 * Money review H1 (HO.2): the joiner or leaver's pattern outside their employment never comes
 * from office shifts, so rostering an office worker leaves their proration as it was without a
 * roster (owner decision 7: the office calendar stays on the usual days).
 */
describe("an office joiner or leaver on Mon to Sat office shifts", () => {
  it("joins Mon 5 Oct: prorated on the usual days, rostered or not (11 of 21)", () => {
    const officeDays = [{ from: "2026-10-05", to: OCT.end }];
    const shifts = monToSat("2026-10-05", OCT.end);
    const onShifts = run(
      worker({
        startDate: "2026-10-05",
        officeDays,
        shifts: shifts.map((date) => ({ date, onLeave: false })),
        lastRostered: OCT.end,
        lines: weekdaysOf(shifts).map((d) => line(d, true)),
      }),
    );
    const noShift = run(
      worker({
        startDate: "2026-10-05",
        officeDays,
        lines: weekdaysOf(shifts).map((d) => line(d, false)),
      }),
    );
    // ₦120,000 × 11/21, not × 11/23 (₦57,391.30) from a Mon to Sat roster pattern.
    expect(total(onShifts.lines)).toBe(6_285_714n);
    expect(total(onShifts.lines)).toBe(total(noShift.lines));
    // Owner, 3 Dec 2026: office shifts are left out of the "roster pattern unknown" check.
    expect(onShifts.flags).not.toContain("roster_pattern_unknown");
    expect(onShifts.flags).toEqual(noShift.flags);
  });

  // Owner, 3 Dec 2026: rostered but with no complete week to read a pattern from. A field
  // worker gets the "roster pattern unknown" check; an office worker never does.
  const partialWeek = (officeDays: { from: string; to: string }[]) =>
    run(
      worker({
        startDate: "2026-10-05",
        officeDays,
        shifts: [{ date: OCT.end, onLeave: false }],
        lastRostered: OCT.end,
        lines: [line(OCT.end, true)],
      }),
    );

  it("leaves office shifts out of the roster pattern check", () => {
    expect(partialWeek([{ from: "2026-10-05", to: OCT.end }]).flags).not.toContain(
      "roster_pattern_unknown",
    );
  });

  it("still checks the pattern for a joiner on client shifts", () => {
    expect(partialWeek([]).flags).toContain("roster_pattern_unknown");
  });

  it("leaves Fri 9 Oct: prorated on the usual days, rostered or not", () => {
    const officeDays = [{ from: OCT.start, to: "2026-10-09" }];
    const shifts = monToSat("2026-09-21", "2026-10-09");
    const onShifts = run(
      worker({
        endDate: "2026-10-09",
        officeDays,
        shifts: shifts.map((date) => ({ date, onLeave: false })),
        lastRostered: "2026-10-09",
        lines: weekdaysOf(shifts).map((d) => line(d, true)),
      }),
    );
    const noShift = run(
      worker({
        endDate: "2026-10-09",
        officeDays,
        lines: weekdaysOf(shifts).map((d) => line(d, false)),
      }),
    );
    expect(total(onShifts.lines)).toBe(total(noShift.lines));
    expect(total(onShifts.lines)).toBeLessThan(12_000_000n);
  });
});

/**
 * Where office pay differs from a field worker's (owner decision 7; recorded in docs/PHASE_6.md
 * "HO.2"): an office worker's working days are the usual days, never the roster.
 */
describe("office pay follows the usual days, not the roster", () => {
  const SAT = "2026-10-10";
  const unpaid = {
    requestId: randomUUID(),
    typeCode: "unpaid",
    counting: "working_days" as const,
    startDate: SAT,
    endDate: SAT,
    payPercent: 0,
    payBelowService: null,
  };
  const week = rostered([...WEEK, SAT]);
  const onLeaveSaturday = {
    ...week,
    lines: week.lines.filter((l) => l.workDate !== SAT),
    shifts: week.shifts.map((s) => ({ ...s, onLeave: s.date === SAT })),
    leave: [unpaid],
  };

  it("deducts nothing for unpaid leave on a rostered Saturday (a field worker loses the day)", () => {
    const office = run(worker(onLeaveSaturday));
    expect(office.lines.some((l) => l.code === "leave_deduction")).toBe(false);
    expect(total(office.lines)).toBe(12_000_000n);
    const field = run(worker({ ...onLeaveSaturday, officeDays: [] }));
    expect(field.lines.filter((l) => l.code === "leave_deduction").length).toBeGreaterThan(0);
    expect(total(field.lines)).toBeLessThan(12_000_000n);
  });

  it("pays a no-shift clock-in on a Saturday as off-day work", () => {
    const r = run(
      worker({
        ...rostered(WEEK),
        lines: [...WEEK.map((d) => line(d, true)), line(SAT, false)],
      }),
    );
    expect(r.lines.filter((l) => l.code === "off_day")).toHaveLength(1);
    expect(total(r.lines)).toBe(12_600_000n);
  });
});

/**
 * Money re-review (HO.2, owner decision 7): a shift on an office day never changes its pay. The
 * usual days decide it, so a rostered day pays exactly as the same unrostered clock-in, in the
 * cycle and through arrears, and a rostered sixth day at an office is not off-day work.
 */
describe("a rostered office day pays as the same unrostered clock-in", () => {
  const SAT = "2026-10-10";
  const NOV = { start: "2026-10-20", end: "2026-11-19" };
  const OCT_NOV = [{ from: OCT.start, to: NOV.end }];

  it("Mon to Fri clock-ins and a rostered Saturday: ₦126,000 with an off-day line, as unrostered", () => {
    const weekdays = WEEK.map((d) => line(d, false));
    const rosteredSat = run(
      worker({
        lines: [...weekdays, line(SAT, true)],
        shifts: [{ date: SAT, onLeave: false }],
        lastRostered: SAT,
      }),
    );
    const unrosteredSat = run(worker({ lines: [...weekdays, line(SAT, false)] }));
    expect(total(unrosteredSat.lines)).toBe(12_600_000n);
    expect(total(rosteredSat.lines)).toBe(12_600_000n);
    expect(rosteredSat.lines.filter((l) => l.code === "off_day")).toHaveLength(1);
  });

  it("Mon to Thu and Saturday rostered pays as the same days not rostered", () => {
    const days = [...WEEK.slice(0, 4), SAT];
    const onShifts = run(worker(rostered(days)));
    const noShift = run(worker({ lines: days.map((d) => line(d, false)) }));
    expect(total(noShift.lines)).toBe(12_600_000n);
    expect(total(onShifts.lines)).toBe(total(noShift.lines));
    expect(onShifts.lines.filter((l) => l.code === "off_day")).toHaveLength(1);
  });

  it("brings a late-approved rostered Saturday as the same off-day arrears as an unrostered one", () => {
    const arrearsDay = (hasShift: boolean) => ({
      ...line(SAT, hasShift),
      periodStart: OCT.start,
      weekShiftDays: hasShift ? 1 : 0,
      weekShiftRank: hasShift ? 1 : 0,
      weekOffDaysPaid: 0,
    });
    const november = (hasShift: boolean) =>
      computeEarnings(
        {
          period: NOV,
          holidays: [],
          defaultWorkDays: MON_FRI,
          worker: worker({
            officeDays: OCT_NOV,
            arrears: [arrearsDay(hasShift)],
            arrearsShifts: hasShift ? [{ date: SAT, onLeave: false }] : [],
          }),
        },
        POLICY,
      );
    const rosteredArrears = november(true).lines.filter((l) => l.code === "arrears");
    const unrosteredArrears = november(false).lines.filter((l) => l.code === "arrears");
    expect(unrosteredArrears).toHaveLength(1);
    expect(unrosteredArrears[0]!.amountKobo).toBe(600_000n);
    expect(rosteredArrears.map((l) => l.amountKobo)).toEqual([600_000n]);
  });

  it("brings no arrears for a late-approved sixth office shift on a usual Saturday", () => {
    const sat = {
      ...line(SAT, true),
      periodStart: OCT.start,
      weekShiftDays: 6,
      weekShiftRank: 6,
      weekOffDaysPaid: 0,
    };
    const r = computeEarnings(
      {
        period: NOV,
        holidays: [],
        defaultWorkDays: MON_FRI,
        worker: worker({
          officeDays: OCT_NOV,
          usualWorkDays: [1, 2, 3, 4, 5, 6],
          arrears: [sat],
          arrearsShifts: [...WEEK, SAT].map((date) => ({ date, onLeave: false })),
        }),
      },
      POLICY,
    );
    expect(r.lines.filter((l) => l.code === "arrears")).toEqual([]);
  });

  it("pays a rostered sixth day on usual Mon to Sat days as salary at an office, off-day work in the field", () => {
    const sixDays = rostered([...WEEK, SAT]);
    const office = run(worker({ ...sixDays, usualWorkDays: [1, 2, 3, 4, 5, 6] }));
    expect(office.lines.some((l) => l.code === "off_day")).toBe(false);
    expect(total(office.lines)).toBe(12_000_000n);
    const field = run(worker({ ...sixDays, usualWorkDays: [1, 2, 3, 4, 5, 6], officeDays: [] }));
    expect(field.lines.filter((l) => l.code === "off_day")).toHaveLength(1);
  });
});

/**
 * Money re-check M1 (HO.2): a worker who moves from a client's site to an office. Their field
 * days are paid by their field roster up to their last rostered field day; office shifts after
 * the move never stretch that roster. public.payroll_inputs gives `last_rostered` off office
 * days only (tests/rls/payroll-inputs.test.ts), so the engine sees the last client shift.
 */
describe("a worker who moves from a client's site to an office", () => {
  const fieldWeek = ["2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25"];
  const unrosteredWeek = ["2026-09-28", "2026-09-29", "2026-09-30", "2026-10-01", "2026-10-02"];
  const officeFrom = [{ from: "2026-10-05", to: OCT.end }];
  const mover = (lastRostered: string) =>
    worker({
      officeDays: officeFrom,
      shifts: [...fieldWeek, ...WEEK].map((date) => ({ date, onLeave: false })),
      lastRostered,
      lines: [
        ...fieldWeek.map((d) => line(d, true)),
        // Clocked in at the client's site with no shift, after the last client shift.
        ...unrosteredWeek.map((d) => line(d, false)),
        ...WEEK.map((d) => line(d, true)),
      ],
    });

  it("pays the unrostered field week as salary days: ₦120,000, no off days", () => {
    const r = run(mover("2026-09-25"));
    expect(total(r.lines)).toBe(12_000_000n);
    expect(r.lines.some((l) => l.code === "off_day")).toBe(false);
  });

  it("would pay five off days (₦150,000) if an office shift were read as the last rostered day", () => {
    // What the read gave before the fix (last_rostered from office shifts too): the reason the
    // database now leaves office days out.
    expect(total(run(mover("2026-10-09")).lines)).toBe(15_000_000n);
  });

  it("raises no roster pattern check for an office leaver with no rostered field day", () => {
    const r = run(
      worker({
        endDate: "2026-10-09",
        ...rostered(WEEK),
        // The read gives no last rostered day: their only shifts are at the office.
        lastRostered: null,
      }),
    );
    expect(r.flags).not.toContain("roster_pattern_unknown");
  });
});
