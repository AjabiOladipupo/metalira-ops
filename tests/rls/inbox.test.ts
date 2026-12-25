/**
 * The manager inbox (slice 4.1b): src/server/home/inbox.ts run as real signed-in people. Each sees
 * only what they may decide or already open, oldest first, never their own request. Shift requests
 * are in shift-swaps.test.ts; approving uses the screens' own actions.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { ALL_MODULES_ON } from "@/lib/modules";
import { periodFor } from "@/lib/timesheets/minutes";
import { plainSay } from "@/lib/words";
import { loadInbox, type InboxItem } from "@/server/home/inbox";
import { managerMemberships } from "@/server/identity/active-org";
import { loadMemberships } from "@/server/identity/session";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const today = lagosToday();
let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let lead: TestUser;
let finance: TestUser;
let mine: string;
let notMine: string;

async function worker(first: string, lineManager: string | null) {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `IB-${first}`,
      first_name: first,
      last_name: "Quill",
      employment_type: "permanent",
      start_date: "2025-01-06",
      line_manager_membership_id: lineManager,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function inbox(user: TestUser | TenantUser) {
  const active = managerMemberships(await loadMemberships(user.client, user.id)).find(
    (m) => m.organisationId === owner.orgId,
  )!;
  const read = await loadInbox({
    supabase: user.client,
    organisationId: owner.orgId,
    userId: user.id,
    access: active.access,
    modules: ALL_MODULES_ON,
    say: plainSay,
  });
  expect(read.unavailable).toEqual([]);
  return read;
}

const of = (items: InboxItem[], kind: InboxItem["kind"]) =>
  items.filter((i) => i.kind === kind).map((i) => i.name);

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ib-owner", `Inbox Org ${randomUUID().slice(0, 6)}`);
  lead = await createTestUser("ib-lead");
  finance = await createTestUser("ib-finance");
  for (const [user, role] of [
    [lead, "line_manager"],
    [finance, "finance"],
  ] as const) {
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(added.error).toBeNull();
  }
  const { rows } = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, lead.id],
  );
  mine = await worker("Amina", rows[0]!.id);
  notMine = await worker("Bola", null);
  const preset = await owner.client.rpc("apply_leave_preset", {
    p_organisation_id: owner.orgId,
    p_preset: "B",
  });
  expect(preset.error).toBeNull();
  const annual = (
    await admin.from("leave_types").select("id, code").eq("organisation_id", owner.orgId)
  ).data!.find((t) => t.code === "annual")!.id;
  // Bola asked first, so is listed first.
  const start = addDays(today, 20);
  for (const [w, sent] of [
    [notMine, "3 days"],
    [mine, "1 day"],
  ] as const) {
    await db.query(
      `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days, created_at)
       values ($1, $2, $3, $4, $5, $5, 1, now() - $6::interval)`,
      [owner.orgId, w, annual, Number(start.slice(0, 4)), start, sent],
    );
  }
  // Yesterday as a pending day each (no shift), placed without the refresh that would make it.
  const yesterday = addDays(today, -1);
  const period = periodFor(yesterday, 20);
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  for (const w of [mine, notMine]) {
    const added = await db.query<{ id: string }>(
      `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4) returning id`,
      [owner.orgId, w, period.start, period.end],
    );
    await db.query(
      `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
         no_shift_punch_id, status)
       values ($1, $2, $3, $4, gen_random_uuid(), 'pending')`,
      [owner.orgId, added.rows[0]!.id, w, yesterday],
    );
  }
  await db.query("commit");
});

afterAll(async () => {
  await db.end();
});

describe("the inbox", () => {
  it("shows the owner what is theirs to decide, oldest first", async () => {
    const { items } = await inbox(owner);
    // Amina has a line manager, who decides first: not the owner's yet.
    expect(of(items, "leave")).toEqual(["Bola Quill"]);
    expect(of(items, "timesheets").sort()).toEqual(["Amina Quill", "Bola Quill"]);
    expect([...items].sort((a, b) => Date.parse(a.since) - Date.parse(b.since))).toEqual(items);
  });

  it("shows a line manager their own people only", async () => {
    const { items } = await inbox(lead);
    expect(of(items, "leave")).toEqual(["Amina Quill"]);
    expect(of(items, "timesheets")).toEqual(["Amina Quill"]);
    expect(items.find((i) => i.kind === "timesheets")).toMatchObject({
      href: expect.stringContaining("q=IB-Amina"),
    });
  });

  it("gives Finance no leave or hours to decide", async () => {
    const { items } = await inbox(finance);
    expect(items.filter((i) => i.kind === "leave" || i.kind === "timesheets")).toEqual([]);
  });

  it("never lists a bank change to the person who asked for it", async () => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.organisation_bank_accounts (organisation_id, bank_name,
         account_name, bank_account_enc, bank_account_last4, status, requested_by)
       values ($1, 'Zenith Bank', 'Inbox Org', '\\x00',
         '1234', 'pending', $2)`,
      [owner.orgId, owner.id],
    );
    await db.query("commit");
    expect(of((await inbox(owner)).items, "company_bank")).toEqual([]);
    expect(of((await inbox(finance)).items, "company_bank")).toEqual(["Company bank account"]);
  });
});
