/**
 * Slice U.5: an owner named as a worker's line manager sees that worker on My team, and nobody
 * else from the company (the live pilot's "No one reports to you yet"), at 1440px and 390px.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function seed() {
  const admin = adminClient();
  const suffix = uniqueSuffix();
  const owner = await createOwner("lma-owner", `Head Office Co ${suffix}`);
  const membership = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", owner.userId)
    .single();
  if (membership.error) throw new Error(membership.error.message);
  const add = async (first: string, last: string, lineManager: string | null) => {
    const { error } = await admin.from("workers").insert({
      organisation_id: owner.orgId,
      staff_id: `HO-${first.slice(0, 3).toUpperCase()}-${suffix.slice(-4)}`,
      first_name: first,
      last_name: last,
      job_title: "Accounts officer",
      employment_type: "permanent",
      start_date: "2025-01-06",
      line_manager_membership_id: lineManager,
    });
    if (error) throw new Error(error.message);
  };
  await add("Adaeze", "Nwosu", membership.data.id);
  await add("Tunde", "Bakare", null);
  return owner;
}

for (const width of [1440, 390] as const) {
  test(`an owner named as line manager sees their reportee on My team at ${width}px`, async ({
    browser,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-390", "One run covers both widths.");
    test.setTimeout(120_000);
    const owner = await seed();
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: { width, height: width === 390 ? 844 : 1000 },
    });
    const page = await context.newPage();
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

    await page.goto("/app/team");
    await expect(page.getByRole("heading", { name: "1 person reports to you" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Adaeze Nwosu/ }).first()).toBeVisible();
    await expect(page.getByText("Tunde Bakare")).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await context.close();
  });
}
