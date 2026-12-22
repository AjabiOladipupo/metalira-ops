/**
 * Slice 13.9 in the browser: the Pay staff dashboard over a run still open. The answer, the run's
 * next step, filters in the address, cards, charts with their tables, and everything the page had
 * before, at 1440px and 390px. (The sums: tests/unit/payroll/dashboard.test.tsx; who reads what:
 * tests/rls/pay-dashboard.test.ts.)
 */
import { expect, test, type Page } from "@playwright/test";

import { seedSubmittedRun } from "../rls/helpers/payout";
import { giveRuleSetV1 } from "../rls/helpers/rule-sets";
import { adminClient, anonClient, pgClient, type TenantUser } from "../rls/helpers/supabase";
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

const wide = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("Pay staff answers first, filters by department and keeps every tool", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const admin = adminClient();
  const account = await createOwner("pdash-owner", `Lagoon Facility ${uniqueSuffix()}`);
  const finance = await createAccount("pdash-fin", "Adaeze Okafor");
  await addMembership(account.orgId, finance.userId, "finance");
  await giveRuleSetV1(admin, account.orgId);
  const client = anonClient();
  const signedIn = await client.auth.signInWithPassword({
    email: account.email,
    password: account.password,
  });
  expect(signedIn.error).toBeNull();
  const owner = { id: account.userId, email: account.email, orgId: account.orgId, client };
  const { runId, workers } = await seedSubmittedRun(admin, owner as unknown as TenantUser, {
    count: 3,
  });
  const dept = await admin
    .from("departments")
    .insert({ organisation_id: account.orgId, name: "Operations" })
    .select("id")
    .single();
  expect(dept.error).toBeNull();
  const moved = await admin
    .from("workers")
    .update({ department_id: dept.data!.id })
    .in("id", [workers[0]!.workerId, workers[1]!.workerId]);
  expect(moved.error).toBeNull();

  const phone = info.project.name === "mobile-390";
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 });
  await signInViaUi(page, account.email, account.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/payroll");

  await expect(
    page
      .getByText("Estimate: October 2026 pay is ₦360,000 for 3 people.")
      .filter({ visible: true }),
  ).toBeVisible({ timeout: 20_000 });
  // The run and its next step, before the figures.
  const open = page.getByTestId("open-runs").filter({ visible: true });
  await expect(open).toContainText("Waiting for Finance to approve");
  await expect(open.getByRole("link", { name: "October 2026: Main run" })).toHaveAttribute(
    "href",
    `/app/payroll/${runId}`,
  );
  await expect(page.getByTestId("card-total-pay")).toContainText("₦360,000.00");
  await expect(page.getByTestId("card-total-pay")).toContainText("Estimate");
  await expect(page.getByTestId("card-paye-pension")).toContainText("₦67,800.00");
  await expect(page.getByTestId("card-change")).toContainText("Not compared");
  const byDepartment = page.getByTestId("chart-by-department");
  await byDepartment.getByText("Show as a table").click();
  await expect(byDepartment.getByRole("row", { name: /Operations/ })).toContainText("₦240,000.00");
  await expect(byDepartment.getByRole("row", { name: /No department/ })).toContainText(
    "₦120,000.00",
  );

  // The filter narrows everything, and lives in the address.
  await page.getByTestId("filter-department").click();
  await page.getByRole("menuitem", { name: "Operations" }).click();
  await expect(page).toHaveURL(new RegExp(`dept=${dept.data!.id}`));
  await expect(page.getByTestId("card-total-pay").filter({ visible: true })).toContainText(
    "₦240,000.00",
  );
  expect(await wide(page)).toBeLessThanOrEqual(0);

  // What the page had is still on it.
  await expect(
    page.getByRole("form", { name: "Prepare a payroll run" }).filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByTestId("new-off-cycle").filter({ visible: true })).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Payroll runs" }).filter({ visible: true }),
  ).toContainText("Waiting for approval");

  // A month with no run says so and keeps the list.
  await page.goto("/app/payroll?month=2026-08");
  await expect(
    page.getByText("No pay run counts in August 2026 yet.").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Payroll runs" }).filter({ visible: true }),
  ).toBeVisible();

  // Another company's department and a month that doesn't exist: every department, newest month.
  const other = await createOwner("pdash-other", `Eko Clean ${uniqueSuffix()}`);
  const theirs = await admin
    .from("departments")
    .insert({ organisation_id: other.orgId, name: "Their department" })
    .select("id")
    .single();
  expect(theirs.error).toBeNull();
  await page.goto(`/app/payroll?dept=${theirs.data!.id}&month=9999-99`);
  await expect(page.getByTestId("filter-month").filter({ visible: true })).toContainText("Oct");
  await expect(page.getByTestId("filter-department").filter({ visible: true })).toContainText(
    "All departments",
  );
  await expect(page.getByTestId("card-total-pay").filter({ visible: true })).toContainText(
    "₦360,000.00",
  );
  await expect(page.locator("main")).not.toContainText("Their department");
});

test("a company with more than 60 runs sees the newest 60, then all of them", async ({ page }) => {
  const account = await createOwner("pdash-many", `Harbour Guard ${uniqueSuffix()}`);
  await giveRuleSetV1(adminClient(), account.orgId);
  const db = await pgClient();
  await db.query(
    `insert into public.payroll_runs (organisation_id, rule_set_id, prepared_by, kind, status,
       period_start, period_end, pay_date)
     select $1, (select id from public.tax_rule_sets where organisation_id = $1 limit 1), $2,
       'regular', 'draft', d::date, (d + interval '1 month' - interval '1 day')::date,
       (d + interval '1 month' + interval '5 days')::date
     from generate_series('2020-01-20'::timestamp, '2025-05-20', interval '1 month') d`,
    [account.orgId, account.userId],
  );
  await db.end();
  await signInViaUi(page, account.email, account.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/payroll");
  const rows = page
    .getByRole("table", { name: "Payroll runs" })
    .filter({ visible: true })
    .locator("tbody tr");
  await expect(rows).toHaveCount(60, { timeout: 20_000 });
  await expect(page.getByTestId("open-runs").filter({ visible: true })).toContainText(
    "62 more open",
  );
  await expect(page.getByText("Showing the newest 60 of 65 runs.")).toBeVisible();
  await page.getByRole("link", { name: "Show all runs" }).click();
  await expect(rows).toHaveCount(65);
});
