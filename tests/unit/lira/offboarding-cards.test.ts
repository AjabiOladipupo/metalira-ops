/**
 * Slice L2.14 (docs/LIRA.md "What L2.14 built"): the end-employment card and the final-pay run
 * card. Their prepare steps (names to ids, refusals, the s.20 confirmation), the preview's rows
 * (preset A, adviser line, pay only for the roles that see it) and the registry entries. The card
 * path itself (role, area, schema, stored card, Confirm) is tested in cards.test.ts; the database
 * checks every ending again (tests/rls/offboarding.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const loaders = vi.hoisted(() => ({
  loadIndex: vi.fn(),
  loadOwnWorkerIds: vi.fn(),
  planOffboard: vi.fn(),
}));
vi.mock("@/server/people/offboarding", async (original) => ({
  ...(await original<typeof import("@/server/people/offboarding")>()),
  planOffboard: loaders.planOffboard,
}));
vi.mock("@/server/lira/onboarding-cards", async (original) => ({
  ...(await original<typeof import("@/server/lira/onboarding-cards")>()),
  loadIndex: loaders.loadIndex,
}));
vi.mock("@/server/capabilities/hr-card-data", async (original) => ({
  ...(await original<typeof import("@/server/capabilities/hr-card-data")>()),
  loadOwnWorkerIds: loaders.loadOwnWorkerIds,
}));
vi.mock("@/server/business/contracts-data", async (original) => ({
  ...(await original<typeof import("@/server/business/contracts-data")>()),
  organisationToday: async () => "2026-12-04",
}));

import { OFFBOARDING_ADVISER_NOTE } from "@/lib/offboarding/presets";
import { describeOffboard } from "@/server/capabilities/offboarding-previews";
import { findCapability } from "@/server/capabilities/registry";
import { LIRA_CARDS, LIRA_MONEY_CARDS, isCardCapability } from "@/server/lira/cards";
import { OFFBOARDING_CARDS } from "@/server/lira/offboarding-cards";
import {
  endEmploymentWithNoticeSchema,
  endEmploymentWithNoticeSpec,
  type OffboardPerson,
  type OffboardPlan,
} from "@/server/people/offboarding";
import { createOffCycleRunSchema, createOffCycleRunSpec } from "@/server/payroll/runs";

const ORG = "00000000-0000-4000-8000-000000000001";
const BISI = "00000000-0000-4000-8000-0000000000b1";
const TUNDE = "00000000-0000-4000-8000-0000000000b2";
const KOLA = "00000000-0000-4000-8000-0000000000b3";

const person = (id: string, name: string, staffId: string) => ({
  id,
  name,
  staffId,
  status: "active",
  departmentId: null,
  siteIds: [] as string[],
});
const INDEX = {
  people: [
    person(BISI, "Bisi Ade", "CS-0001"),
    person(TUNDE, "Tunde Bakare", "CS-0002"),
    person(KOLA, "Kola Adebayo", "CS-0003"),
  ],
  departments: [],
  managers: [],
  sites: [],
  projects: [],
};

type Row = Record<string, unknown>;

/** Workers with last days, and the pay periods 20th to 19th. */
function db(workers: Row[]) {
  return {
    from() {
      const builder: Record<string, unknown> = {};
      let rows = workers;
      for (const m of ["select", "eq", "not", "order", "limit", "in"]) builder[m] = () => builder;
      // The next page of a read: these few rows are all on the first.
      builder.gt = () => ((rows = []), builder);
      builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
      return builder;
    },
    rpc: async (fn: string, args: { p_date: string }) => {
      expect(fn).toBe("payroll_period");
      const [y, m, d] = args.p_date.split("-").map(Number) as [number, number, number];
      const start = d >= 20 ? new Date(Date.UTC(y, m - 1, 20)) : new Date(Date.UTC(y, m - 2, 20));
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 19));
      const iso = (x: Date) => x.toISOString().slice(0, 10);
      return { data: [{ period_start: iso(start), period_end: iso(end) }], error: null };
    },
  };
}

const leaver = (id: string, first: string, last: string, staffId: string, endDate: string) => ({
  id,
  first_name: first,
  last_name: last,
  staff_id: staffId,
  end_date: endDate,
  status: "active",
  start_date: "2025-01-06",
});

const ctx = (workers: Row[] = []) =>
  ({ supabase: db(workers), organisationId: ORG, userId: "u1", role: "hr" }) as never;

const end = OFFBOARDING_CARDS["people.end_employment"]!;
const finalPay = OFFBOARDING_CARDS["payroll.create_off_cycle_run"]!;

/** The plan prepare reads: nobody refused unless `refused` names them. */
function planned(refused: Record<string, string> = {}) {
  loaders.planOffboard.mockImplementation(async (_ctx: unknown, data: { workerIds: string[] }) => ({
    people: data.workerIds.map((id) => ({
      workerId: id,
      name: INDEX.people.find((x) => x.id === id)?.name ?? null,
      refusal: refused[id] ?? null,
    })),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  loaders.loadIndex.mockResolvedValue(INDEX);
  loaders.loadOwnWorkerIds.mockResolvedValue(new Set());
  planned();
});

describe("the registry", () => {
  it("makes End employment a write card on the employee page's own spec", () => {
    const c = findCapability("people.end_employment")!;
    expect(c.kind).toBe("write");
    expect(c.agent).toBe(true);
    expect(c.input).toBe(endEmploymentWithNoticeSchema);
    expect(end.spec).toBe(endEmploymentWithNoticeSpec);
    expect(isCardCapability(c)).toBe(true);
    expect(LIRA_CARDS["people.end_employment"]).toBe(end);
  });

  it("makes the final-pay run a named money card on the payroll screen's own spec", () => {
    const c = findCapability("payroll.create_off_cycle_run")!;
    expect(c.kind).toBe("money");
    expect(c.input).toBe(createOffCycleRunSchema);
    expect(finalPay.spec).toBe(createOffCycleRunSpec);
    expect(LIRA_MONEY_CARDS.has("payroll.create_off_cycle_run")).toBe(true);
    expect(isCardCapability(c)).toBe(true);
  });

  it("never offers approve, return, release, the bank file or mark-paid", () => {
    for (const name of [
      "payroll.approve_run",
      "payroll.return_run",
      "payroll.release_run",
      "payroll.make_bank_file",
      "payout_matches.mark_paid_outside_file",
      "payroll.add_final_pay_item",
    ]) {
      const c = findCapability(name);
      if (c) expect(isCardCapability(c), name).toBe(false);
      expect(LIRA_CARDS[name], name).toBeUndefined();
    }
  });

  it("lets the model set names and dates only, never ids, the s.20 confirmation or the reason code", () => {
    expect(Object.keys(end.fields).sort()).toEqual([
      "category",
      "endDate",
      "fromClient",
      "fromDepartment",
      "fromSite",
      "noticeDays",
      "noticeInLieu",
      "noticeOn",
      "noticeReason",
      "people",
      "reason",
    ]);
    expect(Object.keys(end.refuse!).sort()).toEqual(["redundancyConfirmed", "workerIds"]);
    expect(Object.keys(finalPay.fields).sort()).toEqual(["payDate", "people"]);
    expect(Object.keys(finalPay.refuse!).sort()).toEqual([
      "note",
      "periodStart",
      "reason",
      "workerIds",
    ]);
  });
});

describe("End employment: prepare", () => {
  const base = {
    people: "Bisi Ade, CS-0002",
    endDate: "2026-12-31",
    category: "end_of_season",
    reason: "Season over at the site",
  };

  it("finds people by name or staff ID and keeps the person's words", async () => {
    const out = await end.prepare!(ctx(), base);
    expect(out).toEqual({
      workerIds: [BISI, TUNDE],
      endDate: "2026-12-31",
      category: "end_of_season",
      reason: "Season over at the site",
    });
    expect(endEmploymentWithNoticeSchema.safeParse(out).success).toBe(true);
  });

  it("confirms a redundancy's s.20 points only through the card, and only for a redundancy", async () => {
    const out = (await end.prepare!(ctx(), { ...base, category: "redundancy" })) as Row;
    expect(out.redundancyConfirmed).toBe("on");
    expect(endEmploymentWithNoticeSchema.parse(out).redundancyConfirmed).toBe(true);
    const other = (await end.prepare!(ctx(), base)) as Row;
    expect(other.redundancyConfirmed).toBeUndefined();
  });

  it("carries HR's notice days with their reason, and refuses one without the other", async () => {
    const out = await end.prepare!(ctx(), { ...base, noticeDays: "0", noticeReason: "Agreed" });
    expect(endEmploymentWithNoticeSchema.parse(out).noticeDays).toBe(0);
    // The model sends a number, as the tool's input says.
    const num = await end.prepare!(ctx(), { ...base, noticeDays: 10, noticeReason: "Agreed" });
    expect(endEmploymentWithNoticeSchema.parse(num).noticeDays).toBe(10);
    expect(await end.prepare!(ctx(), { ...base, noticeDays: "10" })).toMatch(/Say why the notice/);
    expect(await end.prepare!(ctx(), { ...base, noticeReason: "Agreed" })).toMatch(/notice days/);
  });

  it("takes the day notice was given, as a date", async () => {
    const out = await end.prepare!(ctx(), { ...base, noticeOn: "2026-12-01" });
    expect(endEmploymentWithNoticeSchema.parse(out).noticeOn).toBe("2026-12-01");
    expect(await end.prepare!(ctx(), { ...base, noticeOn: "last week" })).toMatch(/as a date/);
  });

  // Money review M1: pay in lieu follows the reason unless HR says otherwise, with a reason.
  it("changes pay in lieu from the reason's default only with a reason", async () => {
    const resigned = { ...base, category: "resigned", reason: "Moving to Abuja" };
    expect(await end.prepare!(ctx(), { ...resigned, noticeInLieu: "yes" })).toMatch(
      /Say why the notice or the pay in lieu/,
    );
    const out = await end.prepare!(ctx(), {
      ...resigned,
      noticeInLieu: "yes",
      noticeReason: "Released early at our request",
    });
    expect(endEmploymentWithNoticeSchema.parse(out)).toMatchObject({
      noticeInLieu: true,
      noticeReason: "Released early at our request",
    });
    // The same as the default is no change: dropped, and needs no reason.
    expect(await end.prepare!(ctx(), { ...base, noticeInLieu: "no" })).not.toHaveProperty(
      "noticeInLieu",
    );
    expect(await end.prepare!(ctx(), { ...base, noticeInLieu: "maybe" })).toMatch(/yes or no/);
  });

  // Security review L2: anyone refused means no card at all.
  it("refuses the whole card when anyone on it can't be ended", async () => {
    planned({ [TUNDE]: "Already has a last working day" });
    const out = await end.prepare!(ctx(), base);
    expect(out).toMatch(/^Nobody can be ended on this card: 1 of 2 can't be/);
    expect(out).toContain("Tunde Bakare: Already has a last working day");
  });

  it("refuses an unknown reason, a long reason, a bad date and one's own record", async () => {
    expect(await end.prepare!(ctx(), { ...base, category: "fired" })).toMatch(/Say why/);
    expect(await end.prepare!(ctx(), { ...base, reason: "x".repeat(201) })).toMatch(/200/);
    expect(await end.prepare!(ctx(), { ...base, endDate: "next week" })).toMatch(/as a date/);
    loaders.loadOwnWorkerIds.mockResolvedValue(new Set([TUNDE]));
    expect(await end.prepare!(ctx(), base)).toBe("Someone else ends your own employment.");
  });

  it("leaves anyone on an undecided probation to their page, where the decision is recorded", async () => {
    const tables: Record<string, Row[]> = {
      worker_probations: [
        { id: "p-bisi", worker_id: BISI },
        { id: "p-tunde", worker_id: TUNDE },
      ],
      // Only a confirmed or ended decision settles a probation.
      probation_decisions: [
        { probation_id: "p-tunde", decision: "confirmed" },
        { probation_id: "p-bisi", decision: "extended" },
      ],
    };
    const probationDb = {
      from(table: string) {
        let rows = tables[table] ?? [];
        const builder: Record<string, unknown> = {};
        for (const m of ["select", "eq"]) builder[m] = () => builder;
        builder.in = (column: string, values: unknown[]) => {
          rows = rows.filter((r) => values.includes(r[column]));
          return builder;
        };
        builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
        return builder;
      },
    };
    const c = { supabase: probationDb, organisationId: ORG, userId: "u1", role: "hr" } as never;
    expect(await end.prepare!(c, base)).toMatch(/^1 of these people is on probation/);
    expect(await end.prepare!(c, { ...base, people: "Tunde Bakare" })).toMatchObject({
      workerIds: [TUNDE],
    });
  });

  it("refuses a name nobody has", async () => {
    expect(typeof (await end.prepare!(ctx(), { ...base, people: "Nobody Here" }))).toBe("string");
  });
});

const p = (over: Partial<OffboardPerson> = {}): OffboardPerson => ({
  workerId: BISI,
  name: "Bisi Ade",
  staffId: "CS-0001",
  startDate: "2025-01-06",
  refusal: null,
  futureShifts: 3,
  leavePending: 0,
  leaveApproved: 0,
  serviceMonths: 22,
  presetDays: 5,
  noticeDays: 5,
  noticeLabel: "1 week",
  noticeEndsOn: "2026-12-11",
  unworkedDays: 0,
  outcome: "worked",
  probationUndecided: false,
  finalPayDueOn: "2026-12-31",
  pay: null,
  ...over,
});
const plan = (over: Partial<OffboardPlan> = {}): OffboardPlan => ({
  endDate: "2026-12-31",
  noticeOn: "2026-12-04",
  category: "end_of_season",
  probationNoticeDays: 1,
  policyId: null,
  people: [p()],
  showPay: false,
  payUnavailable: false,
  totals: null,
  regularPayDate: null,
  ...over,
});

describe("End employment: the card's rows", () => {
  it("names preset A with the adviser line, and each person's notice and due date", () => {
    const out = describeOffboard(plan(), { noticeDays: null, noticeInLieu: null });
    const text = JSON.stringify(out);
    expect(text).toContain("A, Labour Act minimum notice. Confirm with an adviser.");
    expect(text).toContain("Bisi Ade · CS-0001");
    expect(text).toContain("notice 1 week (5 days), worked to 11 Dec 2026");
    expect(text).toContain("final pay due 31 Dec 2026");
    expect(out.summary).toContain("1 worked, 0 paid in lieu");
    expect(OFFBOARDING_ADVISER_NOTE).toContain("Confirm with an adviser");
  });

  // Money review H1: only the notice days not worked by the last day are paid in lieu.
  it("says how many notice days after the last day are paid in lieu, or not", () => {
    const lieu = p({
      noticeDays: 20,
      presetDays: 20,
      noticeLabel: "1 month",
      noticeEndsOn: "2027-01-05",
      unworkedDays: 3,
      outcome: "in_lieu",
    });
    const text = JSON.stringify(
      describeOffboard(plan({ people: [lieu] }), { noticeDays: null, noticeInLieu: null }),
    );
    expect(text).toContain(
      "notice 1 month (20 days) to 5 Jan 2027, 3 days not worked, paid in lieu",
    );
    const resigned = describeOffboard(
      plan({ category: "resigned", people: [{ ...lieu, outcome: "not_owed" }] }),
      { noticeDays: null, noticeInLieu: null },
    );
    expect(JSON.stringify(resigned)).toContain("3 days not worked, not paid in lieu");
    expect(resigned.summary).toContain("0 paid in lieu, 1 not paid in lieu");
    expect(resigned.changes.find((c) => c.label === "Notice given on")?.after).toBe("4 Dec 2026");
  });

  it("shows no pay figure for a role that doesn't see pay", () => {
    const text = JSON.stringify(describeOffboard(plan(), { noticeDays: null, noticeInLieu: null }));
    expect(text).not.toMatch(/₦/);
    expect(text).not.toContain("Final pay, all");
  });

  it("shows the engine's estimate and the regular run's later date to the roles that see pay", () => {
    const out = describeOffboard(
      plan({
        showPay: true,
        totals: { netKobo: 15_000_000n, grossKobo: 18_000_000n } as never,
        regularPayDate: "2027-01-25",
        people: [
          p({ pay: { netKobo: 15_000_000n, grossKobo: 18_000_000n, leaveInLieuDays: 3 } as never }),
        ],
      }),
      { noticeDays: null, noticeInLieu: null },
    );
    const text = JSON.stringify(out);
    expect(text).toContain("Final pay, all (estimate)");
    expect(text).toMatch(/₦150,000(\.00)? net/);
    expect(text).toContain("Regular run pays");
  });

  it("lists the s.20 points for a redundancy as statements the person confirms", () => {
    const out = describeOffboard(plan({ category: "redundancy" }), {
      noticeDays: null,
      noticeInLieu: null,
    });
    const s20 = out.changes.filter((c) => c.label.startsWith("Labour Act s.20"));
    expect(s20).toHaveLength(3);
    for (const c of s20) expect(c.after).toMatch(/^You confirm: /);
  });

  it("shows HR's notice days and refuses the whole card when anyone can't be ended", () => {
    const changed = describeOffboard(plan(), { noticeDays: 0, noticeInLieu: null });
    expect(changed.changes.find((c) => c.label === "Notice days")?.after).toContain("0 for");
    const refused = describeOffboard(
      plan({ people: [p(), p({ workerId: TUNDE, refusal: "Already left" })] }),
      { noticeDays: null, noticeInLieu: null },
    );
    expect(refused.summary).toMatch(/^Nobody can be ended yet/);
  });

  it("keeps every row within a card's 200 characters", () => {
    const out = describeOffboard(
      plan({
        showPay: true,
        totals: { netKobo: 1n, grossKobo: 1n } as never,
        people: [
          p({
            name: "Oluwaseunfunmi Adebayo-Ogunleye",
            leaveApproved: 4,
            leavePending: 2,
            futureShifts: 12,
            pay: { netKobo: 99_999_999_99n, grossKobo: 1n, leaveInLieuDays: 12 } as never,
          }),
        ],
      }),
      { noticeDays: null, noticeInLieu: null },
    );
    for (const c of out.changes) expect(c.after.length, c.label).toBeLessThanOrEqual(200);
  });
});

describe("Final pay: prepare", () => {
  const leavers = [
    leaver(BISI, "Bisi", "Ade", "CS-0001", "2026-12-10"),
    leaver(TUNDE, "Tunde", "Bakare", "CS-0002", "2026-12-15"),
    leaver(KOLA, "Kola", "Adebayo", "CS-0003", "2027-01-05"),
  ];

  it("prepares a final-pay run in their period, paid on their shared last day", async () => {
    const same = [
      leaver(BISI, "Bisi", "Ade", "CS-0001", "2026-12-15"),
      leaver(TUNDE, "Tunde", "Bakare", "CS-0002", "2026-12-15"),
    ];
    const out = await finalPay.prepare!(ctx(same), { people: "Bisi Ade, CS-0002" });
    expect(out).toEqual({
      periodStart: "2026-11-20",
      payDate: "2026-12-15",
      reason: "final_pay",
      note: "Final pay for leavers, prepared with Lira",
      workerIds: [BISI, TUNDE].sort(),
    });
    expect(createOffCycleRunSchema.safeParse(out).success).toBe(true);
  });

  // Money review M3: different last days with some still ahead need one card per last day.
  it("refuses different last days while some are ahead, else pays the earliest due date from today", async () => {
    expect(await finalPay.prepare!(ctx(leavers), { people: "Bisi Ade, CS-0002" })).toMatch(
      /one card per last day/,
    );
    const mixed = [
      leaver(BISI, "Bisi", "Ade", "CS-0001", "2026-11-25"),
      leaver(TUNDE, "Tunde", "Bakare", "CS-0002", "2026-12-10"),
    ];
    expect(await finalPay.prepare!(ctx(mixed), { people: "Bisi Ade, Tunde Bakare" })).toMatch(
      /one card per last day/,
    );
    const past = [
      leaver(BISI, "Bisi", "Ade", "CS-0001", "2026-11-25"),
      leaver(TUNDE, "Tunde", "Bakare", "CS-0002", "2026-11-28"),
    ];
    expect(await finalPay.prepare!(ctx(past), { people: "Bisi Ade, Tunde Bakare" })).toMatchObject({
      payDate: "2026-12-04",
    });
  });

  // Money review L3: Confirm refuses when a pay rate in force on the last day or an adjustment moved.
  it("pins the leavers, their pay rate on the last day and their adjustments", async () => {
    const tables = (rate: string, adjustment: string): Record<string, Row[]> => ({
      workers: [leaver(BISI, "Bisi", "Ade", "CS-0001", "2026-12-10")],
      pay_rates: [
        {
          id: rate,
          worker_id: BISI,
          pay_type: "monthly",
          effective_from: "2026-01-01",
          effective_to: null,
          created_at: "x",
        },
        // Not in force on the last day: never part of the pin.
        {
          id: `old-${adjustment}`,
          worker_id: BISI,
          pay_type: "monthly",
          effective_from: "2025-01-01",
          effective_to: "2025-12-31",
          created_at: "x",
        },
      ],
      payroll_adjustments: [{ id: adjustment, worker_id: BISI, amount_kobo: "100" }],
    });
    const tableDb = (t: Record<string, Row[]>) =>
      ({
        supabase: {
          from(table: string) {
            const builder: Record<string, unknown> = {};
            let rows = t[table] ?? [];
            for (const m of ["select", "eq", "in", "order", "limit"]) builder[m] = () => builder;
            // The next page of a read: these few rows are all on the first.
            builder.gt = () => ((rows = []), builder);
            builder.then = (resolve: (v: unknown) => unknown) =>
              resolve({ data: rows, error: null });
            return builder;
          },
        },
        organisationId: ORG,
      }) as never;
    const pin = (t: Record<string, Row[]>) => finalPay.pin!(tableDb(t), { workerIds: [BISI] });
    const first = await pin(tables("r1", "a1"));
    expect(await pin(tables("r1", "a1"))).toBe(first);
    expect(await pin(tables("r2", "a1"))).not.toBe(first);
    expect(await pin(tables("r1", "a2"))).not.toBe(first);
  });

  it("pays today once their last day has passed, or on the date asked", async () => {
    const past = [leaver(BISI, "Bisi", "Ade", "CS-0001", "2026-11-25")];
    expect(await finalPay.prepare!(ctx(past), { people: "Bisi Ade" })).toMatchObject({
      payDate: "2026-12-04",
    });
    expect(
      await finalPay.prepare!(ctx(past), { people: "Bisi Ade", payDate: "2026-12-05" }),
    ).toMatchObject({ payDate: "2026-12-05" });
  });

  it("refuses leavers in different pay periods, anyone without a last day, and one's own", async () => {
    expect(await finalPay.prepare!(ctx(leavers), { people: "Bisi Ade, Kola Adebayo" })).toMatch(
      /different pay periods/,
    );
    expect(await finalPay.prepare!(ctx(leavers), { people: "Ngozi Eze" })).toMatch(
      /no last working day/,
    );
    loaders.loadOwnWorkerIds.mockResolvedValue(new Set([BISI]));
    expect(await finalPay.prepare!(ctx(leavers), { people: "Bisi Ade" })).toBe(
      "Someone else prepares your own final pay.",
    );
  });

  it("refuses more than 20 leavers and a pay date far past the period", async () => {
    const many = Array.from({ length: 21 }, (_, i) => `Person ${i}`).join(", ");
    expect(await finalPay.prepare!(ctx(leavers), { people: many })).toMatch(/up to 20/);
    expect(
      await finalPay.prepare!(ctx(leavers), { people: "Bisi Ade", payDate: "2027-03-01" }),
    ).toMatch(/45 days/);
  });

  it("lists each leaver's last day and due date before the run's totals", async () => {
    // (One run for different last days is made on the payroll screen; the rows still say so.)
    const out = await finalPay.context!(ctx(leavers), {
      workerIds: [BISI, TUNDE],
      payDate: "2026-12-15",
    });
    expect(out.rows.map((r) => r.label)).toEqual(["Bisi Ade · CS-0001", "Tunde Bakare · CS-0002"]);
    expect(out.rows[0]!.after).toContain("this run pays later");
    expect(out.note).toContain("1 leaver's final pay is due before 15 Dec 2026");
  });
});

// Slice L2.20, money review L1 and re-review: with no notice recorded for an ending the card
// warns that notice in lieu was not pre-filled (the probation wording when a decision shows it),
// unless pay in lieu of notice stands for the current employment. Warn, never block.
describe("the final-pay card's notice warning (L2.20)", () => {
  const tables = (t: Record<string, Row[] | "error">) =>
    ({
      supabase: {
        from(table: string) {
          const builder: Record<string, unknown> = {};
          for (const m of ["select", "eq", "not", "in", "order", "limit"]) {
            builder[m] = () => builder;
          }
          let rows = t[table];
          builder.gt = () => ((rows = []), builder);
          builder.then = (resolve: (v: unknown) => unknown) =>
            resolve(
              rows === "error"
                ? { data: null, error: { code: "42501" } }
                : { data: rows ?? [], error: null },
            );
          return builder;
        },
      },
      organisationId: ORG,
    }) as never;
  const workers = [
    { ...leaver(BISI, "Bisi", "Ade", "CS-0001", "2026-12-01"), start_date: "2026-10-01" },
    { ...leaver(TUNDE, "Tunde", "Bakare", "CS-0002", "2026-12-01"), start_date: "2026-10-01" },
    { ...leaver(KOLA, "Kola", "Adebayo", "CS-0003", "2026-12-01"), start_date: "2026-10-01" },
  ];
  const PROBATION = "Ended during probation: notice in lieu not pre-filled. Check the notice days.";
  const NEUTRAL = "Notice in lieu not pre-filled. Check the notice days.";
  const BASE = "Last day 1 Dec 2026; final pay due 1 Dec 2026";
  const offboarding = (workerId: string) => ({
    worker_id: workerId,
    end_date: "2026-12-01",
    notice_days: 1,
    unworked_notice_days: 1,
    notice_outcome: "in_lieu",
    created_at: "2026-11-28T09:00:00Z",
  });
  const run = (over: Record<string, unknown> = {}) => ({
    status: "draft",
    kind: "off_cycle",
    discarded_at: null,
    period_end: "2026-12-19",
    ...over,
  });
  const rowsOf = async (t: Record<string, Row[] | "error">) => {
    const out = await finalPay.context!(tables({ workers, ...t }), {
      workerIds: [BISI, TUNDE, KOLA],
      payDate: "2026-12-01",
    });
    return new Map(out.rows.map((r) => [r.label.split(" · ")[1]!, r.after]));
  };

  it("uses the probation wording only for a readable probation ending of this employment", async () => {
    const after = await rowsOf({
      probation_decisions: [
        // Bisi: ended through the probation decision; nothing recorded.
        { worker_id: BISI, decision: "ended", decided_on: "2026-11-28" },
        // Tunde: an earlier employment's ending, before this start: the neutral warning.
        { worker_id: TUNDE, decision: "ended", decided_on: "2026-03-02" },
      ],
      // Kola: ended with notice through End employment: nothing to warn about.
      worker_offboardings: [offboarding(KOLA)],
    });
    expect(after.get("CS-0001")).toBe(`${BASE}. ${PROBATION}`);
    expect(after.get("CS-0002")).toBe(`${BASE}. ${NEUTRAL}`);
    expect(after.get("CS-0003")).toBe(BASE);
  });

  it("fails toward the neutral warning when decisions or notices can't be read", async () => {
    const after = await rowsOf({
      probation_decisions: "error",
      worker_offboardings: "error",
      payroll_final_pay_items: "error",
    });
    for (const id of ["CS-0001", "CS-0002", "CS-0003"]) {
      expect(after.get(id)).toBe(`${BASE}. ${NEUTRAL}`);
    }
  });

  it("stops once pay in lieu of notice stands for the current employment", async () => {
    const after = await rowsOf({
      probation_decisions: [{ worker_id: BISI, decision: "ended", decided_on: "2026-11-28" }],
      payroll_final_pay_items: [
        // Bisi: on a standing final-pay run of this employment.
        { worker_id: BISI, payroll_runs: run() },
        // Tunde: only on a reversed run, a reversal and a discarded run.
        { worker_id: TUNDE, payroll_runs: run({ status: "reversed" }) },
        { worker_id: TUNDE, payroll_runs: run({ kind: "reversal" }) },
        { worker_id: TUNDE, payroll_runs: run({ discarded_at: "2026-11-30T10:00:00Z" }) },
        // Kola: only on an earlier employment's run (period ended before this start).
        { worker_id: KOLA, payroll_runs: run({ period_end: "2026-04-19" }) },
      ],
    });
    expect(after.get("CS-0001")).toBe(BASE);
    expect(after.get("CS-0002")).toBe(`${BASE}. ${NEUTRAL}`);
    expect(after.get("CS-0003")).toBe(`${BASE}. ${NEUTRAL}`);
  });
});
