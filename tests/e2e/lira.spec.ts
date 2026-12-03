import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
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
 *
 * Slice L1.4: the button can be dragged and snaps to the nearer left or right edge; the place is
 * kept across reloads; a click still opens the panel, on the button's side; Alt+Arrow keys move
 * it; the panel's menu moves it back to the corner.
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
  await expect(tip).toContainText("Ask Lira");
  await expect(tip).toContainText("Drag to move");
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

test("Lira's button can be dragged to the right edge, moved by keyboard and reset", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // While Lira is off the owner still sees the button (the panel says how to turn it on).
  const owner = await createOwner("lira-move", `Lira Move ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const viewport = page.viewportSize()!;
  const fab = page.getByTestId("lira-fab");
  const button = askLira(page);
  const panel = page.getByTestId("lira-panel");
  const status = page.getByTestId("lira-fab-status");
  // Placed from the saved position once the page has mounted.
  const placed = () => expect(fab).toHaveAttribute("style", /translate3d/);
  const box = async () => (await button.boundingBox())!;
  const onRight = () =>
    expect
      .poll(async () => {
        const b = await box();
        return b.x + b.width / 2 > viewport.width / 2 && b.x + b.width <= viewport.width;
      })
      .toBe(true);
  const bottomLeft = () =>
    expect
      .poll(async () => {
        const b = await box();
        return (
          b.x + b.width / 2 < viewport.width / 2 &&
          b.y > viewport.height / 2 &&
          b.y + b.height <= viewport.height
        );
      })
      .toBe(true);

  await placed();
  await bottomLeft();
  await expect(fab).toHaveAttribute("data-edge", "left");

  // Drag it across the screen: it follows the pointer, snaps right, and doesn't open the panel.
  const start = await box();
  const y = start.y + start.height / 2;
  await page.mouse.move(start.x + start.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 + 20, y - 40, { steps: 4 });
  await page.mouse.move(viewport.width - 60, viewport.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(fab).toHaveAttribute("data-edge", "right");
  await onRight();
  await expect(panel).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  // The place survives a reload.
  await page.reload();
  await placed();
  await expect(fab).toHaveAttribute("data-edge", "right");
  await onRight();

  // A click still opens the panel, now from the right.
  await button.click();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-side", "right");
  await expect(panel.getByText("Lira is off for your company.", { exact: false })).toBeVisible();
  if (viewport.width >= 640) {
    const sheet = (await panel.boundingBox())!;
    expect(sheet.x + sheet.width).toBeGreaterThanOrEqual(viewport.width - 1);
    expect(sheet.x).toBeGreaterThan(viewport.width / 2);
  }

  // The header menu moves it back to the corner (and closes the panel).
  await panel.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Move Lira back to the corner" }).click();
  await expect(panel).toHaveCount(0);
  await expect(fab).toHaveAttribute("data-edge", "left");
  await bottomLeft();
  await expect(status).toHaveText(/Lira moved back to the corner/);
  await page.reload();
  await placed();
  await expect(fab).toHaveAttribute("data-edge", "left");
  await bottomLeft();

  // Keyboard: with the button focused, Alt+ArrowRight moves it to the right edge, Alt+ArrowUp
  // steps it up, and each move is announced. Enter still opens the panel.
  await button.focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(fab).toHaveAttribute("data-edge", "right");
  await onRight();
  await expect(status).toHaveText(/Lira moved to the right edge/);
  await expect(page).toHaveURL(/\/app$/);
  const before = await box();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(status).toHaveText(/Lira moved up/);
  await expect.poll(async () => (await box()).y).toBeLessThan(before.y);
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(fab).toHaveAttribute("data-edge", "left");
  await expect(status).toHaveText(/Lira moved to the left edge/);
  await expect(page).toHaveURL(/\/app$/);
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-side", "left");
});

// Slice 6.10: a real worker (invite and PIN, as in worker-app.spec.ts) at a company with Lira on
// never sees Lira: the worker app has no button, and /app sends the worker back to /m.
test("a signed-in worker never sees Lira, even with Lira on for the company", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "The worker app is phone-first.");
  test.setTimeout(150_000);
  const suffix = uniqueSuffix();
  const owner = await createOwner("lira-worker", `Lira Worker Co ${suffix}`);
  const admin = adminClient();
  const client = await admin
    .from("clients")
    .insert({ organisation_id: owner.orgId, name: "Coastline Logistics" })
    .select("id")
    .single();
  const site = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, client_id: client.data!.id, name: "Apapa Warehouse 3" })
    .select("id")
    .single();
  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      employment_type: "permanent",
      start_date: "2024-03-03",
      staff_id: `LW-${suffix.slice(0, 4)}`,
      first_name: "Musa",
      last_name: "Ibrahim",
    })
    .select("id")
    .single();
  if (worker.error) throw new Error(worker.error.message);
  const mapped = await admin.from("worker_assignments").insert({
    organisation_id: owner.orgId,
    worker_id: worker.data!.id,
    site_id: site.data!.id,
    effective_from: "2024-03-03",
  });
  if (mapped.error) throw new Error(mapped.error.message);

  // The owner turns Lira on and prints the worker's invite.
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const on = await ownerClient.rpc("set_company_lira", {
    p_organisation_id: owner.orgId,
    p_enabled: true,
  });
  if (on.error) throw new Error(on.error.message);
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [worker.data!.id],
    p_sent_via: "print",
  });
  if (invite.error) throw new Error(invite.error.message);

  const phone = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill("482913");
  await w.getByLabel("Type the PIN again").fill("482913");
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, { timeout: 15_000 });
  await expect(w.getByRole("heading", { level: 1 })).toHaveText("Hello, Musa");

  for (const path of ["/m", "/m/me"]) {
    await w.goto(path);
    await expect(w.locator("main").first()).toBeVisible();
    await expect(askLira(w)).toHaveCount(0);
    await expect(w.getByTestId("lira-fab")).toHaveCount(0);
  }

  // The manager app isn't the worker's: /app sends them back to the worker app.
  await w.goto("/app");
  await expect(w).toHaveURL(/\/m$/, { timeout: 15_000 });
  await expect(w.getByTestId("lira-fab")).toHaveCount(0);
  await phone.close();
});
