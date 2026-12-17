/**
 * Slice 8.0, made simple in PJ.S: an owner adds an internal project in one short step (name, who
 * it's for, an end date; the office under "More options"), lands on its page, changes its status
 * from the one Edit action and sees it in the list. Works at 1440px and 390px with no sideways
 * scroll.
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

test("an owner adds an internal project, edits it and sees it listed", async ({ page }) => {
  const owner = await createOwner("projects-owner", `Tidy Spaces ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/projects");
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  await page.getByTestId("new-project").click();
  await expect(page).toHaveURL(/\/app\/projects\/new$/, { timeout: 15_000 });
  const form = page.getByRole("form", { name: "Add a project" });
  await form.getByLabel("Name").fill("Head office move");
  await form.getByLabel("For").selectOption("internal");
  await form.getByLabel("End date (optional)").fill("2027-01-31");
  await form.locator("summary", { hasText: "More options" }).click();
  await form.getByLabel("Office").selectOption({ index: 1 });
  await form.getByRole("button", { name: "Add project" }).click();

  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}(\?new=1)?$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Head office move" })).toBeVisible();
  // A new project starts active.
  await expect(page.getByText("Active", { exact: true }).first()).toBeVisible();

  await page.getByTestId("project-edit").click();
  const edit = page.getByRole("form", { name: "Project details" });
  await edit.getByLabel("Status").selectOption("on_hold");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.getByTestId("project-saved")).toHaveText("Saved", { timeout: 15_000 });
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByText("On hold", { exact: true }).first()).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.goto("/app/projects");
  await expect(
    page.getByTestId("project-row").filter({ hasText: "Head office move" }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
});
