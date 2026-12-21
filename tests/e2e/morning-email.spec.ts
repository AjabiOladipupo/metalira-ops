/**
 * Slice 11.14 in the browser: Settings > Your account has a Morning email switch (default on),
 * for an owner and for a line manager, at 1440px and 390px with no horizontal scroll. Switching it
 * off then on again changes what the page says, and each change is one row in the person's own
 * history (the database test covers who may and the counts; the daily run has unit tests).
 */
import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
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

async function history(orgId: string, userId: string): Promise<boolean[]> {
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ daily_email: boolean }>(
      `select daily_email from public.manager_email_preferences
       where organisation_id = $1 and user_id = $2 order by set_at, id`,
      [orgId, userId],
    );
    return rows.map((r) => r.daily_email);
  } finally {
    await db.end();
  }
}

async function switchOffAndOn(page: Page, orgId: string, userId: string) {
  await page.goto("/app/settings/account");
  const section = page.getByTestId("sign-in-way-morning-email");
  await expect(section.getByRole("heading", { name: "Morning email" })).toBeVisible(NAV);
  // On by default, with nothing stored yet.
  await expect(section).toContainText("On. Each morning we email you one list of what needs you");
  expect(await history(orgId, userId)).toEqual([]);

  await section.getByRole("button", { name: "Stop the morning email" }).click();
  await expect(section.getByRole("status")).toHaveText("Off. No morning email.", NAV);
  await expect(section).toContainText("Off. No morning email.");
  await expect(section.getByRole("button", { name: "Send me the morning email" })).toBeVisible(NAV);
  expect(await history(orgId, userId)).toEqual([false]);

  // It stays off after a reload.
  await page.reload();
  await expect(
    page
      .getByTestId("sign-in-way-morning-email")
      .getByRole("button", { name: "Send me the morning email" }),
  ).toBeVisible(NAV);

  await page
    .getByTestId("sign-in-way-morning-email")
    .getByRole("button", { name: "Send me the morning email" })
    .click();
  await expect(page.getByTestId("sign-in-way-morning-email").getByRole("status")).toHaveText(
    "On. You'll get it each morning.",
    NAV,
  );
  expect(await history(orgId, userId)).toEqual([false, true]);
}

for (const width of [1440, 390] as const) {
  test(`an owner switches the morning email off and on at ${width}px`, async ({
    browser,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-390", "One run covers both widths.");
    test.setTimeout(150_000);
    const owner = await createOwner("morning-owner", `Morning Co ${uniqueSuffix()}`);
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: { width, height: width === 390 ? 844 : 1000 },
    });
    const page = await context.newPage();
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
    await switchOffAndOn(page, owner.orgId, owner.userId);
    await expectNoHorizontalScroll(page);
    await context.close();
  });
}

test("a line manager has the same switch, for their own login only", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "One run covers both widths.");
  test.setTimeout(150_000);
  const owner = await createOwner("morning-owner2", `Morning Two ${uniqueSuffix()}`);
  const manager = await createAccount("morning-lm", "Ngozi Eze");
  await addMembership(owner.orgId, manager.userId, "line_manager");
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signInViaUi(page, manager.email, manager.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
  await switchOffAndOn(page, owner.orgId, manager.userId);
  // The owner's own choice is untouched.
  expect(await history(owner.orgId, owner.userId)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await context.close();
});
