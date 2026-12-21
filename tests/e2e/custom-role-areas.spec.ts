/**
 * Slice CR.4: areas on the Team page. An owner makes a Finance role that hides Payroll and gives
 * it; its holder loses the Payroll item and page and keeps the rest Finance opens.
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

test("a Finance role that hides Payroll: its holder loses the Payroll pages and keeps the rest", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const owner = await createOwner("cr4-owner", `Lekki Services ${uniqueSuffix()}`);
  const bola = await createAccount("cr4-bola", "Bola Books");
  await addMembership(owner.orgId, bola.userId, "ops_manager");

  // --- The owner creates "Books" (Finance) with Payroll unticked, on a phone -------------------
  const ownerPage = await signedInPage(browser, owner, { width: 390, height: 844 });
  await ownerPage.goto("/app/settings/team");
  const create = ownerPage.getByRole("form", { name: "Create a role" });
  await create.getByLabel("Role name").fill("Books");
  await create.getByLabel("Finance", { exact: true }).check();
  await expect(create.getByLabel("Payroll", { exact: true })).toBeChecked();
  await create.getByLabel("Payroll", { exact: true }).uncheck();
  await expectNoHorizontalScroll(ownerPage);
  await create.getByRole("button", { name: "Create role" }).click();
  const role = ownerPage.getByRole("listitem", { name: "Books" });
  await expect(role.getByTestId("custom-role-areas")).toHaveText("Hides Payroll.", {
    timeout: 15_000,
  });

  const bolaRow = ownerPage.getByRole("listitem", { name: "Bola Books" });
  await bolaRow.getByLabel("Role", { exact: true }).selectOption({ label: "Books" });
  await bolaRow.getByRole("button", { name: "Save role" }).click();
  await expect(bolaRow.getByTestId("team-member-role")).toHaveText("Books", { timeout: 15_000 });

  // --- Bola: Invoices yes, Payroll no (sidebar and direct URL) --------------------------------
  const bolaPage = await signedInPage(browser, bola);
  // Slice 11.2: Invoices is a tab of Clients and billing; Pay staff is the payroll menu item.
  await expect(bolaPage.getByRole("link", { name: "Clients and billing" }).first()).toBeVisible();
  await expect(bolaPage.getByRole("link", { name: "Pay staff" })).toHaveCount(0);
  await bolaPage.goto("/app/clients");
  await expect(
    bolaPage.getByRole("navigation", { name: "Clients and billing" }).getByRole("link", {
      name: "Invoices",
    }),
  ).toBeVisible();
  await bolaPage.goto("/app/payroll");
  await expect(bolaPage).toHaveURL(/\/no-access$/);
  await bolaPage.goto("/app/invoices");
  await expect(bolaPage).not.toHaveURL(/\/no-access$/);
});
