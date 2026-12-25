/**
 * Slice 4.3a in the browser: an owner saves a group, sees who is in it on the People list, and deletes it.
 * Playwright runs it at 390px and 1440px.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
import { NEEDS_SUPABASE, createOwner, signInViaUi, supabaseReady } from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };

// Polled: the styles may still be arriving.
async function expectNoHorizontalScroll(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      NAV,
    )
    .toBeLessThanOrEqual(0);
}

test("saves a group, lists who is in it and deletes it", async ({ page }) => {
  const owner = await createOwner("groups", "Groups Co");
  for (const [n, [first, title]] of [
    ["Amina", "Cashier"],
    ["Bola", "Cashier"],
    ["Chidi", "Driver"],
  ].entries()) {
    const { error } = await adminClient()
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `GR-${n + 1}`,
        first_name: first!,
        last_name: "Okafor",
        job_title: title!,
        employment_type: "permanent",
        start_date: "2025-01-06",
      });
    expect(error).toBeNull();
  }
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 60_000 });

  await page.goto("/app/people/groups");
  await page.getByRole("link", { name: "Make a group" }).click(NAV);
  await page.getByLabel("Group name").fill("All cashiers");
  await page.getByRole("checkbox", { name: "Cashier", exact: true }).check();
  await page.getByRole("button", { name: "Save group" }).click();
  const card = page.getByTestId("people-group").filter({ visible: true });
  await expect(card).toContainText("Job title: Cashier", NAV);
  await expectNoHorizontalScroll(page);

  await card.getByRole("link", { name: /^2 / }).click();
  await expect(page.getByText("Amina Okafor").filter({ visible: true }).first()).toBeVisible(NAV);
  await expect(page.getByText("Chidi Okafor").filter({ visible: true })).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  await page.goto("/app/people/groups");
  await page.getByRole("button", { name: "Delete All cashiers" }).click(NAV);
  await page.getByRole("button", { name: "Delete group" }).click();
  await expect(page.getByRole("link", { name: "Make a group" })).toBeVisible(NAV);
});
