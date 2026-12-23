/**
 * Slice 13.7, in the browser: an owner starts a client's rota from one form with no price ("I don't
 * know yet"), the days worked wait as "No rate agreed yet" and never as an amount, the owner changes
 * how the client pays, sees what two agreed prices come to, confirms, and drafts the invoice at that
 * total. At 1440px, with 390px checks on the way. The rules are in tests/rls/rota-before-rates.test.ts.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);
test.use({ deviceScaleFactor: 2 });

const NAV = { timeout: 20_000 };
/** Set to a folder to keep pictures at both widths. */
const SHOTS = process.env.ROTA_SHOTS;

async function shot(page: Page, name: string) {
  for (const [label, width, height] of [
    ["390", 390, 844],
    ["1440", 1440, 1000],
  ] as const) {
    await page.setViewportSize({ width, height });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(overflow, `${name} at ${label}px`).toBeLessThanOrEqual(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${label}.png`, fullPage: true });
  }
}

test("a rota starts before rates are agreed, and its days are billed at the agreed prices", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const admin = adminClient();
  const owner = await createOwner("rota-first", `Kola Guarding ${uniqueSuffix()}`);
  const db = await pgClient();
  try {
    await db.query("update public.organisations set vat_registered = true where id = $1", [
      owner.orgId,
    ]);
    const client = await admin
      .from("clients")
      .insert({ organisation_id: owner.orgId, name: "Coastline Logistics" })
      .select("id")
      .single();
    expect(client.error).toBeNull();
    const site = await admin
      .from("sites")
      .insert({
        organisation_id: owner.orgId,
        client_id: client.data!.id,
        name: "Apapa Warehouse 3",
        centre: "SRID=4326;POINT(3.3611 6.4474)",
        radius_m: 100,
      } as never)
      .select("id")
      .single();
    expect(site.error).toBeNull();

    await page.setViewportSize({ width: 1440, height: 1000 });
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app(\/|$)/, NAV);
    await page.goto("/app/roster");
    await page.getByRole("link", { name: "Start a client's rota" }).click();

    // One form: the site, the shift and how many people.
    const form = page.getByRole("form", { name: "Start a client's rota" });
    await expect(form.getByLabel("Client", { exact: true })).toHaveValue(client.data!.id, NAV);
    await expect(form.getByLabel("Site", { exact: true })).toHaveValue(site.data!.id);
    await form.getByLabel("Who is needed").fill("Guard");
    await form.getByLabel("Starts").fill("06:00");
    await form.getByLabel("Ends").fill("18:00");
    await form.getByRole("button", { name: "Make the shifts" }).click();
    // Refused with what is missing, and everything typed stays.
    await expect(form.getByText("Shift 1: How many people: 1 to 200")).toBeVisible(NAV);
    await expect(form.getByLabel("Who is needed")).toHaveValue("Guard");
    await form.getByLabel("How many people").fill("2");
    // Put right, so it no longer says so.
    await expect(form.getByText("Shift 1: How many people: 1 to 200")).toHaveCount(0);
    await form.getByRole("radio", { name: /I don't know yet/ }).check();
    await expect(form.getByText("Choose how the client will pay")).toHaveCount(0);
    await shot(page, "1-start");
    await form.getByRole("button", { name: "Make the shifts" }).click();
    await expect(page).toHaveURL(/\/app\/roster\?site=/, NAV);
    await expect(
      page.getByText("Not staffed", { exact: false }).filter({ visible: true }).first(),
    ).toBeVisible(NAV);
    await shot(page, "2-rota");

    // Two guards worked every day of October.
    const { rows } = await db.query<{ id: string; post: string }>(
      `select c.id::text, p.id::text as post from public.contracts c
       join public.posts p on p.contract_id = c.id where c.organisation_id = $1`,
      [owner.orgId],
    );
    const contract = rows[0]!;
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.contracts set start_date = '2026-10-01', go_live_date = '2026-10-01' where id = $1",
      [contract.id],
    );
    await db.query("update public.posts set opened_on = '2026-10-01' where contract_id = $1", [
      contract.id,
    ]);
    await db.query(
      `insert into public.work_units (
         organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id, worker_id,
         kind, work_date, unit, quantity_minutes, ot_minutes, contract_type, billable,
         approved_decision_id
       ) select $1, $2, $3, $4, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
         'shift_post', d::date, 'shift', 720, 0, 'fixed_monthly', false, gen_random_uuid()
       from generate_series('2026-10-01'::date, '2026-10-31'::date, interval '1 day') d,
         generate_series(1, 2)`,
      [owner.orgId, contract.id, site.data!.id, contract.post],
    );
    // October alone, whatever today is.
    await db.query(
      `update public.contracts set status = 'ended', end_date = '2026-10-31' where id = $1`,
      [contract.id],
    );
    await db.query("commit");

    await page.goto("/app/unbilled?upTo=2026-10-31");
    const waiting = page.getByTestId("no-rate-agreed").filter({ visible: true });
    await expect(waiting).toContainText("No rate agreed yet: 31 days", NAV);
    await expect(waiting).toContainText("Coastline Logistics");
    await expect(waiting).toContainText('Agree a price, or mark the days "Won\'t be billed".');
    await expect(waiting).not.toContainText("₦");
    await expect(page.getByTestId("unbilled-client-Coastline Logistics")).toHaveCount(0);
    await expect(page.getByTestId("unbilled-headline").filter({ visible: true })).toHaveText(
      "The work waiting has no price yet",
    );
    await shot(page, "3-ready-to-bill");
    // Money overview says the days wait, never ₦0 billed and a loss.
    await page.goto("/app/revenue?month=2026-10");
    await expect(
      page
        .getByText(
          "No rate agreed yet for 31 days in October 2026, so what is billed and left over can't be worked out.",
        )
        .filter({ visible: true }),
    ).toBeVisible(NAV);
    await expect(
      page.getByTestId("money-list").or(page.getByRole("table")).filter({ visible: true }).first(),
    ).toContainText("No rate agreed yet");
    await expect(page.getByText(/losing money/i).filter({ visible: true })).toHaveCount(0);
    await shot(page, "7-money-overview");
    await page.goto("/app");
    await expect(
      page.getByText("No rate agreed yet").filter({ visible: true }).first(),
    ).toBeVisible(NAV);
    await page.goto(`/app/clients/${client.data!.id}/contracts/${contract.id}?tab=rates`);
    const onContract = page.getByTestId("contract-no-rate").filter({ visible: true });
    await expect(onContract).toContainText("31 days", NAV);
    await shot(page, "4-contract");
    await onContract.getByRole("link", { name: "Agree rates" }).click();

    // The client pays per shift after all.
    await expect(page.getByRole("heading", { level: 1, name: "Agree rates" })).toBeVisible(NAV);
    const way = page.getByTestId("pay-way").filter({ visible: true });
    await expect(way).toContainText("a fixed amount a month", NAV);
    const choice = way.getByLabel("The client pays", { exact: true });
    await expect(async () => {
      if (!(await choice.isVisible())) await way.locator("summary").click();
      await expect(choice).toBeVisible({ timeout: 1_000 });
    }).toPass(NAV);
    await choice.selectOption("shift");
    await way.getByRole("button", { name: "Change how they pay" }).click();
    await expect(
      page.getByTestId("pay-way").filter({ visible: true }).locator("summary"),
    ).toContainText("per shift", NAV);

    // ₦12,000 from the start and ₦13,500 from 16 October.
    const agree = page.getByRole("form", { name: "Agree rates" }).filter({ visible: true });
    const first = agree.getByRole("listitem", { name: "Price 1" });
    await first.getByLabel(/^Guard \(shift\) a shift/).fill("12,000");
    await agree.getByRole("button", { name: "Add a price from another date" }).click();
    const second = agree.getByRole("listitem", { name: "Price 2" });
    await second.getByLabel("New price from").fill("2026-10-16");
    await second.getByLabel(/^Guard \(shift\) a shift/).fill("13,500");
    await agree.getByRole("button", { name: "See what it comes to" }).click();
    const preview = page.getByTestId("agree-preview").filter({ visible: true });
    await expect(preview).toContainText("The work so far comes to ₦792,000", NAV);
    await expect(preview).toContainText("30 × ₦12,000");
    await expect(preview).toContainText("32 × ₦13,500");
    await expect(page.getByTestId("agree-total")).toHaveText("₦851,400");
    await shot(page, "5-agree");
    // A changed price needs a new look before it can be confirmed.
    await second.getByLabel(/^Guard \(shift\) a shift/).fill("1,350");
    await expect(preview).toHaveCount(0);
    await second.getByLabel(/^Guard \(shift\) a shift/).fill("13,500");
    await expect(preview).toBeVisible();
    await agree.getByRole("button", { name: "Confirm these rates" }).click();
    await expect(page).toHaveURL(/\?tab=rates$/, NAV);
    await expect(page.getByTestId("take-back").filter({ visible: true })).toBeVisible(NAV);
    await shot(page, "6-agreed");

    await page.goto("/app/unbilled?upTo=2026-10-31");
    await expect(
      page.getByTestId("unbilled-client-Coastline Logistics").getByTestId("unbilled-client-total"),
    ).toHaveText("₦792,000", NAV);
    await expect(waiting).toHaveCount(0);
    await page.getByRole("button", { name: "Draft 1 invoice" }).click();
    await page.getByRole("button", { name: "Confirm: draft 1 invoice" }).click();
    await expect(page).toHaveURL(/\/app\/invoices/, NAV);
    const draft = await db.query(
      "select total_kobo::text as total from public.invoices where contract_id = $1",
      [contract.id],
    );
    expect(draft.rows).toEqual([{ total: "85140000" }]);
    // From here the prices are kept.
    await page.goto(`/app/clients/${client.data!.id}/contracts/${contract.id}?tab=rates`);
    await expect(page.getByTestId("rate-version-2026-10-16")).toBeVisible(NAV);
    await expect(page.getByTestId("take-back")).toHaveCount(0);
  } finally {
    await db.query("rollback").catch(() => undefined);
    await db.end();
  }
});
