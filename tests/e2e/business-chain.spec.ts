/**
 * Slice 11.10, business as one chain: Clients, Ready to bill, Invoices, Money in, each with the
 * number of things waiting in it, and a next button at the end of each screen. Finance drafts the
 * golden October invoices, posts one, and follows the buttons: the counts are the ones each
 * screen shows, a posted invoice says "Not emailed to the client yet." (never sent or paid) with
 * the bank statement line, and the statement button opens Bank statements. A Simple company
 * folds Ready to bill into Invoices. At 1440px and 390px, no sideways scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import { pgClient } from "../rls/helpers/supabase";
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
test.skip(
  !process.env.PII_ENCRYPTION_KEY,
  "Needs PII_ENCRYPTION_KEY set for the app under test (any throwaway 32-byte base64 key)",
);

const NAV = { timeout: 20_000 };

// Client-side navigation keeps the page just left in the DOM, hidden (cacheComponents), with its own
// chain: so every locator for a screen's own element must match the visible one only.
const visible = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("Finance follows the chain from the clients to the bank statement", async ({ page }) => {
  test.setTimeout(240_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("chain-owner", `Chain Facility ${suffix}`);
  const finance = await createAccount("chain-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  const seed = await seedGoldenUnbilled(owner.orgId, {
    forPosting: { ownerId: owner.userId, accountNumber: "0123454410" },
  });
  const db = await pgClient();
  let activeClients: number;
  try {
    const { rows } = await db.query<{ n: string }>(
      "select count(*)::text as n from public.clients where organisation_id = $1 and status = 'active'",
      [owner.orgId],
    );
    activeClients = Number(rows[0]!.n);
  } finally {
    await db.end();
  }

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

  // Clients: four steps, this one current, the clients counted as the heading counts them.
  await page.goto("/app/clients");
  const chain = visible(page, "chain-steps");
  await expect(chain.getByRole("link")).toHaveCount(4, NAV);
  await expect(visible(page, "chain-clients")).toHaveAttribute("aria-current", "step");
  await expect(visible(page, "chain-clients-count")).toContainText(
    `${activeClients} active client`,
  );
  await expect(visible(page, "chain-ready-count")).toContainText("3 invoices ready to draft", NAV);

  // Ready to bill: the step's number is the one on the button.
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await expect(visible(page, "chain-ready")).toHaveAttribute("aria-current", "step", NAV);
  await expect(visible(page, "chain-ready-count")).toContainText("3 invoices ready to draft");
  await page.getByRole("button", { name: "Draft 3 invoices" }).click();
  await page.getByRole("button", { name: "Confirm: draft 3 invoices" }).click();
  await expect(page).toHaveURL(/\/app\/invoices\?drafted=3/, NAV);

  // Invoices: the drafts are the Drafts filter's, nothing is unpaid yet.
  await expect(visible(page, "chain-invoices")).toHaveAttribute("aria-current", "step", NAV);
  await expect(visible(page, "chain-invoices-count")).toContainText("3 drafts", NAV);
  await expect(visible(page, "chain-invoices-count")).not.toContainText("unpaid");
  await expect(visible(page, "chain-ready-count")).toContainText("0 invoices ready to draft");

  // Post Coastline's draft (posted, not emailed): the next steps say exactly that.
  await page
    .getByTestId("invoice-row")
    .filter({ hasText: "Coastline Logistics" })
    .getByRole("link")
    .click();
  const post = page.getByRole("form", { name: "Post invoice" });
  await post.getByRole("button", { name: "Post invoice" }).click();
  await expect(post.getByTestId("invoice-preview")).toContainText("will be issued today", NAV);
  await post.getByRole("button", { name: "Post it" }).click();
  await expect(page.getByTestId("posted-notice")).toContainText("is posted", NAV);
  const next = page.getByTestId("posted-next-steps");
  await expect(next).toBeVisible(NAV);
  await expect(page.getByTestId("next-send-text")).toHaveText("Not emailed to the client yet.");
  await expect(page.getByTestId("next-send")).toHaveText("Send to the client");
  await expect(page.getByTestId("next-statement-text")).toContainText(
    "When the client pays, upload your bank statement",
  );
  await expect(next).not.toContainText(/paid in full|has paid|delivered/i);
  await expectNoHorizontalScroll(page);

  // The statement button opens Bank statements, with the chain on Money in.
  await page.getByTestId("next-statement").click();
  await expect(page).toHaveURL(/\/app\/collections\/statements/, NAV);
  await expect(visible(page, "chain-money_in")).toHaveAttribute("aria-current", "step", NAV);

  // Back on Invoices: two drafts and one unpaid (the posted invoice, nothing paid against it).
  await page.goto("/app/invoices");
  await expect(visible(page, "chain-invoices-count")).toContainText("2 drafts, 1 unpaid", NAV);
  await page.getByRole("link", { name: "Drafts", exact: true }).click();
  await expect(visible(page, "invoice-row")).toHaveCount(2, NAV);

  // Money in: nothing waiting yet; the count is the queue's.
  await page.goto("/app/collections");
  await expect(visible(page, "chain-money_in-count")).toContainText("0 payments to match", NAV);

  // A client's page names its next step.
  await page.goto(`/app/clients/${seed.coastline.clientId}?tab=contracts`);
  await expect(page.getByTestId("client-next-step")).toBeVisible(NAV);

  // A phone: the chain scrolls inside itself, the page does not.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/invoices");
  await expect(visible(page, "chain-steps")).toBeVisible(NAV);
  await expect(visible(page, "chain-invoices-count")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await expect(visible(page, "chain-steps")).toBeVisible(NAV);
  await expectNoHorizontalScroll(page);
});

test("a Simple company folds Ready to bill into Invoices in the chain", async ({ page }) => {
  test.setTimeout(180_000);
  const owner = await createOwner("chain-simple", `Chain Simple ${uniqueSuffix()}`);
  await seedGoldenUnbilled(owner.orgId, {
    forPosting: { ownerId: owner.userId, accountNumber: "0123454410" },
  });
  const db = await pgClient();
  try {
    await db.query("update public.organisations set app_mode = 'simple' where id = $1", [
      owner.orgId,
    ]);
  } finally {
    await db.end();
  }

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/invoices");
  await expect(visible(page, "chain-steps").getByRole("link")).toHaveCount(3, NAV);
  await expect(visible(page, "chain-ready")).toHaveCount(0);
  // The three invoices waiting to be drafted are inside the Invoices step.
  await expect(visible(page, "chain-invoices-count")).toContainText("3 to draft", NAV);
  await expect(page.getByTestId("billing-tabs")).toBeVisible();
  // Ready to bill lights the same step.
  await page.goto("/app/unbilled?upTo=2026-10-31");
  await expect(visible(page, "chain-invoices")).toHaveAttribute("aria-current", "step", NAV);
  await expectNoHorizontalScroll(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/invoices");
  await expect(visible(page, "chain-steps")).toBeVisible(NAV);
  await expectNoHorizontalScroll(page);
});
