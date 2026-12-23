/**
 * Slice 9.4: Settings > Your Metalira plan without payment keys (the e2e server has none), at 390px and
 * 1440px.
 * - An owner sees the trial, the four plans with prices before VAT, "Payments not connected yet",
 *   chooses Operations for after the trial, and no horizontal scroll. Nothing reaches a provider.
 * - Finance reads the page but can't change the plan.
 * - The sidebar's plan card names the trial.
 * - Slice 11.16: the trial's plain end line, "Cancel my plan" with a confirm step, the pending
 *   state with "Undo cancel", the plan form held back while pending, and Finance never sees it.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("subscription", () => {
  test("an owner sees the trial and chooses a plan, with payments not connected", async ({
    page,
  }, testInfo) => {
    const owner = await createOwner(`sub-${testInfo.project.name}`, `Subscriber ${uniqueSuffix()}`);
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, NAV);

    await page.goto("/app/settings/subscription");
    await expect(page.getByRole("heading", { name: "Your Metalira plan", level: 1 })).toBeVisible(
      NAV,
    );
    await expect(page.getByTestId("payments-not-connected")).toContainText(
      "Payments not connected yet",
    );
    await expect(page.getByTestId("subscription-status")).toContainText("Trial");
    await expect(page.getByTestId("subscription-status")).toContainText("up to 50 workers");
    for (const price of ["₦15,000 a month", "₦25,000 + ₦1,200 an active worker a month"]) {
      await expect(page.getByText(price).first()).toBeVisible();
    }
    await expect(page.getByTestId("active-workers")).toContainText("0 so far");
    await expectNoHorizontalScroll(page);

    await page.getByText("Operations", { exact: true }).first().click();
    await page.getByRole("button", { name: "Save plan" }).click();
    await expect(page.getByText("Plan saved. It applies from your next invoice.")).toBeVisible(NAV);
    await expect(page.getByTestId("subscription-status")).toContainText(
      "Operations (monthly) starts after the trial",
      NAV,
    );
    // No invoice yet, so nothing to pay.
    await expect(page.getByTestId("subscription-invoice")).toHaveCount(0);
  });

  test("Finance reads it but can't change the plan", async ({ page }, testInfo) => {
    const owner = await createOwner(
      `sub-fin-o-${testInfo.project.name}`,
      `Subscriber ${uniqueSuffix()}`,
    );
    const finance = await createAccount(`sub-fin-${testInfo.project.name}`, "Bola Finance");
    await addMembership(owner.orgId, finance.userId, "finance");
    await signInViaUi(page, finance.email, finance.password);
    await expect(page).toHaveURL(/\/app/, NAV);
    await page.goto("/app/settings/subscription");
    await expect(page.getByTestId("subscription-status")).toContainText("Trial", NAV);
    await expect(page.getByRole("button", { name: "Save plan" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Extend the trial/ })).toHaveCount(0);
    // Slice 11.16: only an owner cancels.
    await expect(page.getByRole("heading", { name: "Cancel my plan" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Cancel my plan", exact: true })).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test("an owner cancels the plan and undoes it", async ({ page }, testInfo) => {
    const owner = await createOwner(
      `sub-cancel-${testInfo.project.name}`,
      `Canceller ${uniqueSuffix()}`,
    );
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, NAV);
    await page.goto("/app/settings/subscription");

    // The plain trial line and the cancel section, before anything is cancelled.
    await expect(page.getByTestId("trial-end-line")).toContainText(
      "Then: read-only until you choose a plan. Nothing is deleted.",
      NAV,
    );
    await expect(page.getByRole("heading", { name: "Cancel my plan", level: 2 })).toBeVisible();
    await expect(page.getByTestId("cancel-keep-line")).toContainText("You keep everything until");
    await expect(page.getByTestId("cancel-keep-line")).toContainText("Nothing is deleted.");
    await expect(page.getByRole("link", { name: "Close the account" })).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Cancel, with a confirm step first.
    await page.getByRole("button", { name: "Cancel my plan", exact: true }).click();
    await expect(page.getByTestId("cancel-plan-confirm")).toContainText(
      "No refund for part of a period",
    );
    await page.getByRole("button", { name: "Keep my plan", exact: true }).click();
    await expect(page.getByTestId("cancel-plan-confirm")).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel my plan", exact: true }).click();
    await page.getByRole("button", { name: "Yes, cancel my plan", exact: true }).click();

    await expect(page.getByTestId("cancel-pending")).toContainText("Your plan is cancelled.", NAV);
    await expect(page.getByTestId("cancel-pending")).toContainText("Nothing is deleted.");
    // The plan can't be changed while the cancel is pending.
    await expect(page.getByTestId("plan-locked-by-cancel")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save plan" })).toHaveCount(0);
    await expect(page.getByTestId("trial-end-line")).toHaveCount(0);
    await expectNoHorizontalScroll(page);

    // Undo: the plan carries on and can be chosen again.
    await page.getByRole("button", { name: "Undo cancel", exact: true }).click();
    await expect(page.getByTestId("cancel-pending")).toHaveCount(0, NAV);
    await expect(page.getByRole("button", { name: "Save plan" })).toBeVisible(NAV);
    await expect(page.getByTestId("trial-end-line")).toBeVisible();
    await expect(page.getByTestId("cancel-keep-line")).toBeVisible();
  });
});
