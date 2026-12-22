/**
 * Slice 7.1: an owner adds the suggested cost categories, logs a one-off cost, sees it in this
 * month's totals by category and by what it is for, then reverses it with a reason and sees the
 * month net to ₦0. Works at 1440px and 390px.
 *
 * Slice 13.12: the dashboard: cards that add up, both charts, how it fits Money overview, the filter
 * bar in the address, and one Filters button on a phone.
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

test("an owner logs a cost, sees it in the month view and reverses it", async ({ page }) => {
  const owner = await createOwner("costs-owner", `Tidy Spaces ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/costs");
  await expect(page.getByRole("heading", { level: 1, name: "Costs" })).toBeVisible();
  await page.getByRole("button", { name: "Add the suggested categories" }).click();

  await expect(page.getByTestId("filter-bar")).toBeVisible({ timeout: 15_000 });

  // Slices 13.4 and 13.12: the form and the categories have tabs of their own.
  const tabs = page.getByTestId("page-tabs");
  await tabs.getByRole("link", { name: "Set up" }).click();
  await expect(page.getByRole("heading", { name: "Categories" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Log a cost" })).toHaveCount(0);
  await tabs.getByRole("link", { name: "Log a cost" }).click();

  const form = page.getByRole("form", { name: "Log a cost" });
  await expect(form.getByLabel("Category")).toBeVisible();
  await form.getByLabel("Category").selectOption({ label: "Utilities (overhead)" });
  await form.getByLabel("Amount (₦)").fill("12,500.50");
  await form.getByLabel("What it was").fill("Diesel for the office generator");
  await form.getByRole("button", { name: "Log the cost" }).click();
  await expect(form.getByTestId("cost-logged")).toBeVisible({ timeout: 15_000 });

  await tabs.getByRole("link", { name: "Costs", exact: true }).click();
  const entry = page
    .getByTestId("cost-entry")
    .filter({ hasText: "Diesel for the office generator" });
  await expect(entry.getByTestId("cost-month-amount")).toContainText("₦12,500.50");
  await expect(page.getByTestId("costs-by-category")).toContainText("Utilities");
  await expect(page.getByTestId("costs-by-category")).toContainText("₦12,500.50");
  await expect(page.getByTestId("costs-by-tag")).toContainText("Overhead");

  // Slice 13.12: the cards are one sum, and Money overview's other costs start from it.
  await expect(page.getByTestId("card-logged")).toContainText("₦12,500.50");
  await expect(page.getByTestId("card-direct")).toContainText("₦0.00");
  await expect(page.getByTestId("card-overheads")).toContainText("₦12,500.50");
  await expect(page.getByTestId("card-to-rebill")).toContainText("Not yet on an invoice");
  await expect(page.getByTestId("chart-by-month")).toBeVisible();
  await expect(page.getByTestId("chart-by-category")).toContainText("Utilities");
  await expect(page.getByTestId("fit-logged")).toContainText("₦12,500.50", { timeout: 15_000 });
  await expect(page.getByTestId("fit-other")).toContainText("₦12,500.50");

  // The filters are in the address and only narrow.
  await page.getByTestId("filter-tag").click();
  await page.getByRole("menuitem", { name: "For a client" }).click();
  await expect(page).toHaveURL(/[?&]tag=client/);
  await expect(page.getByTestId("card-logged")).toContainText("₦0.00");
  await expect(page.getByText("No costs match these filters this month.")).toBeVisible();
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page.getByTestId("cost-entry")).toHaveCount(1);
  await expectNoHorizontalScroll(page);

  await entry.locator("summary", { hasText: "Reverse" }).click();
  const reverse = entry.getByRole("form", { name: "Reverse the cost" });
  await reverse.getByLabel("Why it is reversed").fill("Logged against the wrong month");
  await reverse.getByRole("button", { name: "Reverse" }).click();
  await expect(page.getByText("Reversal: Logged against the wrong month")).toBeVisible({
    timeout: 15_000,
  });

  await page.reload();
  await expect(page.getByTestId("cost-entry")).toHaveCount(2);
  await expect(
    page.getByTestId("cost-entry").filter({ hasText: "Reversal: Logged against the wrong month" }),
  ).toContainText("-₦12,500.50");
  await expect(page.getByTestId("costs-by-category")).toContainText("₦0.00");

  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(page.getByTestId("cost-entries")).toBeVisible();
  await expectNoHorizontalScroll(page);
  // One button on a phone, with the other filters and the months behind it.
  const bar = page.getByTestId("filter-bar");
  await expect(bar.getByTestId("filter-tag")).toBeHidden();
  await bar.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(bar.getByTestId("filter-tag")).toBeVisible();
  await expect(bar.getByRole("link", { name: "Previous month" })).toBeVisible();
  await expectNoHorizontalScroll(page);
});
