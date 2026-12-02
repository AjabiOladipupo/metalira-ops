/**
 * Slice 6.4b in the browser: the owner of a company with an account ending 4410 imports
 * fixtures/statements/moniepoint-business-sample.xlsx (an Excel file written with data
 * descriptors, as the bank's export is). The file is recognised as a Moniepoint business account
 * export, its columns mapped by the template, its 31 rows read exactly with the per-row balance
 * check passing, and the lines shown. Slice 6.4c: the 18 rows with a charge are each read as the
 * transaction and a bank charge line, so 49 lines; the charges show as "Bank charge" with their
 * total and a filter. Run at 1440px and 390px (the two projects), with no
 * horizontal scroll. (Parsing, the zip handling and the database are checked in
 * tests/unit/billing/moniepoint-template.test.ts and tests/rls/bank-statements-moniepoint.test.ts.)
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

const FILE = "moniepoint-business-sample.xlsx";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The company's first account, added by the owner during setup (active at once). */
async function seedCompany() {
  const owner = await createOwner("mpt-owner", `Pilot Facility ${uniqueSuffix()}`, {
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
    p_account_name: "Pilot Facility Services Ltd",
    p_bank_account_enc: `\\x${randomBytes(40).toString("hex")}`,
    p_bank_account_last4: "4410",
    p_bank_code: lookup.bankCode,
    p_bank_lookup_id: lookup.id,
    p_bank_account_digest: lookup.digest,
    p_name_check: "match",
  });
  if (error) throw new Error(error.message);
  expect(rows[0]!.status).toBe("active");
  const done = await client.rpc("complete_company_setup", { p_organisation_id: owner.orgId });
  if (done.error) throw new Error(done.error.message);
  return owner;
}

test("the owner imports a Moniepoint business account statement recognised by its template", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await seedCompany();

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/collections/statements");
  await expect(page.getByRole("heading", { level: 1, name: "Bank statements" })).toBeVisible();

  const form = page.getByRole("form", { name: "Import bank statement" });
  await form.getByLabel("Statement file").setInputFiles({
    name: FILE,
    mimeType: XLSX,
    buffer: readFileSync(path.join(process.cwd(), "fixtures", "statements", FILE)),
  });
  await form.getByRole("button", { name: "Upload and read" }).click();
  await expect(page.getByRole("heading", { name: "Map the columns" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.getByText("We recognised this file as a Moniepoint business account (XLSX) export"),
  ).toBeVisible();
  await expect(page.getByTestId("statement-raw-preview")).toContainText("Settlement Debit (NGN)");
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "Check the lines" }).click();
  const preview = page.getByTestId("statement-preview");
  await expect(preview).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("statement-preview-summary")).toContainText(
    "49 lines read for GTBank ••••4410, 2 Nov 2026 to 28 Nov 2026. 49 lines to add.",
  );
  await expect(preview.getByTestId("preview-credits")).toHaveText("₦1,435,092.50");
  await expect(preview.getByTestId("preview-debits")).toHaveText("₦1,833,634.89");
  await expect(preview.getByTestId("preview-charges")).toHaveText("₦395.00");
  await expect(preview.getByTestId("preview-refused")).toHaveText("0");
  await expect(preview.getByTestId("preview-balance")).toContainText(
    "on every line the balance before",
  );
  await expect(preview.getByTestId("preview-warnings")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "Import 49 lines" }).click();
  const done = page.getByTestId("statement-imported");
  await expect(done).toContainText("Imported 49 lines from 49 lines read.", { timeout: 30_000 });
  await done.getByRole("link", { name: "See the lines" }).click();
  const lines = page.getByTestId("statement-line");
  await expect(lines).toHaveCount(49);
  await expect(
    page.getByText("TRANSFER FROM COASTLINE PILOT LTD/INV-0412 PART PAYMENT"),
  ).toBeVisible();
  // Row 9 (a ₦32,500.50 transfer with a ₦10 charge) is the transfer, then its charge.
  await expect(lines.nth(0).getByTestId("line-amount")).toContainText("−₦32,500.50");
  await expect(lines.nth(1)).toHaveAttribute("data-kind", "bank_charge");
  await expect(lines.nth(1).getByTestId("line-amount")).toContainText("−₦10.00");
  await expect(lines.nth(1)).toContainText("Bank charge");
  await expect(lines.nth(2).getByTestId("line-amount")).toContainText("−₦45,000.00");
  await expect(page.getByTestId("import-bank-charges")).toContainText("Bank charges (18): ₦395.00");
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "Bank charges only" }).click();
  await expect(lines).toHaveCount(18);
  for (const kind of await lines.evaluateAll((els) => els.map((e) => e.dataset.kind))) {
    expect(kind).toBe("bank_charge");
  }
  await expectNoHorizontalScroll(page);
});
