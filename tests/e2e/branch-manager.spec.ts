/**
 * Slice 4.3c: an owner limits an operations manager on Settings, Team; the manager, who has
 * two-step sign-in on, signs in with the password and the code, lands on their branches and can
 * open nothing under /app. At 390 wide.
 */
import { expect, test, type Page } from "@playwright/test";

import { pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  latestEmailTo,
  signInViaUi,
  supabaseReady,
} from "./helpers/auth";
import { totpCode } from "./helpers/totp";

test.skip(!supabaseReady, NEEDS_SUPABASE);
test.use({ viewport: { width: 390, height: 844 } });

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function turnOnTwoStep(page: Page, email: string): Promise<string> {
  await page.goto("/app/settings/account");
  await page.getByRole("button", { name: "Email me a code" }).click();
  const box = page.getByRole("textbox", { name: "8-digit code from your email" });
  await expect(box).toBeVisible();
  await expect
    .poll(async () => (await latestEmailTo(email)).subject, { timeout: 30_000 })
    .toMatch(/code to turn on two-step/);
  const digits = /\b(\d{4}) (\d{4})\b/.exec((await latestEmailTo(email)).text)!;
  await box.fill(`${digits[1]} ${digits[2]}`);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Set up my phone" }).click();
  const secret = (await page.getByTestId("two-step-key").textContent())!.trim();
  await page.getByRole("textbox", { name: "6-digit code" }).fill(totpCode(secret));
  await page.getByRole("button", { name: "Turn on", exact: true }).click();
  await expect(page.getByTestId("two-step-section")).toContainText("On. After your password", {
    timeout: 15_000,
  });
  return secret;
}

test("an owner limits a manager, who then sees their branch and nothing else", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("bm-owner", "Branches Co");
  const manager = await createAccount("bm-ops", "Tunde Branch");
  await addMembership(owner.orgId, manager.userId, "ops_manager");
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.sites (organisation_id, name, kind) values ($1, 'Ikeja', 'office')`,
      [owner.orgId],
    );
  } finally {
    await db.end();
  }

  const theirs = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  await signInViaUi(theirs, manager.email, manager.password);
  await expect(theirs).toHaveURL(/\/app$/, { timeout: 15_000 });
  const secret = await turnOnTwoStep(theirs, manager.email);
  await theirs.context().clearCookies();

  const mine = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  await signInViaUi(mine, owner.email, owner.password);
  await expect(mine).toHaveURL(/\/app$/, { timeout: 15_000 });
  await mine.goto("/app/settings/team");
  const form = mine.getByRole("form", { name: /for Tunde Branch/ });
  await form.getByRole("checkbox", { name: "Ikeja" }).check();
  await form.getByRole("button", { name: /^Limit to these/ }).click();
  await expect(form.getByRole("status")).toContainText("Every owner is emailed", {
    timeout: 15_000,
  });
  await noSidewaysScroll(mine);

  await signInViaUi(theirs, manager.email, manager.password);
  await expect(theirs).toHaveURL(/\/two-step/, { timeout: 15_000 });
  await theirs
    .getByRole("textbox", { name: "6-digit code" })
    .fill(totpCode(secret, Date.now() + 30_000));
  await theirs.getByRole("button", { name: "Continue" }).click();
  await expect(theirs).toHaveURL(/\/branch$/, { timeout: 15_000 });
  for (const [link, heading] of [
    ["Today", /clocked in today/],
    ["Rota", /Ikeja, week of/],
    ["Hours", /waiting/],
    ["Leave", /wait/],
    ["Staff", /at your branches/],
  ] as const) {
    await theirs.getByRole("link", { name: link, exact: true }).click();
    await expect(
      theirs.getByRole("heading", { name: heading }).filter({ visible: true }),
    ).toBeVisible({ timeout: 15_000 });
    await noSidewaysScroll(theirs);
  }
  for (const path of ["/app", "/app/settings/team", "/app/payroll", "/app/invoices"]) {
    await theirs.goto(path);
    await expect(theirs).toHaveURL(/\/branch$/, { timeout: 15_000 });
  }
});
