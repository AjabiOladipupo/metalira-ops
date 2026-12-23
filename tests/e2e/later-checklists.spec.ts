import { randomBytes, randomUUID } from "node:crypto";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { adminClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

/**
 * Slice 11.7 (docs/PHASE_11.md "11.7"): "Get ready to bill" and "Get ready for payroll" on Home,
 * under the setup checklist. They appear when the company first needs them and tick from real
 * rows. Companies made by `createOwner` are on Full mode.
 */

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Slice 13.6: one checklist is open at a time, the setup one first; this opens the one under test. */
async function openCard(card: Locator) {
  await expect(card).toBeVisible({ timeout: 30_000 });
  const details = card.locator("details");
  if ((await details.getAttribute("open")) === null) await card.locator("summary").click();
  await expect(details).toHaveAttribute("open");
}

/** The first-day answers a company would have given: sends invoices and runs payroll. */
async function seedAnswers(orgId: string, userId: string) {
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.company_setup_answers
         (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
       values ($1, 'security', '11_50', true, true, $2)`,
      [orgId, userId],
    );
  } finally {
    await db.end();
  }
}

async function addClient(orgId: string, name: string) {
  const { error } = await adminClient().rpc("create_client", {
    p_organisation_id: orgId,
    p_name: name,
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(error).toBeNull();
}

async function addWorker(
  orgId: string,
  first: string,
  last: string,
  opts: { rate: boolean; bank: boolean },
) {
  const admin = adminClient();
  const id = randomUUID();
  const { error } = await admin.from("workers").insert({
    id,
    organisation_id: orgId,
    staff_id: `LC-${randomUUID().slice(0, 6)}`,
    first_name: first,
    last_name: last,
    employment_type: "permanent",
    start_date: "2025-01-06",
    ...(opts.bank
      ? {
          bank_name: "Access Bank",
          account_name: `${first} ${last}`,
          bank_account_enc: `\\x${randomBytes(48).toString("hex")}`,
          bank_account_last4: "1234",
        }
      : {}),
  });
  expect(error).toBeNull();
  if (opts.rate) {
    const rate = await admin.from("pay_rates").insert({
      organisation_id: orgId,
      worker_id: id,
      pay_type: "monthly",
      basic_kobo: 150_000_00,
      housing_kobo: 90_000_00,
      transport_kobo: 60_000_00,
      other_allowances_kobo: 0,
      effective_from: "2025-01-06",
    });
    expect(rate.error).toBeNull();
  }
}

test("a company with a client and no invoice sees Get ready to bill, which ticks from real rows and can be hidden", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("lc-bill", `Bill Co ${suffix}`);
  await seedAnswers(owner.orgId, owner.userId);
  await addClient(owner.orgId, `Coastline Logistics ${suffix}`);

  await page.setViewportSize({ width: 390, height: 900 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  const card = page.getByTestId("bill-checklist");
  await expect(card.getByRole("heading", { name: "Get ready to bill" })).toBeVisible({
    timeout: 30_000,
  });

  await openCard(card);

  // VAT and numbering are ticked from the start; the account and the invoice are not.
  await expect(card.getByTestId("bill-item-vat")).toHaveAttribute("data-done", "true");
  await expect(card.getByTestId("bill-item-numbering")).toHaveAttribute("data-done", "true");
  await expect(card.getByTestId("bill-item-numbering-note")).toHaveText(
    /^Your next invoice is INV-/,
  );
  await expect(card.getByTestId("bill-item-bank")).toHaveAttribute("data-done", "false");
  await expect(card.getByTestId("bill-item-draft")).toHaveAttribute("data-done", "false");
  await expect(card.getByTestId("bill-item-post")).toHaveAttribute("data-done", "false");
  await expect(card.getByTestId("bill-checklist-count")).toHaveText("2 of 5 done");
  await expectNoHorizontalScroll(page);

  // Each step opens the real screen: the bank account first; Full mode drafts from Ready to bill.
  await expect(
    card.getByRole("link", { name: "Start Add the bank account clients pay into" }),
  ).toHaveAttribute("href", "/app/settings/bank-account");
  await expect(card.getByRole("link", { name: "Open Draft your first invoice" })).toHaveAttribute(
    "href",
    "/app/unbilled",
  );

  // Simple mode sends the invoice steps to Invoices, where Ready to bill is a tab.
  const { error } = await adminClient()
    .from("organisations")
    .update({ app_mode: "simple" })
    .eq("id", owner.orgId);
  expect(error).toBeNull();
  await page.reload();
  await openCard(page.getByTestId("bill-checklist"));
  await expect(
    page.getByTestId("bill-checklist").getByRole("link", { name: "Open Draft your first invoice" }),
  ).toHaveAttribute("href", "/app/invoices");
  // Nothing from Revenue, Costs or Stores.
  await expect(page.getByTestId("bill-checklist").locator('a[href*="/app/revenue"]')).toHaveCount(
    0,
  );
  await expect(page.getByTestId("bill-checklist").locator('a[href*="/app/costs"]')).toHaveCount(0);
  await expect(page.getByTestId("bill-checklist").locator('a[href*="/app/stores"]')).toHaveCount(0);

  // Hide it: gone now, and gone after a reload; the row records which checklist.
  await page
    .getByTestId("bill-checklist")
    .getByRole("button", { name: "Hide this checklist" })
    .click();
  await expect(page.getByTestId("bill-checklist")).toHaveCount(0, { timeout: 15_000 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Home");
  await expect(page.getByTestId("bill-checklist")).toHaveCount(0);
  const hidden = await adminClient()
    .from("setup_checklist_dismissals")
    .select("user_id, checklist_key")
    .eq("organisation_id", owner.orgId);
  expect(hidden.data).toEqual([{ user_id: owner.userId, checklist_key: "bill" }]);
});

test("a company near pay day sees Get ready for payroll, with the people who are missing something", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("lc-pay", `Pay Co ${suffix}`);
  await seedAnswers(owner.orgId, owner.userId);
  await addWorker(owner.orgId, "Amaka", `Okoro ${suffix}`, { rate: true, bank: true });
  await addWorker(owner.orgId, "Musa", `Ibrahim ${suffix}`, { rate: false, bank: false });

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  const card = page.getByTestId("payroll-checklist");
  await expect(card.getByRole("heading", { name: "Get ready for payroll" })).toBeVisible({
    timeout: 30_000,
  });
  await openCard(card);
  await expect(card.getByTestId("payroll-item-pay_day")).toHaveAttribute("data-done", "true");
  await expect(card.getByTestId("payroll-item-pay_day-note")).toHaveText(/^Pay cycle 20th to 19th/);

  // The worker with no rate and no bank details is named; the other is not.
  await expect(card.getByTestId("payroll-item-pay_rates")).toHaveAttribute("data-done", "false");
  await expect(card.getByTestId("payroll-item-pay_rates")).toContainText(`Musa Ibrahim ${suffix}`);
  await expect(card.getByTestId("payroll-item-pay_rates")).not.toContainText("Amaka");
  await expect(card.getByTestId("payroll-item-bank_details")).toHaveAttribute("data-done", "false");
  // Slice 13.1: a gap links the person at the section that fixes it, and bank details give the
  // last safe day (72 hours after a second person approves).
  await expect(
    card
      .getByTestId("payroll-item-pay_rates")
      .getByRole("link", { name: /Musa Ibrahim/ })
      .first(),
  ).toHaveAttribute("href", /^\/app\/people\/[0-9a-f-]{36}\?tab=pay#pay$/);
  await expect(card.getByTestId("payroll-item-bank_details")).toContainText("Musa Ibrahim");
  await expect(card.getByTestId("payroll-item-bank_details")).toContainText(/last safe day/i);
  // The RSA PIN step is shown but advisory: not counted in "N of M done".
  await expect(card.getByTestId("payroll-item-rsa_pins")).toHaveAttribute("data-done", "false");
  await expect(card.getByTestId("payroll-item-rsa_pins")).toContainText("(optional)");

  // One owner alone can't finish a run; nothing is prepared yet.
  await expect(card.getByTestId("payroll-item-approver")).toHaveAttribute("data-done", "false");
  await expect(card.getByTestId("payroll-item-run")).toHaveAttribute("data-done", "false");
  await expect(card.getByTestId("payroll-checklist-count")).toHaveText("1 of 5 done");
  await expect(
    card.getByRole("link", { name: "Open Prepare your first payroll run" }),
  ).toHaveAttribute("href", "/app/payroll");
  // No amount and no account number anywhere on the card.
  await expect(card).not.toContainText("₦");
  await expect(card).not.toContainText("1234");
  await expectNoHorizontalScroll(page);

  // HR joins. An owner and HR still can't release a run between them (slice 13.1): HR prepares,
  // the owner approves, and nobody is left to make the bank file or to release it.
  const hr = await createAccount("lc-pay-hr", "Hauwa Bello");
  await addMembership(owner.orgId, hr.userId, "hr");
  await page.reload();
  await expect(card.getByTestId("payroll-item-approver")).toContainText(
    "Add a Finance person or a second owner",
  );
  await expect(card.getByTestId("payroll-item-approver")).toHaveAttribute("data-done", "false");
  // Payroll says the same.
  await page.goto("/app/payroll");
  await expect(page.getByTestId("payroll-team-notice").filter({ visible: true })).toContainText(
    "Add a Finance person or a second owner.",
  );

  // Finance joins: now one person can make the file while another releases, so the step is ticked.
  const finance = await createAccount("lc-pay-finance", "Folake Ade");
  await addMembership(owner.orgId, finance.userId, "finance");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("payroll-team-notice")).toHaveCount(0);
  await page.goto("/app");
  await expect(card.getByTestId("payroll-item-approver")).toHaveAttribute("data-done", "true");
  await expect(card.getByTestId("payroll-checklist-count")).toHaveText("2 of 5 done");

  // HR sees the people steps and the run, not the company settings step; the second approver is a
  // request with no link (HR can't open Team), ticked from the same check.
  await page.context().clearCookies();
  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  const hrCard = page.getByTestId("payroll-checklist");
  await expect(hrCard.getByTestId("payroll-item-pay_rates")).toBeVisible({ timeout: 30_000 });
  await expect(hrCard.getByTestId("payroll-item-pay_rates")).toContainText("Musa Ibrahim");
  await expect(hrCard.getByTestId("payroll-item-pay_day")).toHaveCount(0);
  await expect(hrCard.getByTestId("payroll-item-approver")).toHaveAttribute("data-done", "true");
  await expect(hrCard.getByTestId("payroll-item-approver")).toContainText(
    "A second person to approve and release payroll",
  );
  await expect(hrCard.getByTestId("payroll-item-approver").getByRole("link")).toHaveCount(0);
  // HR never sees Get ready to bill.
  await expect(page.getByTestId("bill-checklist")).toHaveCount(0);

  // Hiding it is the person's own: HR hides theirs, the owner's stays.
  await hrCard.getByRole("button", { name: "Hide this checklist" }).click();
  await expect(page.getByTestId("payroll-checklist")).toHaveCount(0, { timeout: 15_000 });
  const rows = await adminClient()
    .from("setup_checklist_dismissals")
    .select("user_id, checklist_key")
    .eq("organisation_id", owner.orgId);
  expect(rows.data).toEqual([{ user_id: hr.userId, checklist_key: "payroll" }]);
});
