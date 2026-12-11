/**
 * Slice 7.4 in the browser: an owner sets a contract's rebill terms (10% markup) on the contract
 * page, and a rebillable ₦30,000 cost logged against the contract's site shows on Unbilled work
 * as its own line at ₦33,000, with the golden October work; a cost tagged to a person is listed
 * as not billed yet, with why. At 1440px, then 390px with no horizontal scroll. (The SQL rules,
 * roles, posting and credit notes are in tests/rls/rebillable-costs.test.ts; the pricing in
 * tests/unit/billing/rebill.test.ts.)
 */
import { expect, test, type Page } from "@playwright/test";

import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import { anonClient, pgClient } from "../rls/helpers/supabase";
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

test("a rebillable cost shows on Unbilled work at cost plus the contract's markup", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("rebill-owner", `Tidy Spaces ${uniqueSuffix()}`);
  const seed = await seedGoldenUnbilled(owner.orgId);

  // Log the costs as the owner, through the same function as the Costs screen.
  const client = anonClient();
  const signIn = await client.auth.signInWithPassword({
    email: owner.email,
    password: owner.password,
  });
  expect(signIn.error).toBeNull();
  expect(
    (await client.rpc("seed_cost_categories", { p_organisation_id: owner.orgId })).error,
  ).toBeNull();
  const { data: categories } = await client
    .from("cost_categories")
    .select("id, name")
    .eq("organisation_id", owner.orgId);
  const categoryId = categories!.find((c) => c.name === "Cleaning materials")!.id;
  const logged = await client.rpc("log_cost_entry", {
    p_organisation_id: owner.orgId,
    p_category_id: categoryId,
    p_amount_kobo: "3000000",
    p_entry_date: "2026-10-14",
    p_schedule: "one_off",
    p_tag_kind: "site",
    p_tag_id: seed.coastline.siteId,
    p_rebillable: true,
    p_description: "Radio repair at the gate",
  });
  expect(logged.error).toBeNull();
  const db = await pgClient();
  let workerId: string | undefined;
  try {
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.workers where organisation_id = $1 limit 1",
      [owner.orgId],
    );
    workerId = rows[0]?.id;
  } finally {
    await db.end();
  }
  if (workerId) {
    const person = await client.rpc("log_cost_entry", {
      p_organisation_id: owner.orgId,
      p_category_id: categoryId,
      p_amount_kobo: "1500000",
      p_entry_date: "2026-10-16",
      p_schedule: "one_off",
      p_tag_kind: "worker",
      p_tag_id: workerId,
      p_rebillable: true,
      p_description: "Uniform for one guard",
    });
    expect(person.error).toBeNull();
  }

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, NAV);

  // The contract page: at cost until terms are set.
  const contractPath = `/app/clients/${seed.coastline.clientId}/contracts/${seed.coastline.contractId}`;
  await page.goto(contractPath);
  await expect(page.getByTestId("rebill-markup")).toHaveText("None (at cost)", NAV);
  const form = page.getByRole("form", { name: "Rebill terms" });
  await form.getByLabel("Markup on costs (%)").fill("10");
  await form.getByLabel("Why you're changing it").fill("Agreed with the client");
  await form.getByRole("button", { name: "Save rebill terms" }).click();
  await expect(page.getByTestId("rebill-markup")).toHaveText("10%", NAV);
  await expect(page.getByRole("list", { name: "Rebill terms history" })).toContainText(
    "10% markup, materials not billed",
  );
  await expectNoHorizontalScroll(page);

  // Unbilled work: the golden ₦597,500 plus the cost at ₦33,000.
  await page.goto("/app/unbilled?upTo=2026-10-31");
  const card = page.getByTestId("unbilled-client-Coastline Logistics");
  await expect(card.getByTestId("unbilled-client-total")).toHaveText("₦630,500", NAV);
  await expect(card).toContainText("Radio repair at the gate");
  await expect(card).toContainText("Cost of 14 Oct 2026, ₦30,000.00 + 10%");
  if (workerId) {
    await expect(page.getByTestId("unbilled-waiting-costs")).toContainText("Uniform for one guard");
    await expect(page.getByTestId("unbilled-waiting-costs")).toContainText("Tagged to a person");
  }
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(card.getByTestId("unbilled-client-total")).toHaveText("₦630,500", NAV);
  await expectNoHorizontalScroll(page);
  await page.goto(contractPath);
  await expect(page.getByTestId("rebill-markup")).toHaveText("10%", NAV);
  await expectNoHorizontalScroll(page);
});
