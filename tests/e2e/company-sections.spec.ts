/**
 * Slice 12.0 in the browser (docs/PHASE_12.md "What 12.0 built").
 * - An owner with only their own branches switches off Clients and billing, and Projects, under
 *   Settings > App and features > Modules. No billing word is left in the menu or on Home, at 1440px and
 *   390px, and an old link says the part is switched off.
 * - The same company then adds a branch, a post there, rosters a person on it, has their clock-in
 *   approved and prepares a pay run.
 * - A company with a running contract is refused, in words that say what is in the way.
 * - A company that switched nothing keeps its whole menu.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { isoWeekday } from "../../src/lib/headcount";
import { adminClient, pgClient } from "../rls/helpers/supabase";
import { seedGoldenUnbilled } from "../rls/helpers/unbilled";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
  type TestOwner,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 20_000 };
/** Words that only belong to Clients and billing. */
const BILLING_WORDS =
  /\b(clients?|invoices?|invoicing|unbilled|ready to bill|billing|money in|revenue|contracts?)\b/i;
const today = lagosToday();
const nextMonday = addDays(today, 8 - isoWeekday(today));

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const mainMenu = (page: Page) =>
  page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
const modules = (page: Page) => page.getByTestId("sections-form").filter({ visible: true });

/** Settings > App and features > Modules: both parts off, with the confirmation. */
async function switchBothOff(page: Page) {
  await page.goto("/app/settings/app");
  const form = modules(page);
  await expect(form).toBeVisible(NAV);
  // The form is server-rendered: tick until React holds the change (the button turns on).
  await expect(async () => {
    await form.getByRole("checkbox", { name: /^Clients and billing/ }).uncheck();
    await form.getByRole("checkbox", { name: /^Projects/ }).uncheck();
    await expect(form.getByRole("button", { name: "Save parts of the app" })).toBeEnabled({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await form.getByRole("button", { name: "Save parts of the app" }).click();
  await expect(form.getByRole("alertdialog")).toBeVisible(NAV);
  await form.getByRole("button", { name: "Turn them off" }).click();
}

async function sectionsOf(orgId: string) {
  const { data, error } = await adminClient()
    .from("organisations")
    .select("billing_enabled, projects_enabled")
    .eq("id", orgId)
    .single();
  expect(error).toBeNull();
  return data;
}

async function seedPerson(owner: TestOwner, siteId: string): Promise<string> {
  const admin = adminClient();
  const w = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `KB-${uniqueSuffix().slice(0, 5)}`,
      first_name: "Kemi",
      last_name: "Bello",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  expect(w.error).toBeNull();
  const rate = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: w.data!.id,
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
    effective_from: "2025-01-06",
  });
  expect(rate.error).toBeNull();
  const map = await admin.from("worker_assignments").insert({
    organisation_id: owner.orgId,
    worker_id: w.data!.id,
    site_id: siteId,
    effective_from: "2025-01-06",
  });
  expect(map.error).toBeNull();
  return w.data!.id;
}

/** A worked day at the branch three days ago, as the worker app records it. */
async function seedWorkedDay(orgId: string, siteId: string, workerId: string): Promise<string> {
  const day = addDays(today, -3);
  const at = (time: string) => new Date(`${day}T${time}:00+01:00`);
  const db = await pgClient();
  try {
    for (const [kind, when] of [
      ["in", at("08:00")],
      ["out", at("17:00")],
    ] as const) {
      await db.query(
        `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
           site_id, device_time, received_at, recorded_at, time_source, clock_drift_seconds,
           geofence_result, distance_m, flags, payload_hash)
         values ($1, $2, $3, $4, $5, $6, $7, $7, $7, 'elapsed', 0, 'inside', 12, '{}',
           md5(gen_random_uuid()::text))`,
        [orgId, workerId, kind, randomUUID(), randomUUID(), siteId, when],
      );
    }
  } finally {
    await db.end();
  }
  return day;
}

test("a company with only its own branches switches billing and projects off and keeps working", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "One run covers both widths.");
  test.setTimeout(300_000);
  const owner = await createOwner("sections", `Suya Kitchens ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await expect(
    mainMenu(page).getByRole("link", { name: "Clients and billing", exact: true }),
  ).toBeVisible(NAV);

  await switchBothOff(page);
  await expect
    .poll(() => sectionsOf(owner.orgId), NAV)
    .toEqual({
      billing_enabled: false,
      projects_enabled: false,
    });

  // Home and the menu say nothing about clients or billing, wide and on a phone.
  await page.goto("/app");
  await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toBeVisible(NAV);
  await expect(mainMenu(page)).toContainText("Rota and attendance", NAV);
  await expect(mainMenu(page)).not.toContainText(BILLING_WORDS);
  await expect(mainMenu(page)).not.toContainText("Projects");
  await expect(page.getByRole("main")).not.toContainText(BILLING_WORDS);
  await expectNoHorizontalScroll(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toBeVisible(NAV);
  await expect(page.getByRole("main")).not.toContainText(BILLING_WORDS);
  await expectNoHorizontalScroll(page);
  await expect(async () => {
    await page.getByRole("button", { name: "Open menu" }).click({ timeout: 3_000 });
    await expect(mainMenu(page)).toContainText("Rota and attendance", { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(mainMenu(page)).not.toContainText(BILLING_WORDS);
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Links that worked before still open, and say the part is switched off.
  for (const path of ["/app/clients", "/app/unbilled", "/app/invoices", "/app/collections"]) {
    await page.goto(path);
    await expect(
      page.getByRole("heading", { level: 1, name: "This part is switched off" }),
    ).toBeVisible(NAV);
    await expect(page.getByRole("main")).toContainText("Clients and billing is off");
  }
  await page.goto("/app/projects");
  await expect(page.getByRole("main")).toContainText("Projects is off for your company", NAV);

  // A branch, with a post there.
  await page.goto("/app/settings/offices/new");
  await page.getByRole("textbox", { name: "Office name" }).fill("Yaba branch");
  await page.getByRole("button", { name: /^(Add|Save|Create)/ }).click();
  await expect(page).toHaveURL(/\/app\/settings\/offices\/[0-9a-f-]{36}/, NAV);
  const branchId = page.url().match(/offices\/([0-9a-f-]{36})/)![1]!;
  await page.goto(`/app/settings/offices/${branchId}`);
  const posts = page.getByTestId("office-posts");
  const add = posts.getByTestId("office-post-add");
  await add.locator("summary").click();
  await add.getByLabel("Post", { exact: true }).fill("Kitchen");
  await add.getByRole("button", { name: "Add post" }).click();
  await expect(add.getByRole("status")).toHaveText("Added Kitchen", NAV);

  // The rota: one person on a shift next week.
  const workerId = await seedPerson(owner, branchId);
  await page.goto(`/app/roster?site=${branchId}&week=${nextMonday}`);
  await expect(page.getByText("0 of 5 shifts covered · 5 open")).toBeVisible(NAV);
  const card = page.getByTestId("uncovered-tray").getByTestId("tray-card").first();
  await expect(card).toContainText("Kitchen");
  await card.getByRole("button", { name: /^Assign / }).click();
  await expect(page.getByText("1 of 5 shifts covered · 4 open")).toBeVisible(NAV);
  await expect(page.getByRole("main")).not.toContainText(BILLING_WORDS);

  // The clocked day, approved.
  const day = await seedWorkedDay(owner.orgId, branchId, workerId);
  await page.goto(`/app/timesheets?period=${day}`);
  const row = page.getByTestId("timesheet-row");
  await expect(row).toHaveCount(1, NAV);
  await expect(row).toContainText("Kemi Bello");
  await expect(page.getByRole("main")).not.toContainText(BILLING_WORDS);
  await row.click();
  const detail = page.getByTestId("timesheet-detail");
  await detail.getByTestId("approve-day").click();
  await expect(detail.getByTestId("decision-result")).toHaveText(/^Approved · .+ worked$/, NAV);

  // The pay run.
  await page.goto("/app/payroll");
  await expect(page.getByRole("heading", { level: 1, name: "Pay staff" })).toBeVisible(NAV);
  await expect(page.getByRole("main")).not.toContainText(BILLING_WORDS);
  const create = page.getByRole("form", { name: "Prepare a payroll run" });
  await create.getByRole("button", { name: "Preview the run" }).click();
  await expect(create.getByTestId("run-preview")).toContainText("for 1 worker", {
    timeout: 30_000,
  });
  await create.getByRole("button", { name: "Prepare the run" }).click();
  await expect(page).toHaveURL(/\/app\/payroll\/[0-9a-f-]+/, { timeout: 30_000 });
  await expect(page.getByTestId("gross-to-net-totals")).toBeVisible({ timeout: 30_000 });
});

test("a running contract keeps billing on, and the screen says what is in the way", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "mobile-390", "One run at 390px.");
  test.setTimeout(150_000);
  const owner = await createOwner("sections-live", `Guarding ${uniqueSuffix()}`);
  await seedGoldenUnbilled(owner.orgId);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await switchBothOff(page);
  // Work nobody billed is counted first; ticked, the database says what is in the way.
  await page.getByRole("checkbox", { name: "I've seen what is waiting" }).check(NAV);
  await modules(page).getByRole("button", { name: "Turn them off" }).click();
  await expect(modules(page)).toContainText(
    "Clients and billing can't be switched off yet. 3 contracts are active. End them first.",
    NAV,
  );
  // Nothing was saved, Projects included.
  expect(await sectionsOf(owner.orgId)).toEqual({ billing_enabled: true, projects_enabled: true });
  await expectNoHorizontalScroll(page);

  // Once the contracts end, the work nobody billed is counted, and it goes off only with a tick.
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.contracts set status = 'ended', end_date = current_date + 60 where organisation_id = $1",
      [owner.orgId],
    );
    await db.query("commit");
  } finally {
    await db.end();
  }
  await switchBothOff(page);
  const waiting = page.getByTestId("billing-waiting");
  await expect(waiting).toContainText(/approved pieces of work not billed, ₦[\d,.]+ before VAT/);
  await expect(waiting).toContainText("none of it is billed or chased");
  await expectNoHorizontalScroll(page);
  // The browser holds the form back until the box is ticked.
  expect(await sectionsOf(owner.orgId)).toEqual({ billing_enabled: true, projects_enabled: true });
  await page.screenshot({ path: info.outputPath("waiting-390.png") });
  await waiting.getByRole("checkbox", { name: "I've seen what is waiting" }).check();
  await modules(page).getByRole("button", { name: "Turn them off" }).click();
  await expect
    .poll(() => sectionsOf(owner.orgId), NAV)
    .toEqual({ billing_enabled: false, projects_enabled: false });
});

test("a company that switched nothing keeps its whole menu", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-1440", "The wide menu is always open.");
  const owner = await createOwner("sections-same", `Coastline Guards ${uniqueSuffix()}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await expect(
    mainMenu(page).getByRole("link", { name: "Clients and billing", exact: true }),
  ).toBeVisible(NAV);
  await expect(mainMenu(page).getByRole("link", { name: "Money overview" })).toBeVisible();
  await page.goto("/app/clients");
  await expect(page.getByTestId("section-tabs").getByRole("link")).toHaveText(
    ["Clients", "Projects", "Ready to bill", "Invoices", "Money in"],
    NAV,
  );
});
