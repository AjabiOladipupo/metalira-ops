/**
 * Slice 11.1 in the browser: Home's "Needs you today" list and the bell, for an owner and a line
 * manager, at 1440px and 390px with no horizontal scroll. A new company's Home is clear; one
 * waiting item (a manager invite no one has accepted) makes one row, with its button and the
 * bell's count, for the owner who may see it and not for the line manager who may not.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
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

const NAV = { timeout: 30_000 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The middle and near each corner of the element are what a tap there would land on. */
async function expectNothingCovers(page: Page, testId: string) {
  const covered = await page.getByTestId(testId).evaluate((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    const points = [
      [(left + right) / 2, (top + bottom) / 2],
      [left + 4, top + 4],
      [right - 4, top + 4],
      [left + 4, bottom - 4],
      [right - 4, bottom - 4],
    ] as const;
    return points.filter(([x, y]) => !el.contains(document.elementFromPoint(x, y))).length;
  });
  expect(covered).toBe(0);
}

async function waitingInvite(orgId: string, createdBy: string) {
  const { error } = await adminClient()
    .from("membership_invites")
    .insert({
      organisation_id: orgId,
      email: `invitee-${uniqueSuffix()}@example.test`,
      role: "finance",
      token_hash: `home-today-${uniqueSuffix()}`,
      created_by: createdBy,
    });
  if (error) throw new Error(`Could not add the invite: ${error.message}`);
}

for (const width of [1440, 390] as const) {
  test(`Home lists what needs an owner, and the bell counts it, at ${width}px`, async ({
    browser,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-390", "One run covers both widths.");
    test.setTimeout(150_000);
    const owner = await createOwner("home-owner", `Adebayo Facility ${uniqueSuffix()}`);
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: { width, height: width === 390 ? 844 : 1000 },
    });
    const page = await context.newPage();
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

    // A new company: nothing waits.
    await page.goto("/app");
    const today = page.getByTestId("needs-you-today");
    await expect(today.getByRole("heading", { name: "Needs you today" })).toBeVisible(NAV);
    await expect(today.getByText("All clear. Nothing needs you today.")).toBeVisible(NAV);
    await expect(page.getByTestId("today-bell")).toHaveAttribute(
      "aria-label",
      "Needs you today: nothing waiting",
    );
    await expect(page.getByTestId("today-bell-count")).toHaveCount(0);
    await expectNoHorizontalScroll(page);

    // One manager invite nobody has accepted: one row, one button, the bell says 1.
    await waitingInvite(owner.orgId, owner.userId);
    await page.goto("/app");
    const row = page.getByTestId("today-manager_invites");
    await expect(row).toBeVisible(NAV);
    await expect(row).toContainText("1 manager invited hasn't joined yet.");
    await expect(today.getByText("All clear.")).toHaveCount(0);
    await expect(page.getByTestId("today-bell")).toHaveAttribute(
      "aria-label",
      "Needs you today: 1 thing",
    );
    await expect(page.getByTestId("today-bell-count")).toHaveText("1");
    const bell = await page.getByTestId("today-bell").boundingBox();
    expect(bell?.width).toBeGreaterThanOrEqual(44);
    expect(bell?.height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalScroll(page);

    // On Home a tap opens the panel with the list Home read, without asking for it again.
    const bellButton = page.getByTestId("today-bell");
    const panel = page.getByTestId("bell-panel");
    const asked: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/app/today") asked.push(r.url());
    });
    await expectNothingCovers(page, "today-bell");
    await expect(bellButton).toHaveAttribute("aria-expanded", "false");
    await bellButton.click();
    await expect(page.getByRole("dialog", { name: "Needs you today" })).toBeVisible();
    await expect(bellButton).toHaveAttribute("aria-expanded", "true");
    await expect(panel).toBeFocused();
    await expect(panel.getByTestId("bell-manager_invites")).toContainText(
      "1 manager invited hasn't joined yet.",
    );
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(bellButton).toBeFocused();
    await expect(bellButton).toHaveAttribute("aria-expanded", "false");
    expect(asked).toEqual([]);

    // Another page asks for the list only once the bell is tapped.
    await page.goto("/app/people");
    // Off Home the bell is plain: only Home reads the list, so there is no number to go stale.
    await expect(page.getByTestId("today-bell")).toHaveAttribute(
      "aria-label",
      "Needs you today",
      NAV,
    );
    await expect(page.getByTestId("today-bell-count")).toHaveCount(0);
    await expectNothingCovers(page, "today-bell");
    expect(asked).toEqual([]);
    await bellButton.click();
    const panelRow = panel.getByTestId("bell-manager_invites");
    await expect(panelRow).toContainText("1 manager invited hasn't joined yet.", NAV);
    expect(asked).toHaveLength(1);
    // Still no number on the bell: it would go stale once the panel closes.
    await expect(page.getByTestId("today-bell-count")).toHaveCount(0);
    for (const target of [panelRow, panel.getByRole("button", { name: "Close" })]) {
      const box = await target.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(bellButton).toBeFocused();

    // A list that can't be read says so and can be tried again; the keyboard opens it too.
    await page.route("**/app/today", (route) => route.abort());
    await page.keyboard.press("Space");
    await expect(panel.getByText("Couldn't check what needs you just now.").first()).toBeVisible();
    await expect(panel.getByText("All clear.")).toHaveCount(0);
    await page.unroute("**/app/today");
    await panel.getByRole("button", { name: "Try again" }).click();

    // A row opens its own screen and closes the panel.
    await expect(panelRow).toBeVisible(NAV);
    await panelRow.click();
    await expect(page).toHaveURL(/\/app\/settings\/team$/, NAV);
    await expect(panel).toHaveCount(0);

    // Underneath, the bell is still a link to Home's list, and the row there has its button.
    await expect(bellButton).toHaveAttribute("href", "/app#today");
    await page.goto("/app#today");
    await row.getByRole("link", { name: "See your team" }).click();
    await expect(page).toHaveURL(/\/app\/settings\/team$/, NAV);
    await context.close();
  });

  test(`Home for a line manager shows only their rows and the crew link at ${width}px`, async ({
    browser,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-390", "One run covers both widths.");
    test.setTimeout(150_000);
    const owner = await createOwner("home-lm-owner", `Adebayo Facility ${uniqueSuffix()}`);
    const manager = await createAccount("home-lm", "Ngozi Eze");
    await addMembership(owner.orgId, manager.userId, "line_manager");
    // Waiting for the owner, not for a line manager.
    await waitingInvite(owner.orgId, owner.userId);

    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: { width, height: width === 390 ? 844 : 1000 },
    });
    const page = await context.newPage();
    await signInViaUi(page, manager.email, manager.password);
    await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

    await page.goto("/app");
    const today = page.getByTestId("needs-you-today");
    await expect(today.getByText("All clear. Nothing needs you today.")).toBeVisible(NAV);
    await expect(page.getByTestId("today-manager_invites")).toHaveCount(0);
    await expect(page.getByTestId("today-pay_runs")).toHaveCount(0);
    await expect(page.getByTestId("today-bell")).toHaveAttribute(
      "aria-label",
      "Needs you today: nothing waiting",
    );
    await expect(page.getByTestId("crew-link")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await context.close();
  });
}
