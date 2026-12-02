/**
 * Slice 6.5 accept line, in the browser: Finance of a company with the golden October invoices
 * posted (INV-0412, INV-0413, INV-0414) imports fixtures/statements/generic-october-2026.csv.
 * With nobody touching it INV-0412 is paid by its exact match (Matched, "Matched automatically");
 * the net-of-WHT (INV-0414) and part-payment (INV-0413) credits wait in Suggested with their
 * reasons, and the unknown payer and POS settlements under Not matched. Accepting INV-0414
 * records ₦7,920 WHT and leaves it Paid. Run at 1440px and 390px (the two projects), with no
 * horizontal scroll. (The levels are in tests/unit/billing/matching.test.ts; the database's
 * refusals, reversals, credit and roles in tests/rls/payments.test.ts.)
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { seedPostedGoldenInvoices } from "../rls/helpers/payments";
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

test("the October statement pays INV-0412 by itself; INV-0414 is accepted with ₦7,920 WHT", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const owner = await createOwner("coll-owner", `Adebayo Facility ${uniqueSuffix()}`);
  const finance = await createAccount("coll-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });
  await seedPostedGoldenInvoices(owner.orgId, seed, owner.userId);

  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/collections");
  await expect(page.getByRole("heading", { level: 1, name: "Collections" })).toBeVisible(NAV);
  await expect(page.getByTestId("tile-outstanding")).toContainText("3 invoices");
  await page.getByRole("link", { name: "Import bank statement" }).click();
  await expect(page).toHaveURL(/\/app\/collections\/statements$/, NAV);

  const form = page.getByRole("form", { name: "Import bank statement" });
  await form.getByLabel("Statement file").setInputFiles({
    name: "generic-october-2026.csv",
    mimeType: "text/csv",
    buffer: readFileSync(
      path.join(process.cwd(), "fixtures", "statements", "generic-october-2026.csv"),
    ),
  });
  await form.getByRole("button", { name: "Upload and read" }).click();
  await expect(page.getByRole("heading", { name: "Map the columns" })).toBeVisible(NAV);
  await page.getByRole("button", { name: "Check the lines" }).click();
  await expect(page.getByTestId("statement-preview")).toBeVisible(NAV);
  await page.getByRole("button", { name: "Import 8 lines" }).click();
  const notice = page.getByTestId("payments-matched");
  await expect(notice).toContainText("1 payment matched to its invoice exactly.", NAV);
  await expect(notice).toContainText("2 credits waiting in Suggested.");
  await notice.getByRole("link", { name: "See money in" }).click();
  await expect(page).toHaveURL(/\/app\/collections$/, NAV);

  // Nobody touched INV-0412: it is matched; the rest wait.
  await expect(page.getByTestId("tab-suggested")).toHaveText("Suggested · 2", NAV);
  await expect(page.getByTestId("tab-matched")).toHaveText("Matched · 1");
  await expect(page.getByTestId("tab-unmatched")).toHaveText("Not matched · 3");
  const suggested = page.getByTestId("suggested-credit");
  await expect(suggested).toHaveCount(2);
  const greenfield = suggested.filter({ hasText: "GREENFIELD ESTATES LTD INV 0414 OCT" });
  await expect(greenfield.getByTestId("suggested-reason")).toHaveText(
    "Matches INV-0414 after ₦7,920.00 withholding tax.",
  );
  await expect(
    suggested
      .filter({ hasText: "MARINA HOLDINGS PART PYMT INV0413" })
      .getByTestId("suggested-reason"),
  ).toHaveText("Part payment of INV-0413. ₦249,350.00 stays outstanding.");
  await expect(greenfield).toContainText("value date 31 Oct 2026");
  await expectNoHorizontalScroll(page);

  // Accept INV-0414: ₦417,780 cash and ₦7,920 WHT settle ₦425,700.
  await greenfield.getByRole("button", { name: "Accept match" }).click();
  // The page refreshes: the credit leaves Suggested for Matched.
  await expect(page.getByTestId("tab-suggested")).toHaveText("Suggested · 1", NAV);
  await expect(page.getByTestId("tab-matched")).toHaveText("Matched · 2");

  await page.goto("/app/collections?tab=matched");
  const matched = page.getByTestId("matched-payment");
  await expect(matched).toHaveCount(2, NAV);
  const coastline = matched.filter({ hasText: "INV-0412" });
  await expect(coastline.getByTestId("confirmed-by")).toHaveText(
    "Matched automatically: an exact match of amount and invoice number.",
  );
  await expect(coastline.getByTestId("allocation-invoice-status")).toHaveText(
    "INV-0412 paid in full",
  );
  const paid = matched.filter({ hasText: "INV-0414" });
  await expect(paid.getByTestId("allocation")).toContainText("₦417,780.00 + ₦7,920.00 WHT");
  await expect(paid.getByTestId("allocation-invoice-status")).toHaveText("INV-0414 paid in full");
  await expect(paid.getByTestId("confirmed-by")).toContainText("Confirmed by Kemi Adeyemi");
  await expectNoHorizontalScroll(page);

  // The invoice says Paid, with the WHT recorded.
  await paid.getByRole("link", { name: "INV-0414" }).click();
  await expect(page.getByTestId("invoice-outstanding")).toHaveText("₦0.00", NAV);
  await expect(page.getByTestId("invoice-wht-recorded")).toHaveText("₦7,920.00");
  await expect(page.getByTestId("invoice-title")).toContainText("INV-0414");
  await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
  await expectNoHorizontalScroll(page);
});
