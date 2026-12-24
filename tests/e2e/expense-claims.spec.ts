/**
 * Slice 3.2: expense claims, at 390px and 1440px.
 * - Off until the owner switches them on.
 * - A worker sends a receipt from their phone; it waits for approval.
 * - The owner approves it: the worker sees "Approved, waiting to be paid with salary" and nothing
 *   says it was paid; the claim is in Costs.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  createOwner,
  NEEDS_SUPABASE,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };
const SHOTS = process.env.EXPENSE_SHOTS;

async function check(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (SHOTS) {
    // Let the page finish fading in.
    await page.waitForTimeout(800);
    const width = page.viewportSize()!.width;
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
}

test("expense claims: switched on, sent from the phone, approved and in Costs", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  const admin = adminClient();
  const owner = await createOwner(
    `claims-${testInfo.project.name}`,
    `Palmgrove Foods ${uniqueSuffix()}`,
  );
  const person = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: "PF-0001",
      first_name: "Musa",
      last_name: "Ibrahim",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(person.error).toBeNull();
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/expenses");
  await expect(page.getByText("Expense claims are off.")).toBeVisible(NAV);
  await page.goto("/app/settings/expenses");
  const on = page.getByLabel("Take expense claims in the app");
  // A tap before the page is ready does nothing: tap again.
  await expect(async () => {
    await on.check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible({
      timeout: 4_000,
    });
  }).toPass({ timeout: 30_000 });
  await check(page, "1-settings");

  const invite = await client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [person.data!.id],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const phone = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill("482913");
  await w.getByLabel("Type the PIN again").fill("482913");
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m(\/)?$/, NAV);

  await w.goto("/m/expenses");
  await w.getByRole("button", { name: "New claim" }).click(NAV);
  const form = w.getByTestId("expense-form");
  // A small picture drawn in the browser stands in for the receipt.
  const png = await w.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 60;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#333";
    context.fillRect(5, 5, 30, 50);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  await form.getByLabel("Photo of the receipt").setInputFiles({
    name: "receipt.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await form.getByLabel("Amount (₦)").fill("4,500");
  await form.getByLabel("Date on the receipt").fill(new Date().toISOString().slice(0, 10));
  await form.getByLabel("What kind").selectOption({ label: "Transport" });
  await form.getByLabel("What it was for").fill("Bus to Apapa");
  await check(w, "2-claim");
  await form.getByRole("button", { name: "Send claim" }).click();
  const mine = w.getByTestId("my-expenses");
  await expect(mine).toContainText("₦4,500", NAV);
  await expect(mine).toContainText("Waiting for the line manager");

  await page.goto("/app/expenses");
  const card = page.getByTestId("expense-claim").filter({ visible: true });
  await expect(card).toContainText("Musa Ibrahim", NAV);
  await check(page, "3-to-approve");
  await expect(async () => {
    await card.getByRole("checkbox", { name: /business expense/ }).check({ timeout: 2_000 });
    await card.getByRole("button", { name: "Approve" }).click({ timeout: 2_000 });
    await expect(page.getByText("No claims are waiting.")).toBeVisible({ timeout: 4_000 });
  }).toPass({ timeout: 30_000 });
  await page.goto("/app/expenses?list=approved");
  await expect(card).toContainText("Approved, waiting to be paid with salary", NAV);
  await check(page, "4-approved");

  await w.reload();
  await expect(mine).toContainText("Approved, waiting to be paid with salary", NAV);
  await check(w, "5-mine");

  await page.goto("/app/costs");
  await expect(page.getByText("Expense claim, transport, Musa Ibrahim").first()).toBeVisible(NAV);
  await phone.close();
});
