/**
 * Slice 9.4: what the daily job does next for one subscription (src/lib/subscriptions/steps.ts)
 * and the billing periods (src/lib/subscriptions/periods.ts).
 */
import { describe, expect, it } from "vitest";

import { addMonthsClamped, daysFrom, periodLabel } from "@/lib/subscriptions/periods";
import { nextSubscriptionStep, type SubscriptionRow } from "@/lib/subscriptions/steps";

const trial: SubscriptionRow = {
  planCode: "complete",
  cycle: "monthly",
  committedWorkers: null,
  chosenPlanCode: null,
  chosenCycle: null,
  chosenCommittedWorkers: null,
  chosenOn: null,
  trialEndsOn: "2027-01-11",
  billingAnchor: null,
  periodStart: null,
  periodEnd: null,
  annualStart: null,
  annualEnd: null,
  closed: false,
};

describe("periods", () => {
  it("counts months from the anchor, clamped like Postgres", () => {
    expect(addMonthsClamped("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonthsClamped("2027-01-31", 2)).toBe("2027-03-31");
    expect(addMonthsClamped("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonthsClamped("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonthsClamped("2026-12-15", 12)).toBe("2027-12-15");
  });

  it("labels a period by its last day and counts days", () => {
    expect(periodLabel("2027-01-11", "2027-02-11")).toBe("11 Jan 2027 to 10 Feb 2027");
    expect(daysFrom("2027-01-11", "2027-01-26")).toBe(15);
    expect(daysFrom("2027-01-26", "2027-01-11")).toBe(-15);
  });
});

describe("the trial", () => {
  it("does nothing while it runs", () => {
    expect(
      nextSubscriptionStep(
        { ...trial, chosenPlanCode: "operations", chosenCycle: "monthly" },
        "2027-01-10",
      ),
    ).toBeNull();
  });

  it("starts nothing at its end without a choice (the database makes it read-only)", () => {
    expect(nextSubscriptionStep(trial, "2027-01-11")).toBeNull();
  });

  it("starts the chosen monthly plan on the trial's end, with no workers billed", () => {
    const step = nextSubscriptionStep(
      { ...trial, chosenPlanCode: "operations", chosenCycle: "monthly", chosenOn: "2027-01-02" },
      "2027-01-11",
    )!;
    expect(step).toMatchObject({
      expectedPeriodStart: null,
      anchor: "2027-01-11",
      periodStart: "2027-01-11",
      periodEnd: "2027-02-11",
      planCode: "operations",
      cycle: "monthly",
    });
    expect(step.invoices).toEqual([
      {
        planCode: "operations",
        invoice: expect.objectContaining({
          kind: "subscription",
          cycle: "monthly",
          workersFor: null,
        }),
      },
    ]);
  });

  it("starts from the day the plan was chosen when that is after the trial", () => {
    const step = nextSubscriptionStep(
      { ...trial, chosenPlanCode: "workforce", chosenCycle: "monthly", chosenOn: "2027-02-03" },
      "2027-02-03",
    )!;
    expect(step.anchor).toBe("2027-02-03");
    expect(step.periodEnd).toBe("2027-03-03");
  });

  it("starts an annual year with its invoice for 12 months", () => {
    const step = nextSubscriptionStep(
      {
        ...trial,
        chosenPlanCode: "operations",
        chosenCycle: "annual",
        chosenCommittedWorkers: 100,
      },
      "2027-01-11",
    )!;
    expect(step).toMatchObject({
      cycle: "annual",
      committedWorkers: 100,
      annualStart: "2027-01-11",
      annualEnd: "2028-01-11",
    });
    expect(step.invoices[0]!.invoice).toMatchObject({
      kind: "subscription",
      periodEnd: "2028-01-11",
      committedWorkers: 100,
    });
  });

  it("does nothing for a closed account", () => {
    expect(
      nextSubscriptionStep(
        { ...trial, chosenPlanCode: "operations", chosenCycle: "monthly", closed: true },
        "2027-02-01",
      ),
    ).toBeNull();
  });
});

const monthly: SubscriptionRow = {
  ...trial,
  planCode: "operations",
  cycle: "monthly",
  billingAnchor: "2027-01-31",
  periodStart: "2027-01-31",
  periodEnd: "2027-02-28",
};

describe("monthly", () => {
  it("waits until the period ends", () => {
    expect(nextSubscriptionStep(monthly, "2027-02-27")).toBeNull();
  });

  it("bills the next month's fee with the ended month's workers at that month's plan", () => {
    const step = nextSubscriptionStep(
      { ...monthly, chosenPlanCode: "complete", chosenCycle: "monthly" },
      "2027-02-28",
    )!;
    expect(step).toMatchObject({
      expectedPeriodStart: "2027-01-31",
      periodStart: "2027-02-28",
      periodEnd: "2027-03-31",
      planCode: "complete",
    });
    expect(step.invoices[0]).toMatchObject({
      planCode: "complete",
      invoice: {
        kind: "subscription",
        workersFor: { start: "2027-01-31", end: "2027-02-28", planCode: "operations" },
      },
    });
  });

  it("moves to annual at the next period with the ended month's workers on the year's invoice", () => {
    const step = nextSubscriptionStep(
      {
        ...monthly,
        chosenPlanCode: "operations",
        chosenCycle: "annual",
        chosenCommittedWorkers: 50,
      },
      "2027-02-28",
    )!;
    expect(step).toMatchObject({
      cycle: "annual",
      annualStart: "2027-02-28",
      annualEnd: "2028-02-29",
      committedWorkers: 50,
    });
    expect(step.invoices[0]!.invoice).toMatchObject({
      cycle: "annual",
      workersFor: { start: "2027-01-31" },
    });
  });
});

describe("annual", () => {
  const annual: SubscriptionRow = {
    ...monthly,
    cycle: "annual",
    committedWorkers: 100,
    annualStart: "2027-01-31",
    annualEnd: "2028-01-31",
  };

  it("bills extra workers for each month inside the year and keeps the plan", () => {
    const step = nextSubscriptionStep(
      { ...annual, chosenPlanCode: "workforce", chosenCycle: "monthly" },
      "2027-02-28",
    )!;
    expect(step).toMatchObject({
      planCode: "operations",
      cycle: "annual",
      periodStart: "2027-02-28",
    });
    expect(step.invoices).toEqual([
      {
        planCode: "operations",
        invoice: expect.objectContaining({
          kind: "extra_workers",
          periodStart: "2027-01-31",
          committedWorkers: 100,
        }),
      },
    ]);
  });

  it("applies the choice when the year ends", () => {
    const step = nextSubscriptionStep(
      {
        ...annual,
        periodStart: "2027-12-31",
        periodEnd: "2028-01-31",
        chosenPlanCode: "workforce",
        chosenCycle: "monthly",
      },
      "2028-01-31",
    )!;
    expect(step).toMatchObject({ planCode: "workforce", cycle: "monthly", annualStart: null });
    expect(step.invoices.map((i) => i.invoice.kind)).toEqual(["extra_workers", "subscription"]);
    // The year's last month ended annual: its workers are billed as extras, not again monthly.
    expect(step.invoices[1]!.invoice).toMatchObject({ workersFor: null });
  });

  it("renews a year with the same commitment when nothing was chosen", () => {
    const step = nextSubscriptionStep(
      { ...annual, periodStart: "2027-12-31", periodEnd: "2028-01-31" },
      "2028-01-31",
    )!;
    expect(step).toMatchObject({
      cycle: "annual",
      committedWorkers: 100,
      annualStart: "2028-01-31",
      annualEnd: "2029-01-31",
    });
  });
});
