/**
 * Slice 7.5: an owner logs a direct cost against a client's site, sees it on the Money overview
 * (slice 13.4) in the sentence, the cards, the charts and the table by site and by client, filters
 * to the site and back, then opens the full breakdown, the site's P&L and the line behind the cost. Works at 1440px and 390px with no sideways scroll.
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
  await expect(page.getByRole("heading", { level: 1, name: "Money overview" })).toBeVisible();
  await expect(
    page.getByText(
      "No figures yet. They appear once you bill a client, release pay or log a cost.",
    ),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.goto("/app/costs");
  await page.getByRole("button", { name: "Add the suggested categories" }).click();
  // Slice 13.12: the form has a tab of its own.
  await expect(page.getByTestId("filter-bar")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("page-tabs").getByRole("link", { name: "Log a cost" }).click();
  const form = page.getByRole("form", { name: "Log a cost" });
  await expect(form.getByLabel("Category")).toBeVisible({ timeout: 15_000 });
  await form.getByLabel("Category").selectOption({ label: "Site equipment (direct)" });
  await form.getByLabel("Amount (₦)").fill("45,000");
  await form.getByLabel("For").selectOption({ label: "Site" });
  await form.getByLabel("Site", { exact: true }).selectOption({ label: "Apapa Warehouse 3" });
  await form.getByLabel("What it was").fill("Pressure washer hire");
  await form.getByRole("button", { name: "Log the cost" }).click();
  await expect(form.getByTestId("cost-logged")).toBeVisible({ timeout: 15_000 });

  // The answer first: the site losing money is named, and the cards are one sum.
  await page.goto("/app/revenue");
  await expect(
    page.getByText(/Estimate: you lost ₦45,000 in .+ isn't over\. 1 site is losing money so far/),
  ).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("card-left-over")).toContainText("-₦45,000.00");
  await expect(page.getByTestId("card-billed")).toContainText("₦0.00");
  // No wages are worked out in a month that isn't over: said, never ₦0.00.
  await expect(page.getByTestId("card-wages")).toContainText("Wages so far");
  await expect(page.getByTestId("card-wages")).toContainText("None yet");
  await expect(page.getByTestId("card-other-costs")).toContainText("₦45,000.00");
  await expect(page.getByTestId("chart-by-group")).toContainText("▼ Losing ₦45,000");
  const month = page.getByTestId("chart-by-month").getByRole("listitem").last();
  await month.focus();
  await expect(month).toHaveAccessibleName(/: -₦45,000\.00, estimate$/);
  const money = page.getByRole("region", { name: "Money by site table" });
  await expect(money.getByRole("row").filter({ hasText: "Apapa Warehouse 3" })).toContainText(
    "-₦45,000.00",
  );
  await expectNoHorizontalScroll(page);

  // The filter bar: the state is in the address, and Clear filters undoes it.
  await page.getByRole("button", { name: "Site: All sites" }).click();
  await page.getByRole("menuitem", { name: "Apapa Warehouse 3" }).click();
  await expect(page).toHaveURL(/[?&]site=/);
  await expect(page.getByText(/you lost ₦45,000 at Apapa Warehouse 3 in/)).toBeVisible();
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/[?&]site=/);

  // Slice 7.5's tables, closed until asked for.
  const table = page.getByRole("region", { name: "Margins by site table" });
  await expect(table).toBeHidden();
  await page.getByText("Show full breakdown").click();
  await expect(table).toContainText("Apapa Warehouse 3");
  await expect(table).toContainText("-₦45,000.00");
  await expect(page.getByRole("region", { name: "Margins by month table" })).toContainText(
    "-₦45,000.00",
  );
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "Group: By site" }).click();
  await page.getByRole("menuitem", { name: "By client" }).click();
  await expect(page.getByRole("region", { name: "Money by client table" })).toContainText(
    "Coastline Logistics",
  );
  await page.getByRole("button", { name: "Group: By client" }).click();
  await page.getByRole("menuitem", { name: "By site" }).click();
  await page
    .getByRole("region", { name: "Money by site table" })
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
  // On a phone: the table is a list, the month and site stay in view and the rest is in "Filters".
  const list = page.getByRole("list", { name: "Money by site" });
  await expect(list.getByRole("listitem").filter({ hasText: "Apapa Warehouse 3" })).toContainText(
    "-₦45,000.00",
  );
  await expect(page.getByRole("region", { name: "Money by site table" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Site: All sites" })).toBeVisible();
  const client390 = page.getByRole("button", { name: "Client: All clients" });
  await expect(client390).toBeHidden();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(client390).toBeVisible();
  await expect(page.getByRole("link", { name: "Previous month" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByText("Show full breakdown").click();
  await expect(page.getByRole("region", { name: "Margins by site table" })).toBeVisible();
  await expectNoHorizontalScroll(page);
});
