/**
 * Slice 8.3: an owner adds a KPI to a project, records a reading (its status in words), and logs
 * an issue then closes it with a reason. Works at 1440px and 390px with no sideways scroll.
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

test("an owner adds a KPI, records a reading and logs an issue", async ({ page }) => {
  const owner = await createOwner("kpi-owner", `KPI Works ${uniqueSuffix()}`);
  // Slice PJ.S: these tools are Advanced.
  await useAdvancedProjectTools(owner.orgId);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/projects/new");
  const add = page.getByRole("form", { name: "Add a project" });
  await add.getByLabel("Name").fill("Office move");
  await add.getByLabel("For").selectOption("internal");
  await add.getByRole("button", { name: "Add project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}(\?new=1)?$/, { timeout: 15_000 });

  await page.locator("summary", { hasText: "Add a target" }).click();
  const kpi = page.getByRole("form", { name: "Add a target" });
  await kpi.getByLabel("Target name", { exact: true }).fill("Desks moved");
  await kpi.getByLabel("Unit").fill("%");
  await kpi.getByLabel("Number to reach").fill("95");
  await kpi.getByLabel("Warn at (optional)").fill("80");
  await kpi.getByRole("button", { name: "Add target" }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("kpi-tiles")).toContainText("Desks moved");
  }).toPass({ timeout: 15_000 });

  await page.locator("summary", { hasText: "Desks moved ·" }).click();
  const reading = page.getByRole("form", { name: "Record a reading of Desks moved" });
  await reading.getByLabel("Reading (%)").fill("85");
  await reading.getByRole("button", { name: "Record reading" }).click();
  await expect(async () => {
    await page.reload();
    const tile = page.getByTestId("kpi-tile").first();
    await expect(tile).toContainText("85%");
    await expect(tile).toContainText("At risk");
  }).toPass({ timeout: 15_000 });

  await page.locator("summary", { hasText: "Add a risk or problem" }).click();
  const log = page.getByRole("form", { name: "Add a risk or problem" });
  await log.getByLabel("Kind").selectOption("issue");
  await log.getByLabel("What it is").fill("Lift out of service");
  await log.getByLabel("Severity").selectOption("high");
  await log.getByRole("button", { name: "Log it" }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("project-risks")).toContainText("Lift out of service");
  }).toPass({ timeout: 15_000 });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const row = page.getByTestId("project-risks").locator("li").first();
  await expect(row.getByTestId("risk-status")).toHaveText("Open");
  await expectNoHorizontalScroll(page);

  await row.locator("summary", { hasText: "Update" }).click();
  const update = row.getByRole("form", { name: "Update Lift out of service" });
  await update.getByLabel("Status").selectOption("closed");
  await update.getByLabel("Why it changes").fill("Lift repaired on Friday");
  await update.getByRole("button", { name: "Save update" }).click();
  await expect(async () => {
    await page.reload();
    const first = page.getByTestId("project-risks").locator("li").first();
    await expect(first.getByTestId("risk-status")).toHaveText("Closed");
  }).toPass({ timeout: 15_000 });
  await expectNoHorizontalScroll(page);
});
