/**
 * Slice 12.7 in the browser: at one of the company's own premises the owner lets the rota decide
 * working days for pay. The check says who it reaches and that no payroll has been released to
 * compare with; then it saves, the page says so, and the pay run for that cycle names the place.
 * HR's colleague in operations sees the setting and can't change it. At 390px and 1440px.
 */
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

test.skip(!supabaseReady, NEEDS_SUPABASE);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a place counts working days by the rota, and the pay run says so", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const owner = await createOwner("rotapay-owner", `Ikeja Foods ${uniqueSuffix()}`);
  const admin = adminClient();
  const site = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, kind: "office", name: "Ikeja shop" })
    .select("id")
    .single();
  if (site.error) throw new Error(site.error.message);

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto(`/app/settings/offices/${site.data.id}`);
  const state = page.getByTestId("office-pay-state").filter({ visible: true });
  await expect(state).toContainText("Usual days", { timeout: 30_000 });
  await page
    .getByText("Change how working days count", { exact: true })
    .filter({ visible: true })
    .click();
  const form = page.getByRole("form", { name: "How do working days count here?" });
  await form.getByLabel("How do working days count here?").selectOption("rota");
  // The first choice is this pay cycle.
  await form.getByLabel("From the pay cycle").selectOption({ index: 0 });
  await form.getByRole("button", { name: "Check" }).click();
  const preview = form.getByTestId("office-pay-preview");
  await expect(preview).toContainText("a day with a shift is a working day", { timeout: 30_000 });
  await expect(form.getByTestId("pay-rule-effect")).toContainText(
    "No payroll has been released yet",
  );
  await expectNoHorizontalScroll(page);
  // Changing a choice goes back to checking.
  await form.getByLabel("How do working days count here?").selectOption("usual");
  await expect(preview).toHaveCount(0);
  await form.getByRole("button", { name: "Check" }).click();
  await expect(form.getByRole("alert")).toContainText("already how working days count", {
    timeout: 30_000,
  });
  await form.getByLabel("How do working days count here?").selectOption("rota");
  await form.getByRole("button", { name: "Check" }).click();
  await expect(preview).toBeVisible({ timeout: 30_000 });
  // The owner is this company's only approver, so the check asks them to say they know.
  const known = form.getByRole("checkbox");
  if ((await known.count()) > 0) await known.check();
  await form.getByRole("button", { name: "Confirm and save" }).click();
  await expect(state).toContainText("The rota since", { timeout: 30_000 });
  await expectNoHorizontalScroll(page);

  // The pay run for this cycle names the place.
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const rule = await client
    .from("office_pay_rules")
    .select("effective_from")
    .eq("site_id", site.data.id)
    .single();
  if (rule.error) throw new Error(rule.error.message);
  const run = await client.rpc("create_payroll_run", {
    p_organisation_id: owner.orgId,
    p_period_start: rule.data.effective_from,
  } as never);
  if (run.error) throw new Error(run.error.message);
  const made = run.data as unknown as { id?: string; run_id?: string } | string;
  const runId = typeof made === "string" ? made : (made.run_id ?? made.id);
  await page.goto(`/app/payroll/${runId}`);
  const panel = page.getByTestId("rota-offices").filter({ visible: true });
  await expect(panel).toContainText("Ikeja shop", { timeout: 30_000 });
  await expectNoHorizontalScroll(page);

  // An operations manager sees it and can't change it.
  const ops = await createAccount("rotapay-ops");
  await addMembership(owner.orgId, ops.userId, "ops_manager");
  const other = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: page.viewportSize(),
  });
  const o = await other.newPage();
  await signInViaUi(o, ops.email, ops.password);
  await expect(o).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await o.goto(`/app/settings/offices/${site.data.id}`);
  await expect(o.getByTestId("office-pay-state").filter({ visible: true })).toContainText(
    "The rota since",
    { timeout: 30_000 },
  );
  await expect(o.getByText("Change how working days count", { exact: true })).toHaveCount(0);
  await other.close();
});
