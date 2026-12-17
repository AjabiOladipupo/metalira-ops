/**
 * Slice 8.4: an owner adds a budget line to a project, changes it (a new version with a reason)
 * and sees budget, actual and variance, with the earlier version kept. Slice 8.8: each version
 * waits until a second person (here Finance) approves it, and an owner alone is told a second
 * person is needed. Works at 1440px and 390px with no sideways scroll.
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
  useAdvancedProjectTools,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("an owner adds a budget line, Finance approves it, and a change waits too", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const owner = await createOwner("budget-owner", `Budget Works ${uniqueSuffix()}`);
  // Slice PJ.S: these tools are Advanced.
  await useAdvancedProjectTools(owner.orgId);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/projects/new");
  const add = page.getByRole("form", { name: "Add a project" });
  await add.getByLabel("Name").fill("Warehouse deep clean");
  await add.getByLabel("For").selectOption("internal");
  await add.getByRole("button", { name: "Add project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}(\?new=1)?$/, { timeout: 15_000 });

  const line = page.getByRole("form", { name: "Add a budget line" });
  await line.getByLabel("Category").selectOption("labour");
  await line.getByLabel("Amount (₦)").fill("250,000.50");
  await line.getByLabel("What it is for").fill("Cleaners for two weeks");
  await line.getByRole("button", { name: "Add line" }).click();
  // Slice 8.8: it waits for a second person; the owner is alone, so is told one is needed.
  const waiting = page.getByTestId("budget-waiting");
  await expect(waiting).toContainText("₦250,000.50", { timeout: 15_000 });
  await expect(waiting).toContainText("A second person needs to approve this");
  await expect(page.getByTestId("budget-totals")).toContainText("₦0.00");
  const projectPath = new URL(page.url()).pathname;

  // Finance joins and approves it.
  const finance = await createAccount("budget-fin", "Ada Finance");
  await addMembership(owner.orgId, finance.userId, "finance");
  const financeContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const financePage = await financeContext.newPage();
  await signInViaUi(financePage, finance.email, finance.password);
  await expect(financePage).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await financePage.goto(projectPath);
  const decide = financePage.getByRole("form", { name: "Approve or reject budget line" });
  await decide.getByRole("button", { name: "Approve" }).click();
  await expect(decide).toHaveCount(0, { timeout: 15_000 });
  // The approval revalidates the page and the line leaves "Waiting for approval", so the form
  // unmounts: check the outcome itself, the line in force and counted in the budget.
  await expect(async () => {
    await financePage.reload();
    await expect(financePage.getByTestId("budget-rows")).toContainText("₦250,000.50");
    await expect(financePage.getByTestId("budget-totals")).toContainText("₦250,000.50");
    await expect(financePage.getByTestId("budget-waiting")).toHaveCount(0);
  }).toPass({ timeout: 30_000 });

  await page.reload();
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
  // The change waits; the approved amount stays in force.
  await expect(page.getByTestId("budget-waiting")).toContainText("₦300,000.00", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("budget-totals")).toContainText("₦250,000.50");

  await financePage.reload();
  const decideAgain = financePage.getByRole("form", { name: "Approve or reject budget line" });
  await decideAgain.getByRole("button", { name: "Approve" }).click();
  await expect(decideAgain).toHaveCount(0, { timeout: 15_000 });
  await expect(async () => {
    await financePage.reload();
    await expect(financePage.getByTestId("budget-rows")).toContainText("₦300,000.00");
    await expect(financePage.getByTestId("budget-totals")).toContainText("₦300,000.00");
    await expect(financePage.getByTestId("budget-waiting")).toHaveCount(0);
  }).toPass({ timeout: 30_000 });
  await financeContext.close();

  await page.reload();
  await expect(page.getByTestId("budget-rows")).toContainText("₦300,000.00", { timeout: 15_000 });
  await expect(page.getByTestId("budget-rows")).toContainText("version 2");
  await page.locator("summary", { hasText: "Earlier versions and removals" }).click();
  await expect(page.getByTestId("budget-history")).toContainText("₦250,000.50");
  await expectNoHorizontalScroll(page);
});
