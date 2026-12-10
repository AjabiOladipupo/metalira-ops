/**
 * Slice 7.1: the month maths of costs (src/lib/revenue/costs.ts) against
 * fixtures/revenue/costs.json: one-off, recurring with and without an end, spreads by largest
 * remainder, and a reversal netting every month to zero.
 */
import { describe, expect, it } from "vitest";

import fixture from "../../../fixtures/revenue/costs.json";
import { allocateKoboEvenly, sumKobo, toKobo } from "@/lib/money";
import {
  addMonths,
  costLines,
  costMonthAmounts,
  monthOfDate,
  monthsBetween,
  parseMonthParam,
  totalsBy,
  type CostEntryForLines,
  type CostSchedule,
  type CostTagKind,
} from "@/lib/revenue/costs";

const entries: CostEntryForLines[] = fixture.entries.map((e) => ({
  id: e.id,
  categoryId: e.categoryId,
  amountKobo: toKobo(e.amountKobo),
  schedule: e.schedule as CostSchedule,
  startMonth: e.startMonth,
  endMonth: e.endMonth,
  spreadMonths: e.spreadMonths,
  tagKind: e.tagKind as CostTagKind,
  tagId: e.tagId,
  rebillable: e.rebillable,
  reversesId: e.reversesId,
}));

describe("cost months", () => {
  it("moves and counts months across years", () => {
    expect(addMonths("2026-11-01", 3)).toBe("2027-02-01");
    expect(addMonths("2026-01-01", -1)).toBe("2025-12-01");
    expect(monthsBetween("2026-10-01", "2027-01-01")).toBe(4);
    expect(monthsBetween("2026-10-01", "2026-09-01")).toBe(0);
    expect(monthOfDate("2026-10-31")).toBe("2026-10-01");
    expect(parseMonthParam("2026-13")).toBeNull();
    expect(parseMonthParam("2026-07")).toBe("2026-07-01");
    expect(parseMonthParam("abc")).toBeNull();
  });

  it("gives the fixture's lines to the kobo", () => {
    const lines = costLines(entries, fixture.from, fixture.to);
    expect(
      lines.map((l) => ({ entryId: l.entryId, month: l.month, amountKobo: String(l.amountKobo) })),
    ).toEqual(
      [...fixture.expected.lines].sort((a, b) =>
        a.month === b.month ? a.entryId.localeCompare(b.entryId) : a.month.localeCompare(b.month),
      ),
    );
    const byCategory = Object.fromEntries(
      totalsBy(lines, (l) => l.categoryId).map((t) => [t.key, String(t.amountKobo)]),
    );
    expect(byCategory).toEqual(fixture.expected.byCategory);
    const byTag = Object.fromEntries(
      totalsBy(lines, (l) => l.tagKind).map((t) => [t.key, String(t.amountKobo)]),
    );
    expect(byTag).toEqual(fixture.expected.byTagKind);
    expect(String(sumKobo(lines.map((l) => l.amountKobo)))).toBe(fixture.expected.total);
  });

  it("shares a spread so its months always add up to the amount", () => {
    for (const [amount, months] of [
      [1n, 60],
      [1_000_000_000_000n, 7],
      [100n, 3],
      [999_999n, 12],
    ] as const) {
      const all = costMonthAmounts(
        {
          amountKobo: amount,
          schedule: "spread",
          startMonth: "2026-01-01",
          endMonth: null,
          spreadMonths: months,
        },
        "2026-01-01",
        "2031-12-01",
      );
      expect(all).toHaveLength(months);
      expect(sumKobo(all.map((a) => a.amountKobo))).toBe(amount);
      expect(all.map((a) => a.amountKobo)).toEqual(allocateKoboEvenly(amount, months));
    }
  });

  it("nets a reversal to zero in every month, spreads and recurring alike", () => {
    const original: CostEntryForLines = {
      id: "o",
      categoryId: "c",
      amountKobo: 1_000_003n,
      schedule: "spread",
      startMonth: "2026-10-01",
      endMonth: null,
      spreadMonths: 9,
      tagKind: "site",
      tagId: "s",
      rebillable: false,
      reversesId: null,
    };
    const recurring: CostEntryForLines = {
      ...original,
      id: "p",
      schedule: "recurring_monthly",
      spreadMonths: null,
    };
    const reversals = [original, recurring].map((e) => ({
      ...e,
      id: `r-${e.id}`,
      amountKobo: -e.amountKobo,
      reversesId: e.id,
    }));
    const lines = costLines([original, recurring, ...reversals], "2026-10-01", "2027-09-01");
    for (const t of totalsBy(lines, (l) => `${l.month}|${l.originalId}`)) {
      expect(t.amountKobo, t.key).toBe(0n);
    }
  });

  it("keeps a recurring cost to its end month and the window", () => {
    const months = costMonthAmounts(
      {
        amountKobo: 5n,
        schedule: "recurring_monthly",
        startMonth: "2026-11-01",
        endMonth: "2027-02-01",
        spreadMonths: null,
      },
      "2026-12-01",
      "2027-06-01",
    );
    expect(months.map((m) => m.month)).toEqual(["2026-12-01", "2027-01-01", "2027-02-01"]);
  });

  it("refuses more than 12 months or a bad spread", () => {
    expect(() => costLines(entries, "2026-01-01", "2027-01-01")).toThrow(RangeError);
    expect(() =>
      costMonthAmounts(
        {
          amountKobo: 5n,
          schedule: "spread",
          startMonth: "2026-01-01",
          endMonth: null,
          spreadMonths: 61,
        },
        "2026-01-01",
        "2026-12-01",
      ),
    ).toThrow(RangeError);
  });
});
