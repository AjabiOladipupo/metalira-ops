/**
 * Slice 12.9 (docs/PHASE_12.md 12.9): the pure helpers behind Settings > Who clocks in, and pay for
 * someone who doesn't clock in: the usual days are their working days, so a monthly salary is paid
 * in full with nothing to check, joiners, leavers and unpaid leave are worked out as before, and a
 * switch in the middle of a cycle changes nothing to the kobo.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  attendanceAhead,
  attendanceEnd,
  attendanceOn,
  attendanceSourceText,
  type AttendanceVersion,
} from "@/lib/attendance-groups";
import { addDays } from "@/lib/dates";
import { sumKobo } from "@/lib/money";
import {
  computeEarnings,
  POLICY_DEFAULTS,
  type EarningsWorker,
  type PayPolicy,
} from "@/lib/payroll/earnings";

let n = 0;
function version(
  attendance: AttendanceVersion["attendance"],
  effectiveFrom: string,
): AttendanceVersion {
  n += 1;
  return {
    id: `v${n}`,
    version: n,
    scope: "department",
    target: "d1",
    departmentName: "Operations",
    attendance,
    effectiveFrom,
    keepsOwn: false,
    createdAt: "2026-12-22T09:00:00Z",
    byName: "Ada Obi",
  };
}

describe("one target's versions", () => {
  const first = version("off", "2027-01-10");
  const second = version("on", "2027-02-01");
  const third = version("follow", "2027-01-20");

  it("holds the newest version from that day or before", () => {
    const all = [first, second];
    expect(attendanceOn(all, "2027-01-09")).toBeNull();
    expect(attendanceOn(all, "2027-01-31")).toBe(first);
    expect(attendanceOn(all, "2027-02-01")).toBe(second);
    // A newer one from sooner replaces the later one.
    expect(attendanceOn([...all, third], "2027-03-01")).toBe(third);
  });

  it("lists what is still ahead, and when each ended", () => {
    const all = [first, second, third];
    expect(attendanceAhead([first, second], "2027-01-01")).toEqual([first, second]);
    expect(attendanceAhead(all, "2027-01-01")).toEqual([first, third]);
    expect(attendanceEnd(all, first, addDays)).toEqual({ to: "2027-01-19", never: false });
    expect(attendanceEnd(all, second, addDays)).toEqual({ to: null, never: true });
    expect(attendanceEnd(all, third, addDays)).toEqual({ to: null, never: false });
  });

  it("says what decides", () => {
    expect(attendanceSourceText("department", "Operations")).toBe("their department, Operations");
    expect(attendanceSourceText(null, null)).toMatch(/everyone clocks in/);
  });
});

describe("pay for someone who doesn't clock in", () => {
  const OCT = { start: "2026-09-20", end: "2026-10-19" };
  const POLICY: PayPolicy = {
    standardShiftMinutes: 480,
    hourlyRateDivisorDays: 20,
    workDaysPerWeek: 5,
    ...POLICY_DEFAULTS,
  };
  const SALARY = 12_000_000n;
  const rate = {
    id: randomUUID(),
    payType: "monthly" as const,
    basic: 6_000_000n,
    housing: 3_600_000n,
    transport: 2_400_000n,
    otherAllowances: 0n,
    dailyRate: 0n,
    hourlyRate: 0n,
    effectiveFrom: "2025-01-01",
    effectiveTo: null,
  };
  const person = (over: Partial<EarningsWorker> = {}): EarningsWorker => ({
    workerId: "00000000-0000-4000-8000-000000000001",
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
    ...over,
  });
  const run = (w: EarningsWorker) =>
    computeEarnings(
      { period: OCT, holidays: [], defaultWorkDays: [1, 2, 3, 4, 5], worker: w },
      POLICY,
    );
  const total = (w: EarningsWorker) => sumKobo(run(w).lines.map((l) => l.amountKobo));
  const ALL = [{ from: OCT.start, to: OCT.end }];

  it("is the whole salary with no warning, off all cycle or from the middle of it", () => {
    for (const officeDays of [ALL, [{ from: "2026-10-05", to: OCT.end }]]) {
      const r = run(person({ officeDays }));
      expect(sumKobo(r.lines.map((l) => l.amountKobo))).toBe(SALARY);
      expect([...r.flags]).toEqual([]);
    }
  });

  it("ignores the shift pattern from before, and still pays the days worked before it", () => {
    // Rostered every day of the first fortnight, then off: no pattern is guessed from it.
    const shifts = Array.from({ length: 14 }, (_, i) => ({
      date: addDays(OCT.start, i),
      onLeave: false,
    }));
    const lines = shifts.slice(0, 10).map((s) => ({
      id: randomUUID(),
      workDate: s.date,
      workedMinutes: 480,
      otMinutes: 60,
      hasShift: true,
      projectId: null,
    }));
    const officeDays = [{ from: "2026-10-04", to: OCT.end }];
    const r = run(person({ shifts, lastRostered: "2026-10-03", lines, officeDays }));
    const pay = (code: string) =>
      sumKobo(r.lines.filter((l) => l.code === code).map((l) => l.amountKobo));
    expect(pay("basic") + pay("housing") + pay("transport")).toBe(SALARY);
    expect(pay("overtime")).toBeGreaterThan(0n);
  });

  it("works a joiner and a leaver out on the usual days, as for office staff", () => {
    for (const over of [{ startDate: "2026-10-05" }, { endDate: "2026-10-02" }]) {
      const plain = total(person(over));
      expect(plain).toBeGreaterThan(0n);
      expect(plain).toBeLessThan(SALARY);
      expect(total(person({ ...over, officeDays: ALL }))).toBe(plain);
    }
  });
});
