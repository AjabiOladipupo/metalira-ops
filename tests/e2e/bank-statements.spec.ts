/**
 * Slice 6.4 accept line, in the browser: the owner of a company with GTBank ••••4410 opens
 * Collections > Bank statements, imports fixtures/statements/generic-october-2026.csv with the
 * generic mapping guessed from its titles (8 lines, exact totals, the balances add up), sees the
 * lines, is refused the same file again, and imports the overlap file: three lines skipped as
 * already imported and the near-duplicate held for review, then ignored with a reason. Run at
 * 1440px and 390px (the two projects), with no horizontal scroll.
 * (Amount parsing, the database's refusals, the bucket and the logs are checked in
 * tests/unit/billing/statement-*.test.ts and tests/rls/bank-statements.test.ts.)
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { makeLookup } from "../rls/helpers/bank-lookup";
import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const fixture = (name: string) =>
  readFileSync(path.join(process.cwd(), "fixtures", "statements", name));

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The company's first account, added by the owner during setup (active at once). */
async function seedCompany() {
  const owner = await createOwner("stmt-owner", `Adebayo Facility ${uniqueSuffix()}`, {
    setupDone: false,
  });
  const client = anonClient();
  const signIn = await client.auth.signInWithPassword({
    email: owner.email,
    password: owner.password,
  });
  if (signIn.error) throw new Error(signIn.error.message);
  const { data: who } = await client.auth.getUser();
  const lookup = await makeLookup(adminClient(), {
    orgId: owner.orgId,
    userId: who.user!.id,
    purpose: "company_bank",
    last4: "4410",
  });
  const { data: rows, error } = await client.rpc("request_org_bank_account", {
    p_organisation_id: owner.orgId,
    p_id: randomUUID(),
    p_bank_name: "GTBank",
    p_account_name: "Adebayo Facility Services Ltd",
    p_bank_account_enc: `\\x${randomBytes(40).toString("hex")}`,
    p_bank_account_last4: "4410",
    p_bank_code: lookup.bankCode,
    p_bank_lookup_id: lookup.id,
    p_bank_account_digest: lookup.digest,
    p_name_check: "match",
  });
  if (error) throw new Error(error.message);
  const data = rows[0]!;
  expect(data.status).toBe("active");
  const done = await client.rpc("complete_company_setup", { p_organisation_id: owner.orgId });
  if (done.error) throw new Error(done.error.message);
  return owner;
}

async function uploadAndCheck(page: Page, file: string) {
  const form = page.getByRole("form", { name: "Import bank statement" });
  await form.getByLabel("Statement file").setInputFiles({
    name: file,
    mimeType: "text/csv",
    buffer: fixture(file),
  });
  await form.getByRole("button", { name: "Upload and read" }).click();
  await expect(page.getByRole("heading", { name: "Map the columns" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId("statement-raw-preview")).toContainText("Value Date");
  await page.getByRole("button", { name: "Check the lines" }).click();
  const preview = page.getByTestId("statement-preview");
  await expect(preview).toBeVisible({ timeout: 30_000 });
  return preview;
}

test("the owner imports the October statement, is refused it again, and reviews the overlap", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await seedCompany();

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/collections");
  await page.getByRole("link", { name: /Bank statements/ }).click();
  await expect(page).toHaveURL(/\/app\/collections\/statements$/);
  await expect(page.getByRole("heading", { level: 1, name: "Bank statements" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  // The October statement, mapped from its titles.
  const preview = await uploadAndCheck(page, "generic-october-2026.csv");
  await expect(page.getByTestId("statement-preview-summary")).toContainText(
    "8 lines read for GTBank ••••4410, 23 Oct 2026 to 3 Nov 2026. 8 lines to add.",
  );
  await expect(preview.getByTestId("preview-credits")).toHaveText("₦1,810,092.50");
  await expect(preview.getByTestId("preview-debits")).toHaveText("₦746,750.00");
  await expect(preview.getByTestId("preview-balance")).toContainText("The balances add up");
  await expectNoHorizontalScroll(page);
  await page.getByRole("button", { name: "Import 8 lines" }).click();
  const done = page.getByTestId("statement-imported");
  await expect(done).toContainText("Imported 8 lines from 8 lines read.", { timeout: 30_000 });
  await done.getByRole("link", { name: "See the lines" }).click();
  const lines = page.getByTestId("statement-line");
  await expect(lines).toHaveCount(8);
  await expect(lines.nth(1).getByTestId("line-narration")).toContainText(
    "TRF/COASTLINE LOGISTICS NIG LTD/INV-0412",
  );
  await expect(lines.nth(1).getByTestId("line-amount")).toContainText("+₦642,312.50");
  await expect(lines.nth(0).getByTestId("line-amount")).toContainText("−₦745,250.00");
  await expect(page.getByTestId("import-counts").first()).toHaveText("8 · 0 · 0");
  await expectNoHorizontalScroll(page);

  // The same file again is refused.
  await page.goto("/app/collections/statements");
  await uploadAndCheck(page, "generic-october-2026.csv");
  await expect(
    page.getByRole("alert").filter({ hasText: "This file was already imported on" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^(Import \d+ lines?|Record the import)/ }),
  ).toBeDisabled();

  // The overlap file: three repeats skipped, the near-duplicate held for review.
  await page.getByRole("button", { name: "Start again" }).click();
  const overlap = await uploadAndCheck(page, "overlap-november-2026.csv");
  await expect(overlap.getByTestId("preview-skipped")).toHaveText("3");
  await expect(overlap.getByTestId("preview-suspected")).toHaveText("1");
  await expect(overlap.getByTestId("preview-balance")).toContainText("don't add up");
  await page.getByRole("button", { name: "Import 2 lines" }).click();
  await expect(page.getByTestId("statement-imported")).toContainText(
    "3 already imported and skipped · 1 held as suspected duplicates",
    { timeout: 30_000 },
  );
  await page.reload();
  const suspect = page.getByTestId("suspected-duplicate");
  await expect(suspect).toHaveCount(1);
  await expect(suspect).toContainText("MARINA HOLDINGS PART PYMT INV0413");
  await expect(suspect).toContainText("ref MOB26306MRN9");
  await expect(suspect).toContainText("ref FT26306MRN03");
  await expectNoHorizontalScroll(page);
  await suspect.getByLabel("Why").fill("Same transfer from the mobile banking export");
  await suspect.getByRole("button", { name: "Ignore as a duplicate" }).click();
  // The action revalidates the page: the decided line leaves the list, its form with it, so
  // the outcome is checked on the lines themselves.
  await expect(page.getByTestId("suspected-duplicate")).toHaveCount(0, { timeout: 15_000 });
  await page.reload();
  await expect(page.getByTestId("suspected-duplicate")).toHaveCount(0);
  const importRows = page.getByTestId("statement-import-row");
  await expect(importRows).toHaveCount(2);
  // The newest import (the overlap file) keeps the line, ignored with the reason.
  await importRows.first().getByRole("link", { name: "See the lines" }).click();
  await expect(page.getByTestId("statement-line")).toHaveCount(2);
  const ignored = page.locator('[data-testid="statement-line"][data-status="ignored"]');
  await expect(ignored).toHaveCount(1);
  await expect(ignored).toContainText("MARINA HOLDINGS PART PYMT INV0413");
  await expect(ignored).toContainText("Reason: Same transfer from the mobile banking export");
  await expectNoHorizontalScroll(page);
});
