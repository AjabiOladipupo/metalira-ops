/**
 * Slice MC.1: manager clock-in against the real database.
 * - Links: owner, super admin, admin and HR start and cancel; finance, ops_manager and line
 *   managers can't. Only when a manager login in the company signs in with the record's email;
 *   never to one's own record or login; never for a record with a login of its own (here an
 *   open worker invite), an ended record, or a manager login already linked. The manager accepts
 *   once, from their own session; that sets memberships.worker_id and changes no role or pack.
 *   Unlink is owner or super admin only, never on a day with clock-ins. Rows are never deleted or
 *   written through the Data API.
 * - Reads: the starters read the company's links; the manager their own; nobody else, and never
 *   another company's.
 * - record_punch accepts a linked manager (any role) and still refuses an unlinked one.
 * - The linked record is the manager's own: they can't approve, reject or correct their own
 *   timesheet day, nor decide their own leave. They read their own payslips through my_payslips
 *   and nothing else widens.
 * - Review fixes (5 Dec 2026): own pay is never changed by oneself (MLPOW) and a run holding it
 *   is approved or released only with the tick (MLPOA); the refusals stay after an unlink; a
 *   line manager's site reach is unchanged by a link; owner-only links for owners and super
 *   admins (MLMCE); a recent email change (MLMCB), a demoted starter, 3 starts a day (MLMCA) and
 *   Lira (MLMCD) are refused; a linked manager's punch makes the same timesheet line and Work
 *   Unit as a worker's at a client site, and none at an office.
 * - Re-review fixes (5 Dec 2026): reversals, carried instalments and tax inputs follow the own-pay
 *   rule; a linked record's reportees never become the manager's; the patched functions hold no
 *   my_worker_ids() refusal; own-pay refusals fail closed; a new record (MLMCB) or a login whose
 *   own email changed (MLMCF) waits 7 days; a linked punch needs the worker app notice.
 * - L2.20 (security review L1): after an unlink, raising, following up, closing or drafting
 *   (Lira) a query about one's own former record is refused (MLQY4).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import type { Database } from "@/types/db";

import { makeLookup } from "./helpers/bank-lookup";
import { APP_NOTICE } from "@/lib/messages/consent";

import { approveRun, download, enc, makeBatch, seedSubmittedRun } from "./helpers/payout";
import { addPayrollWorker, SHA, seedPayrollRun } from "./helpers/payroll";
import { needsLeaveRoom } from "./helpers/leave-room";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  insertMembershipAsOwner,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "admin" | "hr" | "finance" | "ops" | "lm" | "mgr" | "mgrHr" | "stranger",
  TestUser
>;
const membership = {} as Record<"mgr" | "mgrHr", string>;
/** mgr's and mgrHr's records, a record with an invite, a leaver, hr's own, another company's. */
const W = {} as Record<"mgr" | "mgrHr" | "invited" | "ended" | "hrOwn" | "elsewhere", string>;
let counter = 0;
let today: string;

async function addMember(user: TestUser, role: Role, orgId = owner.orgId): Promise<string> {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
  const { data } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", orgId)
    .eq("user_id", user.id)
    .single();
  return data!.id;
}

async function addWorker(
  extra: Partial<Database["public"]["Tables"]["workers"]["Insert"]> = {},
  orgId = owner.orgId,
  fresh = false,
): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `MC-${String(counter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`,
      first_name: "Ada",
      last_name: `Clock ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  if (!fresh) await settle(data!.id);
  return data!.id;
}

/** Re-review L-C: a record added in the last 7 days can't be linked; age its insert row. */
async function settle(workerId: string): Promise<void> {
  await asTableOwner(
    `update public.audit_log set at = now() - interval '8 days'
     where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
    [workerId],
  );
}

/** Reads the worker app notice for a linked login (re-review L-E). */
async function readAppNotice(client: Client, orgId = owner.orgId): Promise<void> {
  const read = await client.rpc("record_app_notice_reading", {
    p_organisation_id: orgId,
    p_notice_version: APP_NOTICE.version,
  });
  expect(read.error).toBeNull();
}

/** Runs one statement as the table owner, with only the `always` triggers firing. */
async function asTableOwner(sql: string, params: unknown[]): Promise<void> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** A new manager login of `role` and an employee record with the same email. */
async function freshPair(label: string, role: Role): Promise<{ user: TestUser; worker: string }> {
  const user = await createTestUser(`mc-${label}`, `Fresh ${label}`);
  await addMember(user, role);
  const worker = await addWorker({ email: user.email });
  return { user, worker };
}

const start = (client: Client, workerId: string, orgId = owner.orgId) =>
  client.rpc("start_manager_clock_link", { p_organisation_id: orgId, p_worker_id: workerId });
const accept = (client: Client, linkId: string) =>
  client.rpc("accept_manager_clock_link", { p_link_id: linkId });
const cancel = (client: Client, linkId: string, orgId = owner.orgId) =>
  client.rpc("cancel_manager_clock_link", { p_organisation_id: orgId, p_link_id: linkId });
const unlink = (client: Client, workerId: string) =>
  client.rpc("unlink_manager_clock_link", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
  });
const state = async (client: Client, workerId: string) => {
  const { data, error } = await client.rpc("manager_clock_link_state", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
  });
  return { data: data as { state: string; link_id?: string } | null, error };
};

function punch(client: Client, workerId: string, orgId = owner.orgId) {
  const now = new Date().toISOString();
  return client.rpc("record_punch", {
    p_expected_organisation_id: orgId,
    p_expected_worker_id: workerId,
    p_client_event_id: randomUUID(),
    p_kind: "in",
    p_device_time: now,
    p_sent_device_time: now,
    p_elapsed_ms: 0,
    p_site_id: null as unknown as string,
    p_latitude: null as unknown as number,
    p_longitude: null as unknown as number,
    p_accuracy_m: null as unknown as number,
    p_outside_reason: null as unknown as string,
    p_outside_note: null as unknown as string,
    p_has_selfie: false,
  });
}

async function workerIdOf(userId: string, orgId = owner.orgId): Promise<string | null> {
  const { rows } = await db.query<{ worker_id: string | null }>(
    "select worker_id from public.memberships where organisation_id = $1 and user_id = $2",
    [orgId, userId],
  );
  return rows[0]?.worker_id ?? null;
}

/** Starts (as HR) and accepts (as the manager) a link for `workerId`. */
async function link(manager: TestUser, workerId: string): Promise<string> {
  const started = await start(staff.hr.client, workerId);
  expect(started.error).toBeNull();
  const linkId = (started.data as { link_id: string }).link_id;
  const accepted = await accept(manager.client, linkId);
  expect(accepted.error).toBeNull();
  return linkId;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("mc-owner", "Manager Clock Org");
  other = await createTenantUser("mc-other", "Manager Clock Elsewhere");
  for (const key of ["admin", "hr", "finance", "ops", "lm", "mgr", "mgrHr", "stranger"] as const) {
    staff[key] = await createTestUser(`mc-${key.toLowerCase()}`, `Manager ${key}`);
  }
  await addMember(staff.admin, "admin");
  await addMember(staff.hr, "hr");
  await addMember(staff.finance, "finance");
  await addMember(staff.ops, "ops_manager");
  await addMember(staff.lm, "line_manager");
  membership.mgr = await addMember(staff.mgr, "ops_manager");
  membership.mgrHr = await addMember(staff.mgrHr, "hr");
  // The stranger is a manager in the other company only.
  await addMember(staff.stranger, "admin", other.orgId);

  W.mgr = await addWorker({ email: staff.mgr.email });
  W.mgrHr = await addWorker({ email: staff.mgrHr.email });
  W.hrOwn = await addWorker({ email: staff.hr.email });
  W.ended = await addWorker({ email: staff.lm.email });
  await asTableOwner(
    "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
    [W.ended],
  );
  // A record with a worker-app login on its way: an open invite.
  W.invited = await addWorker({ email: staff.finance.email });
  const invite = await staff.hr.client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [W.invited],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  W.elsewhere = await addWorker({ email: staff.stranger.email }, other.orgId);

  const { rows } = await db.query<{ today: string }>(
    "select private.org_today($1)::text as today",
    [owner.orgId],
  );
  today = rows[0]!.today;
});

afterAll(async () => {
  await db?.end();
});

describe("starting a link", () => {
  it("shows the state to owner, admin and HR, and refuses everyone else", async () => {
    for (const client of [owner.client, staff.admin.client, staff.hr.client]) {
      const s = await state(client, W.mgr);
      expect(s.error).toBeNull();
      expect(s.data?.state).toBe("eligible");
    }
    for (const client of [staff.finance.client, staff.ops.client, staff.lm.client]) {
      expect((await state(client, W.mgr)).error?.code).toBe("MLMC1");
    }
    expect((await state(other.client, W.mgr)).error?.code).toBe("MLMC1");
  });

  it("refuses finance, ops_manager, line managers and another company", async () => {
    for (const client of [staff.finance.client, staff.ops.client, staff.lm.client]) {
      expect((await start(client, W.mgr)).error?.code).toBe("MLMC1");
    }
    expect((await start(other.client, W.mgr)).error?.code).toBe("MLMC1");
    expect((await start(other.client, W.mgr, other.orgId)).error?.code).toBe("MLMC7");
    const { rows } = await db.query(
      "select count(*)::int as n from public.manager_clock_links where worker_id = $1",
      [W.mgr],
    );
    expect(rows[0].n).toBe(0);
  });

  it("refuses one's own record, a record with a login, a leaver, and no matching email", async () => {
    expect((await start(staff.hr.client, W.hrOwn)).error?.code).toBe("MLMC6");
    expect((await state(staff.hr.client, W.hrOwn)).data?.state).toBe("self");
    expect((await start(owner.client, W.invited)).error?.code).toBe("MLMC3");
    expect((await state(owner.client, W.invited)).data?.state).toBe("has_login");
    expect((await start(owner.client, W.ended)).error?.code).toBe("MLMC5");
    const nobody = await addWorker({ email: `nobody-${randomUUID()}@example.test` });
    expect((await start(owner.client, nobody)).error?.code).toBe("MLMC2");
    const noEmail = await addWorker();
    expect((await start(owner.client, noEmail)).error?.code).toBe("MLMC2");
    // A manager of another company never matches, even with the same email.
    const twin = await addWorker({ email: staff.stranger.email });
    expect((await start(owner.client, twin)).error?.code).toBe("MLMC2");
  });

  it("never writes the table, nor a manager's worker record, through the Data API", async () => {
    const planted = await owner.client.from("manager_clock_links").insert({
      organisation_id: owner.orgId,
      worker_id: W.mgr,
      membership_id: membership.mgr,
      manager_user_id: staff.mgr.id,
      requested_by: owner.id,
      expires_at: "2099-01-01T00:00:00Z",
    });
    expect(planted.error).not.toBeNull();
    const set = await staff.mgr.client
      .from("memberships")
      .update({ worker_id: W.mgr })
      .eq("id", membership.mgr)
      .select("id");
    expect(set.error !== null || (set.data ?? []).length === 0).toBe(true);
    expect(await workerIdOf(staff.mgr.id)).toBeNull();
  });
});

describe("accepting, reading and clocking in", () => {
  let linkId: string;

  it("keeps an unlinked manager out of record_punch", async () => {
    expect((await punch(staff.mgr.client, W.mgr)).error?.code).toBe("MLPU1");
  });

  it("lets HR start, the manager read it, and nobody else read it", async () => {
    const started = await start(staff.hr.client, W.mgr);
    expect(started.error).toBeNull();
    linkId = (started.data as { link_id: string }).link_id;
    expect((await state(owner.client, W.mgr)).data?.state).toBe("pending");
    // A second start for the same record is refused.
    expect((await start(owner.client, W.mgr)).error?.code).toBe("MLMC3");

    const mine = await staff.mgr.client.rpc("my_manager_clock_links");
    expect(mine.error).toBeNull();
    expect((mine.data as { id: string }[]).map((l) => l.id)).toEqual([linkId]);
    const ownRow = await staff.mgr.client.from("manager_clock_links").select("id");
    expect(ownRow.data?.map((r) => r.id)).toEqual([linkId]);

    for (const client of [owner.client, staff.admin.client, staff.hr.client]) {
      const { data } = await client.from("manager_clock_links").select("id").eq("id", linkId);
      expect(data?.length).toBe(1);
    }
    for (const client of [
      staff.finance.client,
      staff.ops.client,
      staff.lm.client,
      other.client,
      staff.stranger.client,
    ]) {
      const { data } = await client.from("manager_clock_links").select("id").eq("id", linkId);
      expect(data ?? []).toEqual([]);
    }
    const theirs = await staff.lm.client.rpc("my_manager_clock_links");
    expect(theirs.data).toEqual([]);
  });

  it("lets only the named manager accept, once, and changes no role or pack", async () => {
    expect((await accept(staff.ops.client, linkId)).error?.code).toBe("MLMC7");
    expect((await accept(owner.client, linkId)).error?.code).toBe("MLMC7");
    const read =
      "select role::text, packs::text[], approver_since from public.memberships where id = $1";
    const before = await db.query(read, [membership.mgr]);
    const accepted = await accept(staff.mgr.client, linkId);
    expect(accepted.error).toBeNull();
    expect(await workerIdOf(staff.mgr.id)).toBe(W.mgr);
    const after = await db.query(read, [membership.mgr]);
    expect(after.rows).toEqual(before.rows);
    expect((await accept(staff.mgr.client, linkId)).error?.code).toBe("MLMC7");
    expect((await state(staff.hr.client, W.mgr)).data?.state).toBe("linked");
    // Audited: the start, the acceptance and the membership change.
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and entity_id in ($2, $3)`,
      [owner.orgId, linkId, membership.mgr],
    );
    expect(rows[0]!.n).toBeGreaterThanOrEqual(3);
  });

  it("records a linked manager's punch for their own record, after the location notice", async () => {
    // No notice read yet: refused as for a worker.
    expect((await punch(staff.mgr.client, W.mgr)).error?.code).toBe("MLPU6");
    const read = await staff.mgr.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "location",
      p_notice_version: "1.0",
    });
    expect(read.error).toBeNull();
    // Re-review L-E: a linked login also reads the worker app notice first.
    expect((await punch(staff.mgr.client, W.mgr)).error?.code).toBe("MLPU6");
    await readAppNotice(staff.mgr.client);
    // Someone else's record is still refused.
    expect((await punch(staff.mgr.client, W.mgrHr)).error?.code).toBe("MLPU9");
    const recorded = await punch(staff.mgr.client, W.mgr);
    expect(recorded.error).toBeNull();
    const id = (recorded.data as { id: string }).id;
    const { rows } = await db.query(
      "select worker_id, recorded_by_user, organisation_id from public.punches where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({
      worker_id: W.mgr,
      recorded_by_user: staff.mgr.id,
      organisation_id: owner.orgId,
    });
    const ctx = await staff.mgr.client.rpc("my_clock_context", { p_organisation_id: owner.orgId });
    expect(ctx.error).toBeNull();
    expect((ctx.data as { worker_id: string }).worker_id).toBe(W.mgr);
  });

  it("still refuses an unlinked manager, in this company or another", async () => {
    expect((await punch(staff.ops.client, W.mgr)).error?.code).toBe("MLPU1");
    expect((await punch(staff.finance.client, W.invited)).error?.code).toBe("MLPU1");
    expect((await punch(staff.stranger.client, W.elsewhere, other.orgId)).error?.code).toBe(
      "MLPU1",
    );
    // The linked manager can't clock in to another company with their record.
    expect((await punch(staff.mgr.client, W.mgr, other.orgId)).error).not.toBeNull();
  });

  it("refuses a start for a manager login already linked", async () => {
    const second = await addWorker();
    await db.query("update public.workers set email = $1 where id = $2", [staff.mgr.email, second]);
    expect((await start(owner.client, second)).error?.code).toBe("MLMC4");
  });

  it("unlinks for an owner only, never on a day with clock-ins", async () => {
    expect((await unlink(staff.hr.client, W.mgr)).error?.code).toBe("MLMC1");
    expect((await unlink(staff.admin.client, W.mgr)).error?.code).toBe("MLMC1");
    expect((await unlink(owner.client, W.mgr)).error?.code).toBe("MLMC8");
    expect(await workerIdOf(staff.mgr.id)).toBe(W.mgr);
    // A linked finance manager with no punches unlinks; the record can be linked again.
    const pair = await freshPair("unlink", "finance");
    const id = await link(pair.user, pair.worker);
    expect(await workerIdOf(pair.user.id)).toBe(pair.worker);
    expect((await unlink(owner.client, pair.worker)).error).toBeNull();
    expect(await workerIdOf(pair.user.id)).toBeNull();
    expect((await state(owner.client, pair.worker)).data?.state).toBe("eligible");
    expect((await punch(pair.user.client, pair.worker)).error?.code).toBe("MLPU1");
    // History stays: never deleted.
    const { rows } = await db.query(
      "select status, close_reason from public.manager_clock_links where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({ status: "unlinked", close_reason: "unlinked" });
  });
});

describe("cancel and decline", () => {
  it("lets the starters cancel and the manager decline a waiting link, nobody else", async () => {
    const pair = await freshPair("cancel", "line_manager");
    const started = await start(owner.client, pair.worker);
    expect(started.error).toBeNull();
    const id = (started.data as { link_id: string }).link_id;
    expect((await cancel(staff.finance.client, id)).error?.code).toBe("MLMC1");
    expect((await cancel(staff.lm.client, id)).error?.code).toBe("MLMC1");
    expect((await cancel(other.client, id, other.orgId)).error?.code).toBe("MLMC7");
    // Another manager can't decline it for them.
    expect((await cancel(staff.mgr.client, id)).error?.code).toBe("MLMC1");
    expect((await cancel(pair.user.client, id)).error).toBeNull();
    const { rows } = await db.query(
      "select status, close_reason, closed_by from public.manager_clock_links where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({
      status: "cancelled",
      close_reason: "declined",
      closed_by: pair.user.id,
    });
    expect((await accept(pair.user.client, id)).error?.code).toBe("MLMC7");

    const again = await start(staff.admin.client, pair.worker);
    expect(again.error).toBeNull();
    const second = (again.data as { link_id: string }).link_id;
    expect((await cancel(staff.hr.client, second)).error).toBeNull();
    expect((await cancel(staff.hr.client, second)).error?.code).toBe("MLMC7");
  });

  it("never deletes a link row, even with the secret key", async () => {
    const { error } = await admin.from("manager_clock_links").delete().eq("worker_id", W.mgr);
    expect(error?.code).toBe("MLMC9");
    const { rows } = await db.query(
      "select count(*)::int as n from public.manager_clock_links where worker_id = $1",
      [W.mgr],
    );
    expect(rows[0].n).toBeGreaterThan(0);
  });
});

describe("the linked record is the manager's own", () => {
  const line = randomUUID();

  beforeAll(async () => {
    // W.mgr stays linked from above.
    expect(await workerIdOf(staff.mgr.id)).toBe(W.mgr);
    const sheet = randomUUID();
    await asTableOwner(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, '2026-11-20', '2026-12-19')`,
      [sheet, owner.orgId, W.mgr],
    );
    await asTableOwner(
      `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
         shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes,
         status, exceptions)
       values ($1, $2, $3, $4, '2026-11-21', gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), 480, 470, 0, 'pending', '{}')`,
      [line, owner.orgId, sheet, W.mgr],
    );
  });

  it("can't approve, reject or correct their own timesheet day; another manager can", async () => {
    const approve = await staff.mgr.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: line,
    });
    expect(approve.error?.code).toBe("MLTA1");
    const reject = await staff.mgr.client.rpc("reject_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: line,
      p_reason: "Not on site per gate book",
    });
    expect(reject.error?.code).toBe("MLTA1");
    const correct = await staff.mgr.client.rpc("add_timesheet_correction", {
      p_organisation_id: owner.orgId,
      p_line_id: line,
      p_kind: "set_minutes",
      p_minutes: 480,
      p_ot_minutes: 0,
      p_reason: "Left the gate book unsigned",
    });
    expect(correct.error?.code).toBe("MLTS1");
    // Another ops manager may decide it (the database's own check, without writing).
    const { rows } = await db.query<{ ok: boolean; mine: boolean }>(
      `select private.timesheet_can_decide($1, $2) as ok, $2 in (select private.my_worker_ids()) as mine`,
      [owner.orgId, W.mgr],
    );
    // As the table owner no one is signed in: nobody may decide, and the record is nobody's own.
    expect(rows[0]).toEqual({ ok: false, mine: false });
  });

  it("can't decide their own leave", async (ctx) => {
    await link(staff.mgrHr, W.mgrHr);
    const preset = await owner.client.rpc("apply_leave_preset", {
      p_organisation_id: owner.orgId,
      p_preset: "B",
    });
    expect(preset.error).toBeNull();
    const type = await admin
      .from("leave_types")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("code", "annual")
      .single();
    // Next Monday: a working day in the default week, in this leave year.
    const d = new Date(`${today}T00:00:00Z`);
    const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
    d.setUTCDate(d.getUTCDate() + 8 - dow);
    const day = d.toISOString().slice(0, 10);
    needsLeaveRoom(ctx, today, day);
    const { rows } = await db.query<{ id: string }>(
      `insert into public.leave_requests
         (organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days, reason)
       values ($1, $2, $3, $4, $5, $5, 1, 'Family visit')
       returning id`,
      [owner.orgId, W.mgrHr, type.data!.id, Number(day.slice(0, 4)), day],
    );
    const id = rows[0]!.id;
    const decide = (client: Client, fn: "decide_leave_line_manager" | "decide_leave_hr") =>
      client.rpc(fn, { p_organisation_id: owner.orgId, p_request_id: id, p_decision: "approved" });
    expect((await decide(staff.mgrHr.client, "decide_leave_line_manager")).error).not.toBeNull();
    // No line manager named: an owner decides step 1; step 2 is never the person's own.
    expect((await decide(owner.client, "decide_leave_line_manager")).error).toBeNull();
    expect((await decide(staff.mgrHr.client, "decide_leave_hr")).error?.code).toBe("MLLQ6");
    expect((await decide(staff.hr.client, "decide_leave_hr")).error).toBeNull();
  });

  it("reads their own payslips through my_payslips, and no one else's pay", async () => {
    const mine = await staff.mgr.client.rpc("my_payslips", { p_organisation_id: owner.orgId });
    expect(mine.error).toBeNull();
    // An ops_manager reads no payslip or pay rate rows, linked or not.
    const slips = await staff.mgr.client.from("payslips").select("id").limit(5);
    expect(slips.data ?? []).toEqual([]);
    const pay = await staff.mgr.client.from("pay_rates").select("id").limit(5);
    expect(pay.data ?? []).toEqual([]);
    // Bank change requests: their own record's only.
    const banks = await staff.mgr.client
      .from("bank_detail_changes")
      .select("worker_id")
      .neq("worker_id", W.mgr)
      .limit(5);
    expect(banks.data ?? []).toEqual([]);
  });
});

/** Runs `sql` as `userId` signed in, in a transaction that is rolled back. */
async function asMember(
  userId: string,
  sql: string,
  params: unknown[],
  lira = false,
  method = "otp",
) {
  await db.query("begin");
  try {
    // "untrusted": a password session whose password isn't trusted (session_uid() is null).
    const untrusted = method === "untrusted";
    if (untrusted) {
      await db.query(
        "update auth.users set raw_app_meta_data = raw_app_meta_data - 'password_set_at' where id = $1",
        [userId],
      );
    }
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(db, {
        sub: userId,
        role: "authenticated",
        amr: [{ method: untrusted ? "password" : method }],
      }),
    ]);
    if (lira) await db.query("select set_config('metalira.audit_channel', 'lira', true)");
    return await db.query(sql, params);
  } finally {
    await db.query("rollback");
  }
}

/** The annual leave type (preset B, applied once) and a one-day request for `workerId`. */
async function leaveRequestFor(workerId: string): Promise<string | null> {
  const found = await admin
    .from("leave_types")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("code", "annual")
    .maybeSingle();
  let typeId = found.data?.id;
  if (!typeId) {
    const preset = await owner.client.rpc("apply_leave_preset", {
      p_organisation_id: owner.orgId,
      p_preset: "B",
    });
    expect(preset.error).toBeNull();
    const again = await admin
      .from("leave_types")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("code", "annual")
      .single();
    typeId = again.data!.id;
  }
  // The Monday after next: a working day in the default week.
  const d = new Date(`${today}T00:00:00Z`);
  const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + 15 - dow);
  const day = d.toISOString().slice(0, 10);
  if (day.slice(0, 4) !== today.slice(0, 4)) return null;
  const { rows } = await db.query<{ id: string }>(
    `insert into public.leave_requests
       (organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days, reason)
     values ($1, $2, $3, $4, $5, $5, 1, 'Family visit')
     returning id`,
    [owner.orgId, workerId, typeId, Number(day.slice(0, 4)), day],
  );
  return rows[0]!.id;
}

/** A pending timesheet day for `workerId` (triggers off). */
async function pendingDay(workerId: string): Promise<string> {
  const sheet = randomUUID();
  const line = randomUUID();
  await asTableOwner(
    `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
     values ($1, $2, $3, '2026-11-20', '2026-12-19')`,
    [sheet, owner.orgId, workerId],
  );
  await asTableOwner(
    `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
       shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes,
       status, exceptions)
     values ($1, $2, $3, $4, '2026-11-22', gen_random_uuid(), gen_random_uuid(),
       gen_random_uuid(), 480, 470, 0, 'pending', '{}')`,
    [line, owner.orgId, sheet, workerId],
  );
  return line;
}

const payRate = (client: Client, workerId: string) =>
  client.rpc("add_pay_rate", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
    p_rate: {
      pay_type: "monthly",
      basic_kobo: "6500000",
      housing_kobo: "3600000",
      transport_kobo: "2400000",
      other_allowances_kobo: "0",
      daily_rate_kobo: null,
      hourly_rate_kobo: null,
      effective_from: addDays(lagosToday(), 30),
    },
  });

describe("own pay (owner decision, 5 Dec 2026)", () => {
  it("refuses a linked manager's own pay rate, adjustment and off-cycle run (MLPOW)", async () => {
    // mgrHr (HR) is linked to W.mgrHr above.
    expect(await workerIdOf(staff.mgrHr.id)).toBe(W.mgrHr);
    expect((await payRate(staff.mgrHr.client, W.mgrHr)).error?.code).toBe("MLPOW");
    // Another HR may set it.
    expect((await payRate(staff.hr.client, W.mgrHr)).error).toBeNull();
    const direct = await staff.mgrHr.client.from("pay_rates").insert({
      organisation_id: owner.orgId,
      worker_id: W.mgrHr,
      pay_type: "monthly",
      basic_kobo: 1,
      effective_from: addDays(lagosToday(), 40),
    } as never);
    expect(direct.error).not.toBeNull();
    const adjustment = await staff.mgrHr.client.rpc("add_payroll_adjustment", {
      p_organisation_id: owner.orgId,
      p_run_id: randomUUID(),
      p_worker_id: W.mgrHr,
      p_kind: "earning",
      p_label: "Bonus",
      p_amount_kobo: "100000",
      p_pensionable: false,
      p_taxable: true,
      p_instalments: 1,
      p_reason: "Own bonus",
    });
    expect(adjustment.error?.code).toBe("MLPOW");
    const offCycle = await staff.mgrHr.client.rpc("create_off_cycle_run", {
      p_organisation_id: owner.orgId,
      p_period_start: "2026-11-20",
      p_pay_date: "2026-12-16",
      p_reason: "missed",
      p_note: "Own pay",
      p_worker_ids: [W.mgrHr],
    } as never);
    expect(offCycle.error?.code).toBe("MLPOW");
  });

  it("approves and releases a run holding one's own pay only with the tick (MLPOA)", async () => {
    const boss = await createTenantUser("mc-pay-owner", "Manager Clock Pay Org");
    const hr = await createTestUser("mc-pay-hr");
    const fin = await createTestUser("mc-pay-fin");
    await addMember(hr, "hr", boss.orgId);
    await addMember(fin, "finance", boss.orgId);
    const run = await seedSubmittedRun(admin, boss, { count: 2 });
    const mine = run.workers[0]!.workerId;
    await asTableOwner("update public.workers set email = $1 where id = $2", [fin.email, mine]);
    await settle(mine);
    const started = await hr.client.rpc("start_manager_clock_link", {
      p_organisation_id: boss.orgId,
      p_worker_id: mine,
    });
    expect(started.error).toBeNull();
    const linkId = (started.data as { link_id: string }).link_id;
    expect((await accept(fin.client, linkId)).error).toBeNull();

    const has = (client: Client) =>
      client.rpc("payroll_run_has_own_pay", {
        p_organisation_id: boss.orgId,
        p_run_id: run.runId,
      });
    expect((await has(fin.client)).data).toBe(true);
    expect((await has(boss.client)).data).toBe(false);

    const clock = await admin.rpc("payroll_clock");
    const check = await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: boss.orgId,
      p_run_id: run.runId,
      p_actor: fin.id,
      p_inputs_sha256: SHA,
      p_read_started_at: clock.data!,
    });
    expect(check.error).toBeNull();
    const plain = await fin.client.rpc("approve_payroll_run", {
      p_organisation_id: boss.orgId,
      p_run_id: run.runId,
    });
    expect(plain.error?.code).toBe("MLPOA");
    const ticked = await fin.client.rpc("approve_payroll_run_own_pay", {
      p_organisation_id: boss.orgId,
      p_run_id: run.runId,
    });
    expect(ticked.error).toBeNull();

    const made = await makeBatch(admin, boss.client, boss.orgId, run.runId);
    expect(made.error).toBeNull();
    expect((await download(boss.client, boss.orgId, made.batchId)).error).toBeNull();
    const releasePlain = await fin.client.rpc("release_payroll_run", {
      p_organisation_id: boss.orgId,
      p_run_id: run.runId,
      p_batch_id: made.batchId,
      p_file_sha256: made.sha,
    });
    expect(releasePlain.error?.code).toBe("MLPOA");
    const releaseTicked = await fin.client.rpc("release_payroll_run_own_pay", {
      p_organisation_id: boss.orgId,
      p_run_id: run.runId,
      p_batch_id: made.batchId,
      p_file_sha256: made.sha,
    });
    expect(releaseTicked.error).toBeNull();

    const { rows } = await db.query<{ decision: string; own_pay_acknowledged: boolean }>(
      `select decision::text, own_pay_acknowledged from public.payroll_run_decisions
       where run_id = $1 and decision in ('approved', 'released') order by created_at`,
      [run.runId],
    );
    expect(rows).toEqual([
      { decision: "approved", own_pay_acknowledged: true },
      { decision: "released", own_pay_acknowledged: true },
    ]);
  });
});

describe("after an unlink, the record stays one's own for refusals (money review M2)", () => {
  let pair: { user: TestUser; worker: string };

  beforeAll(async () => {
    pair = await freshPair("unlinked-hr", "hr");
    await link(pair.user, pair.worker);
    expect((await unlink(owner.client, pair.worker)).error).toBeNull();
    expect(await workerIdOf(pair.user.id)).toBeNull();
  });

  it("still refuses their own pay rate, day, leave and bank change", async () => {
    expect((await payRate(pair.user.client, pair.worker)).error?.code).toBe("MLPOW");

    // HR decides only their reportees' days (the screen refuses with 42501 first); the
    // decider check every timesheet decision runs refuses one's own day.
    const line = await pendingDay(pair.worker);
    const approve = await pair.user.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: line,
    });
    expect(approve.error).not.toBeNull();
    await expect(
      asMember(pair.user.id, "select private.timesheet_assert_decider($1, $2)", [
        owner.orgId,
        pair.worker,
      ]),
    ).rejects.toMatchObject({ code: "MLTA1" });

    const leave = await leaveRequestFor(pair.worker);
    if (leave) {
      const step1 = await owner.client.rpc("decide_leave_line_manager", {
        p_organisation_id: owner.orgId,
        p_request_id: leave,
        p_decision: "approved",
      });
      expect(step1.error).toBeNull();
      const own = await pair.user.client.rpc("decide_leave_hr", {
        p_organisation_id: owner.orgId,
        p_request_id: leave,
        p_decision: "approved",
      });
      expect(own.error?.code).toBe("MLLQ6");
    }

    const lookup = await makeLookup(admin, {
      orgId: owner.orgId,
      userId: owner.id,
      purpose: "worker_bank",
      workerId: pair.worker,
      last4: "7712",
      accountName: "ADA CLOCK",
    });
    const requested = await owner.client
      .from("bank_detail_changes")
      .insert({
        organisation_id: owner.orgId,
        worker_id: pair.worker,
        bank_name: "GTBank",
        account_name: "Ada Clock",
        bank_account_enc: enc(),
        bank_account_last4: "7712",
        reason: "Moved banks",
        bank_code: lookup.bankCode,
        bank_lookup_id: lookup.id,
        bank_account_digest: lookup.digest,
        name_check: "match" as const,
      })
      .select("id")
      .single();
    expect(requested.error).toBeNull();
    const decided = await pair.user.client
      .from("bank_detail_changes")
      .update({ status: "approved" })
      .eq("id", requested.data!.id)
      .select("id");
    expect(decided.error?.code).toBe("MLBK2");
  });

  it("reads only the current link: my_payslips is refused after the unlink", async () => {
    const mine = await pair.user.client.rpc("my_payslips", { p_organisation_id: owner.orgId });
    expect(mine.error).not.toBeNull();
    const { rows } = await asMember(
      pair.user.id,
      `select ($1::uuid in (select private.my_worker_ids())) as reads,
              ($1::uuid in (select private.my_identity_worker_ids())) as refuses`,
      [pair.worker],
    );
    expect(rows[0]).toEqual({ reads: false, refuses: true });
  });
});

describe("after an unlink, TS.1's corrections still refuse one's own day", () => {
  it("skips the day in bulk adjust as own and refuses the clock-times correction (MLTS1)", async () => {
    const pair = await freshPair("unlinked-ops", "ops_manager");
    await link(pair.user, pair.worker);
    expect((await unlink(owner.client, pair.worker)).error).toBeNull();
    expect(await workerIdOf(pair.user.id)).toBeNull();
    const line = await pendingDay(pair.worker);

    const bulk = await pair.user.client.rpc("bulk_adjust_timesheet_lines", {
      p_organisation_id: owner.orgId,
      p_line_ids: [line],
      p_mode: "minutes",
      p_reason: "Gate book shows the full day",
      p_minutes: 480,
      p_ot_minutes: 0,
      p_approve: false,
      p_dry_run: false,
    });
    expect(bulk.error).toBeNull();
    const result = bulk.data as unknown as {
      done: { line_id: string }[];
      skipped: { line_id: string; code: string }[];
    };
    expect(result.done).toEqual([]);
    expect(result.skipped.find((s) => s.line_id === line)?.code).toBe("own");

    const both = await pair.user.client.rpc("add_timesheet_clock_times", {
      p_organisation_id: owner.orgId,
      p_line_id: line,
      p_in_at: "2026-11-22T06:00:00Z",
      p_out_at: "2026-11-22T14:00:00Z",
      p_reason: "Gate book shows the full day",
    });
    expect(both.error?.code).toBe("MLTS1");
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.timesheet_corrections where line_id = $1",
      [line],
    );
    expect(rows[0]!.n).toBe(0);
  });
});

describe("after an unlink, a query about one's own record is still refused (L2.20 security L1)", () => {
  let pair: { user: TestUser; worker: string };
  const raiseAbout = (client: Client, workerId: string) =>
    client.rpc("raise_staff_query", {
      p_organisation_id: owner.orgId,
      p_worker_id: workerId,
      p_kind: "lateness",
      p_subject: "Lateness at Gate A",
      p_body: "You clocked in after your shift started at Gate A. Please explain.",
      p_reply_by: addDays(today, 7),
    });
  const draftFacts = (client: Client, workerId: string) =>
    client.rpc("lira_query_draft_facts", {
      p_organisation_id: owner.orgId,
      p_worker_id: workerId,
      p_kind: "lateness",
      p_from: addDays(today, -10),
      p_to: today,
    });

  beforeAll(async () => {
    pair = await freshPair("unlinked-query", "hr");
    await link(pair.user, pair.worker);
    expect((await unlink(owner.client, pair.worker)).error).toBeNull();
    expect(await workerIdOf(pair.user.id)).toBeNull();
  });

  it("refuses Lira's draft facts and raising a query about the former record (MLQY4)", async () => {
    expect((await draftFacts(pair.user.client, pair.worker)).error?.code).toBe("MLQY4");
    expect((await raiseAbout(pair.user.client, pair.worker)).error?.code).toBe("MLQY4");
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.staff_queries where worker_id = $1",
      [pair.worker],
    );
    expect(rows[0]!.n).toBe(0);
    // HR still drafts and raises for someone else.
    const someone = await addWorker();
    expect((await draftFacts(pair.user.client, someone)).error).toBeNull();
    expect((await raiseAbout(pair.user.client, someone)).error).toBeNull();
  });

  it("refuses following up or closing a query an owner raised about it (MLQY4)", async () => {
    const raised = await raiseAbout(owner.client, pair.worker);
    expect(raised.error).toBeNull();
    const queryId = raised.data as unknown as string;
    const followUp = await pair.user.client.rpc("reply_to_staff_query", {
      p_organisation_id: owner.orgId,
      p_query_id: queryId,
      p_body: "Please reply by Friday.",
    });
    expect(followUp.error?.code).toBe("MLQY4");
    const closed = await pair.user.client.rpc("close_staff_query", {
      p_organisation_id: owner.orgId,
      p_query_id: queryId,
      p_outcome: "Explanation accepted.",
    });
    expect(closed.error?.code).toBe("MLQY4");
    const { rows } = await db.query<{ status: string; replies: number }>(
      `select q.status,
              (select count(*)::int from public.staff_query_replies r where r.query_id = q.id) as replies
         from public.staff_queries q where q.id = $1`,
      [queryId],
    );
    expect(rows[0]).toEqual({ status: "awaiting_reply", replies: 0 });
    // The unlinked login never replies as the employee either: the reply's grant keeps today's
    // link (private.staff_query_is_worker); the refusals read the identity.
    const { rows: who } = await asMember(
      pair.user.id,
      `select private.staff_query_is_worker($1, $2) as worker,
              private.staff_query_is_self($1, $2) as self`,
      [owner.orgId, pair.worker],
    );
    expect(who[0]).toEqual({ worker: false, self: true });
  });
});

describe("a link never widens a line manager's reach (security review M1)", () => {
  it("keeps line_manager_site_ids and the crew clock-in as before", async () => {
    const pair = await freshPair("lm-reach", "line_manager");
    const { rows: office } = await db.query<{ id: string }>(
      "select id from public.sites where organisation_id = $1 and kind = 'office'",
      [owner.orgId],
    );
    const officeId = office[0]!.id;
    const mapped = await admin.from("worker_assignments").insert({
      organisation_id: owner.orgId,
      worker_id: pair.worker,
      site_id: officeId,
      effective_from: "2025-01-06",
    });
    expect(mapped.error).toBeNull();
    const sites = async () =>
      (
        await asMember(
          pair.user.id,
          "select coalesce(array_agg(s::text order by s), '{}') as ids from private.line_manager_site_ids() s",
          [],
        )
      ).rows[0]!.ids as string[];
    const before = await sites();
    await link(pair.user, pair.worker);
    expect(await workerIdOf(pair.user.id)).toBe(pair.worker);
    expect(await sites()).toEqual(before);
    expect(before).not.toContain(officeId);
    // The crew clock-in reads no supervisor record from a link.
    const { rows } = await db.query<{ n: number }>(
      `select (length(d) - length(replace(d, 'private.membership_clock_linked(m.id)', '')))
         / length('private.membership_clock_linked(m.id)') as n
       from (select pg_get_functiondef('private.record_crew_punch'::regproc) as d) f`,
    );
    expect(rows[0]!.n).toBe(1);
  });
});

describe("who may link, and when (security review M2, M3, L6, L7)", () => {
  it("links an owner's login only when an owner starts it, and tells the owners", async () => {
    const second = await createTestUser("mc-second-owner", "Second Owner");
    await insertMembershipAsOwner(owner.orgId, second.id, "owner");
    const record = await addWorker({ email: second.email });
    expect((await start(staff.hr.client, record)).error?.code).toBe("MLMCE");
    expect((await start(staff.admin.client, record)).error?.code).toBe("MLMCE");
    const started = await start(owner.client, record);
    expect(started.error).toBeNull();
    const linkId = (started.data as { link_id: string }).link_id;
    expect((await accept(second.client, linkId)).error).toBeNull();
    const notice = await admin.rpc("manager_clock_link_owner_notice", { p_link_id: linkId });
    expect(notice.error).toBeNull();
    const facts = notice.data as { manager_role: string; owner_user_ids: string[] };
    expect(facts.manager_role).toBe("owner");
    expect(facts.owner_user_ids).toEqual(expect.arrayContaining([owner.id, second.id]));
    // Only an owner unlinks it.
    expect((await unlink(staff.admin.client, record)).error).not.toBeNull();
  });

  it("refuses a record whose email changed in the last 7 days (MLMCB)", async () => {
    const user = await createTestUser("mc-email-moved", "Email Moved");
    await addMember(user, "ops_manager");
    const record = await addWorker({ email: `before-${randomUUID()}@example.test` });
    // An ordinary update, audited by the row trigger.
    await db.query("update public.workers set email = $1 where id = $2", [user.email, record]);
    expect((await start(owner.client, record)).error?.code).toBe("MLMCB");
  });

  it("refuses a record added in the last 7 days (re-review L-C, MLMCB)", async () => {
    const user = await createTestUser("mc-new-record", "New Record");
    await addMember(user, "ops_manager");
    const record = await addWorker({ email: user.email }, owner.orgId, true);
    expect((await start(owner.client, record)).error?.code).toBe("MLMCB");
    await settle(record);
    const started = await start(owner.client, record);
    expect(started.error).toBeNull();
    expect(
      (await cancel(owner.client, (started.data as { link_id: string }).link_id)).error,
    ).toBeNull();
  });

  it("refuses a manager login whose own email changed in the last 7 days (re-review L-D, MLMCF)", async () => {
    const pair = await freshPair("login-email", "ops_manager");
    const started = await start(owner.client, pair.worker);
    expect(started.error).toBeNull();
    const linkId = (started.data as { link_id: string }).link_id;
    await db.query("update auth.users set email_change_sent_at = now() where id = $1", [
      pair.user.id,
    ]);
    expect((await accept(pair.user.client, linkId)).error?.code).toBe("MLMCF");
    expect((await cancel(owner.client, linkId)).error).toBeNull();
    expect((await start(owner.client, pair.worker)).error?.code).toBe("MLMCF");
    await db.query(
      "update auth.users set email_change_sent_at = now() - interval '8 days' where id = $1",
      [pair.user.id],
    );
    expect((await start(owner.client, pair.worker)).error).toBeNull();
  });

  it("cancels a waiting link when its starter loses the right to start one", async () => {
    const starter = await createTestUser("mc-demoted", "Demoted Admin");
    const starterMembership = await addMember(starter, "admin");
    const pair = await freshPair("demoted", "finance");
    const started = await start(starter.client, pair.worker);
    expect(started.error).toBeNull();
    const linkId = (started.data as { link_id: string }).link_id;
    await db.query("update public.memberships set role = 'line_manager' where id = $1", [
      starterMembership,
    ]);
    const { rows } = await db.query(
      "select status, close_reason from public.manager_clock_links where id = $1",
      [linkId],
    );
    expect(rows[0]).toEqual({ status: "cancelled", close_reason: "cancelled" });
    expect((await accept(pair.user.client, linkId)).error?.code).toBe("MLMC7");
  });

  it("allows 3 starts for a record in a day (MLMCA)", async () => {
    const pair = await freshPair("rate", "ops_manager");
    for (let i = 0; i < 3; i += 1) {
      const started = await start(owner.client, pair.worker);
      expect(started.error).toBeNull();
      const id = (started.data as { link_id: string }).link_id;
      expect((await cancel(owner.client, id)).error).toBeNull();
    }
    expect((await start(owner.client, pair.worker)).error?.code).toBe("MLMCA");
  });

  it("refuses a link asked for through Lira (MLMCD)", async () => {
    const pair = await freshPair("lira", "ops_manager");
    await expect(
      asMember(
        owner.id,
        "select public.start_manager_clock_link($1, $2)",
        [owner.orgId, pair.worker],
        true,
      ),
    ).rejects.toMatchObject({ code: "MLMCD" });
  });
});

describe("a linked manager's punch makes the usual timesheet day (money review L4)", () => {
  const CENTRE = { lat: 6.4474, lng: 3.3611 };
  const HOUR = 3_600_000;

  async function readyPair(label: string) {
    const pair = await freshPair(label, "ops_manager");
    await link(pair.user, pair.worker);
    const read = await pair.user.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "location",
      p_notice_version: "1.0",
    });
    expect(read.error).toBeNull();
    await readAppNotice(pair.user.client);
    return pair;
  }

  function sitePunch(client: Client, workerId: string, site: string, kind: "in" | "out", ago = 0) {
    const now = Date.now();
    return client.rpc("record_punch", {
      p_expected_organisation_id: owner.orgId,
      p_expected_worker_id: workerId,
      p_client_event_id: randomUUID(),
      p_kind: kind,
      p_device_time: new Date(now - ago).toISOString(),
      p_sent_device_time: new Date(now).toISOString(),
      p_elapsed_ms: ago,
      p_site_id: site,
      p_latitude: CENTRE.lat,
      p_longitude: CENTRE.lng,
      p_accuracy_m: 10,
      p_outside_reason: null as unknown as string,
      p_outside_note: null as unknown as string,
      p_has_selfie: false,
    });
  }

  async function refreshAndApprove(workerId: string, punchId: string) {
    const { rows: day } = await db.query<{ d: string }>(
      "select (recorded_at at time zone 'Africa/Lagos')::date::text as d from public.punches where id = $1",
      [punchId],
    );
    const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
      p_organisation_id: owner.orgId,
      p_from: day[0]!.d,
      p_to: day[0]!.d,
    });
    expect(refreshed.error).toBeNull();
    const { rows: lines } = await db.query<{
      id: string;
      worked_minutes: number;
      shift_assignment_id: string | null;
    }>(
      `select id::text, worked_minutes, shift_assignment_id::text from public.timesheet_lines
       where organisation_id = $1 and worker_id = $2`,
      [owner.orgId, workerId],
    );
    expect(lines).toHaveLength(1);
    const approved = await owner.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: lines[0]!.id,
      p_reason: "Checked against the gate book",
    });
    expect(approved.error).toBeNull();
    return lines[0]!;
  }

  it("makes the shift's line and a Work Unit at a client site", async () => {
    const pair = await readyPair("client-day");
    const { data: clientId, error } = await admin.rpc("create_client", {
      p_organisation_id: owner.orgId,
      p_name: `MC client ${randomUUID().slice(0, 6)}`,
      p_contact_name: "Ngozi Eze",
      p_contact_email: "accounts@client.example",
    });
    expect(error).toBeNull();
    const site = await admin
      .from("sites")
      .insert({
        organisation_id: owner.orgId,
        client_id: clientId!,
        name: `MC gate ${randomUUID().slice(0, 6)}`,
        centre: `SRID=4326;POINT(${CENTRE.lng} ${CENTRE.lat})`,
        radius_m: 100,
      } as never)
      .select("id")
      .single();
    expect(site.error).toBeNull();
    const siteId = site.data!.id;
    const startsAt = Date.now() - 3 * HOUR;
    const endsAt = Date.now() - 60_000;
    const { rows: dayRow } = await db.query<{ d: string }>(
      "select (to_timestamp($1 / 1000.0) at time zone 'Africa/Lagos')::date::text as d",
      [startsAt],
    );
    const day = dayRow[0]!.d;
    const [contract, post, shift, assignment] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
           start_date, vat_applies, status)
         values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
        [contract, owner.orgId, clientId, `MC-${contract.slice(0, 8)}`],
      );
      await db.query(
        `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band,
           unit, opened_on)
         values ($1, $2, $3, $4, 'Gate · Day', 'Guard', 'Day', 'shift', $5)`,
        [post, owner.orgId, contract, siteId, day],
      );
      await db.query(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id,
           shift_date, starts_at, ends_at, required_count)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
        [shift, owner.orgId, post, contract, siteId, day, new Date(startsAt), new Date(endsAt)],
      );
      await db.query(
        `insert into public.shift_assignments (id, organisation_id, shift_id, site_id,
           shift_date, worker_id, starts_at, ends_at, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
        [
          assignment,
          owner.orgId,
          shift,
          siteId,
          day,
          pair.worker,
          new Date(startsAt),
          new Date(endsAt),
        ],
      );
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }

    const clockIn = await sitePunch(pair.user.client, pair.worker, siteId, "in", 3 * HOUR);
    expect(clockIn.error).toBeNull();
    const clockOut = await sitePunch(pair.user.client, pair.worker, siteId, "out");
    expect(clockOut.error).toBeNull();
    const inId = (clockIn.data as { id: string }).id;
    const { rows: punches } = await db.query(
      `select source::text, shift_assignment_id::text, recorded_by_user::text
       from public.punches where id = $1`,
      [inId],
    );
    expect(punches[0]).toEqual({
      source: "self",
      shift_assignment_id: assignment,
      recorded_by_user: pair.user.id,
    });
    const line = await refreshAndApprove(pair.worker, inId);
    expect(line.shift_assignment_id).toBe(assignment);
    expect(line.worked_minutes).toBeGreaterThan(150);
    const { rows: units } = await db.query<{ quantity_minutes: number; billable: boolean }>(
      "select quantity_minutes, billable from public.work_units where timesheet_line_id = $1",
      [line.id],
    );
    expect(units).toHaveLength(1);
    expect(units[0]!.billable).toBe(true);
  });

  it("makes a line and no Work Unit at an office", async () => {
    const pair = await readyPair("office-day");
    const { rows: office } = await db.query<{ id: string }>(
      "select id from public.sites where organisation_id = $1 and kind = 'office'",
      [owner.orgId],
    );
    const officeId = office[0]!.id;
    const mapped = await admin.from("worker_assignments").insert({
      organisation_id: owner.orgId,
      worker_id: pair.worker,
      site_id: officeId,
      effective_from: "2025-01-06",
    });
    expect(mapped.error).toBeNull();
    const clockIn = await sitePunch(pair.user.client, pair.worker, officeId, "in", 3 * HOUR);
    expect(clockIn.error).toBeNull();
    expect((await sitePunch(pair.user.client, pair.worker, officeId, "out")).error).toBeNull();
    const line = await refreshAndApprove(pair.worker, (clockIn.data as { id: string }).id);
    expect(line.worked_minutes).toBeGreaterThan(150);
    const { rows: units } = await db.query(
      "select 1 from public.work_units where organisation_id = $1 and worker_id = $2",
      [owner.orgId, pair.worker],
    );
    expect(units).toEqual([]);
  });
});

/** Links `manager` to `workerId` in `orgId`: the owner `starter` starts, the manager accepts. */
async function linkIn(starter: TenantUser, manager: TestUser, workerId: string): Promise<void> {
  await asTableOwner("update public.workers set email = $1 where id = $2", [
    manager.email,
    workerId,
  ]);
  await settle(workerId);
  const started = await start(starter.client, workerId, starter.orgId);
  expect(started.error).toBeNull();
  expect(
    (await accept(manager.client, (started.data as { link_id: string }).link_id)).error,
  ).toBeNull();
}

describe("own pay everywhere (re-review M1, M2, M3, Money L2, L3, Security L-A)", () => {
  let boss: TenantUser;
  let hr: TestUser;
  let hrB: TestUser;
  let ops: TestUser;
  let seeded: Awaited<ReturnType<typeof seedPayrollRun>>;
  let seriesId: string;

  beforeAll(async () => {
    boss = await createTenantUser("mc-own-boss", "Manager Clock Own Pay Org");
    hr = await createTestUser("mc-own-hr");
    hrB = await createTestUser("mc-own-hrb");
    ops = await createTestUser("mc-own-ops");
    await addMember(hr, "hr", boss.orgId);
    await addMember(hrB, "hr", boss.orgId);
    await addMember(ops, "ops_manager", boss.orgId);
    seeded = await seedPayrollRun(admin, boss);
    const loan = await boss.client.rpc("add_payroll_adjustment", {
      p_organisation_id: boss.orgId,
      p_run_id: seeded.runId,
      p_worker_id: seeded.workerId,
      p_kind: "deduction",
      p_label: "Staff loan",
      p_amount_kobo: "100000",
      p_pensionable: false,
      p_taxable: false,
      p_instalments: 3,
      p_reason: "Loan of 1 Aug",
      p_deduction_basis: "loan_or_advance",
    } as never);
    expect(loan.error).toBeNull();
    const { rows } = await db.query<{ series_id: string }>(
      "select series_id::text from public.payroll_adjustments where id = $1",
      [loan.data],
    );
    seriesId = rows[0]!.series_id;
    await linkIn(boss, hr, seeded.workerId);
    expect(await workerIdOf(hr.id, boss.orgId)).toBe(seeded.workerId);
  });

  it("refuses carrying an instalment of one's own series (M2, MLPOW)", async () => {
    const carried = await hr.client.rpc("carry_payroll_instalment", {
      p_organisation_id: boss.orgId,
      p_run_id: seeded.runId,
      p_series_id: seriesId,
    });
    expect(carried.error?.code).toBe("MLPOW");
  });

  it("refuses one's own tax inputs: opening balance, import, relief and NHF number (M3, MLPOW)", async () => {
    const opening = await hr.client.rpc("record_payroll_opening_balance", {
      p_organisation_id: boss.orgId,
      p_worker_id: seeded.workerId,
      p_tax_year: 2026,
      p_as_of_month: "2026-06-01",
      p_gross_kobo: "0",
      p_chargeable_kobo: "0",
      p_paye_kobo: "0",
      p_pension_kobo: "0",
      p_reason: "Joined mid-year",
    });
    expect(opening.error?.code).toBe("MLPOW");
    const imported = await hr.client.rpc("import_payroll_opening_balances", {
      p_organisation_id: boss.orgId,
      p_tax_year: 2026,
      p_as_of_month: "2026-06-01",
      p_rows: [{ worker_id: randomUUID() }, { worker_id: seeded.workerId }],
      p_reason: "Joined mid-year",
    });
    expect(imported.error?.code).toBe("MLPOW");
    const declaration = randomUUID();
    await asTableOwner(
      `insert into public.payroll_relief_declarations
         (id, organisation_id, worker_id, tax_year, kind, annual_amount_kobo, currency, reason,
          created_by)
       values ($1, $2, $3, 2026, 'rent', 120000000, 'NGN', 'Rent receipt', $4)`,
      [declaration, boss.orgId, seeded.workerId, boss.id],
    );
    const verified = await hr.client.rpc("verify_payroll_relief", {
      p_organisation_id: boss.orgId,
      p_declaration_id: declaration,
      p_decision: "verified",
    });
    expect(verified.error?.code).toBe("MLPOW");
    const nhf = await hr.client.rpc("set_payroll_nhf_number", {
      p_organisation_id: boss.orgId,
      p_worker_id: seeded.workerId,
      p_id: randomUUID(),
      p_nhf_number_enc: "\\x00",
      p_last4: "1234",
      p_reason: "From the NHF card",
    } as never);
    expect(nhf.error?.code).toBe("MLPOW");
    // Another HR passes the own-pay check (whatever the function then says).
    const other = await hrB.client.rpc("verify_payroll_relief", {
      p_organisation_id: boss.orgId,
      p_declaration_id: declaration,
      p_decision: "verified",
    });
    expect(other.error?.code).not.toBe("MLPOW");
  });

  it("refuses one's own correction, adjustment removal and final-pay item (L3, MLPOW)", async () => {
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.payslips where run_id = $1 and worker_id = $2",
      [seeded.runId, seeded.workerId],
    );
    const correction = await hr.client.rpc("add_payroll_correction", {
      p_organisation_id: boss.orgId,
      p_run_id: seeded.runId,
      p_payslip_id: rows[0]!.id,
      p_kind: "earning",
      p_label: "Back pay",
      p_amount_kobo: "100000",
      p_pensionable: false,
      p_reason: "Missed day",
    });
    expect(correction.error?.code).toBe("MLPOW");
    const removed = await hr.client.rpc("remove_payroll_adjustment", {
      p_organisation_id: boss.orgId,
      p_adjustment_id: seeded.adjustmentId!,
      p_reason: "Entered twice",
    });
    expect(removed.error?.code).toBe("MLPOW");
    const item = await hr.client.rpc("add_final_pay_item", {
      p_organisation_id: boss.orgId,
      p_run_id: seeded.runId,
      p_worker_id: seeded.workerId,
      p_item_type: "notice_in_lieu",
      p_amount_kobo: "100000",
      p_reason: "Notice not worked",
    });
    expect(item.error?.code).toBe("MLPOW");
  });

  it("refuses a set-off against one's own final pay (L3, MLSX8)", async () => {
    const leaver = await addPayrollWorker(admin, boss.orgId, { end_date: "2026-11-05" });
    await linkIn(boss, hrB, leaver.workerId);
    const run = await boss.client.rpc("create_off_cycle_run", {
      p_organisation_id: boss.orgId,
      p_period_start: "2026-10-20",
      p_pay_date: "2026-11-05",
      p_reason: "final_pay",
      p_note: "Resigned, last day 5 November",
      p_worker_ids: [leaver.workerId],
    } as never);
    expect(run.error).toBeNull();
    const setOff = await hrB.client.rpc("add_final_set_off", {
      p_organisation_id: boss.orgId,
      p_run_id: run.data as unknown as string,
      p_worker_id: leaver.workerId,
      p_agreement_id: randomUUID(),
      p_series_id: null as unknown as string,
      p_amount_kobo: "100000",
      p_label: "Staff loan",
      p_reason: "Signed agreement",
    });
    expect(setOff.error?.code).toBe("MLSX8");
  });

  it("refuses own pay with an untrusted session too (Money L2)", async () => {
    const { rows } = await asMember(
      hr.id,
      "select private.session_uid() is null as untrusted",
      [],
      false,
      "untrusted",
    );
    expect(rows[0]).toEqual({ untrusted: true });
    await expect(
      asMember(
        hr.id,
        "select private.assert_not_own_pay(array[$1::uuid])",
        [seeded.workerId],
        false,
        "untrusted",
      ),
    ).rejects.toMatchObject({ code: "MLPOW" });
    const { rows: has } = await asMember(
      hr.id,
      "select private.payroll_run_has_own_pay($1, $2) as mine",
      [boss.orgId, seeded.runId],
      false,
      "untrusted",
    );
    expect(has[0]).toEqual({ mine: true });
  });

  it("answers payroll_run_has_own_pay only to the company's payroll readers (Security L-A)", async () => {
    const asks = (client: Client, orgId = boss.orgId) =>
      client.rpc("payroll_run_has_own_pay", { p_organisation_id: orgId, p_run_id: seeded.runId });
    expect((await asks(hr.client)).data).toBe(true);
    expect((await asks(ops.client)).error).not.toBeNull();
    expect((await asks(owner.client)).error?.code).toBe("42501");
    expect((await asks(owner.client, owner.orgId)).data ?? false).toBe(false);
  });
});

describe("a reversal holding one's own pay (re-review M1, Money L3)", () => {
  it("needs the tick, also after an unlink; a plain approval leaves the flag off", async () => {
    const boss = await createTenantUser("mc-rev-owner", "Manager Clock Reversal Org");
    const fin1 = await createTestUser("mc-rev-fin1");
    const fin2 = await createTestUser("mc-rev-fin2");
    await addMember(fin1, "finance", boss.orgId);
    await addMember(fin2, "finance", boss.orgId);
    const run = await seedSubmittedRun(admin, boss, { count: 2 });
    const mine = run.workers[0]!.workerId;
    await linkIn(boss, fin2, mine);
    await approveRun(admin, boss.orgId, run.runId, fin1);
    const { rows: plainRows } = await db.query(
      `select own_pay_acknowledged from public.payroll_run_decisions
       where run_id = $1 and decision = 'approved'`,
      [run.runId],
    );
    expect(plainRows).toEqual([{ own_pay_acknowledged: false }]);

    const reversed = await boss.client.rpc("reverse_payroll_run", {
      p_organisation_id: boss.orgId,
      p_run_id: run.runId,
      p_reason: "Wrong period",
    });
    expect(reversed.error).toBeNull();
    const reversalId = reversed.data as unknown as string;
    const has = await fin2.client.rpc("payroll_run_has_own_pay", {
      p_organisation_id: boss.orgId,
      p_run_id: reversalId,
    });
    expect(has.data).toBe(true);
    const approve = (fn: "approve_payroll_reversal" | "approve_payroll_reversal_own_pay") =>
      fin2.client.rpc(fn, { p_organisation_id: boss.orgId, p_run_id: reversalId });
    expect((await approve("approve_payroll_reversal")).error?.code).toBe("MLPOA");
    // After an unlink the record stays fin2's own for this rule.
    const unlinked = await boss.client.rpc("unlink_manager_clock_link", {
      p_organisation_id: boss.orgId,
      p_worker_id: mine,
    });
    expect(unlinked.error).toBeNull();
    expect(await workerIdOf(fin2.id, boss.orgId)).toBeNull();
    expect((await approve("approve_payroll_reversal")).error?.code).toBe("MLPOA");
    expect((await approve("approve_payroll_reversal_own_pay")).error).toBeNull();
    const { rows } = await db.query(
      `select own_pay_acknowledged from public.payroll_run_decisions
       where run_id = $1 and decision = 'approved'`,
      [reversalId],
    );
    expect(rows).toEqual([{ own_pay_acknowledged: true }]);
  });
});

describe("a linked record's reportees never become the manager's (re-review Security M-A)", () => {
  it("leaves reportees, leave, timesheets, roster and crew as before the link", async () => {
    const pair = await freshPair("reportees", "line_manager");
    const { rows: m } = await db.query<{ id: string }>(
      "select id::text from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, pair.user.id],
    );
    const guard = await addWorker({ line_manager_worker_id: pair.worker });
    const direct = await addWorker({ line_manager_membership_id: m[0]!.id });
    const { rows: office } = await db.query<{ id: string }>(
      "select id::text from public.sites where organisation_id = $1 and kind = 'office'",
      [owner.orgId],
    );
    const mapped = await admin.from("worker_assignments").insert({
      organisation_id: owner.orgId,
      worker_id: guard,
      site_id: office[0]!.id,
      effective_from: "2025-01-06",
    });
    expect(mapped.error).toBeNull();
    await link(pair.user, pair.worker);
    expect(await workerIdOf(pair.user.id)).toBe(pair.worker);
    const { rows } = await asMember(
      pair.user.id,
      `select $2::uuid in (select private.my_reportee_ids()) as guard_reportee,
              $3::uuid in (select private.my_reportee_ids()) as direct_reportee,
              $2::uuid in (select private.my_crew_ids()) as guard_crew,
              private.timesheet_can_decide($1, $2) as decide_day,
              private.leave_can_decide_step1($1, $2) as decide_leave,
              private.leave_is_my_reportee($1, $2) as leave_reportee,
              private.is_line_manager_for($1, $4, null) as lm_for_record,
              private.roster_may_assign($1, $2, $5) as assign,
              (select count(*)::int from private.my_line_manager_keys() k
                where k.worker_id is not null) as worker_keys`,
      [owner.orgId, guard, direct, pair.worker, office[0]!.id],
    );
    expect(rows[0]).toEqual({
      guard_reportee: false,
      direct_reportee: true,
      guard_crew: false,
      decide_day: false,
      decide_leave: false,
      leave_reportee: false,
      lm_for_record: false,
      assign: false,
      worker_keys: 0,
    });
  });
});

describe("the patched functions refuse by identity, not by today's link (re-review Security M-B)", () => {
  const REFUSALS = [
    "private.add_final_set_off",
    "private.adjust_leave_balance",
    // Approve clean, bulk adjust and bulk reopen ask through this (20270110130000).
    "private.timesheet_asked",
    "private.bank_detail_changes_before_update",
    "private.bulk_approve_leave",
    "private.cancel_leave_request",
    "private.copy_last_week",
    "private.decide_leave_hr",
    "private.decide_leave_line_manager",
    "private.end_employment_with_notice",
    "private.incidents_about_me",
    "private.leave_can_decide_step1",
    "private.leave_can_decide_step2",
    "private.lira_fill_approve_day",
    "private.probation_decisions_guard",
    "private.publish_roster",
    "private.remove_assignment",
    "private.roster_assert_may_assign",
    "private.roster_may_assign",
    "private.roster_notice_targets",
    "private.staff_id_corrections_before_insert",
    "private.staff_id_corrections_before_update",
    "private.timesheet_assert_decider",
    "private.timesheet_can_decide",
    "private.unlock_worker_sign_in_impl",
    "private.void_set_off_agreement",
    "public.end_probation_employment",
    "private.timesheet_correction_apply",
    "private.bulk_adjust_timesheet_lines",
  ];
  const WRAPPERS = [
    "add_payroll_adjustment",
    "add_final_pay_item",
    "add_payroll_correction",
    "remove_payroll_adjustment",
    "create_off_cycle_run",
    "carry_payroll_instalment",
    "record_payroll_opening_balance",
    "import_payroll_opening_balances",
    "verify_payroll_relief",
    "set_payroll_nhf_number",
  ];

  async function defs(qualified: string): Promise<string[]> {
    const [schema, name] = qualified.split(".");
    const { rows } = await db.query<{ d: string }>(
      `select pg_get_functiondef(p.oid) as d from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = $1 and p.proname = $2`,
      [schema, name],
    );
    return rows.map((r) => r.d);
  }

  it("holds no my_worker_ids() in a refusal function", async () => {
    for (const fn of REFUSALS) {
      const found = await defs(fn);
      expect(found.length, fn).toBeGreaterThan(0);
      for (const d of found) {
        expect(d.includes("private.my_worker_ids()"), fn).toBe(false);
        expect(d.includes("private.my_identity_worker_ids()"), fn).toBe(true);
      }
    }
    for (const fn of ["private.set_off_agreement_checked", "private.certificate_for_check"]) {
      const found = await defs(fn);
      expect(found.length, fn).toBeGreaterThan(0);
      for (const d of found) expect(d.includes("private.identity_worker_ids_for("), fn).toBe(true);
    }
    const crew = await defs("private.record_crew_punch");
    for (const d of crew) {
      expect(d.split("private.membership_clock_linked(m.id)").length - 1).toBe(1);
    }
  });

  it("keeps the own-pay assert in every payroll wrapper", async () => {
    for (const name of WRAPPERS) {
      const found = await defs(`public.${name}`);
      expect(found.length, name).toBeGreaterThan(0);
      for (const d of found) expect(d.includes("private.assert_not_own"), name).toBe(true);
    }
  });
});
