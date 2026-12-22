/**
 * Slice 12.10 through the real engine: ₦200,000 a month, Tuesday to Saturday, the pay cycle 20
 * September to 19 October 2026 and the next one planned too. Leave approved before the shifts were
 * planned leaves those days with none. "Before" is the pay before this slice (`applies: false`),
 * "after" with the rule in force, and "planned first" the same leave approved after the shifts:
 * the order must not change the pay.
 */
import { describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { leaveDaysWithoutShift } from "@/lib/leave/no-shift";
import { sumKobo } from "@/lib/money";
import { describeAnomaly } from "@/lib/payroll/anomaly-text";
import {
  computeEarnings,
  POLICY_DEFAULTS,
  type EarningsResult,
  type EarningsWorker,
  type PayPolicy,
} from "@/lib/payroll/earnings";
import type { LeaveInput, LeaveNoShiftInput } from "@/lib/payroll/inputs";
import { workerAnomalies } from "@/lib/payroll/run";
import { NTA_2025_V2 } from "@/lib/payroll/rule-set";

const OCT = { start: "2026-09-20", end: "2026-10-19" };
const NEXT_END = "2026-11-19";
const MON_FRI = [1, 2, 3, 4, 5];
const TUE_SAT = [2, 3, 4, 5, 6];
const POLICY: PayPolicy = {
  standardShiftMinutes: 480,
  hourlyRateDivisorDays: 20,
  workDaysPerWeek: 5,
  ...POLICY_DEFAULTS,
};
const ID = "00000000-0000-4000-8000-0000000000a1";
const naira = (n: number) => BigInt(Math.round(n * 100));
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() || 7;
const dates = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

type Pay = "paid" | "half" | "unpaid";
const PERCENT: Record<Pay, number> = { paid: 100, half: 50, unpaid: 0 };

interface Case {
  start?: string;
  end?: string;
  leave: { from: string; to: string };
  plan: (d: string) => boolean;
  rotation?: boolean;
  answer?: string[];
}

function build(c: Case, pay: Pay, mode: "before" | "after" | "planned") {
  const startDate = c.start ?? "2025-01-06";
  const endDate = c.end ?? null;
  const planned = dates(
    startDate > "2026-08-20" ? startDate : "2026-08-20",
    endDate ?? NEXT_END,
  ).filter(c.plan);
  const onLeave = (d: string) => d >= c.leave.from && d <= c.leave.to;
  const kept = planned.filter((d) => !onLeave(d));
  const noShift: LeaveNoShiftInput[] =
    mode === "planned"
      ? []
      : leaveDaysWithoutShift({
          ...{ from: OCT.start, to: OCT.end, asked: [c.leave], leave: [c.leave] },
          shifts: kept,
          holidays: [],
          skip: [],
          rotationOn: c.rotation ? dates("2026-08-20", NEXT_END).filter(c.plan) : [],
          rotationOff: c.rotation ? dates("2026-08-20", NEXT_END).filter((d) => !c.plan(d)) : [],
          answeredOn: c.answer ?? [],
          answeredOff: c.answer
            ? dates(c.leave.from, c.leave.to).filter((d) => !c.answer!.includes(d))
            : [],
          usual: MON_FRI,
          perWeek: 5,
          startDate,
          endDate,
        }).map((d) => ({ ...d, applies: mode === "after" || d.how === "answer" }));
  const leave: LeaveInput = {
    requestId: ID,
    typeCode: pay === "paid" ? "annual" : "unpaid",
    counting: "working_days",
    startDate: c.leave.from,
    endDate: c.leave.to,
    payPercent: PERCENT[pay],
    payBelowService: false,
  } as LeaveInput;
  const shifts = mode === "planned" ? planned : kept;
  const worker: EarningsWorker = {
    workerId: ID,
    employmentType: "permanent",
    startDate,
    endDate,
    usualWorkDays: null,
    payRates: [
      {
        id: ID,
        payType: "monthly",
        basic: naira(100_000),
        housing: naira(60_000),
        transport: naira(40_000),
        otherAllowances: 0n,
        dailyRate: 0n,
        hourlyRate: 0n,
        effectiveFrom: "2025-01-01",
        effectiveTo: null,
      },
    ],
    shifts: shifts
      .filter((d) => d >= OCT.start && d <= OCT.end)
      .map((date) => ({ date, onLeave: mode === "planned" && onLeave(date) })),
    // The read counts shifts leave took off as part of the roster.
    lastRostered: (mode === "planned" ? planned : kept).at(-1) ?? null,
    lines: [],
    arrears: [],
    leave: [leave],
    noShowDates: [],
    openLineCount: 0,
    ...(noShift.length > 0 ? { leaveNoShift: noShift } : {}),
  };
  return worker;
}

const run = (worker: EarningsWorker) =>
  computeEarnings({ period: OCT, holidays: [], defaultWorkDays: MON_FRI, worker }, POLICY);
const gross = (r: EarningsResult) => sumKobo(r.lines.map((l) => l.amountKobo));

function warnings(worker: EarningsWorker, r: EarningsResult) {
  return workerAnomalies({
    workerId: worker.workerId,
    employmentType: worker.employmentType,
    startDate: worker.startDate,
    endDate: worker.endDate,
    period: { ...OCT, payDate: "2026-10-22" },
    taxState: "Lagos",
    pfaName: null,
    hasRsaPin: false,
    earningsFlags: r.flags,
    noShowDates: r.days.noShowDates,
    ...(r.days.leaveNoShift ? { leaveNoShift: r.days.leaveNoShift } : {}),
    leaveInCycle: r.days.leaveInCycle === true,
    payslip: null,
    bank: null,
    previousNetKobo: null,
    paidBefore: true,
    rules: NTA_2025_V2,
  }).filter((a) => ["leave_no_shift", "no_rostered_days"].includes(a.code));
}

const tueSat = (d: string) => TUE_SAT.includes(dow(d));
// 4 on, 4 off: working 6 to 9 October, off 10 to 13.
const fourFour = (d: string) => {
  const n = Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse("2026-10-06T00:00:00Z")) / 864e5);
  return ((n % 8) + 8) % 8 < 4;
};

/** [name, case, today, right] with naira for paid, half and unpaid. */
const TABLE: [string, Case, [number, number, number], [number, number, number]][] = [
  [
    "6 to 10 October",
    { leave: { from: "2026-10-06", to: "2026-10-10" }, plan: tueSat },
    [200_000, 200_000, 200_000],
    [200_000, 175_000, 150_000],
  ],
  [
    "the whole cycle",
    { leave: { from: OCT.start, to: OCT.end }, plan: tueSat },
    [0, 0, 0],
    [200_000, 100_000, 0],
  ],
  [
    "joined 5 October, leave 13 to 17",
    { start: "2026-10-05", leave: { from: "2026-10-13", to: "2026-10-17" }, plan: tueSat },
    [66_666.67, 66_666.67, 66_666.67],
    [100_000, 75_000, 50_000],
  ],
  [
    "joined 12 October, leave 13 to 17",
    { start: "2026-10-12", leave: { from: "2026-10-13", to: "2026-10-17" }, plan: tueSat },
    [0, 0, 0],
    [50_000, 25_000, 0],
  ],
  [
    "left 10 October, leave 29 September to 3 October",
    { end: "2026-10-10", leave: { from: "2026-09-29", to: "2026-10-03" }, plan: tueSat },
    [133_333.33, 133_333.33, 133_333.33],
    [150_000, 125_000, 100_000],
  ],
];

describe("the owner's cases, ₦200,000 a month", () => {
  for (const [name, c, before, after] of TABLE) {
    for (const [i, pay] of (["paid", "half", "unpaid"] as const).entries()) {
      it(`${name}, ${pay}: ₦${before[i]} becomes ₦${after[i]}, whichever came first`, () => {
        expect(gross(run(build(c, pay, "before")))).toBe(naira(before[i]!));
        const now = run(build(c, pay, "after"));
        expect(gross(now)).toBe(naira(after[i]!));
        expect(gross(run(build(c, pay, "planned")))).toBe(naira(after[i]!));
        expect(now.flags).not.toContain("leave_no_shift");
        expect(now.flags).not.toContain("no_rostered_days");
      });
    }
  }

  it("4 on, 4 off, unpaid 6 to 13 October: ₦150,000 by the rotation or an answer, never guessed", () => {
    const c: Case = { leave: { from: "2026-10-06", to: "2026-10-13" }, plan: fourFour };
    const right = gross(run(build(c, "unpaid", "planned")));
    expect(gross(run(build(c, "unpaid", "before")))).toBe(naira(200_000));
    const asked = run(build(c, "unpaid", "after"));
    expect(gross(asked)).toBe(naira(200_000));
    expect(asked.days.leaveNoShift).toMatchObject({ unclear: true, wholeCycle: false });
    expect(gross(run(build({ ...c, rotation: true }, "unpaid", "after")))).toBe(right);
    const answered = { ...c, answer: dates("2026-10-06", "2026-10-09") };
    expect(gross(run(build(answered, "unpaid", "after")))).toBe(right);
    // Under the old rule too: an answer counts from the day it is given.
    expect(gross(run(build(answered, "unpaid", "before")))).toBe(right);
    // 4 leave days of 16 working days.
    expect(right).toBe(naira(150_000));
  });

  it("a leaver's last days on leave: Tuesday to Saturday, not the usual Monday to Friday", () => {
    const c: Case = {
      end: "2026-10-10",
      leave: { from: "2026-10-06", to: "2026-10-10" },
      plan: tueSat,
    };
    for (const pay of ["paid", "half", "unpaid"] as const) {
      expect(gross(run(build(c, pay, "after")))).toBe(gross(run(build(c, pay, "planned"))));
    }
    expect(gross(run(build(c, "half", "after")))).toBe(naira(125_000));
    expect(gross(run(build(c, "unpaid", "after")))).toBe(naira(100_000));
  });
});

describe("the answer's effect on pay", () => {
  it("is on the payslip's steps: with the answer less without it", () => {
    const c: Case = {
      leave: { from: "2026-10-06", to: "2026-10-13" },
      plan: fourFour,
      answer: dates("2026-10-06", "2026-10-09"),
    };
    const w = build(c, "unpaid", "before");
    w.leaveNoShift = w.leaveNoShift!.map((d) => ({
      ...d,
      instead: { how: "unclear" as const, working: false, applies: false },
    }));
    const step = run(w).trace.find((t) => t.step === "leave_no_shift_answer")!;
    expect(step.valueKobo).toBe(-naira(50_000));
    expect(step.label).toContain("4 working days, 6 to 9 Oct");
  });
});

describe("the warning, before the rule starts", () => {
  const c = TABLE[0]![1];

  it("asks about unpaid and part-paid leave, not about paid leave in a whole cycle's work", () => {
    for (const pay of ["half", "unpaid"] as const) {
      const w = build(c, pay, "before");
      const [a] = warnings(w, run(w));
      expect(a).toMatchObject({
        code: "leave_no_shift",
        severity: "warning",
        detail: { days: 5, dates: dates("2026-10-06", "2026-10-10") },
      });
      const text = describeAnomaly(a!.code, a!.detail, "Ada Obi");
      expect(text.title).toBe("5 leave days with no shift · Ada Obi");
      expect(text.body).toContain("6 to 10 Oct");
      expect(text.body).toContain("acknowledge to leave it as it is");
    }
    const paid = build(c, "paid", "before");
    expect(warnings(paid, run(paid))).toEqual([]);
  });

  it("asks about paid leave for someone who joins or leaves in the cycle", () => {
    for (const i of [2, 4]) {
      const w = build(TABLE[i]![1], "paid", "before");
      expect(warnings(w, run(w)).map((a) => a.code)).toEqual(["leave_no_shift"]);
    }
  });

  it("a whole cycle on leave asks and no longer blocks the company's run", () => {
    for (const pay of ["paid", "half", "unpaid"] as const) {
      const w = build(TABLE[1]![1], pay, "before");
      const [a, ...rest] = warnings(w, run(w));
      expect(rest).toEqual([]);
      expect(a).toMatchObject({ severity: "warning", detail: { whole_cycle: true } });
      expect(describeAnomaly(a!.code, a!.detail, "Ada Obi").body).toContain("pays no salary");
    }
  });
});

describe("the warning, once the rule is in force", () => {
  it("is only for days nobody can tell", () => {
    for (const [, c] of TABLE) {
      for (const pay of ["paid", "half", "unpaid"] as const) {
        const w = build(c, pay, "after");
        expect(warnings(w, run(w))).toEqual([]);
      }
    }
    const w = build(
      { leave: { from: "2026-10-06", to: "2026-10-13" }, plan: fourFour },
      "paid",
      "after",
    );
    const [a] = warnings(w, run(w));
    expect(a).toMatchObject({ severity: "warning", detail: { days: 8, unclear: true } });
    expect(describeAnomaly(a!.code, a!.detail, "Ada Obi").body).toContain("doesn't guess");
  });

  it("an answer that no day was a working day clears it", () => {
    const w = build(
      { leave: { from: "2026-10-06", to: "2026-10-13" }, plan: fourFour, answer: [] },
      "unpaid",
      "after",
    );
    const r = run(w);
    expect(warnings(w, r)).toEqual([]);
    expect(gross(r)).toBe(naira(200_000));
  });

  it("no working days for another reason still blocks, and says when they were on leave", () => {
    const w = build(TABLE[0]![1], "unpaid", "after");
    const none = { ...w, shifts: [], leaveNoShift: [] };
    const [a] = warnings(none, run(none));
    expect(a).toMatchObject({
      code: "no_rostered_days",
      severity: "blocking",
      detail: { on_leave: true },
    });
    expect(describeAnomaly(a!.code, a!.detail, "Ada Obi").body).toContain("approved leave");
  });
});

describe("leave approved after its cycle was paid", () => {
  const lateLeave = { from: "2026-10-06", to: "2026-10-10" };
  const NOV = { start: "2026-10-20", end: NEXT_END };
  const november = (over: Record<string, unknown>, applies: boolean, how: "weekly" | "unclear") => {
    const plan = dates("2026-08-20", NEXT_END).filter(tueSat);
    const base = build({ leave: lateLeave, plan: tueSat }, "unpaid", "after");
    const { leaveNoShift: _none, ...rest } = base;
    void _none;
    return computeEarnings(
      {
        period: NOV,
        holidays: [],
        defaultWorkDays: MON_FRI,
        preTaxArrearsYear: 2026,
        worker: {
          ...rest,
          leave: [],
          shifts: plan.filter((d) => d >= NOV.start).map((date) => ({ date, onLeave: false })),
          lastRostered: plan.at(-1)!,
          leaveArrears: [
            {
              requestId: ID,
              typeCode: "unpaid",
              counting: "working_days",
              payPercent: 0,
              payBelowService: false,
              periodStart: OCT.start,
              periodEnd: OCT.end,
              from: lateLeave.from,
              to: lateLeave.to,
              // The posted run's base: those 5 days were days off in it.
              rosteredDays: 15,
              shifts: plan
                .filter(
                  (d) => d >= OCT.start && d <= OCT.end && (d < lateLeave.from || d > lateLeave.to),
                )
                .map((date) => ({ date, onLeave: false })),
              leaveNoShift: dates(lateLeave.from, lateLeave.to).map((date) => ({
                date,
                how,
                working: how === "weekly",
                applies,
              })),
              ...over,
            },
          ] as never,
        },
      },
      POLICY,
    );
  };

  it("takes the days back on the base they join: 5 of 20, ₦50,000", () => {
    const r = november({}, true, "weekly");
    expect(gross(r)).toBe(naira(150_000));
    expect(r.flags).not.toContain("leave_no_shift");
  });

  it("of a cycle before the rule: nothing is taken back, and the run asks", () => {
    const r = november({}, false, "weekly");
    expect(gross(r)).toBe(naira(200_000));
    expect(r.days.leaveNoShift?.late).toEqual(dates(lateLeave.from, lateLeave.to));
  });

  it("an unclear week asks too", () => {
    const r = november({}, true, "unclear");
    expect(gross(r)).toBe(naira(200_000));
    expect(r.flags).toContain("leave_no_shift");
  });
});
