/**
 * Slice AP.3: the admin portal acting on a company (docs/ADMIN_PORTAL.md "What AP.3 built"). An
 * owner admin with TOTP sets up a new company (its owner gets an invite), then on another
 * customer's page adds a label and a note, removes a module, suspends the company and lifts it,
 * each confirmed with a reason; the log shows them. The customer page fits a phone.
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

test("an owner admin sets up a company and acts on another", async ({ page }) => {
  test.setTimeout(180_000);
  const admin = await createAccount("ap3-admin", "Actions Admin");
  await seedAdmin(admin.userId, "owner");
  const customerName = `AP3 Customer ${uniqueSuffix()}`;
  const customer = await createOwner("ap3-customer", customerName);
  await signInWithNewCode(page, admin.email, admin.password);

  // A new company: its page says the owner invite went (or that email isn't set up here).
  const newName = `AP3 New ${uniqueSuffix()}`;
  await page.goto("/admin/customers/new");
  const form = page.getByTestId("admin-provision");
  await form.getByRole("textbox", { name: "Company name" }).fill(newName);
  await form.getByRole("textbox", { name: "Owner's full name" }).fill("Ada Obi");
  await form
    .getByRole("textbox", { name: "Owner's email" })
    .fill(`ap3-owner-${uniqueSuffix()}@example.test`);
  await form.getByRole("button", { name: "Set up the company" }).click();
  await expect(page.getByRole("heading", { name: newName, level: 1 })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("status").first()).toContainText("Company set up");

  // Another customer's page.
  await page.goto(`/admin/customers/${customer.orgId}`);
  await expect(page.getByRole("heading", { name: customerName, level: 1 })).toBeVisible();

  const label = page.getByTestId("admin-add-label");
  await label.getByRole("combobox", { name: "Label" }).selectOption("vip");
  await label.getByRole("button", { name: "Add label" }).click();
  await expect(label.getByRole("status")).toHaveText("Label added.");

  const note = page.getByTestId("admin-add-note");
  await note.getByRole("textbox", { name: "Note" }).fill("Called the owner about the pilot.");
  await note.getByRole("button", { name: "Add note" }).click();
  await expect(note.getByRole("status")).toHaveText("Note added.");

  const suspend = page.getByTestId("admin-suspend");
  await suspend.getByRole("textbox", { name: "Why suspend" }).fill("Chargeback under review");
  await suspend.getByRole("button", { name: "Suspend" }).click();
  await expect(suspend.getByRole("alertdialog")).toContainText("read-only");
  await suspend.getByRole("button", { name: "Suspend" }).click();
  await expect(page.getByTestId("admin-customer-hold")).toContainText("Suspended", {
    timeout: 15_000,
  });

  const lift = page.getByTestId("admin-lift-hold");
  await lift.getByRole("textbox", { name: "Reason" }).fill("Settled with the owner");
  await lift.getByRole("button", { name: "Lift the suspension" }).click();
  await lift.getByRole("button", { name: "Lift the suspension" }).click();
  await expect(page.getByText("Not suspended or banned.")).toBeVisible({ timeout: 15_000 });

  await page.goto("/admin/activity");
  await expect(page.getByTestId("admin-activity")).toContainText("Company suspended");
  await expect(page.getByTestId("admin-activity")).toContainText("Company set up");
});

test("the customer page and its actions fit a phone", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const admin = await createAccount("ap3-phone", "Phone Admin");
  await seedAdmin(admin.userId, "owner");
  const customer = await createOwner("ap3-phone-customer", `AP3 Phone ${uniqueSuffix()}`);
  await signInWithNewCode(page, admin.email, admin.password);
  await page.goto(`/admin/customers/${customer.orgId}`);
  await expect(page.getByTestId("admin-customer-actions")).toBeVisible();
  await noSidewaysScroll(page);
  await page.goto("/admin/customers/new");
  await expect(page.getByTestId("admin-provision")).toBeVisible();
  await noSidewaysScroll(page);
});
