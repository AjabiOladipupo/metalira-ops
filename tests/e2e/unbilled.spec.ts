/**
 * Slice 6.1 accept line, in the browser: with the golden October shifts approved, Unbilled work
 * "Up to 31 October" shows Coastline ₦597,500, Marina ₦418,000 and Greenfield ₦396,000 before
 * VAT, and Greenfield's night shifts with no rate line are listed as held out, not priced. The
 * pending night is an estimate, labelled as one. At 1440px, then 390px with no horizontal
 * scroll. Then an ops manager records a completed job on a per job contract and it shows on the
 * queue. (The SQL rules, roles and isolation are in tests/rls/unbilled.test.ts; the pricing in
 * tests/unit/billing/unbilled.test.ts.)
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

const NAV = { timeout: 15_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("the unbilled queue prices the golden October work and holds out what has no rate", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("unbilled-owner", `Adebayo Guards ${uniqueSuffix()}`);
  await seedGoldenUnbilled(owner.orgId, { withPending: true });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/unbilled?upTo=2026-10-31");

  await expect(page.getByTestId("unbilled-headline")).toHaveText(
    "₦1,411,500 of work not yet billed",
    NAV,
  );
  const card = (name: string) => page.getByTestId(`unbilled-client-${name}`);
  await expect(card("Coastline Logistics").getByTestId("unbilled-client-total")).toHaveText(
    "₦597,500",
  );
  await expect(card("Marina Towers").getByTestId("unbilled-client-total")).toHaveText("₦418,000");
  await expect(card("Greenfield Estates").getByTestId("unbilled-client-total")).toHaveText(
    "₦396,000",
  );
  await expect(card("Coastline Logistics")).toContainText("22 × ₦12,500");
  await expect(card("Coastline Logistics")).toContainText("12 h × ₦1,875");
  await expect(card("Marina Towers")).toContainText("152 h × ₦2,750");
  await expect(card("Greenfield Estates").getByTestId("unbilled-held-out")).toContainText(
    "No rate for Guard · Night on 14 Oct and 15 Oct: 2 shifts",
  );
  await expect(page.getByTestId("unbilled-pending")).toContainText(
    "1 timesheet day waiting for approval, worth about ₦15,000 at today's rates (an estimate)",
  );

  // The draft summary: 3 invoices, VAT 7.5% once per invoice.
  await expect(page.getByTestId("summary-count")).toHaveText("3");
  await expect(page.getByTestId("summary-subtotal")).toHaveText("₦1,411,500");
  await expect(page.getByTestId("summary-vat")).toHaveText("₦105,862.50");
  await expect(page.getByTestId("summary-total")).toHaveText("₦1,517,362.50");
  await expect(page.getByRole("button", { name: "Draft 3 invoices" })).toBeDisabled();

  // Untick Marina: 2 invoices.
  await page.getByRole("checkbox", { name: "Include Marina Towers" }).uncheck();
  await expect(page.getByTestId("summary-count")).toHaveText("2");
  await expect(page.getByTestId("summary-subtotal")).toHaveText("₦993,500");
  await expectNoHorizontalScroll(page);

  // Up to 15 October: no monthly period has ended inside October, so nothing to bill.
  await page.goto("/app/unbilled?upTo=2026-10-15");
  await expect(page.getByTestId("unbilled-headline")).toHaveText("₦0 of work not yet billed", NAV);
  await expect(page.getByText(/Nothing to bill up to 15 Oct 2026/)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await expect(card("Coastline Logistics").getByTestId("unbilled-client-total")).toHaveText(
    "₦597,500",
    NAV,
  );
  await expectNoHorizontalScroll(page);
});

test("an ops manager records a completed job and it shows on the queue", async ({ page }) => {
  test.setTimeout(180_000);
  const owner = await createOwner("unbilled-jobs", `Hubspace Cleaning ${uniqueSuffix()}`);
  const ops = await createAccount("unbilled-ops", "Tunde Bakare");
  await addMembership(owner.orgId, ops.userId, "ops_manager");
  const seed = await seedGoldenUnbilled(owner.orgId, { withJobs: true });
  const jobs = seed.jobs!;

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, ops.email, ops.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto(`/app/clients/${jobs.clientId}/contracts/${jobs.contractId}?tab=jobs`);
  await page.getByRole("link", { name: "Record a completed job" }).click();
  await expect(page).toHaveURL(/\/jobs\/new$/, NAV);

  const form = page.getByRole("form", { name: "Record a completed job" });
  await form.getByLabel("Day done").fill("2026-10-20");
  await form.getByLabel("How many").fill("6");
  await form.getByLabel("Description").fill("Deep clean, floors 1 to 3");
  await form.getByRole("button", { name: "Record job" }).click();

  await expect(page).toHaveURL(/tab=jobs/, NAV);
  await expect(page.getByTestId("recorded-job")).toContainText("Deep clean, floors 1 to 3");
  await expect(page.getByTestId("recorded-job")).toContainText("Billable");

  await page.goto("/app/unbilled?upTo=2026-10-31");
  const hub = page.getByTestId("unbilled-client-Hubspace NG");
  await expect(hub.getByTestId("unbilled-client-total")).toHaveText("₦1,296,000", NAV);
  await expect(hub).toContainText("6 × ₦216,000");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/app/clients/${jobs.clientId}/contracts/${jobs.contractId}?tab=jobs`);
  await expect(page.getByTestId("recorded-job")).toBeVisible(NAV);
  await expectNoHorizontalScroll(page);
});
