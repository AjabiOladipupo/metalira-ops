/**
 * Slice AP.1: the Metalira admin portal's sign-in. An admin signs in with a password, sets up an
 * authenticator app (TOTP) on the first visit, reaches the portal at aal2, and needs a code again
 * on the next sign-in. A login that isn't an admin gets the same line as a wrong password.
 * Admins are seeded straight into private.platform_admins as the database owner (the bootstrap
 * function refuses once any admin exists, and specs run in parallel).
 */
import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
import { NEEDS_SUPABASE, createAccount, supabaseReady } from "./helpers/auth";
import { msToNextStep, totpCode } from "./helpers/totp";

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

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/admin/sign-in");
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
}

test("an admin signs in with a password and a TOTP code", async ({ page }) => {
  test.setTimeout(150_000);
  const admin = await createAccount("ap1-admin", "Portal Admin");
  await seedAdmin(admin.userId, "owner");

  // Signed out: the portal sends to sign-in.
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/sign-in$/);

  await signIn(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/admin\/mfa\/enroll$/, { timeout: 15_000 });
  // Before the code, the portal stays shut.
  await page.goto("/admin/admins");
  await expect(page).toHaveURL(/\/admin\/mfa\/enroll$/);

  const secret = (await page.getByTestId("totp-secret").textContent())!.trim();
  expect(secret).toMatch(/^[A-Z2-7]+$/);
  await page.getByRole("textbox", { name: "Code" }).fill(totpCode(secret));
  await page.getByRole("button", { name: "Turn on and continue" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

  await page.goto("/admin/admins");
  await expect(page.getByTestId("admin-team")).toContainText(admin.email);
  await expect(page.getByTestId("admin-add")).toBeVisible();
  // No sideways scroll at this width.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.goto("/admin/activity");
  await expect(page.getByTestId("admin-activity")).toContainText("Signed in");

  // Sign out, then back in: this time the code step asks for a code.
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page).toHaveURL(/\/admin\/sign-in$/);
  await page.waitForTimeout(msToNextStep());
  await signIn(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/admin\/mfa\/verify$/, { timeout: 15_000 });
  await page.getByRole("textbox", { name: "Code" }).fill(totpCode(secret));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
});

test("a login that isn't an admin gets the same line as a wrong password", async ({ page }) => {
  const person = await createAccount("ap1-not-admin");
  await signIn(page, person.email, person.password);
  await expect(page.locator("[role=alert]:not(#__next-route-announcer__)")).toHaveText(
    "That email and password don't match an admin account.",
  );
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/sign-in$/);
});

test("the portal is never indexed", async ({ page }) => {
  await page.goto("/admin/sign-in");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
});
