/**
 * Slice 12.9 in the browser: the owner switches clocking in off for a department in Settings >
 * Who clocks in. The check names the person paid by the day, and nothing can be saved until that
 * is settled; then it saves, the person's page says which setting decides, and that person's
 * phone has no clock-in or shifts (leave and payslips stay). At 390px and 1440px.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PIN = "482913";

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function addWorker(
  orgId: string,
  departmentId: string,
  first: string,
  last: string,
  pay: Record<string, number | string>,
): Promise<string> {
  const admin = adminClient();
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `AG-${randomUUID().slice(0, 6)}`,
      first_name: first,
      last_name: last,
      employment_type: "permanent",
      department_id: departmentId,
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const rate = await admin.from("pay_rates").insert({
    organisation_id: orgId,
    worker_id: data.id,
    effective_from: "2025-01-06",
    ...pay,
  } as never);
  if (rate.error) throw new Error(rate.error.message);
  return data.id;
}

test("a department that doesn't clock in has no clock or shifts on the phone", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const owner = await createOwner("attgroup-owner", `Riverside Foods ${uniqueSuffix()}`);
  const admin = adminClient();
  const dept = await admin
    .from("departments")
    .insert({ organisation_id: owner.orgId, name: "Head office team" })
    .select("id")
    .single();
  if (dept.error) throw new Error(dept.error.message);
  const musa = await addWorker(owner.orgId, dept.data.id, "Musa", "Ibrahim", {
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
  });
  const grace = await addWorker(owner.orgId, dept.data.id, "Grace", "Edet", {
    pay_type: "daily",
    daily_rate_kobo: 700_000,
  });

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/settings/attendance");
  await expect(page.getByTestId("attendance-off-today").filter({ visible: true })).toHaveText(
    "Everyone clocks in.",
    { timeout: 30_000 },
  );
  await expectNoHorizontalScroll(page);
  const row = page
    .getByTestId("attendance-group")
    .filter({ visible: true })
    .filter({ hasText: "Head office team" });
  await row.getByText("Change", { exact: true }).click();
  const form = page.getByRole("form", { name: "Clocking in: Head office team" });
  await form.getByRole("button", { name: "Check" }).click();
  const preview = form.getByTestId("attendance-preview");
  await expect(preview).toContainText("Grace Edet", { timeout: 30_000 });
  await expect(preview).toContainText("This can't be saved yet");
  await expect(form.getByRole("button", { name: "Confirm and save" })).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  // Grace always clocks in: her own setting comes first.
  await page.goto(`/app/people/${grace}?tab=time`);
  await page.getByText("Change for this person").filter({ visible: true }).click();
  const own = page.getByRole("form", { name: "Clocking in: Grace Edet" });
  await own.getByLabel("Clocking in", { exact: true }).selectOption("on");
  await own.getByRole("button", { name: "Check" }).click();
  await own.getByRole("button", { name: "Confirm and save" }).click();
  const state = page.getByTestId("attendance-state").filter({ visible: true });
  await expect(state).toContainText("their own setting", { timeout: 30_000 });

  await page.goto("/app/settings/attendance");
  await row.getByText("Change", { exact: true }).click();
  await form.getByRole("button", { name: "Check" }).click();
  await expect(preview).toContainText("Musa Ibrahim", { timeout: 30_000 });
  await form.getByRole("button", { name: "Confirm and save" }).click();
  await expect(page.getByTestId("attendance-off-today").filter({ visible: true })).toContainText(
    "Musa Ibrahim",
    { timeout: 30_000 },
  );
  await expect(row).toContainText("Doesn't clock in");

  await page.goto(`/app/people/${musa}?tab=time`);
  await expect(state).toContainText("their department, Head office team", { timeout: 30_000 });

  // Musa's phone.
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [musa],
    p_sent_via: "print",
  });
  if (invite.error) throw new Error(invite.error.message);
  const phone = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill(PIN);
  await w.getByLabel("Type the PIN again").fill(PIN);
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, { timeout: 15_000 });
  const nav = w.getByRole("navigation", { name: "Worker menu" });
  await expect(nav.getByRole("link")).toHaveText(["Home", "Leave", "Payslips", "Me"], {
    timeout: 30_000,
  });
  const shortcuts = w.getByRole("navigation", { name: "Shortcuts" });
  await expect(shortcuts.getByRole("link", { name: "Leave" })).toBeVisible();
  await expect(shortcuts.getByRole("link", { name: "My shifts" })).toHaveCount(0);
  await expectNoHorizontalScroll(w);
  // A saved link still opens, and says why there is nothing to do.
  await w.goto("/m/clock");
  await expect(w.getByText(/You don't need to clock in/)).toBeVisible({ timeout: 30_000 });
  await w.goto("/m/shifts");
  await expect(w.getByTestId("shifts-off")).toBeVisible({ timeout: 30_000 });
  await phone.close();
});
