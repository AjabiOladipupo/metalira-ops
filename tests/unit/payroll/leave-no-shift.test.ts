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
import { workerAnomalies, workerPayslip } from "@/lib/payroll/run";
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
  /** Which days the answer is for; the whole leave when left out. */
  answerFor?: string[];
  /** The last day the roster was planned to. */
  until?: string;
  holidays?: string[];
}

function build(c: Case, pay: Pay, mode: "before" | "after" | "planned") {
  const startDate = c.start ?? "2025-01-06";
  const endDate = c.end ?? null;
  const planned = dates(
    startDate > "2026-08-20" ? startDate : "2026-08-20",
    c.until ?? endDate ?? NEXT_END,
  ).filter(c.plan);
  const onLeave = (d: string) => d >= c.leave.from && d <= c.leave.to;
  const kept = planned.filter((d) => !onLeave(d));
  const rostered = mode === "planned" ? planned : kept;
  const applies = mode !== "before";
  const judge = (answered: boolean) =>
    leaveDaysWithoutShift({
      ...{ from: OCT.start, to: OCT.end, asked: [c.leave], leave: [c.leave] },
      shifts: rostered,
      holidays: c.holidays ?? [],
      skip: [],
      rotationOn: c.rotation ? dates("2026-08-20", NEXT_END).filter(c.plan) : [],
      rotationOff: c.rotation ? dates("2026-08-20", NEXT_END).filter((d) => !c.plan(d)) : [],
      answeredOn: answered ? (c.answer ?? []) : [],
      answeredOff:
        answered && c.answer
          ? (c.answerFor ?? dates(c.leave.from, c.leave.to)).filter((d) => !c.answer!.includes(d))
          : [],
      usual: MON_FRI,
      perWeek: 5,
      startDate,
      endDate,
    });
  // As the database gives them: an answered day with what the rule says without the answer.
  const bare = new Map(judge(false).map((d) => [d.date, d]));
  const noShift: LeaveNoShiftInput[] = judge(true).map((d) => {
    const b = bare.get(d.date);
    return {
      ...d,
      applies: applies || d.how === "answer",
      ...(d.how === "answer" && b ? { instead: { how: b.how, working: b.working, applies } } : {}),
    };
  });
  const leave: LeaveInput = {
    requestId: ID,
    typeCode: pay === "paid" ? "annual" : "unpaid",
    counting: "working_days",
    startDate: c.leave.from,
    endDate: c.leave.to,
    payPercent: PERCENT[pay],
    payBelowService: false,
  } as LeaveInput;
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
    shifts: rostered
      .filter((d) => d >= OCT.start && d <= OCT.end)
      .map((date) => ({ date, onLeave: mode === "planned" && onLeave(date) })),
    // The read counts shifts leave took off as part of the roster.
    lastRostered: rostered.at(-1) ?? null,
    lines: [],
    arrears: [],
    leave: [leave],
    noShowDates: [],
    openLineCount: 0,
    ...(noShift.length > 0 ? { leaveNoShift: noShift } : {}),
  };
  return worker;
}

const run = (worker: EarningsWorker, holidays: string[] = []) =>
  computeEarnings({ period: OCT, holidays, defaultWorkDays: MON_FRI, worker }, POLICY);
const gross = (r: EarningsResult) => sumKobo(r.lines.map((l) => l.amountKobo));

function anomalies(worker: EarningsWorker, r: EarningsResult) {
  return workerAnomalies({
    workerId: worker.workerId,
    employmentType: worker.employmentType,
    startDate: worker.startDate,
    endDate: worker.endDate,
    period: OCT,
    taxState: "Lagos",
    pfaName: null,
    hasRsaPin: false,
    earningsFlags: r.flags,
    noShowDates: r.days.noShowDates,
    ...(r.days.leaveNoShift ? { leaveNoShift: r.days.leaveNoShift } : {}),
    leaveOverTaken: r.days.leaveOverTaken ?? [],
    leaveInCycle: r.days.leaveInCycle === true,
    payslip: null,
    bank: null,
    previousNetKobo: null,
    paidBefore: true,
    rules: NTA_2025_V2,
  });
}
const warnings = (worker: EarningsWorker, r: EarningsResult) =>
  anomalies(worker, r).filter((a) => ["leave_no_shift", "no_rostered_days"].includes(a.code));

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

describe("a changing week when the rota ends before the leave does", () => {
  const leave = { from: "2026-10-06", to: "2026-10-13" };
  const working = dates("2026-10-06", "2026-10-09");
  /** Everyone's order of planning, unanswered and then answered as each run asks. */
  const both = (c: Case) =>
    (["planned", "after"] as const).map((mode) => {
      const asked = build(c, "unpaid", mode);
      const days = (asked.leaveNoShift ?? []).map((d) => d.date);
      const r = run(asked);
      expect(r.days.leaveNoShift).toMatchObject({ unclear: true, dates: days });
      const [a] = warnings(asked, r);
      expect(describeAnomaly(a!.code, a!.detail, "Ada Obi").body).toContain("usual working days");
      return run(
        build(
          { ...c, answer: working.filter((d) => days.includes(d)), answerFor: days },
          "unpaid",
          mode,
        ),
      );
    });

  it("a leaver on 13 October: asks, and the answer pays the same either way", () => {
    const [first, second] = both({ end: "2026-10-13", leave, plan: fourFour });
    expect(gross(first!)).toBe(gross(second!));
    // 12 working days to 13 October, 4 of them leave, and 4 in what is left of the cycle: 8 of 16.
    expect(gross(second!)).toBe(naira(100_000));
    expect(second!.flags).not.toContain("leave_no_shift");
  });

  it("still employed, the rota planned only to 13 October: the same", () => {
    const [first, second] = both({ until: "2026-10-13", leave, plan: fourFour });
    expect(gross(first!)).toBe(gross(second!));
    // The same 12, and 4 usual days from 14 to 19 October: 12 of 16.
    expect(gross(second!)).toBe(naira(150_000));
  });
});

describe("an answer left behind", () => {
  it("decides only its own day once the rota is cut back: the days before it stay usual days", () => {
    const c: Case = {
      leave: { from: "2026-10-13", to: "2026-10-17" },
      plan: tueSat,
      until: "2026-10-03",
      answer: dates("2026-10-13", "2026-10-17"),
    };
    const r = run(build(c, "unpaid", "after"));
    // 10 shifts to 3 October, 6 usual days to 12 October, the 5 answered, and 19 October.
    expect(r.days.rostered).toBe(22);
    expect(gross(r)).toBe(naira(154_545.45));
  });
});

describe("a public holiday inside the leave that was a working day", () => {
  it("counts in the cycle's working days, never as leave: 3 of 16, by the rotation or an answer", () => {
    const c: Case = {
      leave: { from: "2026-10-06", to: "2026-10-13" },
      plan: fourFour,
      holidays: ["2026-10-08"],
    };
    const right = naira(162_500);
    expect(gross(run(build(c, "unpaid", "planned"), c.holidays))).toBe(right);
    expect(gross(run(build({ ...c, rotation: true }, "unpaid", "after"), c.holidays))).toBe(right);
    const answered = { ...c, answer: dates("2026-10-06", "2026-10-09") };
    expect(gross(run(build(answered, "unpaid", "after"), c.holidays))).toBe(right);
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

describe("several late leaves of one paid cycle", () => {
  const A = { from: "2026-09-29", to: "2026-10-03" };
  const B = { from: "2026-10-06", to: "2026-10-10" };
  const FIRST = "00000000-0000-4000-8000-0000000000b1";
  const SECOND = "00000000-0000-4000-8000-0000000000b2";
  interface Late {
    id: string;
    at: { from: string; to: string };
    percent: number;
    /** What an earlier run took for it. */
    taken?: bigint;
    known?: boolean;
  }
  const judged = (at: { from: string; to: string }) =>
    dates(at.from, at.to).map((date) => ({
      date,
      how: "weekly" as const,
      working: true,
      applies: true,
    }));
  /** The next run, with those leaves; the paid run had `rosteredDays` working days. */
  const next = (
    leaves: Late[],
    over: Partial<EarningsWorker> = {},
    rosteredDays = 10,
    { told = 0n, taxYear = 2026, afterTax = false } = {},
  ) => {
    const plan = dates("2026-08-20", NEXT_END).filter(tueSat);
    const { leaveNoShift: _none, ...rest } = build({ leave: A, plan: tueSat }, "unpaid", "after");
    void _none;
    const off = (d: string) => leaves.some((l) => l.at.from <= d && d <= l.at.to);
    return computeEarnings(
      {
        period: { start: "2026-10-20", end: NEXT_END },
        holidays: [],
        defaultWorkDays: MON_FRI,
        preTaxArrearsYear: taxYear,
        worker: {
          ...rest,
          leave: [],
          // As the database gives it: only once something was taken back.
          leaveCycles: leaves.some((l) => l.taken)
            ? [
                {
                  periodStart: OCT.start,
                  periodEnd: OCT.end,
                  rosteredDays,
                  shifts: plan
                    .filter((d) => d >= OCT.start && d <= OCT.end && !off(d))
                    .map((date) => ({ date, onLeave: false })),
                  toldKobo: told,
                  afterTax,
                  leave: leaves
                    .filter((l) => !l.known || l.percent < 100)
                    .map((l) => ({
                      requestId: l.id,
                      late: !l.known,
                      counting: "working_days" as const,
                      payPercent: l.percent,
                      payBelowService: false,
                      ...l.at,
                      takenKobo: l.taken ?? null,
                      leaveNoShift: judged(l.at),
                    })),
                },
              ]
            : [],
          shifts: plan.filter((d) => d >= "2026-10-20").map((date) => ({ date, onLeave: false })),
          lastRostered: plan.at(-1)!,
          leaveArrears: leaves
            .filter((l) => l.taken === undefined && l.percent < 100)
            .map((l) => ({
              requestId: l.id,
              typeCode: "unpaid",
              counting: "working_days" as const,
              payPercent: l.percent,
              payBelowService: false,
              periodStart: OCT.start,
              periodEnd: OCT.end,
              ...l.at,
              rosteredDays,
              shifts: plan
                .filter((d) => d >= OCT.start && d <= OCT.end && !off(d))
                .map((date) => ({ date, onLeave: false })),
              leaveNoShift: judged(l.at),
              others: leaves
                .filter((o) => o.id !== l.id)
                .map((o) => ({
                  requestId: o.id,
                  late: !o.known,
                  counting: "working_days" as const,
                  payPercent: o.percent,
                  payBelowService: false,
                  ...o.at,
                  takenKobo: o.taken ?? null,
                  leaveNoShift: judged(o.at),
                })),
            })),
          ...over,
        },
      },
      POLICY,
    );
  };
  const a = (over: Partial<Late> = {}): Late => ({ id: FIRST, at: A, percent: 0, ...over });
  const b = (over: Partial<Late> = {}): Late => ({ id: SECOND, at: B, percent: 0, ...over });
  const took = (r: EarningsResult) => naira(200_000) - gross(r);

  it("approved together: 5 of 20 days, twice", () => {
    expect(gross(next([a(), b()]))).toBe(naira(100_000));
  });

  it("one paid, or half paid: every late leave's days are in the 20", () => {
    expect(gross(next([a({ percent: 100 }), b()]))).toBe(naira(150_000));
    expect(gross(next([a({ percent: 50 }), b()]))).toBe(naira(125_000));
    expect(gross(next([a({ percent: 50 }), b({ percent: 50 })]))).toBe(naira(150_000));
  });

  it("the second a month later: the two together take what they take at once", () => {
    const first = took(next([a()]));
    // Alone it was 5 of 15 days.
    expect(first).toBe(naira(66_666.67));
    const second = next([a({ taken: first }), b()]);
    expect(first + took(second)).toBe(naira(100_000));
    expect(second.trace.find((t) => t.step === "leave_arrears")!.formula).toContain(
      "already taken for other leave of that cycle",
    );
    const half = took(next([a({ taken: first }), b({ percent: 50 })]));
    expect(first + half).toBe(naira(75_000));
  });

  it("leave the paid run took already counts the same way", () => {
    // 5 of 15 days: the run knew A, whose days were in its base.
    const r = next([a({ known: true, taken: naira(66_666.67) }), b()], {}, 15);
    expect(naira(66_666.67) + took(r)).toBe(naira(100_000));
  });

  it("never gives money back: at least ₦0, and it is settled", () => {
    const r = next([a({ taken: naira(120_000) }), b()]);
    expect(took(r)).toBe(0n);
    expect(r.deductions).toMatchObject([
      { amountKobo: 0n, label: expect.stringContaining("other leave") },
    ]);
  });

  it("one cancelled before the other is taken back is out of the base; after, it gives back what it took", () => {
    const first = took(next([a()]));
    const refund = {
      requestId: FIRST,
      ...A,
      periodStart: OCT.start,
      periodEnd: OCT.end,
      lines: [
        {
          code: "leave_deduction",
          label: "Unpaid leave, basic",
          amountKobo: -first,
          pensionable: true,
          taxable: true,
        },
      ],
    };
    // A was taken, then cancelled as B is approved: A comes back and B is 5 of 15.
    const swapped = next([b()], { leaveRefunds: [refund] as never });
    expect(first + took(swapped)).toBe(naira(66_666.67));
  });

  it("rounds the days together: never a kobo more than the pay for them", () => {
    const one = (id: string, day: string): Late => ({
      id,
      at: { from: day, to: day },
      percent: 0,
    });
    // 2 of 13 days of ₦200,000 is ₦30,769.23; each alone rounds up to ₦15,384.62.
    const pair = [one(FIRST, "2026-10-06"), one(SECOND, "2026-10-07")];
    expect(took(next(pair, {}, 11))).toBe(3_076_923n);
    const first = 1_538_462n;
    expect(took(next([{ ...pair[0]!, taken: first }, pair[1]!], {}, 11))).toBe(3_076_923n - first);
  });

  describe("too much already taken when the other leave is paid", () => {
    const first = naira(66_666.67);
    const over = (r: EarningsResult) => (r.days.leaveOverTaken ?? []).map((o) => o.kobo);

    it("says exactly how much to add, for full and part pay, and gives nothing back by itself", () => {
      const full = next([a({ taken: first }), b({ percent: 100 })]);
      expect(took(full)).toBe(0n);
      expect(full.days.leaveOverTaken).toEqual([
        { periodStart: OCT.start, periodEnd: OCT.end, kobo: naira(16_666.67), afterTax: false },
      ]);
      const most = next([a({ taken: first }), b({ percent: 75 })]);
      expect(took(most)).toBe(0n);
      expect(over(most)).toEqual([naira(4_166.67)]);
    });

    it("counts leave the paid run knew, and leave taken back on this run", () => {
      const known = a({ known: true, taken: first });
      expect(over(next([known, b({ percent: 100 })], {}, 15))).toEqual([naira(16_666.67)]);
      // A third leave, unpaid, uses it up: 10 of 5 + 15 days, less what was taken.
      const c: Late = {
        id: "00000000-0000-4000-8000-0000000000b3",
        at: { from: "2026-10-13", to: "2026-10-17" },
        percent: 0,
      };
      const r = next([a({ taken: first }), b({ percent: 100 }), c], {}, 5);
      expect(first + took(r)).toBe(naira(100_000));
      expect(over(r)).toEqual([]);
    });

    it("warns once: not again for what an approved run already said, only for more", () => {
      const said = naira(16_666.67);
      const paid = [a({ taken: first }), b({ percent: 100 })];
      expect(over(next(paid, {}, 10, { told: said }))).toEqual([]);
      expect(over(next(paid, {}, 10, { told: naira(4_166.67) }))).toEqual([naira(12_500)]);
    });

    it("says nothing when the amounts are right, or a few kobo out from rounding", () => {
      const both = [a({ taken: first }), b({ taken: naira(33_333.33) })];
      expect(over(next(both))).toEqual([]);
      const rounded = [a({ taken: naira(50_000.01) }), b({ taken: naira(50_000.01) })];
      expect(over(next(rounded))).toEqual([]);
    });

    it("is a warning that names them, the cycle and the naira", () => {
      const r = next([a({ taken: first }), b({ percent: 100 })]);
      const who = build({ leave: A, plan: tueSat }, "unpaid", "after");
      const found = anomalies(who, r).filter((x) => x.code === "leave_over_taken");
      expect(found).toEqual([
        {
          workerId: ID,
          code: "leave_over_taken",
          severity: "warning",
          detail: { period_start: OCT.start, period_end: OCT.end, amount_kobo: "1666667" },
        },
      ]);
      const text = describeAnomaly("leave_over_taken", found[0]!.detail, "Ada Obi");
      expect(text.title).toBe("₦16,666.67 too much taken back for leave · Ada Obi");
      expect(text.body).toContain("20 Sep to 19 Oct 2026");
      expect(text.body).toContain("add an earning adjustment of ₦16,666.67");
      const check =
        "First check it isn't already in this person's adjustments on this run (a reversed run's adjustments are copied across).";
      const pension = "Tick Counts toward pension if it came off basic, housing or transport.";
      expect(text.body).toContain(check);
      expect(text.body).toContain(pension);
      // Taken after tax, it never lowered the pension base.
      const late = next([a({ taken: first }), b({ percent: 100 })], {}, 10, { afterTax: true });
      const [warned] = anomalies(who, late).filter((x) => x.code === "leave_over_taken");
      expect(warned!.detail).toMatchObject({ amount_kobo: "1666667", after_tax: true });
      const said = describeAnomaly("leave_over_taken", warned!.detail, "Ada Obi");
      expect(said.body).toContain(check);
      expect(said.body).not.toContain("pension");
    });
  });

  it("the same when the first was taken after tax, or partly carried to later runs", () => {
    // A later tax year: both come off after tax.
    const afterTax = next([a()], {}, 10, { taxYear: 2027 });
    expect(took(afterTax)).toBe(0n);
    const first = afterTax.deductions![0]!.amountKobo;
    expect(first).toBe(naira(66_666.67));
    const second = next([a({ taken: first }), b()], {}, 10, { taxYear: 2027 });
    expect(first + second.deductions![0]!.amountKobo).toBe(naira(100_000));

    // Pay of ₦40,000 now can't bear it all: taken plus carried is what the next one counts.
    const old = build({ leave: A, plan: tueSat }, "unpaid", "after").payRates[0]!;
    const payRates = [
      { ...old, effectiveTo: "2026-10-19" },
      {
        ...old,
        id: FIRST,
        basic: naira(20_000),
        housing: naira(12_000),
        transport: naira(8_000),
        effectiveFrom: "2026-10-20",
      },
    ];
    const low = next([a()], { payRates });
    const slip = workerPayslip(
      {
        employmentType: "permanent",
        earnings: low,
        adjustments: [],
        nhfOptIn: false,
        annualRentKobo: 0n,
        carriedDeductionKobo: 0n,
      },
      NTA_2025_V2,
      { itfApplies: false, ruleSetId: "test" },
    );
    const cut = -sumKobo(
      slip.lines.filter((l) => l.code === "leave_deduction").map((l) => l.amountKobo),
    );
    expect(slip.carriedForwardKobo > 0n).toBe(true);
    expect(cut + slip.carriedForwardKobo).toBe(naira(66_666.67));
    const rest = next([a({ taken: cut + slip.carriedForwardKobo }), b()]);
    expect(cut + slip.carriedForwardKobo + took(rest)).toBe(naira(100_000));
    expect(rest.days.leaveOverTaken).toBeUndefined();
  });

  it("someone who joined in that cycle is told to settle it by hand", () => {
    const r = next([a(), b()], { startDate: "2026-09-25" });
    expect(took(r)).toBe(0n);
    expect(r.days.leaveNoShift).toMatchObject({
      late: [],
      latePart: [...dates(A.from, A.to), ...dates(B.from, B.to)],
    });
    const text = describeAnomaly(
      "leave_no_shift",
      { late_part: r.days.leaveNoShift!.latePart },
      "Ada Obi",
    );
    expect(text.title).toBe("10 leave days with no shift · Ada Obi");
    expect(text.body).toContain("add an earning adjustment");
    expect(text.body).not.toContain("Say which were working days");
  });
});
