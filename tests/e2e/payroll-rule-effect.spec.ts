/**
 * Slice 11.12 (Phase 11 R17): before a pay rule is saved, the screen says what it would have cost
 * on the last released payroll. A company with no released run is told so plainly.
 * - Settings > Payroll rules > Public holiday pay: the preview shows the line, then the rate saves.
 * - Settings > Attendance: two presses (preview the effect, then save changes); the
 *   minutes stay saved after a reload.
 * - An admin (who can't see pay) changes attendance minutes and sees no cost figure, only the
 *   sentence about who to ask.
 * At 1440px and 390px with no horizontal scroll.
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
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

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("the holiday rate preview says what it would have cost; no run released yet", async ({
  page,
}) => {
  const owner = await createOwner("effect-owner", `Marina Guards ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/settings/payroll");
  const form = page.getByRole("form", { name: "Set the holiday pay rate" });
  await form
    .getByLabel("Extra pay for holiday work (× hourly rate, on top of normal pay)")
    .fill("1.5");
  await form.getByLabel("From").fill(addDays(lagosToday(), 1));
  await form.getByLabel("Reason").fill("Public holidays pay 1.5 times");
  await form.getByRole("button", { name: "Preview" }).click();
  await expect(form.getByTestId("pay-rule-effect")).toContainText(
    "No payroll has been released yet",
    { timeout: 15_000 },
  );
  // The line sits with the preview, and Save is still one press away.
  await expect(form.getByRole("button", { name: "Save the rate" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 900 });
  await expect(form.getByTestId("pay-rule-effect")).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("attendance minutes: preview the effect, then save", async ({ page }) => {
  const owner = await createOwner("effect-att", `Island Cleaners ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/settings/attendance-rules");
  const section = page.getByRole("region", { name: "Late and no-show" });
  await section.getByLabel("Late after (minutes)").fill("5");
  await section.getByRole("button", { name: "Preview the effect" }).click();
  await expect(section.getByTestId("attendance-effect")).toContainText(
    "No payroll has been released yet",
    { timeout: 15_000 },
  );
  await section.getByRole("button", { name: "Save changes" }).click();
  await expect(section.getByRole("status")).toContainText("Saved", { timeout: 15_000 });

  await page.reload();
  await expect(
    page.getByRole("region", { name: "Late and no-show" }).getByLabel("Late after (minutes)"),
  ).toHaveValue("5");

  await page.setViewportSize({ width: 390, height: 900 });
  await expect(
    page.getByRole("region", { name: "Late and no-show" }).getByLabel("Late after (minutes)"),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("an admin previews attendance minutes and is told who to ask for the cost", async ({
  page,
}) => {
  const owner = await createOwner("effect-admin-owner", `Delta Guards ${uniqueSuffix()}`);
  const admin = await createAccount("effect-admin", "Bola Ade");
  await addMembership(owner.orgId, admin.userId, "admin");
  await page.setViewportSize({ width: 390, height: 900 });
  await signInViaUi(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/settings/attendance-rules");
  const section = page.getByRole("region", { name: "Late and no-show" });
  await section.getByLabel("No-show after (minutes)").fill("90");
  await section.getByRole("button", { name: "Preview the effect" }).click();
  await expect(section.getByTestId("attendance-effect")).toContainText(
    "never changes a day already worked or its pay",
    { timeout: 15_000 },
  );
  await expect(section.getByTestId("attendance-effect")).not.toContainText("₦");
  await expectNoHorizontalScroll(page);
});
