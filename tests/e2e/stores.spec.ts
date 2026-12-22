/**
 * Slice 7.2: an owner adds a store at the head office and the suggested items, records a bulk
 * purchase, issues part of it to a client's site, and sees what is left on hand and its value at
 * weighted-average cost. Works at 1440px and 390px.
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

test("an owner buys stock, issues it to a site and sees on hand and value", async ({ page }) => {
  const owner = await createOwner("stores-owner", `Tidy Stores ${uniqueSuffix()}`);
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
  await admin.from("organisations").update({ industry: "cleaning" }).eq("id", owner.orgId);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/stores");
  await expect(page.getByRole("heading", { level: 1, name: "Stores" })).toBeVisible();
  await expect(page.getByText("No stores yet. Add the first one in Set up.")).toBeVisible();
  await page.getByRole("link", { name: "Add a store" }).click();
  await expect(page).toHaveURL(/tab=setup/);

  await page.getByRole("button", { name: "Add the suggested items" }).click();
  // The page re-renders with the items, so the empty state (and its button) goes away.
  await expect(
    page.getByText("No items yet. Add the suggested ones, or your own below."),
  ).toBeHidden({ timeout: 15_000 });

  const addStore = page.getByRole("form", { name: "Add a store" });
  await addStore.getByLabel("Store name").fill("Main store");
  await addStore.getByLabel("Site or office").selectOption({ index: 1 });
  await addStore.getByRole("button", { name: "Add store" }).click();
  await expect(addStore.getByRole("status")).toHaveText("Saved", { timeout: 15_000 });
  await page.getByTestId("page-tabs").getByRole("link", { name: "Stock" }).click();

  const form = page.getByRole("form", { name: "Record a movement" });
  await expect(form.getByLabel("What happened")).toBeVisible();
  await form.getByLabel("Item").selectOption({ label: "Bleach (L)" });
  await form.getByLabel("Quantity").fill("30");
  await form.getByLabel("What was paid (₦)").fill("45,000.01");
  await form.getByRole("button", { name: "Record" }).click();
  await expect(form.getByTestId("movement-recorded")).toBeVisible({ timeout: 15_000 });

  await form.getByLabel("What happened").selectOption("issue");
  await form.getByLabel("Item").selectOption({ label: "Bleach (L)" });
  await form.getByLabel("Quantity").fill("7");
  await form.getByLabel("Site").selectOption({ label: "Apapa Warehouse 3" });
  await form.getByRole("button", { name: "Record" }).click();
  await expect(form.getByTestId("movement-recorded")).toBeVisible({ timeout: 15_000 });

  await page.reload();
  const row = page.getByTestId("stock-row").filter({ hasText: "Bleach" });
  await expect(row.getByTestId("stock-qty")).toHaveText("23 L");
  // ₦45,000.01 less 7 of 30 at the average (₦10,500.00).
  await expect(row.getByTestId("stock-value")).toHaveText("₦34,500.01");
  await expect(
    page.getByTestId("stock-movement").filter({ hasText: "Issue to a site: Bleach" }),
  ).toContainText("Apapa Warehouse 3");
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(page.getByTestId("stock-on-hand")).toBeVisible();
  await expectNoHorizontalScroll(page);
});
