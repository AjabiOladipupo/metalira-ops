/**
 * Slice AP.2: the admin portal's overview, customer list and customer page (docs/ADMIN_PORTAL.md
 * "What AP.2 built"). An owner admin with TOTP sees the status tiles, the at-risk list, sign-ups,
 * Lira questions and the revenue section; finds a customer company by name and opens its page,
 * with the owner's contact and counts only. A read-only admin sees no revenue.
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

test("an owner admin sees the overview and a customer's page", async ({ page }) => {
  test.setTimeout(150_000);
  const admin = await createAccount("ap2-admin", "Overview Admin");
  await seedAdmin(admin.userId, "owner");
  const customerName = `AP2 Customer ${uniqueSuffix()}`;
  const customer = await createOwner("ap2-customer", customerName);

  await signInWithNewCode(page, admin.email, admin.password);
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  await expect(page.getByTestId("admin-status-tiles")).toContainText("Trial");
  await expect(page.getByTestId("admin-at-risk")).toBeVisible();
  await expect(page.getByTestId("admin-signups")).toBeVisible();
  await expect(page.getByTestId("admin-lira")).toBeVisible();
  await expect(page.getByTestId("admin-revenue")).toContainText("Monthly recurring revenue");
  await noSidewaysScroll(page);

  await page.getByRole("link", { name: "Customers" }).first().click();
  await expect(page).toHaveURL(/\/admin\/customers$/);
  await page.getByRole("searchbox", { name: "Company name" }).fill(customerName);
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(/q=/);
  await page.getByRole("link", { name: customerName }).click();
  await expect(page.getByRole("heading", { name: customerName, level: 1 })).toBeVisible();
  await expect(page.getByTestId("admin-customer-owners")).toContainText(customer.email);
  await noSidewaysScroll(page);

  await page.goto("/admin/activity");
  await expect(page.getByTestId("admin-activity")).toContainText("Customer page viewed");
});

test("a read-only admin sees no revenue, and the pages fit a phone", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const admin = await createAccount("ap2-readonly", "Read Only Admin");
  await seedAdmin(admin.userId, "read_only");
  await signInWithNewCode(page, admin.email, admin.password);
  await expect(page.getByTestId("admin-status-tiles")).toBeVisible();
  await expect(page.getByTestId("admin-revenue")).toHaveCount(0);
  await noSidewaysScroll(page);
  await page.goto("/admin/customers");
  await expect(page.getByRole("heading", { name: "Customers", level: 1 })).toBeVisible();
  await noSidewaysScroll(page);
});
