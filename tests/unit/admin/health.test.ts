/**
 * Slice AP.2: the admin portal's health score, at-risk flags and the overview's figures
 * (src/lib/admin/health.ts, src/lib/admin/labels.ts; docs/ADMIN_PORTAL.md "What AP.2 built").
 */
import { describe, expect, it } from "vitest";

import fixture from "../../../fixtures/admin/revenue.json";

import { customerHealth, dropped, healthBand, type CustomerSignals } from "@/lib/admin/health";
import { adminMonthLabel, adminWeekLabel, barPercent } from "@/lib/admin/labels";
import { CLOSURE_REASONS, closureReasonLabel } from "@/lib/closure-reasons";
import { formatNaira } from "@/lib/money";

const busy: CustomerSignals = {
  status: "active",
  closing: false,
  trialEndsOn: "2026-11-01",
  chosenPlanCode: "workforce",
  managers: 4,
  managersActive7: 3,
  managersSignedIn30: 4,
  activeWorkers: 120,
  clockIns7: 600,
  clockInsPrev28: 2400,
  managerActions7: 50,
  managerActionsPrev28: 200,
  invoicesPosted30: 3,
  payrollRuns30: 1,
  today: "2026-12-13",
};

describe("health score", () => {
  it("a busy, paying company scores 100 and is healthy", () => {
    expect(customerHealth(busy)).toEqual({
      score: 100,
      band: "healthy",
      atRisk: false,
      reasons: [],
    });
  });

  it("bands at 70 and 40", () => {
    expect(healthBand(70)).toBe("healthy");
    expect(healthBand(69)).toBe("watch");
    expect(healthBand(40)).toBe("watch");
    expect(healthBand(39)).toBe("at_risk");
  });

  it("parts that don't apply are left out, not scored 0 (a services company with no workers)", () => {
    const h = customerHealth({
      ...busy,
      activeWorkers: 0,
      clockIns7: 0,
      clockInsPrev28: 0,
    });
    expect(h.score).toBe(100);
  });

  it("a new trial company with nothing done yet", () => {
    const h = customerHealth({
      ...busy,
      status: "trialing",
      trialEndsOn: "2027-01-05",
      chosenPlanCode: null,
      managers: 1,
      managersActive7: 1,
      managersSignedIn30: 1,
      activeWorkers: 0,
      clockIns7: 0,
      clockInsPrev28: 0,
      managerActions7: 0,
      managerActionsPrev28: 0,
      invoicesPosted30: 0,
      payrollRuns30: 0,
    });
    // Sign-ins 30 of 30, work done 0 of 10, subscription 10 of 10: 40 of 50.
    expect(h.score).toBe(80);
    expect(h.atRisk).toBe(false);
  });

  it("scales the trend against the weekly average", () => {
    const h = customerHealth({ ...busy, clockIns7: 300 }); // half the weekly average
    // 30 + 25 + 12.5 + 10 + 10 = 87.5 of 100.
    expect(h.score).toBe(88);
  });
});

describe("at risk", () => {
  it("drop edges in whole numbers", () => {
    expect(dropped(0, 8, 8)).toBe(true);
    expect(dropped(1, 8, 8)).toBe(false);
    expect(dropped(1, 9, 8)).toBe(true);
    expect(dropped(0, 7, 8)).toBe(false); // below the base
  });

  it("flags each reason", () => {
    expect(customerHealth({ ...busy, managerActions7: 10 }).reasons).toEqual(["activity_drop"]);
    expect(customerHealth({ ...busy, clockIns7: 200 }).reasons).toEqual(["clock_in_drop"]);
    expect(customerHealth({ ...busy, managersActive7: 0 }).reasons).toEqual(["no_sign_in"]);
    // Review L5: a manager who acted this week without a new sign-in keeps it off.
    expect(customerHealth({ ...busy, managersActive7: 1 }).reasons).toEqual([]);
    expect(customerHealth({ ...busy, managersSignedIn30: 1, managersActive7: 0 }).reasons).toEqual(
      [],
    );
    expect(customerHealth({ ...busy, status: "grace" }).reasons).toEqual(["payment_overdue"]);
    expect(customerHealth({ ...busy, status: "past_due" }).reasons).toEqual(["payment_overdue"]);
    expect(customerHealth({ ...busy, status: "read_only" }).reasons).toEqual(["read_only"]);
    expect(
      customerHealth({
        ...busy,
        status: "trialing",
        trialEndsOn: "2026-12-16",
        chosenPlanCode: null,
      }).reasons,
    ).toEqual(["trial_ending"]);
    expect(
      customerHealth({
        ...busy,
        status: "trialing",
        trialEndsOn: "2026-12-17",
        chosenPlanCode: null,
      }).reasons,
    ).toEqual([]);
    expect(
      customerHealth({
        ...busy,
        status: "trialing",
        trialEndsOn: "2026-12-16",
        chosenPlanCode: "services",
      }).reasons,
    ).toEqual([]);
  });

  it("a closing company is never at risk and scores no subscription points", () => {
    const h = customerHealth({ ...busy, closing: true, status: "cancelled", clockIns7: 0 });
    expect(h.atRisk).toBe(false);
    expect(h.score).toBeLessThan(100);
  });
});

describe("overview figures", () => {
  it("bars and labels", () => {
    expect(barPercent(0, 10)).toBe(0);
    expect(barPercent(5, 0)).toBe(0);
    expect(barPercent(1, 1000)).toBe(2);
    expect(barPercent(5, 10)).toBe(50);
    expect(adminMonthLabel("2026-12-01")).toBe("Dec 2026");
    expect(adminWeekLabel("2026-12-07")).toBe("7 Dec");
  });

  it("every closure reason has words; old closures read 'Not given'", () => {
    for (const code of CLOSURE_REASONS) expect(closureReasonLabel(code)).not.toBe(code);
    expect(closureReasonLabel("not_given")).toBe("Not given");
    expect(closureReasonLabel(null)).toBe("Not given");
  });

  it("the revenue fixture's expected figures add up, in kobo", () => {
    const e = fixture.expected;
    expect(BigInt(e.to_date.net) + BigInt(e.to_date.vat)).toBe(BigInt(e.to_date.total));
    expect(BigInt(e.to_date.subscriptions_net) + BigInt(e.to_date.packs_net)).toBe(
      BigInt(e.to_date.net),
    );
    const months = Object.values(e.months).reduce((s, m) => s + BigInt(m.net), 0n);
    expect(months).toBe(BigInt(e.to_date.net));
    expect(BigInt(e.mrr.workforce) + BigInt(e.mrr.complete)).toBe(BigInt(e.mrr.total));
    // VAT half up once per invoice, as subscription_invoices: 7.5% of each live paid invoice.
    const vat = (net: bigint) => (net * 750n + 5000n) / 10000n;
    const paidLive = fixture.invoices.filter((i) => "paid" in i && i.env === "live");
    const refunded = fixture.invoices.filter((i) => "paid" in i && "credited" in i);
    const total =
      paidLive.reduce((s, i) => s + vat(BigInt(i.net)), 0n) -
      refunded.reduce((s, i) => s + vat(BigInt(i.net)), 0n);
    expect(total).toBe(BigInt(e.to_date.vat));
    // Annual as a twelfth, half up: 12,000,006 / 12 = 1,000,000.5 → 1,000,001.
    expect((12_000_006n + 6n) / 12n).toBe(BigInt(e.mrr.complete));
  });

  it("formats at the edge only, whole naira", () => {
    expect(formatNaira(BigInt(fixture.expected.mrr.total), { whole: true })).toBe("₦35,000");
    expect(formatNaira(0n, { whole: true })).toBe("₦0");
  });
});
