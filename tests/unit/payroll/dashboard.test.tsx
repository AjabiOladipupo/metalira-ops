/**
 * Slice 13.9: the Pay staff dashboard's sums. Made-up people and pay; every expected figure is
 * worked out by hand here, never read back from the code.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PayOverview } from "@/app/app/payroll/_components/pay-overview";
import {
  buildPayDashboard,
  howCounted,
  payChange,
  paySentence,
  type DashboardRun,
  type DashboardSlip,
} from "@/lib/payroll/dashboard";
import { NONE } from "@/lib/people-filters";
import { plainSay } from "@/lib/words";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const DEC = "2026-12-01";
const run = (id: string, over: Partial<DashboardRun> = {}): DashboardRun => ({
  id,
  kind: "regular",
  status: "released",
  reversesRunId: null,
  periodEnd: "2026-12-19",
  payDate: "2026-12-24",
  offCycleReason: null,
  discardedAt: null,
  calculatedAt: "2026-12-14T09:00:00Z",
  needsRecalculation: false,
  ...over,
});
/** Gross naira in, the rest at simple rates: PAYE 10%, pension 8% and 10%, NSITF 1%. */
const slip = (runId: string, workerId: string, naira: number, taken = 0): DashboardSlip => {
  const gross = BigInt(naira) * 100n;
  const paye = gross / 10n;
  const pensionEmployee = (gross * 8n) / 100n;
  const pensionEmployer = gross / 10n;
  const nsitf = gross / 100n;
  const otherDeductions = BigInt(taken) * 100n;
  return {
    runId,
    workerId,
    amounts: {
      gross,
      paye,
      pensionEmployee,
      pensionEmployer,
      nhf: 0n,
      otherDeductions,
      net: gross - paye - pensionEmployee - otherDeductions,
      nsitf,
      itf: 0n,
      employerCost: gross + pensionEmployer + nsitf,
    },
  };
};
const departments = [
  { id: "ops", name: "Operations", parentId: null },
  { id: "wh", name: "Warehouse", parentId: "ops" },
  { id: "hq", name: "Head office", parentId: null },
];
const departmentOf = new Map<string, string | null>([
  ["ada", "ops"],
  ["bola", "wh"],
  ["chidi", "hq"],
  ["dayo", null],
]);
const build = (
  runs: DashboardRun[],
  slips: DashboardSlip[],
  over: {
    department?: string;
    month?: string;
    broken?: string[];
    unpaid?: Record<string, string[]>;
  } = {},
) =>
  buildPayDashboard({
    runs,
    slips,
    broken: new Set(over.broken ?? []),
    departmentOf,
    departments,
    stillUnpaid: new Map(Object.entries(over.unpaid ?? {})),
    month: over.month ?? DEC,
    department: over.department ?? null,
  });

const nov = run("nov", { periodEnd: "2026-11-19" });
const twoMonths = () => ({
  runs: [run("dec"), nov],
  slips: [
    slip("dec", "ada", 100_000),
    slip("dec", "bola", 60_000),
    slip("dec", "chidi", 200_000),
    slip("dec", "dayo", 40_000),
    slip("nov", "ada", 100_000),
    slip("nov", "chidi", 220_000),
  ],
});

describe("which runs count", () => {
  it("released is final; draft, in review and approved are estimates", () => {
    expect(howCounted(run("a"))).toBe("final");
    for (const status of ["draft", "review", "approved"] as const) {
      expect(howCounted(run("a", { status }))).toBe("estimate");
    }
  });
  it("leaves out a draft not worked out, a discarded one, a reversal and the run it reversed", () => {
    expect(howCounted(run("a", { status: "draft", calculatedAt: null }))).toBeNull();
    expect(howCounted(run("a", { status: "draft", discardedAt: "2026-12-15" }))).toBeNull();
    expect(howCounted(run("a", { kind: "reversal", status: "approved" }))).toBeNull();
    expect(howCounted(run("a", { status: "reversed" }))).toBeNull();
  });
  it("every off-cycle run counts, in the month its pay period ends in", () => {
    const { runs, slips } = twoMonths();
    const d = build(
      [
        ...runs,
        run("final", { kind: "off_cycle", offCycleReason: "final_pay" }),
        run("late", {
          kind: "off_cycle",
          offCycleReason: "correction",
          periodEnd: "2026-11-19",
        }),
      ],
      [...slips, slip("final", "dayo", 30_000), slip("late", "ada", 5_000)],
    );
    expect(d.month.amounts.gross).toBe(430_000_00n);
    expect(d.previous.amounts.gross).toBe(325_000_00n);
    // Dayo is on two of December's runs and counts once.
    expect(d.month.people).toBe(4);
    expect(d.month.estimate).toBe(false);
  });
});

describe("the figures", () => {
  it("cards, departments and take-home add up to the kobo", () => {
    const { runs, slips } = twoMonths();
    const d = build(runs, slips);
    expect(d.month.amounts).toMatchObject({
      gross: 400_000_00n,
      paye: 40_000_00n,
      pensionEmployee: 32_000_00n,
      pensionEmployer: 40_000_00n,
      net: 328_000_00n,
      employerCost: 444_000_00n,
    });
    expect(d.departments.map((r) => [r.label, r.amounts.gross])).toEqual([
      ["Head office", 200_000_00n],
      ["Operations", 100_000_00n],
      ["Operations > Warehouse", 60_000_00n],
      ["No department", 40_000_00n],
    ]);
    expect(d.departments.reduce((n, r) => n + r.amounts.gross, 0n)).toBe(d.month.amounts.gross);
    expect(d.departments.reduce((n, r) => n + r.people, 0)).toBe(d.month.people);
    expect(d.trend.map((m) => m.key)).toEqual(["2026-11-01", DEC]);
  });

  it("total pay plus the company's contributions is what the same payslips cost it", () => {
    const { runs, slips } = twoMonths();
    for (const department of [undefined, "ops", NONE]) {
      const a = build(runs, slips, { department }).month.amounts;
      expect(a.gross + a.pensionEmployer + a.nsitf + a.itf).toBe(a.employerCost);
      expect(a.gross - a.paye - a.pensionEmployee - a.nhf - a.otherDeductions).toBe(a.net);
    }
  });

  it("a department takes in those under it, and the change is under the same filter", () => {
    const { runs, slips } = twoMonths();
    const d = build(runs, slips, { department: "ops" });
    expect(d.month.amounts.gross).toBe(160_000_00n);
    expect(d.month.people).toBe(2);
    expect(payChange(d, DEC)).toEqual({
      kind: "change",
      kobo: 60_000_00n,
      text: "Up 60% on November 2026",
      estimate: false,
    });
    expect(build(runs, slips, { department: "wh" }).month.people).toBe(1);
    expect(build(runs, slips, { department: NONE }).month.amounts.gross).toBe(40_000_00n);
  });

  it("people paid leaves out anyone with no take-home, and says so", () => {
    const d = build([run("dec")], [slip("dec", "ada", 1_000, 820), slip("dec", "bola", 1_000)]);
    expect(d.month.people).toBe(1);
    expect(d.month.nothingToTake).toBe(1);
  });
});

describe("the change from last month", () => {
  it("says up or down, and is an estimate when either month is", () => {
    const { runs, slips } = twoMonths();
    expect(payChange(build(runs, slips), DEC)).toMatchObject({
      kobo: 80_000_00n,
      text: "Up 25% on November 2026",
      estimate: false,
    });
    for (const id of ["dec", "nov"]) {
      const d = build(
        runs.map((r) => (r.id === id ? { ...r, status: "review" as const } : r)),
        slips,
      );
      expect(payChange(d, DEC)).toMatchObject({ kind: "change", estimate: true });
    }
  });
  it("isn't compared while a month has no main run", () => {
    const final = run("final", { kind: "off_cycle", offCycleReason: "final_pay" });
    const slips = [slip("nov", "ada", 100_000), slip("final", "dayo", 30_000)];
    const draft = run("dec", { status: "draft", calculatedAt: null });
    const d = build([final, draft, nov], slips);
    expect(payChange(d, DEC)).toEqual({
      kind: "none",
      why: "This month's main run isn't worked out yet",
    });
    expect(d.month.estimate).toBe(true);
    expect(paySentence(d, null, DEC)).toBe("Estimate: December 2026 pay is ₦30,000 for 1 person.");
    // Released, and no main run exists: final for what it holds, not an estimate for good.
    const only = build([final, nov], slips);
    expect(only.month.estimate).toBe(false);
    expect(draw(only)).toContain("People paid");
    expect(draw(only)).toContain("December 2026 has no main run, only off-cycle pay.");
    expect(payChange(only, DEC)).toEqual({
      kind: "none",
      why: "This month's main run isn't there, only off-cycle pay",
    });
    expect(payChange(build([nov], slips, { month: "2026-11-01" }), DEC)).toEqual({
      kind: "none",
      why: "October 2026 has no pay run",
    });
  });
});

describe("two main runs in one month (the pay calendar moved)", () => {
  // 20 Nov to 19 Dec, then 1 to 31 Dec, then January: the same people on the same pay.
  const JAN = "2027-01-01";
  const runs = [
    run("jan", { periodEnd: "2027-01-31" }),
    run("dec2", { periodEnd: "2026-12-31" }),
    run("dec"),
    nov,
  ];
  const slips = ["jan", "dec2", "dec", "nov"].map((id) => slip(id, "ada", 100_000));

  it("compares neither December nor January, and says why under the cards", () => {
    const why = "December 2026 has two main runs";
    const december = build(runs, slips);
    expect(december.month.amounts.gross).toBe(200_000_00n);
    expect(payChange(december, DEC)).toEqual({ kind: "none", why });
    expect(payChange(build(runs, slips, { month: JAN }), JAN)).toEqual({ kind: "none", why });
    expect(draw(december)).toContain("December 2026 has two main runs, because the pay calendar");
    expect(paySentence(december, null, DEC)).toBe("December 2026 pay is ₦200,000 for 1 person.");
  });

  it("compares again once both months have one", () => {
    const after = [run("feb", { periodEnd: "2027-02-28" }), ...runs];
    const d = build(after, [...slips, slip("feb", "ada", 100_000)], { month: "2027-02-01" });
    expect(payChange(d, DEC)).toMatchObject({ kind: "change", kobo: 0n });
  });
});

describe("a run that doesn't equal its payslips", () => {
  it("blanks its own month only", () => {
    const { runs, slips } = twoMonths();
    const d = build(
      runs,
      slips.filter((s) => s.runId !== "nov"),
      { broken: ["nov"] },
    );
    expect(d.month.broken).toEqual([]);
    expect(d.month.amounts.gross).toBe(400_000_00n);
    expect(payChange(d, DEC)).toEqual({
      kind: "none",
      why: "November 2026's figures aren't shown",
    });
    const html = draw(d);
    expect(html).toContain("The payslips on");
    expect(html).toContain('href="/app/payroll/nov"');
    expect(html).toContain("November 2026: Not shown");
    expect(html).toContain("₦400,000.00");

    const blank = draw(
      build(
        runs,
        slips.filter((s) => s.runId !== "dec"),
        { broken: ["dec"] },
      ),
    );
    expect(blank).toContain("Not shown: a run in December 2026 doesn&#x27;t add up.");
    expect(blank).not.toContain("Every department");
    expect(blank).not.toContain("₦0.00");
  });
});

function draw(d: ReturnType<typeof build>) {
  return renderToStaticMarkup(
    <PayOverview
      dashboard={d}
      thisMonth={DEC}
      department={null}
      departmentHref={(k) => `/app/payroll?dept=${k}`}
      moneyOverview
      nested
      unpaidRead
      say={plainSay}
    />,
  );
}

describe("the page's words", () => {
  it("says the company's pension share isn't part of total pay, and what is still open", () => {
    const { slips } = twoMonths();
    const html = draw(
      build(
        [
          { ...run("dec"), status: "approved" },
          nov,
          run("rev", { kind: "reversal", status: "review", reversesRunId: "dec" }),
        ],
        slips,
      ),
    );
    expect(html).toContain("which isn&#x27;t part of total pay");
    expect(html).toContain(
      '<a href="/app/payroll/dec">Main run, pay date 24 Dec 2026</a> is approved and not released yet, and a reversal of it is waiting',
    );
    expect(html).toContain("Each department counts only the people placed directly in it.");
    expect(html).toContain("People to pay");
    expect(html).toContain("No department");
    // Both charts have a table.
    expect(html.match(/Show as a table/g)).toHaveLength(2);
    expect(html).toContain("Money overview");
  });

  it("says when someone paid here was left out of the bank file, under the same filter", () => {
    const { runs, slips } = twoMonths();
    const unpaid = { dec: ["bola"] };
    expect(draw(build(runs, slips, { unpaid }))).toContain(
      "Someone left out of the bank file counts here.",
    );
    expect(build(runs, slips, { unpaid, department: "ops" }).month.stillUnpaid).toHaveLength(1);
    expect(build(runs, slips, { unpaid, department: "hq" }).month.stillUnpaid).toEqual([]);
    expect(draw(build(runs, slips))).not.toContain("left out of the bank file");
  });
});
