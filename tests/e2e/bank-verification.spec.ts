/**
 * Slice 9.5: Settings > Where clients pay > Bank account verification, at 390px and 1440px. An
 * admin sends the company's CAC certificate (a small PDF) with the name on it; the name check
 * can't run here (the seeded account's number can't be decrypted), so the page says so and the
 * names are compared with the account's own name. The admin can't approve their own; an ops
 * manager opens the page and approves; everyone joined today, so it waits 7 days (rule 10).
 * Nothing reaches a bank or payment provider.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { makeLookup } from "../rls/helpers/bank-lookup";
import { adminClient, anonClient } from "../rls/helpers/supabase";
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

const NAV = { timeout: 15_000 };
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n", "utf8");

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function signedIn(browser: Browser, account: TestAccount): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signInViaUi(page, account.email, account.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  return page;
}

/** The company's first account, added by the owner's own session during setup (in use at once). */
async function seedAccount(owner: TestAccount & { orgId: string }) {
  const admin = adminClient();
  const lookup = await makeLookup(admin, {
    orgId: owner.orgId,
    userId: owner.userId,
    purpose: "company_bank",
    last4: "4410",
    accountName: "VERIFY E2E LIMITED",
  });
  await admin.from("organisations").update({ legal_name: "Verify E2E Ltd" }).eq("id", owner.orgId);
  const client = anonClient();
  const signIn = await client.auth.signInWithPassword({
    email: owner.email,
    password: owner.password,
  });
  expect(signIn.error).toBeNull();
  const { data, error } = await client.rpc("request_org_bank_account", {
    p_organisation_id: owner.orgId,
    p_id: randomUUID(),
    p_bank_name: "GTBank",
    p_account_name: "VERIFY E2E LIMITED",
    // Not a real sealed number: the name check can't decrypt it, so it says so.
    p_bank_account_enc: `\\x${randomBytes(48).toString("hex")}`,
    p_bank_account_last4: "4410",
    p_bank_code: lookup.bankCode,
    p_bank_lookup_id: lookup.id,
    p_bank_account_digest: lookup.digest,
    p_name_check: "match",
  });
  expect(error).toBeNull();
  expect(data?.[0]?.status).toBe("active");
  const done = await client.rpc("complete_company_setup", { p_organisation_id: owner.orgId });
  expect(done.error).toBeNull();
}

test("an admin sends the documents and an ops manager approves them", async ({ browser }, info) => {
  const owner = await createOwner(`bv-o-${info.project.name}`, `Verify E2E ${uniqueSuffix()}`, {
    setupDone: false,
  });
  const adminUser = await createAccount(`bv-a-${info.project.name}`, "Ada Admin");
  const ops = await createAccount(`bv-ops-${info.project.name}`, "Obi Ops");
  await addMembership(owner.orgId, adminUser.userId, "admin");
  await addMembership(owner.orgId, ops.userId, "ops_manager");
  await seedAccount(owner);

  const page = await signedIn(browser, adminUser);
  await page.goto("/app/settings/bank-account/verification");
  await expect(
    page.getByRole("heading", { name: "Bank account verification", level: 1 }),
  ).toBeVisible(NAV);
  await expect(page.getByTestId("verification").first()).toContainText("Needs verification");
  await expectNoHorizontalScroll(page);

  const form = page.getByRole("form", { name: "Send documents" });
  await form.getByLabel("Name on the documents").fill("Verify E2E Ltd");
  await form
    .getByLabel("Documents", { exact: true })
    .setInputFiles({ name: "cac.pdf", mimeType: "application/pdf", buffer: PDF });
  // Wait for the send to finish before reloading: a reload mid-request would cancel it.
  const sent = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().includes("/settings/bank-account/verification"),
  );
  await form.getByRole("button", { name: "Send for checking" }).click();
  await sent;
  // The send form can go once the card is listed, so check the stored outcome after a reload.
  const card = page.getByTestId("verification").first();
  await expect(async () => {
    await page.reload();
    await expect(card).toContainText("Waiting for a second person", { timeout: 2_000 });
  }).toPass(NAV);
  await expect(card.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  const opsPage = await signedIn(browser, ops);
  await opsPage.goto("/app/settings/bank-account/verification");
  const opsCard = opsPage.getByTestId("verification").first();
  await expect(opsCard.getByTestId("verification-lookup")).toBeVisible(NAV);
  const decided = opsPage.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().includes("/settings/bank-account/verification"),
  );
  await opsCard.getByRole("button", { name: "Approve" }).click();
  await decided;
  // The decide form goes once the card is decided, so check the stored outcome after a reload.
  // Everyone here joined today, so rule 10's 7-day hold applies (review fix M4).
  await expect(async () => {
    await opsPage.reload();
    await expect(opsPage.getByTestId("verification").first()).toContainText(
      "Approved, on hold for 7 days",
      { timeout: 2_000 },
    );
  }).toPass(NAV);
  await expectNoHorizontalScroll(opsPage);
});
