/**
 * Slice AP.4: the admin portal's platform tools (docs/ADMIN_PORTAL.md "What AP.4 built"). An owner
 * admin posts an announcement for one company; a manager there sees it on the dashboard and
 * dismisses it (it stays dismissed on that browser). The admin turns the maintenance page on: the
 * manager gets "We're updating Metalira Ops" while /admin still works, then it goes off again. The
 * customer list downloads as CSV. The system page fits a phone.
 *
 * The test build covers only a browser with the maintenance test cookie
 * (src/server/ops/maintenance.ts), so this spec never takes the app down for the others; the
 * maintenance and announcement parts run once, on the desktop project, because the switch is
 * global.
 */
import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";
import { totpCode } from "./helpers/totp";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const MAINTENANCE_COOKIE = "ml_maintenance_test";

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

/** Maintenance off, whatever a failed run left (as the table owner: an insert-only version). */
async function maintenanceOff(userId: string): Promise<void> {
  const db = await pgClient();
  try {
    await db.query(
      `insert into private.platform_maintenance (active, message, ends_at, set_by)
       select false, null, null, $1
       where coalesce((select active from private.platform_maintenance order by id desc limit 1), false)`,
      [userId],
    );
  } finally {
    await db.end();
  }
}

/** The company's audit rows, to show a refused request changed nothing. */
async function auditCount(orgId: string): Promise<number> {
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ c: number }>(
      "select count(*)::int as c from public.audit_log where organisation_id = $1",
      [orgId],
    );
    return rows[0]!.c;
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

test("announcements, the maintenance page and the customer export", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1440", "The switches are global: run once.");
  test.setTimeout(240_000);
  const admin = await createAccount("ap4-admin", "Platform Admin");
  await seedAdmin(admin.userId, "owner");
  const companyName = `AP4 Customer ${uniqueSuffix()}`;
  const manager = await createOwner("ap4-manager", companyName);
  await signInWithNewCode(page, admin.email, admin.password);

  // An announcement for this one company.
  const title = `Planned update ${uniqueSuffix()}`;
  await page.goto("/admin/announcements");
  const form = page.getByTestId("admin-announcement-form");
  await form.getByRole("textbox", { name: "Title" }).fill(title);
  await form.getByRole("textbox", { name: "Message" }).fill("Exports pause tonight from 22:00.");
  await form.getByRole("combobox", { name: "Who sees it" }).selectOption("companies");
  await form.getByRole("listbox").selectOption({ label: companyName });
  await form.getByRole("button", { name: "Post the announcement" }).click();
  await expect(form.getByRole("alertdialog")).toBeVisible();
  await form.getByRole("button", { name: "Post the announcement" }).click();
  await expect(form.getByRole("status")).toContainText("Announcement posted", {
    timeout: 15_000,
  });

  // The manager sees it and dismisses it; it stays dismissed on this browser.
  const managerContext = await browser.newContext();
  const managerPage = await managerContext.newPage();
  try {
    await signInViaUi(managerPage, manager.email, manager.password);
    await expect(managerPage).toHaveURL(/\/app/, { timeout: 20_000 });
    const banner = managerPage.getByTestId("announcement").filter({ hasText: title });
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText("From Metalira");
    await banner.getByRole("button", { name: `Dismiss: ${title}` }).click();
    await expect(banner).toHaveCount(0);
    await managerPage.reload();
    await expect(managerPage.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await expect(managerPage.getByTestId("announcement").filter({ hasText: title })).toHaveCount(0);

    // The maintenance page: the manager's browser (with the test cookie) sees it; /admin works.
    // Only on CI: the test scope needs CI=true (review L3), and without it the switch is global.
    const host = new URL(baseURL!).hostname;
    if (process.env.CI === "true") {
      for (const context of [managerContext, page.context()]) {
        await context.addCookies([
          { name: MAINTENANCE_COOKIE, value: "1", domain: host, path: "/" },
        ]);
      }
      try {
        await page.goto("/admin/system");
        const on = page.getByTestId("admin-maintenance-on");
        await on
          .getByRole("textbox", { name: "Message" })
          .fill("We are moving to a faster server.");
        await on.getByRole("button", { name: "Turn the maintenance page on" }).click();
        await on.getByRole("button", { name: "Turn the maintenance page on" }).click();
        // The page re-renders with the switch on (the form's own status may go with it).
        await expect(page.getByTestId("admin-maintenance-state")).toContainText("On", {
          timeout: 15_000,
        });

        await managerPage.goto("/app");
        await expect(
          managerPage.getByRole("heading", { name: "We're updating Metalira Ops" }),
        ).toBeVisible({ timeout: 15_000 });
        await expect(managerPage.getByTestId("maintenance-page")).toContainText(
          "We are moving to a faster server.",
        );
        // Review L6: a Server Function's POST under /app answers 503 and changes nothing.
        const before = await auditCount(manager.orgId);
        const post = await managerPage.request.post("/app/settings", {
          headers: { "Next-Action": "0".repeat(42), "Content-Type": "text/plain;charset=UTF-8" },
          data: "[]",
        });
        expect(post.status()).toBe(503);
        expect(await auditCount(manager.orgId)).toBe(before);

        await managerPage.goto("/sign-in");
        await expect(
          managerPage.getByRole("heading", { name: "We're updating Metalira Ops" }),
        ).toBeVisible();

        await page.goto("/admin");
        await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
        await page.goto("/admin/system");
        await expect(page.getByTestId("admin-maintenance-state")).toContainText("On");
        await page
          .getByTestId("admin-maintenance-off")
          .getByRole("button", { name: "Turn the maintenance page off" })
          .click();
        // The off form leaves with the switch: wait for the page's own state line.
        await expect(page.getByTestId("admin-maintenance-state")).toHaveText("Off.", {
          timeout: 15_000,
        });
        await managerPage.goto("/app");
        await expect(
          managerPage.getByRole("heading", { name: "We're updating Metalira Ops" }),
        ).toHaveCount(0);
      } finally {
        await maintenanceOff(admin.userId);
      }
    }
  } finally {
    await managerContext.close();
  }

  // The announcement is withdrawn.
  await page.goto("/admin/announcements");
  const row = page.getByRole("row").filter({ hasText: title });
  await row.getByRole("button", { name: "Withdraw" }).click();
  await expect(row).toContainText("Withdrawn", { timeout: 15_000 });

  // The customer list as CSV, with the search filter: first the route itself (status, type and
  // body, as a same-origin request), then the browser's download from the button.
  const exportUrl = `/admin/customers/export?q=${encodeURIComponent(companyName)}`;
  const response = await page.request.get(exportUrl, {
    headers: { "Sec-Fetch-Site": "same-origin" },
  });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/csv");
  expect(response.headers()["content-disposition"]).toContain("attachment");
  expect(await response.text()).toContain(companyName);
  const crossSite = await page.request.get(exportUrl, {
    headers: { "Sec-Fetch-Site": "cross-site" },
  });
  expect(crossSite.status()).toBe(403);

  await page.goto(`/admin/customers?q=${encodeURIComponent(companyName)}`);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("admin-customers-export").click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^metalira-customers-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = await readFile((await download.path())!, "utf8");
  expect(csv.startsWith("﻿Company,Business type,Plan")).toBe(true);
  expect(csv).toContain(companyName);
  expect(csv).not.toContain(manager.email);

  await page.goto("/admin/activity");
  await expect(page.getByTestId("admin-activity")).toContainText("Customer list exported");
  if (process.env.CI === "true") {
    await expect(page.getByTestId("admin-activity")).toContainText("Maintenance page on");
  }
});

test("the system page fits a phone", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const admin = await createAccount("ap4-phone", "Phone Admin");
  await seedAdmin(admin.userId, "read_only");
  await signInWithNewCode(page, admin.email, admin.password);
  await page.goto("/admin/system");
  await expect(page.getByTestId("admin-system-jobs")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
