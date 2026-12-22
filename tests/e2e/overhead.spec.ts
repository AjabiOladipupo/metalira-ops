/**
 * Slice 7.3: an owner logs an overhead cost, sets the company's overhead rule to headcount from
 * this month on Settings > Overhead, sees the version in force, then sees the month's overhead on
 * the Overhead page, not shared because no client site has anyone with approved days yet. Works
 * at 1440px and 390px.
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

test("an owner sets the overhead rule and sees the month's overhead", async ({ page }) => {
  const owner = await createOwner("overhead-owner", `Bright Halls ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/costs");
  await page.getByRole("button", { name: "Add the suggested categories" }).click();
  // Slice 13.12: the form has a tab of its own.
  await expect(page.getByTestId("filter-bar")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("page-tabs").getByRole("link", { name: "Log a cost" }).click();
  const form = page.getByRole("form", { name: "Log a cost" });
  await expect(form.getByLabel("Category")).toBeVisible();
  await form.getByLabel("Category").selectOption({ label: "Utilities (overhead)" });
  await form.getByLabel("Amount (₦)").fill("12,500.50");
  await form.getByLabel("What it was").fill("Diesel for the office generator");
  await form.getByRole("button", { name: "Log the cost" }).click();
  await expect(form.getByTestId("cost-logged")).toBeVisible({ timeout: 15_000 });

  await page.goto("/app/settings");
  // Slice 11.2: Overhead sits under "More settings", closed until clicked.
  await expect(page.getByRole("link", { name: /Overhead/ })).toBeHidden();
  await page.getByText("More settings").click();
  await page.getByRole("link", { name: /Overhead/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Overhead" })).toBeVisible();
  await expect(page.getByTestId("overhead-no-rules")).toBeVisible();
  const rule = page.getByRole("form", { name: "Overhead rule" });
  await rule.getByLabel("Share by").selectOption({ label: "Headcount" });
  await rule.getByRole("button", { name: "Save rule" }).click();
  // The save revalidates the page: wait for the version list, not the message.
  const versions = page.getByRole("table");
  await expect(versions).toContainText("Headcount", { timeout: 15_000 });
  await expect(versions).toContainText("In force");
  await expect(page.getByRole("heading", { level: 1, name: "Overhead" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "See the shares by site" }).click();
  await expect(page).toHaveURL(/\/app\/revenue\/overhead/);
  await expect(page.getByTestId("overhead-unallocated")).toContainText("₦12,500.50 is not shared");
  await expect(
    page.getByText("No client site has approved hours or revenue this month."),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(page.getByTestId("overhead-unallocated")).toBeVisible();
  await expectNoHorizontalScroll(page);
});
