/**
 * Slice FP.5, in the browser at 390px: the owner of a services company drafts an advance deposit
 * of 50% of Coastline's ₦597,500.00 (₦298,750.00, VAT ₦22,406.25) and posts it as INV-0412;
 * Finance drafts the October invoices from the unbilled queue, deducts the deposit on Coastline's
 * final invoice, and the totals show the gross contract sum, the deposit with its VAT and the net
 * balance, with VAT on the balance only: the pair charges exactly ₦44,812.50 of VAT. No
 * horizontal scroll. (The money splits are in tests/unit/billing/deposits.test.ts and the
 * database side in tests/rls/deposits.test.ts.)
 */
import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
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

const NAV = { timeout: 30_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function setServices(orgId: string) {
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query("update public.organisations set business_type = 'services' where id = $1", [
      orgId,
    ]);
    await db.query("commit");
  } finally {
    await db.end();
  }
}

test("a deposit is billed, posted and deducted on the final invoice at 390px", async ({ page }) => {
  test.setTimeout(300_000);
  const owner = await createOwner("deposits-owner", `Adebayo Projects ${uniqueSuffix()}`);
  const finance = await createAccount("deposits-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });
  await setServices(owner.orgId);

  await page.setViewportSize({ width: 390, height: 844 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

  // The deposit: 50% of the contract sum, VAT on it now.
  await page.goto("/app/invoices");
  await page.getByRole("link", { name: "New deposit invoice" }).click();
  const form = page.getByRole("form", { name: "New deposit invoice" });
  await expect(form).toBeVisible(NAV);
  await form.getByLabel("Contract", { exact: true }).selectOption(seed.coastline.contractId);
  await form
    .getByLabel("Advance Deposit for", { exact: true })
    .fill("Facility management, October 2026");
  await form.getByLabel("Contract sum before VAT (₦)").fill("597,500");
  await form.getByLabel("Deposit (%)", { exact: true }).fill("50");
  await form.getByRole("button", { name: "Preview the deposit" }).click();
  await expect(form.getByTestId("invoice-preview")).toContainText("₦298,750.00", NAV);
  await expectNoHorizontalScroll(page);
  await form.getByRole("button", { name: "Draft the deposit invoice" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Draft deposit invoice", NAV);
  await expect(
    page.getByText("Advance Deposit for Facility management, October 2026").first(),
  ).toBeVisible();
  await expect(page.getByTestId("invoice-vat")).toHaveText("₦22,406.25");
  await expect(page.getByTestId("invoice-total")).toHaveText("₦321,156.25");
  await expect(page.getByRole("form", { name: "Add a line" })).toHaveCount(0);

  const post = page.getByRole("form", { name: "Post invoice" });
  await post.getByRole("button", { name: "Post invoice" }).click();
  await expect(post.getByTestId("invoice-preview")).toContainText(
    "INV-0412 will be issued today",
    NAV,
  );
  await post.getByRole("button", { name: "Post it" }).click();
  await expect(page.getByTestId("posted-notice")).toContainText("INV-0412 is posted", NAV);
  await expectNoHorizontalScroll(page);

  // Finance: the October drafts, then deduct the deposit on Coastline's.
  await page.context().clearCookies();
  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await page.getByRole("button", { name: "Draft 3 invoices" }).click();
  await page.getByRole("button", { name: "Confirm: draft 3 invoices" }).click();
  await expect(page).toHaveURL(/\/app\/invoices\?drafted=3/, NAV);
  await page
    .getByTestId("invoice-row")
    .filter({ hasText: "Coastline Logistics" })
    .getByRole("link", { name: "Draft" })
    .click();
  await expect(page.getByTestId("invoice-total")).toHaveText("₦642,312.50", NAV);

  const deduct = page.getByRole("form", { name: "Deduct a deposit" });
  await expect(deduct.getByLabel("Deposit", { exact: true })).toContainText("INV-0412");
  await deduct.getByRole("button", { name: "Preview the deduction" }).click();
  await expect(deduct.getByTestId("invoice-preview")).toContainText("₦298,750.00", NAV);
  await deduct.getByRole("button", { name: "Deduct the deposit" }).click();

  // Gross contract sum, the deposit with its VAT, the net balance; VAT on the balance only.
  await expect(page.getByTestId("invoice-subtotal")).toHaveText("₦298,750.00", NAV);
  await expect(page.getByText("Gross contract sum")).toBeVisible();
  await expect(page.getByText(/VAT ₦22,406\.25 already invoiced/)).toBeVisible();
  await expect(page.getByTestId("invoice-vat")).toHaveText("₦22,406.25");
  await expect(page.getByTestId("invoice-total")).toHaveText("₦321,156.25");
  await expect(page.getByRole("form", { name: /^Remove Less: deposit/ })).toBeVisible();
  await expectNoHorizontalScroll(page);
});
