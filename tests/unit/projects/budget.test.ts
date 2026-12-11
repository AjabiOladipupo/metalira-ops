/**
 * Slice 8.4: budget and costing (docs/PHASE_8.md "What 8.4 built"). Done-when 3 on the pure maths:
 * fixtures/projects/budget.json adds up, to the kobo, to its budget lines and to the costs,
 * materials and labour tagged to the project. The database's `project_budget` read gives the same
 * figures (tests/rls/project-budget.test.ts).
 */
import { describe, expect, it } from "vitest";

import fixture from "../../../fixtures/projects/budget.json";
import { allocateKobo, sumKobo } from "@/lib/money";
import {
  budgetVersusActual,
  costToDate,
  costsByCategory,
  isBudgetCategory,
  labourActual,
  labourShare,
  labourSplit,
  linesInForce,
  materialsActual,
  projectBudgetFromSources,
  type BudgetLineVersion,
  type ProjectBudgetSources,
} from "@/lib/project-budget";
import type { CostSchedule } from "@/lib/revenue/costs";

function sources(): ProjectBudgetSources {
  return {
    asOf: fixture.asOf,
    versions: fixture.versions.map((v) => {
      if (!isBudgetCategory(v.category)) throw new Error(v.category);
      return { ...v, category: v.category, amountKobo: BigInt(v.amountKobo) };
    }),
    costEntries: fixture.costEntries.map((e) => ({
      ...e,
      schedule: e.schedule as CostSchedule,
      amountKobo: BigInt(e.amountKobo),
    })),
    movements: fixture.movements.map((m) => ({
      kind: m.kind === "return" ? "return" : "issue",
      valueKobo: BigInt(m.valueKobo),
      costEntryId: m.costEntryId,
    })),
    projectId: fixture.projectId,
    labourSlips: fixture.labourSlips.map((s) => ({
      costKobo: BigInt(s.costKobo),
      minutes: s.minutes.map((m) => ({ projectId: m.projectId, minutes: BigInt(m.minutes) })),
    })),
    seen: { costs: true, materials: true, labour: true },
  };
}

const big = (v: string) => BigInt(v);

describe("done-when 3: fixtures/projects/budget.json", () => {
  const s = sources();
  const result = projectBudgetFromSources(s, fixture.phases);

  it("keeps only each line's latest version, never a removed one", () => {
    expect(
      linesInForce(s.versions)
        .map((l) => l.id)
        .sort(),
    ).toEqual(["L1v2", "L2", "L4", "L5", "L6v3"]);
  });

  it("counts costs month by month to the month read, reversals netted", () => {
    const byCategory = costsByCategory(s.costEntries, s.asOf);
    expect(Object.fromEntries([...byCategory].map(([k, v]) => [k, v.toString()]))).toEqual(
      fixture.expected.costsByCategory,
    );
    expect(sumKobo([...byCategory.values()])).toBe(big(fixture.expected.costsKobo));
  });

  it("counts materials once: an equipment issue as its cost unless the cost is reversed", () => {
    const reversed = new Set(s.costEntries.flatMap((e) => (e.reversesId ? [e.reversesId] : [])));
    expect(materialsActual(s.movements, reversed)).toBe(big(fixture.expected.materialsKobo));
  });

  it("splits each payslip once over every project and the untagged days", () => {
    expect(s.labourSlips.map((x) => labourShare(x, s.projectId).toString())).toEqual(
      fixture.expected.labourShares,
    );
    expect(labourActual(s.labourSlips, s.projectId)).toBe(big(fixture.expected.labourKobo));
    expect(
      s.labourSlips.map((x) => labourSplit(x).map((p) => [p.projectId, p.shareKobo.toString()])),
    ).toEqual(fixture.expected.labourSplits);
    for (const slip of s.labourSlips) {
      const parts = labourSplit(slip);
      // The parts add up to the payslip exactly: no kobo counted for two projects (review M1).
      expect(sumKobo(parts.map((p) => p.shareKobo))).toBe(slip.costKobo);
      // In project id "C" order, untagged last, as allocate_kobo over those minutes.
      expect(parts.map((p) => p.shareKobo)).toEqual(
        allocateKobo(
          slip.costKobo,
          parts.map((p) => p.minutes),
        ),
      );
    }
  });

  it("never gives a tied kobo to two projects", () => {
    const slip = {
      costKobo: 1n,
      minutes: [
        { projectId: "b", minutes: 1n },
        { projectId: "a", minutes: 1n },
      ],
    };
    expect(labourShare(slip, "a") + labourShare(slip, "b")).toBe(1n);
    expect(labourShare(slip, "a")).toBe(1n);
    expect(labourShare(slip, "z")).toBe(0n);
  });

  it("gives the expected rows, phases and totals to the kobo", () => {
    expect(
      result.rows.map((r) => ({
        key: r.key,
        budgetKobo: r.budgetKobo.toString(),
        actualKobo: r.actualKobo?.toString(),
        varianceKobo: r.varianceKobo?.toString(),
      })),
    ).toEqual(fixture.expected.rows);
    expect(
      result.phases.map((p) => ({
        phaseId: p.phaseId,
        budgetKobo: p.budgetKobo.toString(),
        lines: p.lines.length,
      })),
    ).toEqual(fixture.expected.phases);
    expect(result.totals.budgetKobo).toBe(big(fixture.expected.totals.budgetKobo));
    expect(result.totals.actualKobo).toBe(big(fixture.expected.totals.actualKobo));
    expect(result.totals.varianceKobo).toBe(big(fixture.expected.totals.varianceKobo));
  });

  it("adds up: rows and phases to the lines in force, rows' actuals to the actuals", () => {
    const inForce = linesInForce(s.versions);
    const budget = sumKobo(inForce.map((l) => l.amountKobo));
    expect(sumKobo(result.rows.map((r) => r.budgetKobo))).toBe(budget);
    expect(sumKobo(result.phases.map((p) => p.budgetKobo))).toBe(budget);
    expect(result.totals.budgetKobo).toBe(budget);
    const actual =
      big(fixture.expected.costsKobo) +
      big(fixture.expected.materialsKobo) +
      big(fixture.expected.labourKobo);
    expect(sumKobo(result.rows.map((r) => r.actualKobo ?? 0n))).toBe(actual);
    expect(result.totals.actualKobo).toBe(actual);
    expect(sumKobo(result.rows.map((r) => r.varianceKobo ?? 0n))).toBe(budget - actual);
    // Every line in force sits in exactly one row and one phase.
    expect(result.rows.flatMap((r) => r.lines).length).toBe(inForce.length);
    expect(result.phases.flatMap((p) => p.lines).length).toBe(inForce.length);
  });
});

describe("hidden parts", () => {
  it("shows labour as null, never 0, and no actual total for a role that can't see pay", () => {
    const s = { ...sources(), seen: { costs: true, materials: true, labour: false } };
    const result = projectBudgetFromSources(s, fixture.phases);
    const labour = result.rows.find((r) => r.key === "labour");
    expect(labour?.actualKobo).toBeNull();
    expect(labour?.varianceKobo).toBeNull();
    expect(labour?.budgetKobo).toBe(big("60000001"));
    expect(result.totals.actualKobo).toBeNull();
    expect(result.totals.varianceKobo).toBeNull();
    expect(result.totals.budgetKobo).toBe(big(fixture.expected.totals.budgetKobo));
  });

  it("hides materials with costs, and lists only budgeted cost rows without costs", () => {
    const s = { ...sources(), seen: { costs: false, materials: true, labour: true } };
    const result = projectBudgetFromSources(s, fixture.phases);
    expect(result.rows.find((r) => r.key === "materials")?.actualKobo).toBeNull();
    expect(result.rows.find((r) => r.key === "cost:cat-fuel")).toBeUndefined();
    expect(result.rows.find((r) => r.key === "cost:cat-hire")?.actualKobo).toBeNull();
    expect(result.totals.actualKobo).toBeNull();
  });
});

describe("costToDate", () => {
  const entry = (over: Partial<Parameters<typeof costToDate>[0]>) => ({
    amountKobo: 1000n,
    schedule: "one_off" as CostSchedule,
    startMonth: "2026-01-01",
    endMonth: null,
    spreadMonths: null,
    ...over,
  });

  it("counts nothing before the start month", () => {
    expect(costToDate(entry({ startMonth: "2027-01-01" }), "2026-12-01")).toBe(0n);
  });

  it("gives a spread's earlier months the extra kobo, and a reversal the negative", () => {
    const spread = entry({ schedule: "spread", spreadMonths: 3 });
    expect(costToDate(spread, "2026-01-01")).toBe(334n);
    expect(costToDate(spread, "2026-02-01")).toBe(667n);
    expect(costToDate(spread, "2026-09-01")).toBe(1000n);
    expect(costToDate({ ...spread, amountKobo: -1000n }, "2026-02-01")).toBe(-667n);
  });

  it("counts a monthly cost to its end month or the month read", () => {
    const monthly = entry({ schedule: "recurring_monthly" });
    expect(costToDate(monthly, "2026-03-01")).toBe(3000n);
    expect(costToDate({ ...monthly, endMonth: "2026-02-01" }, "2026-12-01")).toBe(2000n);
  });
});

describe("budgetVersusActual", () => {
  const line = (over: Partial<BudgetLineVersion>): BudgetLineVersion => ({
    id: "x",
    lineId: "x",
    version: 1,
    category: "labour",
    costCategoryId: null,
    phaseId: null,
    description: "Line",
    amountKobo: 100n,
    removed: false,
    ...over,
  });

  it("refuses removed lines", () => {
    expect(() =>
      budgetVersusActual([line({ removed: true })], {
        costs: new Map(),
        materialsKobo: 0n,
        labourKobo: 0n,
      }),
    ).toThrow(RangeError);
  });

  it("leaves out labour and materials that are neither budgeted nor spent", () => {
    const result = budgetVersusActual(
      [line({ category: "cost", costCategoryId: "c", id: "a", lineId: "a" })],
      { costs: new Map([["c", 40n]]), materialsKobo: 0n, labourKobo: 0n },
    );
    expect(result.rows.map((r) => r.key)).toEqual(["cost:c"]);
    expect(result.rows[0]?.varianceKobo).toBe(60n);
    expect(result.phases).toEqual([expect.objectContaining({ phaseId: null, budgetKobo: 100n })]);
  });

  it("puts phases in the plan's order and lines with no phase last", () => {
    const result = budgetVersusActual(
      [
        line({ id: "a", lineId: "a", phaseId: null }),
        line({ id: "b", lineId: "b", phaseId: "second" }),
        line({ id: "c", lineId: "c", phaseId: "first" }),
      ],
      { costs: null, materialsKobo: null, labourKobo: null },
      ["first", "second"],
    );
    expect(result.phases.map((p) => p.phaseId)).toEqual(["first", "second", null]);
    expect(result.totals.budgetKobo).toBe(300n);
    expect(result.totals.actualKobo).toBeNull();
  });
});
