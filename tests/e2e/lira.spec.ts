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

/**
 * Lira stage 1, slice L1.1 (docs/LIRA_STAGE_1.md): the owner turns Lira on in Settings >
 * Company; with no model key (as in every test run) the panel says "Lira isn't connected yet"
 * and the app works as before. While Lira is off, only the owner sees the button.
 */

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const askLira = (page: Page) => page.getByRole("button", { name: "Ask Lira" });

test("the owner turns Lira on, and the panel says it isn't connected yet", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("lira", `Lira Co ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  // Off by default: the owner's panel says how to turn it on.
  await askLira(page).click();
  const panel = page.getByTestId("lira-panel");
  await expect(panel.getByText("Lira is off for your company.", { exact: false })).toBeVisible();
  await panel.getByRole("link", { name: "Open company settings" }).click();

  await expect(page).toHaveURL(/\/app\/settings\/company/, { timeout: 15_000 });
  const section = page.getByRole("region", { name: "Lira" });
  await expect(section.getByTestId("lira-state")).toHaveText("Lira is off");
  await section.getByRole("button", { name: "Turn Lira on" }).click();
  await expect(section.getByTestId("lira-state")).toHaveText("Lira is on");
  await expect(section.getByTestId("lira-usage")).toHaveText("This month: 0 questions · 0 tokens");
  await expectNoHorizontalScroll(page);

  await page.reload();
  await expect(page.getByRole("region", { name: "Lira" }).getByTestId("lira-state")).toHaveText(
    "Lira is on",
  );
  await askLira(page).click();
  await expect(
    page.getByTestId("lira-panel").getByText("Lira isn't connected yet.", { exact: false }),
  ).toBeVisible();
  // No question box while there is no model.
  await expect(page.getByRole("textbox", { name: "Your question" })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test("a manager sees no Lira while it is off, and can't switch it on", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("lira-off", `Lira Off ${uniqueSuffix()}`);
  const admin = await createAccount("lira-admin", "Test Admin");
  await addMembership(owner.orgId, admin.userId, "admin");
  await signInViaUi(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(askLira(page)).toHaveCount(0);

  await page.goto("/app/settings/company");
  const section = page.getByRole("region", { name: "Lira" });
  await expect(section.getByTestId("lira-state")).toHaveText("Lira is off");
  await expect(section.getByText("Only an owner can change this.")).toBeVisible();
  await expect(section.getByRole("button", { name: "Turn Lira on" })).toHaveCount(0);
});
