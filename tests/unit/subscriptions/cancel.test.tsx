/**
 * Slice 11.16: cancelling the plan. The date a cancel takes effect (the trial's end, a monthly
 * period's end, an annual year's end), the plain sentences, the request's state, what the daily
 * job does next with a pending cancel (steps.ts), and the owners' two emails.
 */
import { describe, expect, it } from "vitest";

import {
  NO_REFUND_LINE,
  cancelEffectiveDate,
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
    expect(nextCancelStep(row, "2027-02-11")).toEqual({
      expectedPeriodStart: "2027-01-11",
      invoices: [],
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
