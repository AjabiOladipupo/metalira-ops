/**
 * Slice 3.5: breaks and overtime, against the production build. The owner saves rules in Settings,
 * Timesheets and the rota warn, a manager records a break, and a worker clocks a break. 390 and 1440.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "@/lib/dates";

import { adminClient, anonClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

const PIN = "583104";
const SHOTS = process.env.BREAK_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({
    path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });
}

/** A company with one worker who worked 07:00 to 19:00 on each of the last seven days. */
async function setUp() {
  const suffix = uniqueSuffix();
  const admin = adminClient();
  const owner = await createOwner("breaks", `Break Co ${suffix}`);
  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const ok = <T>(result: { data: T; error: { message: string } | null }): NonNullable<T> => {
    if (result.error) throw new Error(result.error.message);
    return result.data as NonNullable<T>;
  };
  const clientId = ok(
    await ownerClient.rpc("create_client", {
      p_organisation_id: owner.orgId,
      p_name: "Coastline Logistics",
      p_contact_name: "Ngozi Eze",
      p_contact_email: `ops-${suffix}@coastline.example`,
    }),
  );
  const site = ok(
    await admin
      .from("sites")
      .insert({
        organisation_id: owner.orgId,
        client_id: clientId,
        name: "Apapa Warehouse",
        centre: "SRID=4326;POINT(3.3611 6.4474)",
        radius_m: 100,
      } as never)
      .select("id")
      .single(),
  );
  const worker = ok(
    await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        employment_type: "permanent",
        start_date: "2024-03-03",
        staff_id: `BR-${suffix.slice(0, 4)}`,
        first_name: "Ibrahim",
        last_name: "Sani",
      })
      .select("id")
      .single(),
  );
  const invite = ok(
    await ownerClient.rpc("create_worker_invites", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [worker.id],
      p_sent_via: "print",
    }),
  );

  const db = await pgClient();
  const today = lagosToday();
  const org = owner.orgId;
  const [contract, post] = [randomUUID(), randomUUID()];
  try {
    await db.query("set session_replication_role = replica");
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, org, clientId, `BR-${suffix.slice(0, 6)}`],
    );
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, $4, 'Gate A', 'Guard', 'Day', 'hour', '2025-01-01')`,
      [post, org, contract, site.id],
    );
    for (let back = 8; back >= 2; back -= 1) {
      const day = addDays(today, -back);
      const [shift, assignment] = [randomUUID(), randomUUID()];
      const [from, to] = [`${day}T07:00:00+01:00`, `${day}T19:00:00+01:00`];
      await db.query(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
        [shift, org, post, contract, site.id, day, from, to],
      );
      await db.query(
        `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
        [assignment, org, shift, site.id, day, worker.id, from, to],
      );
      for (const [kind, at] of [
        ["in", from],
        ["out", to],
      ]) {
        await db.query(
          `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
             shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
             clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
           values (gen_random_uuid(), $1, $2, $3, 'self', gen_random_uuid(), gen_random_uuid(), $4, $5,
             $6, $6, $6, 'elapsed', 0, 'inside', '{}', md5(gen_random_uuid()::text), $6)`,
          [org, worker.id, kind, assignment, site.id, at],
        );
      }
    }
  } finally {
    await db.end();
  }
  return { owner, siteId: site.id, workerId: worker.id, invite: invite[0]!.token };
}

async function breaksOf(workerId: string): Promise<string[]> {
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ kind: string }>(
      "select kind from public.break_records where worker_id = $1 and kind in ('start','end') order by seq",
      [workerId],
    );
    return rows.map((row) => row.kind);
  } finally {
    await db.end();
  }
}

/** Break records still waiting on the phone. */
function queuedBreaks(phone: Page): Promise<number> {
  return phone.evaluate(async () => {
    let count = 0;
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      if (db.objectStoreNames.contains("punchQueue")) {
        const rows = await new Promise<{ kind: string }[]>((resolve, reject) => {
          const all = db.transaction("punchQueue").objectStore("punchQueue").getAll();
          all.onsuccess = () => resolve(all.result as { kind: string }[]);
          all.onerror = () => reject(all.error);
        });
        count += rows.filter((row) => row.kind === "break").length;
      }
      db.close();
    }
    return count;
  });
}

/** A version from the past, as the screen can only start one tomorrow. */
async function seedRules(orgId: string, mode: string, from: string) {
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.work_rules (organisation_id, effective_from, break_mode, warn_rest_day,
         cap_day_minutes, ot_after_minutes, created_by)
       values ($1, $2, $3, true, 480, 480, gen_random_uuid())`,
      [orgId, from, mode],
    );
  } finally {
    await db.end();
  }
}

test.describe("breaks and overtime", () => {
  test.skip(!supabaseReady, NEEDS_SUPABASE);

  test("rules, warnings, a manager's record and a worker's clocked break", async ({
    browser,
    page,
    baseURL,
  }) => {
    test.setTimeout(150_000);
    const { owner, siteId, invite, workerId } = await setUp();
    await signInViaUi(page, owner.email, owner.password);
    await expect(page).toHaveURL(/\/app/, { timeout: 15_000 });

    // Nothing set: no warnings.
    await page.goto(`/app/timesheets?period=${addDays(lagosToday(), -2)}`);
    await expect(page.getByRole("heading", { name: "Timesheets" })).toBeVisible();
    await expect(page.getByTestId("work-warnings")).toHaveCount(0);

    await page.goto("/app/settings/working-time");
    await expect(page.getByRole("heading", { name: "Breaks and overtime" })).toBeVisible();
    const form = page.getByRole("form", { name: "Breaks, rest, shift limits and overtime" });
    await form.getByLabel("How breaks are recorded").selectOption("ask");
    await form.getByLabel("Longest day shift (hours, optional)").fill("8");
    await form.getByLabel("Overtime after (hours in a day, optional)").fill("8");
    await form.getByLabel("Rate on working days (times normal, optional)").fill("1.5");
    await form.getByRole("button", { name: "Save rules" }).click();
    await expect(form.getByRole("status")).toHaveText("Saved");
    await expect(page.getByText("Scheduled").filter({ visible: true }).first()).toBeVisible();
    await shot(page, "settings");

    await seedRules(owner.orgId, "ask", "2025-01-01");
    await page.goto(`/app/timesheets?period=${addDays(lagosToday(), -2)}`);
    const checks = page.getByTestId("work-warnings").filter({ visible: true });
    await expect(checks).toContainText("No break recorded");
    await shot(page, "timesheets");
    await checks.getByText("Record the break").first().click();
    const record = checks.getByRole("form", { name: "Record the break" }).first();
    await record.getByLabel("Break taken").selectOption("yes");
    await record.getByLabel("Reason").fill("Site log shows the break");
    await record.getByRole("button", { name: "Save" }).click();
    await expect(checks).toContainText("of unpaid breaks taken off");

    const week = addDays(lagosToday(), -2);
    await page.goto(`/app/roster?site=${siteId}&week=${week}`);
    await expect(page.getByTestId("work-warnings").filter({ visible: true })).toContainText(
      "over the 8 h limit",
    );
    await shot(page, "rota");

    // The worker, on a day when breaks are clocked.
    await seedRules(owner.orgId, "record", addDays(lagosToday(), -1));
    const db = await pgClient();
    try {
      await db.query("set session_replication_role = replica");
      await db.query(
        `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
           site_id, device_time, received_at, recorded_at, time_source, clock_drift_seconds,
           geofence_result, flags, payload_hash, created_at)
         select gen_random_uuid(), $1, $2, 'in', 'self', gen_random_uuid(), gen_random_uuid(), $3,
           t, t, t, 'elapsed', 0, 'inside', '{}', md5(gen_random_uuid()::text), t
         from (select now() - interval '2 hours' as t) x`,
        [owner.orgId, workerId, siteId],
      );
    } finally {
      await db.end();
    }
    const context = await browser.newContext({
      baseURL,
      viewport: page.viewportSize()!,
      permissions: ["geolocation"],
      geolocation: { latitude: 6.4474, longitude: 3.3611 },
    });
    const phone = await context.newPage();
    await phone.goto(`/m/invite/${invite}`);
    await phone.getByLabel("New PIN").fill(PIN);
    await phone.getByLabel("Type the PIN again").fill(PIN);
    await phone.getByRole("checkbox", { name: /I have read this/ }).check();
    await phone.getByRole("button", { name: "Set PIN and sign in" }).click();
    await expect(phone).toHaveURL(/\/m$/, { timeout: 15_000 });
    await phone.goto("/m/clock");
    // The location notice comes first.
    const notice = phone.getByTestId("clock-consent");
    await expect(notice.or(phone.getByRole("button", { name: "Start break" }))).toBeVisible();
    if (await notice.isVisible()) {
      const location = phone.getByTestId("consent-location");
      await location.getByRole("button", { name: "I have read this" }).click();
    }
    await phone.getByRole("button", { name: "Start break" }).click();
    // Sent and gone from the queue: the screen must still offer to end it, not start another.
    await expect.poll(() => breaksOf(workerId), { timeout: 20_000 }).toEqual(["start"]);
    await expect.poll(() => queuedBreaks(phone)).toBe(0);
    await expect(phone.getByRole("button", { name: "End break" })).toBeVisible();
    await phone.getByRole("button", { name: "End break" }).click();
    await expect(phone.getByRole("button", { name: "Start break" })).toBeVisible();
    await shot(phone, "worker-clock");
    await expect.poll(() => breaksOf(workerId), { timeout: 20_000 }).toEqual(["start", "end"]);
    await phone.goto(`/m/hours?period=${addDays(lagosToday(), -2)}`);
    await expect(phone.getByTestId("my-days")).toBeVisible();
    await shot(phone, "worker-hours");
    await context.close();
  });
});
