/**
 * Slice L2.15: Lira's strictly clean days card (owner decision 44, "no flags at all"). An owner
 * asks to approve the days; the card shows the clean days by site and the days left for a person
 * by reason; only Confirm writes, approving the clean days only, audited `lira`. Nothing is
 * filled or corrected.
 *
 * Seeded three days ago so the shifts are over: Musa and Halima clocked in and out inside the
 * site (clean), Ngozi clocked in with no clock-out, and Bisi clocked in 40 minutes late. The
 * model is the scripted test model (src/server/lira/test-model.ts).
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { adminClient, pgClient } from "../rls/helpers/supabase";
import {
  NEEDS_SUPABASE,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PORT = Number(process.env.PORT ?? 3000);
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;
const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const DAY = addDays(lagosToday(), -3);
const at = (time: string) => new Date(`${DAY}T${time}:00+01:00`);

async function seed() {
  const admin = adminClient();
  const owner = await createOwner("lira-strict", `Kola Guarding ${uniqueSuffix()}`);
  const org = owner.orgId;
  await admin.from("organisations").update({ lira_enabled: true }).eq("id", org);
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
    { first: "Musa", last: "Bello", punches: "both" },
    { first: "Halima", last: "Sani", punches: "both" },
    { first: "Ngozi", last: "Eze", punches: "in" },
    { first: "Bisi", last: "Ade", punches: "late" },
  ] as const;
  const ids: Record<string, string> = {};
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, org, clientId, `LS-${contract.slice(0, 6)}`],
    );
    await db.query("commit");
    for (const [i, p] of people.entries()) {
      const w = await admin
        .from("workers")
        .insert({
          organisation_id: org,
          staff_id: `EMP-30${i}`,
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
      await punch("in", at(p.punches === "late" ? "07:40" : "07:00"));
      if (p.punches !== "in") await punch("out", at("19:00"));
      ids[p.first] = w.data!.id;
    }
  } finally {
    await db.end();
  }
  return { owner, ids };
}

async function ask(page: Page, question: string) {
  await page.getByRole("button", { name: "Ask Lira" }).click();
  const panel = page.getByTestId("lira-panel");
  await panel.getByRole("textbox", { name: "Your question" }).fill(question);
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  return panel;
}

test("approve the strictly clean days from one card, by site, audited as lira", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { owner, ids } = await seed();
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const panel = await ask(
    page,
    `propose timesheets.approve_clean_strict ${JSON.stringify({ from: DAY, to: DAY })}`,
  );
  const card = panel.getByTestId("lira-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Approves 2 days with no flag at all at 1 site");
  await expect(card).toContainText(
    "2 days need a look on the Timesheets screen: no clock-out 1 · late 1.",
  );
  await expect(card).toContainText("Apapa Warehouse 3");
  await expect(card).toContainText("2 days pending");
  await expect(card).toContainText("2 billable Work Units");
  await expect(card).toContainText("No flag at all");
  // Days by site, never by worker: no name is on the card.
  for (const name of ["Musa", "Halima", "Ngozi", "Bisi"]) {
    await expect(card).not.toContainText(name);
  }

  // Nothing is decided before the click.
  const admin = adminClient();
  const lines = async () =>
    (
      await admin
        .from("timesheet_lines")
        .select("id, worker_id, status, worked_minutes")
        .eq("organisation_id", owner.orgId)
    ).data ?? [];
  expect((await lines()).every((l) => l.status === "pending")).toBe(true);

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByTestId("lira-card-state")).toHaveText(
    "2 days approved. Flagged days are on Timesheets for a person.",
    { timeout: 30_000 },
  );

  const byWorker = Object.fromEntries((await lines()).map((l) => [l.worker_id, l]));
  expect(byWorker[ids.Musa!]).toMatchObject({ status: "approved", worked_minutes: 720 });
  expect(byWorker[ids.Halima!]).toMatchObject({ status: "approved", worked_minutes: 720 });
  expect(byWorker[ids.Ngozi!]).toMatchObject({ status: "pending" });
  expect(byWorker[ids.Bisi!]).toMatchObject({ status: "pending" });

  // Nothing is filled or corrected; two billable Work Units; every row audited lira.
  const { data: corrections } = await admin
    .from("timesheet_corrections")
    .select("id")
    .eq("organisation_id", owner.orgId);
  expect(corrections).toEqual([]);
  const { data: units } = await admin
    .from("work_units")
    .select("id, billable, quantity_minutes")
    .eq("organisation_id", owner.orgId);
  expect(units).toHaveLength(2);
  expect(units!.every((u) => u.billable && u.quantity_minutes === 720)).toBe(true);
  const { data: audit } = await admin
    .from("audit_log")
    .select("entity, action, channel, actor_id, after")
    .eq("organisation_id", owner.orgId)
    .in("entity", ["timesheet_decisions", "work_units", "timesheet_lines"]);
  // The decisions and Work Units Confirm wrote are lira. Line rows are left out: the card's own
  // read refreshes the lines as the person before Confirm (web), as in lira-timesheet-fill.
  const written = audit!.filter((r) => r.entity !== "timesheet_lines");
  expect(written.length).toBeGreaterThanOrEqual(4);
  for (const row of written) {
    expect(row.channel, row.entity).toBe("lira");
    expect(row.actor_id, row.entity).toBe(owner.userId);
  }
  const batch = audit!.find((r) => r.action === "timesheet.clean_approved");
  expect(batch).toMatchObject({ channel: "lira", actor_id: owner.userId });
  expect(batch?.after).toMatchObject({ approved: 2, strict: true });
});
