/**
 * Slice CR.3: custom roles on the Team page. An owner creates a role from packs and gives it to
 * a manager, who then opens what the packs open and nothing more. A super admin sees Admin, HR
 * and Finance greyed out, and can't archive a role someone holds.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
  type TestAccount,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function signedInPage(
  browser: Browser,
  account: TestAccount,
  viewport = { width: 1440, height: 900 },
): Promise<Page> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await signInViaUi(page, account.email, account.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  return page;
}

test("an owner creates a custom role and gives it; its holder opens what its packs open", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const owner = await createOwner("cr-owner", `Ikoyi Facilities ${uniqueSuffix()}`);
  const sade = await createAccount("cr-sade", "Sade Super");
  const olu = await createAccount("cr-olu", "Olu Lead");
  await addMembership(owner.orgId, sade.userId, "super_admin");
  await addMembership(owner.orgId, olu.userId, "line_manager");

  // --- The owner creates "Site lead" (operations and line manager) ----------------------------
  const ownerPage = await signedInPage(browser, owner);
  await ownerPage.goto("/app/settings/team");
  await expect(ownerPage.getByText("0 of 20 roles in use", { exact: false })).toBeVisible();
  const create = ownerPage.getByRole("form", { name: "Create a role" });
  await create.getByLabel("Role name").fill("Site lead");
  await create.getByLabel("Operations manager", { exact: true }).check();
  await create.getByLabel("Line manager", { exact: true }).check();
  await create.getByRole("button", { name: "Create role" }).click();
  const role = ownerPage.getByRole("listitem", { name: "Site lead" });
  await expect(role.getByTestId("custom-role-packs")).toHaveText(
    "Operations manager, Line manager",
    { timeout: 15_000 },
  );

  // The role is in the role picker, and Olu is given it.
  const oluRow = ownerPage.getByRole("listitem", { name: "Olu Lead" });
  await oluRow.getByLabel("Role", { exact: true }).selectOption({ label: "Site lead" });
  await oluRow.getByRole("button", { name: "Save role" }).click();
  await expect(oluRow.getByTestId("team-member-role")).toHaveText("Site lead", {
    timeout: 15_000,
  });

  // --- Olu opens the roster (operations manager), never payroll ------------------------------
  const oluPage = await signedInPage(browser, olu, { width: 390, height: 844 });
  await oluPage.goto("/app/roster");
  await expect(oluPage).not.toHaveURL(/\/no-access$/);
  await oluPage.goto("/app/payroll");
  await expect(oluPage).toHaveURL(/\/no-access$/);

  // --- A super admin: Finance greyed out; archive refused while Olu holds the role -----------
  const sadePage = await signedInPage(browser, sade, { width: 390, height: 844 });
  await sadePage.goto("/app/settings/team");
  const sadeCreate = sadePage.getByRole("form", { name: "Create a role" });
  await expect(sadeCreate.getByLabel("Finance", { exact: true })).toBeDisabled();
  await expect(sadeCreate.getByLabel("HR", { exact: true })).toBeDisabled();
  await expect(sadeCreate.getByLabel("Line manager", { exact: true })).toBeEnabled();
  const held = sadePage.getByRole("listitem", { name: "Site lead" });
  await expect(held).toContainText("Give 1 person another role before archiving it.");
  await expect(held.getByRole("button", { name: "Archive" })).toHaveCount(0);
  await expectNoHorizontalScroll(sadePage);
});
