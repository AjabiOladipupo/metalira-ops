/**
 * Slice 11.15: the admin portal's first-days measures. An admin sees the funnel on the overview
 * (companies by sign-up month and the share that reached each first step within 7, 14 and 30 days)
 * and, on a customer's page, the days from sign-up to each first step. Dates and counts only.
 */
import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createAccount,
  createOwner,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";
import { totpCode } from "./helpers/totp";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function seedAdmin(userId: string, role: string): Promise<void> {
  const db = await pgClient();
  try {
    await db.query("insert into private.platform_admins (user_id, role) values ($1, $2)", [
      userId,
      role,
    ]);
  } finally {
    await db.end();
  }
}

/** Signs in and sets up the authenticator, ending on the overview at aal2. */
async function signInWithNewCode(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/admin/sign-in");
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/admin\/mfa\/enroll$/, { timeout: 15_000 });
  const secret = (await page.getByTestId("totp-secret").textContent())!.trim();
  await page.getByRole("textbox", { name: "Code" }).fill(totpCode(secret));
  await page.getByRole("button", { name: "Turn on and continue" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
}

async function noSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("the overview shows the funnel and a customer's page shows its first steps", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const admin = await createAccount("act-admin", "Activation Admin");
  await seedAdmin(admin.userId, "read_only");
  const customerName = `Activation Customer ${uniqueSuffix()}`;
  await createOwner("act-customer", customerName);

  await signInWithNewCode(page, admin.email, admin.password);
  const funnel = page.getByTestId("admin-activation");
  await expect(funnel.getByRole("heading", { name: "First days", level: 2 })).toBeVisible();
  await expect(
    funnel.getByRole("region", {
      name: "Companies that reached each first step at any time table",
    }),
  ).toBeVisible();
  await expect(funnel.getByRole("region", { name: "Reached within 7 days table" })).toBeVisible();
  await expect(funnel.getByRole("region", { name: "Reached within 30 days table" })).toBeVisible();
  await expect(funnel.getByRole("columnheader", { name: "Clock-in" }).first()).toBeVisible();
  await expect(funnel.getByRole("cell", { name: "All months" }).first()).toBeVisible();

  await page.goto(`/admin/customers?q=${encodeURIComponent(customerName)}`);
  await page.getByRole("link", { name: customerName }).click();
  await expect(page.getByRole("heading", { name: customerName, level: 1 })).toBeVisible();
  const block = page.getByTestId("admin-customer-activation");
  await expect(block.getByRole("heading", { name: "First days", level: 2 })).toBeVisible();
  await expect(block).toContainText("first steps done");
  await expect(block.getByRole("row", { name: /First roster published/ })).toContainText("Not yet");
  await expect(block.getByRole("row", { name: /First payroll released/ })).toContainText("Not yet");
  await expect(block.getByRole("row", { name: /First invoice posted/ })).toContainText("Not yet");
});

test("the blocks fit a phone", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const admin = await createAccount("act-phone", "Activation Phone Admin");
  await seedAdmin(admin.userId, "read_only");
  const customerName = `Activation Phone Customer ${uniqueSuffix()}`;
  await createOwner("act-phone-customer", customerName);

  await signInWithNewCode(page, admin.email, admin.password);
  await expect(page.getByTestId("admin-activation")).toBeVisible();
  await noSidewaysScroll(page);

  await page.goto(`/admin/customers?q=${encodeURIComponent(customerName)}`);
  await page.getByRole("link", { name: customerName }).click();
  await expect(page.getByTestId("admin-customer-activation")).toBeVisible();
  await noSidewaysScroll(page);
});
