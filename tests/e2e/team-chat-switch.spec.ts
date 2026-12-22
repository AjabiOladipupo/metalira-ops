/**
 * Slice 14.0, the team chat switch (docs/PHASE_14.md "What 14.0 built"), at 390px and 1440px: off
 * for a new company, an owner turns it on for managers, then for everyone, and it is there after a
 * reload. A super admin sees it and can't change it.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  NEEDS_SUPABASE,
  addMembership,
  createOwner,
  createAccount,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const choice = (page: Page, mode: string) =>
  page.getByTestId(`team-chat-${mode}`).filter({ visible: true });

test("an owner turns team chat on, and nobody else can", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("team-chat", `Team Chat ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/company");
  await expect(choice(page, "off")).toHaveAttribute("aria-checked", "true", NAV);

  const saved = page.getByTestId("team-chat-saved").filter({ visible: true });
  await expect(async () => {
    await choice(page, "managers").click({ timeout: 2_000 });
    await expect(saved).toHaveText("Team chat is on for managers.", { timeout: 5_000 });
  }).toPass(NAV);
  await choice(page, "everyone").click();
  await expect(saved).toHaveText("Team chat is on for everyone.", NAV);
  await page.reload();
  await expect(choice(page, "everyone")).toHaveAttribute("aria-checked", "true", NAV);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  const other = await createAccount("team-chat-super");
  await addMembership(owner.orgId, other.userId, "super_admin");
  const context = await browser.newContext();
  try {
    const second = await context.newPage();
    await signInViaUi(second, other.email, other.password);
    await expect(second).toHaveURL(/\/app/, NAV);
    await second.goto("/app/settings/company");
    await expect(choice(second, "everyone")).toBeDisabled(NAV);
    await expect(second.getByText("Only an owner can change this.").first()).toBeVisible(NAV);
  } finally {
    await context.close();
  }
});
