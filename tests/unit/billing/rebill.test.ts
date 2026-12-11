/**
 * Slice 7.4: rebillable costs on invoices (src/lib/billing/rebill.ts and its use by the queue and
 * drafts).
 * - The markup in force: latest effective date on or before the day, the latest written on the
 *   same day; none is 0%.
 * - Cost plus markup is rounded half up once per line (the database's billing_div_half_up twin).
 * - A cost goes in the period holding its bill date, as its own VAT-able line, WHT on the amount.
 * - Drafts without costs keep their hash; with costs the hash and the payload carry them.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  computeDraft,
  draftCanonicalText,
  draftPayload,
  type DraftInputs,
} from "@/lib/billing/drafts";
import {
  costLine,
  costLinesFor,
  costsInPeriod,
  markupInForce,
  parseMarkupPercent,
  rebillAmount,
  rebillKey,
  type RebillableCost,
  type RebillTermsVersion,
} from "@/lib/billing/rebill";
import { buildUnbilledQueue } from "@/lib/billing/unbilled";

import { goldenInputs, IDS } from "./golden-unbilled";

const OCTOBER = { from: "2026-10-01", to: "2026-10-31" };
const ISSUE = "2026-10-31";
const E1 = "00000000-0000-4000-8000-000000000901";
const M1 = "00000000-0000-4000-8000-000000000902";

function cost(over: Partial<RebillableCost> = {}): RebillableCost {
  return {
    sourceKind: "cost_entry",
    costEntryId: E1,
    stockMovementId: null,
    costMonth: "2026-10-01",
    itemDate: "2026-10-14",
    billDate: "2026-10-14",
    contractId: IDS.cContract,
    siteId: IDS.cSite,
    costKobo: 3_000_000n,
    description: "Radio repair",
    serviceType: "reimbursed_cost",
    whtRateBps: 0,
    waitingReason: null,
    ...over,
  };
}

const bleach = cost({
  sourceKind: "stock_movement",
  costEntryId: null,
  stockMovementId: M1,
  costMonth: null,
  itemDate: "2026-10-20",
  billDate: "2026-10-20",
  costKobo: 1_500_001n,
  description: "Materials: Bleach 10 L",
  serviceType: "goods",
  whtRateBps: 200,
});

function terms(...v: [string, number, number?][]): RebillTermsVersion[] {
  return v.map(([effectiveFrom, markupBps, seq], i) => ({
    contractId: IDS.cContract,
    effectiveFrom,
    markupBps,
    rebillMaterials: true,
    seq: seq ?? i + 1,
  }));
}

function draftInputs(over: Partial<DraftInputs> = {}): DraftInputs {
  const golden = goldenInputs();
  return {
    ...golden,
    vat: { ...golden.vat, registered: true, registeredFrom: "2026-01-01" },
    vatRateFound: true,
    vatReference: null,
    posting: {
      hasTin: true,
      supplierName: "Adebayo Facility Services Ltd",
      billingContacts: 1,
      opsContacts: 0,
      termsDays: 30,
      bankKnown: true,
      bankName: "GTBank",
      bankLast4: "4410",
      latestIssueDate: null,
      nextNumber: 412,
    },
    ...over,
  };
}

const sha = (canonical: unknown) =>
  createHash("sha256").update(draftCanonicalText(canonical)).digest("hex");

describe("the markup in force", () => {
  it("is 0% with no version, and the latest version on or before the day", () => {
    expect(markupInForce([], IDS.cContract, "2026-10-31")).toBe(0);
    const v = terms(["2026-10-01", 1000], ["2026-11-01", 1500]);
    expect(markupInForce(v, IDS.cContract, "2026-09-30")).toBe(0);
    expect(markupInForce(v, IDS.cContract, "2026-10-31")).toBe(1000);
    expect(markupInForce(v, IDS.cContract, "2026-11-01")).toBe(1500);
    expect(markupInForce(v, IDS.mContract, "2026-11-01")).toBe(0);
  });

  it("takes the latest written on the same day", () => {
    const v = terms(["2026-10-01", 1000, 1], ["2026-10-01", 500, 2]);
    expect(markupInForce(v, IDS.cContract, "2026-10-02")).toBe(500);
    expect(markupInForce([...v].reverse(), IDS.cContract, "2026-10-02")).toBe(500);
  });
});

describe("cost plus markup", () => {
  it("rounds half up once", () => {
    expect(rebillAmount(1_500_001n, 1500)).toBe(1_725_001n); // 225,000.15 rounds down
    expect(rebillAmount(1_000_003n, 1250)).toBe(1_125_003n); // 125,000.375 rounds down
    expect(rebillAmount(10_001n, 5000)).toBe(15_002n); // 5,000.5 rounds up
    expect(rebillAmount(3_000_000n, 0)).toBe(3_000_000n);
    expect(rebillAmount(1n, 10_000)).toBe(2n);
  });

  it("refuses no cost or a markup outside 0 to 100%", () => {
    expect(() => rebillAmount(0n, 0)).toThrow(RangeError);
    expect(() => rebillAmount(100n, -1)).toThrow(RangeError);
    expect(() => rebillAmount(100n, 10_001)).toThrow(RangeError);
    expect(() => rebillAmount(100n, 12.5)).toThrow(RangeError);
  });

  it("reads a typed markup", () => {
    expect(parseMarkupPercent("15")).toBe(1500);
    expect(parseMarkupPercent("12.5%")).toBe(1250);
    expect(parseMarkupPercent("0")).toBe(0);
    expect(parseMarkupPercent("100")).toBe(10_000);
    expect(parseMarkupPercent("100.01")).toBeNull();
    expect(parseMarkupPercent("-5")).toBeNull();
    expect(parseMarkupPercent("ten")).toBeNull();
  });
});

describe("cost lines", () => {
  it("are one VAT-able line per cost with WHT on the amount", () => {
    const line = costLine(bleach, 1500);
    expect(line).toMatchObject({
      description: "Materials: Bleach 10 L",
      unit: "cost",
      quantity: "1",
      unitRateKobo: 1_725_001n,
      amountKobo: 1_725_001n,
      vatable: true,
      serviceType: "goods",
      whtRateBps: 200,
      expectedWhtKobo: 34_500n,
    });
    expect(line.sourceSummary).toBe("Issued 20 Oct 2026, ₦15,000.01 + 15%");
    expect(costLine(cost(), 0).sourceSummary).toBe("Cost of 14 Oct 2026, at cost");
    expect(costLine(cost(), 0).expectedWhtKobo).toBe(0n);
  });

  it("go in the period holding their bill date, in date order, never while waiting", () => {
    const costs = [
      bleach,
      cost(),
      cost({ costEntryId: "00000000-0000-4000-8000-000000000903", billDate: "2026-11-01" }),
      cost({
        costEntryId: "00000000-0000-4000-8000-000000000904",
        contractId: null,
        billDate: null,
        waitingReason: "no_contract",
      }),
      cost({ costEntryId: "00000000-0000-4000-8000-000000000905", contractId: IDS.mContract }),
    ];
    expect(costsInPeriod(costs, IDS.cContract, OCTOBER).map(rebillKey)).toEqual([
      `cost_entry:${E1}:2026-10-01`,
      `stock_movement:${M1}`,
    ]);
    const lines = costLinesFor(costs, terms(["2026-10-01", 1000]), IDS.cContract, OCTOBER, ISSUE);
    expect(lines.map((l) => l.amountKobo)).toEqual([3_300_000n, 1_650_001n]);
  });

  it("join the queue's draft for the period", () => {
    const base = goldenInputs();
    const plain = buildUnbilledQueue(base, { upTo: "2026-10-31", billToToday: false });
    const withCosts = buildUnbilledQueue(
      {
        ...base,
        rebill: {
          costs: [
            cost(),
            cost({
              costEntryId: "00000000-0000-4000-8000-000000000904",
              contractId: null,
              billDate: null,
              waitingReason: "worker",
            }),
          ],
          terms: [],
        },
      },
      { upTo: "2026-10-31", billToToday: false },
    );
    expect(withCosts.subtotalKobo - plain.subtotalKobo).toBe(3_000_000n);
    expect(withCosts.waitingCosts.map((c) => c.waitingReason)).toEqual(["worker"]);
    expect(plain.waitingCosts).toEqual([]);
  });
});

describe("drafts with rebilled costs", () => {
  const args = { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE };

  it("keep the hash of a draft with none", () => {
    const before = computeDraft(draftInputs(), args);
    const empty = computeDraft(draftInputs({ rebill: { costs: [], terms: [] } }), args);
    expect(sha(empty.canonical)).toBe(sha(before.canonical));
  });

  it("add the cost lines after the work, priced on the issue date, in the hash and payload", () => {
    const inputs = draftInputs({
      rebill: {
        costs: [cost(), bleach],
        terms: terms(["2026-10-01", 1000], ["2026-11-01", 2000]),
      },
    });
    const d = computeDraft(inputs, args);
    expect(d.lines.map((l) => [l.kind, l.amountKobo])).toEqual([
      ["work", 27_500_000n],
      ["work", 30_000_000n],
      ["overtime", 2_250_000n],
      ["cost", 3_300_000n],
      ["cost", 1_650_001n],
    ]);
    expect(d.totals.subtotalKobo).toBe(59_750_000n + 3_300_000n + 1_650_001n);
    // VAT once on the VAT-able lines, half up: 7.5% of ₦647,000.01.
    expect(d.totals.vatKobo).toBe(4_852_500n);
    expect(d.totals.expectedWhtKobo).toBe(1_195_000n + 33_000n);

    const before = computeDraft(draftInputs(), args);
    expect(sha(d.canonical)).not.toBe(sha(before.canonical));
    const remarked = computeDraft(
      draftInputs({
        rebill: { costs: [cost(), bleach], terms: terms(["2026-10-01", 1100]) },
      }),
      args,
    );
    expect(sha(remarked.canonical)).not.toBe(sha(d.canonical));

    const payload = draftPayload(d, inputs, "a".repeat(64), null);
    expect(payload.lines[3]).toMatchObject({ kind: "cost", unit: "cost", amount_kobo: "3300000" });
    expect(payload.lines[3]!.sources).toEqual([
      {
        kind: "cost_entry",
        cost_entry_id: E1,
        cost_month: "2026-10-01",
        cost_kobo: "3000000",
        markup_bps: "1000",
      },
    ]);
    expect(payload.lines[4]!.sources).toEqual([
      { kind: "stock_movement", stock_movement_id: M1, cost_kobo: "1500001", markup_bps: "1000" },
    ]);
  });
});
