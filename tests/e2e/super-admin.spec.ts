/**
 * Slice CR.2: the super admin on the Team page. The owner's role picker lists the built-in roles,
 * then Owner and Super admin. A super admin opens Team and Payroll, gives finance to an operations
 * manager, is never offered Owner or Super admin, and is told another super admin is an owner's
 * to change.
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

async function inviteRoleOptions(page: Page): Promise<string[]> {
  const select = page
    .getByRole("form", { name: "Invite a manager" })
    .locator('select[name="role"]');
  // allTextContents doesn't wait: wait for the picker's options to render first.
  await expect(select.locator("option").first()).toBeAttached({ timeout: 15_000 });
  const options = await select.locator("option").allTextContents();
  return options.map((o) => o.trim()).filter((o) => o.length > 0);
}

test("an owner makes super admins; a super admin manages the team but not other super admins", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const owner = await createOwner("sa-owner", `Lekki Facilities ${uniqueSuffix()}`);
  const sade = await createAccount("sa-sade", "Sade Super");
  const tunde = await createAccount("sa-tunde", "Tunde Super");
  const olu = await createAccount("sa-olu", "Olu Ops");
  await addMembership(owner.orgId, sade.userId, "super_admin");
  await addMembership(owner.orgId, tunde.userId, "super_admin");
  await addMembership(owner.orgId, olu.userId, "ops_manager");

  // --- The owner: built-in roles, then Owner and Super admin --------------------------------
  const ownerPage = await signedInPage(browser, owner);
  await ownerPage.goto("/app/settings/team");
  const ownerOptions = await inviteRoleOptions(ownerPage);
  expect(ownerOptions.slice(-2)).toEqual(["Owner", "Super admin"]);
  expect(ownerOptions).toContain("Finance");
  await expect(
    ownerPage.getByRole("listitem", { name: "Sade Super" }).getByTestId("team-member-role"),
  ).toHaveText("Super admin");

  // --- A super admin: Team and Payroll open, no Owner or Super admin to give ----------------
  const sadePage = await signedInPage(browser, sade, { width: 390, height: 844 });
  await sadePage.goto("/app/settings/team");
  await expect(sadePage.getByRole("heading", { level: 1 })).toHaveText("Team");
  const sadeOptions = await inviteRoleOptions(sadePage);
  expect(sadeOptions).toContain("Finance");
  expect(sadeOptions).toContain("Admin");
  expect(sadeOptions).not.toContain("Super admin");
  expect(sadeOptions).not.toContain("Owner");
  await expectNoHorizontalScroll(sadePage);

  // Another super admin is the owner's to change.
  const tundeRow = sadePage.getByRole("listitem", { name: "Tunde Super" });
  await expect(tundeRow).toContainText("Super admins can't change each other. Ask an owner.");
  await expect(tundeRow.getByRole("button", { name: "Save role" })).toHaveCount(0);

  // Finance is a super admin's to give.
  const oluRow = sadePage.getByRole("listitem", { name: "Olu Ops" });
  await oluRow.getByLabel("Role", { exact: true }).selectOption({ label: "Finance" });
  await oluRow.getByRole("button", { name: "Save role" }).click();
  await expect(oluRow.getByTestId("team-member-role")).toHaveText("Finance", { timeout: 15_000 });

  await sadePage.goto("/app/payroll");
  await expect(sadePage).not.toHaveURL(/\/no-access$/);
});
