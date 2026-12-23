/**
 * Slice 12.7 in the browser: at one of the company's own premises the owner lets the rota decide
 * working days for pay. The check says who it reaches and that no payroll has been released to
 * compare with; then it saves, the page says so, and the pay run for that cycle names the place.
 * HR's colleague in operations sees the setting and can't change it. At 390px and 1440px.
 */
import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "@/lib/dates";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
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
  // Names what sticks out, so a failure says where to look.
  const wide = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= width) return [];
    return [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > width + 1)
      .map((el) => `${el.tagName} ${el.className} ${(el.textContent ?? "").slice(0, 60)}`)
      .slice(-5);
  });
  expect(wide).toEqual([]);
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

test("someone whose shifts were never planned is put on their usual days on the run", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const owner = await createOwner("rotagap-owner", `Yaba Foods ${uniqueSuffix()}`);
  const admin = adminClient();
  const org = owner.orgId;
  const must = <T>(r: { data: T; error: { message: string } | null }): NonNullable<T> => {
    if (r.error) throw new Error(r.error.message);
    return r.data as NonNullable<T>;
  };
  const site = must(
    await admin
      .from("sites")
      .insert({ organisation_id: org, kind: "office", name: "Yaba shop" })
      .select("id")
      .single(),
  ).id;
  const post = must(
    await admin
      .from("posts")
      .insert({
        organisation_id: org,
        contract_id: null,
        site_id: site,
        name: "Counter",
        role: "Assistant",
        band: "Day",
        unit: "shift",
        opened_on: "2025-01-06",
      })
      .select("id")
      .single(),
  ).id;
  must(
    await admin.from("roster_requirements").insert({
      organisation_id: org,
      post_id: post,
      contract_id: null,
      site_id: site,
      effective_from: "2025-01-06",
      days_of_week: [1, 2, 3, 4, 5, 6, 7],
      start_time: "08:00",
      end_time: "16:00",
      required_count: 1,
    }),
  );
  // She joins on the second day of this pay cycle (the 20th to the 19th). One shift was planned for
  // her, the day after, and nothing since: the run asks about the days after it.
  const [year, month, day] = lagosToday().split("-").map(Number) as [number, number, number];
  const cycleStart = new Date(Date.UTC(year, day >= 20 ? month - 1 : month - 2, 20))
    .toISOString()
    .slice(0, 10);
  const first = (days = 0) => addDays(cycleStart, days);
  const worker = must(
    await admin
      .from("workers")
      .insert({
        organisation_id: org,
        staff_id: `YF-${uniqueSuffix().slice(0, 5)}`,
        first_name: "Rukayat",
        last_name: "Bello",
        employment_type: "permanent",
        start_date: first(1),
        tax_state: "Lagos",
      })
      .select("id")
      .single(),
  ).id;
  must(
    await admin.from("pay_rates").insert({
      organisation_id: org,
      worker_id: worker,
      pay_type: "monthly",
      basic_kobo: 10_000_000,
      housing_kobo: 6_000_000,
      transport_kobo: 4_000_000,
      other_allowances_kobo: 0,
      effective_from: first(1),
    }),
  );
  must(
    await admin.from("worker_assignments").insert({
      organisation_id: org,
      worker_id: worker,
      site_id: site,
      effective_from: first(1),
    }),
  );
  const starts_at = `${first(2)}T08:00:00Z`;
  const ends_at = `${first(2)}T16:00:00Z`;
  const shift = must(
    await admin
      .from("shifts")
      .insert({
        organisation_id: org,
        post_id: post,
        contract_id: null,
        site_id: site,
        shift_date: first(2),
        starts_at,
        ends_at,
        required_count: 1,
      })
      .select("id")
      .single(),
  ).id;
  // The shift was put on the rota before its day. On most days of the cycle that day has passed, and
  // a past day's rota rightly can't change, so it is written as it would stand by now.
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.shift_assignments
         (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [org, shift, site, first(2), worker, starts_at, ends_at],
    );
    await db.query("commit");
  } finally {
    await db.end();
  }
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  must(
    await client.rpc("set_office_pay_rule", {
      p_organisation_id: org,
      p_site_id: site,
      p_follows: "rota",
      p_effective_from: first(),
      p_no_approver_known: true,
    }),
  );

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app(\/|$)/, { timeout: 15_000 });
  await page.goto("/app/payroll");
  const create = page.getByRole("form", { name: "Prepare a payroll run" });
  await create.getByLabel("Pay period").selectOption(first());
  await create.getByRole("button", { name: "Preview the run" }).click();
  await expect(create.getByTestId("run-preview")).toBeVisible({ timeout: 30_000 });
  await create.getByRole("button", { name: "Prepare the run" }).click();
  await expect(page).toHaveURL(/\/app\/payroll\/[0-9a-f-]+\?step=/, { timeout: 30_000 });

  const panel = page.getByTestId("rota-exceptions").filter({ visible: true });
  // Fail soon, not after the whole test's time: retries would use up the suite's half hour.
  await panel.getByText("Use usual days for someone").click({ timeout: 30_000 });
  const form = panel.getByRole("form", { name: "Use usual days for one person" });
  await form.getByLabel("Person").selectOption({ label: "Rukayat Bello" });
  await form.getByLabel("Reason").fill("Her shifts were never planned");
  await form.getByRole("button", { name: "Use usual days" }).click();
  const known = form.getByRole("checkbox");
  await expect(form.getByRole("button", { name: "Confirm" })).toBeVisible({ timeout: 30_000 });
  if ((await known.count()) > 0) await known.check();
  await expectNoHorizontalScroll(page);
  await form.getByRole("button", { name: "Confirm" }).click();
  await expect(panel.getByRole("listitem")).toContainText("Her shifts were never planned", {
    timeout: 30_000,
  });
  await expect(panel.getByText("Use usual days for someone")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});
