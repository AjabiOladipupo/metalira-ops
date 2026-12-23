/**
 * Slice 4.3: timesheet approval on /app/timesheets and "This is wrong" on /m/hours.
 * - An owner approves the clean days with the preview, adjusts a missing clock-out (preview,
 *   then save) and approves it; each approved manned-post day makes one billable Work Unit.
 * - A worker disputes their own day from the phone.
 * Contracts, posts, shifts and assignments are seeded as the database owner with triggers off
 * for the transaction (session_replication_role = replica), three days ago so the shifts are over;
 * punches are inserted as the database owner.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PIN = "583104";
const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const DAY = addDays(lagosToday(), -3);
const at = (time: string) => new Date(`${DAY}T${time}:00+01:00`);

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function seed() {
  const admin = adminClient();
  const owner = await createOwner("ts-approve", `Kola Guarding ${uniqueSuffix()}`);
  const org = owner.orgId;
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: org,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: org,
      client_id: clientId!,
      name: "Apapa Warehouse 3",
      centre: CENTRE,
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  const apapa = site.data!.id;
  const contract = randomUUID();
  const people = [
    { first: "Musa", last: "Bello", out: true },
    { first: "Halima", last: "Sani", out: true },
    { first: "Ngozi", last: "Eze", out: false },
  ];
  const ids: Record<string, string> = {};
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, org, clientId, `TS-${contract.slice(0, 6)}`],
    );
    await db.query("commit");
    for (const [i, p] of people.entries()) {
      const w = await admin
        .from("workers")
        .insert({
          organisation_id: org,
          staff_id: `EMP-10${i}`,
          first_name: p.first,
          last_name: p.last,
          employment_type: "permanent",
          start_date: "2025-01-06",
        })
        .select("id")
        .single();
      expect(w.error).toBeNull();
      const [post, shift, assignment] = [randomUUID(), randomUUID(), randomUUID()];
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
         values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
        [post, org, contract, apapa, `Gate ${String.fromCharCode(65 + i)} · Day`, DAY],
      );
      await db.query(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
        [shift, org, post, contract, apapa, DAY, at("07:00"), at("19:00")],
      );
      await db.query(
        `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [assignment, org, shift, apapa, DAY, w.data!.id, at("07:00"), at("19:00")],
      );
      await db.query("commit");
      const punch = (kind: "in" | "out", when: Date) =>
        db.query(
          `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
             shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
             clock_drift_seconds, geofence_result, distance_m, flags, payload_hash)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $8, $8, 'elapsed', 0, 'inside', 18, '{}',
             md5(gen_random_uuid()::text))`,
          [org, w.data!.id, kind, randomUUID(), randomUUID(), assignment, apapa, when],
        );
      await punch("in", at(p.out ? "07:00" : "07:02"));
      if (p.out) await punch("out", at("19:00"));
      ids[p.first] = w.data!.id;
    }
  } finally {
    await db.end();
  }
  return { owner, ids };
}

async function workUnits(orgId: string) {
  const { data, error } = await adminClient()
    .from("work_units")
    .select("id, billable, quantity_minutes, status")
    .eq("organisation_id", orgId);
  if (error) throw new Error(error.message);
  return data;
}

test("approve clean days, adjust a missing clock-out, and see billable Work Units", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { owner } = await seed();
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  // The days are three days ago, which can fall in the previous pay period.
  await page.goto(`/app/timesheets?period=${DAY}`);

  // Opening the page builds the days from the punches.
  await expect(page.getByTestId("timesheets-headline")).toHaveText("3 timesheets to decide");
  await expect(page.getByTestId("timesheet-row")).toHaveCount(3);
  // The flagged day comes first.
  await expect(page.getByTestId("timesheet-row").first()).toContainText("Ngozi Eze");
  await expect(page.getByTestId("timesheet-row").first()).toContainText("No clock-out");
  await expectNoHorizontalScroll(page);

  await page.getByTestId("approve-clean").click();
  const preview = page.getByTestId("clean-preview");
  await expect(preview).toContainText("Approves 2 days.");
  await page.getByTestId("confirm-clean").click();
  await expect(page.getByTestId("clean-result")).toHaveText("2 days approved");
  await expect(page.getByTestId("timesheets-headline")).toHaveText("1 timesheet to decide");

  // Slice TS.2: the day status and date filters narrow the days.
  await page.goto(`/app/timesheets?period=${DAY}&day=approved`);
  await expect(page.getByTestId("timesheet-row")).toHaveCount(2);
  await page.goto(`/app/timesheets?period=${DAY}&day=pending&from=${DAY}&to=${DAY}`);
  await expect(page.getByTestId("timesheet-row")).toHaveCount(1);
  await expect(page.getByLabel("Day status", { exact: true })).toHaveValue("pending");
  await expect(page.getByLabel("From", { exact: true })).toHaveValue(DAY);
  await expectNoHorizontalScroll(page);
  await page.goto(`/app/timesheets?period=${DAY}`);

  // Adjust Ngozi's missing clock-out: preview first, then save.
  await page.getByTestId("timesheet-row").filter({ hasText: "Ngozi Eze" }).click();
  const detail = page.getByTestId("timesheet-detail");
  await expect(detail).toContainText("No clock-out");
  await detail.getByRole("button", { name: "Adjust hours" }).click();
  await detail.getByLabel("Clock-out (24-hour)").fill("19:00");
  await detail.getByLabel("Reason").fill("Gate book shows 19:00");
  await detail.getByRole("button", { name: "Check the new hours" }).click();
  await expect(detail.getByTestId("correction-preview")).toHaveText(
    "Now 0 min worked. After: 12 h worked.",
  );
  await detail.getByRole("button", { name: "Save correction" }).click();
  await expect(detail.getByTestId("correction-saved")).toHaveText("Corrected · 12 h worked");

  await detail.getByTestId("approve-day").click();
  await expect(detail.getByTestId("decision-result")).toHaveText(
    "Approved · 12 h worked · ready to bill",
  );
  await expect(page.getByTestId("timesheets-headline")).toHaveText("All timesheets decided");

  const units = await workUnits(owner.orgId);
  expect(units).toHaveLength(3);
  expect(
    units.every((u) => u.billable && u.status === "approved" && u.quantity_minutes === 720),
  ).toBe(true);
  await expectNoHorizontalScroll(page);
});

test("filter by approved hours, then reopen the filtered days with a preview", async ({ page }) => {
  // Slice TS.3 (owner, 12 Dec 2026).
  test.setTimeout(180_000);
  const { owner } = await seed();
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await page.goto(`/app/timesheets?period=${DAY}`);
  await expect(page.getByTestId("timesheet-row")).toHaveCount(3);
  // Musa's and Halima's clean days approved (12 h each); Ngozi's day stays pending.
  await page.getByTestId("approve-clean").click();
  await page.getByTestId("confirm-clean").click();
  await expect(page.getByTestId("clean-result")).toHaveText("2 days approved");

  // Approved hours narrow to approved days with worked plus overtime inside the range.
  await page.goto(`/app/timesheets?period=${DAY}&hfrom=11.5&hto=12`);
  await expect(page.getByTestId("timesheet-row")).toHaveCount(2);
  await expect(page.getByLabel("Approved hours, from")).toHaveValue("11.5");
  await page.goto(`/app/timesheets?period=${DAY}&hto=10.5`);
  await expect(page.getByTestId("timesheet-row")).toHaveCount(0);
  await page.goto(`/app/timesheets?period=${DAY}&hfrom=12`);
  await expect(page.getByTestId("timesheet-row")).toHaveCount(2);
  await expectNoHorizontalScroll(page);

  // Select all filtered, then Reopen selected: a reason, the preview, then confirm.
  await page.getByRole("checkbox", { name: "Select all 2 days matching the filters" }).check();
  await page.getByTestId("bulk-reopen").click();
  await page.getByLabel("Why reopen these days?").fill("Client queried these hours");
  await page.getByTestId("bulk-reopen-check").click();
  await expect(page.getByTestId("bulk-summary")).toHaveText("2 will be reopened.");
  const digest = page.getByTestId("bulk-reopen-digest");
  await expect(digest).toContainText("Apapa Warehouse 3");
  await expect(digest).toContainText("2 days with approved work");
  await expectNoHorizontalScroll(page);
  await page.getByTestId("bulk-reopen-confirm").click();

  // The confirm revalidates the page: check the outcome, the days pending again.
  await expect(async () => {
    await page.goto(`/app/timesheets?period=${DAY}`);
    await expect(page.locator('[data-testid="timesheet-row"][data-status="pending"]')).toHaveCount(
      3,
    );
  }).toPass({ timeout: 30_000 });
  const units = await workUnits(owner.orgId);
  expect(units).toHaveLength(2);
  expect(units.every((u) => u.status === "cancelled")).toBe(true);
});

test("a worker says a day is wrong from /m/hours", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "The worker app is phone-first.");
  test.setTimeout(150_000);
  const { owner, ids } = await seed();
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [ids.Halima!],
    p_sent_via: "print",
  });
  if (invite.error) throw new Error(invite.error.message);
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto(`/m/invite/${invite.data![0]!.token}`);
  await page.getByLabel("New PIN").fill(PIN);
  await page.getByLabel("Type the PIN again").fill(PIN);
  await page.getByRole("checkbox", { name: /I have read this/ }).check();
  await page.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(page).toHaveURL(/\/m$/, { timeout: 15_000 });

  await page.getByRole("link", { name: "My hours" }).click();
  await expect(page).toHaveURL(/\/m\/hours$/);
  // The day is three days ago, which can fall in the previous pay period.
  await page.goto(`/m/hours?period=${DAY}`);
  const day = page.getByTestId("my-day");
  await expect(day).toHaveCount(1);
  await expect(day.getByTestId("my-day-minutes")).toHaveText("12 h");
  await day.getByTestId("dispute-open").click();
  await day.getByLabel("What is wrong with this day?").fill("I stayed until 19:30 to hand over");
  await day.getByRole("button", { name: "Send to my manager" }).click();
  // The day goes back to the manager; the form gives way to "With your manager".
  await expect(page.getByTestId("my-day")).toHaveAttribute("data-status", "disputed");
  await page.goto(`/m/hours?period=${DAY}`);
  await expect(page.getByTestId("my-day")).toHaveAttribute("data-status", "disputed");
  await expect(page.getByTestId("my-day")).toContainText("You said: I stayed until 19:30");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await context.close();
});

// Slice 13.10: the cards, the charts and the list come from the same days.
test("see who came, who was late and who was missed, by dates and site", async ({ page }) => {
  test.setTimeout(120_000);
  const { owner, ids } = await seed();
  // A second site: one shift nobody clocked in for, and one by someone who doesn't clock in.
  const admin = adminClient();
  const main = await admin
    .from("sites")
    .select("client_id")
    .eq("organisation_id", owner.orgId)
    .eq("name", "Apapa Warehouse 3")
    .single();
  expect(main.error).toBeNull();
  const ikeja = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: main.data!.client_id,
      name: "Ikeja Depot",
      centre: CENTRE,
    } as never)
    .select("id")
    .single();
  expect(ikeja.error).toBeNull();
  const extra = await admin
    .from("workers")
    .insert(
      ["Tunde", "Bisi"].map((first, i) => ({
        organisation_id: owner.orgId,
        staff_id: `EMP-20${i}`,
        first_name: first,
        last_name: "Okafor",
        employment_type: "permanent" as const,
        start_date: "2025-01-06",
      })),
    )
    .select("id, first_name");
  expect(extra.error).toBeNull();
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    for (const w of extra.data!) {
      const [post, shift] = [randomUUID(), randomUUID()];
      const contract = (
        await db.query<{ id: string }>(
          "select id from public.contracts where organisation_id = $1",
          [owner.orgId],
        )
      ).rows[0]!.id;
      await db.query(
        `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
         values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
        [post, owner.orgId, contract, ikeja.data!.id, `Yard ${w.first_name}`, DAY],
      );
      await db.query(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
        [shift, owner.orgId, post, contract, ikeja.data!.id, DAY, at("07:00"), at("19:00")],
      );
      await db.query(
        `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [owner.orgId, shift, ikeja.data!.id, DAY, w.id, at("07:00"), at("19:00")],
      );
      if (w.first_name === "Bisi") {
        await db.query(
          `insert into public.attendance_settings (organisation_id, version, scope, worker_id, attendance, effective_from, created_by)
           values ($1, 1, 'worker', $2, 'off', $3, $4)`,
          [owner.orgId, w.id, DAY, randomUUID()],
        );
      }
    }
    await db.query("commit");
  } finally {
    await db.end();
  }
  expect(Object.keys(ids)).toHaveLength(3);

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await page.goto(`/app/timesheets?period=${DAY}`);
  const card = (id: string) => page.getByTestId(`card-${id}`).filter({ visible: true });
  await expect(card("present")).toContainText("3");
  await expect(card("present")).toContainText("of 5 days");
  await expect(card("late")).toContainText("0");
  await expect(card("missed")).toContainText("1");
  await expect(card("waiting")).toContainText("5");
  await expect(page.getByTestId("attendance-notes")).toContainText(
    "1 for people who don't clock in",
  );
  await expect(page.getByTestId("attendance-sentence")).toContainText("1 shift missed");
  await expect(page.getByTestId("chart-by-day")).toBeVisible();
  await expect(page.getByTestId("chart-by-site")).toContainText("Ikeja Depot");
  await expect(page.getByTestId("timesheet-row")).toHaveCount(5);
  await expect(page.getByRole("main")).not.toContainText("₦");
  await expectNoHorizontalScroll(page);

  // By site adds up to the same total, and a site opens its own days.
  await page.goto(`/app/timesheets?period=${DAY}&table=site`);
  await expect(page.getByTestId("timesheet-row")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await page
    .getByTestId("site-attendance")
    .getByRole("link", { name: "Ikeja Depot" })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`at=${ikeja.data!.id}`));
  await expect(page.getByTestId("timesheet-row")).toHaveCount(2);
  await expect(card("present")).toContainText("of 2 days");

  // The bar goes back to every site, and the dates stay.
  await page.getByTestId("filter-site").click();
  await page.getByRole("menuitem", { name: "All sites" }).click();
  await expect(page.getByTestId("timesheet-row")).toHaveCount(5);
  await expect(page).toHaveURL(/period=/);

  // Slice 13.12: one Filters button on a phone opens the other pills and the longer form together.
  const form = page.getByRole("form", { name: "Filter timesheet days" });
  const buttons = page.getByRole("button", { name: /filters/i });
  if ((page.viewportSize()?.width ?? 0) < 640) {
    await expect(buttons).toHaveCount(1);
    await expect(page.getByTestId("filter-department")).toBeHidden();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await expect(page.getByTestId("filter-department")).toBeVisible();
  } else {
    await expect(buttons).toHaveCount(1);
    await expect(form).toBeHidden();
    await page.getByRole("button", { name: "More filters", exact: true }).click();
  }
  await form.getByLabel("Name or staff ID").fill("Tunde");
  await form.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/[?&]q=Tunde/);
  await expect(page.getByTestId("timesheet-row")).toHaveCount(1);
  await expectNoHorizontalScroll(page);
});

test("a long list shows 200 days at a time, and everything else still counts every day", async ({
  page,
}) => {
  // Owner, 23 Dec 2026: "Yes, show 200 days at a time".
  test.setTimeout(180_000);
  const owner = await createOwner("ts-long", `Long List ${uniqueSuffix()}`);
  const [client, site, contract, post, shift] = Array.from({ length: 5 }, () => randomUUID());
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "insert into public.clients (id, organisation_id, name) values ($1, $2, 'Coastline Logistics')",
      [client, owner.orgId],
    );
    await db.query(
      "insert into public.sites (id, organisation_id, client_id, name) values ($1, $2, $3, 'Apapa Warehouse 3')",
      [site, owner.orgId, client],
    );
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, 'LONG-1', 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, owner.orgId, client],
    );
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, $4, 'Gate A', 'Guard', 'Day', 'shift', $5)`,
      [post, owner.orgId, contract, site, DAY],
    );
    await db.query(
      `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 200)`,
      [shift, owner.orgId, post, contract, site, DAY, at("07:00"), at("19:00")],
    );
    // 250 people on one day: 120 never clocked out and come first, so 50 of the 130 clean days
    // are past the first 200.
    await db.query(
      `with people as (
         insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
         select $1, 'LL-' || lpad(g::text, 3, '0'), 'Person', lpad(g::text, 3, '0'), 'permanent', '2025-01-06'
         from generate_series(1, 250) g returning id, staff_id
       ), placed as (
         insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
         select $1, $2, $3, $4, id, $5, $6 from people returning id, worker_id
       )
       insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
         shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
         clock_drift_seconds, geofence_result, distance_m, flags, payload_hash)
       select $1, p.worker_id, k.kind, gen_random_uuid(), gen_random_uuid(), p.id, $3, k.at, k.at, k.at,
         'elapsed', 0, 'inside', 18, '{}', md5(gen_random_uuid()::text)
       from placed p join people w on w.id = p.worker_id
       cross join lateral (values ('in', $5::timestamptz), ('out', $6::timestamptz)) k (kind, at)
       where k.kind = 'in' or right(w.staff_id, 3)::integer > 120`,
      [owner.orgId, shift, site, DAY, at("07:00"), at("19:00")],
    );
    await db.query("commit");
  } finally {
    await db.end();
  }

  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  await page.goto(`/app/timesheets?period=${DAY}`);
  const rows = page.getByTestId("timesheet-row");
  const shown = page.getByTestId("days-shown");
  await expect(rows).toHaveCount(200);
  await expect(shown).toContainText("Showing 200 of 250 days");
  await expect(page.getByTestId("timesheets-headline")).toHaveText("250 timesheets to decide");
  await expect(page.getByTestId("approve-clean")).toHaveText("Approve 130 clean");
  await expect(page.getByTestId("card-waiting").filter({ visible: true })).toContainText("250");
  await expectNoHorizontalScroll(page);

  // Ticking them all says which: never the 50 that aren't drawn.
  const bar = page.getByTestId("selection-bar");
  const all = page.getByRole("checkbox", { name: "Select the 200 days shown" });
  await all.check();
  await expect(bar).toContainText("200 shown days selected");
  await expect(bar).not.toContainText("250");
  await all.uncheck();
  await page.getByRole("checkbox", { name: /^Select Person 001/ }).check();
  await expect(bar).toContainText("1 selected");

  // The rest: the page keeps its place and the tick, and nobody comes twice.
  const more = page.getByTestId("show-more-days");
  await more.scrollIntoViewIfNeeded();
  const place = await page.evaluate(() => window.scrollY);
  expect(place).toBeGreaterThan(1_000);
  await more.click();
  await expect(rows).toHaveCount(250);
  await expect(shown).toContainText("Showing 250 of 250 days");
  await expect(more).toHaveCount(0);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - place)).toBeLessThan(200);
  await expect(page.getByRole("checkbox", { name: /^Select Person 001/ })).toBeChecked();
  const names = (await rows.allInnerTexts()).map((t) => /Person \d{3}/.exec(t)![0]);
  expect(new Set(names).size).toBe(250);
  await page.reload();
  await expect(rows).toHaveCount(250);

  // Every day in one file.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export all 250 days" }).click();
  await download;
  await expect(page.getByText("Exported 250 days.")).toBeVisible();

  // A day approved from the short list goes to its end: what was said about it stays on screen.
  await page.goto(`/app/timesheets?period=${DAY}`);
  await rows.filter({ hasText: "Person 121" }).click();
  const detail = page.getByTestId("timesheet-detail");
  await expect(detail).toContainText("Person 121");
  await detail.getByTestId("approve-day").click();
  await expect(detail.getByTestId("decision-result")).toContainText("Approved");
  await expect(detail.getByTestId("detail-moved")).toBeVisible();
  await expect(rows).toHaveCount(200);
  await expect(rows.filter({ hasText: "Person 121" })).toHaveCount(0);
  await expect(shown).toContainText("Showing 200 of 250 days");
  await expect(page.getByTestId("timesheets-headline")).toHaveText("249 timesheets to decide");

  // Under a filter the decided day leaves the list: the panel stays with it, and the next day's
  // Approve never lands under a second click. The open day was never clicked here.
  await page.goto(`/app/timesheets?period=${DAY}&day=pending&q=LL-13`);
  await expect(rows).toHaveCount(10);
  await expect(detail).toContainText("Person 130");
  await detail.getByTestId("approve-day").dblclick();
  await expect(detail.getByTestId("detail-moved")).toContainText("no longer in the days shown");
  await expect(rows).toHaveCount(9);
  await expect(detail).toContainText("Person 130");
  await expect(detail.getByTestId("approve-day")).toHaveCount(0);

  // A filter finds a day past the first 200, whoever's it is.
  await page.goto(`/app/timesheets?period=${DAY}&q=LL-240`);
  await expect(rows).toHaveCount(1);
  await expect(shown).toHaveCount(0);

  // "Approve N clean" takes every clean day, shown or not.
  await page.goto(`/app/timesheets?period=${DAY}`);
  const clean = page.getByTestId("approve-clean");
  await clean.click();
  await expect(page.getByTestId("clean-preview")).toContainText("Approves 128 days.", {
    timeout: 20_000,
  });

  // Another list on screen is another question: the open confirmation doesn't come along.
  await page.goto(`/app/timesheets?period=${DAY}`);
  await clean.click();
  await expect(page.getByTestId("clean-preview")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("link", { name: "By site" }).click();
  await expect(page.getByTestId("site-attendance")).toBeVisible();
  await expect(page.getByTestId("clean-preview")).toHaveCount(0);
  await page.goto(`/app/timesheets?period=${DAY}`);
  await clean.click();
  await expect(page.getByTestId("clean-preview")).toContainText("Approves 128 days.", {
    timeout: 20_000,
  });

  // They go 100 at a time. The connection drops on the second part: the first 100 stay approved,
  // the page says so, and pressing again does the 28 that are left and no day twice.
  let parts = 0;
  await page.route("**/app/timesheets*", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    parts += 1;
    return parts === 2 ? route.abort() : route.fallback();
  });
  await page.getByTestId("confirm-clean").click();
  await expect(
    page.getByText("At least 100 of 128 days approved. Press again to finish."),
  ).toBeVisible({ timeout: 20_000 });
  await expect(clean).toHaveText("Approve 28 clean");
  await expect(page.getByTestId("timesheets-headline")).toHaveText("148 timesheets to decide");
  await clean.click();
  await page.getByTestId("confirm-clean").click();
  await expect(page.getByTestId("clean-result")).toHaveText("28 days approved", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("timesheets-headline")).toHaveText("120 timesheets to decide");
});
