/**
 * Slice 9.4: subscription prices (src/lib/subscriptions/pricing.ts) against the approved proposal
 * (docs/SUBSCRIPTION_MODEL.md section 1, owner 12 Dec 2026), fixture
 * fixtures/billing/subscription-pricing.json: monthly prices with the volume bands, annual (pay 10
 * months, get 12), workers above an annual commitment, the discount and VAT with their one
 * rounding each, in kobo.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { PLAN_VERSIONS_V1, planInForce, type PlanCode } from "@/lib/subscriptions/plans";
import {
  activeWorkerLines,
  annualInvoiceLines,
  extraWorkerLines,
  invoiceTotals,
  liraPackLines,
  monthlyInvoiceLines,
  monthlyPrice,
  workerBands,
  workerCharge,
  type InvoiceLine,
} from "@/lib/subscriptions/pricing";
import { sumKobo } from "@/lib/money";

const fixture = JSON.parse(
  readFileSync(path.join(process.cwd(), "fixtures/billing/subscription-pricing.json"), "utf8"),
) as {
  monthly: { plan: PlanCode; workers: number; naira: number }[];
  annual: { plan: PlanCode; committed: number; naira: number }[];
  extraWorkers: { plan: PlanCode; committed: number; active: number; naira: number }[];
  totals: {
    case: string;
    subtotalKobo: string;
    discountBps: number;
    vatRateBps: number;
    discountKobo: string;
    vatKobo: string;
    totalKobo: string;
  }[];
};

const plan = (code: PlanCode) => planInForce(PLAN_VERSIONS_V1, code, "2026-12-12")!;
const naira = (n: number) => BigInt(n) * 100n;
const total = (lines: InvoiceLine[]) => sumKobo(lines.map((l) => l.amountKobo));

describe("plans", () => {
  it("are the four approved plans with the bands at 80% and 65%", () => {
    expect(PLAN_VERSIONS_V1.map((p) => p.code)).toEqual([
      "services",
      "workforce",
      "operations",
      "complete",
    ]);
    for (const p of PLAN_VERSIONS_V1) {
      expect(p.workerRateBand2Kobo * 100n).toBe(p.workerRateKobo * 80n);
      expect(p.workerRateBand3Kobo * 100n).toBe(p.workerRateKobo * 65n);
      expect(p.annualMonths).toBe(10);
    }
    expect(plan("services").managerLogins).toBe(3);
    expect(plan("services").includesWorkers).toBe(false);
    expect(PLAN_VERSIONS_V1.map((p) => p.liraQuestions)).toEqual([100, 300, 1500, 4000]);
  });

  it("finds no version before the first one starts", () => {
    expect(planInForce(PLAN_VERSIONS_V1, "operations", "2026-11-30")).toBeNull();
  });
});

describe("monthly prices (the proposal's table)", () => {
  it.each(fixture.monthly)(
    "$plan at $workers workers is ₦$naira",
    ({ plan: code, workers, naira: n }) => {
      expect(monthlyPrice(plan(code), workers)).toBe(naira(n));
      const lines = [
        ...monthlyInvoiceLines({ plan: plan(code), periodLabel: "Jan", workers: null }),
        ...activeWorkerLines(plan(code), workers, "Dec"),
      ];
      expect(total(lines)).toBe(naira(n));
    },
  );

  it("bands at the margin: 1 to 300, 301 to 1,000, above 1,000", () => {
    expect(workerBands(plan("workforce"), 0, 1000)).toEqual([
      { from: 1, to: 300, workers: 300, unitKobo: naira(800) },
      { from: 301, to: 1000, workers: 700, unitKobo: naira(640) },
    ]);
    expect(workerBands(plan("workforce"), 0, 1200).at(-1)).toEqual({
      from: 1001,
      to: 1200,
      workers: 200,
      unitKobo: naira(520),
    });
    expect(workerCharge(plan("services"), 50)).toBe(0n);
    expect(workerBands(plan("operations"), 0, 0)).toEqual([]);
  });

  it("puts no worker line after the trial", () => {
    const lines = monthlyInvoiceLines({
      plan: plan("operations"),
      periodLabel: "Jan",
      workers: null,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "company_fee", amountKobo: naira(25_000) });
  });

  it("refuses a negative or fractional count", () => {
    expect(() => workerCharge(plan("operations"), -1)).toThrow(RangeError);
    expect(() => workerCharge(plan("operations"), 1.5)).toThrow(RangeError);
  });
});

describe("annual billing (pay 10 months, get 12)", () => {
  it.each(fixture.annual)(
    "$plan with $committed committed is ₦$naira",
    ({ plan: code, committed, naira: n }) => {
      const lines = annualInvoiceLines({
        plan: plan(code),
        yearLabel: "2027",
        committedWorkers: committed,
      });
      expect(total(lines)).toBe(naira(n));
      for (const l of lines) expect(l.amountKobo).toBe(l.unitKobo * BigInt(l.quantity));
    },
  );

  it.each(fixture.extraWorkers)(
    "$plan: $active active over $committed committed is ₦$naira",
    ({ plan: code, committed, active, naira: n }) => {
      const lines = extraWorkerLines({
        plan: plan(code),
        committedWorkers: committed,
        activeWorkers: active,
        periodLabel: "Jan",
      });
      expect(total(lines)).toBe(naira(n));
      for (const l of lines) expect(l.kind).toBe("extra_workers");
    },
  );
});

describe("totals: discount, then VAT, each rounded once", () => {
  it.each(fixture.totals)("$case", (c) => {
    const lines: InvoiceLine[] = [
      {
        kind: "company_fee",
        description: "x",
        quantity: 1,
        unitKobo: BigInt(c.subtotalKobo),
        amountKobo: BigInt(c.subtotalKobo),
      },
    ];
    const t = invoiceTotals(lines, { discountBps: c.discountBps, vatRateBps: c.vatRateBps });
    expect(t.subtotalKobo).toBe(BigInt(c.subtotalKobo));
    expect(t.discountKobo).toBe(BigInt(c.discountKobo));
    expect(t.vatKobo).toBe(BigInt(c.vatKobo));
    expect(t.totalKobo).toBe(BigInt(c.totalKobo));
    expect(t.netKobo + t.vatKobo).toBe(t.totalKobo);
  });

  it("refuses a line whose amount isn't quantity × unit, and rates out of range", () => {
    const bad: InvoiceLine = {
      kind: "workers",
      description: "x",
      quantity: 2,
      unitKobo: 100n,
      amountKobo: 201n,
    };
    expect(() => invoiceTotals([bad], { discountBps: 0, vatRateBps: 0 })).toThrow(RangeError);
    expect(() => invoiceTotals([], { discountBps: -1, vatRateBps: 0 })).toThrow(RangeError);
    expect(() => invoiceTotals([], { discountBps: 0, vatRateBps: 1.5 })).toThrow(RangeError);
  });

  it("prices a Lira pack at ₦10,000 for 1,000 questions", () => {
    const lines = liraPackLines("December 2026");
    expect(lines).toEqual([
      expect.objectContaining({ kind: "lira_pack", amountKobo: naira(10_000) }),
    ]);
    expect(lines[0]!.description).toContain("1,000");
  });
});
