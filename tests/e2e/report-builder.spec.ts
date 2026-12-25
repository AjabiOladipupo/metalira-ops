/**
 * Slice 4.4a in the browser: an owner builds a report of people, saves it, downloads it, opens it
 * again from Reports and deletes it. Playwright runs it at 390px and 1440px.
 */
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
import { NEEDS_SUPABASE, createOwner, signInViaUi, supabaseReady } from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };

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

test("builds, saves, downloads and deletes a report", async ({ page }) => {
  const owner = await createOwner("builder", "Builder Co");
  for (const [n, [first, title]] of [
    ["Amina", "Cashier"],
    ["Bola", "Cashier"],
    ["Chidi", "Driver"],
  ].entries()) {
    const { error } = await adminClient()
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `RB-${n + 1}`,
        first_name: first!,
        last_name: "Okafor",
        job_title: title!,
        employment_type: "permanent",
        start_date: "2025-01-06",
        phone: "08030000001",
      });
    expect(error).toBeNull();
  }
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 60_000 });

  await page.goto("/app/reports/build?source=people");
  const form = page.getByRole("form", { name: "Report layout" }).filter({ visible: true });
  await expect(form).toBeVisible(NAV);
  await form.getByRole("button", { name: "Show report" }).click();
  await expect(page.getByTestId("report-count").filter({ visible: true })).toHaveText(
    "3 rows",
    NAV,
  );
  await expectNoHorizontalScroll(page);

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download CSV" }).filter({ visible: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^report-people-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync(await file.path(), "utf8");
  expect(csv).toContain("Amina Okafor");
  expect(csv).not.toContain("8030000001");

  await page.getByLabel("Report name").filter({ visible: true }).fill("Staff list");
  await page.getByRole("button", { name: "Save report" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/saved=/, NAV);
  await expect(page.getByRole("heading", { name: "Staff list", level: 1 })).toBeVisible(NAV);

  await page.goto("/app/reports");
  await page.getByRole("link", { name: /Staff list/ }).click(NAV);
  await expect(page.getByTestId("report-count").filter({ visible: true })).toHaveText(
    "3 rows",
    NAV,
  );
  await expectNoHorizontalScroll(page);

  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Delete report" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/app\/reports\/build$/, NAV);
  await expect(page.getByRole("link", { name: /Staff list/ })).toHaveCount(0);
});
