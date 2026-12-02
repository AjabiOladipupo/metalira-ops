import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

/**
 * Lira stage 1, slice L1.1 (docs/LIRA_STAGE_1.md): the owner turns Lira on in Settings >
 * Company; with no model key (as in every test run) the panel says "Lira isn't connected yet"
 * and the app works as before. While Lira is off, only the owner sees the button.
 *
 * Slice L1.3: the button is Lira's avatar, floating in the bottom-left corner of every manager
 * page (not in the top bar), at 1440px and 390px (the two Playwright projects), with a tooltip
 * on hover and focus. It is never shown in the worker app.
 */

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const askLira = (page: Page) => page.getByRole("button", { name: "Ask Lira" });

test("the owner turns Lira on, and the panel says it isn't connected yet", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("lira", `Lira Co ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  // Off by default: the owner's panel says how to turn it on.
  await askLira(page).click();
  const panel = page.getByTestId("lira-panel");
  await expect(panel.getByText("Lira is off for your company.", { exact: false })).toBeVisible();
  await panel.getByRole("link", { name: "Open company settings" }).click();

  await expect(page).toHaveURL(/\/app\/settings\/company/, { timeout: 15_000 });
  const section = page.getByRole("region", { name: "Lira" });
  await expect(section.getByTestId("lira-state")).toHaveText("Lira is off");
  await section.getByRole("button", { name: "Turn Lira on" }).click();
  await expect(section.getByTestId("lira-state")).toHaveText("Lira is on");
  await expect(section.getByTestId("lira-usage")).toHaveText("This month: 0 questions · 0 tokens");
  await expectNoHorizontalScroll(page);

  await page.reload();
  await expect(page.getByRole("region", { name: "Lira" }).getByTestId("lira-state")).toHaveText(
    "Lira is on",
  );
  await askLira(page).click();
  await expect(
    page.getByTestId("lira-panel").getByText("Lira isn't connected yet.", { exact: false }),
  ).toBeVisible();
  // No question box while there is no model.
  await expect(page.getByRole("textbox", { name: "Your question" })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test("Lira's floating button sits bottom-left, opens the panel by keyboard, and stays off /m", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const owner = await createOwner("lira-fab", `Lira Fab ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  await page.goto("/app/settings/company");
  const section = page.getByRole("region", { name: "Lira" });
  await section.getByRole("button", { name: "Turn Lira on" }).click();
  await expect(section.getByTestId("lira-state")).toHaveText("Lira is on");

  for (const path of ["/app", "/app/people"]) {
    await page.goto(path);
    const button = askLira(page);
    await expect(button).toBeVisible();
    // One Lira button, and none left in the top bar.
    await expect(button).toHaveCount(1);
    await expect(page.locator("header").getByRole("button", { name: "Ask Lira" })).toHaveCount(0);

    // Bottom-left corner, at least 44px, inside the screen.
    const viewport = page.viewportSize()!;
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThan(viewport.width / 2);
    expect(box.y).toBeGreaterThan(viewport.height / 2);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    await expectNoHorizontalScroll(page);
  }

  // The tooltip shows on hover and on keyboard focus.
  const tip = page.getByTestId("lira-fab-tip");
  await expect(tip).toHaveText("Ask Lira");
  await expect(tip).toHaveCSS("opacity", "0");
  await askLira(page).hover();
  await expect(tip).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCSS("opacity", "0");
  await askLira(page).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(askLira(page)).toBeFocused();
  await expect(tip).toHaveCSS("opacity", "1");

  // Enter opens the panel; Escape closes it and gives focus back to the button.
  await page.keyboard.press("Enter");
  const panel = page.getByTestId("lira-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Lira isn't connected yet.", { exact: false })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(askLira(page)).toBeFocused();

  // Never in the worker app or on public pages, even for a signed-in owner with Lira on. (/m
  // itself sends a manager without a worker login back to /app, so check worker-app pages that
  // render for anyone.)
  for (const path of ["/m/sign-in", "/m/offline", "/"]) {
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(`${path === "/" ? "/$" : path}`));
    await expect(page.locator("main").first()).toBeVisible();
    await expect(askLira(page)).toHaveCount(0);
    await expect(page.getByTestId("lira-fab")).toHaveCount(0);
  }
});

test("a manager sees no Lira while it is off, and can't switch it on", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("lira-off", `Lira Off ${uniqueSuffix()}`);
  const admin = await createAccount("lira-admin", "Test Admin");
  await addMembership(owner.orgId, admin.userId, "admin");
  await signInViaUi(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(askLira(page)).toHaveCount(0);

  await page.goto("/app/settings/company");
  const section = page.getByRole("region", { name: "Lira" });
  await expect(section.getByTestId("lira-state")).toHaveText("Lira is off");
  await expect(section.getByText("Only an owner can change this.")).toBeVisible();
  await expect(section.getByRole("button", { name: "Turn Lira on" })).toHaveCount(0);
});
