/**
 * Slice AP.5: the support desk (docs/ADMIN_PORTAL.md "What AP.5 built"). A support admin with TOTP
 * chooses a customer company, finds a worker by staff ID and lifts their PIN lock, then finds a
 * manager by email and sends them a password link; each fix asks again with a reason, and both are
 * in the company's own audit log as Metalira support. The desk fits a phone.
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

async function sql<T extends Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const db = await pgClient();
  try {
    return (await db.query<T>(text, params)).rows;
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

async function lookUp(page: Page, query: string): Promise<void> {
  const search = page.getByTestId("support-search");
  await search.getByRole("textbox", { name: "Email address or staff ID" }).fill(query);
  await search.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByTestId("support-person")).toBeVisible({ timeout: 15_000 });
}

/** Opens a fix, gives the reason, presses it and confirms. */
async function fix(page: Page, testId: string, label: string, reason: string): Promise<void> {
  const box = page.getByTestId(testId);
  await box.locator("summary").click();
  await box.getByRole("textbox", { name: "Reason" }).fill(reason);
  const form = box.locator("form");
  await form.getByRole("button", { name: label, exact: true }).click();
  await expect(form.getByRole("alertdialog")).toBeVisible();
  await form.getByRole("button", { name: label, exact: true }).click();
  await expect(box.getByRole("status")).toBeVisible({ timeout: 15_000 });
}

test("a support admin unlocks a worker's PIN and sends a manager a password link", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const admin = await createAccount("ap5-support", "Support Admin");
  await sql("insert into private.platform_admins (user_id, role) values ($1, 'support')", [
    admin.userId,
  ]);
  const companyName = `AP5 Customer ${uniqueSuffix()}`;
  const customer = await createOwner("ap5-customer", companyName);
  const manager = await createAccount("ap5-manager", "Halima Bello");
  await sql(
    "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'line_manager')",
    [customer.orgId, manager.userId],
  );
  const staffId = `AP5-${uniqueSuffix().toUpperCase()}`;
  const [worker] = await sql<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     values ($1, $2, 'Ngozi', 'Eze', 'permanent', '2025-01-06') returning id`,
    [customer.orgId, staffId],
  );
  const login = await createAccount("ap5-worker-login", "Ngozi Eze");
  await sql(
    `update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"login":"worker"}'
     where id = $1`,
    [login.userId],
  );
  await sql(
    `insert into public.worker_credentials
       (organisation_id, worker_id, auth_user_id, privacy_notice_accepted_at, failed_attempts, locked_until)
     values ($1, $2, $3, now(), 5, now() + interval '15 minutes')`,
    [customer.orgId, worker!.id, login.userId],
  );
  await sql(
    "insert into public.memberships (organisation_id, user_id, role, worker_id) values ($1, $2, 'worker', $3)",
    [customer.orgId, login.userId, worker!.id],
  );

  await signInWithNewCode(page, admin.email, admin.password);

  // The customer page links to the desk with the company chosen.
  await page.goto(`/admin/customers/${customer.orgId}`);
  await page.getByTestId("admin-customer-support-link").click();
  await expect(page.getByTestId("support-company-name")).toHaveText(companyName, {
    timeout: 15_000,
  });
  // Next keeps the customer page (with its own problems panel) hidden after the move.
  await expect(page.getByTestId("support-problems").filter({ visible: true })).toBeVisible();

  // A worker by staff ID: locked, then unlocked.
  await lookUp(page, staffId.toLowerCase());
  const card = page.getByTestId("support-worker");
  await expect(card).toContainText(staffId);
  await expect(card).toContainText("Locked after 5 wrong PINs");
  await fix(page, "support-fix-unlock-pin", "Unlock PIN sign-in", "Worker called the office");
  await expect(page.getByTestId("support-fix-unlock-pin").getByRole("status")).toContainText(
    "PIN sign-in unlocked",
  );
  const [cred] = await sql<{ locked_until: string | null; failed_attempts: number }>(
    "select locked_until, failed_attempts from public.worker_credentials where worker_id = $1",
    [worker!.id],
  );
  expect(cred).toMatchObject({ locked_until: null, failed_attempts: 0 });

  // A manager by email: a password link to their own address.
  await lookUp(page, manager.email);
  await expect(page.getByTestId("support-manager")).toContainText("Line manager");
  await fix(page, "support-fix-reset", "Send a password link", "Manager forgot the password");
  await expect(page.getByTestId("support-fix-reset").getByRole("status")).toContainText(
    "emailed to the person's own address",
  );

  const rows = await sql<{ action: string; actor_id: string | null }>(
    `select action, actor_id from public.audit_log
     where organisation_id = $1 and channel = 'metalira_support' order by at`,
    [customer.orgId],
  );
  expect(rows.map((r) => r.action)).toEqual(
    expect.arrayContaining([
      "metalira_support.person_looked_up",
      "metalira_support.worker_sign_in_unlocked",
      "metalira_support.password_link_sent",
    ]),
  );
  expect(rows.every((r) => r.actor_id === null)).toBe(true);

  await page.goto("/admin/activity");
  await expect(page.getByTestId("admin-activity")).toContainText("PIN sign-in unlocked");
  await expect(page.getByTestId("admin-activity")).toContainText("Password link sent");
});

test("the support desk fits a phone", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const admin = await createAccount("ap5-phone", "Phone Support");
  await sql("insert into private.platform_admins (user_id, role) values ($1, 'support')", [
    admin.userId,
  ]);
  const customer = await createOwner("ap5-phone-customer", `AP5 Phone ${uniqueSuffix()}`);
  await signInWithNewCode(page, admin.email, admin.password);
  await page.goto(`/admin/support?org=${customer.orgId}`);
  await expect(page.getByTestId("support-search")).toBeVisible({ timeout: 15_000 });
  await lookUp(page, customer.email);
  await expect(page.getByTestId("support-manager")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
