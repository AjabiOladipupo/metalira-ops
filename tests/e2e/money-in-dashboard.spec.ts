/**
 * Slice 13.11: the dashboard on Invoices and Money in, at 390px and 1440px. Three invoices issued
 * 60 days ago: the cards, the charts and the list agree; the filters narrow and never hide a
 * credit; the old links and buttons still work; an ops manager reads "Not shown" for payments.
 */
import { expect, test, type Page } from "@playwright/test";

import { seedPostedGoldenInvoices } from "../rls/helpers/payments";
import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import { addDays, lagosToday } from "../../src/lib/dates";
import { monthLabel } from "../../src/lib/revenue/costs";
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

/** Chooses from a filter, which sits behind the bar's "Filters" on a phone when it is the third. */
async function choose(page: Page, filter: string, option: string) {
  await seen(page, `filter-${filter}`).click();
  await page.getByRole("menuitem", { name: option, exact: true }).click();
}

test("Invoices and Money in show the same money, narrow by month and client, and hide nothing", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const owner = await createOwner("mid-owner", `Adebayo Facility ${uniqueSuffix()}`);
  const ops = await createAccount("mid-ops", "Tunde Bello");
  await addMembership(owner.orgId, ops.userId, "ops_manager");
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });
  const issued = addDays(lagosToday(), -60);
  await seedPostedGoldenInvoices(owner.orgId, seed, owner.userId, issued);

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/invoices");
  await expect(seen(page, "card-owed")).toContainText("₦1,517,362.50", NAV);
  await expect(seen(page, "card-overdue")).toContainText("₦1,517,362.50");
  await expect(seen(page, "card-received")).toContainText("₦0.00");
  await expect(seen(page, "card-to-bill")).toContainText("before VAT");
  await expect(seen(page, "chart-age").getByText("1–30 days late").first()).toBeVisible();
  await expect(seen(page, "invoice-list-sum")).toContainText(
    "3 invoices · ₦1,517,362.50 outstanding",
  );
  await expectNoHorizontalScroll(page);

  // The month is the issue date for what is owed, and leaves Not yet billed alone.
  const label = monthLabel(`${issued.slice(0, 7)}-01`);
  await choose(page, "month", label);
  await expect(page).toHaveURL(new RegExp(`month=${issued.slice(0, 7)}`), NAV);
  await expect(seen(page, "card-owed")).toContainText(`3 invoices, issued in ${label}`, NAV);
  await expect(seen(page, "card-to-bill")).toContainText("The month doesn't change this");
  await choose(page, "client", "Marina Towers");
  await expect(seen(page, "card-owed")).toContainText("₦449,350.00", NAV);
  await expect(seen(page, "invoice-row")).toHaveCount(1, NAV);

  // The buttons above the list keep the month and client; an old link still works.
  await page
    .getByRole("navigation", { name: "Filter", exact: true })
    .filter({ visible: true })
    .getByRole("link", { name: "Drafts", exact: true })
    .click();
  await expect(page).toHaveURL(/filter=draft/, NAV);
  await expect(page).toHaveURL(/client=/);
  await page.goto("/app/invoices?filter=overdue");
  await expect(seen(page, "invoice-row")).toHaveCount(3, NAV);

  // Money in: the same figures, its tabs, and the ages in full.
  await page.goto(`/app/collections?client=${seed.marina.clientId}`);
  await expect(seen(page, "card-owed")).toContainText("₦449,350.00", NAV);
  await seen(page, "every-age").locator("summary").click();
  await expect(seen(page, "tile-outstanding")).toContainText("₦449,350.00 · 1 invoice");
  await expect(seen(page, "tabs-narrowed")).toContainText("Every credit waiting for you is listed");
  await seen(page, "tab-matched").click();
  await expect(page).toHaveURL(/tab=matched/, NAV);
  await expect(page).toHaveURL(/client=/);
  await expect(seen(page, "tabs-narrowed")).toContainText("Payments from Marina Towers");
  await expectNoHorizontalScroll(page);

  // An ops manager reads invoices but no payments: Not shown, never ₦0.
  await page.context().clearCookies();
  await signInViaUi(page, ops.email, ops.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await page.goto("/app/invoices");
  await expect(seen(page, "card-received")).toContainText("Not shown", NAV);
  await expect(seen(page, "chart-received")).toContainText("your role doesn't see payments");
  await expect(seen(page, "card-owed")).toContainText("₦1,517,362.50");
});
