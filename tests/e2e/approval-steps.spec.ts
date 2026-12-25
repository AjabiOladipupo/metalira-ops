/**
 * Slice 4.2a: the extra approval step, at 390px and 1440px. The owner adds it in Settings, HR is
 * told to wait, the chosen Finance person approves from the inbox, then HR approves.
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "@/lib/dates";

import {
  adminClient,
  anonClient,
  insertMembership,
  markPasswordTrusted,
} from "../rls/helpers/supabase";
import {
  createAccount,
  createOwner,
  NEEDS_SUPABASE,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

/** Leave starts today or later, inside this year, and needs a working day: skip a weekend. */
function firstWorkingDay() {
  let day = lagosToday();
  while ([0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())) day = addDays(day, 1);
  const last = `${day.slice(0, 4)}-12-31`;
  return { start: day, end: addDays(day, 3) > last ? last : addDays(day, 3) };
}

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
const SHOTS = process.env.APPROVAL_SHOTS;

async function check(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (SHOTS) {
    await page.waitForTimeout(800);
    const width = page.viewportSize()!.width;
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
}

test("an extra approval step holds HR's approval until it is given", async ({
  page,
  browser,
  baseURL,
  viewport,
}, testInfo) => {
  test.setTimeout(240_000);
  const admin = adminClient();
  const owner = await createOwner(
    `steps-${testInfo.project.name}`,
    `Palmgrove Foods ${uniqueSuffix()}`,
  );
  const finance = await createAccount(`steps-fin-${testInfo.project.name}`);
  const hr = await createAccount(`steps-hr-${testInfo.project.name}`);
  for (const [user, role] of [
    [finance, "finance"],
    [hr, "hr"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.userId,
      role,
    });
    expect(error).toBeNull();
  }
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
  const preset = await client.rpc("apply_leave_preset", {
    p_organisation_id: owner.orgId,
    p_preset: "B",
  });
  expect(preset.error).toBeNull();

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/settings/approvals");
  const leaveStep = page.getByRole("form", { name: "Leave" }).filter({ visible: true });
  await expect(leaveStep).toBeVisible(NAV);
  // A tap before the page is ready does nothing: tap again.
  await expect(async () => {
    await leaveStep.getByRole("checkbox").check();
    await leaveStep.getByRole("combobox").first().selectOption({ label: "Finance" });
    await leaveStep.getByRole("button", { name: /Save/ }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible({
      timeout: 5_000,
    });
  }).toPass({ timeout: 40_000 });
  await expect(leaveStep.getByRole("combobox").first()).toHaveValue("role:finance", NAV);
  await check(page, "1-settings");

  const annual = await admin
    .from("leave_types")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("code", "annual")
    .single();
  const email = `e2e-steps-${uniqueSuffix()}@example.test`;
  const password = `${uniqueSuffix()}-Pass1`;
  const login = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(login.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: owner.orgId,
    user_id: login.data.user!.id,
    role: "worker",
    worker_id: person.data!.id,
  });
  expect(membership.error).toBeNull();
  await markPasswordTrusted(login.data.user!.id);
  const worker = anonClient();
  expect((await worker.auth.signInWithPassword({ email, password })).error).toBeNull();
  const asked = await worker.rpc("request_leave", {
    p_organisation_id: owner.orgId,
    p_leave_type_id: annual.data!.id,
    p_start_date: firstWorkingDay().start,
    p_end_date: firstWorkingDay().end,
  });
  expect(asked.error).toBeNull();
  const request = await admin
    .from("leave_requests")
    .select("id")
    .eq("worker_id", person.data!.id)
    .single();
  const id = request.data!.id;
  const first = await client.rpc("decide_leave_line_manager", {
    p_organisation_id: owner.orgId,
    p_request_id: id,
    p_decision: "approved",
  });
  expect(first.error).toBeNull();

  async function other(user: { email: string; password: string }) {
    const context = await browser.newContext({ baseURL, viewport });
    const p = await context.newPage();
    await signInViaUi(p, user.email, user.password);
    await expect(p).toHaveURL(/\/app/, NAV);
    return p;
  }

  const hrPage = await other(hr);
  await hrPage.goto(`/app/leave/${id}`);
  await expect(hrPage.getByTestId("extra-waiting")).toBeVisible(NAV);
  await expect(hrPage.getByRole("button", { name: "Approve" })).toBeDisabled();
  await check(hrPage, "2-hr-waits");

  const financePage = await other(finance);
  await financePage.goto("/app/inbox");
  await expect(financePage.getByRole("main")).toContainText("Musa Ibrahim", NAV);
  await check(financePage, "3-inbox");
  await expect(async () => {
    await financePage
      .getByRole("button", { name: "Approve" })
      .filter({ visible: true })
      .click({ timeout: 2_000 });
    await expect(financePage.getByRole("main")).not.toContainText("Musa Ibrahim", {
      timeout: 5_000,
    });
  }).toPass({ timeout: 30_000 });

  await hrPage.reload();
  await expect(hrPage.getByTestId("extra-waiting")).toHaveCount(0, NAV);
});
