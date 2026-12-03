/**
 * Slice HO.2: office rosters for head office staff (owner decisions, 3 Dec 2026).
 * - HR adds "Front desk" at Head office (Settings > Offices), builds next week on the Roster
 *   and publishes it, at 1440px.
 * - A line manager rosters their reportee at the office and publishes their team's week, at
 *   390px.
 * - A late clock-in on an office shift is flagged on Timesheets, the day reads "Office · not
 *   billed", and approving it makes no Work Unit, so nothing reaches Unbilled.
 * Office posts, shifts and punches for the last two are seeded as the database owner (triggers
 * off for the transaction where a test needs exact past times).
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { addDays, formatDate, lagosToday } from "../../src/lib/dates";
import { isoWeekday } from "../../src/lib/headcount";
import { adminClient, pgClient } from "../rls/helpers/supabase";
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

const NAV = { timeout: 15_000 };
const today = lagosToday();
/** Next Monday (never today). */
const weekOne = addDays(today, 8 - isoWeekday(today));

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** A company with its Head office, and employees mapped there (the first `reportees` report to `lm`). */
async function seedOffice(
  label: string,
  people: readonly [string, string][],
  lineManagerMembership: (orgId: string) => Promise<string | null> = async () => null,
  reportees = 0,
) {
  const admin = adminClient();
  const owner = await createOwner(label, `Office Rosters ${uniqueSuffix()}`);
  const { data: office, error } = await admin
    .from("sites")
    .select("id, name")
    .eq("organisation_id", owner.orgId)
    .eq("kind", "office")
    .single();
  expect(error).toBeNull();
  const lm = await lineManagerMembership(owner.orgId);
  const ids: string[] = [];
  for (const [i, [first, last]] of people.entries()) {
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `OF-${i + 1}-${uniqueSuffix().slice(0, 4)}`,
        first_name: first,
        last_name: last,
        employment_type: "permanent",
        start_date: "2025-01-06",
        line_manager_membership_id: i < reportees ? lm : null,
      })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    const map = await admin.from("worker_assignments").insert({
      organisation_id: owner.orgId,
      worker_id: w.data!.id,
      site_id: office!.id,
      effective_from: "2025-01-06",
    });
    expect(map.error).toBeNull();
    ids.push(w.data!.id);
  }
  return { admin, owner, office: office!, ids };
}

/** An office post with no contract, Mon to Fri 08:00–17:00, one person, from `from`. */
async function seedOfficePost(orgId: string, officeId: string, name: string, from: string) {
  const admin = adminClient();
  const post = await admin
    .from("posts")
    .insert({
      organisation_id: orgId,
      contract_id: null,
      site_id: officeId,
      name,
      role: name,
      band: "standard",
      unit: "shift",
      opened_on: from,
    })
    .select("id")
    .single();
  expect(post.error).toBeNull();
  const req = await admin.from("roster_requirements").insert({
    organisation_id: orgId,
    post_id: post.data!.id,
    contract_id: null,
    site_id: officeId,
    effective_from: from,
    days_of_week: [1, 2, 3, 4, 5],
    start_time: "08:00",
    end_time: "17:00",
    required_count: 1,
  });
  expect(req.error).toBeNull();
  return post.data!.id;
}

test("HR adds Front desk at Head office, builds next week and publishes it", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "Desktop layout only");
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { owner, office } = await seedOffice("office-roster-hr", [
    ["Bisi", "Adeyemi"],
    ["Chidi", "Nwosu"],
  ]);
  const hr = await createAccount("office-roster-hr-user", "Halima Bello");
  await addMembership(owner.orgId, hr.userId, "hr");

  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto(`/app/settings/offices/${office.id}`);
  const posts = page.getByTestId("office-posts");
  await expect(posts).toContainText("No posts yet.", NAV);
  const add = posts.getByTestId("office-post-add");
  await add.locator("summary").click();
  await add.getByLabel("Post", { exact: true }).fill("Front desk");
  await add.getByRole("button", { name: "Add post" }).click();
  await expect(add.getByRole("status")).toHaveText("Added Front desk", NAV);
  const row = posts.getByTestId("office-post-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Front desk");
  await expect(row.getByTestId("office-post-hours")).toContainText("not billed");
  await expectNoHorizontalScroll(page);

  // The week on the Roster: five Front desk shifts, Mon to Fri.
  await page.goto(`/app/roster?site=${office.id}&week=${weekOne}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    `Week of ${formatDate(weekOne)}`,
    NAV,
  );
  await expect(page.getByText("0 of 5 shifts covered · 5 open")).toBeVisible();
  const card = page.getByTestId("uncovered-tray").getByTestId("tray-card").first();
  await expect(card).toContainText("Front desk");
  await card.getByRole("button", { name: /^Assign / }).click();
  await expect(page.getByText("1 of 5 shifts covered · 4 open")).toBeVisible(NAV);

  await page.getByRole("link", { name: "Publish roster" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Publish roster", NAV);
  await expect(page.getByTestId("publish-preview")).toContainText("Publishes version 1");
  await page.getByRole("button", { name: "Publish roster" }).click();
  await expect(page.getByTestId("publish-result")).toBeVisible(NAV);
  await expect(page.getByTestId("publish-refused")).toHaveCount(0);

  const { data: shifts } = await adminClient()
    .from("shifts")
    .select("contract_id, site_id")
    .eq("organisation_id", owner.orgId);
  expect(shifts).toEqual([{ contract_id: null, site_id: office.id }]);
  await expectNoHorizontalScroll(page);
});

test("a line manager rosters their reportee at the office and publishes, on a phone", async ({
  browser,
}, info) => {
  test.skip(info.project.name !== "mobile-390", "Phone layout only");
  test.setTimeout(180_000);
  const lm = await createAccount("office-roster-lm", "Kunle Ade");
  const seed = await seedOffice(
    "office-roster-lm-owner",
    [
      ["Bisi", "Adeyemi"],
      ["Chidi", "Nwosu"],
    ],
    async (orgId) => {
      await addMembership(orgId, lm.userId, "line_manager");
      const { data } = await adminClient()
        .from("memberships")
        .select("id")
        .eq("organisation_id", orgId)
        .eq("user_id", lm.userId)
        .single();
      return data!.id;
    },
    1,
  );
  await seedOfficePost(seed.owner.orgId, seed.office.id, "Front desk", today);

  const page = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  await signInViaUi(page, lm.email, lm.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto(`/app/roster?site=${seed.office.id}&week=${weekOne}`);
  const dayView = page.getByTestId("roster-day-view");
  await expect(dayView).toBeVisible(NAV);
  await expect(dayView.getByRole("tab", { selected: true })).toHaveAccessibleName(/^Monday/);

  await dayView
    .getByRole("button", { name: /^Uncovered: Front desk, Mon/ })
    .first()
    .click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("searchbox").fill("Bisi");
  await sheet.getByRole("button", { name: "Assign Bisi" }).click();
  await expect(dayView.getByText("Bisi A.")).toBeVisible(NAV);
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "Publish roster" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Publish roster", NAV);
  await page.getByRole("button", { name: "Publish roster" }).click();
  await expect(page.getByTestId("publish-result")).toBeVisible(NAV);
  const { data: published } = await seed.admin
    .from("roster_publications")
    .select("version")
    .eq("organisation_id", seed.owner.orgId);
  expect(published).toEqual([{ version: 1 }]);
  await expectNoHorizontalScroll(page);
});

test("a late office clock-in is flagged, reads Office · not billed, and bills nothing", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const seed = await seedOffice("office-roster-late", [["Bisi", "Adeyemi"]]);
  const org = seed.owner.orgId;
  const officeId = seed.office.id;
  const workerId = seed.ids[0]!;
  const DAY = addDays(today, -3);
  const at = (time: string) => new Date(`${DAY}T${time}:00+01:00`);
  const [post, shift, assignment] = [randomUUID(), randomUUID(), randomUUID()];
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, null, $3, 'Front desk', 'Front desk', 'standard', 'shift', $4)`,
      [post, org, officeId, DAY],
    );
    await db.query(
      `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, null, $4, $5, $6, $7, 1)`,
      [shift, org, post, officeId, DAY, at("08:00"), at("17:00")],
    );
    await db.query(
      `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [assignment, org, shift, officeId, DAY, workerId, at("08:00"), at("17:00")],
    );
    await db.query("commit");
    const punch = (kind: "in" | "out", when: Date, flags: string) =>
      db.query(
        `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
           shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
           clock_drift_seconds, geofence_result, distance_m, flags, payload_hash)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8, $8, 'elapsed', 0, 'inside', 12, $9::text[],
           md5(gen_random_uuid()::text))`,
        [org, workerId, kind, randomUUID(), randomUUID(), assignment, officeId, when, flags],
      );
    // 40 minutes late, out on time.
    await punch("in", at("08:40"), "{late}");
    await punch("out", at("17:00"), "{}");
  } finally {
    await db.end();
  }

  await signInViaUi(page, seed.owner.email, seed.owner.password);
  await expect(page).toHaveURL(/\/app$/, NAV);
  await page.goto(`/app/timesheets?period=${DAY}`);
  const row = page.getByTestId("timesheet-row");
  await expect(row).toHaveCount(1, NAV);
  await expect(row).toContainText("Bisi Adeyemi");
  await expect(row).toContainText("Late");
  await expect(row).toContainText("Office · not billed");
  await expectNoHorizontalScroll(page);

  await row.click();
  const detail = page.getByTestId("timesheet-detail");
  await detail.getByTestId("approve-day").click();
  await expect(detail.getByTestId("decision-result")).toHaveText(/^Approved · .+ worked$/, NAV);

  const { data: units, error } = await adminClient()
    .from("work_units")
    .select("id")
    .eq("organisation_id", org);
  expect(error).toBeNull();
  expect(units).toEqual([]);

  await page.goto(`/app/unbilled?upTo=${today}`);
  await expect(page.getByTestId("unbilled-headline")).toHaveText("₦0 of work not yet billed", NAV);
});
