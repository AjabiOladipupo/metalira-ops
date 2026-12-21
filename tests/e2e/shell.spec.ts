import type { Page } from "@playwright/test";

import { NAV_ITEMS } from "../../src/lib/nav";
import { NEEDS_SUPABASE, supabaseReady } from "./helpers/auth";
import { expect, test } from "./helpers/signed-in";

// /app needs a session now: every check here runs as a signed-in owner, who sees every page.
test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Pages built past the placeholder, with the empty state a new company sees instead. */
const BUILT_EMPTY: Record<string, string> = {
  // Slice 3.2: the roster grid; a company with no live contract has no posts to roster.
  "/app/roster": "No posts to roster yet.",
  // Slice 3.7: the live board; nobody is rostered in a new company.
  "/app/attendance": "No one is rostered for today yet. Publish a roster to see it here.",
  // Slice 4.4: the Leave board; a new company has no requests.
  "/app/leave": "No leave requests yet. Workers ask from Leave in the worker app.",
  // Slice 4.3: the timesheet board; nobody has worked a shift in a new company.
  "/app/timesheets":
    "No one has worked a shift in this period yet. Days appear here once shifts start.",
  // Slice 4.7: My team; an owner has no reportees.
  "/app/team": "No one reports to you yet. HR sets line managers on each person's page.",
  // Slice 6.1: the unbilled queue; a new company has no approved work.
  "/app/unbilled": "Approved shifts and recorded jobs appear here once they are approved.",
  // Slice 6.5: Money in (Collections until slice 11.2); a new company has nothing outstanding.
  "/app/collections": "Nothing is outstanding. Import a bank statement to match new payments.",
  // Slice 7.1: Costs; a new company has no cost categories yet.
  "/app/costs":
    "No cost categories yet. Add the suggested ones for your industry, or your own below.",
  // Slice 7.2: Stores; a new company has no stores yet.
  "/app/stores": "No stores yet. Add one at a site or office below.",
  // Settings has no empty box (the old "Connections" line was removed): its first section shows.
  "/app/settings": "Business details, logo, pay cycle, invoices, modules and plan.",
};

/** Built pages whose heading is a number, as on their prototype. */
const BUILT_HEADING: Record<string, string> = {
  "/app/attendance": "0 on shift now",
  "/app/timesheets": "No timesheet days yet",
  "/app/team": "No one reports to you yet",
  "/app/unbilled": "₦0 of work not yet billed",
};

for (const item of NAV_ITEMS) {
  test(`${item.href} loads with its heading`, async ({ page }) => {
    await page.goto(item.href);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      BUILT_HEADING[item.href] ?? item.label,
    );
    if (item.href === "/app") {
      // Slice 11.1: Home's body is "Needs you today", not the placeholder's empty sentence. It shows
      // either the calm "All clear" line or one row for each thing waiting (the shared owner's
      // company may have some), and never the old empty sentence.
      const today = page.getByTestId("needs-you-today");
      await expect(today.getByRole("heading", { name: "Needs you today" })).toBeVisible();
      await expect(
        today.getByText("All clear. Nothing needs you today.").or(today.getByRole("list")),
      ).toBeVisible();
      await expect(page.getByText(item.empty)).toHaveCount(0);
    } else {
      await expect(page.getByText(BUILT_EMPTY[item.href] ?? item.empty)).toBeVisible();
    }
    await expectNoHorizontalScroll(page);
  });
}

test("desktop sidebar marks the current page", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1440", "Sidebar is desktop only");
  await page.goto("/app/timesheets");
  const nav = page.getByRole("navigation", { name: "Main" });
  // Slice 11.2: Timesheets is a tab of Rota and attendance, which the menu marks.
  await expect(nav.getByRole("link", { name: "Rota and attendance" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByRole("navigation", { name: "Rota and attendance" }).getByRole("link", {
      name: "Timesheets",
    }),
  ).toHaveAttribute("aria-current", "page");
  // Money in (formerly Collections) is a tab of Clients and billing.
  await nav.getByRole("link", { name: "Clients and billing" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Clients");
  await page
    .getByRole("navigation", { name: "Clients and billing" })
    .getByRole("link", { name: "Money in" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Money in");
  await expect(page.getByRole("button", { name: "Open menu" })).toBeHidden();
});

test("an owner's menu has 7 plain top items, the rest are tabs", async ({ page }, testInfo) => {
  await page.goto("/app");
  if (testInfo.project.name === "mobile-390") {
    await page.getByRole("button", { name: "Open menu" }).click();
  }
  const nav = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
  await expect(nav.getByRole("link", { name: "Home", exact: true })).toBeVisible();
  expect((await nav.getByRole("link").allInnerTexts()).map((l) => l.trim())).toEqual([
    "Home",
    "Rota and attendance",
    "People",
    "Pay staff",
    "Clients and billing",
    "Money overview",
    "Settings",
  ]);
  if (testInfo.project.name === "mobile-390") await page.keyboard.press("Escape");

  // Money overview's tabs, Reports included (its own readers only).
  await page.goto("/app/revenue");
  const tabs = page.getByRole("navigation", { name: "Money overview" });
  // The tabs stream in behind their own Suspense boundary: assert with auto-waiting, never
  // allInnerTexts() (it reads once and found none in CI).
  await expect(tabs.getByRole("link")).toHaveText(["Revenue", "Costs", "Stores", "Reports"]);
  await tabs.getByRole("link", { name: "Reports" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reports");
  // Five tabs fit at 390px by scrolling the tab row, never the page.
  await page.goto("/app/unbilled");
  await expect(
    page.getByRole("navigation", { name: "Clients and billing" }).getByRole("link", {
      name: "Ready to bill",
    }),
  ).toHaveAttribute("aria-current", "page");
  await expectNoHorizontalScroll(page);
  // A page below a section's page has no tabs.
  await page.goto("/app/settings/company");
  await expect(page.getByTestId("section-tabs")).toHaveCount(0);
});

test("mobile menu opens and navigates", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "Menu button is mobile only");
  await page.goto("/app");
  await page.getByRole("button", { name: "Open menu" }).click();
  const dialog = page.getByRole("dialog", { name: "Menu" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("link", { name: "Pay staff" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pay staff");
  await expect(dialog).toBeHidden();
});

test("theme choice in the account menu switches to dark and persists", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/app");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
});
