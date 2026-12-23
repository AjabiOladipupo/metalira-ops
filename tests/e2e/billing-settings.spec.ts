/**
 * Slice 6.0: Settings > Invoice settings shows VAT 7.5% from 1 Jan 2026 with "Confirm VAT and WHT handling
 * with your accountant before the first live invoice", the next invoice, credit-note and receipt
 * numbers and the reminder policy. Finance previews and saves a VAT version from tomorrow; the
 * owner records the accountant's confirmation; an admin reads without editing; an ops manager
 * can't open it. Works at 1440px and 390px.
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, formatDate, lagosToday } from "../../src/lib/dates";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const ACCOUNTANT =
  "Confirm VAT and WHT handling with your accountant before the first live invoice.";

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("Finance sees VAT 7.5% with the accountant line, previews and saves a version from tomorrow", async ({
  page,
}) => {
  const owner = await createOwner("bill-owner", `Kola Guarding ${uniqueSuffix()}`);
  const finance = await createAccount("bill-finance", "Adaeze Nwosu");
  await addMembership(owner.orgId, finance.userId, "finance");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/settings");
  await page.getByRole("link", { name: /^Invoice settings/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Invoice settings" })).toBeVisible();
  await expect(page.getByTestId("accountant-line")).toContainText(ACCOUNTANT);
  await expect(page.getByTestId("vat-in-force")).toContainText("7.5% · From 1 Jan 2026");
  await expect(page.getByTestId("next-invoice")).toContainText("INV-0001");
  await expect(page.getByTestId("next-credit_note")).toContainText("CN-0001");
  await expect(page.getByTestId("next-receipt")).toContainText("RCT-0001");
  await expect(page.getByTestId("reminder-policy")).toContainText("at most 6 per invoice");

  await page.getByText("Add a version", { exact: true }).click();
  const form = page.getByRole("form", { name: "Add a version of the VAT rate" });
  await form.getByLabel("VAT rate (%)").fill("10");
  await form.getByLabel("Reason").fill("Accountant's advice");
  await form.getByRole("button", { name: "Preview change" }).click();
  const from = formatDate(addDays(lagosToday(), 1));
  await expect(form.getByTestId("vat-preview")).toContainText(
    `VAT becomes 10% for invoices issued from ${from}, after 7.5%.`,
  );
  await form.getByRole("button", { name: "Save version" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Version saved" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Scheduled VAT versions" })).toContainText(
    `10% · from ${from}`,
  );

  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(page.getByTestId("accountant-line")).toContainText(ACCOUNTANT);
  await expectNoHorizontalScroll(page);
});

test("The owner records the accountant's confirmation; an admin reads; an ops manager can't open it", async ({
  page,
}) => {
  const owner = await createOwner("bill-owner2", `Clean Co ${uniqueSuffix()}`);
  const admin = await createAccount("bill-admin", "Bola Ade");
  const ops = await createAccount("bill-ops", "Tunde Ops");
  await addMembership(owner.orgId, admin.userId, "admin");
  await addMembership(owner.orgId, ops.userId, "ops_manager");

  await page.setViewportSize({ width: 390, height: 900 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/settings/billing");
  const confirm = page.getByRole("form", { name: "Record your accountant's confirmation" });
  await confirm.getByLabel(/Who confirmed/).fill("Confirmed by our accountant on 1 Dec 2026");
  await confirm.getByRole("button", { name: "Record your accountant's confirmation" }).click();
  await expect(page.getByTestId("accountant-line")).toContainText("Confirmed by your accountant");
  await expectNoHorizontalScroll(page);

  await page.context().clearCookies();
  await signInViaUi(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/settings/billing");
  await expect(page.getByRole("heading", { level: 1, name: "Invoice settings" })).toBeVisible();
  await expect(page.getByText("Add a version", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("form", { name: "Invoice reminders" })).toHaveCount(0);

  await page.context().clearCookies();
  await signInViaUi(page, ops.email, ops.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/settings/billing");
  await expect(page.getByRole("heading", { level: 1, name: "Invoice settings" })).toHaveCount(0);
});
