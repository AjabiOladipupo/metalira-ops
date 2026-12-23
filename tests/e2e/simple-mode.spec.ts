/**
 * Slice 11.8, company Simple mode (owner, 21 Dec 2026; docs/PHASE_11.md "11.8"): an owner of a
 * company on Show everything (as the companies that already existed are) switches Settings,
 * Company to Keep it simple. The menu keeps Money overview with no Costs or Stores, Ready to bill is the first tab inside
 * Invoices, Overhead leaves the Settings index, and every hidden page still opens by its link.
 * Switching back shows the whole menu again. At 1440px and 390px, no sideways scroll.
 */
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import {
  NEEDS_SUPABASE,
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

/** The labels in the manager menu: the sidebar on desktop, the menu sheet on phones. */
async function menuLabels(page: Page, testInfo: TestInfo): Promise<string[]> {
  if (testInfo.project.name === "mobile-390") {
    await page.getByRole("button", { name: "Open menu" }).click();
    const dialog = page.getByRole("dialog", { name: "Menu" });
    await expect(dialog.getByRole("link", { name: "Home", exact: true })).toBeVisible();
    const labels = await dialog
      .getByRole("navigation", { name: "Main" })
      .getByRole("link")
      .allInnerTexts();
    await page.keyboard.press("Escape");
    return labels.map((l) => l.trim());
  }
  const nav = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
  await expect(nav.getByRole("link", { name: "Home", exact: true })).toBeVisible();
  return (await nav.getByRole("link").allInnerTexts()).map((l) => l.trim());
}

test("an owner keeps the menu simple, then shows everything again", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const owner = await createOwner("sm-owner", `Simple Menu ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

  // The company starts on Show everything here: the whole menu, Ready to bill its own tab.
  await expect.poll(() => menuLabels(page, testInfo), NAV).toContain("Money overview");
  await page.goto("/app/clients");
  const tabs = page.getByTestId("section-tabs");
  await expect(tabs.getByRole("link")).toHaveText(
    ["Clients", "Projects", "Ready to bill", "Invoices", "Money in"],
    NAV,
  );
  await page.goto("/app/invoices");
  await expect(page.getByTestId("billing-tabs")).toHaveCount(0);

  // Settings, App and features: the switch, Show everything chosen. Keep it simple.
  await page.goto("/app/settings/app");
  await expect(page.getByTestId("app-mode-full")).toHaveAttribute("aria-checked", "true", NAV);
  await expect(page.getByTestId("app-mode-simple")).toHaveAttribute("aria-checked", "false");
  await page.getByTestId("app-mode-simple").click();
  await expect(page.getByTestId("app-mode-saved")).toContainText("kept simple", NAV);
  await expectNoHorizontalScroll(page);

  // The menu: Money overview is one page (slice 13.4), Clients and billing without Ready to bill, Reports moved in.
  await page.goto("/app");
  await expect
    .poll(() => menuLabels(page, testInfo), NAV)
    .toEqual(expect.arrayContaining(["Home", "Clients and billing", "Settings"]));
  expect(await menuLabels(page, testInfo)).toContain("Money overview");
  await page.goto("/app/clients");
  await expect(page.getByTestId("section-tabs").getByRole("link")).toHaveText(
    ["Clients", "Projects", "Invoices", "Money in", "Reports"],
    NAV,
  );

  // Ready to bill is the first tab inside Invoices, and both pages show the row.
  await page.goto("/app/invoices");
  const billing = page.getByTestId("billing-tabs");
  await expect(billing.getByRole("link")).toHaveText(["Ready to bill", "Invoices"], NAV);
  await expect(billing.getByRole("link", { name: "Invoices" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expectNoHorizontalScroll(page);
  await billing.getByRole("link", { name: "Ready to bill" }).click();
  await expect(page).toHaveURL(/\/app\/unbilled$/, NAV);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(
    page.getByTestId("billing-tabs").getByRole("link", { name: "Ready to bill" }),
  ).toHaveAttribute("aria-current", "page");
  // The section's own tab row still lights Invoices.
  await expect(
    page.getByTestId("section-tabs").getByRole("link", { name: "Invoices" }),
  ).toHaveAttribute("aria-current", "page");
  await expectNoHorizontalScroll(page);

  // Money overview: the short sum, with no Costs or Stores tab above it.
  await page.goto("/app/revenue");
  await expect(page.getByRole("heading", { level: 1, name: "Money overview" })).toBeVisible(NAV);
  await expect(page.getByTestId("section-tabs")).toHaveCount(0);
  // Hidden pages still open by their link for an owner.
  await page.goto("/app/costs");
  await expect(page.getByRole("heading", { level: 1, name: "Costs" })).toBeVisible(NAV);
  await page.goto("/app/stores");
  await expect(page.getByRole("heading", { level: 1, name: "Stores" })).toBeVisible(NAV);

  // Settings: Overhead is left out of More settings; the others stay there.
  await page.goto("/app/settings");
  const more = page.getByTestId("more-settings");
  await more.locator("summary").click();
  await expect(more.getByRole("link", { name: /Departments/ })).toBeVisible(NAV);
  await expect(more.getByRole("link", { name: /Rotation patterns/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Overhead/ })).toHaveCount(0);
  await page.goto("/app/settings/overhead");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Overhead", NAV);

  // Back to Show everything: the whole menu returns.
  await page.goto("/app/settings/app");
  await expect(page.getByTestId("app-mode-simple")).toHaveAttribute("aria-checked", "true", NAV);
  await page.getByTestId("app-mode-full").click();
  await expect(page.getByTestId("app-mode-saved")).toContainText("shows everything", NAV);
  await page.goto("/app");
  await expect.poll(() => menuLabels(page, testInfo), NAV).toContain("Money overview");
  await page.goto("/app/clients");
  await expect(page.getByTestId("section-tabs").getByRole("link")).toHaveText(
    ["Clients", "Projects", "Ready to bill", "Invoices", "Money in"],
    NAV,
  );
  await page.goto("/app/settings");
  await page.getByTestId("more-settings").locator("summary").click();
  await expect(page.getByRole("link", { name: /^Overhead/ })).toBeVisible(NAV);
});
