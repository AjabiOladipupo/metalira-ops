/**
 * Slice 12.4 in the browser: the owner says one of two people isn't paid through Metalira from the
 * last finished pay cycle, with a reason; the run they prepare for it lists that person by name
 * with the reason and pays the other only; their page then shows it. At 1440px, then 390px with no
 * horizontal scroll.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { lagosToday } from "@/lib/dates";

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

async function addWorker(orgId: string, first: string, last: string): Promise<string> {
  const admin = adminClient();
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `PX-${randomUUID().slice(0, 6)}`,
      first_name: first,
      last_name: last,
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const rate = await admin.from("pay_rates").insert({
    organisation_id: orgId,
    worker_id: data.id,
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
    effective_from: "2025-01-06",
  });
  if (rate.error) throw new Error(rate.error.message);
  return data.id;
}

/** The start of the last finished pay cycle (from the 20th, the default pay day settings). */
function lastCycleStart(): string {
  const [y, m, d] = lagosToday().split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - (d >= 20 ? 2 : 3), 20)).toISOString().slice(0, 10);
}

/** The same day `n` months on. */
function shiftMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
}

test("someone paid elsewhere is left out of the run and listed by name with the reason", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("pexcl-owner", `Riverside Foods ${uniqueSuffix()}`);
  const musa = await addWorker(owner.orgId, "Musa", "Ibrahim");
  await addWorker(owner.orgId, "Grace", "Edet");
  const start = lastCycleStart();

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto(`/app/people/${musa}?tab=pay`);
  const state = page.getByTestId("pay-exclusion-state").filter({ visible: true });
  await expect(state).toContainText("Paid here in the pay cycle", { timeout: 30_000 });
  await page.getByText("Stop paying them here").filter({ visible: true }).click();
  const form = page.getByRole("form", { name: "Not paid through Metalira" });
  await form.getByLabel("From the pay cycle").selectOption(start);
  await form.getByLabel("Reason").fill("Paid by the head office");
  await form.getByRole("button", { name: "Check: not paid here" }).click();
  await expect(form.getByTestId("tax-record-preview")).toContainText(
    "Musa Ibrahim isn't paid through Metalira",
    { timeout: 30_000 },
  );
  await form.getByRole("button", { name: "Confirm and save" }).click();
  await expect(state).toContainText("Paid by the head office", { timeout: 30_000 });
  await expect(page.getByText("Pay them here again").filter({ visible: true })).toBeVisible();

  await page.goto("/app/payroll");
  const create = page.getByRole("form", { name: "Prepare a payroll run" });
  await create.getByLabel("Pay period").selectOption(start);
  await create.getByRole("button", { name: "Preview the run" }).click();
  const preview = create.getByTestId("run-preview");
  await expect(preview).toContainText("1 person not paid here", { timeout: 30_000 });
  await expect(preview).toContainText("for 1 worker");
  await create.getByRole("button", { name: "Prepare the run" }).click();
  await expect(page).toHaveURL(/\/app\/payroll\/[0-9a-f-]+/, { timeout: 30_000 });
  const left = page.getByTestId("left-out").filter({ visible: true });
  await expect(left).toContainText("1 person not paid here", { timeout: 30_000 });
  await expect(left).toContainText("Musa Ibrahim");
  await expect(left).toContainText("Paid by the head office");

  // The approval step says it too, on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${page.url().split("?")[0]}?step=submit`);
  await expect(left).toContainText("Musa Ibrahim", { timeout: 30_000 });
  await expectNoHorizontalScroll(page);
  await page.goto(`/app/people/${musa}?tab=pay`);
  await expect(state).toContainText("Not paid here", { timeout: 30_000 });
  await expectNoHorizontalScroll(page);

  // A return planned for the next cycle doesn't take the choice away (12.4 review): both changes are
  // still offered, and a return can start from every cycle they're out in, the paid one included.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/app/people/${musa}?tab=pay`);
  const next = shiftMonths(start, 2);
  await page.getByText("Pay them here again").filter({ visible: true }).click();
  const again = page.getByRole("form", { name: "Paid here again" });
  await again.getByLabel("From the pay cycle").selectOption(next);
  await again.getByLabel("Reason").fill("Moving back");
  await again.getByRole("button", { name: "Check: paid here again" }).click();
  await expect(again.getByTestId("tax-record-preview")).toContainText(
    "paid through Metalira again",
    {
      timeout: 30_000,
    },
  );
  await again.getByRole("button", { name: "Confirm and save" }).click();
  await expect(state).toContainText("Later: Paid here again", { timeout: 30_000 });
  await expect(page.getByText("Stop paying them here").filter({ visible: true })).toBeVisible();
  // The form stays open after a save: start from a fresh page.
  await page.reload();
  await page.getByText("Pay them here again").filter({ visible: true }).click();
  await expect(again.getByLabel("From the pay cycle").locator("option")).toHaveCount(2);
  await again.getByLabel("From the pay cycle").selectOption(start);
  await again.getByLabel("Reason").fill("Never moved after all");
  await again.getByRole("button", { name: "Check: paid here again" }).click();
  await expect(again.getByTestId("tax-record-preview")).toContainText(
    "paid through Metalira again",
    {
      timeout: 30_000,
    },
  );
  await again.getByRole("button", { name: "Confirm and save" }).click();
  await expect(state).toContainText("Paid here in the pay cycle", { timeout: 30_000 });
  await expect(page.getByText("Pay them here again")).toHaveCount(0);
});
