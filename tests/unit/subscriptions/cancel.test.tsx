/**
 * Slice 11.16: cancelling the plan. The date a cancel takes effect (the trial's end, a monthly
 * period's end, an annual year's end), the plain sentences, the request's state, what the daily
 * job does next with a pending cancel (steps.ts), and the owners' two emails.
 */
import { describe, expect, it } from "vitest";

import { refusalText } from "@/lib/refusals";
import { PLAN_VERSIONS_V1 } from "@/lib/subscriptions/plans";
import { activeWorkerLines, extraWorkerLines, invoiceTotals } from "@/lib/subscriptions/pricing";
import {
  ANNUAL_LAST_MONTH_WORKERS_LINE,
  LAST_MONTH_WORKERS_LINE,
  lastMonthWorkersLine,
  NO_REFUND_LINE,
  PLAN_CANCELLED_LINE,
  cancelEffectiveDate,
  cancelNotTodayLine,
  cancelState,
  keepUntilLine,
  lastDayOfPlan,
  trialEndLine,
  type CancelFacts,
} from "@/lib/subscriptions/cancel";
import {
  nextCancelStep,
  nextSubscriptionStep,
  type SubscriptionRow,
} from "@/lib/subscriptions/steps";
import { renderEmail } from "@/server/email/render";
import { SubscriptionEmail, subscriptionSubject } from "@/server/email/templates/subscription";

const trialFacts: CancelFacts = {
  status: "trialing",
  trialEndsOn: "2027-01-13",
  periodStart: null,
  periodEnd: null,
  cycle: "monthly",
  annualEnd: null,
};
const monthlyFacts: CancelFacts = {
  status: "active",
  trialEndsOn: "2026-12-01",
  periodStart: "2027-01-11",
  periodEnd: "2027-02-11",
  cycle: "monthly",
  annualEnd: null,
};
const annualFacts: CancelFacts = {
  status: "active",
  trialEndsOn: "2026-01-01",
  periodStart: "2027-01-11",
  periodEnd: "2027-02-11",
  cycle: "annual",
  annualEnd: "2027-11-11",
};

describe("the date a cancel takes effect", () => {
  it("is the trial's end during a trial", () => {
    expect(cancelEffectiveDate(trialFacts, "2027-01-02")).toBe("2027-01-13");
  });

  it("is the end of the paid monthly period", () => {
    expect(cancelEffectiveDate(monthlyFacts, "2027-01-20")).toBe("2027-02-11");
    expect(cancelEffectiveDate({ ...monthlyFacts, status: "past_due" }, "2027-01-20")).toBe(
      "2027-02-11",
    );
    expect(cancelEffectiveDate({ ...monthlyFacts, status: "grace" }, "2027-01-20")).toBe(
      "2027-02-11",
    );
  });

  it("is the end of the year paid for on annual billing, not the month", () => {
    expect(cancelEffectiveDate(annualFacts, "2027-01-20")).toBe("2027-11-11");
  });

  it("is nothing when the period ends today or has ended (it is being renewed)", () => {
    expect(cancelEffectiveDate(monthlyFacts, "2027-02-11")).toBeNull();
    expect(cancelEffectiveDate(monthlyFacts, "2027-02-12")).toBeNull();
    expect(cancelEffectiveDate(trialFacts, "2027-01-13")).toBeNull();
  });

  it("is nothing for a read-only or closed account, or a trial that already ended", () => {
    expect(cancelEffectiveDate({ ...monthlyFacts, status: "read_only" }, "2027-01-20")).toBeNull();
    expect(cancelEffectiveDate({ ...monthlyFacts, status: "cancelled" }, "2027-01-20")).toBeNull();
    expect(cancelEffectiveDate({ ...trialFacts, status: "read_only" }, "2027-01-02")).toBeNull();
  });
});

describe("the words", () => {
  it("name the last day, say read-only after it and say nothing is deleted", () => {
    expect(lastDayOfPlan("2027-02-11")).toBe("2027-02-10");
    expect(keepUntilLine("2027-02-11")).toBe(
      "You keep everything until 10 Feb 2027. After that your account is read-only until you choose a plan. Nothing is deleted.",
    );
    expect(NO_REFUND_LINE).toContain("No refund for part of a period");
  });

  it("gives the plain trial line", () => {
    expect(trialEndLine("2027-01-13")).toBe(
      "Your trial ends on 12 Jan 2027. Then: read-only until you choose a plan. Nothing is deleted.",
    );
  });

  it("follows the voice: no emoji, no exclamation marks", () => {
    for (const text of [keepUntilLine("2027-02-11"), trialEndLine("2027-01-13"), NO_REFUND_LINE]) {
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toContain("!");
    }
  });
});

describe("the request's state", () => {
  it("is none, pending or ended", () => {
    const base = { cancelRequestedAt: null, cancelEffectiveOn: null, cancelAppliedAt: null };
    expect(cancelState(base)).toEqual({ kind: "none" });
    expect(
      cancelState({
        cancelRequestedAt: "2027-01-02T10:00:00Z",
        cancelEffectiveOn: "2027-02-11",
        cancelAppliedAt: null,
      }),
    ).toEqual({ kind: "pending", effectiveOn: "2027-02-11" });
    expect(
      cancelState({
        cancelRequestedAt: "2027-01-02T10:00:00Z",
        cancelEffectiveOn: "2027-02-11",
        cancelAppliedAt: "2027-02-11T05:00:00Z",
      }),
    ).toEqual({ kind: "ended", effectiveOn: "2027-02-11" });
  });
});

const trialRow: SubscriptionRow = {
  planCode: "complete",
  cycle: "monthly",
  committedWorkers: null,
  chosenPlanCode: "operations",
  chosenCycle: "monthly",
  chosenCommittedWorkers: null,
  chosenOn: "2027-01-02",
  trialEndsOn: "2027-01-13",
  billingAnchor: null,
  periodStart: null,
  periodEnd: null,
  annualStart: null,
  annualEnd: null,
  closed: false,
};
const monthlyRow: SubscriptionRow = {
  ...trialRow,
  planCode: "operations",
  chosenPlanCode: null,
  chosenCycle: null,
  chosenOn: null,
  billingAnchor: "2027-01-11",
  periodStart: "2027-01-11",
  periodEnd: "2027-02-11",
};
const annualRow: SubscriptionRow = {
  ...monthlyRow,
  cycle: "annual",
  committedWorkers: 5,
  annualStart: "2027-01-11",
  annualEnd: "2028-01-11",
};

describe("the daily job with a pending cancel", () => {
  it("starts no first period after a trial, even with a plan chosen, and ends at the trial's end", () => {
    const row = { ...trialRow, cancelEffectiveOn: "2027-01-13" };
    // Without the cancel the plan would start.
    expect(nextSubscriptionStep(trialRow, "2027-01-13")).not.toBeNull();
    expect(nextSubscriptionStep(row, "2027-01-13")).toBeNull();
    expect(nextCancelStep(row, "2027-01-12")).toBeNull();
    expect(nextCancelStep(row, "2027-01-13")).toEqual({ expectedPeriodStart: null, invoices: [] });
    // Still due on a later run that was missed.
    expect(nextCancelStep(row, "2027-01-20")).toEqual({ expectedPeriodStart: null, invoices: [] });
  });

  it("ends a trial with no plan chosen too", () => {
    const row = {
      ...trialRow,
      chosenPlanCode: null,
      chosenCycle: null,
      cancelEffectiveOn: "2027-01-13",
    };
    expect(nextCancelStep(row, "2027-01-13")).toEqual({ expectedPeriodStart: null, invoices: [] });
  });

  it("raises no invoice for the next monthly period, and ends when the paid period ends", () => {
    const row = { ...monthlyRow, cancelEffectiveOn: "2027-02-11" };
    expect(nextSubscriptionStep(monthlyRow, "2027-02-11")).not.toBeNull();
    expect(nextSubscriptionStep(row, "2027-02-11")).toBeNull();
    expect(nextCancelStep(row, "2027-02-10")).toBeNull();
    // Workers are billed in arrears, so the ending month gets one final extra_workers invoice
    // (money review H1); never a "subscription" invoice for the next period.
    const ending = nextCancelStep(row, "2027-02-11");
    expect(ending?.expectedPeriodStart).toBe("2027-01-11");
    expect(ending?.invoices).toEqual([
      {
        planCode: "operations",
        invoice: {
          kind: "extra_workers",
          cycle: "monthly",
          periodStart: "2027-01-11",
          periodEnd: "2027-02-11",
          committedWorkers: 0,
          label: "11 Jan 2027 to 10 Feb 2027",
          final: true,
        },
      },
    ]);
  });

  it("still ends a stale period: the effective date has come though the row is behind", () => {
    const row: SubscriptionRow = {
      ...annualRow,
      periodStart: "2027-10-11",
      periodEnd: "2027-11-11",
      annualEnd: "2028-01-11",
      cancelEffectiveOn: "2028-01-11",
    };
    expect(nextCancelStep(row, "2028-01-10")).toBeNull();
    const ending = nextCancelStep(row, "2028-01-12");
    expect(ending?.expectedPeriodStart).toBe("2027-10-11");
    // Every month not yet invoiced, up to the year's end, none after.
    expect(ending?.invoices.map((i) => [i.invoice.kind, i.invoice.periodStart])).toEqual([
      ["extra_workers", "2027-10-11"],
      ["extra_workers", "2027-11-11"],
      ["extra_workers", "2027-12-11"],
    ]);
  });

  it("makes exactly one final invoice for a stale monthly row (a monthly period cannot roll)", () => {
    const row: SubscriptionRow = {
      ...monthlyRow,
      periodStart: "2027-01-11",
      periodEnd: "2027-02-11",
      cancelEffectiveOn: "2027-06-11",
    };
    const ending = nextCancelStep(row, "2027-06-12");
    expect(ending?.expectedPeriodStart).toBe("2027-01-11");
    expect(ending?.invoices).toHaveLength(1);
    expect(ending?.invoices[0]?.invoice).toMatchObject({
      kind: "extra_workers",
      periodStart: "2027-01-11",
      final: true,
    });
  });

  it("changes nothing without a cancel: the same steps as before", () => {
    expect(nextCancelStep(monthlyRow, "2027-02-11")).toBeNull();
    expect(nextCancelStep({ ...monthlyRow, cancelEffectiveOn: null }, "2027-02-11")).toBeNull();
    expect(nextSubscriptionStep({ ...monthlyRow, cancelEffectiveOn: null }, "2027-02-11")).toEqual(
      nextSubscriptionStep(monthlyRow, "2027-02-11"),
    );
  });

  it("does nothing for a closed company", () => {
    const row = { ...monthlyRow, closed: true, cancelEffectiveOn: "2027-02-11" };
    expect(nextCancelStep(row, "2027-02-11")).toBeNull();
    expect(nextCancelStep({ ...row, periodStart: null, periodEnd: null }, "2027-02-11")).toBeNull();
  });

  it("carries on month by month inside an annual year, with its extra workers", () => {
    const row = { ...annualRow, cancelEffectiveOn: "2028-01-11" };
    const step = nextSubscriptionStep(row, "2027-02-11");
    expect(step).toMatchObject({ periodStart: "2027-02-11", cycle: "annual" });
    expect(step?.invoices.map((i) => i.invoice.kind)).toEqual(["extra_workers"]);
    expect(nextCancelStep(row, "2027-02-11")).toBeNull();
  });

  it("at the year's end bills only the last month's extra workers, never the next year", () => {
    const row: SubscriptionRow = {
      ...annualRow,
      periodStart: "2027-12-11",
      periodEnd: "2028-01-11",
      cancelEffectiveOn: "2028-01-11",
    };
    // Without the cancel the next year's invoice would be raised too.
    const normal = nextSubscriptionStep({ ...row, cancelEffectiveOn: null }, "2028-01-11");
    expect(normal?.invoices.map((i) => i.invoice.kind)).toEqual(["extra_workers", "subscription"]);
    expect(nextSubscriptionStep(row, "2028-01-11")).toBeNull();
    const ending = nextCancelStep(row, "2028-01-11");
    expect(ending?.expectedPeriodStart).toBe("2027-12-11");
    expect(ending?.invoices.map((i) => i.invoice.kind)).toEqual(["extra_workers"]);
    expect(ending?.invoices[0]?.invoice).toMatchObject({
      periodStart: "2027-12-11",
      periodEnd: "2028-01-11",
      committedWorkers: 5,
    });
  });
});

describe("the owners' emails", () => {
  it("say who may undo it, the last day, no refund, and no names or amounts", async () => {
    const { text } = await renderEmail(
      <SubscriptionEmail
        kind="cancel_requested"
        organisationName="Coastline"
        date="10 Feb 2027"
        billingUrl="https://ops.metaliratech.com/app/settings/subscription"
        appUrl="https://ops.metaliratech.com"
      />,
    );
    expect(text).toContain("You keep everything until 10 Feb 2027.");
    expect(text).toContain("read-only until you choose a plan");
    expect(text).toContain("Nothing is deleted.");
    expect(text).toContain("No refund for part of a period.");
    expect(text).toContain("undo the cancel");
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text).not.toContain("!");
    expect(subscriptionSubject("cancel_requested", "Coastline")).toBe(
      "Coastline's Metalira Ops plan is cancelled",
    );
  });

  it("tells a cancelled company with no open invoice to choose a plan, not to pay one", async () => {
    const { text } = await renderEmail(
      <SubscriptionEmail
        kind="long_read_only"
        organisationName="Coastline"
        planCancelled
        billingUrl="https://ops.metaliratech.com/app/settings/subscription"
        appUrl="https://ops.metaliratech.com"
      />,
    );
    expect(text.replace(/\s+/g, " ")).toContain(
      "Your plan was cancelled. Choose a plan to start again.",
    );
    expect(text).not.toContain("Pay the open invoice");
    const { text: other } = await renderEmail(
      <SubscriptionEmail
        kind="long_read_only"
        organisationName="Coastline"
        billingUrl="https://ops.metaliratech.com/app/settings/subscription"
        appUrl="https://ops.metaliratech.com"
      />,
    );
    expect(other.replace(/\s+/g, " ")).toContain("Pay the open invoice");
  });

  it("says the plan carries on when the cancel is undone", async () => {
    const { text } = await renderEmail(
      <SubscriptionEmail
        kind="cancel_undone"
        organisationName="Coastline"
        billingUrl="https://ops.metaliratech.com/app/settings/subscription"
        appUrl="https://ops.metaliratech.com"
      />,
    );
    expect(text).toContain("took back the cancel");
    expect(text).toContain("carries on and renews as before");
    expect(subscriptionSubject("cancel_undone", "Coastline")).toBe(
      "Coastline's Metalira Ops plan carries on",
    );
  });
});

describe("the final month's workers on a cancelled monthly plan (money review H1)", () => {
  const operations = PLAN_VERSIONS_V1.find((p) => p.code === "operations")!;
  const services = PLAN_VERSIONS_V1.find((p) => p.code === "services")!;

  it("prices 100 workers on Operations to the kobo: ₦120,000 more than the ₦25,000 fee alone", () => {
    const lines = extraWorkerLines({
      plan: operations,
      committedWorkers: 0,
      activeWorkers: 100,
      periodLabel: "11 Jan 2027 to 10 Feb 2027",
      final: true,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      kind: "extra_workers",
      quantity: 100,
      unitKobo: 120_000n,
      amountKobo: 12_000_000n,
    });
    expect(lines[0]?.description).toBe(
      "Active workers, 11 Jan 2027 to 10 Feb 2027: 100 × ₦1,200.00 a month",
    );
    // The same bands as the arrears lines of any monthly invoice.
    expect(lines.map((l) => l.amountKobo)).toEqual(
      activeWorkerLines(operations, 100, "x").map((l) => l.amountKobo),
    );
    expect(invoiceTotals(lines, { discountBps: 0, vatRateBps: 0 }).totalKobo).toBe(12_000_000n);
    // With VAT at 7.5%, rounded half up once: 900,000 kobo.
    expect(invoiceTotals(lines, { discountBps: 0, vatRateBps: 750 })).toMatchObject({
      vatKobo: 900_000n,
      totalKobo: 12_900_000n,
    });
  });

  it("uses the bands above 300 workers, and the lines add up to the kobo", () => {
    const lines = extraWorkerLines({
      plan: operations,
      committedWorkers: 0,
      activeWorkers: 350,
      periodLabel: "p",
      final: true,
    });
    // 300 at ₦1,200 and 50 at ₦960.
    expect(lines.map((l) => l.amountKobo)).toEqual([36_000_000n, 4_800_000n]);
  });

  it("makes no lines, so no invoice, for zero workers or a plan without workers", () => {
    expect(
      extraWorkerLines({
        plan: operations,
        committedWorkers: 0,
        activeWorkers: 0,
        periodLabel: "p",
        final: true,
      }),
    ).toEqual([]);
    expect(
      extraWorkerLines({
        plan: services,
        committedWorkers: 0,
        activeWorkers: 10,
        periodLabel: "p",
        final: true,
      }),
    ).toEqual([]);
  });

  it("keeps the annual wording for an annual plan's extra workers", () => {
    const lines = extraWorkerLines({
      plan: operations,
      committedWorkers: 5,
      activeWorkers: 7,
      periodLabel: "p",
    });
    expect(lines[0]?.description).toContain("above the 5 committed");
  });

  it("never lets the final invoice share a key with the period's opening invoice", () => {
    const row: SubscriptionRow = { ...monthlyRow, cancelEffectiveOn: "2027-02-11" };
    const normal = nextSubscriptionStep({ ...row, cancelEffectiveOn: null }, "2027-02-11");
    const ending = nextCancelStep(row, "2027-02-11");
    const finalInvoice = ending?.invoices[0]?.invoice;
    // The issued-once key is (company, kind, period start): the kinds differ.
    expect(finalInvoice?.kind).toBe("extra_workers");
    expect(normal?.invoices.map((i) => i.invoice.kind)).toEqual(["subscription"]);
  });
});

describe("the words about renewing and a cancelled plan", () => {
  it("says cancelling tomorrow means one more full month with no refund", () => {
    expect(cancelNotTodayLine({ periodStart: "2027-01-11", hasChosenPlan: false })).toContain(
      "full month first: no refund",
    );
    expect(cancelNotTodayLine({ periodStart: null, hasChosenPlan: true })).toContain(
      "its first month then runs in full: no refund",
    );
  });

  it("says the renewal runs this morning, never tonight", () => {
    for (const line of [
      cancelNotTodayLine({ periodStart: "2027-01-11", hasChosenPlan: false }),
      cancelNotTodayLine({ periodStart: null, hasChosenPlan: true }),
    ]) {
      expect(line).toContain("this morning");
      expect(line).not.toMatch(/tonight|tomorrow/);
    }
    expect(refusalText("MLSY6")).not.toMatch(/tonight|tomorrow/);
    expect(refusalText("MLSY6")).toContain("this morning");
  });

  it("names the annual last-month invoices where they apply", () => {
    expect(lastMonthWorkersLine("monthly")).toBe(LAST_MONTH_WORKERS_LINE);
    expect(lastMonthWorkersLine("annual")).toBe(ANNUAL_LAST_MONTH_WORKERS_LINE);
    expect(ANNUAL_LAST_MONTH_WORKERS_LINE).toContain("not yet invoiced");
  });

  it("doesn't call a trial ending today with no plan 'about to renew'", () => {
    const line = cancelNotTodayLine({ periodStart: null, hasChosenPlan: false });
    expect(line).not.toMatch(/renew/);
    expect(line).toContain("nothing to cancel");
  });

  it("names a cancelled plan plainly", () => {
    expect(PLAN_CANCELLED_LINE).toBe("Plan cancelled. Choose a plan to start again.");
    for (const text of [
      PLAN_CANCELLED_LINE,
      LAST_MONTH_WORKERS_LINE,
      ANNUAL_LAST_MONTH_WORKERS_LINE,
    ]) {
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toContain("!");
    }
  });
});
