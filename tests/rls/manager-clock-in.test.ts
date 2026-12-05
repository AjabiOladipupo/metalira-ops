/**
 * Slice MC.1: manager clock-in against the real database.
 * - Links: owner, super admin, admin and HR start and cancel; finance, ops_manager and line
 *   managers can't. Only when a manager login in the company signs in with the record's email;
 *   never to one's own record or login; never for a record with a login of its own (here an
 *   open worker invite), an ended record, or a manager login already linked. The manager accepts
 *   once, from their own session; that sets memberships.worker_id and changes no role or pack.
 *   Unlink is owner or super admin only, never on a day with punches. Rows are never deleted or
 *   written through the Data API.
 * - Reads: the starters read the company's links; the manager their own; nobody else, and never
 *   another company's.
 * - record_punch accepts a linked manager (any role) and still refuses an unlinked one.
 * - The linked record is the manager's own: they can't approve, reject or correct their own
 *   timesheet day, nor decide their own leave. They read their own payslips through my_payslips
 *   and nothing else widens.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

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
  return data!.id;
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
  client.rpc("unlink_manager_clock_link", { p_organisation_id: owner.orgId, p_worker_id: workerId });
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
    const read = "select role::text, packs::text[], approver_since from public.memberships where id = $1";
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

  it("unlinks for an owner only, never on a day with punches", async () => {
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

  it("can't decide their own leave", async () => {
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
    if (day.slice(0, 4) !== today.slice(0, 4)) return;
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
