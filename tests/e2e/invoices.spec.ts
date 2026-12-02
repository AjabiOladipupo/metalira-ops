/**
 * Slice 6.2 accept line, in the browser: Finance drafts the three golden October invoices from
 * the unbilled queue (with the preview first), adds a manual line to Marina's draft, posts
 * Coastline as INV-0412 for ₦642,312.50, and the queue no longer shows Coastline. At 1440px, then
 * the posted invoice at 390px with no horizontal scroll. (Roles, posted-is-final, numbering and
 * the timesheet lock are in tests/rls/invoices.test.ts.)
 */
import { expect, test, type Page } from "@playwright/test";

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

const NAV = { timeout: 20_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("Finance drafts the October invoices and posts INV-0412", async ({ page }) => {
  test.setTimeout(240_000);
  const owner = await createOwner("invoices-owner", `Adebayo Facility ${uniqueSuffix()}`);
  const finance = await createAccount("invoices-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await expect(page.getByTestId("summary-count")).toHaveText("3", NAV);

  // First press: the preview of the drafts; second press: draft them.
  await page.getByRole("button", { name: "Draft 3 invoices" }).click();
  const preview = page.getByTestId("draft-preview");
  await expect(preview).toContainText("Drafts 3 invoices", NAV);
  await expect(preview).toContainText("₦1,517,362.50");
  await page.getByRole("button", { name: "Confirm: draft 3 invoices" }).click();
  await expect(page).toHaveURL(/\/app\/invoices\?drafted=3/, NAV);
  await expect(page.getByTestId("invoice-row")).toHaveCount(3);

  // Marina: add a manual line.
  await page
    .getByTestId("invoice-row")
    .filter({ hasText: "Marina Towers" })
    .getByRole("link")
    .click();
  await expect(page.getByTestId("invoice-total")).toHaveText("₦449,350.00", NAV);
  const add = page.getByRole("form", { name: "Add a line" });
  await add.getByLabel("Description").fill("Window cleaning, floor 12");
  await add.getByLabel("Quantity").fill("2");
  await add.getByLabel("Rate (₦)").fill("5,000");
  await add.getByLabel("Why add it?").fill("Client asked by email");
  await add.getByRole("button", { name: "Preview the line" }).click();
  await expect(add.getByTestId("invoice-preview")).toContainText("₦10,000.00", NAV);
  await add.getByRole("button", { name: "Add the line" }).click();
  await expect(page.getByTestId("invoice-total")).toHaveText("₦460,100.00", NAV);

  // Coastline: post it.
  await page.goto("/app/invoices");
  await page
    .getByTestId("invoice-row")
    .filter({ hasText: "Coastline Logistics" })
    .getByRole("link")
    .click();
  await expect(page.getByTestId("invoice-total")).toHaveText("₦642,312.50", NAV);
  await expect(page.getByTestId("invoice-vat")).toHaveText("₦44,812.50");
  const post = page.getByRole("form", { name: "Post invoice" });
  await post.getByRole("button", { name: "Post invoice" }).click();
  await expect(post.getByTestId("invoice-preview")).toContainText(
    "INV-0412 will be issued today",
    NAV,
  );
  await expect(post.getByTestId("invoice-preview")).toContainText("₦642,312.50");
  await post.getByRole("button", { name: "Post it" }).click();
  await expect(page.getByTestId("posted-notice")).toContainText("INV-0412 is posted", NAV);
  await expect(page.getByTestId("invoice-number")).toContainText("INV-0412");
  await expect(page.getByText("Use INV-0412 as the transfer narration")).toBeVisible();
  await expectNoHorizontalScroll(page);

  // The queue no longer shows Coastline's work.
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await expect(page.getByTestId("unbilled-client-Coastline Logistics")).toHaveCount(0, NAV);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/invoices");
  await expect(page.getByTestId("invoice-row").first()).toBeVisible(NAV);
  await expectNoHorizontalScroll(page);
  await page.getByRole("link", { name: "INV-0412" }).click();
  await expect(page.getByTestId("invoice-total")).toHaveText("₦642,312.50", NAV);
  await expectNoHorizontalScroll(page);
});
