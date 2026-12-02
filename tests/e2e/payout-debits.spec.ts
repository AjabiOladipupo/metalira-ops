/**
 * Slice 6.9 accept line, in the browser: a company with a released October run whose bank file
 * pays two workers (made today, through the real functions) imports a statement in the October
 * fixture's layout with the salary debit of that file's total and a bank charge. The salary debit
 * is matched to the bank file with nobody touching it: the import says so, Money out lists it as
 * matched automatically and the charge as not matched, and the run's Pay step says "Seen at the
 * bank · Matched to the statement on …". Run at 1440px and 390px (the two projects), with no
 * horizontal scroll.
 * (The golden ₦745,250 debit against the October file, the window, and two files with one total
 * are in tests/unit/billing/payout-matching.test.ts; the database's refusals, reversals, "paid
 * outside the file" and isolation in tests/rls/payout-matches.test.ts.)
 */
import { randomBytes, randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { formatDate, lagosToday } from "@/lib/dates";

import { makeLookup } from "../rls/helpers/bank-lookup";
import { NET } from "../rls/helpers/payout";
import { releasedRun, statementCsv } from "../rls/helpers/payout-matches";
import { adminClient, anonClient, createTestUser } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The company, its account (GTBank ••••4410) and a released two-worker run with its file. */
async function seedCompany() {
  const owner = await createOwner("pdebit-owner", `Adebayo Facility ${uniqueSuffix()}`, {
    setupDone: false,
  });
  const client = anonClient();
  const signIn = await client.auth.signInWithPassword({
    email: owner.email,
    password: owner.password,
  });
  if (signIn.error) throw new Error(signIn.error.message);
  const lookup = await makeLookup(adminClient(), {
    orgId: owner.orgId,
    userId: owner.userId,
    purpose: "company_bank",
    last4: "4410",
  });
  const { error } = await client.rpc("request_org_bank_account", {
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
  const done = await client.rpc("complete_company_setup", { p_organisation_id: owner.orgId });
  if (done.error) throw new Error(done.error.message);

  const finance = await createTestUser("pdebit-fin");
  await addMembership(owner.orgId, finance.id, "finance");
  const tenant = { id: owner.userId, email: owner.email, client, orgId: owner.orgId };
  const run = await releasedRun(adminClient(), tenant, finance, { count: 2 });
  return { owner, run };
}

test("the salary debit is matched to its bank file without a person, and the Pay step says so", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { owner, run } = await seedCompany();
  const total = BigInt(NET * 2);
  const csv = statementCsv([
    { narration: "BULK TRF SALARY OCT 2026 AFS", debitKobo: total, reference: "FT26296SAL01" },
    { narration: "SMS ALERT CHARGES", debitKobo: 150_000n, reference: "CHG26304SMS" },
  ]);

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/collections/statements");
  const form = page.getByRole("form", { name: "Import bank statement" });
  await form.getByLabel("Statement file").setInputFiles({
    name: "salary-statement.csv",
    mimeType: "text/csv",
    buffer: csv,
  });
  await form.getByRole("button", { name: "Upload and read" }).click();
  await expect(page.getByRole("heading", { name: "Map the columns" })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "Check the lines" }).click();
  await expect(page.getByTestId("statement-preview")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Import 2 lines" }).click();
  await expect(page.getByTestId("payouts-matched")).toContainText(
    "1 salary debit matched to its payroll bank file.",
    { timeout: 30_000 },
  );
  await expectNoHorizontalScroll(page);

  // Money out: matched automatically; the charge listed, not matched.
  await page.getByTestId("payouts-matched").getByRole("link", { name: "See money out" }).click();
  await expect(page).toHaveURL(/\/app\/collections\/money-out/);
  await expect(page.getByRole("heading", { level: 1, name: "Money out" })).toBeVisible();
  await expect(page.getByTestId("tab-matched")).toHaveText("Matched · 1");
  await expect(page.getByTestId("tab-suggested")).toHaveText("Suggested · 0");
  await expect(page.getByTestId("tab-unmatched")).toHaveText("Not matched · 1");
  await page.getByTestId("tab-matched").click();
  const matched = page.getByTestId("matched-debit");
  await expect(matched).toHaveCount(1);
  await expect(matched.getByTestId("debit-amount")).toHaveText("−₦218,800.00");
  await expect(matched.getByTestId("matched-to")).toContainText("bank file · 2 workers");
  await expect(matched).toContainText("Matched automatically: an exact match.");
  await expectNoHorizontalScroll(page);
  await page.getByTestId("tab-unmatched").click();
  await expect(page.getByTestId("unmatched-debit")).toContainText("SMS ALERT CHARGES");

  // The run's Pay step: seen at the bank, and each worker matched.
  await page.goto(`/app/payroll/${run.runId}?step=pay`);
  await expect(page.getByTestId("bank-file-matched")).toContainText(
    `Matched to the statement on ${formatDate(lagosToday())}`,
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("bank-file-matched")).toContainText("Seen at the bank");
  await expect(page.getByTestId("item-matched")).toHaveCount(2);
  await expectNoHorizontalScroll(page);
});
