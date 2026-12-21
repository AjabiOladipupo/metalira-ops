/**
 * Slice 11.4: Help for managers. The user menu has Help; /app/help lists the pages grouped,
 * search by title narrows them, a page shows its steps, a screen with a page shows "Help" in its
 * header (and Home, with none, doesn't), and it all fits at 390px and 1440px.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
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

test("a manager finds a help page by search and from a screen's Help link", async ({ page }) => {
  const owner = await createOwner("help-owner", `Kola Guarding ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  // Home has no help page, so no Help link in its header.
  await page.goto("/app");
  await expect(page.getByTestId("page-help-link")).toHaveCount(0);

  await page.goto("/app/help");
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  await expect(page.getByTestId("help-group").first()).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByLabel("Search help by title").fill("payroll");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=payroll/);
  await page.getByRole("link", { name: /Run payroll for the first time/ }).click();
  await expect(page.getByTestId("help-article")).toContainText("Prepare");
  await expect(page.getByTestId("help-article")).toContainText("second person", {
    ignoreCase: true,
  });

  // Payroll has a page, so its header shows Help and it opens that page.
  await page.goto("/app/payroll");
  await page.getByTestId("page-help-link").click();
  await expect(page).toHaveURL(/\/app\/help\/first-payroll-run$/);

  // The user menu has Help too.
  await page.goto("/app");
  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(page.getByTestId("user-menu-help")).toBeVisible();
});

test("help works at 390px and an unknown page is not found", async ({ page }) => {
  const owner = await createOwner("help-mobile", `Kola Cleaning ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/help?industry=cleaning&role=finance");
  await expect(page.getByTestId("help-count")).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.goto("/app/help/lira");
  await expect(page.getByRole("heading", { level: 1, name: "Lira, your assistant" })).toBeVisible();
  await expect(page.getByTestId("help-article")).toContainText("Confirm");
  await expectNoHorizontalScroll(page);

  // An unknown page shows the not-found screen. The page reads its slug inside a Suspense boundary
  // (Cache Components), so the status line may already be sent: check what the person sees.
  await page.goto("/app/help/no-such-page");
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  await expect(page.getByTestId("help-article")).toHaveCount(0);
});
