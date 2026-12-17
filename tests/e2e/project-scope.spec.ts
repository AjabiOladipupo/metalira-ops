/**
 * Slice 8.2: an owner sets a project's first scope, raises a change request (which someone else
 * decides, so the owner can only withdraw their own) and withdraws it. Works at 1440px and 390px
 * with no sideways scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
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

test("an owner sets a project's scope, raises a change and withdraws it", async ({ page }) => {
  const owner = await createOwner("scope-owner", `Scope Works ${uniqueSuffix()}`);
  // Slice PJ.S: these tools are Advanced.
  await useAdvancedProjectTools(owner.orgId);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/projects/new");
  const add = page.getByRole("form", { name: "Add a project" });
  await add.getByLabel("Name").fill("Website rebuild");
  await add.getByLabel("For").selectOption("internal");
  await add.getByRole("button", { name: "Add project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}(\?new=1)?$/, { timeout: 15_000 });

  const scope = page.getByRole("form", { name: "Write down the work" });
  await scope.getByLabel("Deliverables").fill("New website\nStaff pages");
  await scope.getByLabel("Out of scope (optional)").fill("Hosting");
  await scope.getByRole("button", { name: "Save scope" }).click();
  await expect(page.getByTestId("project-scope")).toContainText("Staff pages", {
    timeout: 15_000,
  });

  await page.locator("summary", { hasText: "Ask for a change to the work" }).click();
  const change = page.getByRole("form", { name: "Ask for a change to the work" });
  await change.getByLabel("What changes").fill("Add a careers page");
  await change.getByLabel("Reason").fill("Hiring starts in January");
  await change.getByLabel("Impact").fill("About a week more of design");
  await change.getByLabel("Deliverables").fill("New website\nStaff pages\nCareers page");
  await change.getByRole("button", { name: "Raise change request" }).click();
  await expect(change.getByTestId("scope-change-raised")).toBeVisible({ timeout: 15_000 });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const row = page.getByTestId("scope-changes").locator("li").first();
  await expect(row).toContainText("Add a careers page");
  await expect(row).toContainText("Waiting");
  await expect(row).toContainText("Someone else decides your own request.");
  await expectNoHorizontalScroll(page);

  await row.getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByTestId("scope-changes").locator("li").first()).toContainText("Withdrawn", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("project-scope")).not.toContainText("Careers page");
  await expectNoHorizontalScroll(page);
});
