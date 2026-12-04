/**
 * Slice PE.1 (owner, 4 Dec 2026): "Pay so far this cycle" on the worker app's Pay page at 390px.
 * Musa Ibrahim, on ₦120,000 a month for the whole cycle, sets his PIN and opens Payslips: the
 * card shows the cycle, ₦120,000 gross, an estimated take-home below it, the label "Estimate. Your
 * payslip is final.", no days waiting, and the time it was worked out, with no sideways scroll.
 * No payslip yet, so the empty state shows under the card.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import { NEEDS_SUPABASE, createOwner, supabaseReady, uniqueSuffix } from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PIN = "573914";

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a worker sees pay so far this cycle on the Pay page at 390px", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "The worker app is a phone screen.");
  test.setTimeout(120_000);
  const admin = adminClient();
  const suffix = uniqueSuffix();
  const owner = await createOwner("pe-owner", `Harbour Guards ${suffix}`);

  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `PE-${suffix.slice(0, 4)}`,
      first_name: "Musa",
      last_name: "Ibrahim",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  expect(worker.error).toBeNull();
  const workerId = worker.data!.id;
  const rate = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: workerId,
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
    effective_from: "2025-01-06",
  });
  expect(rate.error).toBeNull();

  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [workerId],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const token = invite.data![0]!.token;

  const phone = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${token}`);
  await w.getByLabel("New PIN").fill(PIN);
  await w.getByLabel("Type the PIN again").fill(PIN);
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, { timeout: 15_000 });

  await w.goto("/m/payslips");
  const card = w.getByTestId("pay-estimate");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText("Pay so far this cycle");
  await expect(card.getByTestId("pay-estimate-period")).toContainText("pay day");
  await expect(card).toContainText("Gross pay₦120,000");
  await expect(card.getByTestId("pay-estimate-label")).toHaveText(
    "Estimate. Your payslip is final.",
  );
  await expect(card.getByTestId("pay-estimate-net")).toHaveText(/^₦\d{2,3},\d{3}/);
  await expect(card.getByTestId("pay-estimate-pending")).toHaveText(
    "No days waiting for approval.",
  );
  await expect(card.getByTestId("pay-estimate-counted")).toContainText(
    "Monthly pay counts the whole cycle",
  );
  await expect(card.getByTestId("pay-estimate-freshness")).toContainText(
    /Worked out at \d{2}:\d{2}/,
  );
  await expect(w.getByTestId("payslips-empty")).toBeVisible();
  await expectNoHorizontalScroll(w);

  // Offline: the figures stay with their time, and a refresh says it needs a connection.
  await phone.setOffline(true);
  await expect(card.getByTestId("pay-estimate-freshness")).toContainText(
    /No network\. This is the figure from \d{2}:\d{2}\./,
  );
  await card.getByRole("button", { name: "Refresh" }).click();
  await expect(card.getByTestId("pay-estimate-freshness")).toContainText("Needs a connection.");
  await expect(card.getByTestId("pay-estimate-net")).toBeVisible();
  await phone.setOffline(false);
  await phone.close();
});
