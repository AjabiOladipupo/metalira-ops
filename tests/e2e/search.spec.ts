/**
 * Search in the browser (slice 4.1a): type in the top bar, press Enter, open a result, at 390px
 * and 1440px. Who finds what is tests/rls/search.test.ts.
 */
import { expect, test, type Page } from "@playwright/test";

import { seedPostedGoldenInvoices } from "../rls/helpers/payments";
import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };

const box = (page: Page) =>
  page.getByRole("searchbox", { name: "Search" }).filter({ visible: true });

async function search(page: Page, text: string) {
  await box(page).fill(text);
  await box(page).press("Enter");
}

test("finds an invoice and a client from the top bar and opens them", async ({ page }) => {
  const owner = await createOwner("search", `Search Co ${uniqueSuffix()}`);
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });
  await seedPostedGoldenInvoices(owner.orgId, seed, owner.userId);
  await signInViaUi(page, owner.email, owner.password);
  await expect(box(page)).toBeVisible({ timeout: 80_000 });

  await search(page, "INV-0412");
  const invoices = page.getByTestId("search-invoices").filter({ visible: true });
  await expect(invoices.getByRole("link", { name: /INV-0412/ })).toBeVisible(NAV);
  await expect(box(page)).toHaveValue("INV-0412");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await search(page, "coastline");
  const clients = page.getByTestId("search-clients").filter({ visible: true });
  await clients.getByRole("link").first().click(NAV);
  await expect(page).toHaveURL(/\/app\/clients\/[0-9a-f-]{36}$/, NAV);
  await expect(page.getByRole("heading", { level: 1, name: /Coastline/ })).toBeVisible(NAV);

  await search(page, "nobody at all");
  await expect(page.getByText('Nothing found for "nobody at all".')).toBeVisible(NAV);
});
