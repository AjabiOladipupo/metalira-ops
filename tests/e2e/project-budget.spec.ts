/**
 * Slice 8.4: an owner adds a budget line to a project, changes it (a new version with a reason)
 * and sees budget, actual and variance, with the earlier version kept. Works at 1440px and 390px
 * with no sideways scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("an owner adds a budget line and changes it", async ({ page }) => {
  const owner = await createOwner("budget-owner", `Budget Works ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/projects");
  const add = page.getByRole("form", { name: "Add a project" });
  await add.getByLabel("Name").fill("Warehouse deep clean");
  await add.getByLabel("For").selectOption("internal");
  await add.getByRole("button", { name: "Add project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}$/, { timeout: 15_000 });

  const line = page.getByRole("form", { name: "Add a budget line" });
  await line.getByLabel("Category").selectOption("labour");
  await line.getByLabel("Amount (₦)").fill("250,000.50");
  await line.getByLabel("What it is for").fill("Cleaners for two weeks");
  await line.getByRole("button", { name: "Add line" }).click();
  await expect(page.getByTestId("budget-rows")).toContainText("₦250,000.50", { timeout: 15_000 });
  await expect(page.getByTestId("budget-totals")).toContainText("₦250,000.50");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expectNoHorizontalScroll(page);
  const row = page.getByTestId("budget-rows").locator("li").first();
  await row.locator("summary", { hasText: "Change or remove" }).click();
  const change = page.getByRole("form", { name: "Change budget line" });
  await change.getByLabel("Amount (₦)").fill("300000");
  await change.getByLabel("Why it changes").fill("A third week was added");
  await change.getByRole("button", { name: "Save change" }).click();
  await expect(page.getByTestId("budget-rows")).toContainText("₦300,000.00", { timeout: 15_000 });
  await expect(page.getByTestId("budget-rows")).toContainText("version 2");
  await page.locator("summary", { hasText: "Earlier versions and removals" }).click();
  await expect(page.getByTestId("budget-history")).toContainText("₦250,000.50");
  await expectNoHorizontalScroll(page);
});
