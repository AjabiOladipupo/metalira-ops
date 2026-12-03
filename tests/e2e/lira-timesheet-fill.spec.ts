/**
 * Slice L2.7: Lira's timesheet fill-and-approve card (owner's request of 3 Dec 2026, docs/LIRA.md
 * "Timesheet fill-and-approve"). An owner asks; the card lists each day with before and after
 * hours, the hours billed per client and what it leaves for a person; only Confirm writes: a
 * correction for the incomplete day (punches unchanged), then the approvals, audited `lira`.
 *
 * Seeded as in tests/e2e/timesheets.spec.ts, three days ago so the shifts are over: Musa and
 * Halima clocked in and out inside the site (clean), Ngozi clocked in with no clock-out
 * (incomplete), and Bisi never clocked in (a no-show, never filled). The model is the scripted
 * test model (src/server/lira/test-model.ts).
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
  const owner = await createOwner("lira-fill", `Kola Guarding ${uniqueSuffix()}`);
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
    { first: "Bisi", last: "Ade", punches: "none" },
  ] as const;
  const ids: Record<string, string> = {};
  const db = await pgClient();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, org, clientId, `LF-${contract.slice(0, 6)}`],
    );
    await db.query("commit");
    for (const [i, p] of people.entries()) {
      const w = await admin
        .from("workers")
        .insert({
          organisation_id: org,
          staff_id: `EMP-20${i}`,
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
      if (p.punches !== "none") await punch("in", at("07:00"));
      if (p.punches === "both") await punch("out", at("19:00"));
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

test("fill and approve timesheet days from one card, audited as lira", async ({ page }) => {
  test.setTimeout(180_000);
  const { owner, ids } = await seed();
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const panel = await ask(
    page,
    `propose timesheets.fill_and_approve ${JSON.stringify({ from: DAY, to: DAY })}`,
  );
  const card = panel.getByTestId("lira-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText(
    "Fills 1 day to their rostered hours (12 h added, no overtime), then approves 3 days (1 filled, 2 clean)",
  );
  await expect(card).toContainText(
    "1 day left for a person on the Timesheets screen: no clock-in (no-show) 1.",
  );
  await expect(card).toContainText("Ngozi Eze (EMP-202)");
  await expect(card).toContainText("0 min, no clock-out, pending");
  await expect(card).toContainText("12 h, filled and approved");
  await expect(card).toContainText("Musa Bello (EMP-200)");
  await expect(card).toContainText("Filled hours billed: Coastline Logistics");
  await expect(card).toContainText("1 day billed (1 by the shift): 12 h, 12 h of it filled");
  await expect(card).not.toContainText("Bisi Ade");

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
  const punchesBefore = (
    await admin.from("punches").select("id, recorded_at").eq("organisation_id", owner.orgId)
  ).data;

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByTestId("lira-card-state")).toHaveText(
    "1 day filled and 3 days approved. Days left for a person are on Timesheets.",
    { timeout: 30_000 },
  );

  const after = await lines();
  const byWorker = Object.fromEntries(after.map((l) => [l.worker_id, l]));
  expect(byWorker[ids.Ngozi!]).toMatchObject({ status: "approved", worked_minutes: 720 });
  expect(byWorker[ids.Musa!]).toMatchObject({ status: "approved", worked_minutes: 720 });
  expect(byWorker[ids.Halima!]).toMatchObject({ status: "approved", worked_minutes: 720 });
  expect(byWorker[ids.Bisi!]).toMatchObject({ status: "pending", worked_minutes: 0 });

  // The punches never change (rule 4): the fill is a correction row with the reason.
  const punchesAfter = (
    await admin.from("punches").select("id, recorded_at").eq("organisation_id", owner.orgId)
  ).data;
  expect(punchesAfter).toEqual(punchesBefore);
  const { data: corrections } = await admin
    .from("timesheet_corrections")
    .select("id, kind, minutes, ot_minutes, reason, actor_id")
    .eq("organisation_id", owner.orgId);
  expect(corrections).toHaveLength(1);
  expect(corrections![0]).toMatchObject({
    kind: "set_minutes",
    minutes: 720,
    ot_minutes: 0,
    actor_id: owner.userId,
  });
  expect(corrections![0]!.reason).toMatch(/^Filled to rostered hours via Lira on request of /);

  // Three billable Work Units, and every row the card wrote is audited lira, as the owner.
  const { data: units } = await admin
    .from("work_units")
    .select("id, billable, quantity_minutes")
    .eq("organisation_id", owner.orgId);
  expect(units).toHaveLength(3);
  expect(units!.every((u) => u.billable && u.quantity_minutes === 720)).toBe(true);
  const { data: audit } = await admin
    .from("audit_log")
    .select("entity, channel, actor_id")
    .eq("organisation_id", owner.orgId)
    .in("entity", ["timesheet_corrections", "timesheet_decisions", "work_units"]);
  expect(audit!.length).toBeGreaterThanOrEqual(7);
  for (const row of audit!) {
    expect(row.channel, row.entity).toBe("lira");
    expect(row.actor_id, row.entity).toBe(owner.userId);
  }
});
