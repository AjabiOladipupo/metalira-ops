/**
 * Slice PR.1 in the browser (owner, 13 Dec 2026): the owner prepares the October 2026 run for two
 * workers, filters its anomalies by kind, type and worker name (kept in the URL, with counts),
 * selects every warning shown and acknowledges them with one note, then discards the draft with
 * a reason: the run shows as discarded and the period is offered again on Payroll. At 1440px,
 * then 390px with no horizontal scroll.
 */
import { randomUUID } from "node:crypto";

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

async function seedWorkers(orgId: string): Promise<void> {
  const admin = adminClient();
  for (const [first, last] of [
    ["Musa", "Ibrahim"],
    ["Grace", "Edet"],
  ] as const) {
    const { data, error } = await admin
      .from("workers")
      .insert({
        organisation_id: orgId,
        staff_id: `PT-${randomUUID().slice(0, 6)}`,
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
  }
}

test("the owner filters anomalies, acknowledges every warning shown, then discards the draft", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("ptidy-owner", `Harbour Guards ${uniqueSuffix()}`);
  await seedWorkers(owner.orgId);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });

  await page.goto("/app/payroll");
  const create = page.getByRole("form", { name: "Prepare a payroll run" });
  await create.getByLabel("Pay period").selectOption("2026-09-20");
  await create.getByRole("button", { name: "Preview the run" }).click();
  await expect(create.getByTestId("run-preview")).toContainText("Prepares 20 Sep to 19 Oct 2026", {
    timeout: 30_000,
  });
  await create.getByRole("button", { name: "Prepare the run" }).click();
  await expect(page).toHaveURL(/\/app\/payroll\/[0-9a-f-]+\?step=gross-to-net/, {
    timeout: 30_000,
  });
  const runUrl = page.url().split("?")[0]!;

  // Anomalies: filter by kind, then by worker name; the filters stay in the URL.
  await page.goto(`${runUrl}?step=anomalies`);
  const filters = page.getByRole("form", { name: "Filter anomalies" });
  const shown = page.getByTestId("anomalies-shown");
  await expect(shown).toContainText(/Showing (\d+) of \1/);
  const total = Number((await shown.textContent())!.match(/of (\d+)/)![1]);
  expect(total).toBeGreaterThan(1);

  await filters.getByLabel("Kind").selectOption("to_acknowledge");
  await filters.getByRole("button", { name: "Filter" }).click();
  await expect(page).toHaveURL(/sev=to_acknowledge/);
  await expect(filters.getByLabel("Kind").locator("option:checked")).toHaveText(
    /^To acknowledge \(\d+\)$/,
  );

  await filters.getByLabel("Worker name").fill("musa");
  await filters.getByRole("button", { name: "Filter" }).click();
  await expect(page).toHaveURL(/who=musa/);
  await expect(filters.getByLabel("Worker name")).toHaveValue("musa");
  const ack = page.getByRole("form", { name: "Acknowledge anomalies" });
  const items = ack.getByTestId("anomaly");
  await expect(items.first()).toContainText("Musa Ibrahim");
  const musaCount = await items.count();
  expect(musaCount).toBeGreaterThan(0);
  for (let i = 0; i < musaCount; i += 1) await expect(items.nth(i)).toContainText("Musa Ibrahim");
  await expect(shown).toContainText(`Showing ${musaCount} of ${total}`);

  // A type filter narrows further; Clear filters shows everything again.
  const typeOption = filters.getByLabel("Type").locator("option").nth(1);
  const typeValue = await typeOption.getAttribute("value");
  await filters.getByLabel("Type").selectOption(typeValue!);
  await filters.getByRole("button", { name: "Filter" }).click();
  await expect(page).toHaveURL(new RegExp(`type=${typeValue}`));
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/sev=|who=|type=/);
  await expect(shown).toContainText(`Showing ${total} of ${total}`);

  // Only warnings waiting to be acknowledged: select all shown, one note, acknowledge.
  await filters.getByLabel("Kind").selectOption("to_acknowledge");
  await filters.getByRole("button", { name: "Filter" }).click();
  await expect(page).toHaveURL(/sev=to_acknowledge/);
  await expect(filters.getByLabel("Kind")).toHaveValue("to_acknowledge");
  await expect(items.first()).toBeVisible();
  const open = await page
    .getByRole("form", { name: "Acknowledge anomalies" })
    .getByTestId("anomaly")
    .count();
  await ack.getByRole("button", { name: /^Select all shown/ }).click();
  await expect(ack.getByTestId("anomalies-selected")).toHaveText(`${open} of ${open} selected`);
  await ack.getByLabel("Note (optional)").fill("Checked with the site supervisors");
  await ack.getByRole("button", { name: `Acknowledge selected (${open})` }).click();
  await expect(ack.getByRole("status")).toContainText(
    `${open} ${open === 1 ? "anomaly" : "anomalies"} acknowledged`,
    { timeout: 15_000 },
  );
  await expect(
    page.getByRole("heading", { level: 2, name: /^0 of \d+ anomalies to acknowledge/ }),
  ).toBeVisible();

  // 390px: the filters and the list fit.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${runUrl}?step=anomalies&sev=acknowledged`);
  await expect(shown).toContainText(`Showing ${open} of ${total}`);
  await expectNoHorizontalScroll(page);
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Discard the draft with a reason, previewed first.
  await page.goto(`${runUrl}?step=period`);
  await page.getByTestId("discard-draft").getByText("Discard this draft").first().click();
  const discard = page.getByRole("form", { name: "Discard this draft" });
  await discard.getByLabel("Reason").fill("Prepared before the October timesheets were approved");
  await discard.getByRole("button", { name: "Discard this draft" }).click();
  await expect(discard.getByTestId("run-preview")).toContainText(
    "Discards the regular draft for 20 Sep to 19 Oct 2026",
    { timeout: 30_000 },
  );
  await discard.getByRole("button", { name: "Confirm and discard" }).click();
  await expect(page.getByTestId("discarded-note")).toContainText(
    "Prepared before the October timesheets were approved",
    { timeout: 15_000 },
  );
  await expect(page.getByText("Discarded").first()).toBeVisible();

  // The period is offered again on Payroll.
  await page.goto("/app/payroll");
  await expect(
    page
      .getByRole("form", { name: "Prepare a payroll run" })
      .getByLabel("Pay period")
      .locator('option[value="2026-09-20"]'),
  ).toHaveCount(1);
  await expectNoHorizontalScroll(page);
});
