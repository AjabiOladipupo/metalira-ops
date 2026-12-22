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
import { zeroApprovedDayIds } from "@/lib/payroll/checks";
import {
  computeEarnings,
  POLICY_DEFAULTS,
  type EarningsWorker,
  type PayPolicy,
} from "@/lib/payroll/earnings";
import { SETTINGS_MORE, sectionInWords } from "@/lib/settings-sections";
import { sayWith } from "@/lib/words";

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
    // Slice 12.5: the company's own words, and today's text with none chosen.
    const say = sayWith({ place: "outlet", people: "workers", clientSites: false });
    expect(attendanceSourceText("site", "Ikeja", say)).toBe("their outlet, Ikeja");
    expect(attendanceSourceText("category", "Intern", say)).toBe("their worker category, Intern");
    expect(attendanceSourceText("site", "Ikeja")).toBe("their office, Ikeja");
    expect(attendanceSourceText("category", null)).toBe("their staff category");
    const card = SETTINGS_MORE.find((s) => s.href === "/app/settings/attendance")!;
    expect(sectionInWords(card, say).body).toContain("worker category or outlet, from a date");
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

describe("pay in naira, cycle 20 Nov to 19 Dec (money review of PR #273)", () => {
  const NOV = { start: "2026-11-20", end: "2026-12-19" };
  const POLICY: PayPolicy = {
    standardShiftMinutes: 480,
    hourlyRateDivisorDays: 20,
    workDaysPerWeek: 5,
    ...POLICY_DEFAULTS,
  };
  type Rate = EarningsWorker["payRates"][number];
  const monthly = (naira: number, from = "2025-01-01", to: string | null = null): Rate => ({
    id: randomUUID(),
    payType: "monthly",
    basic: BigInt(naira) * 100n,
    housing: 0n,
    transport: 0n,
    otherAllowances: 0n,
    dailyRate: 0n,
    hourlyRate: 0n,
    effectiveFrom: from,
    effectiveTo: to,
  });
  const daily = (naira: number, from: string, to: string | null = null): Rate => ({
    ...monthly(0, from, to),
    payType: "daily",
    dailyRate: BigInt(naira) * 100n,
  });
  const ALL = [{ from: NOV.start, to: NOV.end }];
  const kobo = (over: Partial<EarningsWorker>) =>
    sumKobo(
      computeEarnings(
        {
          period: NOV,
          holidays: [],
          defaultWorkDays: [1, 2, 3, 4, 5],
          worker: {
            workerId: "00000000-0000-4000-8000-000000000001",
            employmentType: "permanent",
            startDate: "2025-01-06",
            endDate: null,
            usualWorkDays: null,
            payRates: [monthly(200_000)],
            shifts: [],
            lastRostered: null,
            lines: [],
            arrears: [],
            leave: [],
            noShowDates: [],
            openLineCount: 0,
            ...over,
          },
        },
        POLICY,
      ).lines.map((l) => l.amountKobo),
    );
  const span = (from: string, to: string, weekdays: number[]) => {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (weekdays.includes(new Date(`${d}T00:00:00Z`).getUTCDay() || 7)) out.push(d);
    }
    return out;
  };
  const rostered = (dates: string[]) => dates.map((date) => ({ date, onLeave: false }));
  const worked = (dates: string[]) =>
    dates.map((workDate) => ({
      id: randomUUID(),
      workDate,
      workedMinutes: 480,
      otMinutes: 0,
      hasShift: true,
      projectId: null,
    }));

  it("off all cycle is the whole salary", () => {
    expect(kobo({ officeDays: ALL })).toBe(20_000_000n);
  });

  it("works joiners and leavers out on the usual days", () => {
    expect(kobo({ startDate: "2026-12-01", officeDays: ALL })).toBe(13_333_333n);
    expect(kobo({ endDate: "2026-12-11", officeDays: ALL })).toBe(15_238_095n);
  });

  it("pays a leaver with a six-day roster before they were off as if never off", () => {
    const days = span("2026-11-20", "2026-11-30", [1, 2, 3, 4, 5, 6]);
    const over = {
      endDate: "2026-12-11",
      shifts: rostered(days),
      lastRostered: "2026-11-30",
      lines: worked(days),
    };
    const off = kobo({ ...over, officeDays: [{ from: "2026-12-01", to: NOV.end }] });
    expect(off).toBe(kobo(over));
    expect(off).toBe(15_400_000n);
  });

  it("takes off five days of unpaid leave", () => {
    expect(
      kobo({
        officeDays: ALL,
        leave: [
          {
            requestId: randomUUID(),
            typeCode: "unpaid",
            counting: "working_days",
            startDate: "2026-12-07",
            endDate: "2026-12-11",
            payPercent: 0,
            payBelowService: null,
          },
        ],
      }),
    ).toBe(15_238_095n);
  });

  it("follows a raise, and a move between monthly and daily pay, in the middle", () => {
    expect(
      kobo({
        officeDays: ALL,
        payRates: [monthly(200_000, "2025-01-01", "2026-11-30"), monthly(300_000, "2026-12-01")],
      }),
    ).toBe(26_666_667n);
    const after = span("2026-12-01", NOV.end, [1, 2, 3, 4, 5]);
    expect(
      kobo({
        officeDays: [{ from: NOV.start, to: "2026-11-30" }],
        payRates: [monthly(200_000, "2025-01-01", "2026-11-30"), daily(10_000, "2026-12-01")],
        lines: worked(after),
      }),
    ).toBe(20_666_667n);
    const before = span(NOV.start, "2026-11-30", [1, 2, 3, 4, 5]);
    expect(
      kobo({
        officeDays: [{ from: "2026-12-01", to: NOV.end }],
        payRates: [daily(10_000, "2025-01-01", "2026-11-30"), monthly(200_000, "2026-12-01")],
        lines: worked(before),
      }),
    ).toBe(20_333_333n);
  });

  it("pays a Saturday shift worked on the day of the move once (M1)", () => {
    // Tuesday to Saturday; the category becomes one that is off on Saturday 5 December, and the
    // database leaves that day out because the shift is still held.
    const days = span(NOV.start, "2026-12-05", [2, 3, 4, 5, 6]);
    const over = { shifts: rostered(days), lines: worked(days) };
    expect(
      kobo({
        ...over,
        lastRostered: "2026-12-05",
        officeDays: [{ from: "2026-12-06", to: NOV.end }],
      }),
    ).toBe(20_000_000n);
    // What it was before the fix.
    expect(
      kobo({
        ...over,
        lastRostered: "2026-12-04",
        officeDays: [{ from: "2026-12-05", to: NOV.end }],
      }),
    ).toBe(21_000_000n);
  });
});

describe("the 'paid with no approved day' check", () => {
  it("leaves out someone off for the whole employed part of the cycle", () => {
    const period = { start: "2026-11-20", end: "2026-12-19" };
    const base = { lines: [], startDate: "2025-01-06", endDate: null };
    const ids = (w: object) =>
      zeroApprovedDayIds(["w"], [{ workerId: "w", ...base, ...w }], period);
    const from = (d: string) => [{ from: d, to: period.end }];
    expect(ids({})).toEqual(["w"]);
    expect(ids({ attendanceOff: from(period.start) })).toEqual([]);
    expect(ids({ attendanceOff: from("2026-12-01") })).toEqual(["w"]);
    expect(ids({ startDate: "2026-12-01", attendanceOff: from("2026-12-01") })).toEqual([]);
    expect(
      ids({ endDate: "2026-12-04", attendanceOff: [{ from: period.start, to: "2026-12-04" }] }),
    ).toEqual([]);
  });
});
