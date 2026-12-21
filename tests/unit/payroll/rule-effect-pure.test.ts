/**
 * Slice 11.12 (Phase 11 R17): the pure parts of "what would this rule have cost?":
 * comparing two runs worker by worker, the headline sentence, who sees which rows, the drift
 * note, the attendance day rule and the what-if helpers. The engine itself is in
 * rule-effect-engine.test.ts.
 */
import { describe, expect, it } from "vitest";

import {
  attendanceEffect,
  dayUnderGrace,
  flagSentence,
  type AttendanceDay,
} from "@/lib/attendance-effect";
import {
  EFFECT_ROW_CAP,
  compareCosts,
  driftNote,
  effectHeadline,
  effectView,
  periodText,
} from "@/lib/payroll/rule-effect";
import { applyWorkedMinutes, whatIfHolidayRates } from "@/lib/payroll/what-if";
import { parsePayrollInputs } from "@/lib/payroll/inputs";

const PERIOD = { start: "2026-09-20", end: "2026-10-19" };
const costs = (rows: Record<string, bigint>) => new Map(Object.entries(rows));

describe("compareCosts", () => {
  it("sums to the kobo and lists only workers whose cost changes, biggest change first", () => {
    const c = compareCosts(
      costs({ a: 1_000_000n, b: 2_000_000n, c: 3_000_000n }),
      costs({ a: 1_037_500n, b: 2_000_000n, c: 2_999_900n }),
    );
    expect(c.beforeTotalKobo).toBe(6_000_000n);
    expect(c.afterTotalKobo).toBe(6_037_400n);
    expect(c.totalDeltaKobo).toBe(37_400n);
    expect(c.changed.map((x) => [x.workerId, x.deltaKobo])).toEqual([
      ["a", 37_500n],
      ["c", -100n],
    ]);
    expect(c.peopleInRun).toBe(3);
  });

  it("breaks ties by worker id so the order never moves", () => {
    const c = compareCosts(costs({ b: 0n, a: 0n }), costs({ b: 100n, a: 100n }));
    expect(c.changed.map((x) => x.workerId)).toEqual(["a", "b"]);
  });

  it("counts a worker on one side only from or to ₦0", () => {
    const c = compareCosts(costs({ a: 500n }), costs({ a: 500n, b: 700n }));
    expect(c.totalDeltaKobo).toBe(700n);
    expect(c.changed).toHaveLength(1);
  });
});

describe("effectHeadline", () => {
  const period = PERIOD;
  const head = (delta: bigint, n: number) =>
    effectHeadline(
      { totalDeltaKobo: delta, changed: Array.from({ length: n }, () => ({}) as never) },
      period,
    );

  it("says more, with the amount and the people", () => {
    expect(head(375_000n, 1)).toBe(
      "If this rule had been in force for the whole of the last released payroll (20 Sep 2026 to 19 Oct 2026), it would have cost ₦3,750.00 more (1 person).",
    );
  });
  it("says less", () => {
    expect(head(-12_050n, 3)).toBe(
      "If this rule had been in force for the whole of the last released payroll (20 Sep 2026 to 19 Oct 2026), it would have cost ₦120.50 less (3 people).",
    );
  });
  it("says the same when no one's pay changes", () => {
    expect(head(0n, 0)).toBe(
      "If this rule had been in force for the whole of the last released payroll (20 Sep 2026 to 19 Oct 2026), it would have cost the same. No one's pay changes.",
    );
  });
  it("says so when changes cancel out", () => {
    expect(head(0n, 2)).toContain("cost the same in total, but the pay of 2 people would change.");
  });
  it("formats the period", () => {
    expect(periodText(PERIOD)).toBe("20 Sep 2026 to 19 Oct 2026");
  });
});

describe("effectView", () => {
  const comparison = compareCosts(
    costs(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`w${i}`, 100_000n]))),
    costs(
      Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [`w${i}`, 100_000n + BigInt(i + 1) * 100n]),
      ),
    ),
  );
  const names = new Map(Array.from({ length: 30 }, (_, i) => [`w${i}`, `Worker ${i}`]));

  it("lists per-worker rows, capped, for roles that see pay", () => {
    const v = effectView({ comparison, period: PERIOD, names });
    if (v.kind !== "effect") throw new Error("expected an effect");
    expect(v.peopleAffected).toBe(30);
    expect(v.rows).toHaveLength(EFFECT_ROW_CAP);
    expect(v.moreRows).toBe(30 - EFFECT_ROW_CAP);
    expect(v.rows?.[0]).toEqual({
      name: "Worker 29",
      before: "₦1,000.00",
      after: "₦1,030.00",
      change: "+₦30.00",
    });
  });

  it("gives no rows and no names to anyone who doesn't see pay", () => {
    const v = effectView({ comparison, period: PERIOD, names: null });
    if (v.kind !== "effect") throw new Error("expected an effect");
    expect(v.rows).toBeNull();
    expect(v.moreRows).toBe(0);
    expect(JSON.stringify(v)).not.toContain("Worker 29");
  });

  it("shows a negative change with a minus sign", () => {
    const v = effectView({
      comparison: compareCosts(costs({ a: 1_000n }), costs({ a: 700n })),
      period: PERIOD,
      names: new Map([["a", "Ada"]]),
    });
    if (v.kind !== "effect") throw new Error("expected an effect");
    expect(v.rows?.[0]?.change).toBe("-₦3.00");
  });
});

describe("driftNote", () => {
  it("is silent when today's records equal what was released", () => {
    expect(driftNote(1_000_000n, 1_000_000n)).toBeNull();
  });
  it("names the difference and says it isn't the rule's", () => {
    const note = driftNote(1_000_000n, 1_002_500n)!;
    expect(note).toContain("₦25.00 more than the ₦10,000.00 that was released");
    expect(note).toContain("isn't caused by the rule");
  });
});

describe("the attendance day rule", () => {
  const day = (over: Partial<AttendanceDay>): AttendanceDay => ({
    id: "d1",
    workerId: "w1",
    status: "approved",
    wasLate: false,
    workedMinutes: 360,
    delayMinutes: 5,
    ...over,
  });

  it("a clock-in within the grace counts from the rostered start; beyond it, from the clock-in", () => {
    // 5 minutes after the start with a 10-minute grace: on time, 360 worked.
    const a = dayUnderGrace(day({}), 10, 0)!;
    expect(a).toMatchObject({
      lateNow: false,
      lateProposed: true,
      workedNow: 360,
      workedProposed: 355,
    });
  });

  it("works back from a late day to what it would hold with a longer grace", () => {
    // Late by 20 minutes, stored 340 worked (360 less 20); a 30-minute grace pays all 360.
    const a = dayUnderGrace(day({ wasLate: true, workedMinutes: 340, delayMinutes: 20 }), 10, 30)!;
    expect(a).toMatchObject({
      lateNow: true,
      lateProposed: false,
      workedNow: 340,
      workedProposed: 360,
    });
  });

  it("leaves a day holding no minutes as stored (it may have no clock-out) but still flags it", () => {
    const a = dayUnderGrace(day({ workedMinutes: 0, delayMinutes: 20 }), 10, 30)!;
    expect(a).toMatchObject({
      lateNow: true,
      lateProposed: false,
      workedNow: 0,
      workedProposed: 0,
    });
  });

  it("can't judge a day with no delay (no clock-in, no shift, corrected minutes)", () => {
    expect(dayUnderGrace(day({ delayMinutes: null }), 10, 0)).toBeNull();
  });

  it("totals the flags, the people and the minutes only for days whose minutes move", () => {
    const e = attendanceEffect(
      [
        day({ id: "a", workerId: "w1" }),
        day({ id: "b", workerId: "w1", delayMinutes: 0 }),
        day({ id: "c", workerId: "w2", wasLate: true, workedMinutes: 340, delayMinutes: 20 }),
        day({ id: "x", workerId: "w3", delayMinutes: null }),
      ],
      10,
      0,
    );
    expect(e.judged).toBe(3);
    expect(e.newlyLate).toBe(1); // a: 5 minutes is late under 0, on time under 10
    expect(e.noLongerLate).toBe(0);
    expect(e.peopleWithFlagChange).toBe(1);
    expect([...e.proposedMinutes]).toEqual([["a", 355]]);
    expect(e.nowMinutes.size).toBe(0);
  });

  it("writes the flag sentence", () => {
    expect(
      flagSentence(
        { noLongerLate: 0, newlyLate: 3, peopleWithFlagChange: 1, judged: 40 },
        "the period",
      ),
    ).toBe("With this setting, in the period, 3 days would count as late (1 person).");
    expect(
      flagSentence(
        { noLongerLate: 0, newlyLate: 0, peopleWithFlagChange: 0, judged: 40 },
        "the period",
      ),
    ).toBe("No day in the period would change between late and on time (40 days checked).");
  });
});

describe("the what-if helpers", () => {
  it("one holiday multiplier from before any period", () => {
    expect(whatIfHolidayRates(15_000)).toEqual([
      { id: "what-if", effectiveFrom: "2000-01-01", multiplierBps: 15_000 },
    ]);
  });

  it("swaps worked minutes by line id on cycle and arrears days and nothing else", () => {
    const inputs = parsePayrollInputs({
      version: 1,
      organisation: {
        pay_cycle_start_day: 20,
        pay_day: 25,
        standard_shift_minutes: 480,
        hourly_rate_divisor_days: 20,
        work_days_per_week: 5,
        default_work_days: [1, 2, 3, 4, 5],
        shifts_enabled: true,
      },
      period: { start: "2026-09-20", end: "2026-10-19", pay_date: "2026-10-25" },
      holidays: [],
      workers: [
        {
          worker_id: "00000000-0000-4000-8000-000000000001",
          employment_type: "casual",
          start_date: "2025-01-06",
          end_date: null,
          status: "active",
          usual_work_days: null,
          statutory: {
            tax_state: null,
            pfa_name: null,
            nhf_opt_in: false,
            annual_rent_declared_kobo: "0",
            has_tin: false,
            has_rsa_pin: false,
          },
          pay_rates: [],
          shifts: [],
          last_rostered: null,
          lines: [
            {
              id: "00000000-0000-4000-8000-0000000000a1",
              work_date: "2026-09-21",
              worked_minutes: 360,
              ot_minutes: 30,
              has_shift: true,
              project_id: null,
            },
          ],
          arrears: [],
          no_show_dates: [],
          open_line_count: 0,
          leave: [],
        },
      ],
    });
    const out = applyWorkedMinutes(
      inputs,
      new Map([["00000000-0000-4000-8000-0000000000a1", 355]]),
    );
    expect(out.workers[0]?.lines[0]).toMatchObject({ workedMinutes: 355, otMinutes: 30 });
    expect(inputs.workers[0]?.lines[0]?.workedMinutes).toBe(360); // the original is untouched
    expect(applyWorkedMinutes(inputs, undefined)).toBe(inputs);
    expect(applyWorkedMinutes(inputs, new Map())).toBe(inputs);
  });
});
