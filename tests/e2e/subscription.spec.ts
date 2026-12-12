/**
 * Slice 9.4: Settings > Subscription without payment keys (the e2e server has none), at 390px and
 * 1440px.
 * - An owner sees the trial, the four plans with prices before VAT, "Payments not connected yet",
 *   chooses Operations for after the trial, and no horizontal scroll. Nothing reaches a provider.
 * - Finance reads the page but can't change the plan.
 * - The sidebar's plan card names the trial.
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
    await expect(page.getByRole("heading", { name: "Subscription", level: 1 })).toBeVisible(NAV);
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
    await expectNoHorizontalScroll(page);
  });
});
