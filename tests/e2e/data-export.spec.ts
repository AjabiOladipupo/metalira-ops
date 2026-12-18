/**
 * Slice 9.2: Settings > Data and export, at 390px and 1440px.
 * - An owner downloads the company's export (a ZIP built on click), sees the closure warning
 *   with its deletion date, and no horizontal scroll. A link changed by hand is refused.
 * - HR opens the page for the data requests only: no company export, no closing.
 */
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { addMonthsIso } from "../../src/lib/data-export";
import { formatDate, lagosToday } from "../../src/lib/dates";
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

const NAV = { timeout: 15_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("data and export", () => {
  test("an owner downloads the company's export", async ({ page }, testInfo) => {
    const owner = await createOwner(`export-${testInfo.project.name}`, `Export ${uniqueSuffix()}`);
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, NAV);

    await page.goto("/app/settings/data");
    await expect(page.getByRole("heading", { name: "Data and export", level: 1 })).toBeVisible(NAV);
    const section = page.getByTestId("company-export");
    await expect(section).toContainText("stay encrypted");
    // DR.1: 12 months (owner, 18 Dec 2026).
    await expect(page.getByTestId("close-account-warning")).toContainText(
      formatDate(addMonthsIso(lagosToday(), 12)),
    );
    await expect(page.getByTestId("close-account-warning")).toContainText("12 months from today");
    await expectNoHorizontalScroll(page);

    const download = page.waitForEvent("download");
    await section.getByTestId("export-without-files").click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/-data-export-\d{4}-\d{2}-\d{2}\.zip$/);
    const bytes = readFileSync((await file.path())!);
    expect(bytes.subarray(0, 2).toString("latin1")).toBe("PK");
    expect(bytes.includes(Buffer.from("README.txt"))).toBe(true);

    // A link edited by hand (with files instead of without) is refused before anything is read.
    const href = await section.getByTestId("export-without-files").getAttribute("href");
    const res = await page.request.get(href!.replace("files=0", "files=1"));
    expect(res.status()).toBe(403);
  });

  test("HR sees the data requests, not the company export or closing", async ({
    page,
  }, testInfo) => {
    const owner = await createOwner(
      `export-hr-o-${testInfo.project.name}`,
      `Export ${uniqueSuffix()}`,
    );
    const hr = await createAccount(`export-hr-${testInfo.project.name}`, "Ngozi Hr");
    await addMembership(owner.orgId, hr.userId, "hr");
    await signInViaUi(page, hr.email, hr.password);
    await expect(page).toHaveURL(/\/app/, NAV);
    await page.goto("/app/settings/data");
    await expect(page.getByTestId("data-requests")).toContainText("No one is waiting", NAV);
    await expect(page.getByTestId("company-export")).toHaveCount(0);
    await expect(page.getByTestId("close-account")).toContainText("Only an owner");
    await expectNoHorizontalScroll(page);
  });
});
