/**
 * Slice 7.5: an owner logs a direct cost against a client's site, sees it on the Revenue page by
 * site (the site's true margin goes below ₦0) and by client, then opens the site's P&L and the
 * line behind the cost. Works at 1440px and 390px with no sideways scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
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

test("an owner sees a site's cost in its margins and opens the site's P&L", async ({ page }) => {
  const owner = await createOwner("margins-owner", `Clear Margins ${uniqueSuffix()}`);
  const admin = adminClient();
  const client = await admin
    .from("clients")
    .insert({ organisation_id: owner.orgId, name: "Coastline Logistics" })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: client.data!.id,
      name: "Apapa Warehouse 3",
      centre: "SRID=4326;POINT(3.3611 6.4474)",
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/revenue");
  await expect(page.getByRole("heading", { level: 1, name: "Revenue" })).toBeVisible();
  await expect(
    page.getByText("No revenue yet. Margins appear once invoices are posted."),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.goto("/app/costs");
  await page.getByRole("button", { name: "Add the suggested categories" }).click();
  const form = page.getByRole("form", { name: "Log a cost" });
  await expect(form.getByLabel("Category")).toBeVisible({ timeout: 15_000 });
  await form.getByLabel("Category").selectOption({ label: "Site equipment (direct)" });
  await form.getByLabel("Amount (₦)").fill("45,000");
  await form.getByLabel("For").selectOption({ label: "Site" });
  await form.getByLabel("Site", { exact: true }).selectOption({ label: "Apapa Warehouse 3" });
  await form.getByLabel("What it was").fill("Pressure washer hire");
  await form.getByRole("button", { name: "Log the cost" }).click();
  await expect(form.getByTestId("cost-logged")).toBeVisible({ timeout: 15_000 });

  await page.goto("/app/revenue");
  const table = page.getByRole("region", { name: "Margins by site table" });
  await expect(table).toContainText("Apapa Warehouse 3", { timeout: 15_000 });
  await expect(table).toContainText("₦45,000.00");
  await expect(table).toContainText("-₦45,000.00");
  await expect(page.getByRole("region", { name: "Margins by month table" })).toContainText(
    "-₦45,000.00",
  );
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "By client" }).click();
  await expect(page.getByRole("region", { name: "Margins by client table" })).toContainText(
    "Coastline Logistics",
  );
  await page.getByRole("link", { name: "By site" }).click();
  await page
    .getByRole("region", { name: "Margins by site table" })
    .getByRole("link", { name: "Apapa Warehouse 3" })
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Apapa Warehouse 3 P&L" }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: /^P&L/ })).toContainText("-₦45,000.00");
  await expect(page.getByRole("link", { name: "Pressure washer hire" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "Apapa Warehouse 3 P&L" }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.goto("/app/revenue");
  await expect(page.getByRole("region", { name: "Margins by site table" })).toContainText(
    "Apapa Warehouse 3",
  );
  await expectNoHorizontalScroll(page);
});
