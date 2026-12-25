/**
 * Slice 11.12 (Phase 11 R17, money review): "With this rule, last month's released payroll would
 * have cost X more (N people)". The preview runs the real `calculateRun` twice on the last
 * released regular run, in memory, through a stand-in for the signed-in user's client (as
 * pay-estimate-parity.test.ts does): once under today's rules and once with the proposal.
 *
 * The check that matters: the preview equals what the engine says when the rule is actually
 * stored (a second company whose saved rule set or holiday rate already holds the proposal, run
 * with no what-if at all), to the kobo. Also: no secret key and no bank reads; no released run;
 * a role that doesn't see pay; a drift note; a refused engine run.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { allocateKobo, formatNaira, parseNairaToKobo } from "@/lib/money";
import {
  NTA_2025_V2,
  ruleSetPolicyJson,
  ruleSetRulesJson,
  type RuleSet,
} from "@/lib/payroll/rule-set";

const adminSpy = vi.fn(() => {
  throw new Error("No secret key in a what-if");
});
const bankSpy = vi.fn(() => {
  throw new Error("No bank reads in a what-if");
});
vi.mock("@/server/payroll/bank-checks", () => ({ checkBankDetails: () => bankSpy() }));
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => adminSpy() }));

const { calculateRun } = await import("@/server/payroll/run");
const { previewPayRuleEffect, previewAttendanceEffect } =
  await import("@/server/payroll/rule-effect");

const ORG = "00000000-0000-4000-8000-00000000000f";
const RUN = "00000000-0000-4000-8000-0000000000aa";
const RULESET = "00000000-0000-4000-8000-0000000000bb";
const PERIOD = { start: "2026-09-20", end: "2026-10-19", pay_date: "2026-10-25" };
const MON_FRI = [1, 2, 3, 4, 5];
const naira = (n: number) => parseNairaToKobo(String(n));
const HOLIDAY = "2026-10-01"; // a Thursday in the cycle

type Row = Record<string, unknown>;

const ids = {
  overtime: "00000000-0000-4000-8000-000000000001",
  holiday: "00000000-0000-4000-8000-000000000002",
  plain: "00000000-0000-4000-8000-000000000003",
  hourly: "00000000-0000-4000-8000-000000000004",
  fifth: "00000000-0000-4000-8000-000000000005",
};
const NAMES: Record<string, [string, string]> = {
  [ids.overtime]: ["Ada", "Overtime"],
  [ids.holiday]: ["Bola", "Holiday"],
  [ids.plain]: ["Chidi", "Plain"],
  [ids.hourly]: ["Dayo", "Hourly"],
  [ids.fifth]: ["Efe", "Fifth"],
};

function weekdays(n: number, from = PERIOD.start): string[] {
  const out: string[] = [];
  for (let d = from; d <= PERIOD.end && out.length < n; d = addDays(d, 1)) {
    const day = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (day >= 1 && day <= 5) out.push(d);
  }
  return out;
}

const rateRow = (over: Row): Row => ({
  id: randomUUID(),
  pay_type: "monthly",
  currency: "NGN",
  basic_kobo: null,
  housing_kobo: null,
  transport_kobo: null,
  other_allowances_kobo: null,
  daily_rate_kobo: null,
  hourly_rate_kobo: null,
  effective_from: "2025-01-01",
  effective_to: null,
  ...over,
});

function monthly(gross: bigint): Row {
  const [basic, housing, transport] = allocateKobo(gross, [5n, 3n, 2n]);
  return rateRow({
    basic_kobo: basic!.toString(),
    housing_kobo: housing!.toString(),
    transport_kobo: transport!.toString(),
  });
}

const line = (id: string, date: string, worked: number, ot = 0): Row => ({
  id,
  work_date: date,
  worked_minutes: worked,
  ot_minutes: ot,
  has_shift: true,
  project_id: null,
});

/** A valid, unique UUID for a worker's nth timesheet line. */
const lineId = (worker: string, n: number) =>
  `a000000${worker.slice(-1)}-0000-4000-8000-${String(n).padStart(12, "0")}`;

function workerRow(id: string, over: Row): Row {
  return {
    worker_id: id,
    employment_type: "permanent",
    start_date: "2025-01-06",
    end_date: null,
    status: "active",
    usual_work_days: null,
    statutory: {
      tax_state: "Lagos",
      pfa_name: "A PFA",
      nhf_opt_in: false,
      annual_rent_declared_kobo: "0",
      has_tin: true,
      has_rsa_pin: true,
    },
    pay_rates: [monthly(naira(120_000))],
    shifts: [],
    last_rostered: null,
    lines: [],
    arrears: [],
    no_show_dates: [],
    open_line_count: 0,
    leave: [],
    ...over,
  };
}

const OT_DAYS = weekdays(5);
const HOURLY_DAYS = weekdays(3, "2026-10-05");

function workers(): Row[] {
  return [
    // Five days of 8 hours and 2 hours overtime: 10 hours of overtime.
    workerRow(ids.overtime, {
      lines: OT_DAYS.map((d, i) => line(lineId(ids.overtime, i), d, 480, 120)),
    }),
    // A public holiday worked for 8 hours.
    workerRow(ids.holiday, {
      lines: [line(lineId(ids.holiday, 0), HOLIDAY, 480)],
    }),
    workerRow(ids.plain, { pay_rates: [monthly(naira(200_000))] }),
    // Hourly at ₦1,200 an hour: three days of 6 hours.
    workerRow(ids.hourly, {
      employment_type: "casual",
      pay_rates: [rateRow({ pay_type: "hourly", hourly_rate_kobo: "120000" })],
      lines: HOURLY_DAYS.map((d, i) => line(lineId(ids.hourly, i), d, 360)),
    }),
    workerRow(ids.fifth, { pay_rates: [monthly(naira(150_000))] }),
  ];
}

interface Company {
  ruleSet: RuleSet;
  holidayRates: Row[];
  releasedCostKobo: string;
  released: boolean;
  workers: Row[];
  /** The days the attendance reads see. */
  attendance?: {
    lines: Row[];
    punches: Row[];
    assignments: Row[];
    corrections: Row[];
  };
  inputsFail?: boolean;
  /** The per-person preview limit is used up. */
  limited?: boolean;
  /** The company's rule versions, when more than the one made from `ruleSet`. */
  versions?: Row[];
  /** The rule set the last released run used (default: RULESET). */
  runRuleSetId?: string;
}

const company = (over: Partial<Company> = {}): Company => ({
  ruleSet: NTA_2025_V2,
  holidayRates: [],
  releasedCostKobo: "0",
  released: true,
  workers: workers(),
  ...over,
});

function client(c: Company) {
  const calls: string[] = [];
  const answer = (table: string, columns: string): Row[] => {
    calls.push(table);
    if (table === "tax_rule_sets") {
      if (c.versions) return c.versions;
      return [
        {
          id: RULESET,
          name: c.ruleSet.name,
          effective_from: "2026-01-01",
          effective_to: null,
          rules: ruleSetRulesJson(c.ruleSet.rules),
          policy: ruleSetPolicyJson(c.ruleSet.policy),
        },
      ];
    }
    if (table === "payroll_holiday_pay_rates") return c.holidayRates;
    if (table === "payroll_runs" && columns === "kind, off_cycle_reason") {
      return [{ kind: "regular", off_cycle_reason: null }];
    }
    if (table === "payroll_runs" && columns.startsWith("id, period_start, period_end")) {
      return c.released
        ? [
            {
              id: RUN,
              period_start: PERIOD.start,
              period_end: PERIOD.end,
              pay_date: PERIOD.pay_date,
              rule_set_id: c.runRuleSetId ?? RULESET,
              employer_cost_kobo: c.releasedCostKobo,
            },
          ]
        : [];
    }
    if (table === "workers") {
      return Object.entries(NAMES).map(([id, [first, last]]) => ({
        id,
        first_name: first,
        last_name: last,
      }));
    }
    if (table === "timesheet_lines") return c.attendance?.lines ?? [];
    if (table === "timesheet_corrections") return c.attendance?.corrections ?? [];
    if (table === "punches") return c.attendance?.punches ?? [];
    if (table === "shift_assignments") return c.attendance?.assignments ?? [];
    return [];
  };
  // `next`: what the page after these rows holds; the preview's own days (its cap is tested) never end.
  const query = (rows: Row[], next: Row[] = []): Record<string, unknown> => {
    const result = { data: rows, error: null };
    const chain: Record<string, unknown> = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") {
            return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
              Promise.resolve(result).then(ok, bad);
          }
          if (prop === "maybeSingle" || prop === "single") {
            return () => Promise.resolve({ data: rows[0] ?? null, error: null });
          }
          if (prop === "gt") {
            return (column: string) => (column === "id" ? query(next, next) : chain);
          }
          return () => chain;
        },
      },
    );
    return chain;
  };
  const workerIds = c.workers.map((w) => w.worker_id as string);
  const rpcs: Record<string, () => unknown> = {
    report_download_allowed: () => !c.limited,
    payroll_brought_back: () => [],
    payroll_paid_after_leaving: () => [],
    payroll_run_inputs: () => {
      if (c.inputsFail) throw new Error("boom");
      return {
        version: 1,
        organisation: {
          pay_cycle_start_day: 20,
          pay_day: 25,
          standard_shift_minutes: 480,
          hourly_rate_divisor_days: 20,
          work_days_per_week: 5,
          default_work_days: MON_FRI,
          shifts_enabled: true,
        },
        period: PERIOD,
        holidays: [HOLIDAY],
        workers: c.workers,
      };
    },
    payroll_leave_corrections: () => ({
      version: 1,
      period: { start: PERIOD.start, end: PERIOD.end },
      workers: [],
    }),
    payroll_expense_claims: () => [],
    payroll_rotation_days: () => ({
      version: 1,
      period: { start: PERIOD.start, end: PERIOD.end },
      clause_confirmed: false,
      workers: [],
    }),
    work_rule_versions: () => [],
    payroll_tax_context: () => ({
      version: 1,
      headcount: workerIds.length,
      itf_turnover_over_50m: null,
      go_live_month: null,
      workers: workerIds.map((id) => ({
        worker_id: id,
        has_nhf_number: false,
        rent_declared_kobo: "0",
        first_pay_month: null,
        opening: null,
        reliefs: [],
      })),
    }),
  };
  return {
    calls,
    supabase: {
      from: (table: string) => ({
        select: (columns: string) => {
          const rows = answer(table, columns);
          const days = table === "timesheet_lines" && columns.includes("shift_assignment_id");
          return query(rows, days ? rows : []);
        },
      }),
      rpc: (name: string) => {
        const fn = rpcs[name];
        if (!fn) throw new Error(`No stand-in for ${name}`);
        try {
          return Promise.resolve({ data: fn(), error: null });
        } catch (e) {
          return Promise.reject(e);
        }
      },
    } as never,
  };
}

const TARGET = {
  runId: RUN,
  periodStart: PERIOD.start,
  payDate: PERIOD.pay_date,
  ruleSetId: RULESET,
};

/** The engine's cost per worker for a company as it is stored (no what-if). */
async function storedCosts(c: Company): Promise<Map<string, bigint>> {
  // An empty what-if is the stored rules, and skips the secret-key bank checks.
  const run = await calculateRun(client(c).supabase, ORG, TARGET, { whatIf: {} });
  expect(run.failed).toEqual([]);
  return new Map(run.workers.map((w) => [w.workerId, w.payslip.employerCostKobo]));
}

const withMultiplier = (bps: number): RuleSet => ({
  ...NTA_2025_V2,
  policy: { ...NTA_2025_V2.policy, overtimeMultiplierBps: bps },
});

const OLD_RULESET = "00000000-0000-4000-8000-0000000000cc";
const versionRow = (id: string, set: RuleSet, from: string, to: string | null): Row => ({
  id,
  name: set.name,
  effective_from: from,
  effective_to: to,
  rules: ruleSetRulesJson(set.rules),
  policy: ruleSetPolicyJson(set.policy),
});

const hr = (c: Company) => ({
  supabase: client(c).supabase,
  organisationId: ORG,
  role: "hr" as const,
});

beforeEach(() => {
  adminSpy.mockClear();
  bankSpy.mockClear();
});

/** The cost change per worker between two companies as the engine stores them. */
async function expectedChanges(before: Company, after: Company): Promise<Map<string, bigint>> {
  const b = await storedCosts(before);
  const a = await storedCosts(after);
  return new Map(
    [...a].flatMap(([id, k]) => (k === b.get(id) ? [] : [[id, k - b.get(id)!] as const])),
  );
}

const total = (m: Map<string, bigint>) => [...m.values()].reduce((n, k) => n + k, 0n);

describe("an overtime multiplier", () => {
  it("the preview equals the engine's answer when the rule is stored, to the kobo", async () => {
    const current = company();
    const expected = await expectedChanges(current, company({ ruleSet: withMultiplier(15_000) }));
    // Overtime (10 hours at ₦750) and the holiday's 8 hours, which are paid at the overtime rate.
    expect([...expected.keys()].sort()).toEqual([ids.overtime, ids.holiday].sort());
    // Ten hours at ₦750 an hour, half as much again: ₦3,750.00 more gross for the overtime worker.
    expect(expected.get(ids.overtime)!).toBeGreaterThanOrEqual(375_000n);

    const view = await previewPayRuleEffect(hr(current), {
      proposed: { ruleSet: withMultiplier(15_000) },
    });
    if (view.kind !== "effect") throw new Error(`expected an effect, got ${view.kind}`);
    expect(view.headline).toBe(
      `If this rule had been in force for the whole of the last released payroll (20 Sep 2026 to 19 Oct 2026), it would have cost ${formatNaira(total(expected))} more (2 people).`,
    );
    expect(view.peopleAffected).toBe(2);
    expect(view.peopleInRun).toBe(5);
    const shown = new Map(
      view.rows!.map((r) => [r.name, BigInt(r.change.replace(/[^\d]/g, ""))] as const),
    );
    expect(shown.get("Ada Overtime")).toBe(expected.get(ids.overtime));
    expect(shown.get("Bola Holiday")).toBe(expected.get(ids.holiday));
    expect(adminSpy).not.toHaveBeenCalled();
    expect(bankSpy).not.toHaveBeenCalled();
  });

  it("a lower multiplier would have cost less, by the same amounts", async () => {
    const stored15 = company({ ruleSet: withMultiplier(15_000) });
    const expected = await expectedChanges(stored15, company());
    expect(total(expected)).toBeLessThan(0n);
    const view = await previewPayRuleEffect(hr(stored15), {
      proposed: { ruleSet: withMultiplier(10_000) },
    });
    if (view.kind !== "effect") throw new Error("expected an effect");
    expect(view.headline).toBe(
      `If this rule had been in force for the whole of the last released payroll (20 Sep 2026 to 19 Oct 2026), it would have cost ${formatNaira(-total(expected))} less (2 people).`,
    );
    expect(view.rows?.every((r) => r.change.startsWith("-"))).toBe(true);
  });

  it("an unchanged rule changes no one's pay", async () => {
    const c = company();
    const view = await previewPayRuleEffect(hr(c), { proposed: { ruleSet: NTA_2025_V2 } });
    if (view.kind !== "effect") throw new Error("expected an effect");
    expect(view.peopleAffected).toBe(0);
    expect(view.headline).toContain("cost the same. No one's pay changes.");
  });
});

describe("a holiday multiplier", () => {
  it("the preview equals the engine's answer when the rate is stored, to the kobo", async () => {
    const current = company();
    const stored = company({
      holidayRates: [{ id: randomUUID(), effective_from: "2026-01-01", multiplier_bps: 15_000 }],
    });
    const before = await storedCosts(current);
    const after = await storedCosts(stored);
    const changed = [...after].filter(([id, k]) => k !== before.get(id));
    expect(changed.map(([id]) => id)).toEqual([ids.holiday]);
    const delta = changed[0]![1] - before.get(ids.holiday)!;
    // 8 hours at ₦750 an hour, half as much again: ₦3,000.00 gross, plus the employer's levies.
    expect(delta).toBeGreaterThanOrEqual(300_000n);

    const view = await previewPayRuleEffect(hr(current), {
      proposed: { holidayMultiplierBps: 15_000 },
    });
    if (view.kind !== "effect") throw new Error("expected an effect");
    expect(view.peopleAffected).toBe(1);
    expect(view.rows?.[0]).toMatchObject({ name: "Bola Holiday" });
    const total = view.rows!.reduce((n, r) => n + BigInt(r.change.replace(/[^\d]/g, "")), 0n);
    expect(total).toBe(delta);
  });
});

describe("the rules in force today are the 'before' side (money review M1)", () => {
  it("uses today's version, not the version the last run used, and says so", async () => {
    // The last run used an old version with overtime at 1.5x; today's version is the starting
    // one. An overtime proposal must be compared on today's rules only.
    const versions = [
      versionRow(OLD_RULESET, withMultiplier(15_000), "2025-01-01", addDays(lagosToday(), -2)),
      versionRow(RULESET, NTA_2025_V2, addDays(lagosToday(), -1), null),
    ];
    const proposal = { ruleSet: withMultiplier(17_500) };
    const plain = await previewPayRuleEffect(hr(company()), { proposed: proposal });
    const later = await previewPayRuleEffect(hr(company({ versions, runRuleSetId: OLD_RULESET })), {
      proposed: proposal,
    });
    if (plain.kind !== "effect" || later.kind !== "effect") throw new Error("expected an effect");
    expect(later.headline).toBe(plain.headline);
    expect(later.rows).toEqual(plain.rows);
    expect(later.peopleAffected).toBe(plain.peopleAffected);
    expect(later.notes).toEqual([
      "Last payroll used an earlier version of the rules; both figures here use today's rules.",
    ]);
  });

  it("stays silent about versions when the last run used today's, and the drift note still works", async () => {
    const view = await previewPayRuleEffect(hr(company()), {
      proposed: { holidayMultiplierBps: 15_000 },
    });
    if (view.kind !== "effect") throw new Error("expected an effect");
    expect(view.notes.join(" ")).not.toContain("earlier version");
  });
});

describe("the per-person limit on previews (money review M2)", () => {
  it("refuses a pay preview over the limit before any payroll is read", async () => {
    const c = company({ limited: true });
    const { supabase, calls } = client(c);
    const view = await previewPayRuleEffect(
      { supabase, organisationId: ORG, role: "hr" },
      { proposed: { holidayMultiplierBps: 15_000 } },
    );
    expect(view.kind).toBe("failed");
    expect(view).toMatchObject({ message: expect.stringContaining("a lot of previews") });
    expect(calls).toEqual([]);
  });

  it("refuses an attendance preview over the limit before any day is read", async () => {
    const { supabase, calls } = client(company({ limited: true }));
    const view = await previewAttendanceEffect(
      { supabase, organisationId: ORG, role: "hr" },
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(view.pay).toMatchObject({ kind: "failed" });
    expect(calls).not.toContain("timesheet_lines");
  });
});

describe("no released run, no pay access, and a failing engine", () => {
  it("says plainly that there is nothing to compare when nothing was released", async () => {
    const c = company({ released: false });
    const view = await previewPayRuleEffect(hr(c), { proposed: { holidayMultiplierBps: 15_000 } });
    expect(view.kind).toBe("no_run");
    expect(view).toMatchObject({
      message: expect.stringContaining("No payroll has been released yet"),
    });
  });

  it("gives a role that doesn't see pay only the sentence, and reads no payroll at all", async () => {
    const c = company();
    const { supabase, calls } = client(c);
    const view = await previewPayRuleEffect(
      { supabase, organisationId: ORG, role: "admin" },
      { proposed: { holidayMultiplierBps: 15_000 } },
    );
    expect(view).toEqual({
      kind: "no_pay_access",
      message:
        "The cost of this change is shown to owners, HR and Finance. Ask an owner, HR or Finance for the cost.",
    });
    expect(calls).toEqual([]);
  });

  it("a custom role with Payroll hidden is treated as not seeing pay", async () => {
    const { accessFromRole } = await import("@/lib/access");
    const access = accessFromRole("custom", {
      role: { id: "r1", name: "People only" },
      packs: ["hr"],
      areas: ["people"],
    });
    const view = await previewPayRuleEffect(
      { ...hr(company()), role: "custom" as never, access },
      { proposed: { holidayMultiplierBps: 15_000 } },
    );
    expect(view.kind).toBe("no_pay_access");
  });

  it("never throws when the engine fails: it says so and logs a code only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const c = company({ inputsFail: true });
    const view = await previewPayRuleEffect(hr(c), { proposed: { holidayMultiplierBps: 15_000 } });
    expect(view.kind).toBe("failed");
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[1])).not.toContain("boom");
    log.mockRestore();
  });
});

describe("the drift note", () => {
  it("says when today's records differ from what was released, and when they agree it is silent", async () => {
    const stored = await storedCosts(company());
    const engineTotal = [...stored.values()].reduce((n, k) => n + k, 0n);

    const agree = await previewPayRuleEffect(
      hr(company({ releasedCostKobo: engineTotal.toString() })),
      {
        proposed: { holidayMultiplierBps: 15_000 },
      },
    );
    if (agree.kind !== "effect") throw new Error("expected an effect");
    expect(agree.notes).toEqual([]);

    const drift = await previewPayRuleEffect(
      hr(company({ releasedCostKobo: (engineTotal - 2_500n).toString() })),
      { proposed: { holidayMultiplierBps: 15_000 } },
    );
    if (drift.kind !== "effect") throw new Error("expected an effect");
    expect(drift.notes).toHaveLength(1);
    expect(drift.notes[0]).toContain("₦25.00 more than the");
    expect(drift.notes[0]).toContain("isn't caused by the rule");
    // The rule's effect is the same either way: drift is on both sides and cancels.
    expect(drift.headline).toBe(agree.headline);
  });
});

describe("the attendance minutes", () => {
  const minute = 60_000;
  const START = "2026-10-05T07:00:00.000Z";
  const dayMs = (d: number) => new Date(START).getTime() + d * 24 * 60 * 60_000;
  // Three hourly days, each shift starting at 07:00 UTC and clocked in 5 minutes late, which is on
  // time under a 10-minute grace (360 worked from the rostered start).
  const attendance = () => {
    const lines: Row[] = [];
    const punches: Row[] = [];
    const assignments: Row[] = [];
    HOURLY_DAYS.forEach((_, i) => {
      const lineUuid = lineId(ids.hourly, i);
      const assignment = randomUUID();
      const punch = randomUUID();
      lines.push({
        id: lineUuid,
        worker_id: ids.hourly,
        status: "approved",
        shift_assignment_id: assignment,
        in_punch_id: punch,
        worked_minutes: 360,
        exceptions: [],
      });
      assignments.push({ id: assignment, starts_at: new Date(dayMs(i)).toISOString() });
      punches.push({ id: punch, recorded_at: new Date(dayMs(i) + 5 * minute).toISOString() });
    });
    return { lines, punches, assignments, corrections: [] };
  };
  const ctx = (c: Company, role: "hr" | "admin" = "hr") => ({
    supabase: client(c).supabase,
    organisationId: ORG,
    role,
  });

  it("a stricter grace makes 5 minutes late: 3 days, and the engine prices the lost minutes", async () => {
    const c = company({ attendance: attendance() });
    // Independent check: the same engine with those days stored as 355 minutes.
    const lessMinutes = company({
      workers: workers().map((w) =>
        w.worker_id === ids.hourly
          ? { ...w, lines: (w.lines as Row[]).map((l) => ({ ...l, worked_minutes: 355 })) }
          : w,
      ),
    });
    const before = await storedCosts(company());
    const after = await storedCosts(lessMinutes);
    const delta = after.get(ids.hourly)! - before.get(ids.hourly)!;
    expect(delta).toBeLessThan(0n);
    // 3 days x 5 minutes x ₦1,200 an hour (₦20 a minute) = ₦300.00 less gross.
    expect(delta).toBeLessThanOrEqual(-30_000n);

    const view = await previewAttendanceEffect(
      ctx(c),
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(view.sentences).toEqual([
      "With this setting, in 20 Sep 2026 to 19 Oct 2026, 3 days would count as late (1 person).",
    ]);
    if (view.pay?.kind !== "effect") throw new Error("expected a pay effect");
    expect(view.pay.peopleAffected).toBe(1);
    expect(view.pay.rows?.[0]).toMatchObject({ name: "Dayo Hourly" });
    expect(view.pay.rows?.[0]?.change.replace(/[^\d]/g, "")).toBe((-delta).toString());
    expect(view.pay.rows?.[0]?.change.startsWith("-")).toBe(true);
  });

  it("a person who doesn't see pay gets the days and the sentence, never a figure", async () => {
    const c = company({ attendance: attendance() });
    const view = await previewAttendanceEffect(
      ctx(c, "admin"),
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    // Anyone who can't read payroll runs gets the last 31 days, not a pay period.
    expect(view.sentences[0]).toBe(
      "With this setting, in the last 31 days, 3 days would count as late (1 person).",
    );
    expect(view.pay).toEqual({
      kind: "no_pay_access",
      message: expect.stringContaining("Ask an owner, HR or Finance for the cost."),
    });
    expect(JSON.stringify(view)).not.toContain("Dayo");
  });

  it("a grace that moves no day's minutes says: no effect on pay; changes which days are flagged", async () => {
    // Monthly workers' pay doesn't follow minutes: make the days belong to the monthly worker.
    const c = company({ attendance: attendance() });
    const lines = c.attendance!.lines.map((l) => ({
      ...l,
      worker_id: ids.plain,
      worked_minutes: 0,
    }));
    const view = await previewAttendanceEffect(
      ctx({ ...c, attendance: { ...c.attendance!, lines } }),
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(view.pay).toBeNull();
    expect(view.sentences.at(-1)).toBe(
      "No effect on pay; changes which days are flagged. A late day is flagged for a person to check, never deducted.",
    );
  });

  it("the no-show time is explained and never counted", async () => {
    const view = await previewAttendanceEffect(
      ctx(company({ attendance: attendance() })),
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 10, noShowAfterMinutes: 90 },
    );
    expect(view.pay).toBeNull();
    expect(view.sentences).toHaveLength(1);
    expect(view.sentences[0]).toContain("never changes a day already worked or its pay");
  });

  it("with no released run it says so; with nothing changed it says nothing changed", async () => {
    const none = await previewAttendanceEffect(
      ctx(company({ released: false })),
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(none.pay?.kind).toBe("no_run");
    const same = await previewAttendanceEffect(
      ctx(company()),
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
    );
    expect(same.sentences).toEqual(["Nothing changed: these are the minutes already saved."]);
  });

  it("days with minutes set by a correction or a voided punch are left out, a set clock-in is used", async () => {
    const base = attendance();
    const [first, second, third] = base.lines as [Row, Row, Row];
    // As the database would hold it after the correction: late by 25 minutes, 335 worked.
    third.exceptions = ["late"];
    third.worked_minutes = 335;
    const corrections: Row[] = [
      { line_id: first.id, kind: "set_minutes", corrected_at: null, seq: 1 },
      { line_id: second.id, kind: "void_punch", corrected_at: null, seq: 2 },
      // The third day's clock-in was corrected to 25 minutes late: late under both settings.
      {
        line_id: third.id,
        kind: "set_clock_in",
        corrected_at: new Date(dayMs(2) + 25 * minute).toISOString(),
        seq: 3,
      },
    ];
    const view = await previewAttendanceEffect(
      ctx(company({ attendance: { ...base, corrections } })),
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(view.sentences).toEqual([
      "No day in 20 Sep 2026 to 19 Oct 2026 would change between late and on time (1 day checked).",
    ]);
  });

  it("counts an attendance preview once, even though it prices the days too", async () => {
    const spy = vi.fn();
    const base = client(company({ attendance: attendance() }));
    const inner = base.supabase as unknown as {
      from: unknown;
      rpc: (name: string, ...rest: unknown[]) => unknown;
    };
    const supabase = {
      from: inner.from,
      rpc: (name: string, ...rest: unknown[]) => {
        if (name === "report_download_allowed") spy();
        return inner.rpc(name, ...rest);
      },
    } as never;
    const view = await previewAttendanceEffect(
      { supabase, organisationId: ORG, role: "hr" },
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(view.pay?.kind).toBe("effect");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("refuses, never truncates, when there are too many days to read (money review M2)", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({
      id: randomUUID(),
      worker_id: ids.hourly,
      status: "approved",
      shift_assignment_id: randomUUID(),
      in_punch_id: randomUUID(),
      worked_minutes: 360,
      exceptions: [],
      n: i,
    }));
    const c = company({
      attendance: { lines: full, punches: [], assignments: [], corrections: [] },
    });
    const { supabase, calls } = client(c);
    const view = await previewAttendanceEffect(
      { supabase, organisationId: ORG, role: "hr" },
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(view.pay).toEqual({
      kind: "failed",
      message: expect.stringContaining("too many days in this period to preview"),
    });
    // No flag count is claimed from part of the days.
    expect(view.sentences).toEqual([]);
    expect(calls).not.toContain("timesheet_corrections");
  });

  it("reads the corrections, clock-ins and shifts of many days in parallel batches, all of them", async () => {
    // 120 days: three correction slices of 50, one slice each of punches and shifts.
    const many = Array.from({ length: 120 }, (_, i) => {
      const assignment = randomUUID();
      const punch = randomUUID();
      return {
        line: {
          id: randomUUID(),
          worker_id: ids.hourly,
          status: "approved",
          shift_assignment_id: assignment,
          in_punch_id: punch,
          worked_minutes: 360,
          exceptions: [],
        },
        assignment: { id: assignment, starts_at: new Date(dayMs(i)).toISOString() },
        punch: { id: punch, recorded_at: new Date(dayMs(i) + 5 * minute).toISOString() },
      };
    });
    const c = company({
      attendance: {
        lines: many.map((m) => m.line),
        punches: many.map((m) => m.punch),
        assignments: many.map((m) => m.assignment),
        corrections: [],
      },
    });
    const { supabase, calls } = client(c);
    const view = await previewAttendanceEffect(
      { supabase, organisationId: ORG, role: "admin" },
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(view.sentences[0]).toContain("120 days would count as late");
    expect(calls.filter((t) => t === "timesheet_corrections")).toHaveLength(3);
  });

  it("a role without the Timesheets area is told it can't see days, never 'no day would change' (money review L4)", async () => {
    const { accessFromRole } = await import("@/lib/access");
    const access = accessFromRole("custom", {
      role: { id: "r1", name: "Pay only" },
      packs: ["finance", "admin"],
      areas: ["payroll", "settings"],
    });
    const { supabase, calls } = client(company({ attendance: attendance() }));
    const view = await previewAttendanceEffect(
      { supabase, organisationId: ORG, role: "custom" as never, access },
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 0, noShowAfterMinutes: 60 },
    );
    expect(view.sentences).toEqual([
      "You can't see timesheets, so the effect on days can't be shown.",
    ]);
    expect(view.pay).toBeNull();
    expect(calls).toEqual([]);
  });
});
