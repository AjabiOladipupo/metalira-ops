/**
 * Slice 7.2: the stock maths (src/lib/materials/stock.ts), the twin of the database's
 * private.stock_average_value. Fixture fixtures/materials/three-sites.json (Phase 7 done-when
 * item 2): one bulk purchase issued across three sites, each share at the moving weighted average,
 * adding up exactly.
 */
import { describe, expect, it } from "vitest";

import fixture from "../../../fixtures/materials/three-sites.json";
import expected from "../../../fixtures/materials/three-sites.expected.json";
import { sumKobo, toKobo } from "@/lib/money";
import {
  averageValue,
  formatQuantity,
  isCostedEquipment,
  isLowStock,
  parseQuantityToMilli,
  replay,
  settleValue,
  unitCost,
  valueAt,
  type LedgerStep,
} from "@/lib/materials/stock";

const steps: LedgerStep[] = fixture.movements.map((m) =>
  m.kind === "purchase"
    ? { kind: "purchase", qtyMilli: BigInt(m.qtyMilli), totalKobo: toKobo(m.totalKobo!) }
    : { kind: "issue", qtyMilli: -BigInt(m.qtyMilli), label: m.site },
);

describe("three sites (Phase 7 done-when 2)", () => {
  it("values each site's share at the moving average and adds up to the purchase", () => {
    const rows = replay(steps);
    const issues = rows.filter((r) => r.kind === "issue");
    expect(
      issues.map((r) => ({
        site: r.label,
        qtyMilli: (-r.qtyMilli).toString(),
        valueKobo: (-r.valueKobo).toString(),
      })),
    ).toEqual(expected.issues);
    expect(
      issues.map((r) => ({
        qtyMilli: r.after.qtyMilli.toString(),
        valueKobo: r.after.valueKobo.toString(),
      })),
    ).toEqual(expected.afterEachIssue);
    expect(sumKobo(issues.map((r) => -r.valueKobo)).toString()).toBe(expected.issuedTotalKobo);
    expect(expected.issuedTotalKobo).toBe(fixture.movements[0]!.totalKobo);
  });
});

describe("moving average", () => {
  it("rounds half up once a movement and takes the whole value with the last unit", () => {
    const onHand = { qtyMilli: 3000n, valueKobo: 1000n };
    expect(averageValue(onHand, 1000n, 0n)).toBe(333n);
    expect(averageValue({ qtyMilli: 2000n, valueKobo: 667n }, 1000n, 0n)).toBe(334n);
    expect(averageValue({ qtyMilli: 1000n, valueKobo: 333n }, 1000n, 0n)).toBe(333n);
    expect(averageValue(onHand, 3000n, 0n)).toBe(1000n);
  });

  it("values beyond what is on hand at the fallback unit cost", () => {
    expect(averageValue({ qtyMilli: 1000n, valueKobo: 500n }, 3000n, 400n)).toBe(1300n);
    expect(averageValue({ qtyMilli: 0n, valueKobo: 0n }, 2500n, 400n)).toBe(1000n);
    expect(averageValue({ qtyMilli: -1000n, valueKobo: -400n }, 500n, 401n)).toBe(201n);
    expect(() => averageValue({ qtyMilli: 1n, valueKobo: 1n }, 0n, 0n)).toThrow(RangeError);
  });

  it("never drifts across many purchases and issues", () => {
    const many: LedgerStep[] = [];
    for (let i = 1; i <= 40; i++) {
      many.push({ kind: "purchase", qtyMilli: BigInt(i * 333), totalKobo: BigInt(i * 1001 + 7) });
      many.push({ kind: "issue", qtyMilli: -BigInt(i * 111) });
    }
    const rows = replay(many);
    const last = rows.at(-1)!.after;
    expect(last.valueKobo).toBe(sumKobo(rows.map((r) => r.valueKobo)));
    const left = last.qtyMilli;
    const out = replay([...many, { kind: "write_off", qtyMilli: -left }]).at(-1)!.after;
    expect(out).toEqual({ qtyMilli: 0n, valueKobo: 0n });
  });

  it("carries a transfer's value from the out to the in", () => {
    const rows = replay([
      { kind: "purchase", qtyMilli: 3000n, totalKobo: 1000n },
      { kind: "transfer_out", qtyMilli: -1000n },
    ]);
    expect(rows[1]!.valueKobo).toBe(-333n);
    const other = replay([{ kind: "transfer_in", qtyMilli: 1000n, valueKobo: 333n }]);
    expect(other[0]!.after).toEqual({ qtyMilli: 1000n, valueKobo: 333n });
  });

  it("brings the value to ₦0 when an in brings an overridden store back to 0 (review L3)", () => {
    // ₦10.00 a unit bought, all issued, then 5 more issued below zero at that unit (an override),
    // then 5 bought at ₦12.00: nothing on hand is worth ₦0, not ₦10.00.
    const rows = replay([
      { kind: "purchase", qtyMilli: 2000n, totalKobo: 2000n },
      { kind: "issue", qtyMilli: -2000n },
      { kind: "issue", qtyMilli: -5000n },
      { kind: "purchase", qtyMilli: 5000n, totalKobo: 6000n },
    ]);
    expect(rows[2]!.after).toEqual({ qtyMilli: -5000n, valueKobo: -5000n });
    expect(rows[3]!.valueKobo).toBe(5000n);
    expect(rows[3]!.after).toEqual({ qtyMilli: 0n, valueKobo: 0n });
    // A return to exactly 0 too; an in that doesn't reach 0 keeps its own value.
    expect(settleValue({ qtyMilli: -1000n, valueKobo: -700n }, 1000n, 900n)).toBe(700n);
    expect(settleValue({ qtyMilli: -1000n, valueKobo: -700n }, 2000n, 900n)).toBe(900n);
  });
});

describe("quantities and helpers", () => {
  it("parses and formats thousandths", () => {
    expect(parseQuantityToMilli("2.5")).toBe(2500n);
    expect(parseQuantityToMilli("1,200")).toBe(1_200_000n);
    expect(parseQuantityToMilli("0.001")).toBe(1n);
    for (const bad of ["", "-1", "1.2345", "abc", "1e3"]) {
      expect(() => parseQuantityToMilli(bad), bad).toThrow(RangeError);
    }
    expect(formatQuantity(2500n)).toBe("2.5");
    expect(formatQuantity(1_234_500n)).toBe("1,234.5");
    expect(formatQuantity(-1000n)).toBe("-1");
  });

  it("works out values, unit costs, the equipment threshold and low stock", () => {
    expect(valueAt(2500n, 401n)).toBe(1003n);
    expect(unitCost(3000n, 1000n)).toBe(333n);
    expect(unitCost(0n, 1000n)).toBe(0n);
    expect(isCostedEquipment(1000n, 10_000_000n)).toBe(false);
    expect(isCostedEquipment(1000n, 10_000_001n)).toBe(true);
    expect(isCostedEquipment(2000n, 20_000_000n)).toBe(false);
    expect(isLowStock(5000n, 5000n)).toBe(true);
    expect(isLowStock(5001n, 5000n)).toBe(false);
    expect(isLowStock(0n, 0n)).toBe(false);
  });
});
