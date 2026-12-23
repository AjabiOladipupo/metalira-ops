/**
 * Slice 13.8 in the browser, at 390px and 1440px: Finance marks an invoice as paid by hand (what the
 * client will owe and that reminders stop are said first), it reads so everywhere and is not in
 * Received; the bank credit for the same money asks first and is linked, so it counts once. Cash is
 * checked by someone else. A bank credit of another amount replaces the entry.
 * SHOTS=<folder> also saves pictures.
 */
import { expect, test, type Page } from "@playwright/test";

import { seedPostedGoldenInvoices } from "../rls/helpers/payments";
import { statementCsv } from "../rls/helpers/payout-matches";
import { recordImport } from "../rls/helpers/statements";
import { adminClient, pgClient } from "../rls/helpers/supabase";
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
const seen = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });

async function expectNoHorizontalScroll(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
}

async function shot(page: Page, name: string) {
  await expectNoHorizontalScroll(page);
  const folder = process.env.SHOTS;
  if (!folder) return;
  const width = page.viewportSize()!.width;
  await page.screenshot({ path: `${folder}/${width}-${name}.png`, fullPage: true });
}

async function bankCredit(orgId: string, ownerId: string, narration: string, kobo: bigint) {
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.organisation_bank_accounts
       where organisation_id = $1 and status = 'active' limit 1`,
      [orgId],
    );
    const made = await recordImport(
      adminClient(),
      orgId,
      rows[0]!.id,
      ownerId,
      statementCsv([{ narration, creditKobo: kobo }]),
    );
    if (made.error) throw new Error(made.error.message);
  } finally {
    await db.end();
  }
}

test("an invoice marked as paid by hand is counted once, and the bank has the last word", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const owner = await createOwner("pbh-owner", `Adebayo Facility ${uniqueSuffix()}`);
  const finance = await createAccount("pbh-fin", "Kemi Adeyemi");
  await addMembership(owner.orgId, finance.userId, "finance");
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });
  const inv = await seedPostedGoldenInvoices(owner.orgId, seed, owner.userId);

  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

  // Marina owes ₦449,350 and is expected to keep ₦8,360 WHT.
  await page.goto(`/app/invoices/${inv[413]}`);
  await seen(page, "mark-paid").locator("summary").first().click();
  const form = page.getByRole("form", { name: "Mark INV-0413 as paid" });
  const amount = form.getByLabel("Amount received (₦)");
  await expect(amount).toHaveValue("440990.00", NAV);
  await form.getByLabel("How the client paid").selectOption("transfer");
  // A refusal keeps what was typed.
  await amount.fill("900,000");
  await form.getByRole("button", { name: "See what changes" }).click();
  await expect(form.getByText("That is more than INV-0413 still owes.")).toBeVisible(NAV);
  await expect(amount).toHaveValue("900,000");
  await expect(form.getByLabel("How the client paid")).toHaveValue("transfer");
  await amount.fill("440,990");
  await form.getByRole("button", { name: "See what changes" }).click();
  await expect(form.getByText("Paid · ₦0.00 due", { exact: false })).toBeVisible(NAV);
  await expect(form.getByText("Stop", { exact: true })).toBeVisible();
  await expect(form.getByText("Made when your bank statement shows the money")).toBeVisible();
  await shot(page, "1-mark-as-paid");
  await form.getByRole("button", { name: "Mark as paid" }).click();
  await expect(seen(page, "by-hand")).toHaveText(
    "Paid, entered by hand, not yet seen on a statement.",
    NAV,
  );
  await shot(page, "2-invoice-paid-by-hand");

  // Part of Coastline's in cash.
  await page.goto(`/app/invoices/${inv[412]}`);
  await seen(page, "mark-paid").locator("summary").first().click();
  const cash = page.getByRole("form", { name: "Mark INV-0412 as paid" });
  await cash.getByLabel("How the client paid").selectOption("cash");
  await cash.getByLabel("Amount received (₦)").fill("200,000");
  await cash.getByLabel("WHT the client deducted (₦)").fill("");
  await cash.getByRole("button", { name: "See what changes" }).click();
  await expect(cash.getByText("Go on for the ₦442,312.50 still owed")).toBeVisible(NAV);
  await cash.getByRole("button", { name: "Mark as paid" }).click();
  await expect(seen(page, "by-hand")).toContainText("₦200,000.00 in cash, entered by hand", NAV);

  // Not in Received; its own card and tab.
  await page.goto("/app/collections?tab=hand");
  await expect(seen(page, "card-received")).toContainText("₦0.00", NAV);
  await expect(seen(page, "card-by-hand")).toContainText("₦640,990.00");
  await expect(seen(page, "hand-entry")).toHaveCount(2);
  await shot(page, "3-entered-by-hand");
  await page.goto("/app/invoices");
  await expect(seen(page, "invoice-by-hand").first()).toBeVisible(NAV);
  await shot(page, "4-invoices");

  // The bank shows the transfer: it asks first, offers no ordinary match, and counts once.
  await bankCredit(owner.orgId, owner.userId, "MARINA TOWERS OCT", 44_099_000n);
  await page.goto("/app/collections?tab=unmatched");
  await expect(seen(page, "same-money")).toContainText("Marina Towers", NAV);
  await expect(seen(page, "unmatched-credit").getByText("Keep as credit")).toHaveCount(0);
  await shot(page, "5-same-payment");
  const link = page.getByRole("form", { name: "It's the same payment" });
  await link.getByRole("button", { name: "It's the same payment" }).click();
  await expect(link.getByText("It is counted once.", { exact: false })).toBeVisible(NAV);
  await shot(page, "6-link");
  await link.getByRole("button", { name: "Yes, link them" }).click();
  await expect(seen(page, "tab-unmatched")).toContainText("0", NAV);
  await page.goto("/app/collections?tab=matched");
  await expect(seen(page, "linked-by-hand")).toContainText("It is counted once.", NAV);
  await expect(seen(page, "card-received")).toContainText("₦440,990.00");
  await expect(seen(page, "card-by-hand")).toContainText("₦200,000.00");
  await shot(page, "7-linked");
  await page.goto(`/app/invoices/${inv[413]}`);
  await expect(seen(page, "invoice-paid")).toHaveText("₦440,990.00", NAV);
  await expect(seen(page, "by-hand")).toHaveCount(0);

  // The owner checks the cash Finance entered, from Home.
  await page.context().clearCookies();
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await expect(seen(page, "today-hand_payments")).toContainText("1 payment entered by hand", NAV);
  await shot(page, "8-home");
  await seen(page, "today-hand_payments").getByRole("link").click();
  await expect(page).toHaveURL(/tab=hand/, NAV);
  await expect(seen(page, "look-why")).toContainText("Someone else checks it", NAV);
  await page.getByRole("button", { name: "Cash checked" }).click();
  await page.getByRole("button", { name: "Yes, the company has it" }).click();
  await expect(seen(page, "look-why")).toHaveCount(0, NAV);

  // The cash was banked short: the bank's figure wins.
  await bankCredit(owner.orgId, owner.userId, "CASH LODGEMENT INV 0412", 18_000_000n);
  await page.goto("/app/collections?tab=unmatched");
  const maybe = seen(page, "maybe-hand");
  await expect(maybe).toBeVisible(NAV);
  const replace = page.getByRole("form", { name: "Use the bank's figures instead" });
  if (!(await replace.isVisible())) {
    const yes = maybe.getByText("Yes: use the bank's figures instead");
    if (!(await yes.isVisible())) {
      await maybe.getByText("Is this a payment you entered by hand?").click();
    }
    await yes.click();
  }
  await expect(replace.getByLabel("Amount (₦)")).toHaveValue("180000.00");
  await replace.getByRole("button", { name: "See what changes" }).click();
  await expect(replace.getByText("₦462,312.50 due")).toBeVisible(NAV);
  await shot(page, "9-bank-figures");
  await replace.getByRole("button", { name: "Use the bank's figures" }).click();
  await expect(seen(page, "tab-unmatched")).toContainText("0", NAV);
  await page.goto("/app/collections?tab=hand");
  await seen(page, "hand-reversed").locator("summary").click();
  await expect(seen(page, "hand-reversed")).toContainText("The bank shows a different amount");
  await shot(page, "10-reversed");
});
